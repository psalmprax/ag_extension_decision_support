import React from 'react';
import { CheckCircle, CloudOff, ImageOff, Leaf, MessageSquare, ShieldAlert, Sprout } from 'lucide-react';
import type { DiagnosisStepKey } from '@ag-extension/shared/api';
import type { DiagnosticProvenance, DiseaseDiagnosis, DiagnosticReviewStatus } from '../../api/diseaseService';
import { DiseaseSaliencyCanvas } from '@/components/canvas-ui/DiseaseSaliencyCanvas';
import { useLanguage } from '@/lib/LanguageContext';
import type { DiagnosisValidation } from '@/components/diagnosisTests/DiagnosisValidationNote';
import { PossibleCause } from '@/components/diagnosis/PossibleCause';
import { ResultWarning, type ResultAudience } from '@/components/diagnosis/ResultWarning';
import { ResultSteps } from '@/components/diagnosis/ResultSteps';
import { farmerSteps } from '@/components/diagnosis/farmerSteps';
import { FieldCheck } from '@/components/diagnosis/FieldCheck';
import { TranslationNotice } from '@/components/diagnosis/TranslationNotice';
import { useHowSure } from '@/hooks/useHowSure';
import { useTranslatedTexts } from '@/hooks/useTranslatedTexts';
import { useAppStore } from '@/store/useAppStore';
import { photoFile, usePhotoCheckHandoff } from '@/store/photoCheckHandoff';
import { cleanDiagnosisLabel, labelInSentence } from '@ag-extension/shared/api';
import { PRIMARY_BUTTON } from '@/components/ui/controlStyles';
import { PANEL_HEADING } from './panelHeading';

export interface ImageAnalysisData {
  overallHealth: string;
  diseases: DiseaseDiagnosis[];
  nutrientDeficiencies?: string[];
  recommendations: string[];
  detectedCrop?: string | null;
  stepKeys?: DiagnosisStepKey[];
  confidence: number;
  reviewStatus: DiagnosticReviewStatus;
  provenance: DiagnosticProvenance;
  validation?: DiagnosisValidation | null;
}

const PANEL = 'p-5 rounded-lg bg-slate-50 dark:bg-white/[0.04] border border-slate-900/[0.08] dark:border-white/[0.08] space-y-4';
const UNAVAILABLE = 'Analysis was unavailable; do not treat this as a diagnosis';

function sourceLabel({ source, provider }: DiagnosticProvenance): string {
  return provider && !source.toLowerCase().includes(provider.toLowerCase()) ? `${source} (${provider})` : source;
}

const sameCrop = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The crop the check saw, and a nudge when it is not the crop that was typed. */
const CropInPhoto: React.FC<{ detected: string; shown: string; typed?: string }> = ({ detected, shown, typed }) => {
  const { t } = useLanguage();
  return (
    <p className="flex items-start gap-2 text-sm text-slate-800 dark:text-theme-text-secondary">
      <Sprout className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
      <span>
        {t('diag_crop_in_photo', { defaultValue: 'Crop in the photo: {crop}', crop: shown })}
        {typed && !sameCrop(typed, detected) && (
          <span className="block text-amber-800 dark:text-amber-300">
            {t('diag_crop_mismatch', { defaultValue: 'You entered {typed}. Check the crop before you rely on this result.', typed })}
          </span>
        )}
      </span>
    </p>
  );
};

/** The photo waits on this device for a connection. */
const QueuedResult: React.FC = () => {
  const { t } = useLanguage();
  return (
    <div className={`${PANEL} border-amber-500/40`}>
      <div className="flex items-center gap-2 p-2.5 rounded-md bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300 text-xs">
        <CloudOff className="w-4 h-4 text-amber-400 shrink-0" />
        <span>{t('ui_image_analysis_tab_offline_diagnosis_pending_connectivi')}</span>
      </div>
      <p className="text-xs text-slate-700 dark:text-theme-text-secondary leading-relaxed">{t('ui_image_analysis_tab_there_is_no_on_device_ai_model_so_no')}</p>
      <p className="text-[11px] text-slate-400 leading-relaxed">{t('ui_image_analysis_tab_the_photo_has_been_queued_and_will_b')}</p>
    </div>
  );
};

/** Nothing to show until a photo is checked: no example picture that could pass for a result. */
const EmptyResult: React.FC = () => {
  const { t } = useLanguage();
  return (
    <div className={PANEL}>
      <h3 className={PANEL_HEADING}>{t('diagnosis_result_title', { defaultValue: 'Result' })}</h3>
      <div className="flex flex-col items-center justify-center gap-3 py-12 text-center">
        <ImageOff className="w-8 h-8 text-slate-400" aria-hidden="true" />
        <p className="text-sm text-slate-600 dark:text-theme-text-muted max-w-xs">{t('ui_image_analysis_tab_upload_a_specimen_photo_on_the_left')}</p>
      </div>
    </div>
  );
};

