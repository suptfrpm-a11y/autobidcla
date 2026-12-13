export const UNPROTECTED_RISK_NOTICE_TEXT =
  'AutoBid is not involved if this deal succeeds or fails between you two, unless the vehicle, ownership or any illegal act is involved. Continue at your own risk.';

export const CONTACT_CAUTION_UNPROTECTED_TEXT = 'Take care when sharing personal details';

export const CONTACT_CAUTION_PROTECTED_TEXT = 'Keep sharing safe and only share what the deal needs';

export const PROTECTED_MODE_BADGE_TEXT = 'Protected by AutoBid — this conversation may be reviewed';

export const CONTACT_BLOCKED_WARNING_TEXT = CONTACT_CAUTION_UNPROTECTED_TEXT;

export interface ContactDetectionResult {
  blocked: boolean;
  reason?: string;
  detectionSource: 'regex' | 'groq' | 'clean';
  uncertain?: boolean;
}

const ZERO_WIDTH_REGEX = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

// Devanagari (०-९), Arabic-Indic (٠-٩), Eastern Arabic-Indic (۰-۹), Fullwidth (０-９)
function normalizeUnicodeDigits(input: string): string {
  let out = input.normalize('NFKC').replace(ZERO_WIDTH_REGEX, '');
  out = out.replace(/[\u0966-\u096F]/g, (ch) => String(ch.charCodeAt(0) - 0x0966));
  out = out.replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660));
  out = out.replace(/[\u06F0-\u06F9]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0));
  out = out.replace(/[\uFF10-\uFF19]/g, (ch) => String(ch.charCodeAt(0) - 0xff10));
  // Circled digits ①-⑨ and ⓪
  out = out.replace(/\u24EA/g, '0');
  out = out.replace(/[\u2460-\u2468]/g, (ch) => String(ch.charCodeAt(0) - 0x2460 + 1));
  return out;
}

// Single-digit word map covering English, Hindi (Devanagari), and Hinglish spellings
const SINGLE_DIGIT_WORDS: Record<string, string> = {
  // English
  zero: '0',
  oh: '0',
  nil: '0',
  one: '1',
  won: '1',
  two: '2',
  too: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
  niner: '9',
  // Hinglish
  shunya: '0',
  shoonya: '0',
  sunya: '0',
  sifar: '0',
  sifr: '0',
  ek: '1',
  ik: '1',
  ikk: '1',
  aik: '1',
  do: '2',
  doo: '2',
  teen: '3',
  tin: '3',
  char: '4',
  chaar: '4',
  paanch: '5',
  panch: '5',
  paach: '5',
  pach: '5',
  chhe: '6',
  che: '6',
  cheh: '6',
  chhah: '6',
  chha: '6',
  saat: '7',
  sat: '7',
  aath: '8',
  ath: '8',
  aat: '8',
  nau: '9',
  nao: '9',
  // Devanagari Hindi words
  'शून्य': '0',
  'एक': '1',
  'दो': '2',
  'तीन': '3',
  'चार': '4',
  'पांच': '5',
  'पाँच': '5',
  'छह': '6',
  'छे': '6',
  'सात': '7',
  'आठ': '8',
  'नौ': '9',
};

// Multi-digit number words sometimes spoken in phone numbers (Hindi/Hinglish/English)
const TWO_DIGIT_WORDS: Record<string, string> = {
  ten: '10',
  das: '10',
  'दस': '10',
  eleven: '11',
  gyarah: '11',
  gyara: '11',
  twelve: '12',
  barah: '12',
  bara: '12',
  thirteen: '13',
  terah: '13',
  tera: '13',
  fourteen: '14',
  chaudah: '14',
  chauda: '14',
  fifteen: '15',
  pandrah: '15',
  pandra: '15',
  sixteen: '16',
  solah: '16',
  sola: '16',
  seventeen: '17',
  satrah: '17',
  satra: '17',
  eighteen: '18',
  atharah: '18',
  athara: '18',
  nineteen: '19',
  unnis: '19',
  unees: '19',
  twenty: '20',
  bees: '20',
  thirty: '30',
  tees: '30',
  forty: '40',
  chalis: '40',
  fifty: '50',
  pachas: '50',
  sixty: '60',
  saath: '60',
  seventy: '70',
  sattar: '70',
  eighty: '80',
  assi: '80',
  ninety: '90',
  nabbe: '90',
};

