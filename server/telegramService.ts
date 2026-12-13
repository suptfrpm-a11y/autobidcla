import crypto from 'crypto';
import { adminDb, checkAdminDbAvailable } from './firebaseAdmin';

export interface TelegramChallenge {
  token: string;
  uid: string;
  autobidUsername: string;
  expectedTelegramUsername?: string;
  createdAt: number;
  expiresAt: number;
  verified: boolean;
  telegramUserId?: string;
  telegramUsername?: string;
  telegramFirstName?: string;
  verifiedAt?: number;
  mismatchError?: string;
}

const CHALLENGE_TTL_MS = 10 * 60 * 1000;
const TELEGRAM_API_TIMEOUT_MS = 6000;

const challengesByToken = new Map<string, TelegramChallenge>();
const latestTokenByUid = new Map<string, string>();

let lastUpdateId = 0;
let updateOffsetLoaded = false;
let updateSyncPromise: Promise<{ webhookConflict?: boolean; error?: string }> | null = null;
let cachedBotUsername: string | null = null;
let cachedBotUsernameAt = 0;

export function getTelegramBotToken(): string {
  return process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
}

export function getConfiguredBotUsername(): string {
  const envName = (process.env.TELEGRAM_BOT_USERNAME?.trim() || 'Auksion_store_bot').replace(/^@/, '');
  const candidate = (cachedBotUsername || envName).replace(/^@/, '');
  return /^[a-zA-Z0-9_]{3,64}$/.test(candidate) ? candidate : 'Auksion_store_bot';
}

export function isTelegramConfigured(): boolean {
  return Boolean(getTelegramBotToken());
}

function pruneExpiredChallenges() {
  const now = Date.now();
  for (const [token, ch] of challengesByToken.entries()) {
    if (now > ch.expiresAt + 5 * 60 * 1000) {
      challengesByToken.delete(token);
      if (latestTokenByUid.get(ch.uid) === token) {
        latestTokenByUid.delete(ch.uid);
      }
    }
  }
}

async function saveChallengeRecord(challenge: TelegramChallenge): Promise<void> {
  challengesByToken.set(challenge.token, challenge);
  latestTokenByUid.set(challenge.uid, challenge.token);
  try {
    if (await checkAdminDbAvailable()) {
      const payload: Record<string, any> = { ...challenge };
      Object.keys(payload).forEach((k) => {
        if (payload[k] === undefined) delete payload[k];
      });
      await adminDb.collection('telegram_challenges').doc(challenge.token).set(payload, { merge: true });
    }
  } catch (err) {
    console.warn('[Telegram] Challenge Firestore save fallback to memory:', (err as any)?.message || err);
  }
}

async function getChallengeByToken(token: string): Promise<TelegramChallenge | null> {
  const mem = challengesByToken.get(token);
  if (mem) return mem;
  try {
    if (await checkAdminDbAvailable()) {
      const snap = await adminDb.collection('telegram_challenges').doc(token).get();
      if (snap.exists) {
        const ch = snap.data() as TelegramChallenge;
        if (ch && ch.token) {
          challengesByToken.set(ch.token, ch);
          return ch;
        }
      }
    }
  } catch (err) {
    console.warn('[Telegram] Challenge Firestore lookup warning:', (err as any)?.message || err);
  }
  return null;
}

async function getLatestChallengeForUid(uid: string): Promise<TelegramChallenge | null> {
  const memToken = latestTokenByUid.get(uid);
  if (memToken) {
    const ch = await getChallengeByToken(memToken);
    if (ch && ch.uid === uid) return ch;
  }
  try {
    if (await checkAdminDbAvailable()) {
      const snap = await adminDb.collection('telegram_challenges').where('uid', '==', uid).get();
      if (!snap.empty) {
        const sorted = snap.docs
          .map((d) => d.data() as TelegramChallenge)
          .filter((d) => Boolean(d?.token))
          .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
        if (sorted[0]) {
          challengesByToken.set(sorted[0].token, sorted[0]);
          latestTokenByUid.set(uid, sorted[0].token);
          return sorted[0];
        }
      }
    }
  } catch (err) {
    console.warn('[Telegram] Latest challenge lookup warning:', (err as any)?.message || err);
  }
  return null;
}

async function loadLastUpdateOffset(): Promise<void> {
  if (updateOffsetLoaded) return;
  updateOffsetLoaded = true;
  try {
    if (await checkAdminDbAvailable()) {
      const snap = await adminDb.collection('settings').doc('telegram_sync').get();
      if (snap.exists) {
        const storedId = Number(snap.data()?.lastUpdateId || 0);
        if (Number.isFinite(storedId) && storedId > lastUpdateId) {
          lastUpdateId = storedId;
        }
      }
    }
  } catch {
    // Non-blocking offset load fallback
  }
}

