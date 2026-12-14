import axios from 'axios';
import apiClient from './client';

export interface UploadedFile {
  id?: string;
  filename: string;
  originalName: string;
  mimetype: string;
  size: number;
  sha256?: string;
  url: string;
  source?: string;
}

// fallow-ignore-next-line unused-type
export interface StorageInfo {
  backend: 'cloudflare-r2' | 'backblaze-b2' | 'wasabi' | 'hetzner' | 'aws-s3' | 'minio' | 'local-disk';
  isCloud: boolean;
  maxUploadBytes: number;
  maxUploadMb: number;
  supportedMimeTypes: string[];
}

// fallow-ignore-next-line unused-export
export const fetchStorageInfo = async (): Promise<StorageInfo> => {
  const { data } = await apiClient.get<{ success: boolean; data: StorageInfo }>('/upload/info');
  return data.data;
};

export const uploadFile = async (file: File, farmerId?: string): Promise<UploadedFile> => {
  const formData = new FormData();
  formData.append('file', file);
  if (farmerId) formData.append('farmerId', farmerId);

  // The upload router is mounted at /upload and serves POST /upload and /upload/multiple.
  const { data } = await apiClient.post('/upload/upload', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return data.data;
};

export const uploadMultipleFiles = async (files: File[]): Promise<UploadedFile[]> => {
  const formData = new FormData();
  files.forEach(file => {
    formData.append('files', file);
  });

  const { data } = await apiClient.post('/upload/upload/multiple', formData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  });

  return data.data;
};

// fallow-ignore-next-line unused-export
export const requestPresignedUpload = async (params: {
  filename: string;
  mimeType: string;
  sizeBytes: number;
  farmerId?: string;
}): Promise<{ uploadUrl: string; storageKey: string; publicUrl?: string | null }> => {
  const { data } = await apiClient.post<{
    success: boolean;
    data: { uploadUrl: string; storageKey: string; publicUrl?: string | null };
  }>('/upload/presign', params);
  return data.data;
};

// fallow-ignore-next-line unused-export
export const confirmDirectUpload = async (storageKey: string): Promise<UploadedFile> => {
  const { data } = await apiClient.post<{ success: boolean; data: UploadedFile }>('/upload/confirm', {
    storageKey,
  });
  return data.data;
};

/**
 * Upload large video, audio, or document files directly to Cloudflare R2 / S3 via Presigned URL.
 * Sends the initial PUT to object storage; confirmation still scans through the backend.
 * Only fall back when the server explicitly rejects presigning as unavailable.
 * After a reservation exists, retry confirmation by staging key, not by creating another upload.
 */
// fallow-ignore-next-line unused-export
export const uploadLargeMediaDirect = async (
  file: File,
  farmerId?: string,
  onProgress?: (percent: number) => void
): Promise<UploadedFile> => {
  let reservation: Awaited<ReturnType<typeof requestPresignedUpload>>;
  try {
    reservation = await requestPresignedUpload({
      filename: file.name,
      mimeType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
      farmerId,
    });
  } catch (error) {
    // Authorization, quota, network, and ambiguous reservation failures are
    // not reasons to retry through another write path.
    const unavailable = axios.isAxiosError(error) && error.response?.status === 400 &&
      typeof error.response.data?.error === 'string' &&
      /^(Direct uploads are temporarily unavailable|Presigned upload URLs require cloud object storage|Direct upload staging requires private object storage)/.test(error.response.data.error);
    if (unavailable) return uploadFile(file, farmerId);
    throw error;
  }

  const { uploadUrl, storageKey } = reservation;
  try {
    await new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', uploadUrl);
      xhr.timeout = 15 * 60_000;
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      if (xhr.upload && onProgress) {
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
        };
      }
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve();
        else reject(new Error(`Direct storage upload failed with status ${xhr.status}`));
      };
      xhr.onerror = () => reject(new Error('Network error during direct object storage upload'));
      xhr.ontimeout = () => reject(new Error('Direct object storage upload timed out'));
      xhr.onabort = () => reject(new Error('Direct object storage upload aborted'));
      xhr.send(file);
    });
  } catch {
    throw Object.assign(new Error('Direct storage upload did not complete successfully.'), {
      stagingKey: storageKey, failureKind: 'storage_put_failed',
    });
  }
  // Confirmation is domain-idempotent; retry once for ambiguous transport
  // outcomes, never on a definitive client refusal or explicit cancellation.
  const ambiguous = (error: unknown): boolean => axios.isAxiosError(error) &&
    error.code !== 'ERR_CANCELED' && (!error.response || error.response.status >= 500);
  let failure: unknown;
  try {
    return await confirmDirectUpload(storageKey);
  } catch (error) {
    failure = error;
    if (ambiguous(error)) {
      try { return await confirmDirectUpload(storageKey); }
      catch (retryError) { failure = retryError; }
    }
  }
  const retryable = ambiguous(failure) ||
    (axios.isAxiosError(failure) && failure.code === 'ERR_CANCELED');
  throw Object.assign(new Error(retryable
    ? 'Direct upload was not confirmed; retry confirmation with the existing staging key.'
    : 'Direct upload confirmation was refused or could not be completed.'), {
    stagingKey: storageKey,
    failureKind: retryable ? 'confirmation_uncertain' : 'confirmation_refused',
  });
};
