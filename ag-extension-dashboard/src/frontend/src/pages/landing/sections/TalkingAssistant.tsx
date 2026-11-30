import React, { useState, useEffect, useRef, useCallback } from 'react';
import { appLocale } from '@/lib/appLocale';
import { motion, AnimatePresence } from 'framer-motion';
import { Mic, MicOff, Volume2, VolumeX, Send, Globe, Bot, User, RotateCcw, ShieldCheck, ChevronRight, ChevronDown, Loader2, Leaf, Zap, Activity, HelpCircle } from 'lucide-react';
import apiClient from '@/api/client';
import { EncryptedStorageService } from '@/services/encryptedStorageService';
import { Language, languages } from '@/lib/i18n';
import { SPEECH_LOCALES as LANGUAGE_LOCALE_MAP } from '@/lib/speechLocales';
import { FloatingAssistantShell } from './FloatingAssistantShell';
import { useLanguage } from '@/lib/LanguageContext';

interface AgronomicEntitySlots {
  crop?: string | null;
  pest_disease?: string | null;
  field_size?: string | null;
  location_climate?: string | null;
  soil_profile?: string | null;
}

interface Message {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  language?: Language;
  sourceBadge?: string;
  timestamp: string;
  citations?: Array<{ sourceId: string; title: string; category: string; excerpt: string; score: number }>;
}

interface SampleQuestion {
  label: string;
  text: string;
  lang: Language;
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: { results: Array<Array<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

interface WindowWithSpeech extends Window {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
}

const SAMPLE_QUESTIONS: SampleQuestion[] = [
  {
    label: 'Fall Armyworm bio-control',
    text: 'What is the recommended bio-control treatment for Fall Armyworm in maize?',
    lang: 'en',
  },
  {
    label: 'Acidic soil remediation',
    text: 'How should I remediate acidic soil with pH 4.8 for cereal production?',
    lang: 'en',
  },
  {
    label: 'Ugonjwa wa Nyanya (Swahili)',
    text: 'Nini tiba bora ya ugonjwa wa ukungu kwenye mimea ya nyanya?',
    lang: 'sw',
  },
  {
    label: 'Chenille Légionnaire (Français)',
    text: "Quel est le traitement biologique recommandé contre la légionnaire d'automne?",
    lang: 'fr',
  },
  {
    label: 'Manejo de Suelos (Español)',
    text: '¿Cómo debo corregir un suelo ácido con pH 4.8 para maíz?',
    lang: 'es',
  },
  {
    label: 'Ferrugem do Café (Português)',
    text: 'Quais são as melhores práticas para controlar a ferrugem das folhas do café?',
    lang: 'pt',
  },
  {
    label: 'Ukuvikelwa Kwezitshalo (isiZulu)',
    text: 'Yiziphi izindlela zokulawula izilokazane emmbileni?',
    lang: 'zu',
  },
  {
    label: 'Satellite Weather',
    text: 'How does the NASA POWER satellite stream predict drought anomalies?',
    lang: 'en',
  },
];

const CROP_MATCHERS: Array<{ name: string; regex: RegExp }> = [
  { name: 'Maize', regex: /\b(maize|mahindi|corn)\b/i },
  { name: 'Cassava', regex: /\b(cassava|mhogo|mihogo)\b/i },
  { name: 'Tomato', regex: /\b(tomato|nyanya)\b/i },
  { name: 'Sorghum', regex: /\b(sorghum|mtama)\b/i },
  { name: 'Coffee', regex: /\b(coffee|kahawa)\b/i },
  { name: 'Wheat', regex: /\b(wheat|ngano)\b/i },
  { name: 'Rice', regex: /\b(rice|mchele|mpunga)\b/i },
  { name: 'Beans', regex: /\b(bean|beans|maharage)\b/i },
  { name: 'Potato', regex: /\b(potato|potatoes|viazi)\b/i },
];

const PEST_MATCHERS: Array<{ name: string; regex: RegExp }> = [
  { name: 'Fall Armyworm', regex: /\b(armyworm|funza|caterpillar)\b/i },
  { name: 'Tomato Blight', regex: /\b(blight|ukungu)\b/i },
  { name: 'Aphids', regex: /\b(aphid|aphids|vidukari)\b/i },
  { name: 'Stem Borer', regex: /\b(stem\s*borer|mabua)\b/i },
  { name: 'Leaf Rust', regex: /\b(rust|kutu)\b/i },
];

function extractCropSlot(text: string): string | null {
  for (const item of CROP_MATCHERS) {
    if (item.regex.test(text)) {
      return item.name;
    }
  }
  return null;
}

function extractPestSlot(text: string): string | null {
  for (const item of PEST_MATCHERS) {
    if (item.regex.test(text)) {
      return item.name;
    }
  }
  return null;
}

function extractFieldSizeSlot(text: string): string | null {
  const match = text.match(/(\d+(?:\.\d+)?)\s*(acres?|acre|hectares?|hectare|ha|ekari|hekta)/i);
  if (!match) return null;
  const num = match[1];
  const unit = match[2]?.toLowerCase() ?? 'acres';
  if (unit.startsWith('he') || unit === 'ha') {
    return `${num} hectares`;
  }
  return `${num} acres`;
}

function extractLocationSlot(text: string): string | null {
  const lower = text.toLowerCase();
  if (lower.includes('rift valley')) return 'Rift Valley';
  if (lower.includes('nakuru')) return 'Nakuru';
  if (lower.includes('machakos')) return 'Machakos';
  if (lower.includes('uasin gishu')) return 'Uasin Gishu';
  if (lower.includes('semi-arid') || lower.includes('arid')) return 'Semi-Arid';
  if (lower.includes('high rainfall') || lower.includes('mvua nyingi')) return 'High Rainfall';
  return null;
}

function extractSoilSlot(text: string): string | null {
  const phMatch = text.match(/pH\s*(\d+(?:\.\d+)?)/i);
  if (phMatch) return `Soil pH ${phMatch[1]}`;
  const lower = text.toLowerCase();
  if (lower.includes('sandy loam') || lower.includes('kichanga')) return 'Sandy Loam';
  if (lower.includes('clay') || lower.includes('mfinyanzi')) return 'Clay';
  if (lower.includes('acidic') || lower.includes('tindikali') || lower.includes('acid')) return 'Acidic Soil';
  return null;
}

function extractSlots(text: string, current: AgronomicEntitySlots): AgronomicEntitySlots {
  return {
    crop: extractCropSlot(text) ?? current.crop ?? null,
    pest_disease: extractPestSlot(text) ?? current.pest_disease ?? null,
    field_size: extractFieldSizeSlot(text) ?? current.field_size ?? null,
    location_climate: extractLocationSlot(text) ?? current.location_climate ?? null,
    soil_profile: extractSoilSlot(text) ?? current.soil_profile ?? null,
  };
}

interface ApiAssistantResult {
  text: string;
  source: string;
  citations?: Array<{ sourceId: string; title: string; category: string; excerpt: string; score: number }>;
  entitySlots?: AgronomicEntitySlots;
}

const RATE_LIMIT_MESSAGES: Partial<Record<Language, string>> = {
  sw: 'Umetumia kikomo cha maswali ya majaribio (maswali 10 kwa saa). Tafadhali fungua akaunti ya bure ili uendelee bila kikomo.',
  fr: 'Limite de démonstration atteinte (10 requêtes/heure). Veuillez créer un compte gratuit pour continuer sans limite.',
  es: 'Límite de demostración alcanzado (10 consultas/hora). Regístrese para obtener una cuenta gratuita y continuar sin límites.',
  pt: 'Limite de demonstração atingido (10 consultas/hora). Crie uma conta gratuita para consultas agronômicas ilimitadas.',
  zu: 'Umkhawulo wedemo ufinyelelwe (imibuzo eyi-10 ngehora). Sicela ubhalisele i-akhawunti yamahhala ukuze uqhubeke ngaphandle kwemingcele.',
  de: 'Demo-Anfragelimit erreicht (10 Anfragen/Stunde). Bitte registrieren Sie sich für ein kostenloses Konto.',
  ar: 'تم الوصول إلى الحد الأقصى للاستفسارات التجريبية (10 استفسارات/ساعة). يرجى إنشاء حساب مجاني للمتابعة بدون قيود.',
};

type Translate = (key: string, options?: { defaultValue?: string } & Record<string, unknown>) => string;

async function fetchPublicDemoAdvisory(
  query: string,
  history: Message[],
  language: Language,
  slots: AgronomicEntitySlots,
  t: Translate
): Promise<ApiAssistantResult> {
  try {
    const response = await apiClient.post('/chatbot/public-demo', {
      query,
      language,
      history: history.slice(-6).map((m) => ({
        role: m.sender === 'user' ? 'user' : 'assistant',
        content: m.text,
      })),
      entitySlots: slots,
    });

    const data = response.data?.data;
    if (!data?.text?.trim()) throw new Error('Advisory response is empty');
    return {
      text: data.text,
      source: data.source || t('assistant_default_source', { defaultValue: 'AI-assisted guidance; check it applies locally' }),
      citations: data?.citations,
      entitySlots: data?.entitySlots,
    };
  } catch (err: unknown) {
    const error = err as { response?: { status?: number } };
    if (error.response?.status === 429) {
      return {
        text:
          RATE_LIMIT_MESSAGES[language] ??
          t('assistant_rate_limit', { defaultValue: 'Demo limit reached (10 questions an hour). To keep asking, create an account and choose a paid plan.' }),
        source: t('assistant_rate_limit_badge', { defaultValue: 'Demo limit: 10 questions an hour' }),
      };
    }
    console.warn('Public demo advisory unavailable:', err);
    return {
      text: language === 'sw'
        ? 'Msaidizi wa ushauri hapatikani kwa sasa. Tafadhali jaribu tena au wasiliana na afisa ugani wa eneo lako.'
        : t('assistant_unavailable', { defaultValue: 'The assistant is unavailable right now. Try again, or contact your local extension officer.' }),
      source: t('assistant_unavailable_badge', { defaultValue: 'Assistant unavailable' }),
    };
  }
}

const SESSION_STORAGE_KEY = 'ag_ext_talking_session';
let sessionKey: CryptoKey | null = null;

async function persistSessionState(
  messages: Message[],
  entitySlots: AgronomicEntitySlots
): Promise<void> {
  if (typeof window === 'undefined' || !window.sessionStorage) return;

  try {
    if (!sessionKey) {
      sessionKey = await EncryptedStorageService.deriveKeyFromSecret('talking_assistant_public_2026');
    }
    const payload = JSON.stringify({ messages, entitySlots });
    const encrypted = await EncryptedStorageService.encrypt(payload, sessionKey);
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, encrypted);
  } catch {
    // Non-fatal session storage fallback
    try {
      window.sessionStorage.setItem(
        `${SESSION_STORAGE_KEY}_raw`,
        JSON.stringify({ messages, entitySlots })
      );
    } catch {
      // ignore
    }
  }
}

interface AudioAnalyserResult {
  audioCtx: AudioContext;
  analyser: AnalyserNode;
  stream: MediaStream;
}

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as WindowWithSpeech;
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result;
      if (typeof result === 'string') {
        const base64 = result.split(',')[1] ?? '';
        resolve(base64);
      } else {
        reject(new Error('Failed to convert audio blob to base64'));
      }
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function requestTranscribeAudioBlob(
  blob: Blob,
  language: Language
): Promise<string | null> {
  try {
    const base64 = await blobToBase64(blob);
    if (!base64) return null;
    const res = await apiClient.post('/chatbot/public-demo/stt', {
      audio: base64,
      language,
      mimeType: blob.type || 'audio/webm',
    });
    return res.data?.data?.text ?? null;
  } catch (err) {
    console.warn('Server fallback STT error:', err);
    return null;
  }
}

async function createAudioAnalyser(): Promise<AudioAnalyserResult | null> {
  if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return null;
  }
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const audioCtx = new AudioCtx();
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    const source = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 64;
    analyser.smoothingTimeConstant = 0.8;
    source.connect(analyser);
    return { audioCtx, analyser, stream };
  } catch (err) {
    console.warn('Microphone access for audio visualizer failed:', err);
    return null;
  }
}