/** Plant health and how sure the check is; the source only for officers (a provider name means nothing to a farmer). */
const HealthSummary: React.FC<{ needsReview: boolean; health: string; sure: string; source: string | null }> = ({ needsReview, health, sure, source }) => {
  const { t } = useLanguage();
  return (
    <div className="p-3.5 rounded-lg bg-white dark:bg-theme-bg-primary border border-slate-900/[0.08] dark:border-white/[0.08] space-y-1">
      <div className="flex items-center gap-2">
        {needsReview
          ? <Leaf className="w-4 h-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          : <CheckCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />}
        <h4 className="text-sm font-medium text-slate-900 dark:text-theme-text-primary">{t('diag_plant_health', { defaultValue: 'Plant health: {health}', health })}</h4>
      </div>
      <p className="text-xs text-slate-700 dark:text-theme-text-secondary">{sure}</p>
      {source && <p className="text-xs text-slate-600 dark:text-theme-text-muted">{t('ui_image_analysis_tab_source')} {source}</p>}
    </div>
  );
};

/** The photo test result, when the check passed it for this crop and problem. */
function measuredFrom(validation?: DiagnosisValidation | null): { samples: number; right: number } | undefined {
  return validation?.status === 'tested' && validation.accuracy !== null
    ? { samples: validation.samples, right: Math.round(validation.accuracy * 100) }
    : undefined;
}

/** Takes the photo and a short summary to My officer, where the farmer reads, changes and sends it. */
const AskOfficerButton: React.FC<{ crop: string; likeliest?: DiseaseDiagnosis; health: string; imagePreview: string | null }> = ({ crop, likeliest, health, imagePreview }) => {
  const { t } = useLanguage();
  const setActiveTab = useAppStore(s => s.setActiveTab);
  const setHandoff = usePhotoCheckHandoff(s => s.setHandoff);
  const handOver = async () => {
    const cropName = crop || t('diag_my_crop', { defaultValue: 'crop' });
    const text = likeliest
      ? t('diag_officer_message', {
          defaultValue: 'I checked a photo of my {crop}. The check says it may be {disease} ({percent}% sure). Can you confirm what it is?',
          crop: cropName, disease: labelInSentence(cleanDiagnosisLabel(likeliest.disease)), percent: Math.round(likeliest.confidence * 100),
        })
      : t('diag_officer_message_no_cause', {
          defaultValue: 'I checked a photo of my {crop}. The check found no clear cause (plant health: {health}). Can you take a look?',
          crop: cropName, health,
        });
    setHandoff({ text, photo: await photoFile(imagePreview) });
    setActiveTab('officerchat');
  };
  return (
    <button type="button" className={`${PRIMARY_BUTTON} w-full justify-center`} onClick={() => void handOver()}>
      <MessageSquare className="w-4 h-4" aria-hidden="true" />
      {t('diag_ask_my_officer', { defaultValue: 'Ask my officer about this' })}
    </button>
  );
};

/** What a photo check found, worded for a farmer (short, what to do today) or an officer (everything). */
export const AnalysisResultsHUD: React.FC<{
  imageAnalysis: ImageAnalysisData | null;
  imagePreview: string | null;
  offlineQueued: boolean;
  getSeverityColor: (s: string) => string;
  /** The crop the person typed, if any. */
  cropType?: string;
}> = ({ imageAnalysis, imagePreview, offlineQueued, cropType }) => {
  const { t } = useLanguage();
  const howSure = useHowSure();
  const audience: ResultAudience = useAppStore(s => s.user?.role) === 'farmer' ? 'farmer' : 'officer';
  const nutrients = imageAnalysis?.nutrientDeficiencies ?? [];
  const crop = imageAnalysis?.detectedCrop ?? '';
  // Steps with keys use the app's own translations; only the rest goes to machine translation.
  const fallbackSteps = imageAnalysis?.stepKeys?.length ? [] : imageAnalysis?.recommendations ?? [];
  const translation = useTranslatedTexts(imageAnalysis ? [imageAnalysis.overallHealth, crop, ...nutrients, ...fallbackSteps] : []);
  const [shownHealth, shownCrop, ...shownLists] = translation.texts;
  const shownNutrients = shownLists.slice(0, nutrients.length);
  const shownSteps = shownLists.slice(nutrients.length);

  if (offlineQueued) return <QueuedResult />;
  if (!imageAnalysis) return <EmptyResult />;

  const unavailable = imageAnalysis.recommendations.includes(UNAVAILABLE);
  const needsReview = imageAnalysis.reviewStatus === 'needs_expert_review' || imageAnalysis.provenance.evidenceStatus !== 'verified_source';
  const isFarmer = audience === 'farmer';
  // Surest first: the photo test result (validation) is about the top answer.
  const [likeliest, ...others] = imageAnalysis.diseases.toSorted((a, b) => b.confidence - a.confidence);
  const measured = measuredFrom(imageAnalysis.validation);
  const stepKeys = isFarmer ? farmerSteps(imageAnalysis.stepKeys) : imageAnalysis.stepKeys;
  const signsOf = (disease: DiseaseDiagnosis) => (Array.isArray(disease.symptoms) ? disease.symptoms : []);
  const cause = (disease: DiseaseDiagnosis) => {
    // Officers check a cause with an entry in the disease list against its known signs, in the cause's card.
    const reference = isFarmer ? undefined : disease.reference;
    return (
      <PossibleCause
        key={disease.disease}
        disease={disease.disease}
        confidence={disease.confidence}
        severity={disease.severity}
        description={disease.description}
        symptoms={!isFarmer && !reference ? signsOf(disease) : undefined}
        confirmedBySource={disease.reviewStatus !== 'needs_expert_review' && disease.provenance.evidenceStatus === 'verified_source'}
        measured={disease === likeliest ? measured : undefined}
      >
        {reference && <FieldCheck seen={signsOf(disease)} reference={reference} />}
      </PossibleCause>
    );
  };
  const nutrientList = nutrients.length > 0 && (
    <div className="space-y-2">
      <h4 className="text-sm font-medium text-slate-900 dark:text-theme-text-primary">{t('ui_image_analysis_tab_possible_nutrient_issues_unconfirmed')}</h4>
      <ul className="list-disc ps-5 space-y-1 text-sm text-slate-700 dark:text-theme-text-secondary">
        {shownNutrients.map((observation, index) => <li key={index}>{observation}</li>)}
      </ul>
      <p className="text-xs text-slate-600 dark:text-theme-text-muted">{t('ui_image_analysis_tab_appearance_alone_cannot_confirm_a_de')}</p>
    </div>
  );

  return (
    <div className={PANEL}>
      {/* A saved result opened from the history has no photo: the photo is not kept. */}
      {imagePreview && (
        <div className="rounded-lg p-2 bg-white dark:bg-theme-bg-primary border border-slate-900/[0.08] dark:border-white/[0.08]">
          <DiseaseSaliencyCanvas imageSrc={imagePreview} detections={[]} />
        </div>
      )}

      {unavailable ? (
        <div className="p-3.5 rounded-lg bg-amber-500/10 border border-amber-500/30 flex items-start gap-2 text-amber-800 dark:text-amber-300">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          <p className="text-xs">{t('ui_image_analysis_tab_analysis_unavailable_no_diagnosis_wa')}</p>
        </div>
      ) : (
        <>
          {crop && <CropInPhoto detected={crop} shown={shownCrop || crop} typed={cropType?.trim() || undefined} />}
          <ResultWarning validation={imageAnalysis.validation} audience={audience} />
          <HealthSummary
            needsReview={needsReview}
            health={shownHealth}
            sure={howSure(imageAnalysis.confidence)}
            source={isFarmer ? null : sourceLabel(imageAnalysis.provenance)}
          />
        </>
      )}
      <TranslationNotice translation={translation} />

      {!unavailable && likeliest && (
        <div className="space-y-2">
          <h4 className="text-sm font-medium text-slate-900 dark:text-theme-text-primary">
            {isFarmer ? t('diag_most_likely', { defaultValue: 'Most likely' }) : t('ui_image_analysis_tab_possible_pathological_matches')}
          </h4>
          {isFarmer ? cause(likeliest) : [likeliest, ...others].map(cause)}
        </div>
      )}

      {!unavailable && isFarmer && (others.length > 0 || nutrientList) && (
        <details className="rounded-lg border border-slate-900/[0.08] dark:border-white/[0.08] p-3">
          <summary className="cursor-pointer text-sm text-slate-800 dark:text-theme-text-secondary">
            {t('diag_other_possibilities', { defaultValue: 'Other possibilities ({count})', count: others.length + nutrients.length })}
          </summary>
          <div className="mt-3 space-y-2">
            {others.map(cause)}
            {nutrientList}
          </div>
        </details>
      )}
      {!unavailable && !isFarmer && nutrientList}

      <ResultSteps
        title={isFarmer ? t('diag_what_to_do_today', { defaultValue: 'What to do today' }) : t('ui_image_analysis_tab_guidance')}
        stepKeys={stepKeys}
        fallback={shownSteps}
      />

      {!unavailable && isFarmer && (
        <AskOfficerButton crop={cropType?.trim() || crop} likeliest={likeliest} health={shownHealth} imagePreview={imagePreview} />
      )}
    </div>
  );
};
