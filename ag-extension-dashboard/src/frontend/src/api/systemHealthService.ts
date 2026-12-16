import apiClient from './client';

export interface HealthCheck {
  component: string;
  status: 'healthy' | 'degraded' | 'unhealthy' | 'offline';
  lastCheck: string;
  error?: string;
  consecutiveFailures: number;
  lastSuccess: string | null;
}

export interface RecoveryAction {
  component: string;
  action: string;
  triggeredAt: string;
  success: boolean;
  details?: string;
}

export const fetchHealthStatus = async (): Promise<{ success: boolean; data: HealthCheck[] }> => {
  const response = await apiClient.get('/system/health/components');
  return response.data;
};

export const fetchRecoveryLog = async (): Promise<{ success: boolean; data: RecoveryAction[] }> => {
  const response = await apiClient.get('/system/health/recovery-log');
  return response.data;
};

export const triggerRecovery = async (component: string): Promise<{ success: boolean }> => {
  const response = await apiClient.post(`/system/health/recover/${component}`);
  return response.data;
};

/** Uploads accepted while the virus scanner was down, and any found infected afterwards. */
export interface UploadScanSummary {
  scannerConfigured: boolean;
  awaitingScan: number;
  oldestAwaitingAt: string | null;
  quarantined: number;
  /** The scanner answered with an error for each of several attempts. */
  scanFailed: number;
  /** The most recent uploads to look at: found infected, or not scannable. */
  attention: Array<{ id: string; name: string; owner: string; uploadedAt: string; scanStatus: 'infected' | 'infected_unremoved' | 'scan_failed'; detail: string | null }>;
}

export interface UploadRescanResult {
  scanned: number;
  infected: number;
  failed: number;
  scannerUnavailable: boolean;
}

/** Scans the waiting uploads now, instead of at the next scheduled run. */
export const rescanWaitingUploads = async (): Promise<UploadRescanResult> => {
  const response = await apiClient.post<{ success: boolean; data: UploadRescanResult }>('/system/health/uploads/rescan');
  return response.data.data;
};

export const fetchUploadScanSummary = async (): Promise<UploadScanSummary> => {
  const response = await apiClient.get<{ success: boolean; data: UploadScanSummary }>('/system/health/uploads');
  return response.data.data;
};

/** Aggregate operational counts only; no farmer or candidate evidence is returned. */
export interface AdvisoryReviewBacklog {
  pending: number;
  due: number;
  dead_letters: number;
  exhausted: number;
  oldest_pending_at: string | null;
}

export const fetchAdvisoryReviewBacklog = async (): Promise<AdvisoryReviewBacklog> => {
  const response = await apiClient.get<{ success: boolean; data: AdvisoryReviewBacklog }>('/system/health/advisory-reviews');
  return response.data.data;
};

/** Explicit operator action. Do not attach an automatic retry key to a batch mutation. */
export const requeueAdvisoryReviews = async (): Promise<{ requeued: number }> => {
  const response = await apiClient.post<{ success: boolean; data: { requeued: number } }>('/system/health/advisory-reviews/requeue-failed');
  return response.data.data;
};