async function persistLastUpdateOffset(updateId: number): Promise<void> {
  if (!updateId) return;
  try {
    if (await checkAdminDbAvailable()) {
      await adminDb.collection('settings').doc('telegram_sync').set(
        { lastUpdateId: updateId, updatedAt: Date.now() },
        { merge: true }
      );
    }
  } catch {
    // Non-blocking offset save fallback
  }
}

async function telegramApiFetch(method: string, payload?: Record<string, any>): Promise<any> {
  const token = getTelegramBotToken();
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN is not configured on the server.');
  }
  const safeMethod = method.replace(/[^a-zA-Z0-9_]/g, '');
  const url = `https://api.telegram.org/bot${token}/${safeMethod}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TELEGRAM_API_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: payload ? 'POST' : 'GET',
      headers: payload ? { 'Content-Type': 'application/json' } : undefined,
      body: payload ? JSON.stringify(payload) : undefined,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      const err: any = new Error(data?.description || `Telegram API error (${res.status})`);
      err.status = res.status;
      err.telegramCode = data?.error_code;
      throw err;
    }
    return data.result;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveBotUsername(): Promise<string> {
  const now = Date.now();
  if (cachedBotUsername && now - cachedBotUsernameAt < 10 * 60 * 1000) {
    return getConfiguredBotUsername();
  }
  try {
    const me = await telegramApiFetch('getMe');
    if (typeof me?.username === 'string' && /^[a-zA-Z0-9_]{3,64}$/.test(me.username)) {
      cachedBotUsername = me.username;
      cachedBotUsernameAt = now;
    }
  } catch (err) {
    console.warn('[Telegram] getMe lookup skipped:', (err as any)?.message || err);
  }
  return getConfiguredBotUsername();
}

export async function createTelegramVerificationChallenge(params: {
  uid: string;
  autobidUsername: string;
  expectedTelegramUsername?: string;
}): Promise<{
  challengeToken: string;
  botUsername: string;
  startCommand: string;
  deepLinkUrl: string;
  expiresAt: number;
}> {
  pruneExpiredChallenges();

  const botUsername = await resolveBotUsername();
  const challengeToken = `v_${crypto.randomBytes(12).toString('hex')}`;
  const now = Date.now();
  const expiresAt = now + CHALLENGE_TTL_MS;

  const cleanExpected = params.expectedTelegramUsername
    ? params.expectedTelegramUsername.trim().replace(/^@/, '').toLowerCase()
    : undefined;

  const challenge: TelegramChallenge = {
    token: challengeToken,
    uid: params.uid,
    autobidUsername: params.autobidUsername,
    expectedTelegramUsername: cleanExpected || undefined,
    createdAt: now,
    expiresAt,
    verified: false,
  };

  await saveChallengeRecord(challenge);

  return {
    challengeToken,
    botUsername,
    startCommand: `/start ${challengeToken}`,
    deepLinkUrl: `https://t.me/${encodeURIComponent(botUsername)}?start=${encodeURIComponent(challengeToken)}`,
    expiresAt,
  };
}

function extractTokenFromMessageText(text: string): string | null {
  const trimmed = text.trim();
  const startMatch = trimmed.match(/^\/start(?:@[A-Za-z0-9_]+)?\s+(v_[a-f0-9]{16,40})$/i);
  if (startMatch) return startMatch[1];
  const bareMatch = trimmed.match(/^(v_[a-f0-9]{16,40})$/i);
  if (bareMatch) return bareMatch[1];
  return null;
}