function startNativeSpeechRecognition(
  selectedLanguage: Language,
  onTranscript: (t: string) => void,
  onStart: () => void,
  onError: () => void,
  onEnd: () => void
): SpeechRecognitionInstance | null {
  const SpeechRecognition = getSpeechRecognitionConstructor();
  if (!SpeechRecognition) return null;

  try {
    const recognition = new SpeechRecognition();
    recognition.lang = LANGUAGE_LOCALE_MAP[selectedLanguage] || 'en-US';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onstart = onStart;
    recognition.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript;
      if (transcript) onTranscript(transcript);
    };
    recognition.onerror = onError;
    recognition.onend = onEnd;

    recognition.start();
    return recognition;
  } catch (err) {
    console.warn('Native speech recognition start failed:', err);
    return null;
  }
}

function getSupportedMediaRecorderMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
    return 'audio/webm;codecs=opus';
  }
  if (MediaRecorder.isTypeSupported('audio/mp4')) {
    return 'audio/mp4';
  }
  return '';
}

function startMediaRecorderCapture(
  stream: MediaStream,
  onAudioData: (chunk: Blob) => void,
  onStop: () => void
): MediaRecorder | null {
  if (typeof MediaRecorder === 'undefined') return null;

  try {
    const mimeType = getSupportedMediaRecorderMimeType();
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) onAudioData(e.data);
    };
    recorder.onstop = onStop;
    recorder.start();
    return recorder;
  } catch (err) {
    console.warn('MediaRecorder start failed:', err);
    return null;
  }
}

export type VoicePersona = 'amani' | 'baraka' | 'zawadi';

interface PersonaProsody {
  rate: number;
  pitch: number;
}

interface PersonaConfig {
  id: VoicePersona;
  label: string;
  avatar: string;
  prosody: PersonaProsody;
  serverVoice: 'nova' | 'alloy' | 'shimmer';
  voiceKeywords: Record<string, string[]>;
}

const PERSONA_CONFIGS: Record<VoicePersona, PersonaConfig> = {
  amani: {
    id: 'amani',
    label: 'Amani',
    avatar: 'Amani',
    prosody: { rate: 0.94, pitch: 1.04 },
    serverVoice: 'nova',
    voiceKeywords: {
      en: ['natural', 'online', 'jenny', 'samantha', 'serena', 'katherine', 'victoria', 'google', 'female', 'neural'],
      sw: ['natural', 'online', 'swahili', 'google', 'female'],
      fr: ['natural', 'online', 'denise', 'celeste', 'brigitte', 'google', 'female', 'neural'],
      es: ['natural', 'online', 'elena', 'monica', 'laura', 'google', 'female', 'neural'],
      pt: ['natural', 'online', 'raquel', 'inês', 'fernanda', 'google', 'female', 'neural'],
    },
  },
  baraka: {
    id: 'baraka',
    label: 'Baraka',
    avatar: 'Baraka',
    prosody: { rate: 0.98, pitch: 0.98 },
    serverVoice: 'alloy',
    voiceKeywords: {
      en: ['natural', 'online', 'guy', 'david', 'daniel', 'oliver', 'rishi', 'google', 'male', 'neural'],
      sw: ['natural', 'online', 'swahili', 'google', 'male'],
      fr: ['natural', 'online', 'henri', 'paul', 'claude', 'google', 'male', 'neural'],
      es: ['natural', 'online', 'jorge', 'alvaro', 'manuel', 'google', 'male', 'neural'],
      pt: ['natural', 'online', 'duarte', 'cristiano', 'google', 'male', 'neural'],
    },
  },
  zawadi: {
    id: 'zawadi',
    label: 'Zawadi',
    avatar: 'Zawadi',
    prosody: { rate: 0.92, pitch: 1.00 },
    serverVoice: 'shimmer',
    voiceKeywords: {
      en: ['natural', 'online', 'aria', 'sonia', 'clara', 'enhanced', 'premium', 'google', 'neural'],
      sw: ['natural', 'online', 'swahili', 'google'],
      fr: ['natural', 'online', 'hortense', 'julie', 'google', 'neural'],
      es: ['natural', 'online', 'lucia', 'conchita', 'google', 'neural'],
      pt: ['natural', 'online', 'heloisa', 'catarina', 'google', 'neural'],
    },
  },
};