const PRICE_OR_METRIC_FOLLOWERS = new Set([
  'lakh',
  'lakhs',
  'lac',
  'lacs',
  'crore',
  'crores',
  'cr',
  'hazar',
  'hazaar',
  'thousand',
  'hundred',
  'sau',
  'rs',
  'inr',
  'rupees',
  'rupee',
  'km',
  'kms',
  'kilometer',
  'kilometers',
  'cc',
  'bhp',
  'hp',
  'rpm',
  'year',
  'years',
  'month',
  'months',
  'day',
  'days',
  'hour',
  'hours',
  'min',
  'mins',
  'minutes',
  'percent',
]);

const PRICE_PREFIXES = new Set(['₹', 'rs', 'inr', 'price', 'budget', 'km', 'odo', 'odometer', 'model', 'year']);

const EMAIL_STANDARD_REGEX = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const EMAIL_OBFUSCATED_REGEX =
  /\b[a-z0-9._%+-]+\s*(?:\(|\[|\{)?\s*(?:at|@)\s*(?:\)|\]|\})?\s*[a-z0-9.-]+\s*(?:\(|\[|\{)?\s*(?:dot|\.)\s*(?:\)|\]|\})?\s*(?:com|in|org|net|co|io|edu|gov|me|info|biz|uk|us|ae)\b/i;
const EMAIL_DOMAIN_MENTION_REGEX =
  /\b[a-z0-9._%+-]{2,}\s*(?:at|@|\(at\)|\[at\])?\s*(?:gmail|yahoo|outlook|hotmail|icloud|protonmail|proton|rediffmail|live|ymail)\b/i;

const SOCIAL_URL_REGEX =
  /(?:https?:\/\/)?(?:www\.|api\.|chat\.|m\.)?(?:wa\.me|whatsapp\.com|t\.me|telegram\.me|telegram\.dog|instagram\.com|instagr\.am|ig\.me)\b[^\s]*/i;

const SOCIAL_HANDLE_CONTEXT_REGEX =
  /\b(?:whatsapp|watsapp|whatapp|whatsap|wapp|wp|telegram|tele|tg|instagram|insta|ig|snapchat|snap|signal)\b[^.\n]{0,40}?(?:@[a-z0-9_.]{2,}|\b(?:id|handle|account|user|username|no|num|number|link|pe|par|is|=|:)\s*[@:]?\s*[a-z0-9_.-]{3,}|\b\d{5,}\b)/i;

const HANDLE_FOLLOWED_BY_SOCIAL_REGEX =
  /@[a-z0-9_.]{2,30}\s*(?:pe|par|on|in)?\s*(?:whatsapp|watsapp|wp|telegram|tg|instagram|insta|ig)\b/i;

const DIRECT_SOCIAL_INVITE_REGEX =
  /\b(?:ping|msg|message|text|dm|pm|call|connect|contact|chat|reach|add|find)\s+(?:me\s+)?(?:on|at|pe|par|via)\s+(?:whatsapp|watsapp|whatapp|wp|telegram|tg|instagram|insta|ig)\b/i;

const CONTACT_INTENT_REGEX =
  /\b(?:phone|mobile|mob|cell|number|num|no\.|call|dial|ring|whatsapp|watsapp|wp|telegram|tg|insta|instagram|ig|email|mail|gmail|contact|reach|outside|bahar)\b/i;

