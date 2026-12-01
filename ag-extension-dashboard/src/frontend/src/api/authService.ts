import apiClient from '@/api/client';
import { purgePrivateApiCache } from '@/lib/privateApiCache';
import { forgetOfflineReads } from '@/lib/offlineReadCache';
import type {
  AuthResponse,
  LoginCredentials,
  MeResponse,
  RegisterData,
  User,
  UserRole,
} from '@ag-extension/shared/api';

// Canonical shapes come from the shared API contract (@ag-extension/shared/api).
export type { AuthResponse, LoginCredentials, RegisterData, User, UserRole };
export type ProfileResponse = MeResponse;

export const fetchUserProfile = async (): Promise<ProfileResponse> => {
  const response = await apiClient.get<ProfileResponse>('/auth/me');
  return response.data;
};

export const login = async (credentials: LoginCredentials): Promise<AuthResponse> => {
  const response = await apiClient.post<AuthResponse>('/auth/login', credentials);
  return response.data;
};

/** Sends a 6-digit sign-in code by SMS (the reply is the same whether or not the number is known). */
export const requestPhoneCode = async (phone: string, country?: string): Promise<{ success: boolean; data?: { message: string } }> => {
  const response = await apiClient.post('/auth/phone/request', { phone, country });
  return response.data;
};

/** Signs in with the code; the reply has the same shape as a password sign-in. */
export const verifyPhoneCode = async (phone: string, code: string, country?: string): Promise<AuthResponse> => {
  const response = await apiClient.post<AuthResponse>('/auth/phone/verify', { phone, code, country });
  return response.data;
};

/**
 * Anti-bot fields sent with a sign-up: the form token proves the form was loaded
 * a few seconds before it was posted, and `website` is a hidden field that only a
 * bot fills in. They are not part of the account, so they stay out of RegisterData.
 */
export interface SignupHumanCheck {
  formToken?: string;
  website?: string;
}

/** A short-lived token for the sign-up form (see the backend's botDefense). */
export const fetchSignupChallenge = async (): Promise<{ token: string; minFillMs: number }> => {
  const response = await apiClient.get<{ success: boolean; data: { token: string; minFillMs: number } }>(
    '/auth/register/challenge',
  );
  return response.data.data;
};

export const register = async (userData: RegisterData, humanCheck?: SignupHumanCheck): Promise<AuthResponse> => {
  const response = await apiClient.post<AuthResponse>('/auth/register', { ...userData, ...humanCheck });
  return response.data;
};

export const demoLogin = async (): Promise<AuthResponse> => {
  const response = await apiClient.post<AuthResponse>('/auth/demo');
  return response.data;
};

export const requestPasswordReset = async (
  email: string
): Promise<{ success: boolean; message: string }> => {
  const response = await apiClient.post('/auth/forgot-password', { email });
  return response.data;
};

export const resetPassword = async (
  token: string,
  password: string
): Promise<{ success: boolean; message?: string; error?: string; errorCode?: string }> => {
  const response = await apiClient.post('/auth/reset-password', { token, password });
  return response.data;
};

export const verifyEmail = async (
  token: string
): Promise<{ success: boolean; message?: string; error?: string }> => {
  const response = await apiClient.post('/auth/verify-email', { token });
  return response.data;
};

export interface LoginHistoryItem {
  id: string;
  userId: string | null;
  email: string;
  status: 'success' | 'failed';
  failureReason: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  device: string | null;
  location: string | null;
  createdAt: string;
}

export interface LoginStats {
  totalLogins: number;
  successfulLogins: number;
  failedAttempts24h: number;
  lastLoginAt: string | null;
  lastLoginIp: string | null;
}

export const fetchLoginHistory = async (params?: {
  userId?: string;
  email?: string;
  status?: string;
  limit?: number;
  offset?: number;
}): Promise<{ items: LoginHistoryItem[]; total: number }> => {
  const response = await apiClient.get<{ success: boolean; data: { items: LoginHistoryItem[]; total: number } }>(
    '/auth/login-history',
    { params }
  );
  return response.data.data;
};

/** A device signed in to the caller's own account (GET /auth/sessions). */
export interface SignedInDevice {
  id: string;
  ipAddress: string | null;
  device: string | null;
  location: string | null;
  /** When this device signed in. */
  createdAt: string;
  isCurrent?: boolean;
}

export const fetchSignedInDevices = async (): Promise<SignedInDevice[]> => {
  const response = await apiClient.get<{ success: boolean; data: SignedInDevice[] }>('/auth/sessions');
  return response.data.data ?? [];
};

/** Signs one of the caller's other devices out. */
export const signOutDevice = async (id: string): Promise<void> => {
  await apiClient.delete(`/auth/sessions/${encodeURIComponent(id)}`);
};

/** Signs out every device but this one; returns how many were signed out. */
export const signOutOtherDevices = async (): Promise<number> => {
  const response = await apiClient.post<{ success: boolean; count: number }>('/auth/sessions/revoke-others');
  return response.data.count;
};

export const fetchLoginStats = async (userId?: string): Promise<LoginStats> => {
  const response = await apiClient.get<{ success: boolean; data: LoginStats }>('/auth/login-stats', {
    params: userId ? { userId } : undefined,
  });
  return response.data.data;
};

export const logout = async (): Promise<void> => {
  try {
    await apiClient.post('/auth/logout');
  } catch {
    // Logout best-effort
  } finally {
    // Copies of fields and soil tests kept for offline use leave with the person.
    forgetOfflineReads();
    try {
      await purgePrivateApiCache();
    } catch {
      // Callers must still clear their local user state when cache deletion fails.
      console.warn('Failed to clear private API cache during logout');
    }
  }
};