function cleanMarkdownFormatting(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\[\d+\]/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_~`]/g, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/\s*\(([^)]+)\)/g, ', $1,');
}

function expandAgronomicUnitsEn(text: string): string {
  return text
    .replace(/(\d+(?:\.\d+)?)\s*ml\/L\b/gi, '$1 milliliters per liter')
    .replace(/(\d+(?:\.\d+)?)\s*L\/acre\b/gi, '$1 liters per acre')
    .replace(/(\d+(?:\.\d+)?)\s*t\/ha\b/gi, '$1 tonnes per hectare')
    .replace(/(\d+(?:\.\d+)?)\s*kg\/ha\b/gi, '$1 kilograms per hectare')
    .replace(/(\d+(?:\.\d+)?)\s*cm\b/gi, '$1 centimeters')
    .replace(/(\d+(?:\.\d+)?)\s*mm\b/gi, '$1 millimeters')
    .replace(/(\d+(?:\.\d+)?)\s*L\b/g, '$1 liters')
    .replace(/(\d+(?:\.\d+)?)\s*ha\b/gi, '$1 hectares')
    .replace(/pH\s*(\d+(?:\.\d+)?)/gi, 'p H, $1')
    .replace(/(\d+(?:\.\d+)?)\s*%/g, '$1 percent')
    .replace(/Bt subsp\. kurstaki/gi, 'Bacillus thuringiensis kurstaki')
    .replace(/\bCEC\b/g, 'cation exchange capacity')
    .replace(/\bEC\b/g, 'concentrate')
    .replace(/\bSPEI\b/g, 'drought index');
}

function expandAgronomicUnitsSw(text: string): string {
  return text
    .replace(/(\d+(?:\.\d+)?)\s*ml\/L\b/gi, 'mililita $1 kwa lita ya maji')
    .replace(/(\d+(?:\.\d+)?)\s*t\/ha\b/gi, 'tani $1 kwa hekta')
    .replace(/(\d+(?:\.\d+)?)\s*L\b/g, 'lita $1')
    .replace(/(\d+(?:\.\d+)?)\s*ha\b/gi, 'hekta $1')
    .replace(/pH\s*(\d+(?:\.\d+)?)/gi, 'p H $1')
    .replace(/(\d+(?:\.\d+)?)\s*%/g, 'asilimia $1');
}

function expandAgronomicUnitsFr(text: string): string {
  return text
    .replace(/(\d+(?:\.\d+)?)\s*ml\/L\b/gi, '$1 millilitres par litre')
    .replace(/(\d+(?:\.\d+)?)\s*t\/ha\b/gi, '$1 tonnes par hectare')
    .replace(/(\d+(?:\.\d+)?)\s*kg\/ha\b/gi, '$1 kilogrammes par hectare')
    .replace(/(\d+(?:\.\d+)?)\s*L\b/g, '$1 litres')
    .replace(/(\d+(?:\.\d+)?)\s*ha\b/gi, '$1 hectares')
    .replace(/pH\s*(\d+(?:\.\d+)?)/gi, 'p H $1')
    .replace(/(\d+(?:\.\d+)?)\s*%/g, '$1 pour cent');
}

function expandAgronomicUnitsEs(text: string): string {
  return text
    .replace(/(\d+(?:\.\d+)?)\s*ml\/L\b/gi, '$1 mililitros por litro')
    .replace(/(\d+(?:\.\d+)?)\s*t\/ha\b/gi, '$1 toneladas por hectárea')
    .replace(/(\d+(?:\.\d+)?)\s*kg\/ha\b/gi, '$1 kilogramos por hectárea')
    .replace(/(\d+(?:\.\d+)?)\s*L\b/g, '$1 litros')
    .replace(/(\d+(?:\.\d+)?)\s*ha\b/gi, '$1 hectáreas')
    .replace(/pH\s*(\d+(?:\.\d+)?)/gi, 'p H $1')
    .replace(/(\d+(?:\.\d+)?)\s*%/g, '$1 por ciento');
}

function expandAgronomicUnitsPt(text: string): string {
  return text
    .replace(/(\d+(?:\.\d+)?)\s*ml\/L\b/gi, '$1 mililitros por litro')
    .replace(/(\d+(?:\.\d+)?)\s*t\/ha\b/gi, '$1 toneladas por hectare')
    .replace(/(\d+(?:\.\d+)?)\s*kg\/ha\b/gi, '$1 quilogramas por hectare')
    .replace(/(\d+(?:\.\d+)?)\s*L\b/g, '$1 litros')
    .replace(/(\d+(?:\.\d+)?)\s*ha\b/gi, '$1 hectares')
    .replace(/pH\s*(\d+(?:\.\d+)?)/gi, 'p H $1')
    .replace(/(\d+(?:\.\d+)?)\s*%/g, '$1 por cento');
}

const UNIT_EXPANDERS: Record<string, (t: string) => string> = {
  sw: expandAgronomicUnitsSw,
  fr: expandAgronomicUnitsFr,
  es: expandAgronomicUnitsEs,
  pt: expandAgronomicUnitsPt,
};

function smoothProsodyPunctuation(text: string): string {
  return text
    .replace(/,+/g, ',')
    .replace(/\s+,/g, ',')
    .replace(/\s+/g, ' ')
    .trim();
}

function humanizeSpeechText(raw: string, language: Language = 'en'): string {
  if (!raw) return '';
  const noMd = cleanMarkdownFormatting(raw);
  const expander = UNIT_EXPANDERS[language] ?? expandAgronomicUnitsEn;
  const withUnits = expander(noMd);
  return smoothProsodyPunctuation(withUnits);
}

const NEURAL_VOICE_BONUSES: Array<{ token: string; bonus: number }> = [
  { token: 'natural', bonus: 50 },
  { token: 'online', bonus: 40 },
  { token: 'neural', bonus: 50 },
  { token: 'premium', bonus: 35 },
  { token: 'enhanced', bonus: 35 },
  { token: 'google', bonus: 30 },
  { token: 'espeak', bonus: -80 },
  { token: 'festival', bonus: -60 },
];

function getLanguageScore(langLower: string, targetLang: Language): number {
  const prefix = targetLang.toLowerCase();
  if (!langLower.startsWith(prefix)) {
    return 0;
  }
  const isPreferredAccent =
    langLower.includes('us') ||
    langLower.includes('gb') ||
    langLower.includes('ke') ||
    langLower.includes('fr') ||
    langLower.includes('es') ||
    langLower.includes('br') ||
    langLower.includes('za') ||
    langLower.includes('de');
  return isPreferredAccent ? 120 : 100;
}

function getVoiceQualityBonus(nameLower: string): number {
  let bonus = 0;
  for (const item of NEURAL_VOICE_BONUSES) {
    if (nameLower.includes(item.token)) {
      bonus += item.bonus;
    }
  }
  return bonus;
}

function getPersonaMatchBonus(nameLower: string, persona: VoicePersona, targetLang: Language): number {
  const cfg = PERSONA_CONFIGS[persona];
  const list = cfg.voiceKeywords[targetLang] ?? cfg.voiceKeywords.en ?? [];
  let bonus = 0;
  for (const kw of list) {
    if (nameLower.includes(kw)) {
      bonus += 15;
    }
  }
  return bonus;
}

function scoreVoiceCandidate(
  voice: SpeechSynthesisVoice,
  targetLang: Language,
  persona: VoicePersona
): number {
  const langLower = voice.lang.toLowerCase();
  const nameLower = voice.name.toLowerCase();

  const langScore = getLanguageScore(langLower, targetLang);
  if (langScore === 0) return 0;

  const qualityScore = getVoiceQualityBonus(nameLower);
  const personaScore = getPersonaMatchBonus(nameLower, persona, targetLang);

  return langScore + qualityScore + personaScore;
}

function findBestNaturalVoice(
  voices: SpeechSynthesisVoice[],
  lang: Language,
  persona: VoicePersona
): SpeechSynthesisVoice | null {
  if (!voices || voices.length === 0) return null;
  let bestVoice: SpeechSynthesisVoice | null = null;
  let highestScore = -Infinity;

  for (const voice of voices) {
    const score = scoreVoiceCandidate(voice, lang, persona);
    if (score > highestScore) {
      highestScore = score;
      bestVoice = voice;
    }
  }

  return highestScore > 0 ? bestVoice : (voices[0] ?? null);
}

async function requestServerTts(
  text: string,
  voice: 'nova' | 'alloy' | 'shimmer',
  language: Language,
  signal?: AbortSignal
): Promise<string | null> {
  try {
    const res = await apiClient.post(
      '/chatbot/public-demo/tts',
      { text: text.slice(0, 950), voice, language },
      { signal }
    );
    return res.data?.data?.audioBase64 ?? null;
  } catch {
    return null;
  }
}

function stopSpeechAndAudio(
  ttsAbortRef: React.MutableRefObject<AbortController | null>,
  audioRef: React.MutableRefObject<HTMLAudioElement | null>,
  synthRef: React.MutableRefObject<SpeechSynthesis | null>
): void {
  if (ttsAbortRef.current) {
    ttsAbortRef.current.abort();
    ttsAbortRef.current = null;
  }
  if (audioRef.current) {
    try {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    } catch {
      // ignore
    }
    audioRef.current = null;
  }
  if (synthRef.current) {
    try {
      synthRef.current.cancel();
    } catch {
      // ignore
    }
  }
}

function stopActiveRecording(
  recognitionRef: React.MutableRefObject<SpeechRecognitionInstance | null>,
  mediaRecorderRef: React.MutableRefObject<MediaRecorder | null>
): void {
  if (recognitionRef.current) {
    try {
      recognitionRef.current.stop();
    } catch {
      // ignore
    }
    recognitionRef.current = null;
  }
  if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
    try {
      mediaRecorderRef.current.stop();
    } catch {
      // ignore
    }
  }
}

function playServerAudio(
  base64Audio: string,
  onEnd: () => void,
  onError: () => void
): HTMLAudioElement | null {
  if (typeof window === 'undefined' || typeof window.Audio === 'undefined') {
    return null;
  }
  try {
    const audio = new Audio(`data:audio/mp3;base64,${base64Audio}`);
    audio.onended = onEnd;
    audio.onerror = onError;
    void audio.play().catch(onError);
    return audio;
  } catch {
    return null;
  }
}

function startListeningCapture(
  selectedLanguage: Language,
  onTranscript: (t: string) => void,
  onNativeEnd: () => void,
  analyserResult: AudioAnalyserResult | null,
  audioChunksRef: React.MutableRefObject<Blob[]>,
  handleRecorderStop: () => void
): { recognition: SpeechRecognitionInstance | null; recorder: MediaRecorder | null } {
  const nativeInstance = startNativeSpeechRecognition(
    selectedLanguage,
    onTranscript,
    () => {},
    onNativeEnd,
    onNativeEnd
  );
  if (nativeInstance) {
    return { recognition: nativeInstance, recorder: null };
  }
  if (analyserResult?.stream) {
    audioChunksRef.current = [];
    const recorder = startMediaRecorderCapture(
      analyserResult.stream,
      (chunk) => audioChunksRef.current.push(chunk),
      handleRecorderStop
    );
    return { recognition: null, recorder };
  }
  return { recognition: null, recorder: null };
}

interface UseSpeechControllerProps {
  selectedLanguage: Language;
  selectedPersona: VoicePersona;
  onTranscript: (transcript: string) => void;
}

function useSpeechController({
  selectedLanguage,
  selectedPersona,
  onTranscript,
}: UseSpeechControllerProps) {
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const [ttsSupported, setTtsSupported] = useState(true);

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const audioAnalyserRef = useRef<AudioAnalyserResult | null>(null);
  const synthRef = useRef<SpeechSynthesis | null>(null);
  const audioElementRef = useRef<HTMLAudioElement | null>(null);
  const ttsAbortControllerRef = useRef<AbortController | null>(null);
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const captureVersionRef = useRef(0);

  useEffect(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      synthRef.current = window.speechSynthesis;
      setTtsSupported(true);

      const updateVoices = () => {
        if (synthRef.current && typeof synthRef.current.getVoices === 'function') {
          voicesRef.current = synthRef.current.getVoices();
        }
      };

      updateVoices();
      synthRef.current.onvoiceschanged = updateVoices;
    }

    return () => {
      stopSpeechAndAudio(ttsAbortControllerRef, audioElementRef, synthRef);
    };
  }, []);

  const cleanupAudioAnalyser = useCallback(() => {
    if (audioAnalyserRef.current) {
      try {
        audioAnalyserRef.current.stream.getTracks().forEach((track) => track.stop());
        void audioAnalyserRef.current.audioCtx.close();
      } catch {
        // ignore
      }
      audioAnalyserRef.current = null;
      setAnalyser(null);
    }
  }, []);

  const stopSpeaking = useCallback(() => {
    stopSpeechAndAudio(ttsAbortControllerRef, audioElementRef, synthRef);
    setIsSpeaking(false);
  }, []);

  const speakClientFallback = useCallback(
    (cleanText: string, lang: Language, persona: VoicePersona) => {
      if (!synthRef.current || !ttsSupported) {
        setIsSpeaking(false);
        return;
      }

      try {
        synthRef.current.cancel();
        const cfg = PERSONA_CONFIGS[persona];
        const utterance = new SpeechSynthesisUtterance(cleanText);
        utterance.lang = LANGUAGE_LOCALE_MAP[lang] || 'en-US';
        utterance.rate = cfg.prosody.rate;
        utterance.pitch = cfg.prosody.pitch;

        const bestVoice = findBestNaturalVoice(voicesRef.current, lang, persona);
        if (bestVoice) {
          utterance.voice = bestVoice;
        }

        utterance.onend = () => setIsSpeaking(false);
        utterance.onerror = () => setIsSpeaking(false);

        synthRef.current.speak(utterance);
      } catch (err) {
        console.warn('Speech synthesis failed:', err);
        setIsSpeaking(false);
      }
    },
    [ttsSupported]
  );

  const speakText = useCallback(
    async (text: string, lang: Language = selectedLanguage) => {
      stopSpeaking();
      const cleanText = humanizeSpeechText(text, lang);
      if (!cleanText) return;

      const persona = selectedPersona;
      const cfg = PERSONA_CONFIGS[persona];
      setIsSpeaking(true);

      const abortController = new AbortController();
      ttsAbortControllerRef.current = abortController;

      const base64Audio = await requestServerTts(
        cleanText,
        cfg.serverVoice,
        lang,
        abortController.signal
      );

      if (abortController.signal.aborted) return;

      if (base64Audio) {
        const audio = playServerAudio(
          base64Audio,
          () => {
            setIsSpeaking(false);
            audioElementRef.current = null;
          },
          () => {
            audioElementRef.current = null;
            speakClientFallback(cleanText, lang, persona);
          }
        );
        if (audio) {
          audioElementRef.current = audio;
          return;
        }
      }

      speakClientFallback(cleanText, lang, persona);
    },
    [selectedLanguage, selectedPersona, stopSpeaking, speakClientFallback]
  );

  const stopListening = useCallback(() => {
    stopActiveRecording(recognitionRef, mediaRecorderRef);
    setIsListening(false);
    if (!mediaRecorderRef.current) {
      cleanupAudioAnalyser();
    }
  }, [cleanupAudioAnalyser]);

  const cancelListening = useCallback(() => {
    captureVersionRef.current += 1;
    if (recognitionRef.current) {
      recognitionRef.current.onresult = null;
      recognitionRef.current.abort();
      recognitionRef.current = null;
    }
    const recorder = mediaRecorderRef.current;
    if (recorder) {
      recorder.onstop = null;
      recorder.ondataavailable = null;
      if (recorder.state !== 'inactive') recorder.stop();
      mediaRecorderRef.current = null;
    }
    audioChunksRef.current = [];
    cleanupAudioAnalyser();
    setIsListening(false);
    setIsTranscribing(false);
  }, [cleanupAudioAnalyser]);

  useEffect(() => () => cancelListening(), [cancelListening]);

  const handleRecorderStop = useCallback(async () => {
    const captureVersion = captureVersionRef.current;
    setIsListening(false);
    cleanupAudioAnalyser();
    const audioBlob = new Blob(audioChunksRef.current, {
      type: mediaRecorderRef.current?.mimeType || 'audio/webm',
    });
    audioChunksRef.current = [];
    mediaRecorderRef.current = null;

    if (audioBlob.size > 0) {
      setIsTranscribing(true);
      const transcript = await requestTranscribeAudioBlob(audioBlob, selectedLanguage);
      if (captureVersion !== captureVersionRef.current) return;
      setIsTranscribing(false);
      if (transcript) {
        onTranscript(transcript);
      }
    }
  }, [cleanupAudioAnalyser, onTranscript, selectedLanguage]);

  const startListening = useCallback(async () => {
    if (typeof window === 'undefined') return;
    const captureVersion = ++captureVersionRef.current;
    if (isSpeaking) {
      stopSpeaking();
    }

    const analyserResult = await createAudioAnalyser();
    if (captureVersion !== captureVersionRef.current) {
      if (analyserResult) {
        analyserResult.stream.getTracks().forEach((track) => track.stop());
        await analyserResult.audioCtx.close();
      }
      return;
    }
    if (analyserResult) {
      audioAnalyserRef.current = analyserResult;
      setAnalyser(analyserResult.analyser);
    }

    const onNativeEnd = () => {
      setIsListening(false);
      cleanupAudioAnalyser();
    };

    const { recognition, recorder } = startListeningCapture(
      selectedLanguage,
      onTranscript,
      onNativeEnd,
      analyserResult,
      audioChunksRef,
      handleRecorderStop
    );

    if (recognition) {
      recognitionRef.current = recognition;
      setIsListening(true);
      return;
    }
    if (recorder) {
      mediaRecorderRef.current = recorder;
      setIsListening(true);
      return;
    }

    alert('Microphone recording is not supported in this browser. Please use Chrome, Edge, or Safari.');
    setIsListening(false);
    cleanupAudioAnalyser();
  }, [cleanupAudioAnalyser, handleRecorderStop, isSpeaking, onTranscript, selectedLanguage, stopSpeaking]);

  const toggleListening = useCallback(() => {
    if (isListening) {
      stopListening();
    } else {
      void startListening();
    }
  }, [isListening, startListening, stopListening]);

  return {
    isListening,
    isSpeaking,
    isTranscribing,
    analyser,
    speakText,
    stopSpeaking,
    cancelListening,
    toggleListening,
  };
}

interface LanguageSelectorProps {
  selectedLanguage: Language;
  onSelectLanguage: (lang: Language) => void;
}

const PILOT_LANGUAGES: Language[] = ['en', 'sw', 'fr', 'es', 'pt'];

function LanguageSelector({ selectedLanguage, onSelectLanguage }: LanguageSelectorProps) {
  const { t } = useLanguage();
  return (
    <div className="w-full mb-1">
      <div className="flex items-center justify-between mb-2 px-0.5">
        <div className="flex items-center gap-2 text-xs font-medium text-white/70">
          <Globe className="w-3.5 h-3.5 text-emerald-400" />
          <span className="font-mono  ">{t('ui_talking_assistant_voice_language')}</span>
        </div>
        <span className="text-[10px] font-mono text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
          {t('ui_talking_assistant_24_languages')}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-[#0d1a14]/70 border border-white/[0.08]">
        {PILOT_LANGUAGES.map((code) => {
          const langObj = languages.find((l) => l.code === code);
          const isSelected = selectedLanguage === code;
          return (
            <button
              key={code}
              type="button"
              onClick={() => onSelectLanguage(code)}
              className={`px-2 py-1 text-xs font-medium rounded-lg transition-all flex items-center gap-1 ${
                isSelected
                  ? 'bg-emerald-500 text-slate-950 shadow-md'
                  : 'text-white/60 hover:text-white hover:bg-white/[0.04]'
              }`}
            >
              <span>{langObj?.name}</span>
            </button>
          );
        })}
        <div className="relative ms-auto">
          <select
            aria-label={t('ui_talking_assistant_voice_language')}
            value={selectedLanguage}
            onChange={(e) => onSelectLanguage(e.target.value as Language)}
            className="appearance-none bg-white/[0.03] text-white text-xs font-medium ps-2.5 pe-7 py-1 rounded-lg border border-white/10 hover:border-emerald-500/40 focus:outline-none focus:border-emerald-500 cursor-pointer"
          >
            {languages.map((l) => (
              <option key={l.code} value={l.code}>
                {l.name} ({l.code.toUpperCase()})
              </option>
            ))}
          </select>
          <ChevronDown className="w-3.5 h-3.5 text-white/40 absolute end-2 top-1/2 -translate-y-1/2 pointer-events-none" />
        </div>
      </div>
    </div>
  );
}

interface VoiceOrbProps {
  isListening: boolean;
  isSpeaking: boolean;
  isTranscribing?: boolean;
  onToggle: () => void;
}

function getVoiceOrbStyle(
  isTranscribing?: boolean,
  isListening?: boolean,
  isSpeaking?: boolean
): string {
  if (isTranscribing) {
    return 'bg-teal-600 text-white ring-teal-400/40';
  }
  if (isListening) {
    return 'bg-amber-500 text-slate-950 ring-amber-400/40 scale-105';
  }
  if (isSpeaking) {
    return 'bg-emerald-500 text-slate-950 ring-emerald-400/40';
  }
  return 'bg-emerald-600 hover:bg-emerald-500 text-white';
}

function getVoiceOrbAriaLabel(
  t: Translate,
  isTranscribing?: boolean,
  isListening?: boolean,
  isSpeaking?: boolean
): string {
  if (isTranscribing) return t('ui_talking_assistant_transcribing');
  if (isListening) return t('chat_voice_stop');
  if (isSpeaking) return t('assistant_speaking', { defaultValue: 'Speaking the answer' });
  return t('ui_talking_assistant_tap_to_speak');
}

function getVoiceOrbTitle(t: Translate, isTranscribing?: boolean, isListening?: boolean): string {
  if (isTranscribing) return t('ui_talking_assistant_transcribing');
  if (isListening) return t('chat_voice_stop');
  return t('ui_talking_assistant_tap_to_speak');
}

function getOrbRingBorderClass(isTranscribing?: boolean, isListening?: boolean): string {
  if (isTranscribing) return 'border-teal-400';
  if (isListening) return 'border-amber-400';
  return 'border-emerald-400';
}

function VoiceOrbIcon({
  isTranscribing,
  isListening,
  isSpeaking,
}: {
  isTranscribing?: boolean;
  isListening?: boolean;
  isSpeaking?: boolean;
}) {
  const { t } = useLanguage();
  if (isTranscribing) {
    return (
      <>
        <Loader2 className="w-9 h-9 animate-spin" />
        <span className="text-[10px] font-medium mt-1">{t('ui_talking_assistant_transcribing')}</span>
      </>
    );
  }
  if (isListening) {
    return (
      <>
        <Mic className="w-9 h-9 animate-pulse" />
        <span className="text-[10px] font-medium mt-1">{t('ui_talking_assistant_listening')}</span>
      </>
    );
  }
  if (isSpeaking) {
    return (
      <>
        <Volume2 className="w-9 h-9 animate-bounce" />
        <span className="text-[10px] font-medium mt-1">{t('ui_talking_assistant_speaking')}</span>
      </>
    );
  }
  return (
    <>
      <Mic className="w-9 h-9" />
      <span className="text-[10px] font-medium mt-1">{t('ui_talking_assistant_tap_to_speak')}</span>
    </>
  );
}

function VoiceOrb({ isListening, isSpeaking, isTranscribing, onToggle }: VoiceOrbProps) {
  const { t } = useLanguage();
  const active = isListening || isSpeaking || isTranscribing;
  const ringBorder = getOrbRingBorderClass(isTranscribing, isListening);

  return (
    <div className="my-3 relative flex items-center justify-center">
      {active && (
        <>
          <motion.div
            animate={{ scale: [1, 1.45, 1], opacity: [0.6, 0.1, 0.6] }}
            transition={{ duration: 2, repeat: Infinity, ease: 'easeInOut' }}
            className={`absolute w-44 h-44 rounded-full border-2 ${ringBorder}`}
          />
          <motion.div
            animate={{ scale: [1, 1.8, 1], opacity: [0.4, 0, 0.4] }}
            transition={{ duration: 2.5, repeat: Infinity, ease: 'easeInOut', delay: 0.3 }}
            className={`absolute w-44 h-44 rounded-full border ${ringBorder}`}
          />
        </>
      )}

      <button
        type="button"
        onClick={onToggle}
        disabled={isTranscribing}
        aria-label={getVoiceOrbAriaLabel(t, isTranscribing, isListening, isSpeaking)}
        className={`relative w-28 h-28 rounded-full flex flex-col items-center justify-center transition-all duration-300 shadow-2xl focus:outline-none focus:ring-4 ${getVoiceOrbStyle(
          isTranscribing,
          isListening,
          isSpeaking
        )}`}
        title={getVoiceOrbTitle(t, isTranscribing, isListening)}
      >
        <VoiceOrbIcon
          isTranscribing={isTranscribing}
          isListening={isListening}
          isSpeaking={isSpeaking}
        />
      </button>
    </div>
  );
}

interface WaveformProps {
  isListening: boolean;
  isSpeaking: boolean;
  analyser?: AnalyserNode | null;
}

const BAR_HEIGHTS = [40, 70, 100, 60, 85, 45, 95, 60, 80, 50, 90, 65];

function drawWaveformBars(
  ctx: CanvasRenderingContext2D,
  dataArray: Uint8Array,
  bufferLength: number,
  width: number,
  height: number
) {
  ctx.clearRect(0, 0, width, height);
  const barCount = 16;
  const barWidth = 3;
  const gap = (width - barCount * barWidth) / (barCount - 1);

  for (let i = 0; i < barCount; i++) {
    const dataIndex = Math.floor((i / barCount) * bufferLength);
    const value = dataArray[dataIndex] ?? 0;
    const barHeight = Math.max(4, (value / 255) * height);
    const x = i * (barWidth + gap);
    const y = (height - barHeight) / 2;

    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(x, y, barWidth, barHeight);
  }
}

function WaveformCanvas({ analyser }: { analyser: AnalyserNode }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId: number;
    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    const render = () => {
      animId = requestAnimationFrame(render);
      analyser.getByteFrequencyData(dataArray);
      drawWaveformBars(ctx, dataArray, bufferLength, canvas.width, canvas.height);
    };

    render();
    return () => cancelAnimationFrame(animId);
  }, [analyser]);

  return <canvas ref={canvasRef} width={180} height={32} className="mx-auto" />;
}

function Waveform({ isListening, isSpeaking, analyser }: WaveformProps) {
  if (isListening && analyser) {
    return (
      <div className="h-8 flex items-center justify-center my-2">
        <WaveformCanvas analyser={analyser} />
      </div>
    );
  }

  const active = isListening || isSpeaking;
  const barColor = isListening ? 'bg-amber-400' : isSpeaking ? 'bg-emerald-400' : 'bg-white/15';

  return (
    <div className="h-8 flex items-center justify-center gap-1 my-2">
      {BAR_HEIGHTS.map((h, i) => (
        <motion.div
          key={i}
          animate={active ? { height: [8, (h * 32) / 100, 8] } : { height: 4 }}
          transition={
            active
              ? { duration: 0.8 + (i % 4) * 0.15, repeat: Infinity, ease: 'easeInOut' }
              : { duration: 0.3 }
          }
          className={`w-1 rounded-full transition-colors ${barColor}`}
        />
      ))}
    </div>
  );
}

interface PersonaSelectorProps {
  selectedPersona: VoicePersona;
  onSelectPersona: (p: VoicePersona) => void;
}

function PersonaSelector({ selectedPersona, onSelectPersona }: PersonaSelectorProps) {
  const { t } = useLanguage();
  const personas: Array<{ id: VoicePersona; label: string; icon: React.ElementType; desc: string }> = [
    { id: 'amani', label: 'Amani', icon: Leaf, desc: t('assistant_persona_amani', { defaultValue: 'Warm field agronomist' }) },
    { id: 'baraka', label: 'Baraka', icon: Zap, desc: t('assistant_persona_baraka', { defaultValue: 'Confident extension lead' }) },
    { id: 'zawadi', label: 'Zawadi', icon: Activity, desc: t('assistant_persona_zawadi', { defaultValue: 'Diagnostic specialist' }) },
  ];

  return (
    <div className="w-full my-2">
      <div className="flex items-center justify-between mb-1.5 px-0.5">
        <span className="text-[11px] font-medium text-white/50">
          {t('ui_talking_assistant_voice_persona')}
        </span>
        <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
          {t('ui_talking_assistant_hd_neural')}
        </span>
      </div>
      <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-white/[0.04] border border-white/[0.08]">
        {personas.map((p) => {
          const isSelected = selectedPersona === p.id;
          const Icon = p.icon;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => onSelectPersona(p.id)}
              className={`flex flex-col items-center py-2 px-1.5 rounded-lg text-xs font-medium transition-all ${
                isSelected
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 shadow-sm'
                  : 'text-white/60 hover:text-white/90 hover:bg-white/[0.04] border border-transparent'
              }`}
              title={p.desc}
              aria-pressed={isSelected}
            >
              <Icon className="w-3.5 h-3.5 mb-1 text-emerald-400" />
              <span className="text-[11px] font-medium leading-tight">{p.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

interface AudioControlsProps {
  autoSpeak: boolean;
  isSpeaking: boolean;
  onToggleAutoSpeak: () => void;
  onStopSpeaking: () => void;
}

function AudioControls({
  autoSpeak,
  isSpeaking,
  onToggleAutoSpeak,
  onStopSpeaking,
}: AudioControlsProps) {
  const { t } = useLanguage();
  return (
    <div className="w-full mt-2 pt-2 border-t border-white/[0.08] flex items-center justify-between text-xs text-white/70">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onToggleAutoSpeak}
          className="flex items-center gap-1.5 hover:text-white transition-colors"
        >
          {autoSpeak ? (
            <Volume2 className="w-4 h-4 text-emerald-400" />
          ) : (
            <VolumeX className="w-4 h-4 text-white/40" />
          )}
          <span>{t('ui_talking_assistant_auto_voice_playback')} {autoSpeak ? 'ON' : 'OFF'}</span>
        </button>
      </div>

      {isSpeaking && (
        <button
          type="button"
          onClick={onStopSpeaking}
          className="px-2 py-1 rounded bg-rose-500/20 text-rose-300 border border-rose-500/30 hover:bg-rose-500/30 text-[11px] font-medium"
        >
          {t('ui_talking_assistant_stop_audio')}
        </button>
      )}
    </div>
  );
}

interface ActiveContextBannerProps {
  slots: AgronomicEntitySlots;
  onClear: () => void;
}

function ActiveContextBanner({ slots, onClear }: ActiveContextBannerProps) {
  const { t } = useLanguage();
  const activeEntries = Object.entries(slots).filter(([_, v]) => Boolean(v));
  if (activeEntries.length === 0) return null;

  return (
    <div className="mb-3 px-3 py-2 rounded-lg bg-emerald-950/40 border border-emerald-500/30 flex items-center justify-between gap-2 text-xs">
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="text-emerald-400 font-medium text-[10px]">
          {t('ui_talking_assistant_active_context')}
        </span>
        {slots.crop && (
          <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
            {slots.crop}
          </span>
        )}
        {slots.pest_disease && (
          <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/25">
            {slots.pest_disease}
          </span>
        )}
        {slots.field_size && (
          <span className="px-2 py-0.5 rounded bg-teal-500/15 text-teal-300 border border-teal-500/25">
            {slots.field_size}
          </span>
        )}
        {slots.soil_profile && (
          <span className="px-2 py-0.5 rounded bg-purple-500/15 text-purple-300 border border-purple-500/25">
            {slots.soil_profile}
          </span>
        )}
        {slots.location_climate && (
          <span className="px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/25">
            {slots.location_climate}
          </span>
        )}
      </div>
      <button
        type="button"
        onClick={onClear}
        className="text-white/50 hover:text-white inline-flex items-center gap-1 text-[11px] shrink-0"
        title={t('assistant_reset', { defaultValue: 'Start a new conversation' })}
      >
        <RotateCcw className="w-3 h-3" />
        <span>{t('ui_talking_assistant_reset')}</span>
      </button>
    </div>
  );
}

interface HandoffCardProps {
  onHandoff: () => void;
}

function HandoffCard({ onHandoff }: HandoffCardProps) {
  const { t } = useLanguage();
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="mb-4 p-3 rounded-lg bg-white/[0.03] border border-slate-800 flex flex-col items-start gap-3 shadow-sm"
    >
      <div className="flex items-center gap-2.5">
        <div className="w-7 h-7 rounded-lg bg-emerald-500/10 text-emerald-400 flex items-center justify-center shrink-0">
          <ShieldCheck className="w-4 h-4" />
        </div>
        <div className="text-xs">
          <p className="font-medium text-white">{t('ui_talking_assistant_save_this_diagnostic_advisory')}</p>
          <p className="text-white/60 text-[11px]">
            {t('ui_talking_assistant_generate_an_official_field_visit_rep')}
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={onHandoff}
        className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-xs transition-colors flex items-center gap-1 shrink-0 shadow-sm"
      >
        <span>{t('ui_talking_assistant_sign_up_free')}</span>
        <ChevronRight className="w-3.5 h-3.5" />
      </button>
    </motion.div>
  );
}

interface ChatMessageProps {
  msg: Message;
  onSpeak: (text: string, lang: Language) => void;
}

function ChatMessage({ msg, onSpeak }: ChatMessageProps) {
  const { t } = useLanguage();
  const isUser = msg.sender === 'user';
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      className={`flex items-start gap-3 ${isUser ? 'flex-row-reverse' : ''}`}
    >
      <div
        className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
          isUser
            ? 'bg-emerald-600/30 border border-emerald-500/40 text-emerald-300'
            : 'bg-teal-500/20 border border-teal-500/30 text-teal-300'
        }`}
      >
        {isUser ? <User className="w-4 h-4" /> : <Bot className="w-4 h-4" />}
      </div>

      <div
        className={`min-w-0 flex-1 max-w-[calc(100%-2.75rem)] rounded-lg px-3 py-3 text-sm leading-relaxed [overflow-wrap:anywhere] ${
          isUser
            ? 'bg-emerald-600 text-white rounded-se-none'
            : 'bg-[#0d1a14]/80 border border-white/[0.08] text-white/90 rounded-ss-none'
        }`}
      >
        <p>{msg.text}</p>

        {msg.sourceBadge && (
          <div className="mt-2 pt-2 border-t border-white/[0.08] flex items-center justify-between text-[11px] text-emerald-400/90 font-mono">
            <span className="min-w-0 truncate" title={msg.sourceBadge}>{t('ui_talking_assistant_source', { sourceBadge: msg.sourceBadge })}</span>
            <button
              type="button"
              onClick={() => onSpeak(msg.text, msg.language ?? 'en')}
              className="ms-2 shrink-0 hover:text-emerald-300 inline-flex items-center gap-1 font-sans text-xs"
              title={t('assistant_listen_again', { defaultValue: 'Listen to this answer again' })}
            >
              <Volume2 className="w-3.5 h-3.5" />
              <span>{t('ui_talking_assistant_listen')}</span>
            </button>
          </div>
        )}
      </div>
    </motion.div>
  );
}

