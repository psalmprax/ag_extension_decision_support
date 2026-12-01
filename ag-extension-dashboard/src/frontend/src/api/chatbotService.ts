import apiClient from './client';
import type { ShareRef } from '@ag-extension/shared/api';

/** farmer_thread: farmer, officer and AI; officer_ai: an officer's private AI chat. */
export type ConversationKind = 'farmer_thread' | 'officer_ai';

export const fetchConversations = async (kind: ConversationKind = 'farmer_thread') => {
  const { data } = await apiClient.get('/chatbot/conversations', { params: { kind } });
  return data;
};

/** The latest page of a thread, or the page before message `before`; `hasMore` says older ones exist. */
export const fetchMessages = async (conversationId: string, before?: string) => {
  const { data } = await apiClient.get(`/chatbot/conversations/${conversationId}/messages`, before ? { params: { before } } : undefined);
  return data;
};

export const createConversation = async (params: {
  farmerId?: string;
  farmerName?: string;
  language?: string;
  kind?: ConversationKind;
}) => {
  const { data } = await apiClient.post('/chatbot/conversations', params);
  return data;
};

export const generateSynthesis = async (params: {
  farmerId: string;
  notes: string;
  visitDate?: string;
}) => {
  // Served by the safety-guarded visit-synthesis pipeline (no dedicated
  // /chatbot/synthesis route exists); farmerId is accepted by its schema.
  const { data } = await apiClient.post('/ai/synthesize-visit', {
    notes: params.notes,
    farmerId: params.farmerId,
  });
  return data;
};

export const updateConversation = async (id: string, updates: { title?: string }) => {
  const { data } = await apiClient.put(`/chatbot/conversations/${id}`, updates);
  return data;
};

export const deleteConversation = async (id: string) => {
  const { data } = await apiClient.delete(`/chatbot/conversations/${id}`);
  return data;
};

/** A plain message from the signed-in user into a thread. No AI reply is triggered. */
export const sendThreadMessage = async (
  conversationId: string,
  content: string,
  language?: string,
  attachmentIds?: string[],
  /** The copilot draft an officer's reply started from: the server marks the reply as AI-drafted. */
  aiDraft?: string,
  /** Officers: also send it to the farmer as a spoken voice message (WhatsApp). */
  speak?: boolean,
  /** A photo check or answer shared with the message: the server builds its card. */
  share?: ShareRef | null
) => {
  const { data } = await apiClient.post('/chatbot/messages', {
    conversationId,
    content,
    language,
    ...(attachmentIds?.length ? { attachmentIds } : {}),
    ...(aiDraft ? { aiDraft: { text: aiDraft } } : {}),
    ...(speak ? { speak: true } : {}),
    ...(share ? { share } : {}),
  });
  return data;
};

/** The farmer asks the AI to answer their latest message now (their officer can see the answer). */
export const askAiInThread = async (conversationId: string) => {
  const { data } = await apiClient.post(`/chatbot/conversations/${conversationId}/ask-ai`);
  return data;
};

/** How long the farmer waits for their officer before the AI answers, and when the officer works. */
export interface TurnTakingSettings {
  aiFallbackMinutes: number;
  workingHours: { start: string; end: string; days: number[]; timezone: string };
  aiPauseAfterOfficerMinutes: number;
  smsAiDailyLimit: number;
}

export const fetchTurnTakingSettings = async (): Promise<{ tenantId: string | null; settings: TurnTakingSettings }> => {
  const { data } = await apiClient.get('/chatbot/turn-taking');
  return data.data;
};

export const saveTurnTakingSettings = async (settings: TurnTakingSettings, tenantId?: string) => {
  const { data } = await apiClient.put('/chatbot/turn-taking', { settings, ...(tenantId ? { tenantId } : {}) });
  return data.data as { tenantId: string; settings: TurnTakingSettings };
};


/** Unread messages in the caller's farmer threads (badges). */
export interface UnreadSummary {
  total: number;
  conversations: Record<string, number>;
}

export const fetchUnreadSummary = async (): Promise<UnreadSummary> => {
  const { data } = await apiClient.get<{ success: boolean; data: UnreadSummary }>('/chatbot/unread');
  return data.data ?? { total: 0, conversations: {} };
};

/** The caller has read this thread up to now. */
export const markThreadRead = async (conversationId: string): Promise<void> => {
  await apiClient.post(`/chatbot/conversations/${conversationId}/read`);
};

export type ThreadStatus = 'active' | 'resolved';

/** Mark a farmer thread resolved, or open it again; returns the status the server saved. */
export const setThreadStatus = async (conversationId: string, status: ThreadStatus): Promise<ThreadStatus> => {
  const { data } = await apiClient.put<{ data: { status: ThreadStatus } }>(`/chatbot/conversations/${conversationId}/status`, { status });
  return data.data.status;
};
