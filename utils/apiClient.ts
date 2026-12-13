import { auth } from '../firebase';

/**
 * Wrapper around fetch() that attaches the current user's Firebase ID token
 * in the Authorization: Bearer <token> header for authenticated backend API calls.
 */
export async function authFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs?: number
): Promise<Response> {
  const headers = new Headers(init.headers || {});

  if (!headers.has('Content-Type') && init.body && typeof init.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }

  try {
    const user = auth.currentUser;
    if (user) {
      const token = await user.getIdToken();
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
    }
  } catch (err) {
    console.warn('[authFetch] Unable to retrieve Firebase ID token:', err);
  }

  if (!timeoutMs || timeoutMs <= 0) {
    return fetch(input, {
      ...init,
      headers,
    });
  }

  const controller = new AbortController();
  const externalSignal = init.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, {
      ...init,
      headers,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export async function getAuthToken(): Promise<string | null> {
  try {
    const user = auth.currentUser;
    if (!user) return null;
    return await user.getIdToken();
  } catch {
    return null;
  }
}

export async function parseJsonResponse<T = any>(res: Response): Promise<T> {
  const rawText = await res.text();
  const trimmed = rawText.trim();
  if (!trimmed) {
    if (!res.ok) {
      throw new Error(`Server request failed (HTTP ${res.status}).`);
    }
    return {} as T;
  }
  if (trimmed.startsWith('<')) {
    throw new Error(
      `Server returned a temporary gateway/HTML response (HTTP ${res.status}). Please retry in a moment.`
    );
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new Error(`Invalid JSON response from server (HTTP ${res.status}).`);
  }
}