interface QuestionChipsProps {
  onSelect: (item: SampleQuestion) => void;
  expanded: boolean;
}

function QuestionChips({ onSelect, expanded }: QuestionChipsProps) {
  const { t } = useLanguage();
  return (
    <details open={expanded} className="mt-4 mb-2">
      <summary className="min-h-[44px] cursor-pointer text-xs font-medium text-white/70 flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400">
        <HelpCircle className="w-3.5 h-3.5 text-emerald-400" />
        <span>{t('ui_talking_assistant_suggested_questions')}</span>
        <ChevronDown className="ms-auto h-4 w-4" aria-hidden="true" />
      </summary>
      <div className="flex flex-wrap gap-2">
        {SAMPLE_QUESTIONS.map((item, idx) => (
          <button
            type="button"
            key={idx}
            onClick={() => onSelect(item)}
            className="px-2.5 py-1.5 rounded-lg bg-white/[0.04] hover:bg-emerald-500/10 border border-white/[0.08] hover:border-emerald-500/30 text-xs text-white/75 hover:text-white transition-all text-start flex items-center gap-1.5 group"
          >
            <span className="group-hover:text-emerald-300">{item.label}</span>
          </button>
        ))}
      </div>
    </details>
  );
}

const PLACEHOLDERS: Partial<Record<Language, string>> = {
  sw: 'Uliza swali kuhusu kilimo, udongo, au hali ya hewa...',
  fr: 'Posez une question sur le diagnostic des cultures, le sol ou la météo...',
  es: 'Haga una pregunta sobre diagnóstico de cultivos, suelo o clima...',
  pt: 'Faça uma pergunta sobre diagnóstico de culturas, solo ou clima...',
  zu: 'Buza umbuzo mayelana nezitshalo, umhlabathi noma isimo sezulu...',
  ar: 'اطرح سؤالاً حول تشخيص المحاصيل أو التربة أو الطقس...',
  hi: 'फसल निदान, मिट्टी या मौसम के बारे में प्रश्न पूछें...',
};