function extractDigitTokenSequence(normalized: string): {
  totalDigitLen: number;
  maxRunLen: number;
  separatedGroupCount: number;
  hasExplicitTenDigitPhone: boolean;
  hasSeparatedPhonePattern: boolean;
} {
  // Explicit 10+ digit patterns with spaces, dots, dashes, parens, slashes, underscores, asterisks
  const separatedCandidates =
    normalized.match(/(?:\+?\d[\d\s.\-_()/\\*,]{7,20}\d)/g) || [];

  let hasExplicitTenDigitPhone = false;
  let hasSeparatedPhonePattern = false;

  for (const cand of separatedCandidates) {
    const trimmed = cand.trim();
    const digitsOnly = trimmed.replace(/\D/g, '');
    if (digitsOnly.length < 7 || digitsOnly.length > 15) continue;

    // Check immediate prefix in original normalized string to avoid flagging "₹ 12,50,000" or "INR 500000"
    const idx = normalized.indexOf(cand);
    const before = idx > 0 ? normalized.slice(Math.max(0, idx - 12), idx).toLowerCase() : '';
    const after = normalized.slice(idx + cand.length, idx + cand.length + 14).toLowerCase();
    const isCurrencyFormatted =
      (/(?:₹|rs\.?|inr)\s*$/i.test(before) && /^[0-9,.\s]+$/.test(trimmed) && !/[-\-_()/\\*]/.test(trimmed)) ||
      /^\s*(?:km|kms|cc|rs|inr|\/-|lakh|crore)\b/i.test(after);

    if (isCurrencyFormatted && digitsOnly.length <= 8) {
      continue;
    }

    // Standard Indian mobile 10-digit (6-9XXXXXXXXX) or +91 / 0 prefixed or 10+ digits
    if (/^(?:91|0)?[6-9]\d{9}$/.test(digitsOnly) || digitsOnly.length === 10 || (trimmed.startsWith('+') && digitsOnly.length >= 8)) {
      hasExplicitTenDigitPhone = true;
    }

    // Separated digit groups like "98 76 54 32 10", "987-654-3210", "9.8.7.6.5.4.3.2.1.0"
    const sepGroups = trimmed.split(/[\s.\-_()/\\*]+/).filter((g) => /^\d+$/.test(g));
    if (sepGroups.length >= 3 && digitsOnly.length >= 8) {
      hasSeparatedPhonePattern = true;
    } else if (sepGroups.length === 2 && digitsOnly.length >= 9 && sepGroups.every((g) => g.length >= 3)) {
      hasSeparatedPhonePattern = true;
    }
  }

  // Tokenize words & numbers to catch English/Hindi/Hinglish spelled numbers and mixed tokens ("98 seven six 54...")
  const rawTokens = normalized
    .toLowerCase()
    .replace(/[.,;:!?()[\]{}"']/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  let totalDigitLen = 0;
  let curRunLen = 0;
  let maxRunLen = 0;
  let separatedGroupCount = 0;
  let repeatMultiplier = 1;

  for (let i = 0; i < rawTokens.length; i++) {
    const tok = rawTokens[i];
    const prev = i > 0 ? rawTokens[i - 1] : '';
    const next = i + 1 < rawTokens.length ? rawTokens[i + 1] : '';

    if (tok === 'double' || tok === 'dbl') {
      repeatMultiplier = 2;
      continue;
    }
    if (tok === 'triple' || tok === 'trpl') {
      repeatMultiplier = 3;
      continue;
    }

    // Skip unambiguous price/year/mileage phrasing like "5 lakh", "ek lakh", "2022 model", "45000 km"
    if (PRICE_OR_METRIC_FOLLOWERS.has(next) && (/^\d{1,7}$/.test(tok) || SINGLE_DIGIT_WORDS[tok] || TWO_DIGIT_WORDS[tok])) {
      repeatMultiplier = 1;
      curRunLen = 0;
      continue;
    }
    if (PRICE_PREFIXES.has(prev) && /^\d{1,7}$/.test(tok)) {
      repeatMultiplier = 1;
      curRunLen = 0;
      continue;
    }

    let mappedDigits = '';
    if (/^\d+$/.test(tok)) {
      mappedDigits = tok;
    } else if (SINGLE_DIGIT_WORDS[tok]) {
      mappedDigits = SINGLE_DIGIT_WORDS[tok].repeat(repeatMultiplier);
    } else if (TWO_DIGIT_WORDS[tok]) {
      mappedDigits = TWO_DIGIT_WORDS[tok];
    } else if (tok === 'no' && i + 1 < rawTokens.length && (SINGLE_DIGIT_WORDS[next] || /^\d/.test(next))) {
      // Hinglish "no" = 9 when part of a number sequence like "no aath saat chhe..."
      mappedDigits = '9';
    }

    repeatMultiplier = 1;

    if (mappedDigits) {
      totalDigitLen += mappedDigits.length;
      curRunLen += mappedDigits.length;
      separatedGroupCount += 1;
      if (curRunLen > maxRunLen) maxRunLen = curRunLen;
    } else {
      // Allow 1-2 connector words ("and", "aur", "then", "phir", "fir", "dash", "dot", "-") inside a run
      if (!['and', 'aur', 'then', 'phir', 'fir', 'dash', 'dot', '-', 'plus'].includes(tok)) {
        curRunLen = 0;
      }
    }
  }

  return {
    totalDigitLen,
    maxRunLen,
    separatedGroupCount,
    hasExplicitTenDigitPhone,
    hasSeparatedPhonePattern,
  };
}

export function runContactRegexCheck(rawText: string): ContactDetectionResult {
  const text = String(rawText || '').trim();
  if (!text) {
    return { blocked: false, detectionSource: 'clean' };
  }

  const normalized = normalizeUnicodeDigits(text);

  if (EMAIL_STANDARD_REGEX.test(normalized) || EMAIL_OBFUSCATED_REGEX.test(normalized) || EMAIL_DOMAIN_MENTION_REGEX.test(normalized)) {
    return {
      blocked: true,
      reason: 'Email address detected',
      detectionSource: 'regex',
    };
  }

  if (
    SOCIAL_URL_REGEX.test(normalized) ||
    SOCIAL_HANDLE_CONTEXT_REGEX.test(normalized) ||
    HANDLE_FOLLOWED_BY_SOCIAL_REGEX.test(normalized) ||
    DIRECT_SOCIAL_INVITE_REGEX.test(normalized)
  ) {
    return {
      blocked: true,
      reason: 'External messaging link or handle detected',
      detectionSource: 'regex',
    };
  }

  const seq = extractDigitTokenSequence(normalized);

  if (seq.hasExplicitTenDigitPhone || seq.hasSeparatedPhonePattern) {
    return {
      blocked: true,
      reason: 'Phone number detected',
      detectionSource: 'regex',
    };
  }

  // Spelled-out / mixed-word phone numbers (English, Hindi, Hinglish): >= 7 digit tokens in sequence or >= 8 total
  if (seq.maxRunLen >= 7 || (seq.totalDigitLen >= 8 && seq.separatedGroupCount >= 2)) {
    return {
      blocked: true,
      reason: 'Number sequence detected',
      detectionSource: 'regex',
    };
  }

  // Uncertain edge case: shorter partial digit sequence combined with contact intent, OR standalone @handle
  const hasContactWords = CONTACT_INTENT_REGEX.test(normalized);
  const hasSuspiciousDigits = seq.totalDigitLen >= 4 || /\d{4,}/.test(normalized);
  const hasStandaloneAtHandle = /(?:^|\s)@[a-z0-9_.]{3,30}\b/i.test(normalized);

  if ((hasContactWords && (hasSuspiciousDigits || hasStandaloneAtHandle)) || seq.maxRunLen >= 5) {
    return {
      blocked: false,
      uncertain: true,
      detectionSource: 'clean',
    };
  }

  return {
    blocked: false,
    uncertain: false,
    detectionSource: 'clean',
  };
}

export async function detectContactSharing(
  rawText: string,
  groqClassifier?: (promptText: string) => Promise<boolean>
): Promise<ContactDetectionResult> {
  const fastCheck = runContactRegexCheck(rawText);
  if (fastCheck.blocked) {
    return fastCheck;
  }

  if (fastCheck.uncertain && groqClassifier) {
    try {
      const flaggedByGroq = await groqClassifier(rawText);
      if (flaggedByGroq) {
        return {
          blocked: true,
          reason: 'Contact sharing intent detected by AI classifier',
          detectionSource: 'groq',
        };
      }
    } catch {
      // If Groq fails on an uncertain case, only fall back to regex decision
    }
  }

  return {
    blocked: false,
    detectionSource: 'clean',
  };
}
