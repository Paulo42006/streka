import { SERVER_URL } from '../network/NetworkClient';

export type DevUpdateTag = 'patch' | 'event' | 'balance' | 'feature' | 'notice';
export type InboxRequestKind = 'friend' | 'room' | 'bunker';

export interface InboxGift {
  id: string;
  senderId: string;
  senderName: string;
  recipientId: string;
  recipientName: string;
  amount: number;
  message: string;
  status: 'pending' | 'claimed';
  utcDay: string;
  createdAt: string;
  claimedAt: string | null;
}

export interface InboxRequest {
  id: string;
  senderId: string | null;
  senderName: string;
  recipientId: string;
  kind: InboxRequestKind;
  payload: Record<string, unknown>;
  status: 'pending' | 'accepted' | 'declined';
  createdAt: string;
  respondedAt: string | null;
}

export interface DevUpdate {
  id: string;
  title: string;
  body: string;
  tag: DevUpdateTag;
  author: string;
  createdAt: string;
}

export interface InboxBundle {
  gifts: InboxGift[];
  requests: InboxRequest[];
  updates: DevUpdate[];
  unreadCount: number;
  dailyGiftSentToday: number;
  dailyGiftLimit: number;
}

export interface SendGiftResult {
  ok: boolean;
  gift: InboxGift;
  senderBalance: number;
  dailyGiftSentToday: number;
  dailyGiftRemaining: number;
}

export interface ClaimGiftResult {
  ok: boolean;
  gift: InboxGift;
  newBalance: number;
}

const UPDATES_LAST_READ_KEY = 'streka.inbox.updates_last_read_ms';

export function getUpdatesLastReadMs(): number {
  try {
    const raw = localStorage.getItem(UPDATES_LAST_READ_KEY);
    const n = raw ? Number(raw) : 0;
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function markUpdatesRead(updates?: DevUpdate[]): void {
  let latest = Date.now();
  if (updates && updates.length > 0) {
    for (const u of updates) {
      const ts = Date.parse(u.createdAt);
      if (!Number.isNaN(ts) && ts > latest) latest = ts;
    }
  }
  try {
    localStorage.setItem(UPDATES_LAST_READ_KEY, String(latest));
  } catch {
    /* storage unavailable */
  }
}

export function countUnreadUpdates(updates: DevUpdate[]): number {
  const lastRead = getUpdatesLastReadMs();
  let count = 0;
  for (const u of updates) {
    const ts = Date.parse(u.createdAt);
    if (Number.isNaN(ts) || ts > lastRead) count++;
  }
  return count;
}

export function computeTotalInboxUnread(bundle: InboxBundle): number {
  const pendingGifts = bundle.gifts.filter((g) => g.status === 'pending').length;
  const pendingRequests = bundle.requests.filter((r) => r.status === 'pending').length;
  const unreadUpdates = countUnreadUpdates(bundle.updates);
  return pendingGifts + pendingRequests + unreadUpdates;
}

async function parseJsonOrThrow<T>(resp: Response): Promise<T> {
  let data: unknown = null;
  try {
    data = await resp.json();
  } catch {
    /* non-JSON body */
  }
  if (!resp.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Server returned HTTP ${resp.status}`;
    throw new Error(errMsg);
  }
  return data as T;
}

export async function fetchInbox(accessToken?: string): Promise<InboxBundle> {
  const headers: Record<string, string> = {};
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  const resp = await fetch(`${SERVER_URL}/api/inbox`, {
    method: 'GET',
    headers,
    cache: 'no-store',
  });
  const data = await parseJsonOrThrow<Partial<InboxBundle>>(resp);
  return {
    gifts: Array.isArray(data.gifts) ? data.gifts : [],
    requests: Array.isArray(data.requests) ? data.requests : [],
    updates: Array.isArray(data.updates) ? data.updates : [],
    unreadCount: Number(data.unreadCount) || 0,
    dailyGiftSentToday: Number(data.dailyGiftSentToday) || 0,
    dailyGiftLimit: Number(data.dailyGiftLimit) || 5000,
  };
}

export async function fetchUpdates(): Promise<DevUpdate[]> {
  const resp = await fetch(`${SERVER_URL}/api/updates`, {
    method: 'GET',
    cache: 'no-store',
  });
  const data = await parseJsonOrThrow<{ updates?: DevUpdate[] }>(resp);
  return Array.isArray(data.updates) ? data.updates : [];
}

export async function sendInboxGift(
  accessToken: string,
  payload: {
    recipientUserId: string;
    recipientName?: string;
    amount: number;
    message?: string;
  },
): Promise<SendGiftResult> {
  if (!accessToken) throw new Error('Sign in to send Strekas gifts.');
  const resp = await fetch(`${SERVER_URL}/api/inbox/gifts/send`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow<SendGiftResult>(resp);
}

export async function claimInboxGift(accessToken: string, giftId: string): Promise<ClaimGiftResult> {
  if (!accessToken) throw new Error('Sign in to claim Strekas gifts.');
  const resp = await fetch(`${SERVER_URL}/api/inbox/gifts/${encodeURIComponent(giftId)}/claim`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
  });
  return parseJsonOrThrow<ClaimGiftResult>(resp);
}

export async function respondInboxRequest(
  accessToken: string,
  requestId: string,
  action: 'accept' | 'decline',
): Promise<InboxRequest> {
  if (!accessToken) throw new Error('Sign in to respond to requests.');
  const resp = await fetch(`${SERVER_URL}/api/inbox/requests/${encodeURIComponent(requestId)}/respond`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ action }),
  });
  const data = await parseJsonOrThrow<{ ok: boolean; request: InboxRequest }>(resp);
  return data.request;
}

export async function publishAdminUpdate(
  accessToken: string,
  payload: {
    title: string;
    body: string;
    tag: DevUpdateTag;
  },
): Promise<DevUpdate> {
  if (!accessToken) throw new Error('Admin session token required.');
  const resp = await fetch(`${SERVER_URL}/api/admin/updates`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ ok: boolean; update: DevUpdate }>(resp);
  return data.update;
}
