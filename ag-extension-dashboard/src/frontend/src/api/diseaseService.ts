import apiClient from './client';
import type { DiagnosisStepKey, DiseaseReference } from '@ag-extension/shared/api';
import { shrinkForVision } from '@/lib/visionPhoto';

export const MAX_DIAGNOSIS_VIDEO_BYTES = 30 * 1024 * 1024;

export async function analyzeCropVideo(video: string): Promise<{ analysis: string; framesAnalyzed: number }> {
  const response = await apiClient.post<{ success: boolean; data: { analysis: string; framesAnalyzed: number } }>(
    '/ai/analyze-video',
    { video, mode: 'crop_observations' }
  );
  const { data } = response.data;
  if (!response.data.success || typeof data?.analysis !== 'string' || !data.analysis.trim() ||
      !Number.isInteger(data.framesAnalyzed) || data.framesAnalyzed < 1) {
    throw new Error('Video observations were unavailable. Please try again.');
  }
  return data;
}

export interface DiagnosticProvenance {
  evidenceStatus: 'verified_source' | 'no_verified_source';
  source: string;
  sourceUrl: string | null;
  sourceTimestamp: string | null;
  provider: string | null;
  model: string | null;
  generatedAt: string;
}

export type DiagnosticReviewStatus = 'ready' | 'needs_expert_review';

export interface DiseaseDiagnosis {
  disease: string;
  confidence: number;
  reviewStatus: DiagnosticReviewStatus;
  provenance: DiagnosticProvenance;
  safetyNotice: string;
  severity: 'mild' | 'moderate' | 'severe';
  description: string;
  symptoms: string[];
  treatment: string[];
  prevention: string[];
  /** Photo results: the disease list's entry for this name, for officers to check it in the field. */
  reference?: DiseaseReference;
}

export interface DiseaseInfo {
  disease: string;
  description: string;
  symptoms: string[];
  treatment: string[];
  prevention: string[];
  // The disease database carries no severity datum; backends that synthesize
  // one (e.g. the agent tool's 'varies by stage' note) are not contractual.
  severity?: string;
}

export const diagnoseFromSymptoms = async (
  symptoms: string[],
  cropType?: string
): Promise<{ success: boolean; data: DiseaseDiagnosis[]; /** The saved check, for sharing it. */ reportId?: string | null }> => {
  const response = await apiClient.post('/ai/diseases/diagnose', { symptoms, cropType });
  return response.data;
};

export const getDiseaseInfo = async (
  diseaseName: string
): Promise<{ success: boolean; data: DiseaseInfo }> => {
  const response = await apiClient.get(`/ai/diseases/${encodeURIComponent(diseaseName)}`);
  return response.data;
};

export const getAllDiseases = async (): Promise<{ success: boolean; data: string[] }> => {
  const response = await apiClient.get('/ai/diseases');
  return response.data;
};

export const analyzePlantImage = async (
  imageData: string,
  cropType?: string,
  /** The farmer the check is about, and whether it is a still from a video call (recorded as such). */
  context: { farmerId?: string; capturedFrom?: 'video_call' } = {},
): Promise<{
  success: boolean;
  data: {
    overallHealth: string;
    diseases: DiseaseDiagnosis[];
    nutrientDeficiencies?: string[];
    recommendations: string[];
    /** The crop the check saw in the photo, in English common words; null when it could not tell. */
    detectedCrop?: string | null;
    /** The standard steps, by key, for showing in the reader's language. */
    stepKeys?: DiagnosisStepKey[];
    confidence: number;
    reviewStatus: DiagnosticReviewStatus;
    provenance: DiagnosticProvenance;
    reportId?: string;
  };
}> => {
  // Shrunk to what the vision model needs: its cost grows with the photo's size.
  const response = await apiClient.post('/ai/diseases/diagnose/image', { imageData: await shrinkForVision(imageData), cropType, ...context });
  return response.data;
};

export interface DiagnosisHistoryEntry {
  id: string;
  farmerId: string | null;
  district: string | null;
  crop: string | null;
  diseaseLabel: string;
  confidence: number | null;
  source: string | null;
  createdAt: string;
  /** A photo check whose full result was saved, so it can be opened again. */
  hasResult: boolean;
}

export interface DiagnosisHistoryPage {
  items: DiagnosisHistoryEntry[];
  limit: number;
  offset: number;
}

/**
 * The caller's own diagnosis events, newest first; administrators may audit another account by id.
 * A search matches the problem, crop or district; offset skips the entries already shown.
 */
export const getDiagnosisHistory = async (
  limit = 20,
  userId?: string,
  search?: string,
  offset = 0,
): Promise<{ success: boolean; data: DiagnosisHistoryPage }> => {
  const response = await apiClient.get('/ai/diseases/history', {
    params: { limit, ...(offset > 0 ? { offset } : {}), ...(userId ? { userId } : {}), ...(search ? { q: search } : {}) },
  });
  return response.data;
};

/** A full photo-check result saved with a history entry. */
export interface SavedDiagnosisResult<Analysis> {
  id: string;
  createdAt: string;
  cropType: string | null;
  analysis: Analysis;
}

export const getSavedDiagnosisResult = async <Analysis,>(
  historyId: string,
): Promise<{ success: boolean; data: SavedDiagnosisResult<Analysis> }> => {
  const response = await apiClient.get(`/ai/diseases/history/${encodeURIComponent(historyId)}/result`);
  return response.data;
};

export interface SoilAnalysisResult {
  overallHealthScore: number | null;
  texture: string;
  estimatedMoisture: string;
  drainageClass: string;
  colorDiscoloration: string;
  npkDeficiencies: {
    nitrogen: 'low' | 'optimal' | 'high' | 'unknown';
    phosphorus: 'low' | 'optimal' | 'high' | 'unknown';
    potassium: 'low' | 'optimal' | 'high' | 'unknown';
  };
  recommendations: string[];
  cropSuitability: string[];
  confidence: number;
  reviewStatus: DiagnosticReviewStatus;
  provenance: DiagnosticProvenance;
  reportId?: string;
}

export const analyzeSoilImage = async (
  imageData: string,
  cropType?: string,
  details?: Record<string, unknown>
): Promise<{ success: boolean; data: SoilAnalysisResult }> => {
  const response = await apiClient.post('/ai/diseases/diagnose/soil', { imageData: await shrinkForVision(imageData), cropType, details });
  return response.data;
};