interface ChatInputFormProps {
  inputText: string;
  isListening: boolean;
  isLoading: boolean;
  isTranscribing?: boolean;
  selectedLanguage: Language;
  onChangeInput: (val: string) => void;
  onSubmit: () => void;
  onToggleListening: () => void;
}

function ChatInputForm({
  inputText,
  isListening,
  isLoading,
  isTranscribing,
  selectedLanguage,
  onChangeInput,
  onSubmit,
  onToggleListening,
}: ChatInputFormProps) {
  const { t } = useLanguage();
  const placeholder =
    PLACEHOLDERS[selectedLanguage] ??
    t('assistant_placeholder', { defaultValue: 'Ask about crops, pests, soil or the weather' });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      className="relative flex items-center gap-2"
    >
      <input
        type="text"
        aria-label={t('ai_agronomist_question')}
        value={inputText}
        disabled={isLoading || isTranscribing}
        onChange={(e) => onChangeInput(e.target.value)}
        placeholder={placeholder}
        className="w-full px-4 py-3 rounded-lg bg-[#0d1a14]/90 border border-white/[0.12] text-sm text-white placeholder-white/40 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 transition-all pe-28 disabled:opacity-50"
      />

      <div className="absolute end-2 flex items-center gap-1">
        <button
          type="button"
          onClick={onToggleListening}
          disabled={isTranscribing}
          aria-label={isListening ? t('chat_voice_stop') : t('assistant_speak_question', { defaultValue: 'Speak your question' })}
          className={`flex h-11 w-11 items-center justify-center rounded-lg transition-all ${
            isListening
              ? 'bg-amber-500 text-slate-950 animate-pulse'
              : isTranscribing
              ? 'bg-teal-500/20 text-teal-300'
              : 'hover:bg-white/10 text-white/60 hover:text-white'
          }`}
          title={isTranscribing ? t('ui_talking_assistant_transcribing') : isListening ? t('chat_voice_stop') : t('assistant_speak_question', { defaultValue: 'Speak your question' })}
        >
          {isTranscribing ? (
            <Loader2 className="w-4 h-4 animate-spin text-teal-400" />
          ) : isListening ? (
            <MicOff className="w-4 h-4" />
          ) : (
            <Mic className="w-4 h-4" />
          )}
        </button>

        <button
          type="submit"
          disabled={!inputText.trim() || isLoading || isTranscribing}
          aria-label={t('chat_send_message')}
          className="flex h-11 w-11 items-center justify-center rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:hover:bg-emerald-600 text-white transition-all"
          title={t('chat_send_message')}
        >
          {isLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
        </button>
      </div>
    </form>
  );
}