async function syncTelegramUpdatesSerialized(): Promise<{ webhookConflict?: boolean; error?: string }> {
  if (updateSyncPromise) {
    return updateSyncPromise;
  }

  updateSyncPromise = (async () => {
    try {
      await loadLastUpdateOffset();
      const prevOffset = lastUpdateId;
      const updates: any[] = await telegramApiFetch('getUpdates', {
        offset: lastUpdateId ? lastUpdateId + 1 : undefined,
        limit: 100,
        timeout: 0,
        allowed_updates: ['message'],
      });

      const now = Date.now();
      for (const upd of updates) {
        if (typeof upd?.update_id === 'number' && upd.update_id > lastUpdateId) {
          lastUpdateId = upd.update_id;
        }
        const msg = upd?.message;
        const text = typeof msg?.text === 'string' ? msg.text : '';
        if (!text) continue;

        const token = extractTokenFromMessageText(text);
        if (!token) continue;

        const challenge = await getChallengeByToken(token);
        if (!challenge || challenge.verified || now > challenge.expiresAt) {
          continue;
        }

        const fromId = msg?.from?.id != null ? String(msg.from.id) : '';
        const fromUsername =
          typeof msg?.from?.username === 'string' ? msg.from.username.trim() : '';
        const fromFirstName =
          typeof msg?.from?.first_name === 'string' ? msg.from.first_name.trim() : '';
        const chatId = msg?.chat?.id ?? msg?.from?.id;

        if (!fromId) continue;

        if (
          challenge.expectedTelegramUsername &&
          fromUsername.toLowerCase() !== challenge.expectedTelegramUsername
        ) {
          challenge.mismatchError = `Received /start from ${
            fromUsername ? '@' + fromUsername : 'an account without a @username'
          }, expected @${challenge.expectedTelegramUsername}.`;
          await saveChallengeRecord(challenge);
          if (chatId) {
            await telegramApiFetch('sendMessage', {
              chat_id: chatId,
              text: `Verification could not complete because AutoBid expected @${challenge.expectedTelegramUsername}. Check your Telegram username in AutoBid and try again.`,
            }).catch(() => {});
          }
          continue;
        }

        challenge.verified = true;
        challenge.telegramUserId = fromId;
        challenge.telegramUsername = fromUsername || `id_${fromId}`;
        challenge.telegramFirstName = fromFirstName;
        challenge.verifiedAt = now;
        challenge.mismatchError = undefined;
        await saveChallengeRecord(challenge);

        if (chatId) {
          const botLabel = fromUsername ? `@${fromUsername}` : fromFirstName || `ID ${fromId}`;
          await telegramApiFetch('sendMessage', {
            chat_id: chatId,
            text: `Verified! Your Telegram (${botLabel}) is now linked for AutoBid KYC verification (@${challenge.autobidUsername}). Return to AutoBid to continue.`,
          }).catch(() => {});
        }
      }

      if (lastUpdateId > prevOffset) {
        await persistLastUpdateOffset(lastUpdateId);
      }

      return {};
    } catch (err: any) {
      if (err?.status === 409 || err?.telegramCode === 409) {
        return {
          webhookConflict: true,
          error:
            'This Telegram bot currently has an active webhook URL configured. Remove the webhook (via Telegram Bot API deleteWebhook) so AutoBid verification polling can read incoming /start messages.',
        };
      }
      return {
        error: err?.message || 'Unable to check Telegram bot updates.',
      };
    } finally {
      updateSyncPromise = null;
    }
  })();

  return updateSyncPromise;
}

export async function checkTelegramChallengeForUser(params: {
  uid: string;
  challengeToken?: string;
}): Promise<{
  verified: boolean;
  expired?: boolean;
  mismatchError?: string;
  webhookConflict?: boolean;
  error?: string;
  telegramUserId?: string;
  telegramUsername?: string;
  telegramVerifiedAt?: number;
}> {
  pruneExpiredChallenges();

  const tokenToCheck = params.challengeToken?.trim();
  const challenge = tokenToCheck
    ? await getChallengeByToken(tokenToCheck)
    : await getLatestChallengeForUid(params.uid);

  if (!challenge) {
    return { verified: false, expired: true, error: 'No active Telegram verification session found.' };
  }

  if (challenge.uid !== params.uid) {
    return { verified: false, expired: true, error: 'Telegram verification session expired or invalid.' };
  }

  if (challenge.verified) {
    return {
      verified: true,
      telegramUserId: challenge.telegramUserId,
      telegramUsername: challenge.telegramUsername,
      telegramVerifiedAt: challenge.verifiedAt,
    };
  }

  if (Date.now() > challenge.expiresAt) {
    return { verified: false, expired: true, error: 'Telegram verification code expired. Generate a new link.' };
  }

  const syncRes = await syncTelegramUpdatesSerialized();
  if (syncRes.webhookConflict) {
    return { verified: false, webhookConflict: true, error: syncRes.error };
  }
  if (syncRes.error) {
    return { verified: false, error: syncRes.error };
  }

  const refreshed = await getChallengeByToken(challenge.token) || challenge;
  if (refreshed.verified) {
    return {
      verified: true,
      telegramUserId: refreshed.telegramUserId,
      telegramUsername: refreshed.telegramUsername,
      telegramVerifiedAt: refreshed.verifiedAt,
    };
  }

  if (refreshed.mismatchError) {
    return { verified: false, mismatchError: refreshed.mismatchError };
  }

  return { verified: false };
}
