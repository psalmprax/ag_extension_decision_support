import apiClient from './client';
import { saveBlob } from '@/lib/saveBlob';
import { appLanguage } from '@/lib/appLocale';

export interface KnowledgeArticle {
  id: string;
  title: string;
  content: string;
  category?: string;
  crop?: string;
  score?: number;
  metadata?: Record<string, unknown>;
}

export interface SearchResponse {
  success: boolean;
  data: {
    articles: KnowledgeArticle[];
    total: number;
  };
}

export interface ContextItem {
  content: string;
  source?: string;
  score?: number;
  metadata?: {
    title?: string;
    sourceUrl?: string;
    crop?: string;
    category?: string;
  };
}

export interface KnowledgeKPI {
  label: string;
  value: string;
  status: 'good' | 'warning' | 'critical';
  trend?: string;
}

export interface KnowledgeChart {
  type: 'bar' | 'line' | 'pie' | 'area';
  title: string;
  data: Array<{ label: string; value: number }>;
}

export interface Citation {
  sourceId: string;
  title: string;
  category: string;
  excerpt: string;
  score: number;
}

export type KnowledgeEvidenceStatus = 'verified_sources' | 'context_only' | 'no_verified_source' | 'unverified';

export interface AskResponse {
  success: boolean;
  error?: string;
  data: {
    answer: string;
    /** Signed by the server for the person who asked, so they can share the answer into a chat. */
    shareToken?: string;
    /** The language the answer was asked for (set by askAI, not by the server). */
    language?: string;
    answerMode?: 'generated' | 'extractive' | 'unavailable';
    contextUsed: ContextItem[];
    cached?: boolean;
    citations?: Citation[];
    evidenceStatus?: KnowledgeEvidenceStatus;
    visuals?: {
      kpis?: KnowledgeKPI[];
      charts?: KnowledgeChart[];
      images?: Array<{ url: string; caption?: string }>;
      videos?: Array<{ url: string; caption?: string }>;
    };
    dailyLimit?: number;
    dailyRemaining?: number;
    limitReached?: boolean;
  };
}

function knowledgeSearchPath(query: string, category?: string, crop?: string, v2 = true): string {
  const params = new URLSearchParams();
  if (query) params.append('q', query);
  if (category) params.append('category', category);
  if (crop) params.append('crop', crop);
  if (v2) params.append('v2', 'true');
  return `/knowledge/search?${params.toString()}`;
}

export const searchKnowledge = async (
  query: string,
  category?: string,
  crop?: string,
  v2: boolean = true
): Promise<SearchResponse> => {
  const response = await apiClient.get<SearchResponse>(knowledgeSearchPath(query, category, crop, v2));
  return response.data;
};

/**
 * A keyword search hit as the API sends it. Searching with a term returns the title and
 * category inside `metadata`; listing without one returns article rows with them at the top
 * level. Either may be missing, so a hit is not yet a `KnowledgeArticle`.
 */
export interface KnowledgeSearchHit {
  id: string;
  content?: string;
  title?: string;
  category?: string;
  score?: number;
  metadata?: { title?: unknown; category?: unknown; [key: string]: unknown };
}

export interface KnowledgeSearchHitsResponse {
  success: boolean;
  data?: { articles?: KnowledgeSearchHit[]; total?: number };
}

/** Keyword search for quick lookups, such as the app-wide search box. */
export const searchKnowledgeHits = async (query: string): Promise<KnowledgeSearchHitsResponse> => {
  const response = await apiClient.get<KnowledgeSearchHitsResponse>(knowledgeSearchPath(query, undefined, undefined, false));
  return response.data;
};

export interface Attachment {
  type: 'image' | 'file' | 'audio';
  data: string;
  name?: string;
  mimeType?: string;
}

export const askAI = async (
  question: string,
  attachments?: Attachment[],
  options?: { bypassCache?: boolean; country?: string; language?: string }
): Promise<AskResponse> => {
  // Answers come back in the language the person reads the app in, never one the model picks.
  const language = options?.language ?? appLanguage();
  const response = await apiClient.post<AskResponse>('/knowledge/ask', {
    question,
    attachments,
    bypassCache: options?.bypassCache,
    country: options?.country,
    language,
  });
  // The answer remembers the language it was asked for, e.g. so it is read aloud in that language.
  return response.data?.data ? { ...response.data, data: { ...response.data.data, language } } : response.data;
};

export const downloadKnowledgePack = async (region?: string, limit = 200): Promise<void> => {
  const params = new URLSearchParams({ limit: String(limit) });
  if (region) params.set('region', region);
  const response = await apiClient.get(`/knowledge/offline-pack?${params.toString()}`, { responseType: 'blob' });
  saveBlob(response.data as Blob, `knowledge-pack-${region || 'global'}.json`);
};

export const fetchKnowledgeHistory = async () => {
  const { data } = await apiClient.get('/knowledge/history');
  return data;
};

/** `/knowledge/stats`: what people ask about. Postgres counts can arrive as strings. */
export interface KnowledgeSearchStats {
  crops?: Array<{ crop: string | null; count: string | number }>;
  categories?: Array<{ category: string | null; count: string | number }>;
  totalQueries?: number;
  cachedQueries?: number;
  totalArticles?: number;
  embeddedArticles?: number;
}

export const fetchKnowledgeStats = async () => {
  const { data } = await apiClient.get('/knowledge/stats');
  return data;
};

export interface KnowledgeQuotaData {
  allowed: boolean;
  current: number;
  limit: number;
  remaining: number;
  isFree: boolean;
}

export const fetchKnowledgeQuota = async (): Promise<{ success: boolean; data: KnowledgeQuotaData }> => {
  const { data } = await apiClient.get('/knowledge/quota');
  return data;
};

export interface TranslationResponse {
  translatedText: string;
  targetLanguage: string;
  sourceLanguage?: string;
  cached?: boolean;
}

export const translateContent = async (
  text: string,
  targetLanguage: string,
  sourceLanguage = 'en'
): Promise<{ success: boolean; data: TranslationResponse }> => {
  const { data } = await apiClient.post('/language/translate', {
    text,
    targetLanguage,
    sourceLanguage,
  });
  return data;
};