export interface TalkingAssistantProps {
  defaultOpen?: boolean;
  className?: string;
}

function getNextAssistantTab(tab: 'chat' | 'voice', key: string): 'chat' | 'voice' | null {
  if (key === 'Home') return 'chat';
  if (key === 'End') return 'voice';
  if (key === 'ArrowLeft' || key === 'ArrowRight') return tab === 'chat' ? 'voice' : 'chat';
  return null;
}

export function TalkingAssistant({ defaultOpen = false, className = '' }: TalkingAssistantProps = {}) {
  const { t, language: pageLanguage } = useLanguage();
  // The assistant speaks the pilot languages; it starts in the page's language when it can.
  const startLanguage: Language = PILOT_LANGUAGES.includes(pageLanguage as Language) ? (pageLanguage as Language) : 'en';
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [activeTab, setActiveTab] = useState<'chat' | 'voice'>('chat');
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;

  useEffect(() => () => {
    isOpenRef.current = false;
  }, []);

  useEffect(() => {
    const handleHash = () => {
      if (window.location.hash === '#talking-assistant') {
        setIsOpen(true);
      }
    };
    const handleOpenEvent = () => setIsOpen(true);
    window.addEventListener('hashchange', handleHash);
    window.addEventListener('open-talking-assistant', handleOpenEvent);
    if (window.location.hash === '#talking-assistant') {
      setIsOpen(true);
    }
    return () => {
      window.removeEventListener('hashchange', handleHash);
      window.removeEventListener('open-talking-assistant', handleOpenEvent);
    };
  }, []);
  const [messages, setMessages] = useState<Message[]>([
    {
      id: 'welcome',
      sender: 'assistant',
      text: t('assistant_welcome', { defaultValue: 'Hello! I am the GPExts farm assistant. Speak into your microphone or type a question about crops, pests, soil or the weather.' }),
      language: pageLanguage as Language,
      sourceBadge: 'GPExts',
      timestamp: t('assistant_just_now', { defaultValue: 'Just now' }),
    },
  ]);
  const [inputText, setInputText] = useState('');
  const [selectedLanguage, setSelectedLanguage] = useState<Language>(startLanguage);
  const [selectedPersona, setSelectedPersona] = useState<VoicePersona>('amani');
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [entitySlots, setEntitySlots] = useState<AgronomicEntitySlots>({
    crop: null,
    pest_disease: null,
    field_size: null,
    location_climate: null,
    soil_profile: null,
  });

  const messagesEndRef = useRef<HTMLDivElement>(null);

  const handleDispatchAssistantTurn = useCallback(
    async (
      query: string,
      lang: Language,
      activeSlots: AgronomicEntitySlots,
      speakFn: (t: string, l: Language) => void
    ) => {
      // Every advisory uses the backend's grounding and safety policy.
      setIsLoading(true);
      const apiResult = await fetchPublicDemoAdvisory(query, messages, lang, activeSlots, t);
      setIsLoading(false);

      const assistantMsg: Message = {
        id: `assistant-${Date.now()}`,
        sender: 'assistant',
        text: apiResult.text,
        language: lang,
        sourceBadge: apiResult.source,
        citations: apiResult.citations,
        timestamp: new Date().toLocaleTimeString(appLocale(), { hour: '2-digit', minute: '2-digit' }),
      };

      const updated = apiResult.entitySlots ?? activeSlots;
      setEntitySlots(updated);
      setMessages((prev) => {
        const next = [...prev, assistantMsg];
        void persistSessionState(next, updated);
        return next;
      });

      if (autoSpeak && isOpenRef.current) {
        speakFn(apiResult.text, lang);
      }
    },
    [autoSpeak, messages, t]
  );

  const handleSendMessageRef = useRef<(textToSend?: string) => void>(() => {});

  const {
    isListening,
    isSpeaking,
    isTranscribing,
    analyser,
    speakText,
    stopSpeaking,
    cancelListening,
    toggleListening,
  } = useSpeechController({
    selectedLanguage,
    selectedPersona,
    onTranscript: (transcript: string) => {
      if (isOpenRef.current) handleSendMessageRef.current(transcript);
    },
  });

  const handleClose = useCallback(() => {
    isOpenRef.current = false;
    stopSpeaking();
    cancelListening();
    setIsOpen(false);
    if (typeof window !== 'undefined' && window.location.hash === '#talking-assistant') {
      try {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      } catch {
        // Ignore environments where history manipulation is restricted
      }
    }
  }, [cancelListening, stopSpeaking]);

  const handleSendMessage = useCallback(
    (textToSend?: string, overrideLang?: Language) => {
      const query = (textToSend || inputText).trim();
      if (!query || isLoading) return;
      setActiveTab('chat');
      const lang = overrideLang ?? selectedLanguage;

      const userMsg: Message = {
        id: `user-${Date.now()}`,
        sender: 'user',
        text: query,
        language: lang,
        timestamp: new Date().toLocaleTimeString(appLocale(), { hour: '2-digit', minute: '2-digit' }),
      };

      const updatedSlots = extractSlots(query, entitySlots);
      setEntitySlots(updatedSlots);

      setMessages((prev) => {
        const next = [...prev, userMsg];
        void persistSessionState(next, updatedSlots);
        return next;
      });

      setInputText('');
      void handleDispatchAssistantTurn(query, lang, updatedSlots, speakText);
    },
    [entitySlots, handleDispatchAssistantTurn, inputText, isLoading, selectedLanguage, speakText]
  );

  handleSendMessageRef.current = handleSendMessage;

  useEffect(() => {
    const thread = messagesEndRef.current?.parentElement;
    if (thread) {
      thread.scrollTop = messages.length > 1 ? thread.scrollHeight : 0;
    }
  }, [messages, isLoading, isOpen, activeTab]);

  const handleSelectPrompt = useCallback(
    (item: SampleQuestion) => {
      setSelectedLanguage(item.lang);
      handleSendMessage(item.text, item.lang);
    },
    [handleSendMessage]
  );

  const handleClearContext = useCallback(() => {
    setEntitySlots({
      crop: null,
      pest_disease: null,
      field_size: null,
      location_climate: null,
      soil_profile: null,
    });
  }, []);

  const handleHandoff = useCallback(() => {
    window.location.href = '/register';
  }, []);

  const userTurnCount = messages.filter((m) => m.sender === 'user').length;
  const showHandoff = userTurnCount >= 2;

  return (
    <FloatingAssistantShell
      isOpen={isOpen}
      onOpen={() => setIsOpen(true)}
      onClose={handleClose}
      className={className}
    >
      <div className="flex shrink-0 items-center gap-1 border-b border-white/10 px-4 py-2" role="tablist" aria-label={t('assistant_mode', { defaultValue: 'Assistant mode' })}>
        {(['chat', 'voice'] as const).map((tab) => (
          <button
            key={tab}
            id={`assistant-${tab}-tab`}
            type="button"
            role="tab"
            aria-selected={activeTab === tab}
            aria-controls={`assistant-${tab}-panel`}
            tabIndex={activeTab === tab ? 0 : -1}
            onClick={() => setActiveTab(tab)}
            onKeyDown={(event) => {
              const nextTab = getNextAssistantTab(tab, event.key);
              if (nextTab) {
                event.preventDefault();
                setActiveTab(nextTab);
                document.getElementById(`assistant-${nextTab}-tab`)?.focus();
              }
            }}
            className={`flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-lg text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${activeTab === tab ? 'bg-emerald-500/15 text-emerald-300' : 'text-white/65 hover:bg-white/5 hover:text-white'}`}
          >
            {tab === 'chat' ? <Bot className="h-4 w-4" aria-hidden="true" /> : <Mic className="h-4 w-4" aria-hidden="true" />}
            {tab === 'chat' ? 'Chat' : 'Voice'}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4" hidden={activeTab !== 'voice'} role="tabpanel" id="assistant-voice-panel" aria-labelledby="assistant-voice-tab">
        <div className="flex flex-col items-center gap-3">
            <LanguageSelector
              selectedLanguage={selectedLanguage}
              onSelectLanguage={setSelectedLanguage}
            />

            <VoiceOrb
              isListening={isListening}
              isSpeaking={isSpeaking}
              isTranscribing={isTranscribing}
              onToggle={toggleListening}
            />

            <Waveform isListening={isListening} isSpeaking={isSpeaking} analyser={analyser} />

            <PersonaSelector
              selectedPersona={selectedPersona}
              onSelectPersona={setSelectedPersona}
            />

            <AudioControls
              autoSpeak={autoSpeak}
              isSpeaking={isSpeaking}
              onToggleAutoSpeak={() => setAutoSpeak((prev) => !prev)}
              onStopSpeaking={stopSpeaking}
            />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4" hidden={activeTab !== 'chat'} role="tabpanel" id="assistant-chat-panel" aria-labelledby="assistant-chat-tab">
        <ActiveContextBanner slots={entitySlots} onClear={handleClearContext} />
        <div className="space-y-4">
                <AnimatePresence initial={false}>
                  {messages.map((msg) => (
                    <ChatMessage key={msg.id} msg={msg} onSpeak={speakText} />
                  ))}
                </AnimatePresence>

                {isLoading && (
                  <div className="flex items-center gap-2 text-xs text-emerald-400 py-1 font-mono">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>{t('ui_talking_assistant_agronomic_engine_consulting_knowledg')}</span>
                  </div>
                )}
        </div>
        {showHandoff && <HandoffCard onHandoff={handleHandoff} />}
        <QuestionChips onSelect={handleSelectPrompt} expanded={messages.length === 1} />
        <div ref={messagesEndRef} />
      </div>
      <div className="shrink-0 border-t border-white/10 bg-white/[0.03] p-3">
              <ChatInputForm
                inputText={inputText}
                isListening={isListening}
                isLoading={isLoading}
                isTranscribing={isTranscribing}
                selectedLanguage={selectedLanguage}
                onChangeInput={setInputText}
                onSubmit={handleSendMessage}
                onToggleListening={toggleListening}
              />
      </div>
    </FloatingAssistantShell>
  );
}
