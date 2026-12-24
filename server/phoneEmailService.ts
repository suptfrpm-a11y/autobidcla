import { PhoneEmailVerificationData } from '../types';

const DEFAULT_PHONE_EMAIL_CLIENT_ID = '17933325288218278988';
const LEGACY_SAMPLE_CLIENT_IDS = new Set(['15695407177920574360']);
const PHONE_EMAIL_TIMEOUT_MS = 10000;
const ALLOWED_PHONE_EMAIL_HOSTS = new Set(['user.phone.email']);

export function getPhoneEmailClientId(): string {
  const configured = process.env.PHONE_EMAIL_CLIENT_ID?.trim();
  if (configured && /^\d{6,32}$/.test(configured) && !LEGACY_SAMPLE_CLIENT_IDS.has(configured)) {
    return configured;
  }
  return DEFAULT_PHONE_EMAIL_CLIENT_ID;
}

export function validatePhoneEmailJsonUrl(
  rawUrl: unknown
): { valid: true; url: string } | { valid: false; error: string } {
  if (typeof rawUrl !== 'string') {
    return { valid: false, error: 'Missing Phone.Email verification URL.' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 512) {
    return { valid: false, error: 'Invalid Phone.Email verification URL.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Malformed Phone.Email verification URL.' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, error: 'Phone.Email verification URL must use HTTPS.' };
  }

  if (parsed.username || parsed.password || parsed.port) {
    return { valid: false, error: 'Invalid Phone.Email verification URL host.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_PHONE_EMAIL_HOSTS.has(host)) {
    return {
      valid: false,
      error: 'Untrusted Phone.Email verification URL host.'
    };
  }

  if (
    parsed.search ||
    parsed.hash ||
    parsed.pathname.includes('..') ||
    !/^\/[a-zA-Z0-9/._-]+\.json$/.test(parsed.pathname)
  ) {
    return {
      valid: false,
      error: 'Invalid Phone.Email JSON payload path.'
    };
  }

  return { valid: true, url: parsed.toString() };
}

function normalizePhoneEmailParts(rawCountryCode: unknown, rawPhoneNumber: unknown): {
  valid: true;
  countryCode: string;
  phoneNumber: string;
  fullPhoneNumber: string;
} | { valid: false; error: string } {
  const ccDigits = String(rawCountryCode || '').replace(/\D/g, '');
  const phoneDigits = String(rawPhoneNumber || '').replace(/\D/g, '');

  if (!phoneDigits) {
    return {
      valid: false,
      error: 'Phone.Email response did not include a verified phone number.'
    };
  }

  let combinedDigits = phoneDigits;
  if (ccDigits) {
    if (
      phoneDigits.startsWith(ccDigits) &&
      phoneDigits.length > ccDigits.length + 6
    ) {
      combinedDigits = phoneDigits;
    } else {
      combinedDigits = `${ccDigits}${phoneDigits}`;
    }
  }

  if (!/^\d{8,15}$/.test(combinedDigits)) {
    return {
      valid: false,
      error: 'Verified phone number from Phone.Email has an invalid digit length.'
    };
  }

  const normalizedCc = ccDigits ? `+${ccDigits}` : '';
  const localNumber =
    ccDigits && combinedDigits.startsWith(ccDigits)
      ? combinedDigits.slice(ccDigits.length)
      : phoneDigits;

  return {
    valid: true,
    countryCode: normalizedCc,
    phoneNumber: localNumber,
    fullPhoneNumber: `+${combinedDigits}`
  };
}

export async function fetchPhoneEmailVerifiedUser(
  rawUrl: unknown
): Promise<
  | { success: true; data: PhoneEmailVerificationData }
  | { success: false; code: string; statusCode: number; error: string }
> {
  const checked = validatePhoneEmailJsonUrl(rawUrl);
  if ('error' in checked) {
    return {
      success: false,
      code: 'INVALID_USER_JSON_URL',
      statusCode: 400,
      error: checked.error
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PHONE_EMAIL_TIMEOUT_MS);

  try {
    const res = await fetch(checked.url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: controller.signal
    });

    if (!res.ok) {
      return {
        success: false,
        code: `PHONE_EMAIL_HTTP_${res.status}`,
        statusCode: 422,
        error: `Unable to fetch verified phone details from Phone.Email (HTTP ${res.status}).`
      };
    }

    const rawText = await res.text();
    let jsonData: Record<string, any>;
    try {
      jsonData = JSON.parse(rawText);
    } catch {
      return {
        success: false,
        code: 'INVALID_JSON_PAYLOAD',
        statusCode: 422,
        error: 'Phone.Email returned an unreadable verification payload.'
      };
    }

    const normalized = normalizePhoneEmailParts(
      jsonData?.user_country_code,
      jsonData?.user_phone_number
    );
    if ('error' in normalized) {
      return {
        success: false,
        code: 'MISSING_PHONE_NUMBER',
        statusCode: 422,
        error: normalized.error
      };
    }

    const firstName =
      typeof jsonData?.user_first_name === 'string'
        ? jsonData.user_first_name.trim().slice(0, 120)
        : '';
    const lastName =
      typeof jsonData?.user_last_name === 'string'
        ? jsonData.user_last_name.trim().slice(0, 120)
        : '';

    return {
      success: true,
      data: {
        countryCode: normalized.countryCode,
        phoneNumber: normalized.phoneNumber,
        fullPhoneNumber: normalized.fullPhoneNumber,
        ...(firstName ? { firstName } : {}),
        ...(lastName ? { lastName } : {}),
        userJsonUrl: checked.url,
        verifiedAt: Date.now()
      }
    };
  } catch (err: any) {
    const isAbort = err?.name === 'AbortError';
    console.warn('[PhoneEmail] Verification JSON fetch failed:', err?.message || err);
    return {
      success: false,
      code: isAbort ? 'PHONE_EMAIL_TIMEOUT' : 'PHONE_EMAIL_NETWORK_ERROR',
      statusCode: 422,
      error: isAbort
        ? 'Phone.Email verification timed out. Please complete the SMS OTP check again.'
        : 'Unable to retrieve Phone.Email verification result right now. Please try again.'
    };
  } finally {
    clearTimeout(timer);
  }
}
