import fs from "fs";
import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import cors from "cors";
import rateLimit from "express-rate-limit";
import crypto from "crypto";
import {
  adminAuth,
  adminDb,
  adminStorage,
  FieldValue,
  checkAdminDbAvailable,
  verifyIdTokenStrict,
  extractBearerToken,
  isAccountSuspended,
  resolveAuthContext,
  requireAuth,
  requireMoneyAuth,
  requireRole,
  STAFF_ROLES,
  FINANCE_ROLES,
  ADMIN_ONLY,
  getBootstrapAdminEmails,
  isFirestoreNotFoundOrDeniedError,
  markAdminDbUnavailable,
  isAdminAuthIamAvailable,
  markAdminAuthIamUnavailable,
  firebaseWebConfig,
  patchFirestoreDocViaRest
} from "./server/firebaseAdmin";
import { isEmailServiceConfigured, sendSecurityOtpEmail } from "./server/emailService";
import { isDisposableEmail, domainCanReceiveMail, getEmailDomain, DISPOSABLE_EMAIL_MESSAGE } from "./server/emailPolicy";
import { generateSecureSixDigitOtp, saveOtpChallenge, verifyOtpChallenge } from "./server/otpStore";
import { serverState, persistLocalState, readCollectionMerged, upsertDocDual, deleteDocDual } from "./server/serverState";
import {
  isTelegramConfigured,
  getConfiguredBotUsername,
  createTelegramVerificationChallenge,
  checkTelegramChallengeForUser
} from "./server/telegramService";
import {
  getPhoneEmailClientId,
  fetchPhoneEmailVerifiedUser
} from "./server/phoneEmailService";
import {
  getRazorpayKeyCredentials,
  getRazorpayWebhookSecret,
  verifyHmacSha256Signature,
  callRazorpayApi,
  creditRazorpayOrderOnce,
  markRazorpayOrderFailed
} from "./server/razorpayDepositService";
import { GoogleGenAI, Type, ThinkingLevel } from "@google/genai";
import { buildVerificationAnalytics, DOCUMENT_CATEGORIES } from "./utils/verificationAnalytics";
import {
  CONTACT_BLOCKED_WARNING_TEXT,
  UNPROTECTED_RISK_NOTICE_TEXT,
  CONTACT_CAUTION_UNPROTECTED_TEXT,
  CONTACT_CAUTION_PROTECTED_TEXT,
  detectContactSharing
} from "./server/contactBlocker";
import {
  calculateDealAssuranceFee,
  roundCurrency2,
  normalizeIdDocValue,
  buildBlockedIdDocKey,
  buildInitialDealRecord,
  isDealProtected,
  writeDealCreatedInTx,
  recordVehicleParticipantBid,
  checkBlockedIdentityDocument
} from "./server/dealAssuranceService";
import {
  configureLiveAuctionEngine,
  invalidateAppConfigCache,
  invalidateUserBidCache,
  processQueuedLiveBid,
  subscribeAuctionSseStream,
  flushAuctionImmediately,
  flushAllPendingAuctions,
  syncLiveAuctionFromDb,
  notifyAuctionConcluded,
  resetCompromisedAuctionMemory,
  removeLiveAuctionFromMemory,
  patchLiveAuctionScheduleInMemory
} from "./server/liveAuctionEngine";
import {
  getUserNotificationCollection,
  setNotificationInTx,
  setNotificationInBatch,
  writeUserNotification,
  notifyStaffUsers,
  notifyAuctionStartedSubscribers,
  pruneExpiredUserNotifications,
  startNotificationCleanupScheduler
} from "./server/notificationService";

// Hydrate missing env vars (or replace stale container test keys) from gitignored .env if present
(function hydrateRuntimeEnvFromDotEnv() {
  try {
    const envPath = path.join(process.cwd(), '.env');
    if (!fs.existsSync(envPath)) return;
    const raw = fs.readFileSync(envPath, 'utf-8');
    const parsed: Record<string, string> = {};
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1).trim();
      }
      if (key && val) {
        parsed[key] = val;
      }
    }

    for (const [key, val] of Object.entries(parsed)) {
      const cur = process.env[key]?.trim();
      if (!cur) {
        process.env[key] = val;
      }
    }
  } catch (err) {
    console.warn('[Env] Could not load .env file:', err);
  }
})();

// ----------------------------------------------------
// Groq Cloud AI Engine (configured strictly via env)
// ----------------------------------------------------
const GROQ_MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'];
const GROQ_VISION_MODELS = ['qwen/qwen3.8-27b'];
const groqModelCooldownUntil = new Map<string, number>();
const groqVisionResponseCache = new Map<string, { value: any; expiresAt: number }>();
const groqVisionInFlight = new Map<string, Promise<any>>();

function getGroqApiKey(): string {
  const key = process.env.GROQ_API_KEY?.trim();
  if (!key) {
    throw new Error("GROQ_API_KEY environment variable is not configured on the server.");
  }
  return key;
}

function parseGroqRetryAfterMs(errText: string): number {
  const match = errText.match(/Please try again in\s+(\d+(?:\.\d+)?)\s*(ms|s|m)/i);
  if (!match) return 15000;
  const val = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (Number.isNaN(val) || val <= 0) return 15000;
  if (unit === 'ms') return Math.min(60000, Math.ceil(val));
  if (unit === 'm') return Math.min(60000, Math.ceil(val * 60000));
  return Math.min(60000, Math.ceil(val * 1000));
}

async function runDeduplicatedVisionTask<T>(
  cacheKey: string,
  task: () => Promise<T>,
  ttlMs = 5 * 60 * 1000
): Promise<T> {
  const now = Date.now();
  const cached = groqVisionResponseCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.value as T;
  }
  if (groqVisionResponseCache.size > 200) {
    for (const [k, v] of groqVisionResponseCache.entries()) {
      if (v.expiresAt <= now) groqVisionResponseCache.delete(k);
    }
  }
  const existing = groqVisionInFlight.get(cacheKey);
  if (existing) {
    return existing as Promise<T>;
  }
  const promise = (async () => {
    try {
      const result = await task();
      groqVisionResponseCache.set(cacheKey, { value: result, expiresAt: Date.now() + ttlMs });
      return result;
    } finally {
      groqVisionInFlight.delete(cacheKey);
    }
  })();
  groqVisionInFlight.set(cacheKey, promise);
  return promise;
}

function sanitizeGroqJsonText(raw: string): string {
  const cleaned = String(raw || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```json/gi, '')
    .replace(/```/g, '')
    .trim();
  if (!cleaned) return '';
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return cleaned.slice(firstBrace, lastBrace + 1);
  }
  return cleaned;
}

async function callGroqAI(options: {
  messages: Array<{ role: string; content: string | any[] }>;
  model?: string;
  models?: string[];
  temperature?: number;
  response_format?: { type: "json_object" };
  max_tokens?: number;
  timeoutMs?: number;
}): Promise<string> {
  const groqKey = getGroqApiKey();
  const isMultimodal = options.messages.some(m => Array.isArray(m.content));
  const defaultPool = isMultimodal ? GROQ_VISION_MODELS : GROQ_MODELS;
  const baseModels = options.models && options.models.length > 0 ? options.models : defaultPool;
  const candidateModels = options.model
    ? [options.model, ...baseModels.filter(m => m !== options.model)]
    : baseModels;
  const models = isMultimodal
    ? candidateModels.filter(m => GROQ_VISION_MODELS.includes(m))
    : candidateModels;
  const targetModels = models.length > 0 ? models : defaultPool;

  const sendRequest = async (
    model: string,
    effectiveMaxTokens: number,
    includeResponseFormat: boolean
  ) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs || 15000);
    const isGptOss = model.startsWith('openai/gpt-oss-');

    try {
      const payload: Record<string, any> = {
        model,
        messages: options.messages,
        temperature: options.temperature ?? 0.2,
        max_tokens: effectiveMaxTokens,
      };
      if (includeResponseFormat && options.response_format) {
        payload.response_format = options.response_format;
      }
      // GPT-OSS reasoning models share max_tokens with hidden reasoning; keep reasoning low for concise/JSON calls
      if (isGptOss && (options.response_format || (options.max_tokens ?? 900) <= 1500)) {
        payload.reasoning_effort = 'low';
      }

      const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${groqKey}`
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      return response;
    } finally {
      clearTimeout(timer);
    }
  };

  let lastError: any = null;
  for (const model of targetModels) {
    const cooldownUntil = groqModelCooldownUntil.get(model) || 0;
    if (cooldownUntil > Date.now()) {
      const remainingSec = Math.ceil((cooldownUntil - Date.now()) / 1000);
      lastError = new Error(`Groq model ${model} in rate-limit cooldown (${remainingSec}s remaining)`);
      continue;
    }

    try {
      // qwen/qwen3.8-27b on-demand tier caps OTPM at 1000 tokens; GPT-OSS models need headroom for reasoning + JSON
      const requestedMax = options.max_tokens ?? 900;
      const isQwen = model.includes('qwen3.8-27b');
      const isGptOss = model.startsWith('openai/gpt-oss-');
      const effectiveMaxTokens = isQwen
        ? Math.min(requestedMax, 800)
        : isGptOss && options.response_format
        ? Math.max(requestedMax, 1200)
        : requestedMax;

      let response = await sendRequest(model, effectiveMaxTokens, Boolean(options.response_format));

      if (!response.ok) {
        const errText = await response.text();
        // If Groq's strict json_object validation fails (e.g. reasoning consumed tokens -> failed_generation=""),
        // retry once without constrained response_format and extract JSON cleanly from the completion.
        if (
          response.status === 400 &&
          options.response_format &&
          errText.includes('json_validate_failed')
        ) {
          response = await sendRequest(model, Math.max(effectiveMaxTokens, isQwen ? 800 : 1500), false);
          if (response.ok) {
            const retryData: any = await response.json();
            const retryContent = retryData.choices?.[0]?.message?.content;
            if (typeof retryContent === 'string') {
              const sanitized = sanitizeGroqJsonText(retryContent);
              if (sanitized) return sanitized;
            }
          } else {
            const retryErrText = await response.text();
            if (response.status === 429) {
              groqModelCooldownUntil.set(model, Date.now() + parseGroqRetryAfterMs(retryErrText));
            }
            throw new Error(`Groq HTTP ${response.status}: ${retryErrText}`);
          }
        }

        if (response.status === 429) {
          const waitMs = parseGroqRetryAfterMs(errText);
          groqModelCooldownUntil.set(model, Date.now() + waitMs);
        }
        throw new Error(`Groq HTTP ${response.status}: ${errText}`);
      }

      const data: any = await response.json();
      const content = data.choices?.[0]?.message?.content;
      if (typeof content === 'string') {
        const cleaned = content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
        return options.response_format ? sanitizeGroqJsonText(cleaned) : cleaned;
      }
    } catch (err: any) {
      lastError = err;
      console.warn(`[Groq AI] Model ${model} failed${targetModels.length > 1 ? ', trying next' : ''}:`, err?.message);
    }
  }

  throw lastError || new Error("All Groq models failed");
}

// Built-in car model catalog for fast non-secret responses
const BRAND_MODELS_CATALOG: Record<string, string[]> = {
  toyota: ["Camry", "Corolla", "RAV4", "Highlander", "Tacoma", "Tundra", "Prius", "4Runner", "Sienna", "Supra", "Crown", "Land Cruiser", "Fortuner", "Innova Crysta", "Glanza", "Urban Cruiser Hyryder"],
  honda: ["Civic", "Accord", "CR-V", "Pilot", "HR-V", "Odyssey", "Passport", "Ridgeline", "Fit", "City", "Amaze", "Elevate"],
  ford: ["F-150", "Mustang", "Explorer", "Escape", "Bronco", "Bronco Sport", "Edge", "Ranger", "Expedition", "Maverick", "Transit"],
  chevrolet: ["Silverado 1500", "Equinox", "Malibu", "Tahoe", "Traverse", "Colorado", "Suburban", "Camaro", "Corvette", "Trailblazer", "Trax"],
  bmw: ["3 Series", "5 Series", "7 Series", "X1", "X3", "X5", "X7", "M3", "M4", "M5", "4 Series", "i4", "iX", "Z4"],
  mercedes: ["C-Class", "E-Class", "S-Class", "GLC", "GLE", "GLS", "CLA", "GLA", "GLB", "A-Class", "AMG GT", "G-Class", "EQE", "EQS"],
  "mercedes-benz": ["C-Class", "E-Class", "S-Class", "GLC", "GLE", "GLS", "CLA", "GLA", "GLB", "A-Class", "AMG GT", "G-Class", "EQE", "EQS"],
  audi: ["A3", "A4", "A5", "A6", "A7", "A8", "Q3", "Q5", "Q7", "Q8", "RS6", "e-tron GT", "TT"],
  hyundai: ["Elantra", "Sonata", "Tucson", "Santa Fe", "Kona", "Palisade", "Venue", "Creta", "Ioniq 5", "Ioniq 6", "Verna", "i20", "Grand i10 Nios"],
  kia: ["Forte", "K5", "Sportage", "Sorento", "Telluride", "Soul", "Carnival", "EV6", "EV9", "Seltos", "Sonet", "Carens"],
  nissan: ["Altima", "Sentra", "Rogue", "Pathfinder", "Murano", "Frontier", "Titan", "Maxima", "Z", "Kicks", "Armada", "Magnite"],
  volkswagen: ["Jetta", "Passat", "Golf GTI", "Tiguan", "Atlas", "Taos", "ID.4", "Arteon", "Virtus", "Taigun", "Polo"],
  suzuki: ["Swift", "Baleno", "Dzire", "Brezza", "Ertiga", "Grand Vitara", "Fronx", "Jimny", "Alto K10", "WagonR", "Ciaz", "XL6"],
  "maruti suzuki": ["Swift", "Baleno", "Dzire", "Brezza", "Ertiga", "Grand Vitara", "Fronx", "Jimny", "Alto K10", "WagonR", "Ciaz", "XL6"],
  maruti: ["Swift", "Baleno", "Dzire", "Brezza", "Ertiga", "Grand Vitara", "Fronx", "Jimny", "Alto K10", "WagonR", "Ciaz", "XL6"],
  tata: ["Nexon", "Harrier", "Safari", "Punch", "Tiago", "Tigor", "Altroz", "Curvv", "Sierra"],
  mahindra: ["Thar", "Scorpio-N", "Scorpio Classic", "XUV700", "Bolero", "Bolero Neo", "XUV300", "XUV400"],
  tesla: ["Model 3", "Model Y", "Model S", "Model X", "Cybertruck"],
  subaru: ["Outback", "Forester", "Crosstrek", "Impreza", "WRX", "Ascent", "BRZ", "Legacy"],
  porsche: ["911", "Cayenne", "Macan", "Panamera", "Taycan", "718 Cayman", "718 Boxster"],
  lexus: ["ES", "RX", "NX", "IS", "GX", "LX", "UX", "LS", "LC"],
  jeep: ["Wrangler", "Grand Cherokee", "Cherokee", "Compass", "Gladiator", "Renegade", "Wagoneer"],
  "land rover": ["Defender", "Range Rover", "Range Rover Sport", "Range Rover Evoque", "Range Rover Velar", "Discovery"],
  mazda: ["Mazda3", "Mazda6", "CX-5", "CX-30", "CX-50", "CX-90", "MX-5 Miata"],
  volvo: ["XC90", "XC60", "XC40", "EX30", "EX90", "S60", "S90", "V60"],
  dodge: ["Charger", "Challenger", "Durango", "Hornet"],
  gmc: ["Sierra 1500", "Yukon", "Acadia", "Terrain", "Canyon", "Hummer EV"],
  cadillac: ["Escalade", "CT4", "CT5", "XT4", "XT5", "XT6", "Lyriq"],
  acura: ["MDX", "RDX", "TLX", "Integra"],
  infiniti: ["Q50", "Q60", "QX50", "QX55", "QX60", "QX80"],
  genesis: ["G70", "G80", "G90", "GV70", "GV80"],
  mitsubishi: ["Outlander", "Eclipse Cross", "Mirage", "Pajero Sport"],
  ram: ["1500", "2500", "3500", "ProMaster"],
  mini: ["Cooper", "Countryman", "Clubman"],
  jaguar: ["F-PACE", "E-PACE", "F-TYPE", "XF", "I-PACE"],
  "alfa romeo": ["Giulia", "Stelvio", "Tonale"],
  rivian: ["R1T", "R1S"],
  lucid: ["Air"],
  byd: ["Seal", "Atto 3", "Dolphin", "Han", "Tang"]
};

function getFallbackCarModels(brand: string): string[] {
  const cleanBrand = (brand || '').toLowerCase().trim();
  if (BRAND_MODELS_CATALOG[cleanBrand]) return BRAND_MODELS_CATALOG[cleanBrand];
  for (const [key, models] of Object.entries(BRAND_MODELS_CATALOG)) {
    if (cleanBrand.includes(key) || key.includes(cleanBrand)) return models;
  }
  return [`${brand} Standard`, `${brand} Sport`, `${brand} Touring`, `${brand} GT Edition`, `${brand} Limited`];
}

function getFallbackCarSpecs(brand?: string, model?: string) {
  const b = (brand || '').toLowerCase();
  const m = (model || '').toLowerCase();
  if (b.includes('tesla') || b.includes('rivian') || b.includes('lucid') || b.includes('byd') || m.includes('ev') || m.includes('electric') || m.includes('ioniq') || m.includes('taycan')) {
    return { engine: "Dual Electric Motor (AWD)", topSpeed: "145 mph", mpg: "112 MPGe", fuelType: "Electric" };
  }
  if (m.includes('hybrid') || m.includes('prius')) {
    return { engine: "2.5L 4-Cylinder Hybrid", topSpeed: "115 mph", mpg: "48/44 mpg", fuelType: "Hybrid" };
  }
  if (m.includes('f-150') || m.includes('silverado') || m.includes('ram') || m.includes('tahoe') || m.includes('suburban') || m.includes('tundra') || m.includes('scorpio') || m.includes('thar') || m.includes('fortuner')) {
    return { engine: "3.5L V6 Turbo / 5.3L V8", topSpeed: "118 mph", mpg: "18/24 mpg", fuelType: "Petrol" };
  }
  return { engine: "2.0L 4-Cylinder Turbo", topSpeed: "135 mph", mpg: "26/35 mpg", fuelType: "Petrol" };
}

// ----------------------------------------------------
// Security & Private Storage Helpers (A1, A4, A5, B14)
// ----------------------------------------------------
if (process.env.NODE_ENV === 'production' && !process.env.ADMIN_OTP_SECRET?.trim()) {
  console.warn('[Security Warning] ADMIN_OTP_SECRET is not set in production. Ephemeral fallback signing keys invalidate Admin OTP tokens across server restarts.');
}
const ADMIN_OTP_HMAC_KEY = crypto
  .createHash('sha256')
  .update(
    process.env.ADMIN_OTP_SECRET?.trim() ||
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim() ||
    crypto.randomBytes(32).toString('hex')
  )
  .digest();

function signAdminOtpToken(uid: string, purpose: string): string {
  const payloadObj = {
    uid,
    purpose,
    exp: Date.now() + 15 * 60 * 1000,
    jti: crypto.randomBytes(8).toString('hex')
  };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', ADMIN_OTP_HMAC_KEY).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifyAdminOtpToken(token: string | undefined, expectedUid: string): { valid: boolean; reason?: string; purpose?: string } {
  if (!token || typeof token !== 'string' || !token.includes('.')) {
    return { valid: false, reason: 'Admin email OTP verification is required before financial or destructive actions.' };
  }
  const [payloadB64, sig] = token.split('.');
  if (!payloadB64 || !sig) {
    return { valid: false, reason: 'Malformed admin OTP token.' };
  }
  const expectedSig = crypto.createHmac('sha256', ADMIN_OTP_HMAC_KEY).update(payloadB64).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return { valid: false, reason: 'Invalid admin OTP security token.' };
  }
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8'));
    if (!parsed || parsed.uid !== expectedUid) {
      return { valid: false, reason: 'Admin OTP token does not belong to the active administrator.' };
    }
    if (!parsed.exp || Number(parsed.exp) < Date.now()) {
      return { valid: false, reason: 'Admin OTP clearance expired. Please re-verify your email OTP.' };
    }
    return { valid: true, purpose: parsed.purpose };
  } catch {
    return { valid: false, reason: 'Failed to parse admin OTP security token.' };
  }
}

const requireAdminOtp: express.RequestHandler = (req, res, next) => {
  const token = String(req.headers['x-admin-otp-token'] || req.body?.otpToken || '');
  const uid = req.authUser?.uid || '';
  const check = verifyAdminOtpToken(token, uid);
  if (!check.valid) {
    return res.status(403).json({
      success: false,
      code: 'ADMIN_OTP_REQUIRED',
      error: check.reason || 'Admin 2FA email OTP verification required.'
    });
  }
  next();
};

async function readUserMergedInTx(tx: FirebaseFirestore.Transaction, uid: string) {
  const pubRef = adminDb.collection('users').doc(uid);
  const privRef = adminDb.collection('user_private').doc(uid);
  const [pubSnap, privSnap] = await Promise.all([tx.get(pubRef), tx.get(privRef)]);
  if (!pubSnap.exists && !privSnap.exists) {
    return null;
  }
  const pubData = pubSnap.exists ? (pubSnap.data() || {}) : {};
  const privData = privSnap.exists ? (privSnap.data() || {}) : {};
  const {
    role: _privRole,
    isVerified: _privIsVerified,
    verificationStatus: _privVerificationStatus,
    hasStockInsightsAccess: _privHasStockInsightsAccess,
    stockInsightsUnlockedAt: _privStockInsightsUnlockedAt,
    ...safePrivData
  } = privData;
  // Backward-compatible balance migration: prefer user_private.deposits, fall back to legacy users.deposits
  const rawDeposits = privData.deposits !== undefined ? Number(privData.deposits) : Number(pubData.deposits || 0);
  const safeDeposits = Number.isFinite(rawDeposits) ? rawDeposits : 0;
  const rawHeld = Number(privData.heldDeposits || 0);
  const safeHeld = Number.isFinite(rawHeld) && rawHeld > 0 ? rawHeld : 0;
  const rawDebt = Number(privData.commissionDebt || 0);
  const safeDebt = Number.isFinite(rawDebt) && rawDebt > 0 ? rawDebt : 0;
  return {
    pubRef,
    privRef,
    pubData,
    privData,
    merged: {
      ...pubData,
      ...safePrivData,
      deposits: safeDeposits,
      heldDeposits: safeHeld,
      availableDeposits: Math.max(0, safeDeposits - safeHeld),
      commissionDebt: safeDebt
    } as Record<string, any> & {
      deposits: number;
      heldDeposits: number;
      availableDeposits: number;
      commissionDebt: number;
    }
  };
}

async function writeAuditLog(params: {
  action: string;
  actorUid: string;
  actorName: string;
  targetCollection: string;
  targetId: string;
  details: string;
}) {
  try {
    if (!(await checkAdminDbAvailable())) return;
    await adminDb.collection('audit_logs').add({
      action: params.action,
      adminId: params.actorUid,
      adminUsername: params.actorName,
      targetCollection: params.targetCollection,
      targetId: params.targetId,
      details: params.details,
      timestamp: Date.now()
    });
  } catch (err) {
    console.warn('[AuditLog] Failed to write audit log:', err);
  }
}

const FIXED_SERVICE_PRICES: Record<string, number> = {
  stock_insights: 1999,
  vip_boost: 199,
  bidder_priority: 299,
  commission_settle: 750,
  csr_foundation: 100,
  boost_auction: 500,
  boost_bidding: 350
};

const BOOST_PLAN_PRICES: Record<string, number> = {
  starter: 199,
  'starter turbo': 199,
  surge: 499,
  'super surge': 499,
  vip: 999,
  'ultra vip': 999
};

const VARIABLE_SERVICE_KEYS = new Set([
  'promotion_campaign',
  'foundation_donation',
  'sales_commission',
  'custom_spend'
]);

function resolveAuthoritativeServicePrice(params: {
  serviceKey: string;
  boostPlanId?: string;
  boostPlanName?: string;
  clientAmount?: any;
  configData?: Record<string, any>;
}): { ok: true; price: number } | { ok: false; error: string } {
  const key = String(params.serviceKey || '').trim();
  if (key === 'stock_insights') {
    const cfgPrice = Number(params.configData?.stockInsightsPrice);
    return { ok: true, price: Number.isFinite(cfgPrice) && cfgPrice > 0 ? Math.round(cfgPrice) : 1999 };
  }
  if (key === 'vehicle_boost') {
    const idKey = String(params.boostPlanId || '').trim().toLowerCase();
    const nameKey = String(params.boostPlanName || '').trim().toLowerCase();
    const resolved = BOOST_PLAN_PRICES[idKey] || BOOST_PLAN_PRICES[nameKey];
    if (!resolved) {
      return { ok: false, error: 'Unknown vehicle boost tier.' };
    }
    return { ok: true, price: resolved };
  }
  if (Object.prototype.hasOwnProperty.call(FIXED_SERVICE_PRICES, key)) {
    return { ok: true, price: FIXED_SERVICE_PRICES[key] };
  }
  if (VARIABLE_SERVICE_KEYS.has(key)) {
    const amt = Number(params.clientAmount);
    if (!Number.isInteger(amt) || amt < 10 || amt > 500000) {
      return { ok: false, error: 'Variable service payment must be an integer between ₹10 and ₹5,00,000.' };
    }
    return { ok: true, price: amt };
  }
  return { ok: false, error: `Unknown platform service key: ${key}` };
}

async function requireAdminSdk(res: express.Response): Promise<boolean> {
  const ok = await checkAdminDbAvailable();
  if (!ok) {
    res.status(503).json({
      success: false,
      code: 'ADMIN_SDK_UNCONFIGURED',
      error: 'Server Firebase Admin SDK credentials (FIREBASE_SERVICE_ACCOUNT_JSON) are required for financial and privileged mutations.'
    });
    return false;
  }
  return true;
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  interface ActiveVehicleScheduleEntry {
    endTime: number | null;
    startTime: number | null;
    expiresAt: number | null;
    listingType: string;
    status: string;
  }

  const activeVehiclesMap = new Map<string, ActiveVehicleScheduleEntry>();
  const startedLiveVehicleIds = new Set<string>();
  let hasInitialVehiclesSync = false;
  let lastVehiclesSyncAt = 0;
  let lifecycleTimer: ReturnType<typeof setTimeout> | null = null;
  let lifecycleRunning = false;

  const LIFECYCLE_GENERAL_INTERVAL_MS = 12 * 1000;
  const LIFECYCLE_ENDING_SOON_INTERVAL_MS = 2 * 1000;
  const LIFECYCLE_ENDING_SOON_WINDOW_MS = 10 * 60 * 1000;
  const LIFECYCLE_RESYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
  const MAINTENANCE_SCAN_INTERVAL_MS = 24 * 60 * 60 * 1000;

  function toScheduleTimestamp(val: any): number | null {
    if (val === null || val === undefined || val === '') return null;
    const num = Number(val);
    return Number.isFinite(num) && num > 0 ? num : null;
  }

  function getNextLifecycleDelayMs(now: number): number {
    for (const [vid, entry] of activeVehiclesMap.entries()) {
      if (entry.listingType !== 'direct') {
        if (entry.endTime !== null && entry.endTime - now <= LIFECYCLE_ENDING_SOON_WINDOW_MS) {
          return LIFECYCLE_ENDING_SOON_INTERVAL_MS;
        }
        if (
          !startedLiveVehicleIds.has(vid) &&
          entry.status !== 'Pending Review' &&
          entry.status !== 'Rejected' &&
          entry.startTime !== null &&
          entry.startTime - now <= 60 * 1000
        ) {
          return LIFECYCLE_ENDING_SOON_INTERVAL_MS;
        }
      }
    }
    return LIFECYCLE_GENERAL_INTERVAL_MS;
  }

  function scheduleNextLifecycleTick() {
    if (lifecycleTimer) {
      clearTimeout(lifecycleTimer);
      lifecycleTimer = null;
    }
    const delay = getNextLifecycleDelayMs(Date.now());
    lifecycleTimer = setTimeout(() => {
      lifecycleTimer = null;
      void processAuctionLifecycle();
    }, delay);
  }

  function upsertActiveVehicleInMap(vehicleId: string, data: Record<string, any>) {
    const vid = String(vehicleId || '').trim();
    if (!vid) return;
    if (
      data.isConcluded === true ||
      data.isDeleted === true ||
      data.isBlacklisted === true ||
      data.status === 'Sold' ||
      data.status === 'Ended' ||
      data.status === 'Blacklisted'
    ) {
      activeVehiclesMap.delete(vid);
      startedLiveVehicleIds.delete(vid);
      return;
    }
    const prev = activeVehiclesMap.get(vid);
    const listingType = String(
      data.listingType ||
        prev?.listingType ||
        (data.status === 'Direct Sale' ? 'direct' : 'auction')
    );
    const status = data.status !== undefined ? String(data.status || '') : (prev?.status ?? '');
    const endTime = data.endTime !== undefined ? toScheduleTimestamp(data.endTime) : (prev?.endTime ?? null);
    const startTime = data.startTime !== undefined ? toScheduleTimestamp(data.startTime) : (prev?.startTime ?? null);
    const expiresAt = data.expiresAt !== undefined ? toScheduleTimestamp(data.expiresAt) : (prev?.expiresAt ?? null);

    activeVehiclesMap.set(vid, {
      endTime,
      startTime,
      expiresAt,
      listingType,
      status
    });

    if (
      data.hasStartedLive === true ||
      status === 'Live Auction' ||
      listingType === 'direct' ||
      status === 'Direct Sale'
    ) {
      startedLiveVehicleIds.add(vid);
    } else {
      startedLiveVehicleIds.delete(vid);
    }

    if (hasInitialVehiclesSync && !lifecycleRunning) {
      scheduleNextLifecycleTick();
    }
  }

  function removeActiveVehicleFromMap(vehicleId: string) {
    const vid = String(vehicleId || '').trim();
    if (!vid) return;
    activeVehiclesMap.delete(vid);
    startedLiveVehicleIds.delete(vid);
  }

  configureLiveAuctionEngine({
    onScheduleEntryUpdate: (vid, entry) => {
      upsertActiveVehicleInMap(vid, entry);
    }
  });

  // Trust proxy headers on Cloud Run / Render so req.ip & rate limiters operate accurately
  app.set('trust proxy', 1);

  // Global security headers on all responses
  const isProduction = process.env.NODE_ENV === 'production';
  const contentSecurityPolicy = [
    "default-src 'self'",
    "script-src 'self' https://cdn.tailwindcss.com https://esm.sh https://apis.google.com https://www.gstatic.com https://www.google.com https://www.recaptcha.net https://*.firebaseapp.com https://checkout.razorpay.com https://www.phone.email https://*.phone.email",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://www.phone.email https://*.phone.email",
    "font-src 'self' data: https://fonts.gstatic.com https://fonts.googleapis.com",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob:",
    `connect-src 'self'${isProduction ? '' : ' ws://localhost:24678'} https://esm.sh https://api.postalpincode.in https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com https://firebasestorage.googleapis.com https://*.firebasestorage.app https://*.firebaseapp.com https://*.firebaseio.com https://firebase.googleapis.com https://firebaseinstallations.googleapis.com https://apis.google.com https://www.google.com https://www.gstatic.com https://www.recaptcha.net https://checkout.razorpay.com https://api.razorpay.com https://www.phone.email https://auth.phone.email https://user.phone.email https://*.phone.email`,
    "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com https://www.google.com https://www.gstatic.com https://www.recaptcha.net https://checkout.razorpay.com https://api.razorpay.com https://www.phone.email https://auth.phone.email https://user.phone.email https://*.phone.email",
    "form-action 'self' https://checkout.razorpay.com https://api.razorpay.com",
    isProduction
      ? "frame-ancestors 'none'"
      : "frame-ancestors 'self' https://*.google.com https://aistudio.google.com",
    "object-src 'none'",
    "base-uri 'self'"
  ].join('; ');

  app.use((_req, res, next) => {
    // Firebase sign-in helper pages (proxied) must be frameable by our own site and carry no strict CSP
    if (_req.path.startsWith('/__/auth') || _req.path.startsWith('/__/firebase')) {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      return next();
    }
    if (isProduction) {
      res.setHeader('X-Frame-Options', 'DENY');
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.setHeader('Content-Security-Policy', contentSecurityPolicy);
    next();
  });

  // ----------------------------------------------------
  // Razorpay Webhook (express.raw BEFORE JSON parser, exempt from login & CORS)
  // ----------------------------------------------------
  app.post('/api/razorpay/webhook', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
    try {
      const webhookSecret = getRazorpayWebhookSecret();
      if (!webhookSecret) {
        return res.status(503).json({ success: false, error: 'Razorpay webhook secret is not configured.' });
      }

      const rawBody = Buffer.isBuffer(req.body) ? req.body : null;
      const signature = String(req.headers['x-razorpay-signature'] || '').trim();
      if (!rawBody || !signature) {
        return res.status(400).json({ success: false, error: 'Missing raw webhook payload or signature.' });
      }

      if (!verifyHmacSha256Signature(rawBody, webhookSecret, signature)) {
        return res.status(400).json({ success: false, error: 'Invalid Razorpay webhook signature.' });
      }

      if (!(await requireAdminSdk(res))) return;

      let eventPayload: any;
      try {
        eventPayload = JSON.parse(rawBody.toString('utf8'));
      } catch {
        return res.status(400).json({ success: false, error: 'Invalid JSON in Razorpay webhook payload.' });
      }

      const eventType = String(eventPayload?.event || '');
      const paymentEntity = eventPayload?.payload?.payment?.entity;

      if (eventType === 'payment.captured') {
        const orderId = String(paymentEntity?.order_id || '').trim();
        const paymentId = String(paymentEntity?.id || '').trim();
        if (!orderId || !paymentId) {
          return res.status(400).json({ success: false, error: 'Missing order_id or payment id on captured event.' });
        }
        try {
          const creditRes = await creditRazorpayOrderOnce({
            orderId,
            paymentId,
            paymentEntity,
            source: 'webhook'
          });
          if ((creditRes as any)?.userId) {
            invalidateUserBidCache(String((creditRes as any).userId));
          }
          return res.json({ status: 'ok', ...creditRes });
        } catch (err: any) {
          const code = String(err?.message || '');
          if (code === 'ORDER_NOT_FOUND') {
            return res.status(200).json({ status: 'ignored', reason: 'order_not_found' });
          }
          if (code === 'AMOUNT_MISMATCH' || code === 'CURRENCY_MISMATCH' || code === 'PAYMENT_NOT_CAPTURED') {
            return res.status(400).json({ success: false, error: code });
          }
          throw err;
        }
      }

      if (eventType === 'payment.failed') {
        const orderId = String(paymentEntity?.order_id || '').trim();
        const paymentId = String(paymentEntity?.id || '').trim();
        if (orderId) {
          await markRazorpayOrderFailed({
            orderId,
            paymentId,
            paymentEntity: paymentEntity || {}
          });
        }
        return res.json({ status: 'ok' });
      }

      return res.json({ status: 'ignored', event: eventType });
    } catch (err: any) {
      console.error('[RazorpayWebhook] Error:', err);
      return res.status(500).json({ success: false, error: 'Webhook processing error.' });
    }
  });

  // Strict origin allowlist CORS
  const configuredOrigins = new Set(
    [
      ...(process.env.ALLOWED_ORIGINS || '').split(','),
      process.env.APP_URL || '',
      process.env.RENDER_EXTERNAL_URL || ''
    ]
      .map(s => s.trim())
      .filter(Boolean)
  );

  app.use(
    cors((req, callback) => {
      const origin = req.headers.origin;
      if (!origin) {
        return callback(null, { origin: false });
      }
      const host = req.headers.host;
      const forwardedHostRaw = req.headers['x-forwarded-host'];
      const forwardedHost = typeof forwardedHostRaw === 'string'
        ? forwardedHostRaw.split(',')[0].trim()
        : Array.isArray(forwardedHostRaw) && forwardedHostRaw[0]
        ? String(forwardedHostRaw[0]).split(',')[0].trim()
        : '';
      const isSameHost = Boolean(
        (host && (origin === `https://${host}` || origin === `http://${host}`)) ||
        (forwardedHost && (origin === `https://${forwardedHost}` || origin === `http://${forwardedHost}`))
      );
      const isLocalDev =
        process.env.NODE_ENV !== 'production' &&
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
      const isExplicitlyAllowed = configuredOrigins.has(origin);

      if (isSameHost || isLocalDev || isExplicitlyAllowed) {
        return callback(null, { origin: true, credentials: true });
      }
      return callback(new Error('CORS origin not allowed'));
    })
  );

  // Skip default 2mb JSON parser for explicit 10mb image/banner endpoints (B6) and raw webhook body verification
  const LARGE_PAYLOAD_PATHS = new Set([
    '/api/validate-car-image',
    '/api/analyze-car-image',
    '/api/verify-id-document',
    '/api/scan-id-document',
    '/api/ai/analyze-vehicle',
    '/api/ai/publish-vehicle',
    '/api/admin/ai-brain/chat',
    '/api/banners/publish'
  ]);
  const RAW_BODY_PATHS = new Set<string>(['/api/razorpay/webhook']);

  const defaultJsonParser = express.json({ limit: '2mb' });
  app.use((req, res, next) => {
    if (LARGE_PAYLOAD_PATHS.has(req.path) || RAW_BODY_PATHS.has(req.path)) {
      return next();
    }
    return defaultJsonParser(req, res, next);
  });
  app.use((req, res, next) => {
    if (RAW_BODY_PATHS.has(req.path)) {
      return next();
    }
    return express.urlencoded({ limit: '2mb', extended: true })(req, res, next);
  });
  const largePayloadParser = express.json({ limit: '10mb' });

  // Rate limiters
  const generalApiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 360,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.path.includes('/auctions/') && req.path.endsWith('/stream'),
    message: { success: false, error: 'Too many requests, please try again shortly.' }
  });

  const aiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: 'AI rate limit reached. Please wait a minute before trying again.' }
  });

  const sensitiveLimiter = rateLimit({
    windowMs: 5 * 60 * 1000,
    max: 25,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: 'Too many security or payment attempts. Please wait a few minutes.' }
  });

  app.use('/api', generalApiLimiter);

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, timestamp: Date.now() });
  });

  app.get('/api/auctions/:vehicleId/stream', (req, res) => {
    void subscribeAuctionSseStream(req, res);
  });

  app.post('/api/admin/config-refresh', requireRole(STAFF_ROLES), (_req, res) => {
    invalidateAppConfigCache();
    res.json({ success: true });
  });

  app.post('/api/auctions/:vehicleId/sync', requireRole(STAFF_ROLES), async (req, res) => {
    try {
      const vid = String(req.params.vehicleId || '').trim();
      if (!vid) {
        return res.status(400).json({ success: false, error: 'vehicleId is required.' });
      }
      await syncLiveAuctionFromDb(vid);
      const snap = await adminDb.collection('vehicles').doc(vid).get();
      if (snap.exists) {
        upsertActiveVehicleInMap(vid, snap.data() || {});
      } else {
        removeActiveVehicleFromMap(vid);
      }
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'Failed syncing auction state.' });
    }
  });

  // Owner or staff lightweight scheduler sync (reads ONLY that single vehicle doc, zero extra reads)
  app.post('/api/auctions/:vehicleId/sync-own', requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const vid = String(req.params.vehicleId || '').trim();
      if (!vid || vid.includes('/')) {
        return res.status(400).json({ success: false, error: 'Valid vehicleId is required.' });
      }
      const uid = req.authUser!.uid;
      const isStaff = STAFF_ROLES.includes(req.authUser!.role);

      const snap = await adminDb.collection('vehicles').doc(vid).get();
      if (!snap.exists) {
        if (isStaff) {
          removeActiveVehicleFromMap(vid);
          await removeLiveAuctionFromMemory(vid);
          return res.json({ success: true, removed: true });
        }
        return res.status(404).json({ success: false, error: 'Vehicle not found.' });
      }

      const data = snap.data() || {};
      if (!isStaff && String(data.ownerId || '') !== uid) {
        return res.status(403).json({ success: false, error: 'Only the vehicle owner or staff can sync this auction.' });
      }

      if (
        data.isDeleted === true ||
        data.isConcluded === true ||
        data.isBlacklisted === true ||
        data.status === 'Sold' ||
        data.status === 'Ended' ||
        data.status === 'Blacklisted'
      ) {
        removeActiveVehicleFromMap(vid);
        patchLiveAuctionScheduleInMemory(vid, data);
      } else {
        upsertActiveVehicleInMap(vid, data);
        patchLiveAuctionScheduleInMemory(vid, data);
      }

      res.json({
        success: true,
        status: data.status || null,
        startTime: data.startTime ?? null,
        endTime: data.endTime ?? null
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'Failed syncing auction schedule.' });
    }
  });

  // ----------------------------------------------------
  // 1. Wallet Treasury & Ledger Status
  // ----------------------------------------------------
  app.get('/api/wallet/accounts-status', requireRole(FINANCE_ROLES), (_req, res) => {
    res.json({
      account_CT: {
        code: 'CT',
        name: "Company Treasury (CT Account)",
        keyIdMasked: 'Internal Ledger Active',
        role: "Customer Payment Collections & Virtual Credit Issuance",
        configured: true,
        webhookConfigured: false
      },
      channel_CT_Collection: {
        code: 'CT_COLLECTION',
        name: "CT Collection / CT Collector",
        description: "Segregated channel receiving all virtual currency spent across the platform (services, inspection, boosts, donations, commissions)"
      }
    });
  });

  // ----------------------------------------------------
  // Razorpay Wallet Deposits (Deposit-Only)
  // ----------------------------------------------------
  app.post('/api/razorpay/create-order', sensitiveLimiter, requireMoneyAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;

      const creds = getRazorpayKeyCredentials();
      if (!creds) {
        return res.status(503).json({
          success: false,
          error: 'Razorpay is not configured on the server (missing RAZORPAY_KEY_ID or RAZORPAY_KEY_SECRET).'
        });
      }

      const rawAmount = req.body?.amount;
      const amountInr = Number(rawAmount);
      if (
        typeof rawAmount === 'boolean' ||
        !Number.isInteger(amountInr) ||
        amountInr < 10 ||
        amountInr > 50000
      ) {
        return res.status(400).json({
          success: false,
          error: 'Deposit amount must be a whole number in INR between ₹10 and ₹50,000.'
        });
      }

      const uid = req.authUser!.uid;
      const amountPaise = amountInr * 100;
      const now = Date.now();
      const receipt = `dep_${uid.slice(0, 8)}_${now}`.slice(0, 40);

      const order = await callRazorpayApi<{
        id: string;
        amount: number;
        currency: string;
        receipt?: string;
        status?: string;
        notes?: Record<string, string>;
      }>('POST', '/orders', {
        amount: amountPaise,
        currency: 'INR',
        receipt,
        notes: {
          userId: uid,
          purpose: 'wallet_deposit'
        }
      });

      if (!order?.id) {
        throw new Error('Razorpay Orders API did not return an order ID.');
      }

      await adminDb.collection('razorpay_orders').doc(order.id).set({
        id: order.id,
        orderId: order.id,
        userId: uid,
        username: req.authUser!.name,
        amountInr,
        amountPaise,
        currency: 'INR',
        receipt,
        status: 'created',
        credited: false,
        notes: order.notes || { userId: uid, purpose: 'wallet_deposit' },
        createdAt: now,
        updatedAt: now
      });

      return res.json({
        success: true,
        orderId: order.id,
        amountInr,
        amountPaise: Number(order.amount) || amountPaise,
        currency: order.currency || 'INR',
        keyId: creds.keyId
      });
    } catch (err: any) {
      console.error('[RazorpayCreateOrder] Error:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to create Razorpay deposit order.'
      });
    }
  });

  app.post('/api/razorpay/verify', sensitiveLimiter, requireMoneyAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;

      const creds = getRazorpayKeyCredentials();
      if (!creds) {
        return res.status(503).json({
          success: false,
          error: 'Razorpay is not configured on the server.'
        });
      }

      const orderId = String(req.body?.razorpay_order_id || '').trim();
      const paymentId = String(req.body?.razorpay_payment_id || '').trim();
      const signature = String(req.body?.razorpay_signature || '').trim();

      if (!orderId || !paymentId || !signature) {
        return res.status(400).json({
          success: false,
          error: 'razorpay_order_id, razorpay_payment_id, and razorpay_signature are required.'
        });
      }

      const isValidSignature = verifyHmacSha256Signature(
        `${orderId}|${paymentId}`,
        creds.keySecret,
        signature
      );
      if (!isValidSignature) {
        return res.status(400).json({
          success: false,
          error: 'Invalid Razorpay payment signature.'
        });
      }

      const payment = await callRazorpayApi<Record<string, any>>(
        'GET',
        `/payments/${encodeURIComponent(paymentId)}`
      );

      if (!payment || payment.id !== paymentId) {
        return res.status(400).json({ success: false, error: 'Payment record not found in Razorpay.' });
      }
      if (String(payment.order_id || '') !== orderId) {
        return res.status(400).json({ success: false, error: 'Payment does not match the specified order.' });
      }
      if (String(payment.status || '').toLowerCase() !== 'captured') {
        return res.status(400).json({
          success: false,
          error: `Payment is not captured (current status: ${payment.status || 'unknown'}).`
        });
      }
      if (String(payment.currency || '').toUpperCase() !== 'INR') {
        return res.status(400).json({ success: false, error: 'Only INR payments are supported.' });
      }

      const creditResult = await creditRazorpayOrderOnce({
        orderId,
        paymentId,
        paymentEntity: payment,
        source: 'verify',
        expectedUserId: req.authUser!.uid
      });
      invalidateUserBidCache(req.authUser!.uid);

      return res.json({
        success: true,
        ...creditResult
      });
    } catch (err: any) {
      const code = String(err?.message || '');
      if (code === 'ORDER_NOT_FOUND') {
        return res.status(404).json({ success: false, error: 'Deposit order not found.' });
      }
      if (code === 'FORBIDDEN_ORDER_OWNER') {
        return res.status(403).json({ success: false, error: 'This deposit order belongs to another account.' });
      }
      if (code === 'AMOUNT_MISMATCH' || code === 'CURRENCY_MISMATCH' || code === 'PAYMENT_NOT_CAPTURED' || code === 'ORDER_PAYMENT_MISMATCH') {
        return res.status(400).json({ success: false, error: `Verification rejected: ${code}` });
      }
      console.error('[RazorpayVerify] Error:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to verify Razorpay payment.'
      });
    }
  });

  function sanitizeServerUsername(input: string): string {
    if (!input) return '';
    return String(input)
      .trim()
      .replace(/^@+/, '')
      .toLowerCase()
      .replace(/\s+/g, '_')
      .replace(/[^a-z0-9_.]/g, '')
      .replace(/\.{2,}/g, '.');
  }

  function validateServerUsername(raw: string): { isValid: boolean; normalized: string; error?: string } {
    const normalized = sanitizeServerUsername(raw);
    if (!normalized) {
      return { isValid: false, normalized, error: 'Username cannot be blank.' };
    }
    if (normalized.length < 3) {
      return { isValid: false, normalized, error: 'Username must be at least 3 characters long.' };
    }
    if (normalized.length > 30) {
      return { isValid: false, normalized, error: 'Username cannot exceed 30 characters.' };
    }
    if (!/^[a-z0-9_.]+$/.test(normalized)) {
      return { isValid: false, normalized, error: 'Usernames can only contain lowercase letters, numbers, underscores (_), and periods (.).' };
    }
    if (normalized.startsWith('.')) {
      return { isValid: false, normalized, error: 'Username cannot begin with a period (.).' };
    }
    if (normalized.endsWith('.')) {
      return { isValid: false, normalized, error: 'Username cannot end with a period (.).' };
    }
    if (normalized.includes('..')) {
      return { isValid: false, normalized, error: 'Username cannot contain consecutive periods (..).' };
    }
    return { isValid: true, normalized };
  }

  function buildUniqueUsernameBase(raw: string): string {
    let clean = sanitizeServerUsername(raw)
      .replace(/^\.+/, '')
      .replace(/\.+$/, '')
      .replace(/\.{2,}/g, '.');
    if (clean.length < 3) {
      clean = `${clean || 'member'}_user`.slice(0, 30);
    }
    if (clean.length > 30) {
      clean = clean.slice(0, 30).replace(/\.+$/, '');
    }
    return clean.length >= 3 ? clean : 'member_user';
  }

  function buildSuffixedUsername(base: string, suffixNum: number): string {
    const suffix = `_${suffixNum}`;
    const maxBaseLen = Math.max(3, 30 - suffix.length);
    const trimmedBase = base.slice(0, maxBaseLen).replace(/\.+$/, '') || 'member';
    return `${trimmedBase}${suffix}`;
  }

  async function findUsernameOwnerUid(normalizedUsername: string, excludeUid?: string): Promise<string | null> {
    // 1. Check in-memory state first
    for (const [uid, uData] of Object.entries(serverState.users || {})) {
      if (excludeUid && uid === excludeUid) continue;
      if (!uData || (uData as any).isDeleted) continue;
      const existing = sanitizeServerUsername(String((uData as any).username || ''));
      if (existing && existing === normalizedUsername) {
        return uid;
      }
    }

    const dbAvailable = await checkAdminDbAvailable();
    if (dbAvailable) {
      try {
        const lockSnap = await adminDb.collection('usernames').doc(normalizedUsername).get();
        if (lockSnap.exists) {
          const lockUid = String(lockSnap.data()?.uid || '').trim();
          if (lockUid && lockUid !== excludeUid) {
            return lockUid;
          }
        }
        const usersSnap = await adminDb
          .collection('users')
          .where('username', '==', normalizedUsername)
          .limit(5)
          .get();
        for (const docSnap of usersSnap.docs) {
          if (docSnap.id !== excludeUid && !docSnap.data()?.isDeleted) {
            return docSnap.id;
          }
        }
      } catch (err) {
        if (isFirestoreNotFoundOrDeniedError(err)) markAdminDbUnavailable(err);
      }
    }
    return null;
  }

  // Live check whether a username is unique and available (never leaks owner identity)
  app.get('/api/auth/check-username', async (req, res) => {
    try {
      const raw = String(req.query.username || '');
      const check = validateServerUsername(raw);
      if (!check.isValid) {
        return res.json({
          success: true,
          available: false,
          normalized: check.normalized,
          error: check.error
        });
      }

      // If caller is signed in and passes token, allow excluding their own current UID
      let excludeUid: string | undefined;
      try {
        const ctx = await resolveAuthContext(req, false);
        if (ctx?.uid) excludeUid = ctx.uid;
      } catch {
        // Ignore invalid/absent optional auth header on availability check
      }

      const ownerUid = await findUsernameOwnerUid(check.normalized, excludeUid);
      if (ownerUid) {
        return res.json({
          success: true,
          available: false,
          normalized: check.normalized,
          error: `Username @${check.normalized} is already taken.`
        });
      }

      return res.json({
        success: true,
        available: true,
        normalized: check.normalized
      });
    } catch (err: any) {
      console.error('[CheckUsername] Error:', err);
      return res.status(500).json({
        success: false,
        available: false,
        error: 'Failed to check username availability.'
      });
    }
  });

  // Atomically reserve or update a user's unique username
  app.post('/api/auth/register-username', sensitiveLimiter, async (req, res) => {
    try {
      const ctx = await resolveAuthContext(req, false);
      if (!ctx) {
        return res.status(401).json({ success: false, error: 'Authentication required.' });
      }
      if (ctx.userDoc?.isDeleted || ctx.userDoc?.isRevoked) {
        return res.status(403).json({ success: false, error: 'Account access denied.' });
      }

      const rawUsername = String(req.body?.username || '');
      const validation = validateServerUsername(rawUsername);
      if (!validation.isValid) {
        return res.status(400).json({ success: false, error: validation.error });
      }
      const nextUsername = validation.normalized;
      const uid = ctx.uid;
      const isVerified = Boolean(ctx.claims?.email_verified === true);

      const dbAvailable = await checkAdminDbAvailable();
      if (!dbAvailable) {
        const existingOwner = await findUsernameOwnerUid(nextUsername, uid);
        if (existingOwner) {
          return res.status(409).json({ success: false, error: `Username @${nextUsername} is already taken.` });
        }
        if (serverState.users[uid]) {
          serverState.users[uid] = { ...serverState.users[uid], username: nextUsername };
          persistLocalState();
        }
        return res.json({ success: true, username: nextUsername });
      }

      const now = Date.now();
      const result = await adminDb.runTransaction(async (tx) => {
        const userRef = adminDb.collection('users').doc(uid);
        const newLockRef = adminDb.collection('usernames').doc(nextUsername);

        const [userSnap, newLockSnap, conflictUsersSnap] = await Promise.all([
          tx.get(userRef),
          tx.get(newLockRef),
          tx.get(adminDb.collection('users').where('username', '==', nextUsername).limit(5))
        ]);

        // Only allow initial reservation before email verification when profile doesn't exist yet
        if (!isVerified && userSnap.exists) {
          throw new Error('EMAIL_NOT_VERIFIED');
        }
        if (!isVerified) {
          const existingClaimsSnap = await tx.get(
            adminDb.collection('usernames').where('uid', '==', uid).limit(2)
          );
          if (!existingClaimsSnap.empty) {
            const alreadyOwnedDifferent = existingClaimsSnap.docs.some((d) => d.id !== nextUsername);
            if (alreadyOwnedDifferent) {
              throw new Error('EMAIL_NOT_VERIFIED');
            }
          }
        }

        if (newLockSnap.exists) {
          const lockOwner = String(newLockSnap.data()?.uid || '').trim();
          if (lockOwner && lockOwner !== uid) {
            throw new Error('USERNAME_TAKEN');
          }
        }

        for (const docSnap of conflictUsersSnap.docs) {
          if (docSnap.id !== uid && !docSnap.data()?.isDeleted) {
            // Backfill missing reservation doc for the existing owner
            if (!newLockSnap.exists) {
              tx.set(newLockRef, { uid: docSnap.id, updatedAt: now }, { merge: true });
            }
            throw new Error('USERNAME_TAKEN');
          }
        }

        const oldUsername = userSnap.exists
          ? sanitizeServerUsername(String(userSnap.data()?.username || ''))
          : '';

        if (oldUsername && oldUsername !== nextUsername) {
          const oldLockRef = adminDb.collection('usernames').doc(oldUsername);
          const oldLockSnap = await tx.get(oldLockRef);
          if (oldLockSnap.exists && String(oldLockSnap.data()?.uid || '') === uid) {
            tx.delete(oldLockRef);
          }
        }

        tx.set(newLockRef, { uid, updatedAt: now }, { merge: true });
        if (userSnap.exists) {
          tx.update(userRef, { username: nextUsername });
        }

        return { username: nextUsername };
      });

      if (serverState.users[uid]) {
        serverState.users[uid] = { ...serverState.users[uid], username: result.username };
        persistLocalState();
      }

      return res.json({ success: true, username: result.username });
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg === 'USERNAME_TAKEN') {
        return res.status(409).json({
          success: false,
          error: `Username @${sanitizeServerUsername(String(req.body?.username || ''))} is already taken.`
        });
      }
      if (msg === 'EMAIL_NOT_VERIFIED') {
        return res.status(403).json({
          success: false,
          error: 'Please verify your email address before changing your username.'
        });
      }
      console.error('[RegisterUsername] Error:', err);
      return res.status(500).json({ success: false, error: 'Failed to reserve username.' });
    }
  });

  // Atomically create a first-time user profile with a guaranteed-unique username (OAuth / first login)
  app.post('/api/auth/ensure-profile', sensitiveLimiter, requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;

      const uid = req.authUser!.uid;
      const email = req.authUser!.email || '';
      const bootstrapEmails = getBootstrapAdminEmails();
      const isBootstrapAdmin = Boolean(email && bootstrapEmails.has(email));

      const rawPreferred = typeof req.body?.preferredUsername === 'string' ? req.body.preferredUsername : '';
      const rawFullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim().slice(0, 80) : '';
      const rawAvatarUrl = typeof req.body?.avatarUrl === 'string' ? req.body.avatarUrl.trim().slice(0, 500) : '';

      const baseCandidate = buildUniqueUsernameBase(
        rawPreferred || req.authUser!.claims?.name || email.split('@')[0] || `user_${uid.slice(0, 6)}`
      );
      const now = Date.now();

      // Pre-build a list of ordered candidates to test inside the transaction
      const candidates: string[] = [baseCandidate];
      for (let i = 2; i <= 25; i++) {
        candidates.push(buildSuffixedUsername(baseCandidate, i));
      }
      candidates.push(buildSuffixedUsername(baseCandidate, Math.floor(1000 + Math.random() * 9000)));
      candidates.push(`user_${uid.slice(0, 8).toLowerCase()}`);

      const ensured = await adminDb.runTransaction(async (tx) => {
        const userRef = adminDb.collection('users').doc(uid);
        const privRef = adminDb.collection('user_private').doc(uid);
        const [userSnap, privSnap] = await Promise.all([tx.get(userRef), tx.get(privRef)]);

        if (userSnap.exists) {
          const existingData = userSnap.data() || {};
          const existingUsername = sanitizeServerUsername(String(existingData.username || ''));
          if (existingUsername) {
            const lockRef = adminDb.collection('usernames').doc(existingUsername);
            const lockSnap = await tx.get(lockRef);
            if (!lockSnap.exists) {
              tx.set(lockRef, { uid, updatedAt: now });
            }
          }
          if (!privSnap.exists) {
            tx.set(privRef, {
              email,
              deposits: 0,
              suspensionStatus: 'none',
              isDeleted: false,
              isRevoked: false
            });
          }
          return { created: false, user: { id: uid, ...existingData } };
        }

        // Check if caller already reserved a username during signup
        const preClaimSnap = await tx.get(
          adminDb.collection('usernames').where('uid', '==', uid).limit(1)
        );
        let chosenUsername = '';
        if (!preClaimSnap.empty) {
          chosenUsername = preClaimSnap.docs[0].id;
        }

        if (!chosenUsername) {
          for (const candidate of candidates) {
            const lockRef = adminDb.collection('usernames').doc(candidate);
            const [lockSnap, usersWithSameNameSnap] = await Promise.all([
              tx.get(lockRef),
              tx.get(adminDb.collection('users').where('username', '==', candidate).limit(1))
            ]);

            if (lockSnap.exists && String(lockSnap.data()?.uid || '') !== uid) {
              continue;
            }
            if (!usersWithSameNameSnap.empty && usersWithSameNameSnap.docs[0].id !== uid) {
              if (!lockSnap.exists) {
                tx.set(lockRef, { uid: usersWithSameNameSnap.docs[0].id, updatedAt: now }, { merge: true });
              }
              continue;
            }
            chosenUsername = candidate;
            break;
          }
        }

        if (!chosenUsername) {
          chosenUsername = `user_${uid.slice(0, 10).toLowerCase()}`;
        }

        const publicPayload: Record<string, any> = {
          id: uid,
          username: chosenUsername,
          fullName: rawFullName || req.authUser!.claims?.name || email.split('@')[0] || 'User',
          avatarUrl: rawAvatarUrl || `https://i.pravatar.cc/150?u=${uid}`,
          isVerified: false,
          verificationStatus: 'unverified',
          followers: 0,
          following: 0,
          followingIds: [],
          followersIds: [],
          bio: 'New member at Auksion.',
          role: isBootstrapAdmin ? 'admin' : 'user',
          hasStockInsightsAccess: false,
          createdAt: now,
          agreedToTerms: false,
          onboardingCompleted: false,
          onboardingStep: 1
        };

        tx.set(adminDb.collection('usernames').doc(chosenUsername), { uid, updatedAt: now }, { merge: true });
        tx.set(userRef, publicPayload);
        if (!privSnap.exists) {
          tx.set(privRef, {
            email,
            deposits: 0,
            suspensionStatus: 'none',
            isDeleted: false,
            isRevoked: false
          });
        }

        return { created: true, user: publicPayload };
      });

      serverState.users[uid] = { ...(serverState.users[uid] || {}), ...ensured.user };
      persistLocalState();

      return res.json({ success: true, created: ensured.created, username: ensured.user.username, user: ensured.user });
    } catch (err: any) {
      console.error('[EnsureProfile] Error:', err);
      return res.status(500).json({ success: false, error: 'Failed to ensure unique user profile.' });
    }
  });

  // Sync Firebase Auth Phone Verification directly to server-protected user_private record (B5)
  app.post('/api/auth/verify-phone', sensitiveLimiter, requireAuth, async (req, res) => {
    try {
      const token = extractBearerToken(req);
      if (!token) {
        return res.status(401).json({ success: false, error: 'Authentication token required.' });
      }
      const decoded = await verifyIdTokenStrict(token, isAdminAuthIamAvailable());
      if (decoded.uid !== req.authUser!.uid) {
        return res.status(403).json({ success: false, error: 'Token UID mismatch.' });
      }
      const verifiedPhone = decoded.phone_number;
      if (!verifiedPhone || typeof verifiedPhone !== 'string') {
        return res.status(400).json({
          success: false,
          error: 'No Firebase-verified phone number is attached to your authentication session yet.'
        });
      }

      const now = Date.now();
      let persistedOnServer = false;
      if (await checkAdminDbAvailable()) {
        await adminDb.collection('user_private').doc(decoded.uid).set({
          phoneNumber: verifiedPhone,
          phoneVerified: true,
          phoneVerifiedAt: now
        }, { merge: true });
        persistedOnServer = true;
      } else {
        const dbSegment =
          firebaseWebConfig.firestoreDatabaseId &&
          firebaseWebConfig.firestoreDatabaseId.trim() &&
          firebaseWebConfig.firestoreDatabaseId !== '(default)'
            ? firebaseWebConfig.firestoreDatabaseId.trim()
            : '(default)';
        const restUrl =
          `https://firestore.googleapis.com/v1/projects/${firebaseWebConfig.projectId}/databases/${encodeURIComponent(dbSegment)}/documents/user_private/${encodeURIComponent(decoded.uid)}` +
          `?updateMask.fieldPaths=phoneNumber&updateMask.fieldPaths=phoneVerified&updateMask.fieldPaths=phoneVerifiedAt`;
        const restRes = await fetch(restUrl, {
          method: 'PATCH',
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            fields: {
              phoneNumber: { stringValue: verifiedPhone },
              phoneVerified: { booleanValue: true },
              phoneVerifiedAt: { integerValue: String(now) }
            }
          })
        });
        persistedOnServer = restRes.ok;
        if (!restRes.ok) {
          const errText = await restRes.text().catch(() => '');
          console.warn('[VerifyPhone] Firestore REST fallback status:', restRes.status, errText);
        }
      }

      serverState.users[decoded.uid] = {
        ...(serverState.users[decoded.uid] || {}),
        phoneNumber: verifiedPhone,
        phoneVerified: true,
        phoneVerifiedAt: now
      };
      persistLocalState();

      res.json({
        success: true,
        phoneNumber: verifiedPhone,
        phoneVerified: true,
        phoneVerifiedAt: now,
        persistedOnServer
      });
    } catch (err: any) {
      console.error('[VerifyPhone] Error:', err);
      res.status(500).json({ success: false, error: 'Failed to persist verified phone number.' });
    }
  });

  // Phone.Email SMS OTP Verification
  const phoneEmailCooldownByUid = new Map<string, number>();
  const PHONE_EMAIL_COOLDOWN_MS = 3 * 1000;

  app.get('/api/phone-email/status', requireAuth, async (req, res) => {
    try {
      const uid = req.authUser!.uid;
      let mergedUser: Record<string, any> = {
        ...(serverState.users[uid] || {}),
        ...(req.authUser!.userDoc || {})
      };

      if (!(mergedUser.phoneVerified && mergedUser.phoneNumber) && (await checkAdminDbAvailable())) {
        try {
          const vSnap = await adminDb.collection('verifications').where('userId', '==', uid).get();
          const verifiedDoc = vSnap.docs
            .map((d) => d.data() || {})
            .find((d) => d.phoneVerified && d.phoneNumber);
          if (verifiedDoc) {
            mergedUser = {
              ...mergedUser,
              phoneNumber: verifiedDoc.phoneNumber,
              phoneVerified: true,
              phoneVerifiedAt: verifiedDoc.phoneVerifiedAt || mergedUser.phoneVerifiedAt || Date.now(),
              phoneVerificationMethod: verifiedDoc.phoneVerificationMethod || mergedUser.phoneVerificationMethod,
              phoneEmailData: verifiedDoc.phoneEmailData || mergedUser.phoneEmailData
            };
          }
        } catch {
          // Non-blocking fallback
        }
      }

      return res.json({
        success: true,
        configured: true,
        clientId: getPhoneEmailClientId(),
        verified: Boolean(mergedUser.phoneVerified && mergedUser.phoneNumber),
        phoneNumber: mergedUser.phoneNumber || null,
        phoneVerifiedAt: mergedUser.phoneVerifiedAt || null,
        phoneVerificationMethod: mergedUser.phoneVerificationMethod || null,
        phoneEmailData: mergedUser.phoneEmailData || null
      });
    } catch (err: any) {
      console.error('[PhoneEmailStatus] Error:', err);
      return res.status(500).json({ success: false, error: 'Failed to check Phone.Email verification status.' });
    }
  });

  app.post('/api/phone-email/verify', sensitiveLimiter, requireAuth, async (req, res) => {
    try {
      const uid = req.authUser!.uid;
      const now = Date.now();
      const lastAttemptAt = phoneEmailCooldownByUid.get(uid) || 0;
      const remainingMs = PHONE_EMAIL_COOLDOWN_MS - (now - lastAttemptAt);
      if (remainingMs > 0) {
        const waitSec = Math.ceil(remainingMs / 1000);
        return res.status(429).json({
          success: false,
          retryAfterSec: waitSec,
          error: `Please wait ${waitSec}s before verifying again.`
        });
      }

      const rawUrl = req.body?.userJsonUrl ?? req.body?.user_json_url;
      phoneEmailCooldownByUid.set(uid, now);

      const peResult = await fetchPhoneEmailVerifiedUser(rawUrl);
      if (peResult.success === false && 'error' in peResult) {
        return res.status(peResult.statusCode).json({
          success: false,
          code: peResult.code,
          error: peResult.error
        });
      }
      if (!('data' in peResult)) {
        return res.status(422).json({
          success: false,
          code: 'PHONE_EMAIL_ERROR',
          error: 'Unable to verify Phone.Email response.'
        });
      }

      const peData = {
        ...peResult.data,
        verifiedAt: now
      };
      const verifiedFullPhone = peData.fullPhoneNumber || `${peData.countryCode || ''}${peData.phoneNumber || ''}`;

      let persistedToFirestore = false;
      const phonePayload: Record<string, any> = {
        phoneNumber: verifiedFullPhone,
        phoneVerified: true,
        phoneVerifiedAt: now,
        phoneVerificationMethod: 'phone_email_otp',
        phoneEmailData: peData
      };

      if (await checkAdminDbAvailable()) {
        await adminDb.collection('user_private').doc(uid).set(phonePayload, { merge: true });
        persistedToFirestore = true;

        try {
          const existingVerifSnap = await adminDb
            .collection('verifications')
            .where('userId', '==', uid)
            .get();
          if (!existingVerifSnap.empty) {
            await Promise.all(
              existingVerifSnap.docs.map((d) =>
                d.ref.set(
                  {
                    ...phonePayload,
                    verificationMethod: d.data()?.telegramVerified ? 'both' : 'phone'
                  },
                  { merge: true }
                )
              )
            );
          }
        } catch (syncErr) {
          console.warn('[PhoneEmail] Verification doc sync warning:', syncErr);
        }
      }

      serverState.users[uid] = {
        ...(serverState.users[uid] || {}),
        ...phonePayload
      };
      persistLocalState();

      return res.json({
        success: true,
        verified: true,
        phoneNumber: verifiedFullPhone,
        phoneVerifiedAt: now,
        phoneVerificationMethod: 'phone_email_otp',
        phoneEmailData: peData,
        persistedToFirestore
      });
    } catch (err: any) {
      console.error('[PhoneEmailVerify] Error:', err);
      return res.status(500).json({
        success: false,
        error: 'Unable to complete Phone.Email OTP verification right now.'
      });
    }
  });

  // Staff-only: Mobile Verification Records (Phone.Email OTP)
  app.get('/api/admin/phone-verifications', requireRole(STAFF_ROLES), async (_req, res) => {
    try {
      const mergedMap = new Map<string, Record<string, any>>();

      Object.entries(serverState.users || {}).forEach(([uid, uData]) => {
        if (!uData) return;
        const u = uData as Record<string, any>;
        if (u.phoneVerified || u.phoneNumber || u.phoneEmailData) {
          mergedMap.set(uid, {
            id: uid,
            username: u.username || 'user',
            fullName: u.fullName || u.username || 'User',
            email: u.email || '',
            phoneNumber: u.phoneNumber || '',
            phoneVerified: Boolean(u.phoneVerified),
            phoneVerifiedAt: Number(u.phoneVerifiedAt || 0),
            phoneVerificationMethod: u.phoneVerificationMethod || '',
            phoneEmailData: u.phoneEmailData || null
          });
        }
      });

      if (await checkAdminDbAvailable()) {
        const [usersSnap, privSnap, verifSnap] = await Promise.all([
          adminDb.collection('users').get(),
          adminDb.collection('user_private').get(),
          adminDb.collection('verifications').get()
        ]);
        const pubById = new Map<string, Record<string, any>>();
        usersSnap.docs.forEach((d) => pubById.set(d.id, d.data() || {}));

        privSnap.docs.forEach((d) => {
          const priv = d.data() || {};
          if (!(priv.phoneVerified || priv.phoneNumber || priv.phoneEmailData)) return;
          const pub = pubById.get(d.id) || {};
          const prev = mergedMap.get(d.id) || {};
          const pe = priv.phoneEmailData || prev.phoneEmailData || null;
          mergedMap.set(d.id, {
            id: d.id,
            username: pub.username || prev.username || 'user',
            fullName: pub.fullName || prev.fullName || pub.username || 'User',
            email: priv.email || pub.email || prev.email || '',
            phoneNumber: priv.phoneNumber || prev.phoneNumber || '',
            phoneVerified: Boolean(priv.phoneVerified ?? prev.phoneVerified),
            phoneVerifiedAt: Number(priv.phoneVerifiedAt || prev.phoneVerifiedAt || 0),
            phoneVerificationMethod: priv.phoneVerificationMethod || prev.phoneVerificationMethod || '',
            phoneEmailData: pe
          });
        });

        verifSnap.docs.forEach((d) => {
          const v = d.data() || {};
          const uid = String(v.userId || '');
          if (!uid || !(v.phoneVerified || v.phoneNumber || v.phoneEmailData)) return;
          const prev = mergedMap.get(uid) || { id: uid };
          const pe = prev.phoneEmailData || v.phoneEmailData || null;
          mergedMap.set(uid, {
            ...prev,
            id: uid,
            username: prev.username || v.username || 'user',
            fullName: prev.fullName || v.userFullName || v.username || 'User',
            email: prev.email || v.userEmail || '',
            phoneNumber: prev.phoneNumber || v.phoneNumber || '',
            phoneVerified: Boolean(prev.phoneVerified || v.phoneVerified),
            phoneVerifiedAt: Number(prev.phoneVerifiedAt || v.phoneVerifiedAt || 0),
            phoneVerificationMethod: prev.phoneVerificationMethod || v.phoneVerificationMethod || '',
            phoneEmailData: pe
          });
        });
      }

      return res.json({
        success: true,
        users: Array.from(mergedMap.values())
      });
    } catch (err: any) {
      console.error('[AdminPhoneVerifications] Error:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to load phone verification intelligence.'
      });
    }
  });

  // Telegram Bot Verification Status & Challenge Flow (@Auksion_store_bot)
  app.get('/api/telegram/status', requireAuth, async (req, res) => {
    try {
      const uid = req.authUser!.uid;
      let mergedUser: Record<string, any> = {
        ...(serverState.users[uid] || {}),
        ...(req.authUser!.userDoc || {})
      };

      if (!(mergedUser.telegramVerified && mergedUser.telegramUsername) && (await checkAdminDbAvailable())) {
        try {
          const vSnap = await adminDb.collection('verifications').where('userId', '==', uid).get();
          const verifiedDoc = vSnap.docs
            .map((d) => d.data() || {})
            .find((d) => d.telegramVerified && d.telegramUsername);
          if (verifiedDoc) {
            mergedUser = {
              ...mergedUser,
              telegramUsername: verifiedDoc.telegramUsername,
              telegramUserId: verifiedDoc.telegramUserId || mergedUser.telegramUserId || '',
              telegramVerified: true,
              telegramVerifiedAt: verifiedDoc.telegramVerifiedAt || mergedUser.telegramVerifiedAt || Date.now()
            };
          }
        } catch {
          // Non-blocking fallback
        }
      }

      return res.json({
        success: true,
        configured: isTelegramConfigured(),
        botUsername: getConfiguredBotUsername(),
        verified: Boolean(mergedUser.telegramVerified && mergedUser.telegramUsername),
        telegramUsername: mergedUser.telegramUsername || null,
        telegramUserId: mergedUser.telegramUserId || null,
        telegramVerifiedAt: mergedUser.telegramVerifiedAt || null
      });
    } catch (err: any) {
      console.error('[TelegramStatus] Error:', err);
      return res.status(500).json({ success: false, error: 'Failed to fetch Telegram verification status.' });
    }
  });

  app.post('/api/telegram/start', sensitiveLimiter, requireAuth, async (req, res) => {
    try {
      if (!isTelegramConfigured()) {
        return res.status(412).json({
          success: false,
          code: 'TELEGRAM_NOT_CONFIGURED',
          botUsername: getConfiguredBotUsername(),
          error: 'Telegram bot token (TELEGRAM_BOT_TOKEN) is not configured in server environment Secrets.'
        });
      }

      const rawHandle = typeof req.body?.telegramUsername === 'string'
        ? req.body.telegramUsername.trim().replace(/^@/, '')
        : '';

      if (rawHandle && !/^[a-zA-Z0-9_]{3,32}$/.test(rawHandle)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid Telegram username format. Use 3–32 letters, numbers, or underscores (or leave blank to auto-detect).'
        });
      }

      const challenge = await createTelegramVerificationChallenge({
        uid: req.authUser!.uid,
        autobidUsername: req.authUser!.name,
        expectedTelegramUsername: rawHandle || undefined
      });

      return res.json({
        success: true,
        ...challenge
      });
    } catch (err: any) {
      console.error('[TelegramStart] Error:', err);
      return res.status(500).json({
        success: false,
        error: 'Unable to start Telegram verification session.'
      });
    }
  });

  app.post('/api/telegram/check', requireAuth, async (req, res) => {
    try {
      if (!isTelegramConfigured()) {
        return res.status(412).json({
          success: false,
          code: 'TELEGRAM_NOT_CONFIGURED',
          error: 'Telegram bot token (TELEGRAM_BOT_TOKEN) is not configured in server environment Secrets.'
        });
      }

      const uid = req.authUser!.uid;
      const challengeToken = typeof req.body?.challengeToken === 'string'
        ? req.body.challengeToken.trim().slice(0, 64)
        : undefined;

      const result = await checkTelegramChallengeForUser({ uid, challengeToken });
      if (!result.verified) {
        return res.json({
          success: true,
          verified: false,
          expired: Boolean(result.expired),
          webhookConflict: Boolean(result.webhookConflict),
          mismatchError: result.mismatchError || null,
          error: result.error || null
        });
      }

      const now = result.telegramVerifiedAt || Date.now();
      const verifiedUsername = result.telegramUsername || '';
      const verifiedUserId = result.telegramUserId || '';

      // Allow 1 or more Auksion accounts to verify with the same Telegram account,
      // and track all linked accounts for Admin Verification visibility.
      const linkedUids = new Set<string>([uid]);
      for (const [otherUid, otherUser] of Object.entries(serverState.users || {})) {
        if (!otherUser || (otherUser as any).isDeleted) continue;
        const otherTgId = String((otherUser as any).telegramUserId || '').trim();
        const otherTgName = String((otherUser as any).telegramUsername || '').trim().replace(/^@/, '').toLowerCase();
        const matchesId = Boolean(verifiedUserId && otherTgId === verifiedUserId);
        const matchesName = Boolean(!verifiedUserId && verifiedUsername && otherTgName === verifiedUsername.replace(/^@/, '').toLowerCase());
        if ((matchesId || matchesName) && (otherUser as any).telegramVerified) {
          linkedUids.add(otherUid);
        }
      }

      if (await checkAdminDbAvailable()) {
        const tgUpdatePayload = {
          telegramUsername: verifiedUsername,
          telegramUserId: verifiedUserId,
          telegramVerified: true,
          telegramVerifiedAt: now
        };

        await adminDb.collection('user_private').doc(uid).set(tgUpdatePayload, { merge: true });

        // Sync onto any existing verification submissions for this user
        try {
          const existingVerifSnap = await adminDb
            .collection('verifications')
            .where('userId', '==', uid)
            .get();
          if (!existingVerifSnap.empty) {
            await Promise.all(
              existingVerifSnap.docs.map((d) =>
                d.ref.set(
                  {
                    ...tgUpdatePayload,
                    verificationMethod: d.data()?.phoneVerified ? 'both' : 'telegram'
                  },
                  { merge: true }
                )
              )
            );
          }
        } catch (verifSyncErr) {
          console.warn('[TelegramCheck] Verification doc sync warning:', verifSyncErr);
        }

        if (verifiedUserId) {
          const existingSnap = await adminDb
            .collection('user_private')
            .where('telegramUserId', '==', verifiedUserId)
            .get();
          existingSnap.docs.forEach((d) => {
            const dData = d.data() || {};
            if (dData.telegramVerified === true && !dData.isDeleted) {
              linkedUids.add(d.id);
            }
          });
        }
      }

      serverState.users[uid] = {
        ...(serverState.users[uid] || {}),
        telegramUsername: verifiedUsername,
        telegramUserId: verifiedUserId,
        telegramVerified: true,
        telegramVerifiedAt: now
      };
      persistLocalState();

      return res.json({
        success: true,
        verified: true,
        telegramUsername: verifiedUsername,
        telegramUserId: verifiedUserId,
        telegramVerifiedAt: now,
        sharedAccountsCount: linkedUids.size
      });
    } catch (err: any) {
      console.error('[TelegramCheck] Error:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to verify Telegram confirmation.'
      });
    }
  });

  // Staff-only: Full Telegram verification directory (merges Firestore + serverState) for Admin Verification Tracker
  app.get('/api/admin/telegram-verifications', requireRole(STAFF_ROLES), async (_req, res) => {
    try {
      const mergedMap = new Map<string, Record<string, any>>();

      Object.entries(serverState.users || {}).forEach(([uid, uData]) => {
        if (!uData) return;
        const u = uData as Record<string, any>;
        if (u.telegramVerified || u.telegramUsername || u.telegramUserId) {
          mergedMap.set(uid, {
            id: uid,
            username: u.username || 'user',
            fullName: u.fullName || u.username || 'User',
            email: u.email || '',
            isVerified: Boolean(u.isVerified),
            verificationStatus: u.verificationStatus || 'unverified',
            telegramUsername: u.telegramUsername || '',
            telegramUserId: u.telegramUserId || '',
            telegramVerified: Boolean(u.telegramVerified),
            telegramVerifiedAt: Number(u.telegramVerifiedAt || 0)
          });
        }
      });

      if (await checkAdminDbAvailable()) {
        const [usersSnap, privSnap] = await Promise.all([
          adminDb.collection('users').get(),
          adminDb.collection('user_private').get()
        ]);
        const pubById = new Map<string, Record<string, any>>();
        usersSnap.docs.forEach((d) => pubById.set(d.id, d.data() || {}));

        privSnap.docs.forEach((d) => {
          const priv = d.data() || {};
          if (!(priv.telegramVerified || priv.telegramUsername || priv.telegramUserId)) return;
          const pub = pubById.get(d.id) || {};
          const prev = mergedMap.get(d.id) || {};
          mergedMap.set(d.id, {
            id: d.id,
            username: pub.username || prev.username || 'user',
            fullName: pub.fullName || prev.fullName || pub.username || 'User',
            email: priv.email || pub.email || prev.email || '',
            isVerified: Boolean(pub.isVerified ?? prev.isVerified),
            verificationStatus: pub.verificationStatus || prev.verificationStatus || 'unverified',
            telegramUsername: priv.telegramUsername || prev.telegramUsername || '',
            telegramUserId: priv.telegramUserId || prev.telegramUserId || '',
            telegramVerified: Boolean(priv.telegramVerified ?? prev.telegramVerified),
            telegramVerifiedAt: Number(priv.telegramVerifiedAt || prev.telegramVerifiedAt || 0)
          });
        });
      }

      return res.json({
        success: true,
        configured: isTelegramConfigured(),
        botUsername: getConfiguredBotUsername(),
        users: Array.from(mergedMap.values())
      });
    } catch (err: any) {
      console.error('[AdminTelegramVerifications] Error:', err);
      return res.status(500).json({
        success: false,
        error: 'Failed to load Telegram verification records.'
      });
    }
  });

  // Sync verified bootstrap admin role & custom claims to Firestore / Firebase Auth
  app.post('/api/auth/sync-bootstrap-admin', sensitiveLimiter, requireAuth, async (req, res) => {
    try {
      const authUser = req.authUser!;
      const bootstrapEmails = getBootstrapAdminEmails();
      if (!authUser.email || !bootstrapEmails.has(authUser.email)) {
        return res.status(403).json({ success: false, error: 'Account is not a configured bootstrap admin.' });
      }
      if (authUser.role !== 'admin') {
        return res.status(403).json({ success: false, error: 'Admin verification failed.' });
      }

      const dbAvailable = await checkAdminDbAvailable();
      let updatedDoc = false;
      let updatedClaims = false;

      if (dbAvailable) {
        if (authUser.userDoc?.role !== 'admin') {
          await adminDb.collection('users').doc(authUser.uid).set({ role: 'admin' }, { merge: true });
          updatedDoc = true;
        }
        try {
          const fbUser = await adminAuth.getUser(authUser.uid);
          const existingClaims = (fbUser.customClaims || {}) as Record<string, any>;
          if (existingClaims.role !== 'admin' || existingClaims.admin !== true) {
            await adminAuth.setCustomUserClaims(authUser.uid, {
              ...existingClaims,
              role: 'admin',
              admin: true
            });
            updatedClaims = true;
          }
        } catch (claimErr: any) {
          console.warn('[BootstrapAdmin] Custom claims sync skipped:', claimErr?.message || claimErr);
        }
      }

      return res.json({
        success: true,
        role: 'admin',
        updatedDoc,
        updatedClaims
      });
    } catch (err: any) {
      console.error('[BootstrapAdmin] Sync error:', err);
      return res.status(500).json({ success: false, error: 'Failed to sync bootstrap admin.' });
    }
  });

  const ipGeoCache = new Map<string, { country: string; state: string; district: string; ts: number }>();

  function isPrivateOrLocalIp(ip: string): boolean {
    const clean = ip.replace('::ffff:', '').trim();
    if (!clean || clean === '::1' || clean === '127.0.0.1' || clean === '0.0.0.0' || clean === 'localhost') return true;
    if (clean.startsWith('10.') || clean.startsWith('192.168.') || clean.startsWith('169.254.')) return true;
    if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(clean)) return true;
    if (clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80:')) return true;
    return false;
  }

  function inferCountryFromTimezone(tz?: string): { country: string; state: string; district: string } {
    const cleanTz = String(tz || '').trim();
    if (!cleanTz) return { country: '', state: '', district: '' };
    if (cleanTz === 'Asia/Kolkata' || cleanTz === 'Asia/Calcutta') return { country: 'India', state: '', district: '' };
    if (cleanTz.startsWith('America/')) {
      if (/New_York|Chicago|Denver|Los_Angeles|Phoenix|Detroit|Anchorage|Honolulu/.test(cleanTz)) {
        return { country: 'United States', state: '', district: '' };
      }
      if (/Toronto|Vancouver|Montreal|Winnipeg|Halifax|Edmonton/.test(cleanTz)) {
        return { country: 'Canada', state: '', district: '' };
      }
    }
    if (cleanTz === 'Europe/London') return { country: 'United Kingdom', state: '', district: '' };
    if (cleanTz === 'Asia/Tokyo') return { country: 'Japan', state: '', district: '' };
    if (cleanTz === 'Asia/Dubai') return { country: 'United Arab Emirates', state: '', district: '' };
    if (cleanTz === 'Asia/Singapore') return { country: 'Singapore', state: '', district: '' };
    if (cleanTz.startsWith('Australia/')) return { country: 'Australia', state: '', district: '' };
    return { country: '', state: '', district: '' };
  }

  async function resolveClientGeo(req: express.Request, ip: string, clientTimezone?: string): Promise<{ country: string; state: string; district: string }> {
    const headerCountry = String(
      req.headers['x-appengine-country'] ||
      req.headers['cf-ipcountry'] ||
      req.headers['x-vercel-ip-country'] ||
      req.headers['x-country-code'] ||
      ''
    ).trim();
    const headerRegion = String(
      req.headers['x-appengine-region'] ||
      req.headers['x-vercel-ip-country-region'] ||
      ''
    ).trim();
    const headerCity = String(
      req.headers['x-appengine-city'] ||
      req.headers['x-vercel-ip-city'] ||
      req.headers['cf-ipcity'] ||
      ''
    ).trim();

    if (headerCountry && headerCountry !== 'ZZ' && headerCountry !== 'XX') {
      let resolvedCountry = headerCountry;
      if (resolvedCountry.length === 2) {
        try {
          const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
          resolvedCountry = regionNames.of(resolvedCountry.toUpperCase()) || resolvedCountry;
        } catch {
          // Keep ISO code if DisplayNames unavailable
        }
      }
      return { country: resolvedCountry, state: headerRegion, district: headerCity };
    }

    const cleanIp = ip.replace('::ffff:', '').trim();
    if (!isPrivateOrLocalIp(cleanIp)) {
      const cached = ipGeoCache.get(cleanIp);
      if (cached && Date.now() - cached.ts < 12 * 60 * 60 * 1000) {
        return { country: cached.country, state: cached.state, district: cached.district };
      }
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2500);
        const geoRes = await fetch(`https://ipwho.is/${encodeURIComponent(cleanIp)}`, {
          signal: controller.signal
        });
        clearTimeout(timer);
        if (geoRes.ok) {
          const geoData: any = await geoRes.json();
          if (geoData && geoData.success !== false && (geoData.country || geoData.region || geoData.city)) {
            const result = {
              country: String(geoData.country || '').trim(),
              state: String(geoData.region || '').trim(),
              district: String(geoData.city || geoData.district || '').trim()
            };
            ipGeoCache.set(cleanIp, { ...result, ts: Date.now() });
            return result;
          }
        }
      } catch {
        // Fallback below if offline or timed out
      }
    }

    return inferCountryFromTimezone(clientTimezone);
  }

  // Record account creation origin metadata (createdAt on users; geo origin privately in user_private)
  app.post('/api/auth/account-origin', requireAuth, async (req, res) => {
    try {
      const uid = req.authUser!.uid;
      const { ip } = parseClientDevice(req);
      const clientTimezone = typeof req.body?.timezone === 'string' ? req.body.timezone : '';
      const clientCreatedAt = Number(req.body?.createdAt || 0);

      let existingDoc: Record<string, any> = { ...(req.authUser!.userDoc || {}), ...(serverState.users[uid] || {}) };
      const dbAvailable = await checkAdminDbAvailable();
      if (dbAvailable) {
        try {
          const [snap, privSnap] = await Promise.all([
            adminDb.collection('users').doc(uid).get(),
            adminDb.collection('user_private').doc(uid).get()
          ]);
          if (snap.exists) existingDoc = { ...existingDoc, ...(snap.data() || {}) };
          if (privSnap.exists) existingDoc = { ...existingDoc, ...(privSnap.data() || {}) };
        } catch {
          // Ignore Admin DB read fallback
        }
      }

      let resolvedCreatedAt = Number(existingDoc.createdAt || 0);
      if (!resolvedCreatedAt) {
        try {
          const fbUser = await adminAuth.getUser(uid);
          const parsed = fbUser?.metadata?.creationTime ? Date.parse(fbUser.metadata.creationTime) : 0;
          if (Number.isFinite(parsed) && parsed > 0) resolvedCreatedAt = parsed;
        } catch {
          // Ignore when Admin Auth IAM is unavailable
        }
      }
      if (!resolvedCreatedAt && Number.isFinite(clientCreatedAt) && clientCreatedAt > 0) {
        resolvedCreatedAt = clientCreatedAt;
      }
      if (!resolvedCreatedAt) resolvedCreatedAt = Date.now();

      let createdCountry = String(existingDoc.createdCountry || '').trim();
      let createdState = String(existingDoc.createdState || '').trim();
      let createdDistrict = String(existingDoc.createdDistrict || existingDoc.district || existingDoc.city || existingDoc.town || existingDoc.village || '').trim();
      if (!createdCountry || !createdState || !createdDistrict) {
        const geo = await resolveClientGeo(req, ip, clientTimezone);
        if (!createdCountry && geo.country) createdCountry = geo.country;
        if (!createdState && geo.state) createdState = geo.state;
        if (!createdDistrict && geo.district) createdDistrict = geo.district;
      }

      const privGeoPatch: Record<string, any> = {};
      if (createdCountry) privGeoPatch.createdCountry = createdCountry;
      if (createdState) privGeoPatch.createdState = createdState;
      if (createdDistrict) privGeoPatch.createdDistrict = createdDistrict;

      if (!existingDoc.createdAt && resolvedCreatedAt) {
        await upsertDocDual('users', uid, { createdAt: resolvedCreatedAt }, serverState.users);
      }
      if (Object.keys(privGeoPatch).length > 0) {
        serverState.users[uid] = { ...(serverState.users[uid] || {}), ...privGeoPatch };
        persistLocalState();
        if (dbAvailable) {
          await Promise.all([
            adminDb.collection('user_private').doc(uid).set(privGeoPatch, { merge: true }),
            adminDb.collection('users').doc(uid).update({
              createdCountry: FieldValue.delete(),
              createdState: FieldValue.delete(),
              createdDistrict: FieldValue.delete()
            }).catch(() => {})
          ]);
        }
      }

      return res.json({
        success: true,
        createdAt: resolvedCreatedAt
      });
    } catch (err: any) {
      console.error('[AccountOrigin] Error:', err);
      res.status(500).json({ success: false, error: 'Failed to resolve account origin.' });
    }
  });

  // Read account metadata (geo origin strictly restricted to staff/admin; never leaked to regular users)
  app.get('/api/users/:userId/account-info', requireAuth, async (req, res) => {
    try {
      const targetUid = String(req.params.userId || '').trim();
      if (!targetUid) return res.status(400).json({ success: false, error: 'userId required' });
      const isStaffCaller = STAFF_ROLES.includes(req.authUser!.role);

      let userDoc: Record<string, any> = { ...(serverState.users[targetUid] || {}) };
      const dbAvailable = await checkAdminDbAvailable();
      if (dbAvailable) {
        try {
          const [snap, privSnap] = await Promise.all([
            adminDb.collection('users').doc(targetUid).get(),
            isStaffCaller ? adminDb.collection('user_private').doc(targetUid).get() : Promise.resolve(null)
          ]);
          if (snap.exists) userDoc = { ...userDoc, ...(snap.data() || {}) };
          if (privSnap && privSnap.exists) userDoc = { ...userDoc, ...(privSnap.data() || {}) };
        } catch {
          // Ignore Admin DB read fallback
        }
      }

      let createdAt = Number(userDoc.createdAt || 0) || null;
      if (!createdAt && isAdminAuthIamAvailable()) {
        try {
          const fbUser = await adminAuth.getUser(targetUid);
          const parsed = fbUser?.metadata?.creationTime ? Date.parse(fbUser.metadata.creationTime) : 0;
          if (Number.isFinite(parsed) && parsed > 0) createdAt = parsed;
        } catch {
          markAdminAuthIamUnavailable();
        }
      }

      if (!isStaffCaller) {
        return res.json({
          success: true,
          createdAt,
          createdState: null,
          createdCountry: null,
          createdDistrict: null
        });
      }

      return res.json({
        success: true,
        createdAt,
        createdState: userDoc.createdState || null,
        createdCountry: userDoc.createdCountry || null,
        createdDistrict: userDoc.createdDistrict || userDoc.district || userDoc.city || userDoc.town || userDoc.village || null
      });
    } catch (err: any) {
      console.error('[AccountInfo] Error:', err);
      res.status(500).json({ success: false, error: 'Failed to fetch account info.' });
    }
  });

  // Reliable server-assisted public directory/search endpoint (omits email prefixes and non-staff roles)
  app.get('/api/users/directory', requireAuth, async (req, res) => {
    try {
      const rawQuery = String(req.query.q || '').trim().toLowerCase().replace(/^@+/, '');
      const isStaffCaller = STAFF_ROLES.includes(req.authUser!.role);
      const mergedMap = new Map<string, any>();

      const addRecord = (uid: string, data: Record<string, any>) => {
        if (!uid || !data) return;
        if (data.isDeleted || data.suspensionStatus === 'permanent') return;
        const existing = mergedMap.get(uid) || {};
        const rawDisplay = data.fullName || existing.fullName || data.displayName || '';
        const rawUname = data.username || existing.username || '';
        const normalizedCandidate = rawUname
          ? buildUniqueUsernameBase(String(rawUname))
          : (rawDisplay ? buildUniqueUsernameBase(String(rawDisplay)) : '');
        const entry: Record<string, any> = {
          id: uid,
          username: normalizedCandidate || existing.username || `user_${uid.slice(0, 6).toLowerCase()}`,
          fullName: rawDisplay || rawUname || 'Auksion Member',
          avatarUrl: data.avatarUrl || existing.avatarUrl || `https://i.pravatar.cc/150?u=${uid}`,
          bannerUrl: data.bannerUrl || existing.bannerUrl || '',
          isVerified: Boolean(data.isVerified ?? existing.isVerified),
          isPrivate: Boolean(data.isPrivate ?? existing.isPrivate),
          followers: Number(data.followers ?? existing.followers ?? 0),
          following: Number(data.following ?? existing.following ?? 0),
          followersIds: Array.isArray(data.followersIds) ? data.followersIds : (existing.followersIds || []),
          followingIds: Array.isArray(data.followingIds) ? data.followingIds : (existing.followingIds || []),
          bio: data.isPrivate ? '' : (data.bio || existing.bio || ''),
          createdAt: Number(data.createdAt || existing.createdAt || 0) || undefined
        };
        if (isStaffCaller) {
          entry.role = data.role || existing.role || 'user';
        }
        mergedMap.set(uid, entry);
      };

      // 1. Seed from local serverState sessions (never expose email prefix)
      for (const sess of Object.values(serverState.sessions || {})) {
        const s = sess as Record<string, any>;
        const suid = String(s?.userId || '').trim();
        if (!suid) continue;
        const sName = String(s.username || '').trim();
        addRecord(suid, {
          username: sName && !sName.includes(' ') ? sName : buildUniqueUsernameBase(sName || `user_${suid.slice(0, 6)}`),
          fullName: sName || 'Auksion Member',
          role: s.role || 'user',
          createdAt: Number(s.loginTime || s.lastActiveAt || 0) || undefined
        });
      }

      // 2. Merge local serverState.users
      for (const [uid, data] of Object.entries(serverState.users || {})) {
        addRecord(uid, data as Record<string, any>);
      }

      // 3. Merge Firebase Auth display profiles when Admin Auth IAM is available (never expose email prefix)
      if (isAdminAuthIamAvailable()) {
        try {
          const listRes = await adminAuth.listUsers(500);
          for (const fbUser of listRes.users) {
            if (fbUser.disabled) continue;
            const display = fbUser.displayName || '';
            addRecord(fbUser.uid, {
              username: buildUniqueUsernameBase(display || `user_${fbUser.uid.slice(0, 6)}`),
              fullName: display || 'Auksion Member',
              avatarUrl: fbUser.photoURL || undefined,
              createdAt: fbUser.metadata?.creationTime ? Date.parse(fbUser.metadata.creationTime) : undefined
            });
          }
        } catch {
          markAdminAuthIamUnavailable();
        }
      }

      // 4. Authoritative Firestore users & usernames overlay (takes priority)
      const dbAvailable = await checkAdminDbAvailable();
      if (dbAvailable) {
        try {
          const [usersSnap, usernamesSnap] = await Promise.all([
            adminDb.collection('users').get(),
            adminDb.collection('usernames').get()
          ]);
          usersSnap.forEach((docSnap) => {
            addRecord(docSnap.id, docSnap.data() || {});
          });
          usernamesSnap.forEach((uSnap) => {
            const uid = String(uSnap.data()?.uid || '').trim();
            if (uid) {
              const existing = mergedMap.get(uid);
              addRecord(uid, { ...(existing || {}), username: uSnap.id });
            }
          });
        } catch (err) {
          console.warn('[UserDirectory] Firestore read notice:', err);
        }
      }

      // Guarantee every user in the returned directory has a unique handle
      const seenUsernames = new Map<string, string>();
      const dedupedUsers = Array.from(mergedMap.values()).map((u) => {
        const base = buildUniqueUsernameBase(String(u.username || u.fullName || u.id));
        let finalName = base;
        let suffix = 2;
        while (seenUsernames.has(finalName) && seenUsernames.get(finalName) !== u.id) {
          finalName = buildSuffixedUsername(base, suffix++);
        }
        seenUsernames.set(finalName, u.id);
        return { ...u, username: finalName };
      });

      let users = dedupedUsers;
      if (rawQuery) {
        users = users.filter((u) => {
          const uname = String(u.username || '').toLowerCase();
          const fname = String(u.fullName || '').toLowerCase();
          return uname.includes(rawQuery) || fname.includes(rawQuery);
        });
      }

      return res.json({ success: true, users });
    } catch (err: any) {
      console.error('[UserDirectory] Error:', err);
      res.status(500).json({ success: false, error: 'Failed to load user directory.' });
    }
  });

  // Server-authoritative transactional Subscribe / Unsubscribe endpoint (supports /follow alias)
  app.post(['/api/users/:userId/subscribe', '/api/users/:userId/follow'], sensitiveLimiter, requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const actorUid = req.authUser!.uid;
      const targetUid = String(req.params.userId || '').trim();
      if (!targetUid || targetUid === actorUid) {
        return res.status(400).json({ success: false, error: 'Valid target userId required.' });
      }

      const now = Date.now();
      const result = await adminDb.runTransaction(async (tx) => {
        const [actorState, targetState] = await Promise.all([
          readUserMergedInTx(tx, actorUid),
          readUserMergedInTx(tx, targetUid)
        ]);
        if (!actorState) throw new Error('ACTOR_NOT_FOUND');
        if (!targetState) throw new Error('TARGET_NOT_FOUND');

        const actor = actorState.merged;
        const target = targetState.merged;
        if (target.isDeleted || target.suspensionStatus === 'permanent') {
          throw new Error('TARGET_UNAVAILABLE');
        }
        const actorBlocked = Array.isArray(actor.blockedUserIds) ? actor.blockedUserIds : [];
        const targetBlocked = Array.isArray(target.blockedUserIds) ? target.blockedUserIds : [];
        if (actorBlocked.includes(targetUid) || targetBlocked.includes(actorUid)) {
          throw new Error('USER_BLOCKED');
        }

        const actorFollowing = Array.isArray(actor.followingIds) ? [...actor.followingIds] : [];
        const targetFollowers = Array.isArray(target.followersIds) ? [...target.followersIds] : [];
        const wasFollowing = actorFollowing.includes(targetUid);

        const nextFollowingIds = wasFollowing
          ? actorFollowing.filter((id) => id !== targetUid)
          : Array.from(new Set([...actorFollowing, targetUid]));
        const nextFollowersIds = wasFollowing
          ? targetFollowers.filter((id) => id !== actorUid)
          : Array.from(new Set([...targetFollowers, actorUid]));

        tx.set(actorState.pubRef, {
          followingIds: nextFollowingIds,
          following: nextFollowingIds.length
        }, { merge: true });
        tx.set(targetState.pubRef, {
          followersIds: nextFollowersIds,
          followers: nextFollowersIds.length
        }, { merge: true });

        if (!wasFollowing) {
          const targetFollowing = Array.isArray(target.followingIds) ? target.followingIds : [];
          const targetFollowsMe = targetFollowing.includes(actorUid);
          setNotificationInTx(tx, targetUid, {
            type: 'new_subscriber',
            title: targetFollowsMe ? 'Subscribed Back' : 'New Subscriber',
            message: targetFollowsMe
              ? `@${actor.username || req.authUser!.name} subscribed back to you.`
              : `@${actor.username || req.authUser!.name} subscribed to you.`,
            createdAt: now,
            link: 'profile',
            actorId: actorUid,
            actorUsername: String(actor.username || req.authUser!.name || ''),
            actorAvatar: String(actor.avatarUrl || ''),
            severity: 'info',
          }, `sub_${actorUid}`);
        }

        return {
          subscribed: !wasFollowing,
          following: !wasFollowing,
          actorFollowingIds: nextFollowingIds,
          actorFollowingCount: nextFollowingIds.length,
          targetFollowersIds: nextFollowersIds,
          targetFollowersCount: nextFollowersIds.length
        };
      });

      return res.json({ success: true, ...result });
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg === 'TARGET_NOT_FOUND' || msg === 'TARGET_UNAVAILABLE') {
        return res.status(404).json({ success: false, error: 'Target user not found or unavailable.' });
      }
      if (msg === 'USER_BLOCKED') {
        return res.status(403).json({ success: false, error: 'Subscription disabled while a user is blocked.' });
      }
      console.error('[SubscribeToggle] Error:', err);
      return res.status(500).json({ success: false, error: 'Failed to update subscription status.' });
    }
  });

  // ----------------------------------------------------
  // 2. Server-Side Wallet Operations (Spend -> CT Collection)
  // ----------------------------------------------------
  app.post('/api/wallet/spend', sensitiveLimiter, requireMoneyAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;

      const uid = req.authUser!.uid;
      const { amount, serviceName, serviceKey, vehicleId, boostPlanId, boostPlanName } = req.body;
      if (!serviceKey || !serviceName) {
        return res.status(400).json({ success: false, error: 'serviceKey and serviceName are required.' });
      }

      const now = Date.now();
      const txResult = await adminDb.runTransaction(async (tx) => {
        const [uState, configSnap] = await Promise.all([
          readUserMergedInTx(tx, uid),
          tx.get(adminDb.collection('settings').doc('app_config'))
        ]);
        if (!uState) throw new Error('USER_NOT_FOUND');

        const priceResolution = resolveAuthoritativeServicePrice({
          serviceKey: String(serviceKey),
          boostPlanId,
          boostPlanName,
          clientAmount: amount,
          configData: configSnap.exists ? configSnap.data() : undefined
        });
        if ('error' in priceResolution) {
          throw new Error(`INVALID_SERVICE:${priceResolution.error}`);
        }
        const numericAmount = priceResolution.price;

        const userData = uState.merged;
        const curBal = userData.deposits;
        const availableBal = userData.availableDeposits;
        if (availableBal < numericAmount) {
          throw new Error(`INSUFFICIENT_FUNDS:${availableBal}`);
        }

        // If boosting a vehicle, verify ownership
        let vehicleRef: FirebaseFirestore.DocumentReference | null = null;
        if (serviceKey === 'vehicle_boost' && vehicleId) {
          vehicleRef = adminDb.collection('vehicles').doc(String(vehicleId));
          const vSnap = await tx.get(vehicleRef);
          if (!vSnap.exists) throw new Error('VEHICLE_NOT_FOUND');
          const vData = vSnap.data()!;
          if (vData.ownerId !== uid && req.authUser!.role !== 'admin') {
            throw new Error('NOT_VEHICLE_OWNER');
          }
        }

        const ctRef = adminDb.collection('settings').doc('ct_collection');
        const ctSnap = await tx.get(ctRef);
        const curCt = ctSnap.exists ? (Number(ctSnap.data()?.balance) || 0) : 0;

        const newBalance = curBal - numericAmount;
        tx.set(uState.privRef, { deposits: newBalance }, { merge: true });

        if (serviceKey === 'stock_insights') {
          tx.set(uState.pubRef, {
            hasStockInsightsAccess: true,
            stockInsightsUnlockedAt: now
          }, { merge: true });
        }
        tx.set(ctRef, { balance: curCt + numericAmount }, { merge: true });

        if (vehicleRef) {
          tx.update(vehicleRef, {
            isBoosted: true,
            boostPlan: boostPlanName || serviceName
          });
        }

        const ctLogRef = adminDb.collection('ct_collections').doc();
        tx.set(ctLogRef, {
          id: ctLogRef.id,
          userId: uid,
          username: userData.username || req.authUser!.name,
          amount: numericAmount,
          usageType: serviceKey,
          description: String(serviceName).slice(0, 200),
          timestamp: now,
          channel: 'ct_collection'
        });

        const txRef = adminDb.collection('transactions').doc();
        const txId = `TXN_SVC_${now}_${txRef.id.slice(0, 6).toUpperCase()}`;
        tx.set(txRef, {
          id: txRef.id,
          transactionId: txId,
          userId: uid,
          username: userData.username || req.authUser!.name,
          type: `service_${serviceKey}`,
          channel: 'ct_collection',
          amount: numericAmount,
          description: `Platform Service: ${String(serviceName).slice(0, 200)}`,
          timestamp: now,
          status: 'success',
          balanceAfter: newBalance
        });

        return {
          amountCharged: numericAmount,
          newBalance,
          hasStockInsightsAccess: Boolean(serviceKey === 'stock_insights' || userData.hasStockInsightsAccess),
          transactionId: txId
        };
      });

      invalidateUserBidCache(uid);
      res.json({ success: true, ...txResult });
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg.startsWith('INVALID_SERVICE:')) {
        return res.status(400).json({ success: false, error: msg.slice('INVALID_SERVICE:'.length) });
      }
      if (msg.startsWith('INSUFFICIENT_FUNDS:')) {
        return res.status(400).json({ success: false, error: `Insufficient wallet balance (Available: ₹${Number(msg.split(':')[1]).toLocaleString()}).` });
      }
      if (msg === 'NOT_VEHICLE_OWNER') {
        return res.status(403).json({ success: false, error: 'You can only boost vehicles you own.' });
      }
      console.error('[WalletSpend] Error:', err);
      res.status(500).json({ success: false, error: 'Failed to process service spend.' });
    }
  });

  // Direct Virtual Wallet Transfer (User-to-User with KYC, age, debt, held-funds & daily cap controls)
  app.post('/api/wallet/transfer', sensitiveLimiter, requireMoneyAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;

      const senderUid = req.authUser!.uid;
      const recipientUid = String(req.body?.recipientId || '').trim();
      const transferAmount = Number(req.body?.amount);
      const rawNote = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 140) : '';

      if (!recipientUid) {
        return res.status(400).json({ success: false, error: 'Recipient user is required.' });
      }
      if (recipientUid === senderUid) {
        return res.status(400).json({ success: false, error: 'You cannot transfer funds to yourself.' });
      }
      if (!Number.isInteger(transferAmount) || transferAmount < 1 || transferAmount > 50000) {
        return res.status(400).json({ success: false, error: 'Transfer amount must be a whole number between ₹1 and ₹50,000.' });
      }

      const now = Date.now();
      const DAILY_TRANSFER_LIMIT_INR = 100000;
      const ACCOUNT_MIN_AGE_MS = 24 * 60 * 60 * 1000;
      const isStaffCaller = STAFF_ROLES.includes(req.authUser!.role);

      const txResult = await adminDb.runTransaction(async (tx) => {
        const [senderState, recipientState] = await Promise.all([
          readUserMergedInTx(tx, senderUid),
          readUserMergedInTx(tx, recipientUid)
        ]);

        if (!senderState) throw new Error('SENDER_NOT_FOUND');
        if (!recipientState) throw new Error('RECIPIENT_NOT_FOUND');

        const sender = senderState.merged;
        const recipient = recipientState.merged;

        if (isAccountSuspended(sender)) {
          throw new Error('SENDER_SUSPENDED');
        }
        if (!sender.isVerified && req.authUser!.role !== 'admin') {
          throw new Error('KYC_REQUIRED');
        }
        const senderCreatedAt = Number(sender.createdAt || 0);
        if (!isStaffCaller && senderCreatedAt > 0 && now - senderCreatedAt < ACCOUNT_MIN_AGE_MS) {
          throw new Error('ACCOUNT_TOO_NEW');
        }
        if ((sender.commissionDebt || 0) > 0) {
          throw new Error(`COMMISSION_DEBT_PENDING:${sender.commissionDebt}`);
        }
        if (recipient.isDeleted || recipient.suspensionStatus === 'permanent') {
          throw new Error('RECIPIENT_UNAVAILABLE');
        }

        const senderBlocked = Array.isArray(sender.blockedUserIds) ? sender.blockedUserIds : [];
        const recipientBlocked = Array.isArray(recipient.blockedUserIds) ? recipient.blockedUserIds : [];
        if (senderBlocked.includes(recipientUid) || recipientBlocked.includes(senderUid)) {
          throw new Error('USER_BLOCKED');
        }

        const windowStart = Number(sender.dailyTransferWindowStart || 0);
        const within24h = windowStart > 0 && (now - windowStart) < ACCOUNT_MIN_AGE_MS;
        const currentDailyTotal = within24h ? Number(sender.dailyTransferTotal || 0) : 0;
        const nextDailyTotal = currentDailyTotal + transferAmount;
        if (!isStaffCaller && nextDailyTotal > DAILY_TRANSFER_LIMIT_INR) {
          const remaining = Math.max(0, DAILY_TRANSFER_LIMIT_INR - currentDailyTotal);
          throw new Error(`DAILY_LIMIT_EXCEEDED:${remaining}`);
        }

        const senderBal = Number(sender.deposits) || 0;
        const senderAvailable = Number(sender.availableDeposits) || 0;
        const recipientBal = Number(recipient.deposits) || 0;
        if (senderAvailable < transferAmount) {
          throw new Error(`INSUFFICIENT_FUNDS:${senderAvailable}`);
        }

        const senderNewBal = senderBal - transferAmount;
        const recipientNewBal = recipientBal + transferAmount;

        tx.set(senderState.privRef, {
          deposits: senderNewBal,
          dailyTransferWindowStart: within24h ? windowStart : now,
          dailyTransferTotal: nextDailyTotal
        }, { merge: true });
        tx.set(recipientState.privRef, { deposits: recipientNewBal }, { merge: true });

        const senderUsername = sender.username || req.authUser!.name || 'member';
        const recipientUsername = recipient.username || 'member';

        const outTxRef = adminDb.collection('transactions').doc();
        const inTxRef = adminDb.collection('transactions').doc();
        const outTxId = `TXN_P2P_OUT_${now}_${outTxRef.id.slice(0, 6).toUpperCase()}`;
        const inTxId = `TXN_P2P_IN_${now}_${inTxRef.id.slice(0, 6).toUpperCase()}`;

        tx.set(outTxRef, {
          id: outTxRef.id,
          transactionId: outTxId,
          userId: senderUid,
          username: senderUsername,
          type: 'transfer_sent',
          channel: 'p2p_transfer',
          amount: transferAmount,
          counterpartyId: recipientUid,
          counterpartyUsername: recipientUsername,
          description: rawNote
            ? `Transfer to @${recipientUsername}: ${rawNote}`
            : `Virtual funds transferred to @${recipientUsername}`,
          timestamp: now,
          status: 'success',
          balanceAfter: senderNewBal
        });

        tx.set(inTxRef, {
          id: inTxRef.id,
          transactionId: inTxId,
          userId: recipientUid,
          username: recipientUsername,
          type: 'transfer_received',
          channel: 'p2p_transfer',
          amount: transferAmount,
          counterpartyId: senderUid,
          counterpartyUsername: senderUsername,
          description: rawNote
            ? `Transfer from @${senderUsername}: ${rawNote}`
            : `Virtual funds received from @${senderUsername}`,
          timestamp: now,
          status: 'success',
          balanceAfter: recipientNewBal
        });

        setNotificationInTx(tx, recipientUid, {
          type: 'fund_transfer',
          title: 'Virtual Funds Received',
          message: `@${senderUsername} transferred ₹${transferAmount.toLocaleString('en-IN')} to your wallet${rawNote ? ` (${rawNote})` : ''}.`,
          createdAt: now,
          link: 'wallet',
          actorId: senderUid,
          actorUsername: senderUsername,
          actorAvatar: String(sender.avatarUrl || ''),
          amount: transferAmount,
          severity: 'success',
        });

        return {
          amount: transferAmount,
          senderNewBalance: senderNewBal,
          recipientUsername,
          senderUsername,
          recipientAvatar: recipient.avatarUrl || '',
          recipientFullName: recipient.fullName || recipientUsername,
          senderAvatar: sender.avatarUrl || '',
          senderFullName: sender.fullName || senderUsername,
          transactionId: outTxId
        };
      });

      invalidateUserBidCache(senderUid);
      invalidateUserBidCache(recipientUid);
      // Mirror transfer receipt card in direct chat
      try {
        const chatId = [senderUid, recipientUid].sort().join('_');
        await adminDb.collection('direct_chats').doc(chatId).collection('messages').add({
          chatId,
          senderId: senderUid,
          senderUsername: txResult.senderUsername,
          recipientId: recipientUid,
          recipientUsername: txResult.recipientUsername,
          type: 'fund_transfer',
          transferAmount: txResult.amount,
          transferNote: rawNote || '',
          timestamp: now,
          read: false
        });
        await adminDb.collection('direct_chats').doc(chatId).set({
          id: chatId,
          participantIds: [senderUid, recipientUid],
          participants: {
            [senderUid]: {
              username: txResult.senderUsername,
              fullName: txResult.senderFullName,
              avatarUrl: txResult.senderAvatar
            },
            [recipientUid]: {
              username: txResult.recipientUsername,
              fullName: txResult.recipientFullName,
              avatarUrl: txResult.recipientAvatar
            }
          },
          lastMessage: `Transferred ₹${txResult.amount.toLocaleString()}`,
          lastMessageType: 'fund_transfer',
          lastMessageTimestamp: now,
          lastSenderId: senderUid,
          updatedAt: now
        }, { merge: true });
      } catch {
        // Non-blocking chat receipt log
      }

      return res.json({
        success: true,
        amount: txResult.amount,
        newBalance: txResult.senderNewBalance,
        recipientUsername: txResult.recipientUsername,
        transactionId: txResult.transactionId
      });
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg === 'RECIPIENT_NOT_FOUND' || msg === 'RECIPIENT_UNAVAILABLE') {
        return res.status(404).json({ success: false, error: 'Recipient account not found or unavailable.' });
      }
      if (msg === 'SENDER_SUSPENDED') {
        return res.status(403).json({ success: false, error: 'Your account is restricted from transferring funds.' });
      }
      if (msg === 'KYC_REQUIRED') {
        return res.status(403).json({ success: false, code: 'KYC_REQUIRED', error: 'Identity verification is required before transferring funds.' });
      }
      if (msg === 'ACCOUNT_TOO_NEW') {
        return res.status(403).json({ success: false, error: 'New accounts must wait 24 hours before sending wallet transfers.' });
      }
      if (msg.startsWith('COMMISSION_DEBT_PENDING:')) {
        return res.status(403).json({
          success: false,
          error: `Please clear your unpaid seller commission balance of ₹${Number(msg.split(':')[1]).toLocaleString()} before sending transfers.`
        });
      }
      if (msg === 'USER_BLOCKED') {
        return res.status(403).json({ success: false, error: 'Transfers are disabled while a user is blocked.' });
      }
      if (msg.startsWith('DAILY_LIMIT_EXCEEDED:')) {
        return res.status(429).json({
          success: false,
          error: `24-hour transfer limit of ₹1,00,000 reached (Remaining today: ₹${Number(msg.split(':')[1]).toLocaleString()}).`
        });
      }
      if (msg.startsWith('INSUFFICIENT_FUNDS:')) {
        return res.status(400).json({
          success: false,
          error: `Insufficient available balance excluding active bid holds (Available: ₹${Number(msg.split(':')[1]).toLocaleString()}).`
        });
      }
      console.error('[WalletTransfer] Error:', err);
      return res.status(500).json({ success: false, error: 'Failed to transfer virtual funds.' });
    }
  });

  // Report another user (writes moderation_reports record for admin review)
  app.post('/api/reports/user', sensitiveLimiter, requireAuth, async (req, res) => {
    try {
      const reporterUid = req.authUser!.uid;
      const targetUserId = String(req.body?.targetUserId || '').trim();
      const reason = String(req.body?.reason || '').trim().slice(0, 120);
      const details = typeof req.body?.details === 'string' ? req.body.details.trim().slice(0, 1000) : '';

      if (!targetUserId) {
        return res.status(400).json({ success: false, error: 'Target user is required.' });
      }
      if (targetUserId === reporterUid) {
        return res.status(400).json({ success: false, error: 'You cannot report your own account.' });
      }
      if (!reason) {
        return res.status(400).json({ success: false, error: 'Please select or provide a report reason.' });
      }

      let targetUsername = String(req.body?.targetUsername || '').trim();
      const dbAvailable = await checkAdminDbAvailable();
      if (dbAvailable) {
        try {
          const targetSnap = await adminDb.collection('users').doc(targetUserId).get();
          if (targetSnap.exists) {
            targetUsername = String(targetSnap.data()?.username || targetUsername || targetUserId);
          }
        } catch {
          // Ignore Admin DB read fallback
        }
      }

      const reportId = dbAvailable
        ? adminDb.collection('moderation_reports').doc().id
        : `rep_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      const reportPayload = {
        id: reportId,
        reporterId: reporterUid,
        reporterUsername: req.authUser!.userDoc?.username || req.authUser!.name || 'member',
        targetType: 'user',
        targetId: targetUserId,
        targetTitle: targetUsername ? `@${targetUsername.replace(/^@+/, '')}` : targetUserId,
        reason,
        details: details || undefined,
        status: 'pending',
        createdAt: Date.now()
      };

      if (dbAvailable) {
        await adminDb.collection('moderation_reports').doc(reportId).set(reportPayload);
      }

      return res.json({ success: true, reportId });
    } catch (err: any) {
      console.error('[ReportUser] Error:', err);
      return res.status(500).json({ success: false, error: 'Failed to submit user report.' });
    }
  });

  // ----------------------------------------------------
  // 3. Server-Validated Auction Bidding, Pre-Bidding & Lifecycle (B1, B2, B7)
  // ----------------------------------------------------
  app.post('/api/bids/place', requireMoneyAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;

      const uid = req.authUser!.uid;
      const { vehicleId, amount, requestId } = req.body || {};
      const result = await processQueuedLiveBid({
        vehicleId: String(vehicleId || ''),
        uid,
        authName: req.authUser!.name,
        authRole: req.authUser!.role,
        amount: Number(amount),
        requestId: requestId ? String(requestId) : undefined
      });

      res.status(result.statusCode).json(result.body);
    } catch (err: any) {
      res.status(400).json({ success: false, error: err?.message || 'Failed to place bid.' });
    }
  });

  app.post('/api/bids/prebid', requireMoneyAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;

      const uid = req.authUser!.uid;
      const { vehicleId } = req.body;
      if (!vehicleId) {
        return res.status(400).json({ success: false, error: 'vehicleId is required.' });
      }

      const now = Date.now();
      const result = await adminDb.runTransaction(async (tx) => {
        const vehicleRef = adminDb.collection('vehicles').doc(String(vehicleId));
        const [uState, vehicleSnap] = await Promise.all([
          readUserMergedInTx(tx, uid),
          tx.get(vehicleRef)
        ]);

        if (!uState || !vehicleSnap.exists) throw new Error('User or vehicle not found.');

        const user = uState.merged;
        const vehicle = vehicleSnap.data()!;

        if (isAccountSuspended(user)) {
          throw new Error('Your account is currently suspended from bidding.');
        }
        if ((user.commissionDebt || 0) > 0) {
          throw new Error(`Please clear your unpaid seller commission balance of ₹${Number(user.commissionDebt).toLocaleString()} before placing pre-bids.`);
        }
        if (!user.isVerified && req.authUser!.role !== 'admin') {
          throw new Error('KYC_REQUIRED');
        }
        if (vehicle.ownerId === uid) {
          throw new Error('You cannot place pre-bids on your own vehicle listing.');
        }
        if (vehicle.isDeleted || vehicle.isBlacklisted || vehicle.isRestricted || vehicle.status === 'Pending Review') {
          throw new Error('This listing is not open for pre-bids.');
        }

        const askingPrice = Number(vehicle.startingPrice || vehicle.currentBid || 0);
        const prevUpcomingBids: any[] = Array.isArray(vehicle.upcomingBids) ? vehicle.upcomingBids : [];
        const prevLastBidder = prevUpcomingBids.length > 0 ? prevUpcomingBids[prevUpcomingBids.length - 1] : null;
        const username = user.username || req.authUser!.name;

        const newUpcomingBids = [
          ...prevUpcomingBids.filter(b => b.userId !== uid),
          { userId: uid, username, amount: askingPrice, timestamp: now }
        ];

        tx.update(vehicleRef, { upcomingBids: newUpcomingBids });

        const preBidVehicleTitle = `${vehicle.year || ''} ${vehicle.make || ''} ${vehicle.model || ''}`.trim() || 'Vehicle Auction';
        const preBidImages = Array.isArray(vehicle.images) ? vehicle.images : [];
        const preBidVehicleImage = String(preBidImages[Number(vehicle.coverImageIndex || 0)] || preBidImages[0] || '');

        if (vehicle.ownerId && vehicle.ownerId !== uid) {
          setNotificationInTx(tx, String(vehicle.ownerId), {
            type: 'upcoming_bid',
            title: 'New Pre-Bid',
            message: `@${username} placed a pre-bid on ${preBidVehicleTitle} at ₹${askingPrice.toLocaleString('en-IN')}.`,
            createdAt: now,
            link: `vehicle_${vehicleId}`,
            actorId: uid,
            actorUsername: username,
            actorAvatar: String(user.avatarUrl || ''),
            vehicleId: String(vehicleId),
            vehicleTitle: preBidVehicleTitle,
            vehicleImage: preBidVehicleImage,
            amount: askingPrice,
            severity: 'info',
          }, `prebid_${vehicleId}_${uid}`);
        }

        if (prevLastBidder && prevLastBidder.userId && prevLastBidder.userId !== uid) {
          setNotificationInTx(tx, String(prevLastBidder.userId), {
            type: 'priority_shifted',
            title: 'Priority Shifted',
            message: `@${username} took 1st Bidder Priority on ${preBidVehicleTitle}.`,
            createdAt: now,
            link: `vehicle_${vehicleId}`,
            actorId: uid,
            actorUsername: username,
            actorAvatar: String(user.avatarUrl || ''),
            vehicleId: String(vehicleId),
            vehicleTitle: preBidVehicleTitle,
            vehicleImage: preBidVehicleImage,
            amount: askingPrice,
            severity: 'warning',
          }, `prio_${vehicleId}_${prevLastBidder.userId}`);
        }

        return {
          upcomingBids: newUpcomingBids,
          askingPrice,
          participantMeta: {
            vehicle,
            username,
            fullName: String(user.fullName || username),
            avatarUrl: String(user.avatarUrl || '')
          }
        };
      });

      void recordVehicleParticipantBid({
        vehicleId: String(vehicleId),
        vehicle: result.participantMeta.vehicle,
        userId: uid,
        username: result.participantMeta.username,
        fullName: result.participantMeta.fullName,
        avatarUrl: result.participantMeta.avatarUrl,
        bidAmount: result.askingPrice,
        now,
        isPreBid: true
      });
      res.json({ success: true, upcomingBids: result.upcomingBids, askingPrice: result.askingPrice });
    } catch (err: any) {
      if (err?.message === 'KYC_REQUIRED') {
        return res.status(403).json({ success: false, code: 'KYC_REQUIRED', error: 'Identity verification required.' });
      }
      res.status(400).json({ success: false, error: err?.message || 'Failed to place pre-bid.' });
    }
  });

  // Server-authoritative Seller/Admin Auction Mark Sold (B2)
  app.post('/api/auctions/mark-sold', requireMoneyAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const { vehicleId } = req.body;
      if (!vehicleId) {
        return res.status(400).json({ success: false, error: 'vehicleId is required.' });
      }

      await flushAuctionImmediately(String(vehicleId));
      const now = Date.now();
      const result = await adminDb.runTransaction(async (tx) => {
        const vehicleRef = adminDb.collection('vehicles').doc(String(vehicleId));
        const vSnap = await tx.get(vehicleRef);
        if (!vSnap.exists) throw new Error('Vehicle not found.');
        const v = vSnap.data()!;

        if (v.ownerId !== uid && req.authUser!.role !== 'admin') {
          throw new Error('FORBIDDEN');
        }
        if (v.status === 'Sold' || v.isConcluded) {
          throw new Error('ALREADY_SOLD');
        }
        const isDirect = v.listingType === 'direct' || v.status === 'Direct Sale';
        const hasEnded = Boolean(v.endTime && Number(v.endTime) <= now);
        if (req.authUser!.role !== 'admin' && !isDirect && !hasEnded) {
          throw new Error('AUCTION_STILL_LIVE');
        }

        const ownerId = v.ownerId ? String(v.ownerId) : '';
        const heldBidderId = String(v.heldBidderId || v.winningUserId || '').trim();
        const heldAmount = Math.max(0, Number(v.heldAmount || 0));
        const dealRef = adminDb.collection('deals').doc(String(vehicleId));

        // Perform all Firestore reads BEFORE any writes inside the transaction
        const [ownerState, heldBidderState, dealSnap] = await Promise.all([
          ownerId ? readUserMergedInTx(tx, ownerId) : Promise.resolve(null),
          heldBidderId && heldAmount > 0 && heldBidderId !== ownerId
            ? readUserMergedInTx(tx, heldBidderId)
            : Promise.resolve(null),
          tx.get(dealRef)
        ]);

        const finalPrice = Number(v.currentBid || v.startingPrice || 0);
        const commission = Math.round(finalPrice * 0.001);

        let newOwnerDeposits: number | undefined;
        let unpaidCommission = 0;
        let deductedCommission = 0;

        if (ownerState) {
          const ownerBal = Number(ownerState.merged.deposits || 0);
          deductedCommission = Math.min(ownerBal, commission);
          unpaidCommission = commission - deductedCommission;
          newOwnerDeposits = ownerBal - deductedCommission;
          const prevDebt = Math.max(0, Number(ownerState.merged.commissionDebt || 0));
          const ownerPatch: Record<string, any> = {
            deposits: newOwnerDeposits,
            commissionDebt: prevDebt + unpaidCommission,
            totalCommissionPaid: (Number(ownerState.merged.totalCommissionPaid) || 0) + deductedCommission
          };
          if (heldBidderId === ownerId && heldAmount > 0) {
            ownerPatch.heldDeposits = Math.max(0, Number(ownerState.merged.heldDeposits || 0) - heldAmount);
          }
          tx.set(ownerState.privRef, ownerPatch, { merge: true });

          if (commission > 0) {
            const commTxRef = adminDb.collection('transactions').doc();
            tx.set(commTxRef, {
              id: commTxRef.id,
              transactionId: `TXN_COMM_${now}_${commTxRef.id.slice(0, 5).toUpperCase()}`,
              userId: ownerId,
              username: ownerState.merged.username || v.ownerUsername || 'Seller',
              type: 'commission_fee',
              channel: 'ct_collection',
              amount: deductedCommission,
              pendingCommissionDebt: unpaidCommission,
              description: `0.1% Sales Commission for ${v.year} ${v.make} ${v.model} (Sold for ₹${finalPrice.toLocaleString()}${unpaidCommission > 0 ? `; ₹${unpaidCommission.toLocaleString()} added to pending commission debt` : ''})`,
              timestamp: now,
              status: unpaidCommission > 0 ? 'partial_debt' : 'success',
              balanceAfter: newOwnerDeposits
            });
          }
        }

        // Release escrow hold from leading bidder upon conclusion
        if (heldBidderState && heldAmount > 0) {
          const prevHeld = Math.max(0, Number(heldBidderState.merged.heldDeposits || 0));
          tx.set(heldBidderState.privRef, {
            heldDeposits: Math.max(0, prevHeld - heldAmount)
          }, { merge: true });
        }

        tx.update(vehicleRef, {
          status: 'Sold',
          finalSoldPrice: finalPrice,
          commissionAmount: commission,
          isConcluded: true,
          concludedAt: now,
          heldAmount: 0
        });

        const soldVehicleTitle = `${v.year || ''} ${v.make || ''} ${v.model || ''}`.trim() || 'Vehicle Auction';
        const soldImages = Array.isArray(v.images) ? v.images : [];
        const soldVehicleImage = String(soldImages[Number(v.coverImageIndex || 0)] || soldImages[0] || '');

        if (v.winningUserId) {
          setNotificationInTx(tx, String(v.winningUserId), {
            type: 'auction_won',
            title: 'You Won the Auction!',
            message: `You won ${soldVehicleTitle} with ₹${finalPrice.toLocaleString('en-IN')}.`,
            createdAt: now,
            channel: 'email',
            link: `vehicle_${vehicleId}`,
            vehicleId: String(vehicleId),
            vehicleTitle: soldVehicleTitle,
            vehicleImage: soldVehicleImage,
            amount: finalPrice,
            severity: 'success',
          }, `won_${vehicleId}`);
        }

        if (ownerId) {
          setNotificationInTx(tx, ownerId, {
            type: 'auction_ended_sold',
            title: 'Your Auction Sold',
            message: `${soldVehicleTitle} sold to @${v.winningUsername || 'Buyer'} for ₹${finalPrice.toLocaleString('en-IN')}.`,
            createdAt: now,
            link: `vehicle_${vehicleId}`,
            actorId: String(v.winningUserId || ''),
            actorUsername: String(v.winningUsername || 'Buyer'),
            vehicleId: String(vehicleId),
            vehicleTitle: soldVehicleTitle,
            vehicleImage: soldVehicleImage,
            amount: finalPrice,
            severity: 'success',
          }, `ended_${vehicleId}`);
        }

        const winnerId = String(v.winningUserId || '').trim();
        let dealCreated = false;
        if (winnerId && ownerId && winnerId !== ownerId && finalPrice > 0) {
          dealCreated = writeDealCreatedInTx(tx, {
            vehicleId: String(vehicleId),
            vehicle: v,
            buyerId: winnerId,
            buyerUsername: String(v.winningUsername || heldBidderState?.merged?.username || 'Buyer'),
            sellerId: ownerId,
            sellerUsername: String(ownerState?.merged?.username || v.ownerUsername || 'Seller'),
            finalPrice,
            now,
            dealExists: dealSnap.exists
          });
        }

        const otherLiveBidders: string[] = Array.isArray(v.liveParticipants)
          ? v.liveParticipants.filter((pid: string) => pid && pid !== v.winningUserId && pid !== v.ownerId)
          : [];
        for (const loserId of otherLiveBidders) {
          setNotificationInTx(tx, String(loserId), {
            type: 'auction_lost',
            title: 'Auction Ended',
            message: `${soldVehicleTitle} concluded. @${v.winningUsername || 'Another participant'} won at ₹${finalPrice.toLocaleString('en-IN')}.`,
            createdAt: now,
            channel: 'email',
            link: `vehicle_${vehicleId}`,
            vehicleId: String(vehicleId),
            vehicleTitle: soldVehicleTitle,
            vehicleImage: soldVehicleImage,
            amount: finalPrice,
            severity: 'info',
          }, `lost_${vehicleId}`);
        }

        return {
          finalPrice,
          commission,
          deductedCommission,
          unpaidCommission,
          newOwnerDeposits,
          dealCreated,
          winningUserId: v.winningUserId ? String(v.winningUserId) : null,
          winningUsername: v.winningUsername ? String(v.winningUsername) : null
        };
      });

      removeActiveVehicleFromMap(String(vehicleId));
      notifyAuctionConcluded(String(vehicleId), {
        status: 'Sold',
        finalPrice: result.finalPrice,
        winningUserId: result.winningUserId,
        winningUsername: result.winningUsername
      });
      res.json({ success: true, ...result });
    } catch (err: any) {
      if (err?.message === 'FORBIDDEN') {
        return res.status(403).json({ success: false, error: 'Only the vehicle owner or admin can mark this listing as sold.' });
      }
      if (err?.message === 'ALREADY_SOLD') {
        return res.status(409).json({ success: false, error: 'This listing has already been marked as sold or concluded.' });
      }
      if (err?.message === 'AUCTION_STILL_LIVE') {
        return res.status(400).json({ success: false, error: 'Live auctions cannot be marked sold early by the seller before the scheduled end time.' });
      }
      res.status(400).json({ success: false, error: err?.message || 'Failed to mark vehicle as sold.' });
    }
  });

  // Server-authoritative Convert Unsold Auction -> Direct Sale (A6)
  app.post('/api/vehicles/convert-direct', requireMoneyAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const { vehicleId, directPrice } = req.body;
      const priceNum = Number(directPrice);
      if (!vehicleId || !Number.isFinite(priceNum) || priceNum < 1000) {
        return res.status(400).json({ success: false, error: 'Valid vehicleId and directPrice (min ₹1,000) required.' });
      }

      await flushAuctionImmediately(String(vehicleId));
      const now = Date.now();
      const threeMonthsLater = now + 90 * 24 * 60 * 60 * 1000;

      await adminDb.runTransaction(async (tx) => {
        const vRef = adminDb.collection('vehicles').doc(String(vehicleId));
        const vSnap = await tx.get(vRef);
        if (!vSnap.exists) throw new Error('Vehicle not found.');
        const v = vSnap.data()!;
        if (v.ownerId !== uid && req.authUser!.role !== 'admin') {
          throw new Error('FORBIDDEN');
        }

        tx.update(vRef, {
          listingType: 'direct',
          status: 'Direct Sale',
          directPrice: priceNum,
          startingPrice: priceNum,
          currentBid: priceNum,
          listedAt: now,
          expiresAt: threeMonthsLater,
          endTime: threeMonthsLater,
          isBlacklisted: false
        });

        if (v.stockNumber) {
          tx.set(adminDb.collection('stock').doc(String(v.stockNumber)), {
            listingType: 'direct',
            status: 'Direct Sale',
            directPrice: priceNum,
            startingPrice: priceNum,
            currentBid: priceNum,
            listedAt: now,
            expiresAt: threeMonthsLater,
            endTime: threeMonthsLater,
            isBlacklisted: false,
            ownerEmail: '',
            ownerPhone: ''
          }, { merge: true });
        }

        if (v.ownerId) {
          const dsTitle = `${v.year || ''} ${v.make || ''} ${v.model || ''}`.trim() || 'Vehicle';
          const dsImages = Array.isArray(v.images) ? v.images : [];
          const dsImage = String(dsImages[Number(v.coverImageIndex || 0)] || dsImages[0] || '');
          setNotificationInTx(tx, String(v.ownerId), {
            type: 'direct_sale_listed',
            title: 'Shifted to Direct Sale',
            message: `${dsTitle} shifted to Vehicles For Sale at ₹${priceNum.toLocaleString('en-IN')}.`,
            createdAt: now,
            link: `vehicle_${vehicleId}`,
            vehicleId: String(vehicleId),
            vehicleTitle: dsTitle,
            vehicleImage: dsImage,
            amount: priceNum,
            severity: 'info',
          });
        }
      });

      upsertActiveVehicleInMap(String(vehicleId), {
        listingType: 'direct',
        status: 'Direct Sale',
        expiresAt: threeMonthsLater,
        endTime: threeMonthsLater,
        isBlacklisted: false,
        isConcluded: false
      });
      void syncLiveAuctionFromDb(String(vehicleId));

      res.json({ success: true, listingType: 'direct', status: 'Direct Sale', directPrice: priceNum, listedAt: now, expiresAt: threeMonthsLater, endTime: threeMonthsLater });
    } catch (err: any) {
      if (err?.message === 'FORBIDDEN') {
        return res.status(403).json({ success: false, error: 'Only the vehicle owner or admin can convert this listing.' });
      }
      res.status(400).json({ success: false, error: err?.message || 'Failed converting listing to Direct Sale.' });
    }
  });

  // Authorize private RC / registration access for owner, auction winner (via deal/winningUserId), or staff
  async function checkVehiclePrivateAccess(vehicleId: string, uid: string, role: string) {
    const isStaff = STAFF_ROLES.includes(role);
    const vSnap = await adminDb.collection('vehicles').doc(vehicleId).get();
    if (!vSnap.exists) {
      return { allowed: false, status: 404 as const, error: 'Vehicle not found.', vehicle: null as Record<string, any> | null };
    }
    const vehicle = vSnap.data() || {};
    if (isStaff || String(vehicle.ownerId || '') === uid) {
      return { allowed: true, status: 200 as const, error: '', vehicle };
    }
    if (
      String(vehicle.winningUserId || '') === uid &&
      !vehicle.isCompromised &&
      vehicle.dealStatus !== 'cancelled_mutual'
    ) {
      return { allowed: true, status: 200 as const, error: '', vehicle };
    }
    const dealSnap = await adminDb.collection('deals').doc(vehicleId).get();
    if (dealSnap.exists) {
      const deal = dealSnap.data() || {};
      const cancelled = ['cancelled_mutual', 'cancelled_buyer', 'cancelled_seller'].includes(String(deal.status || ''));
      if (!cancelled && String(deal.buyerId || '') === uid) {
        return { allowed: true, status: 200 as const, error: '', vehicle };
      }
    }
    return { allowed: false, status: 403 as const, error: 'Access restricted to vehicle owner, auction winner, or staff.', vehicle };
  }

  // Save private vehicle registration & RC metadata (owner or staff only, auth before large body)
  app.post('/api/vehicles/:vehicleId/private-details', requireAuth, largePayloadParser, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const vehicleId = String(req.params.vehicleId || '').trim();
      if (!vehicleId || vehicleId.includes('/')) {
        return res.status(400).json({ success: false, error: 'Valid vehicleId is required.' });
      }

      const access = await checkVehiclePrivateAccess(vehicleId, req.authUser!.uid, req.authUser!.role);
      if (!access.vehicle) {
        return res.status(access.status).json({ success: false, error: access.error });
      }
      const isStaff = STAFF_ROLES.includes(req.authUser!.role);
      if (!isStaff && String(access.vehicle.ownerId || '') !== req.authUser!.uid) {
        return res.status(403).json({
          success: false,
          error: 'Only the vehicle owner or staff can save private vehicle details.'
        });
      }

      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const ownerId = String(access.vehicle.ownerId || req.authUser!.uid);
      const vehicleNumber =
        typeof body.vehicleNumber === 'string' ? body.vehicleNumber.trim().slice(0, 64) : '';
      const rcCardNumber =
        typeof body.rcCardNumber === 'string' ? body.rcCardNumber.trim().toUpperCase().slice(0, 64) : '';
      const hasRegistrationCard = Boolean(body.hasRegistrationCard ?? access.vehicle.hasRegistrationCard);

      let rcCardStoragePath =
        typeof body.rcCardStoragePath === 'string' &&
        !body.rcCardStoragePath.includes('..') &&
        body.rcCardStoragePath.startsWith(`kyc/${ownerId}/rc/`)
          ? body.rcCardStoragePath.trim()
          : '';
      let rcCardUrl = typeof body.rcCardUrl === 'string' ? body.rcCardUrl.trim() : '';

      // If client Storage fell back to a data URL, attempt private upload via adminStorage
      if (!rcCardStoragePath && rcCardUrl.startsWith('data:image/')) {
        const match = rcCardUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i);
        if (match) {
          const mime = match[1].toLowerCase();
          const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
          if (buf.length > 0 && buf.length <= 5 * 1024 * 1024) {
            try {
              const bucket = adminStorage.bucket();
              const ext = mime.split('/')[1].replace('jpeg', 'jpg');
              const objectPath = `kyc/${ownerId}/rc/${vehicleId.replace(/[^a-zA-Z0-9_-]/g, '_')}_rc_${Date.now()}.${ext}`;
              const dlToken = crypto.randomUUID();
              await bucket.file(objectPath).save(buf, {
                resumable: false,
                contentType: mime,
                metadata: {
                  metadata: { firebaseStorageDownloadTokens: dlToken }
                }
              });
              rcCardStoragePath = objectPath;
              rcCardUrl = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(objectPath)}?alt=media&token=${dlToken}`;
            } catch {
              // Keep compact compressed data URL inside private subdocument when Storage bucket is unavailable
              if (rcCardUrl.length > 450 * 1024) {
                rcCardUrl = '';
              }
            }
          } else {
            rcCardUrl = '';
          }
        } else {
          rcCardUrl = '';
        }
      } else if (rcCardUrl && !/^https:\/\/firebasestorage\.googleapis\.com\//i.test(rcCardUrl) && !rcCardUrl.startsWith('data:image/')) {
        rcCardUrl = '';
      }

      const payload: Record<string, any> = {
        ownerId,
        vehicleId,
        hasRegistrationCard,
        updatedAt: Date.now(),
        ...(vehicleNumber ? { vehicleNumber } : {}),
        ...(rcCardNumber ? { rcCardNumber } : {}),
        ...(rcCardUrl ? { rcCardUrl } : {}),
        ...(rcCardStoragePath ? { rcCardStoragePath } : {})
      };

      await adminDb
        .collection('vehicles')
        .doc(vehicleId)
        .collection('private')
        .doc('details')
        .set(payload, { merge: true });

      res.json({
        success: true,
        hasRcCardImage: Boolean(rcCardStoragePath || rcCardUrl),
        ...(rcCardStoragePath ? { rcCardStoragePath } : {})
      });
    } catch (err: any) {
      console.error('Save private vehicle details error:', err);
      res.status(500).json({ success: false, error: err?.message || 'Failed saving private vehicle details.' });
    }
  });

  // Private vehicle registration & RC metadata (owner, auction winner, or staff only)
  app.get('/api/vehicles/:vehicleId/private-details', requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const vehicleId = String(req.params.vehicleId || '').trim();
      if (!vehicleId || vehicleId.includes('/')) {
        return res.status(400).json({ success: false, error: 'Valid vehicleId is required.' });
      }
      const access = await checkVehiclePrivateAccess(vehicleId, req.authUser!.uid, req.authUser!.role);
      if (!access.allowed || !access.vehicle) {
        return res.status(access.status).json({ success: false, error: access.error });
      }

      const privSnap = await adminDb
        .collection('vehicles')
        .doc(vehicleId)
        .collection('private')
        .doc('details')
        .get();
      const priv = privSnap.exists ? (privSnap.data() || {}) : {};
      const v = access.vehicle;

      const vehicleNumber = String(priv.vehicleNumber ?? v.vehicleNumber ?? '').trim();
      const rcCardNumber = String(priv.rcCardNumber ?? v.rcCardNumber ?? '').trim();
      const hasRcCardImage = Boolean(priv.rcCardStoragePath || priv.rcCardUrl || v.rcCardUrl);

      res.json({
        success: true,
        hasRegistrationCard: Boolean(priv.hasRegistrationCard ?? v.hasRegistrationCard),
        vehicleNumber: vehicleNumber || undefined,
        rcCardNumber: rcCardNumber || undefined,
        hasRcCardImage
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'Failed loading private vehicle details.' });
    }
  });

  // Private RC Card image proxy for owner, auction winner (verified via deal/winningUserId), or staff
  app.get('/api/vehicles/:vehicleId/rc-card', requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const vehicleId = String(req.params.vehicleId || '').trim();
      if (!vehicleId || vehicleId.includes('/')) {
        return res.status(400).json({ success: false, error: 'Valid vehicleId is required.' });
      }
      const access = await checkVehiclePrivateAccess(vehicleId, req.authUser!.uid, req.authUser!.role);
      if (!access.allowed || !access.vehicle) {
        return res.status(access.status).json({ success: false, error: access.error });
      }

      const privSnap = await adminDb
        .collection('vehicles')
        .doc(vehicleId)
        .collection('private')
        .doc('details')
        .get();
      const priv = privSnap.exists ? (privSnap.data() || {}) : {};
      const v = access.vehicle;

      const storagePath = String(priv.rcCardStoragePath || '').trim();
      const rawUrl = String(priv.rcCardUrl || v.rcCardUrl || '').trim();

      if (storagePath && !storagePath.includes('..') && (storagePath.startsWith('kyc/') || storagePath.startsWith('vehicles/'))) {
        const bucket = adminStorage.bucket();
        const file = bucket.file(storagePath);
        const [meta] = await file.getMetadata().catch(() => [null as any]);
        const [buf] = await file.download();
        res.setHeader('Content-Type', String(meta?.contentType || 'image/jpeg'));
        res.setHeader('Cache-Control', 'private, max-age=300');
        return res.send(buf);
      }

      if (rawUrl.startsWith('data:image/')) {
        const match = rawUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i);
        if (!match) {
          return res.status(404).json({ success: false, error: 'Invalid RC card image format.' });
        }
        const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
        res.setHeader('Content-Type', match[1].toLowerCase());
        res.setHeader('Cache-Control', 'private, max-age=300');
        return res.send(buf);
      }

      if (rawUrl.startsWith('https://firebasestorage.googleapis.com/')) {
        const parsed = new URL(rawUrl);
        const bucket = adminStorage.bucket();
        const expectedPrefix = `/v0/b/${bucket.name}/o/`;
        if (parsed.hostname === 'firebasestorage.googleapis.com' && parsed.pathname.startsWith(expectedPrefix)) {
          const encodedPath = parsed.pathname.slice(expectedPrefix.length);
          const objectPath = decodeURIComponent(encodedPath);
          if (!objectPath.includes('..') && (objectPath.startsWith('kyc/') || objectPath.startsWith('vehicles/'))) {
            const file = bucket.file(objectPath);
            const [meta] = await file.getMetadata().catch(() => [null as any]);
            const [buf] = await file.download();
            res.setHeader('Content-Type', String(meta?.contentType || 'image/jpeg'));
            res.setHeader('Cache-Control', 'private, max-age=300');
            return res.send(buf);
          }
        }
      }

      return res.status(404).json({ success: false, error: 'RC card image not available.' });
    } catch (err: any) {
      console.error('Private RC card fetch error:', err);
      res.status(500).json({ success: false, error: 'Failed loading RC card image.' });
    }
  });

  // Delete vehicle + cleanup deal, messages, participations, stock & live memory in one batch (notifies nobody)
  async function handleDeleteVehicleAndCleanup(req: express.Request, res: express.Response) {
    try {
      if (!(await requireAdminSdk(res))) return;
      const vehicleId = String(req.params.vehicleId || '').trim();
      if (!vehicleId || vehicleId.includes('/')) {
        return res.status(400).json({ success: false, error: 'Valid vehicleId is required.' });
      }
      const uid = req.authUser!.uid;
      const isStaff = STAFF_ROLES.includes(req.authUser!.role);

      const vehicleRef = adminDb.collection('vehicles').doc(vehicleId);
      const vehicleSnap = await vehicleRef.get();
      if (!vehicleSnap.exists && !isStaff) {
        return res.status(404).json({ success: false, error: 'Vehicle not found.' });
      }
      const vehicleData = vehicleSnap.exists ? (vehicleSnap.data() || {}) : {};
      if (!isStaff && String(vehicleData.ownerId || '') !== uid) {
        return res.status(403).json({ success: false, error: 'Only the vehicle owner or staff can delete this vehicle.' });
      }

      const [dealMessagesSnap, participantsSnap, privSnap] = await Promise.all([
        adminDb.collection('deals').doc(vehicleId).collection('messages').limit(500).get(),
        vehicleRef.collection('participants').limit(500).get(),
        vehicleRef.collection('private').doc('details').get()
      ]);

      const participantUids = new Set<string>();
      for (const docSnap of participantsSnap.docs) {
        participantUids.add(docSnap.id);
      }
      if (Array.isArray(vehicleData.bidUserIds)) {
        for (const id of vehicleData.bidUserIds) {
          if (id) participantUids.add(String(id));
        }
      }
      if (Array.isArray(vehicleData.liveParticipants)) {
        for (const id of vehicleData.liveParticipants) {
          if (id) participantUids.add(String(id));
        }
      }
      if (Array.isArray(vehicleData.upcomingBids)) {
        for (const pb of vehicleData.upcomingBids) {
          if (pb?.userId) participantUids.add(String(pb.userId));
        }
      }

      const stockNumber = String(vehicleData.stockNumber || req.body?.stockNumber || '').trim();
      const deleteRefs: FirebaseFirestore.DocumentReference[] = [
        adminDb.collection('deals').doc(vehicleId),
        ...dealMessagesSnap.docs.map((d) => d.ref),
        ...participantsSnap.docs.map((d) => d.ref),
        ...Array.from(participantUids).map((pUid) =>
          adminDb.collection('users').doc(pUid).collection('participations').doc(vehicleId)
        ),
        vehicleRef.collection('private').doc('details'),
        vehicleRef
      ];

      if (stockNumber && !stockNumber.includes('/')) {
        deleteRefs.push(adminDb.collection('stock').doc(stockNumber));
      }
      if (vehicleId !== stockNumber) {
        deleteRefs.push(adminDb.collection('stock').doc(vehicleId));
      }

      const BATCH_LIMIT = 450;
      for (let i = 0; i < deleteRefs.length; i += BATCH_LIMIT) {
        const chunk = deleteRefs.slice(i, i + BATCH_LIMIT);
        const batch = adminDb.batch();
        for (const ref of chunk) {
          batch.delete(ref);
        }
        await batch.commit();
      }

      removeActiveVehicleFromMap(vehicleId);
      await removeLiveAuctionFromMemory(vehicleId);

      // Best-effort cleanup of private RC storage object if present
      const rcStoragePath = privSnap.exists ? String(privSnap.data()?.rcCardStoragePath || '').trim() : '';
      if (rcStoragePath && !rcStoragePath.includes('..') && rcStoragePath.startsWith('kyc/')) {
        void adminStorage.bucket().file(rcStoragePath).delete().catch(() => {});
      }

      res.json({
        success: true,
        vehicleId,
        deletedOps: deleteRefs.length
      });
    } catch (err: any) {
      console.error('Delete vehicle cleanup error:', err);
      res.status(500).json({ success: false, error: err?.message || 'Failed deleting vehicle.' });
    }
  }

  app.post('/api/vehicles/:vehicleId/delete', requireAuth, handleDeleteVehicleAndCleanup);
  app.delete('/api/vehicles/:vehicleId', requireAuth, handleDeleteVehicleAndCleanup);

  // Sync subcollection engagement counts to parent vehicle doc & emit like/save notification (B3)
  app.post('/api/vehicles/:id/engage', requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const vehicleId = String(req.params.id || '');
      const uid = req.authUser!.uid;
      const { action, active } = req.body || {};
      const vRef = adminDb.collection('vehicles').doc(vehicleId);
      const [vSnap, viewsSnap, likesSnap, wishSnap] = await Promise.all([
        vRef.get(),
        vRef.collection('views').get(),
        vRef.collection('likes').get(),
        vRef.collection('wishlist').get()
      ]);
      if (!vSnap.exists) {
        return res.status(404).json({ success: false, error: 'Vehicle not found.' });
      }
      const vData = vSnap.data() || {};
      const viewsCount = Math.max(viewsSnap.size, Number(vData.views) || 0);
      const likesCount = likesSnap.size;
      const wishCount = wishSnap.size;
      await vRef.update({
        views: viewsCount,
        likesCount,
        watchCount: wishCount,
        interestedCount: wishCount
      });

      if ((action === 'like' || action === 'wishlist') && active === true && vData.ownerId && String(vData.ownerId) !== uid) {
        const actorSnap = await adminDb.collection('users').doc(uid).get().catch(() => null);
        const actorData = actorSnap?.exists ? (actorSnap.data() || {}) : {};
        const actorUsername = String(actorData.username || req.authUser!.name || 'member');
        const actorAvatar = String(actorData.avatarUrl || '');
        const vTitle = `${vData.year || ''} ${vData.make || ''} ${vData.model || ''}`.trim() || 'your vehicle';
        const vImgs = Array.isArray(vData.images) ? vData.images : [];
        const vImg = String(vImgs[Number(vData.coverImageIndex || 0)] || vImgs[0] || '');

        await writeUserNotification(
          String(vData.ownerId),
          {
            type: 'like_saved',
            title: action === 'like' ? 'Liked Your Vehicle' : 'Saved Your Vehicle',
            message:
              action === 'like'
                ? `@${actorUsername} liked ${vTitle}.`
                : `@${actorUsername} saved ${vTitle} to their wishlist.`,
            createdAt: Date.now(),
            link: `vehicle_${vehicleId}`,
            actorId: uid,
            actorUsername,
            actorAvatar,
            vehicleId,
            vehicleTitle: vTitle,
            vehicleImage: vImg,
            severity: 'info',
          },
          { docId: `engage_${action}_${vehicleId}_${uid}` }
        );
      }

      res.json({ success: true, views: viewsCount, likesCount, watchCount: wishCount, interestedCount: wishCount });
    } catch (err: any) {
      console.error('Engagement sync error:', err);
      res.status(500).json({ success: false, error: 'Engagement sync failed.' });
    }
  });

  // Server-dispatched notifications (B12)
  app.post(['/api/notifications/subscribe', '/api/notifications/follow'], requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const { targetUserId, followedBack } = req.body;
      if (!targetUserId || targetUserId === uid) {
        return res.status(400).json({ success: false, error: 'Valid targetUserId required.' });
      }
      const actorSnap = await adminDb.collection('users').doc(uid).get().catch(() => null);
      const actorAvatar = actorSnap?.exists ? String(actorSnap.data()?.avatarUrl || '') : '';
      const actorUsername = String((actorSnap?.exists && actorSnap.data()?.username) || req.authUser!.name || '');
      await writeUserNotification(
        String(targetUserId),
        {
          type: 'new_subscriber',
          title: followedBack ? 'Subscribed Back' : 'New Subscriber',
          message: followedBack
            ? `@${actorUsername} subscribed back to you.`
            : `@${actorUsername} subscribed to you.`,
          createdAt: Date.now(),
          link: 'profile',
          actorId: uid,
          actorUsername,
          actorAvatar,
          severity: 'info',
        },
        { docId: `sub_${uid}` }
      );
      res.json({ success: true });
    } catch (err: any) {
      console.error('Subscribe notification error:', err);
      res.status(500).json({ success: false, error: 'Failed sending subscription notification.' });
    }
  });

  app.post('/api/verifications/check-id-eligibility', sensitiveLimiter, requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const { panNumber, nationalIdNumber } = req.body || {};
      const check = await checkBlockedIdentityDocument({
        panNumber: typeof panNumber === 'string' ? panNumber : '',
        nationalIdNumber: typeof nationalIdNumber === 'string' ? nationalIdNumber : '',
        userId: req.authUser!.uid
      });
      if (check.blocked) {
        return res.status(403).json({
          success: false,
          code: 'BLOCKED_ID_DOCUMENT',
          error: check.reason || 'This government ID document is permanently blocked from Auksion.'
        });
      }
      res.json({ success: true, eligible: true });
    } catch (err: any) {
      console.error('Check ID eligibility error:', err);
      res.status(500).json({ success: false, error: 'Failed verifying ID eligibility.' });
    }
  });

  app.post('/api/verifications/notify-submitted', sensitiveLimiter, requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const { docTypeLabel } = req.body;
      const vSnap = await adminDb.collection('verifications').where('userId', '==', uid).limit(20).get();
      if (vSnap.empty) {
        return res.status(404).json({ success: false, error: 'Verification request not found.' });
      }

      const privSnap = await adminDb.collection('user_private').doc(uid).get();
      const privData = privSnap.exists ? (privSnap.data() || {}) : {};
      for (const vDoc of vSnap.docs) {
        const vd = vDoc.data() || {};
        const idCheck = await checkBlockedIdentityDocument({
          panNumber: String(vd.panNumber || privData.panNumber || ''),
          nationalIdNumber: String(vd.nationalIdNumber || privData.nationalIdNumber || ''),
          userId: uid
        });
        if (idCheck.blocked) {
          await Promise.all([
            ...vSnap.docs.map((d) =>
              d.ref.set(
                {
                  status: 'rejected',
                  rejectionReason: idCheck.reason,
                  reviewedAt: Date.now(),
                  reviewedBy: 'System Compliance'
                },
                { merge: true }
              )
            ),
            adminDb.collection('users').doc(uid).set({ verificationStatus: 'rejected', isVerified: false }, { merge: true })
          ]);
          await writeAuditLog({
            action: 'BLOCKED_ID_VERIFICATION_REJECTED',
            actorUid: uid,
            actorName: req.authUser!.name,
            targetCollection: 'verifications',
            targetId: vDoc.id,
            details: `Auto-rejected KYC submission because ${idCheck.matchedType || 'ID document'} is on blocked_id_documents list.`
          });
          return res.status(403).json({
            success: false,
            code: 'BLOCKED_ID_DOCUMENT',
            error: idCheck.reason
          });
        }
      }

      // Stamp authoritative backend phone verification & Phone.Email data onto submitted verification doc(s)
      try {
        const localData = serverState.users[uid] || {};
        const mergedPhoneSource = { ...localData, ...privData };
        const phoneSyncPatch: Record<string, any> = {};
        if (mergedPhoneSource.phoneNumber) phoneSyncPatch.phoneNumber = mergedPhoneSource.phoneNumber;
        if (mergedPhoneSource.phoneVerified) phoneSyncPatch.phoneVerified = true;
        if (mergedPhoneSource.phoneVerifiedAt) phoneSyncPatch.phoneVerifiedAt = mergedPhoneSource.phoneVerifiedAt;
        if (mergedPhoneSource.phoneVerificationMethod) {
          phoneSyncPatch.phoneVerificationMethod = mergedPhoneSource.phoneVerificationMethod;
        }
        if (mergedPhoneSource.phoneEmailData) phoneSyncPatch.phoneEmailData = mergedPhoneSource.phoneEmailData;

        if (Object.keys(phoneSyncPatch).length > 0) {
          await Promise.all(
            vSnap.docs.map((d) => d.ref.set(phoneSyncPatch, { merge: true }))
          );
        }
      } catch (syncErr) {
        console.warn('[VerificationNotify] Phone metadata sync warning:', syncErr);
      }

      await notifyStaffUsers({
        type: 'verification_submitted',
        title: 'New ID Verification Request',
        message: `@${req.authUser!.name} submitted a ${String(docTypeLabel || 'identity document').slice(0, 60)} for approval.`,
        createdAt: Date.now(),
        link: 'admin',
        actorId: uid,
        actorUsername: req.authUser!.name,
        severity: 'info',
      });
      res.json({ success: true });
    } catch (err: any) {
      console.error('Verification notify error:', err);
      res.status(500).json({ success: false, error: 'Failed notifying verification queue.' });
    }
  });

  // Server-authoritative Contact Inquiry & Guest Priority Call Intake (blocks unauthenticated direct Firestore writes)
  app.post('/api/inquiries', sensitiveLimiter, async (req, res) => {
    try {
      const authCtx = await resolveAuthContext(req, false).catch(() => null);
      const {
        ticketType = 'contact_inquiry',
        name,
        email,
        phone,
        subject,
        message,
        scheduledDate,
        scheduledTimeSlot
      } = req.body || {};

      const cleanType = ticketType === 'priority_call' ? 'priority_call' : 'contact_inquiry';
      const cleanName = String(name || '').trim().slice(0, 100);
      const cleanEmail = String(email || (authCtx?.email || '') || (cleanType === 'priority_call' ? 'guest@auksion.store' : '')).trim().toLowerCase().slice(0, 150);
      const cleanPhone = String(phone || 'N/A').trim().slice(0, 40);
      const cleanSubject = String(subject || (cleanType === 'priority_call' ? 'Priority Callback Request' : 'General Inquiry')).trim().slice(0, 150);
      const cleanMessage = String(message || '').trim().slice(0, 4000);
      const cleanDate = scheduledDate ? String(scheduledDate).trim().slice(0, 30) : '';
      const cleanSlot = scheduledTimeSlot ? String(scheduledTimeSlot).trim().slice(0, 40) : '';

      if (!cleanName || !cleanMessage) {
        return res.status(400).json({ success: false, error: 'Name and message details are required.' });
      }
      if (cleanType === 'contact_inquiry' && (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail))) {
        return res.status(400).json({ success: false, error: 'A valid email address is required.' });
      }
      if (cleanType === 'priority_call' && (!cleanPhone || cleanPhone === 'N/A' || !cleanDate || !cleanSlot)) {
        return res.status(400).json({ success: false, error: 'Phone number, date, and callback slot are required.' });
      }

      const alphaNum = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let ticketNumber = '';
      for (let i = 0; i < 8; i++) {
        ticketNumber += alphaNum[crypto.randomInt(0, alphaNum.length)];
      }

      const now = Date.now();
      const inquiryPayload: Record<string, any> = {
        ticketNumber,
        ticketType: cleanType,
        userId: authCtx ? authCtx.uid : 'guest',
        name: cleanName,
        email: cleanEmail,
        phone: cleanPhone,
        subject: cleanSubject,
        message: cleanMessage,
        status: 'open',
        createdAt: now,
        ...(cleanDate ? { scheduledDate: cleanDate } : {}),
        ...(cleanSlot ? { scheduledTimeSlot: cleanSlot } : {})
      };

      let docId = `inq_${now}_${crypto.randomBytes(4).toString('hex')}`;
      if (await checkAdminDbAvailable()) {
        const ref = await adminDb.collection('contact_inquiries').add({
          ...inquiryPayload,
          serverTimestamp: FieldValue.serverTimestamp()
        });
        docId = ref.id;
      }

      return res.status(201).json({
        success: true,
        id: docId,
        ticketNumber
      });
    } catch (err: any) {
      console.error('Inquiry intake error:', err);
      return res.status(500).json({ success: false, error: 'Unable to submit inquiry right now.' });
    }
  });

  // ----------------------------------------------------
  // 4. Vehicle & Document AI Endpoints (Authenticated + Rate Limited)
  // ----------------------------------------------------
  app.post('/api/validate-car-image', aiLimiter, requireAuth, largePayloadParser, async (req, res) => {
    try {
      const { base64Data, mimeType } = req.body;
      if (!base64Data) {
        return res.status(400).json({ error: "Image data is required" });
      }

      const imgHash = crypto.createHash('sha256').update(String(base64Data).slice(0, 200000)).digest('hex');
      const parsed = await runDeduplicatedVisionTask(`validate:${imgHash}`, async () => {
        const text = await callGroqAI({
          model: 'qwen/qwen3.8-27b',
          models: GROQ_VISION_MODELS,
          max_tokens: 200,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: "Is this a car, vehicle, motorcycle, or auto part? Reply JSON only: {\"isVehicle\": boolean}"
                },
                {
                  type: "image_url",
                  image_url: { url: `data:${mimeType || 'image/jpeg'};base64,${base64Data}` }
                }
              ]
            }
          ]
        });
        return JSON.parse(text.replace(/```json/gi, '').replace(/```/g, '').trim());
      });

      res.json({ isVehicle: parsed?.isVehicle ?? true });
    } catch (error: any) {
      console.warn("Vehicle image validation fallback used:", error?.message || error);
      res.json({ isVehicle: true });
    }
  });

  app.post('/api/analyze-car-image', aiLimiter, requireAuth, largePayloadParser, async (req, res) => {
    try {
      const { base64Data, mimeType } = req.body;
      if (!base64Data) {
        return res.status(400).json({ error: "Image data is required" });
      }

      const imgHash = crypto.createHash('sha256').update(String(base64Data).slice(0, 200000)).digest('hex');
      const parsed = await runDeduplicatedVisionTask(`analyze:${imgHash}`, async () => {
        const text = await callGroqAI({
          model: 'qwen/qwen3.8-27b',
          models: GROQ_VISION_MODELS,
          max_tokens: 450,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: `Identify the vehicle in JSON: {"isVehicle": boolean, "make": string, "model": string, "year": string, "color": string, "bodyType": string, "engine": string, "topSpeed": string, "mpg": string, "fuelType": "Petrol"|"Diesel"|"Electric"|"Hybrid"}.`
                },
                {
                  type: "image_url",
                  image_url: { url: `data:${mimeType || 'image/jpeg'};base64,${base64Data}` }
                }
              ]
            }
          ]
        });
        return JSON.parse(text.replace(/```json/gi, '').replace(/```/g, '').trim());
      });

      res.json({ isVehicle: true, ...(parsed || {}) });
    } catch (error: any) {
      console.warn("Vehicle image analysis fallback used:", error?.message || error);
      res.json({ isVehicle: true });
    }
  });

  app.post('/api/get-car-models', aiLimiter, requireAuth, async (req, res) => {
    const { brand } = req.body;
    if (!brand) {
      return res.status(400).json({ error: "Brand is required" });
    }
    try {
      const text = await callGroqAI({
        model: 'openai/gpt-oss-120b',
        response_format: { type: "json_object" },
        messages: [
          {
            role: "user",
            content: `List the top 15 popular car models manufactured by ${brand}. Return a JSON object with a single key "models" containing a sorted array of model name strings.`
          }
        ]
      });
      const parsed = JSON.parse(text);
      const models = Array.isArray(parsed.models) ? parsed.models : [];
      res.json({ models: models.length > 0 ? models : getFallbackCarModels(brand) });
    } catch {
      res.json({ models: getFallbackCarModels(brand) });
    }
  });

  app.post('/api/get-car-specs', aiLimiter, requireAuth, async (req, res) => {
    const { brand, model, year } = req.body;
    try {
      const text = await callGroqAI({
        model: 'openai/gpt-oss-120b',
        response_format: { type: "json_object" },
        messages: [
          {
            role: "user",
            content: `Provide typical specifications for a ${year || 'modern'} ${brand} ${model}. Return a valid JSON object with keys: "engine", "topSpeed", "mpg", "fuelType" ("Petrol", "Diesel", "Electric", or "Hybrid").`
          }
        ]
      });
      const parsed = JSON.parse(text);
      const fb = getFallbackCarSpecs(brand, model);
      res.json({
        engine: parsed.engine || fb.engine,
        topSpeed: parsed.topSpeed || fb.topSpeed,
        mpg: parsed.mpg || fb.mpg,
        fuelType: parsed.fuelType || fb.fuelType
      });
    } catch {
      res.json(getFallbackCarSpecs(brand, model));
    }
  });

  app.post('/api/generate-vehicle-assessment', aiLimiter, requireAuth, async (req, res) => {
    try {
      const { vehicle } = req.body;
      if (!vehicle) {
        return res.status(400).json({ error: "Vehicle data is required" });
      }

      const prompt = `
        Provide a concise, expert automotive auction assessment (max 150 words) for:
        Vehicle: ${vehicle.year} ${vehicle.make} ${vehicle.model}
        VIN: ${vehicle.vin}
        Odometer: ${vehicle.odometer} miles
        Primary Damage: ${vehicle.primaryDamage}
        Secondary Damage: ${vehicle.secondaryDamage || 'None'}
        Keys: ${vehicle.hasKeys ? 'Yes' : 'No'}
        Engine/Drivetrain: ${vehicle.engine} / ${vehicle.transmission} / ${vehicle.drive}
        Estimated Retail Value: ₹${vehicle.estRetailValue}
        Current Bid: ₹${vehicle.currentBid}
        Focus on risk assessment, repair considerations, and auction value potential. Plain text only (no HTML).
      `;

      const text = await callGroqAI({
        model: 'openai/gpt-oss-120b',
        messages: [{ role: 'user', content: prompt }]
      });

      res.json({ text });
    } catch (error: any) {
      console.error("Error generating vehicle assessment:", error);
      res.json({ text: "AI Assessment temporarily unavailable. Verify vehicle details and inspection history directly." });
    }
  });

  const normalizeDobToIso = (raw: unknown): string => {
    const str = String(raw || '').trim();
    if (!str) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
    // DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY
    const dmy = str.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{4})$/);
    if (dmy) {
      const dd = dmy[1].padStart(2, '0');
      const mm = dmy[2].padStart(2, '0');
      const yyyy = dmy[3];
      if (Number(mm) >= 1 && Number(mm) <= 12 && Number(dd) >= 1 && Number(dd) <= 31) {
        return `${yyyy}-${mm}-${dd}`;
      }
    }
    // YYYY/MM/DD
    const ymd = str.match(/^(\d{4})[\/\.](\d{1,2})[\/\.](\d{1,2})$/);
    if (ymd) {
      return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
    }
    // Try native Date parse for strings like "15 Aug 1995"
    const parsed = Date.parse(str);
    if (!Number.isNaN(parsed)) {
      const d = new Date(parsed);
      const yyyy = d.getUTCFullYear();
      const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(d.getUTCDate()).padStart(2, '0');
      if (yyyy >= 1900 && yyyy <= new Date().getUTCFullYear()) {
        return `${yyyy}-${mm}-${dd}`;
      }
    }
    return '';
  };

  app.post('/api/scan-id-document', aiLimiter, requireAuth, largePayloadParser, async (req, res) => {
    try {
      const { documentType, nationalIdType, frontImageBase64, backImageBase64 } = req.body || {};
      const frontImg = typeof frontImageBase64 === 'string' ? frontImageBase64.trim() : '';
      const backImg = typeof backImageBase64 === 'string' ? backImageBase64.trim() : '';

      if (!frontImg || !frontImg.startsWith('data:image/')) {
        return res.status(400).json({ success: false, error: 'A valid document image is required for scanning.' });
      }
      if (frontImg.length > 7_000_000 || backImg.length > 7_000_000) {
        return res.status(413).json({ success: false, error: 'Document image exceeds 5MB limit.' });
      }

      const userHintLabel =
        documentType === 'pan_card'
          ? 'PAN Card'
          : String(nationalIdType || 'National ID');

      if (!process.env.GROQ_API_KEY?.trim()) {
        return res.json({
          success: true,
          aiAvailable: false,
          isValidDocument: true,
          detectedCategory: documentType === 'pan_card' ? 'pan_card' : 'national_id',
          detectedNationalIdType: documentType === 'pan_card' ? undefined : (nationalIdType || 'Aadhaar Card'),
          detectedDocumentType: userHintLabel,
          extracted: { fullName: '', idNumber: '', dob: '' },
          confidenceScore: 0,
          notes: 'GROQ_API_KEY is not configured on the server. Please enter or confirm your document details manually.'
        });
      }

      const extractionPrompt = `You are a strict KYC visual document classifier and OCR extractor for an Indian automotive auction platform.
The user currently selected "${userHintLabel}" in the form, HOWEVER users sometimes upload a different ID card by mistake.
You MUST visually inspect the attached image(s) objectively and identify the ACTUAL document shown—do NOT assume it matches "${userHintLabel}".

Supported document types (pick the exact one shown in the image):
1. "PAN Card": Income Tax Department of India card, "Permanent Account Number", 10-character PAN (format AAAAA9999A). Extract the Cardholder's Name (NOT the Father's Name), PAN Number, and Date of Birth.
2. "Aadhaar Card": UIDAI / Government of India / "Aadhaar" / 12-digit Aadhaar number (e.g. "1234 5678 9012") / QR code. Extract Full Name, 12-digit Aadhaar Number, and Date of Birth.
3. "Voter ID": Election Commission of India / Elector's Photo Identity Card / EPIC number. Extract Elector's Full Name, EPIC Number, and Date of Birth if printed.
4. "Passport": Passport booklet / MRZ lines (P<...) / Passport Number. Extract Full Name (Given Name + Surname), Passport Number, and Date of Birth.
5. "Driving License": Union Driving Licence / Transport Department / DL Number / Vehicle classes (LMV, MCWG). Extract Holder's Name, DL Number, and Date of Birth.

Rules:
- Set "detectedDocumentType" strictly to one of: "PAN Card", "Aadhaar Card", "Voter ID", "Passport", or "Driving License".
- Extract "fullName", "idNumber", and "dob" (normalized to YYYY-MM-DD) belonging to the ACTUAL document visible in the image.
- If a field is completely illegible or absent, return "" for that field—never invent fake numbers or placeholder names.
- Set "isValidDocument" to false ONLY if the image is clearly not an identity card (e.g. blank, car, landscape, selfie, random object).

Return ONLY valid JSON:
{
  "isValidDocument": boolean,
  "detectedDocumentType": "PAN Card" | "Aadhaar Card" | "Voter ID" | "Passport" | "Driving License",
  "fullName": string,
  "idNumber": string,
  "dob": string,
  "confidenceScore": number,
  "notes": string
}`;

      const contentParts: any[] = [
        { type: 'text', text: extractionPrompt },
        { type: 'image_url', image_url: { url: frontImg } }
      ];
      if (backImg && backImg.startsWith('data:image/')) {
        contentParts.push({ type: 'image_url', image_url: { url: backImg } });
      }

      const canonicalizeDocType = (
        rawDetected: unknown,
        extractedId: string
      ): {
        category: 'pan_card' | 'national_id';
        nationalIdType?: 'Aadhaar Card' | 'Voter ID' | 'Passport' | 'Driving License';
        label: 'PAN Card' | 'Aadhaar Card' | 'Voter ID' | 'Passport' | 'Driving License';
      } => {
        const s = String(rawDetected || '').toLowerCase();
        if (s.includes('pan') || /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(extractedId.replace(/\s+/g, ''))) {
          return { category: 'pan_card', label: 'PAN Card' };
        }
        if (s.includes('aadhaar') || s.includes('aadhar') || s.includes('uidai')) {
          return { category: 'national_id', nationalIdType: 'Aadhaar Card', label: 'Aadhaar Card' };
        }
        if (s.includes('voter') || s.includes('epic')) {
          return { category: 'national_id', nationalIdType: 'Voter ID', label: 'Voter ID' };
        }
        if (s.includes('passport')) {
          return { category: 'national_id', nationalIdType: 'Passport', label: 'Passport' };
        }
        if (s.includes('driving') || s.includes('licence') || s.includes('license')) {
          return { category: 'national_id', nationalIdType: 'Driving License', label: 'Driving License' };
        }
        if (documentType === 'pan_card') {
          return { category: 'pan_card', label: 'PAN Card' };
        }
        const allowedNationalIds = ['Aadhaar Card', 'Voter ID', 'Passport', 'Driving License'] as const;
        const matchedHint = allowedNationalIds.find((t) => t === nationalIdType) || 'Aadhaar Card';
        return { category: 'national_id', nationalIdType: matchedHint, label: matchedHint };
      };

      try {
        const text = await callGroqAI({
          model: 'qwen/qwen3.8-27b',
          models: GROQ_VISION_MODELS,
          timeoutMs: 12000,
          temperature: 0.1,
          max_tokens: 700,
          response_format: { type: 'json_object' },
          messages: [{ role: 'user', content: contentParts }]
        });
        const clean = text
          .replace(/<think>[\s\S]*?<\/think>/gi, '')
          .replace(/```json/gi, '')
          .replace(/```/g, '')
          .trim();
        const parsed = JSON.parse(clean);

        const rawIdStr = String(parsed.idNumber || '').trim().toUpperCase();
        const canonical = canonicalizeDocType(parsed.detectedDocumentType, rawIdStr);

        let cleanIdNumber = rawIdStr;
        if (canonical.category === 'pan_card') {
          cleanIdNumber = rawIdStr.replace(/[^A-Z0-9]/g, '').slice(0, 10);
        }

        const normalizedDob = normalizeDobToIso(parsed.dob);
        const cleanName = String(parsed.fullName || '').trim();
        const confidence = Math.max(0, Math.min(100, Number(parsed.confidenceScore) || (cleanIdNumber || cleanName ? 90 : 50)));

        return res.json({
          success: true,
          aiAvailable: true,
          isValidDocument: parsed.isValidDocument !== false,
          detectedCategory: canonical.category,
          detectedNationalIdType: canonical.nationalIdType,
          detectedDocumentType: canonical.label,
          extracted: {
            fullName: cleanName,
            idNumber: cleanIdNumber,
            dob: normalizedDob
          },
          confidenceScore: confidence,
          notes: String(
            parsed.notes ||
              (cleanIdNumber || cleanName
                ? `Groq AI identified this as ${canonical.label} and extracted your details.`
                : `Detected ${canonical.label}. Please review and complete any missing details.`)
          )
        });
      } catch (scanErr: any) {
        console.warn('[Groq OCR] Scan failed, returning manual review fallback:', scanErr?.message || scanErr);
        return res.json({
          success: true,
          aiAvailable: false,
          isValidDocument: true,
          detectedCategory: documentType === 'pan_card' ? 'pan_card' : 'national_id',
          detectedNationalIdType: documentType === 'pan_card' ? undefined : (nationalIdType || 'Aadhaar Card'),
          detectedDocumentType: userHintLabel,
          extracted: { fullName: '', idNumber: '', dob: '' },
          confidenceScore: 0,
          notes: 'Automatic OCR could not read this photo clearly. Please review or enter the details below.'
        });
      }
    } catch (err: any) {
      console.error('ID scan API error:', err);
      res.status(500).json({ success: false, error: 'Document scan failed.' });
    }
  });

  app.post('/api/verify-id-document', aiLimiter, requireAuth, largePayloadParser, async (req, res) => {
    try {
      const { documentType, idNumber, fullName, imageBase64 } = req.body;

      if (imageBase64 && typeof imageBase64 === 'string' && imageBase64.length > 7_000_000) {
        return res.status(413).json({ success: false, error: "Document image exceeds 5MB limit." });
      }

      if (!imageBase64) {
        return res.json({
          success: true,
          validationStatus: 'passed',
          confidenceScore: 80,
          detectedDocumentType: documentType === 'pan_card' ? 'PAN Card' : 'National ID',
          notes: 'Document details recorded. Queued for admin team verification.'
        });
      }

      const prompt = `You are an expert identity document verification assistant for an automotive auction platform.
Expected Document Type: ${documentType === 'pan_card' ? 'PAN Card (Permanent Account Number)' : 'National ID Card (Aadhaar / Voter ID / Passport / Gov ID)'}
Claimed Full Name: "${String(fullName || '').slice(0, 80)}"
Claimed ID / PAN Number: "${String(idNumber || '').slice(0, 40)}"
Respond ONLY with valid JSON:
{
  "isDocumentReadable": boolean,
  "detectedDocumentType": string,
  "confidenceScore": number,
  "nameMatches": boolean,
  "idNumberMatches": boolean,
  "validationStatus": "passed" | "warning" | "failed",
  "notes": string
}`;

      if (!process.env.GROQ_API_KEY?.trim()) {
        return res.json({
          success: true,
          isDocumentReadable: true,
          detectedDocumentType: documentType === 'pan_card' ? 'PAN Card' : 'National ID Card',
          confidenceScore: 85,
          nameMatches: true,
          idNumberMatches: true,
          validationStatus: 'passed',
          notes: 'Document uploaded and queued for Admin/Staff review.'
        });
      }

      try {
        const text = await callGroqAI({
          model: 'openai/gpt-oss-20b',
          timeoutMs: 2500,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'user',
              content: `${prompt}\nDocument info: Type: ${documentType}, Name: ${String(fullName || '').slice(0, 80)}, ID: ${String(idNumber || '').slice(0, 40)}.`
            }
          ]
        });
        const clean = text.replace(/```json/g, '').replace(/```/g, '').trim();
        const parsed = JSON.parse(clean);
        return res.json({ success: true, ...parsed });
      } catch {
        return res.json({
          success: true,
          isDocumentReadable: true,
          detectedDocumentType: documentType === 'pan_card' ? 'PAN Card' : 'National ID Card',
          confidenceScore: 85,
          nameMatches: true,
          idNumberMatches: true,
          validationStatus: 'passed',
          notes: 'Document uploaded and queued for Admin/Staff review.'
        });
      }
    } catch (err: any) {
      console.error("ID verification API error:", err);
      res.status(500).json({ success: false, error: 'Document check failed.' });
    }
  });

  // ----------------------------------------------------
  // 5. Admin 2FA Email OTP (returns signed otpToken upon valid verification)
  // ----------------------------------------------------
  app.post('/api/admin/send-email-otp', sensitiveLimiter, requireRole(FINANCE_ROLES), async (req, res) => {
    try {
      const targetEmail = (req.authUser!.email || '').trim().toLowerCase();
      if (!targetEmail || !targetEmail.includes('@')) {
        return res.status(400).json({ success: false, message: "Authenticated admin email is required." });
      }

      if (!isEmailServiceConfigured()) {
        return res.status(503).json({
          success: false,
          message: "Email service not configured on the server (set RESEND_API_KEY or SMTP credentials)."
        });
      }

      const { purpose = 'admin_security_clearance' } = req.body;
      const code = generateSecureSixDigitOtp();

      await saveOtpChallenge({
        email: targetEmail,
        uid: req.authUser!.uid,
        purpose: `admin_${purpose}`,
        code
      });

      const emailRes = await sendSecurityOtpEmail({
        to: targetEmail,
        code,
        subject: 'Auksion Admin Security Clearance OTP',
        purposeLabel: `Admin Financial Authorization (${purpose})`,
        detailsLine: `Authorized Staff: @${req.authUser!.name}`
      });

      if (!emailRes.dispatched) {
        return res.status(502).json({ success: false, message: emailRes.error || "Failed to send admin OTP email." });
      }

      res.json({
        success: true,
        email: targetEmail,
        message: `Security authorization OTP dispatched to ${targetEmail}`,
        expiresInSeconds: 600
      });
    } catch (err: any) {
      console.error('Admin send-email-otp error:', err);
      res.status(500).json({ success: false, message: "Failed to dispatch email OTP" });
    }
  });

  app.post('/api/admin/verify-email-otp', sensitiveLimiter, requireRole(FINANCE_ROLES), async (req, res) => {
    try {
      const targetEmail = (req.authUser!.email || '').trim().toLowerCase();
      const { code, purpose = 'admin_security_clearance' } = req.body;

      const result = await verifyOtpChallenge({
        email: targetEmail,
        uid: req.authUser!.uid,
        purpose: `admin_${purpose}`,
        code: String(code || '')
      });

      if (result.valid) {
        const otpToken = signAdminOtpToken(req.authUser!.uid, String(purpose));
        return res.json({ success: true, verified: true, otpToken, message: "Security clearance granted." });
      }

      return res.status(400).json({
        success: false,
        verified: false,
        message: result.reason || "Invalid or expired OTP code."
      });
    } catch (err: any) {
      console.error('Admin verify-email-otp error:', err);
      res.status(500).json({ success: false, message: "Verification failed" });
    }
  });

  // ----------------------------------------------------
  // 6. Admin User Management, Roles, Wallet Adjustment & Resets
  // ----------------------------------------------------
  app.post('/api/admin/users/adjust-wallet', sensitiveLimiter, requireRole(FINANCE_ROLES), requireAdminOtp, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const { userId, mode, amount, reason = 'Admin adjustment' } = req.body;
      const numericAmount = Number(amount);
      if (!userId || !['credit', 'debit'].includes(mode) || !Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > 500000) {
        return res.status(400).json({ success: false, error: 'Valid userId, mode (credit|debit), and amount (₹1 to ₹5,00,000) are required.' });
      }

      const now = Date.now();
      const newBalance = await adminDb.runTransaction(async (tx) => {
        const uState = await readUserMergedInTx(tx, String(userId));
        if (!uState) throw new Error('User not found.');
        const cur = uState.merged.deposits;
        const next = mode === 'credit' ? cur + numericAmount : Math.max(0, cur - numericAmount);
        tx.set(uState.privRef, { deposits: next }, { merge: true });

        const txRef = adminDb.collection('transactions').doc();
        tx.set(txRef, {
          id: txRef.id,
          userId: String(userId),
          username: uState.merged.username || 'User',
          type: mode === 'credit' ? 'admin_credit' : 'admin_debit',
          amount: numericAmount,
          description: `Admin ${mode}: ${String(reason).slice(0, 200)}`,
          timestamp: now,
          status: 'success',
          balanceAfter: next
        });
        return next;
      });

      await writeAuditLog({
        action: `ADMIN_WALLET_${mode.toUpperCase()}`,
        actorUid: req.authUser!.uid,
        actorName: req.authUser!.name,
        targetCollection: 'user_private',
        targetId: String(userId),
        details: `${mode} ₹${numericAmount.toLocaleString()} (${String(reason).slice(0, 150)}) -> Balance: ₹${newBalance.toLocaleString()}`
      });

      invalidateUserBidCache(String(userId));
      res.json({ success: true, newBalance });
    } catch (err: any) {
      console.error('Admin adjust-wallet error:', err);
      res.status(500).json({ success: false, error: 'Failed to adjust wallet.' });
    }
  });

  app.post('/api/admin/users/adjust-company-wallet', sensitiveLimiter, requireRole(ADMIN_ONLY), requireAdminOtp, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const { balance } = req.body;
      const numericBal = Number(balance);
      if (!Number.isFinite(numericBal) || numericBal < 0 || numericBal > 100000000) {
        return res.status(400).json({ success: false, error: 'Valid non-negative balance (<= ₹10,00,00,000) required.' });
      }
      await adminDb.collection('settings').doc('company_wallet').set({ balance: numericBal }, { merge: true });
      await writeAuditLog({
        action: 'ADJUST_COMPANY_WALLET',
        actorUid: req.authUser!.uid,
        actorName: req.authUser!.name,
        targetCollection: 'settings',
        targetId: 'company_wallet',
        details: `Set Company Treasury wallet balance to ₹${numericBal.toLocaleString()}`
      });
      res.json({ success: true, balance: numericBal });
    } catch (err: any) {
      console.error('Admin adjust-company-wallet error:', err);
      res.status(500).json({ success: false, error: 'Failed updating company wallet.' });
    }
  });

  app.post('/api/admin/users/update-role', sensitiveLimiter, requireRole(ADMIN_ONLY), requireAdminOtp, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const { userId, role } = req.body;
      const validRoles = ['user', 'admin', 'finance', 'support', 'accountant', 'employee', 'staff', 'moderator', 'manager', 'supervisor'];
      if (!userId || !validRoles.includes(String(role))) {
        return res.status(400).json({ success: false, error: 'Valid userId and role required.' });
      }
      await adminDb.collection('users').doc(String(userId)).set({ role: String(role) }, { merge: true });
      await adminAuth.setCustomUserClaims(String(userId), {
        role: String(role),
        admin: String(role) === 'admin'
      });
      await adminAuth.revokeRefreshTokens(String(userId)).catch(() => {});

      await writeAuditLog({
        action: 'UPDATE_USER_ROLE',
        actorUid: req.authUser!.uid,
        actorName: req.authUser!.name,
        targetCollection: 'users',
        targetId: String(userId),
        details: `Updated role to ${String(role)} and revoked existing refresh tokens`
      });

      res.json({ success: true, userId, role });
    } catch (err: any) {
      console.error('Admin update-role error:', err);
      res.status(500).json({ success: false, error: 'Failed updating role.' });
    }
  });

  app.post('/api/admin/users/verify', sensitiveLimiter, requireRole(STAFF_ROLES), requireAdminOtp, async (req, res) => {
    try {
      const { userId, verificationId, decision, rejectionReason = '' } = req.body || {};
      if (!userId || !['approve', 'reject'].includes(decision)) {
        return res.status(400).json({ success: false, error: 'Valid userId and decision (approve|reject) required.' });
      }

      const now = Date.now();
      const userUpdates = decision === 'approve'
        ? { isVerified: true, verificationStatus: 'verified' }
        : { isVerified: false, verificationStatus: 'rejected', verificationRejectionReason: String(rejectionReason || '') };
      const verifUpdates = {
        status: decision === 'approve' ? 'verified' : 'rejected',
        reviewedBy: req.authUser!.name,
        reviewedAt: now,
        ...(decision === 'reject' ? { rejectionReason: String(rejectionReason || '') } : {})
      };

      const dbAvailable = await checkAdminDbAvailable();
      if (dbAvailable) {
        await adminDb.collection('users').doc(String(userId)).set(userUpdates, { merge: true });
        if (verificationId) {
          await adminDb.collection('verifications').doc(String(verificationId)).set(verifUpdates, { merge: true });
        }
      } else {
        const callerToken = req.authUser?.token || '';
        if (!callerToken) {
          return res.status(503).json({
            success: false,
            code: 'ADMIN_SDK_UNCONFIGURED',
            error: 'Server Firebase Admin SDK is unavailable and caller token is missing.'
          });
        }
        const userPatchRes = await patchFirestoreDocViaRest('users', String(userId), userUpdates, callerToken);
        if (!userPatchRes.ok) {
          return res.status(userPatchRes.status === 403 ? 403 : 503).json({
            success: false,
            error: 'Could not update user verification status in Firestore. Ensure Admin privileges are synced.'
          });
        }
        if (verificationId) {
          const verifPatchRes = await patchFirestoreDocViaRest('verifications', String(verificationId), verifUpdates, callerToken);
          if (!verifPatchRes.ok) {
            return res.status(verifPatchRes.status === 403 ? 403 : 503).json({
              success: false,
              error: 'User status updated, but verification record could not be updated.'
            });
          }
        }
      }

      if (dbAvailable) {
        await writeUserNotification(String(userId), {
          type: decision === 'approve' ? 'verification_approved' : 'verification_rejected',
          title: decision === 'approve' ? 'Account Verified' : 'ID Verification Rejected',
          message:
            decision === 'approve'
              ? 'Your identity document has been verified. You can now bid and list vehicles.'
              : `Your verification request was rejected: ${String(rejectionReason || 'Please upload clearer ID details.')}`,
          createdAt: now,
          link: 'profile',
          severity: decision === 'approve' ? 'success' : 'error',
        });
      }

      await writeAuditLog({
        action: decision === 'approve' ? 'APPROVE_KYC' : 'REJECT_KYC',
        actorUid: req.authUser!.uid,
        actorName: req.authUser!.name,
        targetCollection: 'users',
        targetId: String(userId),
        details: `${decision.toUpperCase()} KYC verification${rejectionReason ? `: ${rejectionReason}` : ''}`
      });

      res.json({ success: true, userId, ...userUpdates });
    } catch (err: any) {
      console.error('Admin verify user error:', err);
      res.status(500).json({ success: false, error: 'Failed verifying user.' });
    }
  });

  app.post('/api/admin/users/suspend', sensitiveLimiter, requireRole(STAFF_ROLES), requireAdminOtp, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const { userId, suspensionStatus, suspensionReason = '', suspensionUntil } = req.body;
      if (!userId || !['none', 'temporary', 'permanent'].includes(String(suspensionStatus))) {
        return res.status(400).json({ success: false, error: 'Valid userId and suspensionStatus required.' });
      }

      const payload: Record<string, any> = {
        suspensionStatus,
        suspensionReason,
        ...(suspensionUntil ? { suspensionUntil: Number(suspensionUntil) } : {})
      };
      if (suspensionStatus === 'none') {
        payload.suspensionReason = '';
        payload.suspensionUntil = null;
      }

      await adminDb.collection('user_private').doc(String(userId)).set(payload, { merge: true });
      // Clean any legacy public suspensionStatus copy if present
      await adminDb.collection('users').doc(String(userId)).update({
        suspensionStatus: FieldValue.delete(),
        suspensionReason: FieldValue.delete(),
        suspensionUntil: FieldValue.delete()
      }).catch(() => {});

      if (suspensionStatus !== 'none') {
        await adminAuth.revokeRefreshTokens(String(userId)).catch(() => {});
      }

      await writeAuditLog({
        action: suspensionStatus === 'none' ? 'UNSUSPEND_USER' : 'SUSPEND_USER',
        actorUid: req.authUser!.uid,
        actorName: req.authUser!.name,
        targetCollection: 'user_private',
        targetId: String(userId),
        details: `Set suspensionStatus=${suspensionStatus}${suspensionReason ? ` (${suspensionReason})` : ''}`
      });

      res.json({ success: true, userId, ...payload });
    } catch (err: any) {
      console.error('Admin suspend user error:', err);
      res.status(500).json({ success: false, error: 'Failed updating suspension status.' });
    }
  });

  app.post('/api/admin/users/set-stock-access', sensitiveLimiter, requireRole(STAFF_ROLES), requireAdminOtp, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const { userId, enabled } = req.body;
      if (!userId) return res.status(400).json({ success: false, error: 'userId required.' });
      await adminDb.collection('users').doc(String(userId)).set({
        hasStockInsightsAccess: Boolean(enabled),
        ...(enabled ? { stockInsightsUnlockedAt: Date.now() } : {})
      }, { merge: true });

      await writeAuditLog({
        action: 'SET_STOCK_ACCESS',
        actorUid: req.authUser!.uid,
        actorName: req.authUser!.name,
        targetCollection: 'users',
        targetId: String(userId),
        details: `Set hasStockInsightsAccess=${Boolean(enabled)}`
      });

      res.json({ success: true, userId, hasStockInsightsAccess: Boolean(enabled) });
    } catch (err: any) {
      console.error('Admin set-stock-access error:', err);
      res.status(500).json({ success: false, error: 'Failed updating Stock Insights access.' });
    }
  });

  // Public pre-check used by the sign-up form: rejects disposable mailboxes and domains that cannot receive mail.
  const checkEmailLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: 'Too many checks. Please wait a minute and try again.' }
  });
  app.post('/api/auth/check-email', checkEmailLimiter, async (req, res) => {
    try {
      const email = String(req.body?.email || '').trim().toLowerCase();
      if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ success: false, allowed: false, error: 'Please enter a valid email address.' });
      }
      if (isDisposableEmail(email)) {
        return res.json({ success: true, allowed: false, code: 'EMAIL_NOT_ALLOWED', error: DISPOSABLE_EMAIL_MESSAGE });
      }
      const canReceive = await domainCanReceiveMail(getEmailDomain(email));
      if (!canReceive) {
        return res.json({
          success: true,
          allowed: false,
          code: 'EMAIL_DOMAIN_INVALID',
          error: 'This email domain cannot receive mail. Please check the address or use another email.'
        });
      }
      return res.json({ success: true, allowed: true });
    } catch (err) {
      // Fail open: the server still blocks disposable mailboxes on every signed-in request.
      return res.json({ success: true, allowed: true });
    }
  });

  // Admin tool: find (dry run) or remove existing accounts that use disposable email addresses.
  app.post('/api/admin/purge-disposable-users', sensitiveLimiter, requireRole(ADMIN_ONLY), requireAdminOtp, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const dryRun = req.body?.dryRun !== false;
      const bootstrap = getBootstrapAdminEmails();
      const found: Array<{ uid: string; email: string }> = [];
      let pageToken: string | undefined = undefined;
      let scanned = 0;
      do {
        const page: any = await adminAuth.listUsers(1000, pageToken);
        for (const u of page.users) {
          scanned++;
          const em = String(u.email || '').toLowerCase();
          if (em && isDisposableEmail(em) && !bootstrap.has(em) && !u.disabled) {
            found.push({ uid: u.uid, email: em });
          }
        }
        pageToken = page.pageToken;
      } while (pageToken);

      let removed = 0;
      if (!dryRun) {
        const now = Date.now();
        for (const f of found) {
          try {
            await adminDb.collection('user_private').doc(f.uid).set({
              isDeleted: true, deletedAt: now, isRevoked: true, sessionRevokedAt: now
            }, { merge: true });
            await adminDb.collection('users').doc(f.uid).set({ isDeleted: true, deletedAt: now }, { merge: true }).catch(() => {});
            try { await adminAuth.revokeRefreshTokens(f.uid); } catch {}
            await adminAuth.updateUser(f.uid, { disabled: true });
            removed++;
          } catch (e) {
            console.warn('purge-disposable-users: failed for', f.uid, e);
          }
        }
        await writeAuditLog({
          action: 'PURGE_DISPOSABLE_USERS',
          actorUid: req.authUser!.uid,
          actorName: req.authUser!.name,
          targetCollection: 'users',
          targetId: 'bulk',
          details: `Disabled ${removed} accounts using disposable email domains (scanned ${scanned}).`
        });
      }
      res.json({ success: true, dryRun, scanned, found: found.length, removed, accounts: found.slice(0, 100) });
    } catch (err: any) {
      console.error('purge-disposable-users error:', err);
      res.status(500).json({ success: false, error: 'Failed to scan or remove disposable-email accounts.' });
    }
  });

  app.post('/api/admin/delete-user-account', sensitiveLimiter, requireRole(ADMIN_ONLY), requireAdminOtp, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const { userId, appealId } = req.body;
      if (!userId) return res.status(400).json({ success: false, error: "userId required" });

      const now = Date.now();
      const flags = {
        isDeleted: true,
        deletedAt: now,
        isRevoked: true,
        sessionRevokedAt: now
      };
      await adminDb.collection('user_private').doc(String(userId)).set(flags, { merge: true });
      // Mark the public profile as deleted too, so every list/search agrees and hides the account.
      await adminDb.collection('users').doc(String(userId)).set({
        isDeleted: true,
        deletedAt: now
      }, { merge: true }).catch(() => {});

      try {
        await adminAuth.revokeRefreshTokens(String(userId));
      } catch {}
      // Disable the Firebase login itself so the person cannot sign in again with the same email.
      try {
        await adminAuth.updateUser(String(userId), { disabled: true });
      } catch (disableErr) {
        console.warn('Admin delete-user-account: could not disable auth user', disableErr);
      }

      if (appealId) {
        await adminDb.collection('appeals').doc(String(appealId)).set({
          status: 'deleted',
          reviewedBy: req.authUser!.name,
          reviewedAt: now
        }, { merge: true });
      }

      await writeAuditLog({
        action: 'DELETE_USER_ACCOUNT',
        actorUid: req.authUser!.uid,
        actorName: req.authUser!.name,
        targetCollection: 'user_private',
        targetId: String(userId),
        details: `Soft-deleted user ${userId} and revoked Firebase refresh tokens`
      });

      res.json({ success: true, message: `User ${userId} deleted and sessions revoked.` });
    } catch (err: any) {
      console.error('Admin delete-user-account error:', err);
      res.status(500).json({ success: false, error: 'Failed to delete user account.' });
    }
  });

  app.post('/api/admin/reset-platform-data', sensitiveLimiter, requireRole(ADMIN_ONLY), requireAdminOtp, async (req, res) => {
    try {
      if (process.env.NODE_ENV === 'production') {
        return res.status(403).json({
          success: false,
          message: 'Platform reset is permanently disabled in production environments.'
        });
      }
      const { confirmText } = req.body || {};
      if (confirmText !== 'RESET PLATFORM DATA') {
        return res.status(400).json({
          success: false,
          message: 'Typed confirmation phrase "RESET PLATFORM DATA" is required.'
        });
      }
      if (!(await requireAdminSdk(res))) return;

      // Never wipe financial ledgers (transactions, bids) — non-financial scratch queues only (B13)
      const collectionsToClear = ['tickets', 'appeals', 'ai_chats', 'notifications'];
      for (const colName of collectionsToClear) {
        const snap = await adminDb.collection(colName).limit(400).get();
        const batch = adminDb.batch();
        snap.docs.forEach(d => batch.delete(d.ref));
        if (!snap.empty) await batch.commit();
      }
      serverState.ai_chats = {};
      serverState.support_tickets = {};
      serverState.appeals = {};
      persistLocalState();

      await writeAuditLog({
        action: 'RESET_PLATFORM_DATA',
        actorUid: req.authUser!.uid,
        actorName: req.authUser!.name,
        targetCollection: 'system',
        targetId: 'non_financial_queues',
        details: 'Cleared non-financial scratch collections (tickets, appeals, ai_chats, notifications); preserved financial ledgers.'
      });

      res.json({ success: true, message: "Non-financial support queues cleared by administrator (financial ledgers preserved)." });
    } catch (err: any) {
      console.error('Admin reset-platform-data error:', err);
      res.status(500).json({ success: false, message: "Failed to reset platform data" });
    }
  });

  // One-time / idempotent admin migration moving legacy private PII/wallet/suspension/geo fields from users/{uid} -> user_private/{uid}
  const PRIVATE_USER_FIELDS = [
    'panNumber',
    'nationalIdNumber',
    'idDocumentType',
    'phoneNumber',
    'phoneVerified',
    'phoneVerifiedAt',
    'telegramUsername',
    'telegramUserId',
    'telegramVerified',
    'telegramVerifiedAt',
    'email',
    'deposits',
    'suspensionStatus',
    'suspensionReason',
    'suspensionUntil',
    'isRevoked',
    'sessionRevokedAt',
    'isDeleted',
    'deletedAt',
    'totalCommissionPaid',
    'createdCountry',
    'createdState',
    'createdDistrict'
  ] as const;

  const USER_PRIVATE_PRIVILEGED_FIELDS = [
    'role',
    'isVerified',
    'verificationStatus',
    'hasStockInsightsAccess',
    'stockInsightsUnlockedAt'
  ] as const;

  async function cleanupUserPrivatePrivilegedFields(): Promise<{ scanned: number; cleanedDocs: number; removedFields: number }> {
    let scanned = 0;
    let cleanedDocs = 0;
    let removedFields = 0;
    if (!(await checkAdminDbAvailable())) {
      return { scanned, cleanedDocs, removedFields };
    }
    const privSnap = await adminDb.collection('user_private').get();
    for (let i = 0; i < privSnap.docs.length; i += 400) {
      const chunk = privSnap.docs.slice(i, i + 400);
      const batch = adminDb.batch();
      let ops = 0;
      for (const docSnap of chunk) {
        scanned++;
        const data = docSnap.data() || {};
        const delMap: Record<string, FirebaseFirestore.FieldValue> = {};
        let docFieldCount = 0;
        for (const key of USER_PRIVATE_PRIVILEGED_FIELDS) {
          if (Object.prototype.hasOwnProperty.call(data, key)) {
            delMap[key] = FieldValue.delete();
            docFieldCount++;
          }
        }
        if (docFieldCount > 0) {
          batch.update(docSnap.ref, delMap);
          ops++;
          cleanedDocs++;
          removedFields += docFieldCount;
        }
      }
      if (ops > 0) {
        await batch.commit();
      }
    }
    if (cleanedDocs > 0) {
      console.warn(`[SecurityCleanup] Removed ${removedFields} privileged override key(s) from ${cleanedDocs} user_private document(s).`);
    }
    return { scanned, cleanedDocs, removedFields };
  }

  app.post('/api/admin/migrate-user-private', sensitiveLimiter, requireRole(ADMIN_ONLY), requireAdminOtp, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;

      const usersSnap = await adminDb.collection('users').get();
      let scannedUsers = 0;
      let migratedUsers = 0;
      let privateDocsUpdated = 0;
      let publicDocsCleaned = 0;
      let fieldsDeletedCount = 0;
      let skippedAlreadyClean = 0;
      let preservedExistingDeposits = 0;
      let batchesCommitted = 0;

      let batch = adminDb.batch();
      let batchOps = 0;
      const MAX_BATCH_OPS = 400;

      const flushBatchIfFull = async (force = false) => {
        if (batchOps > 0 && (force || batchOps >= MAX_BATCH_OPS)) {
          await batch.commit();
          batchesCommitted++;
          batch = adminDb.batch();
          batchOps = 0;
        }
      };

      // Fetch corresponding user_private docs in chunks of 400 to avoid overwriting existing deposits
      for (let i = 0; i < usersSnap.docs.length; i += 400) {
        const chunkDocs = usersSnap.docs.slice(i, i + 400);
        const privRefs = chunkDocs.map(d => adminDb.collection('user_private').doc(d.id));
        const privSnaps = privRefs.length > 0 ? await adminDb.getAll(...privRefs) : [];

        for (let idx = 0; idx < chunkDocs.length; idx++) {
          const userDoc = chunkDocs[idx];
          const pubData = userDoc.data() || {};
          const privSnap = privSnaps[idx];
          const existingPriv = privSnap?.exists ? (privSnap.data() || {}) : {};
          scannedUsers++;

          const toCopy: Record<string, any> = {};
          const toDelete: Record<string, FirebaseFirestore.FieldValue> = {};
          let userFieldsToDelete = 0;

          for (const field of PRIVATE_USER_FIELDS) {
            if (Object.prototype.hasOwnProperty.call(pubData, field)) {
              toDelete[field] = FieldValue.delete();
              userFieldsToDelete++;

              if (pubData[field] !== undefined) {
                if (field === 'deposits' && existingPriv.deposits !== undefined) {
                  // NEVER overwrite existing authoritative deposits in user_private
                  preservedExistingDeposits++;
                } else if (existingPriv[field] === undefined) {
                  toCopy[field] = pubData[field];
                }
              }
            }
          }

          if (userFieldsToDelete === 0) {
            skippedAlreadyClean++;
            continue;
          }

          // Reserve room for up to 2 write operations so batch stays <= 400 ops
          if (batchOps + 2 > MAX_BATCH_OPS) {
            await flushBatchIfFull(true);
          }

          if (Object.keys(toCopy).length > 0) {
            batch.set(adminDb.collection('user_private').doc(userDoc.id), toCopy, { merge: true });
            batchOps++;
            privateDocsUpdated++;
          }

          batch.update(userDoc.ref, toDelete);
          batchOps++;
          publicDocsCleaned++;
          fieldsDeletedCount += userFieldsToDelete;
          migratedUsers++;

          if (batchOps >= MAX_BATCH_OPS) {
            await flushBatchIfFull(true);
          }
        }
      }

      await flushBatchIfFull(true);

      // Also scrub any poisoned role/isVerified/verificationStatus/hasStockInsightsAccess keys in user_private
      const privCleanup = await cleanupUserPrivatePrivilegedFields();

      await writeAuditLog({
        action: 'MIGRATE_USER_PRIVATE',
        actorUid: req.authUser!.uid,
        actorName: req.authUser!.name,
        targetCollection: 'user_private',
        targetId: 'batch_migration',
        details: `Scanned ${scannedUsers}, migrated ${migratedUsers}, privateUpdated=${privateDocsUpdated}, publicCleaned=${publicDocsCleaned}, fieldsDeleted=${fieldsDeletedCount}, batches=${batchesCommitted}, privPoisonedCleaned=${privCleanup.cleanedDocs}`
      });

      res.json({
        success: true,
        scannedUsers,
        migratedUsers,
        privateDocsUpdated,
        publicDocsCleaned,
        fieldsDeletedCount,
        preservedExistingDeposits,
        skippedAlreadyClean,
        batchesCommitted,
        privatePrivilegedCleanup: privCleanup
      });
    } catch (err: any) {
      console.error('[MigrateUserPrivate] Error:', err);
      res.status(500).json({ success: false, error: 'Failed migrating private user fields.' });
    }
  });

  // ----------------------------------------------------
  // 7. Groq AI Customer Support, Vehicle Concierge & Tickets
  // ----------------------------------------------------
  async function callGroqAgent(messages: Array<{ role: string; content: string }>) {
    const systemPrompt = `You are Auksion AI Assistant, a fast, knowledgeable, and empathetic support specialist for Auksion (India's digital vehicle auction & marketplace platform).
1. Explain live bidding, upcoming pre-bids, direct buy ("Sell Without Auction"), INR Wallet (deposit-only virtual credits via CT Account used exclusively for bidding and platform services routed to CT Collection), View Stock Insights (₹1,999), VIP Boosters, and KYC verification.
2. Solve minor platform questions step-by-step directly.
3. ACCOUNT DELETION APPEAL PROTOCOL:
   - If the user wants to delete their account: first ask for the reason ("deleteAppeal": { "stage": "need_reason", "reason": "" }).
   - Once they provide the reason, summarize it and ask for confirmation ("deleteAppeal": { "stage": "ready_to_submit", "reason": "..." }).
   - Upon explicit confirmation, set "deleteAppeal": { "stage": "confirmed", "reason": "..." }.
4. AUTONOMOUS AI VEHICLE LISTING CONCIERGE:
   - ONLY activate if the user explicitly asks to sell, list, auction, or post a vehicle.
   - Guide through steps: upload_photos -> confirm_specs -> select_mode -> set_price -> set_schedule -> ready_to_publish.
5. Append a JSON block between [AISTUDIO_STATUS] and [/AISTUDIO_STATUS]:
[AISTUDIO_STATUS]
{
  "status": "resolved" | "in_progress" | "escalated",
  "summary": "1-sentence summary",
  "suggestTicket": boolean,
  "ticketCategory": "payment" | "verification" | "bidding" | "listing" | "technical" | "account" | "other",
  "ticketSubject": "Brief subject",
  "ticketDescription": "Concise description",
  "deleteAppeal": null,
  "vehicleListing": null
}
[/AISTUDIO_STATUS]`;

    return callGroqAI({
      model: 'openai/gpt-oss-120b',
      messages: [
        { role: 'system', content: systemPrompt },
        ...messages.slice(-14).map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '').slice(0, 4000) }))
      ],
      temperature: 0.3,
      max_tokens: 1200
    });
  }

  function parseGroqResponse(rawText: string) {
    const match = rawText.match(/\[AISTUDIO_STATUS\]([\s\S]*?)\[\/AISTUDIO_STATUS\]/);
    const cleanText = rawText.replace(/\[AISTUDIO_STATUS\][\s\S]*?\[\/AISTUDIO_STATUS\]/, '').trim();
    let meta: any = { status: 'in_progress', summary: cleanText.slice(0, 100), suggestTicket: false, deleteAppeal: undefined, vehicleListing: undefined };
    if (match?.[1]) {
      try { meta = JSON.parse(match[1].trim()); } catch {}
    }
    return { cleanText, meta };
  }

  // Authenticated AI Support Chat with strict per-user session scoping and payload caps (B8, B9)
  app.post('/api/ai/chat', aiLimiter, requireAuth, async (req, res) => {
    try {
      const uid = req.authUser!.uid;
      const { messages, sessionId: requestedSessionId, startNew } = req.body;
      if (!messages || !Array.isArray(messages) || messages.length === 0) {
        return res.status(400).json({ success: false, error: "Messages array required." });
      }

      // Cap incoming conversation length and message size
      const boundedMessages = messages.slice(-20).map((m: any) => ({
        role: m?.role === 'assistant' ? 'assistant' : 'user',
        content: String(m?.content || '').slice(0, 2000),
        timestamp: typeof m?.timestamp === 'number' ? m.timestamp : Date.now()
      }));

      // Reject untrusted or cross-user sessionId; mint server-scoped ID tied strictly to uid
      let activeSessionId = `ai_${uid}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      if (!startNew && typeof requestedSessionId === 'string' && requestedSessionId.startsWith(`ai_${uid}_`) && /^[a-zA-Z0-9_-]{8,80}$/.test(requestedSessionId)) {
        const existingLocal = serverState.ai_chats[requestedSessionId];
        if (!existingLocal || existingLocal.userId === uid) {
          if (await checkAdminDbAvailable()) {
            const snap = await adminDb.collection('ai_chats').doc(requestedSessionId).get();
            if (!snap.exists || snap.data()?.userId === uid) {
              activeSessionId = requestedSessionId;
            }
          } else {
            activeSessionId = requestedSessionId;
          }
        }
      }

      const rawAiResponse = await callGroqAgent(boundedMessages);
      const { cleanText, meta } = parseGroqResponse(rawAiResponse);
      const nowTime = Date.now();

      const updatedMessages = [
        ...boundedMessages.map((m, idx) => ({
          id: `msg_${nowTime}_${idx}`,
          role: m.role,
          content: m.content,
          timestamp: m.timestamp
        })),
        {
          id: `msg_ai_${nowTime}`,
          role: 'assistant',
          content: cleanText,
          timestamp: nowTime,
          statusTag: meta.status,
          ticketSuggested: meta.suggestTicket
        }
      ];

      const sessionDoc = {
        id: activeSessionId,
        sessionId: activeSessionId,
        userId: uid,
        userEmail: req.authUser!.email || '',
        username: req.authUser!.name,
        isGuest: false,
        messages: updatedMessages,
        status: meta.suggestTicket ? 'escalated' : (meta.status || 'in_progress'),
        resolutionStatus: meta.suggestTicket ? 'escalated' : (meta.status || 'in_progress'),
        summary: meta.summary || cleanText.slice(0, 120),
        lastMessage: cleanText.slice(0, 150),
        updatedAt: nowTime,
        createdAt: serverState.ai_chats[activeSessionId]?.createdAt || nowTime
      };

      await upsertDocDual('ai_chats', activeSessionId, sessionDoc, serverState.ai_chats);

      res.json({
        success: true,
        reply: cleanText,
        status: meta.status,
        summary: meta.summary,
        suggestTicket: meta.suggestTicket,
        ticketDetails: meta,
        deleteAppeal: meta.deleteAppeal,
        vehicleListing: meta.vehicleListing,
        sessionId: activeSessionId
      });
    } catch (err: any) {
      console.error("Groq AI Chat API Error:", err);
      res.status(500).json({ success: false, error: "Failed to communicate with AI Agent." });
    }
  });

  app.get('/api/ai/sessions', requireRole(STAFF_ROLES), async (_req, res) => {
    try {
      const list = await readCollectionMerged('ai_chats', serverState.ai_chats);
      list.sort((a: any, b: any) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
      res.json({ success: true, sessions: list });
    } catch (err: any) {
      console.error('Fetch AI sessions error:', err);
      res.status(500).json({ success: false, error: 'Failed to load AI sessions.' });
    }
  });

  app.post('/api/ai/update-session', requireRole(STAFF_ROLES), async (req, res) => {
    try {
      const { sessionId, status, resolutionStatus, adminNotes, ticketId } = req.body;
      if (!sessionId) return res.status(400).json({ success: false, error: "sessionId required." });

      const patch: Record<string, any> = { updatedAt: Date.now() };
      if (status || resolutionStatus) {
        patch.status = resolutionStatus || status;
        patch.resolutionStatus = resolutionStatus || status;
      }
      if (adminNotes !== undefined) patch.adminNotes = adminNotes;
      if (ticketId) patch.ticketId = ticketId;

      await upsertDocDual('ai_chats', String(sessionId), patch, serverState.ai_chats);
      res.json({ success: true, session: serverState.ai_chats[sessionId] || { id: sessionId, ...patch } });
    } catch (err: any) {
      console.error('Update AI session error:', err);
      res.status(500).json({ success: false, error: 'Failed to update AI session.' });
    }
  });

  app.post('/api/ai/submit-deletion-appeal', requireAuth, async (req, res) => {
    try {
      const uid = req.authUser!.uid;
      const { sessionId, reason } = req.body;
      const appealId = `appeal_del_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const appealDoc = {
        id: appealId,
        type: 'account_deletion',
        userId: uid,
        username: req.authUser!.name,
        email: req.authUser!.email || '',
        reason: String(reason || 'User requested account deletion via AI Support').slice(0, 1000),
        status: 'pending',
        source: 'ai_support_agent',
        sessionId: sessionId || null,
        createdAt: Date.now(),
        reviewedBy: null
      };

      await upsertDocDual('appeals', appealId, appealDoc, serverState.appeals);

      if (await checkAdminDbAvailable()) {
        await notifyStaffUsers({
          type: 'account_deletion_appeal',
          title: 'New Account Deletion Appeal',
          message: `@${appealDoc.username} (${appealDoc.email}) submitted an account deletion request.`,
          createdAt: Date.now(),
          link: 'admin',
          actorId: uid,
          actorUsername: appealDoc.username,
          appealId,
          severity: 'warning',
        });
      }

      if (sessionId && String(sessionId).startsWith(`ai_${uid}_`)) {
        await upsertDocDual('ai_chats', String(sessionId), {
          status: 'appeal_submitted',
          deletionAppeal: { id: appealId, reason: appealDoc.reason, status: 'pending', submittedAt: Date.now() },
          updatedAt: Date.now()
        }, serverState.ai_chats);
      }

      res.json({ success: true, appealId, appeal: appealDoc });
    } catch (err: any) {
      console.error('Submit deletion appeal error:', err);
      res.status(500).json({ success: false, error: 'Failed to submit deletion appeal.' });
    }
  });

  app.get('/api/ai/deletion-appeals', requireRole(STAFF_ROLES), async (_req, res) => {
    try {
      const list = (await readCollectionMerged('appeals', serverState.appeals))
        .filter((a: any) => a.type === 'account_deletion')
        .sort((a: any, b: any) => (b.createdAt || 0) - (a.createdAt || 0));
      res.json({ success: true, count: list.length, appeals: list });
    } catch (err: any) {
      console.error('Fetch deletion appeals error:', err);
      res.status(500).json({ success: false, error: 'Failed to load deletion appeals.' });
    }
  });

  app.post('/api/ai/create-ticket', requireAuth, async (req, res) => {
    try {
      const uid = req.authUser!.uid;
      const { sessionId, category, subject, description } = req.body;
      // Always generate ticketId on server to prevent client overwrite of arbitrary docs (B8)
      const ticketId = `tkt_ai_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const alphaNum = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let ticketNumber = '';
      for (let i = 0; i < 8; i++) {
        ticketNumber += alphaNum[crypto.randomInt(0, alphaNum.length)];
      }
      const ticket = {
        id: ticketId,
        ticketNumber,
        ticketType: 'raised_ticket',
        userId: uid,
        username: req.authUser!.name,
        userEmail: req.authUser!.email || '',
        category: String(category || 'ai_escalation').slice(0, 60),
        subject: String(subject || 'Escalated from AI Agent').slice(0, 200),
        description: String(description || 'Support ticket escalated via AI Assistant.').slice(0, 4000),
        status: 'open',
        source: 'ai_agent',
        aiSessionId: (sessionId && String(sessionId).startsWith(`ai_${uid}_`)) ? String(sessionId) : null,
        createdAt: Date.now()
      };

      serverState.support_tickets[ticketId] = ticket;
      persistLocalState();
      if (await checkAdminDbAvailable()) {
        await adminDb.collection('tickets').doc(ticketId).create(ticket);
      }
      if (ticket.aiSessionId) {
        await upsertDocDual('ai_chats', ticket.aiSessionId, { status: 'ticket_created', ticketId, updatedAt: Date.now() }, serverState.ai_chats);
      }

      res.json({ success: true, ticketId, ticket });
    } catch (err: any) {
      console.error('AI create ticket error:', err);
      res.status(500).json({ success: false, error: 'Failed to create support ticket.' });
    }
  });

  app.get('/api/tickets/user', requireAuth, async (req, res) => {
    try {
      const uid = req.authUser!.uid;
      const email = req.authUser!.email;
      const allTickets = await readCollectionMerged('tickets', serverState.support_tickets);
      const matched = allTickets
        .filter((t: any) => t.userId === uid || (email && t.userEmail?.toLowerCase() === email))
        .sort((a: any, b: any) => (b.createdAt || 0) - (a.createdAt || 0));
      res.json({ success: true, tickets: matched });
    } catch (err: any) {
      console.error('Fetch user tickets error:', err);
      res.status(500).json({ success: false, error: 'Failed to fetch user tickets.' });
    }
  });

  app.get('/api/tickets/all', requireRole(STAFF_ROLES), async (_req, res) => {
    try {
      const allTickets = await readCollectionMerged('tickets', serverState.support_tickets);
      allTickets.sort((a: any, b: any) => (b.createdAt || 0) - (a.createdAt || 0));
      res.json({ success: true, tickets: allTickets });
    } catch (err: any) {
      console.error('Fetch all tickets error:', err);
      res.status(500).json({ success: false, error: 'Failed to fetch tickets.' });
    }
  });

  app.post('/api/ai/analyze-vehicle', aiLimiter, requireAuth, largePayloadParser, async (req, res) => {
    try {
      const { base64Data, mimeType, description } = req.body;
      let analysisResult: any = null;

      if (base64Data) {
        try {
          const imgHash = crypto.createHash('sha256').update(String(base64Data).slice(0, 200000)).digest('hex');
          analysisResult = await runDeduplicatedVisionTask(`concierge:${imgHash}`, async () => {
            const text = await callGroqAI({
              model: 'qwen/qwen3.8-27b',
              models: GROQ_VISION_MODELS,
              max_tokens: 450,
              response_format: { type: 'json_object' },
              messages: [
                {
                  role: 'user',
                  content: [
                    {
                      type: 'text',
                      text: `Identify vehicle photo specs. Return strictly JSON: { "make": string, "model": string, "year": number, "color": string, "bodyType": string, "fuelType": string, "transmission": string, "engine": string, "condition": string }`
                    },
                    {
                      type: 'image_url',
                      image_url: { url: `data:${mimeType || 'image/jpeg'};base64,${base64Data}` }
                    }
                  ]
                }
              ]
            });
            return JSON.parse(text.replace(/```json/gi, '').replace(/```/g, '').trim());
          });
        } catch {}
      }

      if (!analysisResult && description) {
        try {
          const text = await callGroqAI({
            model: 'openai/gpt-oss-120b',
            response_format: { type: 'json_object' },
            messages: [{
              role: 'user',
              content: `Extract vehicle specs from: "${String(description).slice(0, 500)}". Return JSON with make, model, year (number), color, bodyType, fuelType, transmission, engine, condition.`
            }]
          });
          analysisResult = JSON.parse(text.replace(/```json/g, '').replace(/```/g, '').trim());
        } catch {}
      }

      if (!analysisResult) {
        const fb = getFallbackCarSpecs(description || 'Honda', 'City');
        analysisResult = {
          make: "Honda",
          model: "City",
          year: new Date().getFullYear() - 2,
          color: "Platinum White",
          bodyType: "Sedan",
          fuelType: fb.fuelType,
          transmission: "Manual",
          engine: fb.engine,
          condition: "Pre-Owned (Standard Inspection)"
        };
      }

      res.json({ success: true, specs: analysisResult });
    } catch (err: any) {
      console.error('AI analyze vehicle error:', err);
      res.status(500).json({ success: false, error: 'Failed to analyze vehicle.' });
    }
  });

  app.post('/api/ai/publish-vehicle', aiLimiter, requireAuth, largePayloadParser, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const username = req.authUser!.name;
      const { draft, sessionId } = req.body;
      if (!draft || typeof draft !== 'object') {
        return res.status(400).json({ success: false, error: "Draft specifications required." });
      }

      // Always generate unique server-controlled vehicleId (A3)
      const vehicleId = `veh_ai_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      let assignedStockNumber = draft.stockNumber
        ? String(draft.stockNumber).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20)
        : Math.floor(100000000 + Math.random() * 899999999).toString();

      // Prevent duplicate stockNumber collisions
      const existingStockSnap = await adminDb
        .collection('vehicles')
        .where('stockNumber', '==', assignedStockNumber)
        .limit(1)
        .get();
      if (!existingStockSnap.empty) {
        assignedStockNumber = Math.floor(100000000 + Math.random() * 899999999).toString();
      }

      // Validate images array bounds & offload any base64 payloads to Firebase Storage so Firestore doc stays << 1 MB
      let safeImages: string[] = [
        'https://images.unsplash.com/photo-1541899481282-d53bffe3c35d?auto=format&fit=crop&q=80&w=1200'
      ];
      if (Array.isArray(draft.images) && draft.images.length > 0) {
        if (draft.images.length > 10) {
          return res.status(400).json({ success: false, error: 'Maximum of 10 vehicle images allowed.' });
        }

        const resolvedUrls: string[] = [];
        let bucket: ReturnType<typeof adminStorage.bucket> | null = null;

        for (let idx = 0; idx < draft.images.length; idx++) {
          const rawImg = draft.images[idx];
          if (typeof rawImg !== 'string' || !rawImg.trim()) continue;
          const img = rawImg.trim();

          if (/^https:\/\/[^\s]+$/i.test(img)) {
            if (img.length > 4096) {
              return res.status(400).json({ success: false, error: 'Image URL exceeds maximum length.' });
            }
            resolvedUrls.push(img);
            continue;
          }

          const dataMatch = img.match(/^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i);
          if (!dataMatch) {
            return res.status(400).json({
              success: false,
              error: 'Images must be valid Firebase Storage / HTTPS URLs or supported image uploads (JPEG, PNG, WebP, GIF).'
            });
          }

          const mime = dataMatch[1].toLowerCase();
          const b64 = dataMatch[2].replace(/\s+/g, '');
          const imgBuf = Buffer.from(b64, 'base64');
          if (imgBuf.length === 0 || imgBuf.length > 5 * 1024 * 1024) {
            return res.status(400).json({ success: false, error: 'Each uploaded image must be <= 5MB.' });
          }

          try {
            if (!bucket) bucket = adminStorage.bucket();
            const ext = mime.split('/')[1].replace('jpeg', 'jpg');
            const objectPath = `vehicles/${uid}/${vehicleId}/photo_${idx}_${crypto.randomBytes(4).toString('hex')}.${ext}`;
            const dlToken = crypto.randomUUID();
            const file = bucket.file(objectPath);
            await file.save(imgBuf, {
              resumable: false,
              contentType: mime,
              metadata: {
                metadata: { firebaseStorageDownloadTokens: dlToken }
              }
            });
            resolvedUrls.push(
              `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(objectPath)}?alt=media&token=${dlToken}`
            );
          } catch (uploadErr: any) {
            console.error('[AI Publish] Storage upload failed:', uploadErr?.message || uploadErr);
            return res.status(502).json({
              success: false,
              error: 'Failed to upload vehicle photo to Firebase Storage. Please retry upload so listing stays within Firestore 1MB limit.'
            });
          }
        }

        if (resolvedUrls.length > 0) {
          safeImages = resolvedUrls;
        }
      }

      const isStaff = STAFF_ROLES.includes(req.authUser!.role);
      const parsedPrice = Math.max(1000, Math.round(Number(draft.price) || 250000));
      const isAuction = draft.sellingMode !== 'direct';
      const now = Date.now();

      let startTimeValue = now;
      let endTimeValue = now + 7 * 24 * 60 * 60 * 1000;
      let scheduledStatus = isAuction ? 'Live Auction' : 'Direct Sale';

      if (draft.scheduleType === 'scheduled' && draft.scheduledTime) {
        const scheduledTimeMs = new Date(draft.scheduledTime).getTime();
        if (!isNaN(scheduledTimeMs) && scheduledTimeMs > now) {
          startTimeValue = scheduledTimeMs;
          endTimeValue = scheduledTimeMs + 7 * 24 * 60 * 60 * 1000;
          scheduledStatus = 'Upcoming';
        }
      }

      const initialStatus = isStaff ? scheduledStatus : 'Pending Review';
      const initialHasStartedLive = isStaff ? initialStatus !== 'Upcoming' : false;

      const newVehicle = {
        id: vehicleId,
        stockNumber: assignedStockNumber,
        year: Number(draft.year) || new Date().getFullYear(),
        make: String(draft.make || 'Custom Vehicle').slice(0, 60),
        model: String(draft.model || 'Standard Edition').slice(0, 60),
        color: String(draft.color || 'Silver').slice(0, 40),
        bodyType: String(draft.bodyType || 'Sedan').slice(0, 40),
        vin: `IN${Date.now().toString().slice(-8)}IND`,
        odometer: 25000,
        primaryDamage: 'Normal Wear',
        estRetailValue: Math.round(parsedPrice * 1.15),
        currentBid: parsedPrice,
        startingPrice: parsedPrice,
        ...(isAuction ? { buyNowPrice: Math.round(parsedPrice * 1.4) } : { directPrice: parsedPrice }),
        location: 'Mumbai, Maharashtra, India',
        imageSeed: Math.floor(Math.random() * 500),
        images: safeImages,
        coverImageIndex: 0,
        status: initialStatus,
        hasStartedLive: initialHasStartedLive,
        isConcluded: false,
        listingType: isAuction ? 'auction' : 'direct',
        startTime: startTimeValue,
        endTime: endTimeValue,
        listedAt: now,
        expiresAt: endTimeValue,
        isBlacklisted: false,
        liveBidDuration: 0,
        watchCount: 0,
        views: 1,
        interestedCount: 0,
        hasKeys: true,
        engine: String(draft.engine || '1.5L Turbo / Dual VVT-i').slice(0, 80),
        transmission: String(draft.transmission || 'Automatic').slice(0, 40),
        drive: 'FWD',
        fuelType: String(draft.fuelType || 'Petrol').slice(0, 40),
        condition: String(draft.condition || 'Pre-Owned (Auksion Certified)').slice(0, 80),
        description: `Auksion Verified Listing posted via AI Concierge. ${draft.year || ''} ${draft.make || ''} ${draft.model || ''}.`.slice(0, 400),
        ownerId: uid,
        ownerUsername: username,
        ownerName: req.authUser!.userDoc?.fullName || username,
        listingFee: 0,
        boostOption: 'none',
        upcomingBids: [],
        liveParticipants: []
      };

      await adminDb.collection('vehicles').doc(vehicleId).create(newVehicle);
      upsertActiveVehicleInMap(vehicleId, newVehicle);
      await adminDb.collection('stock').doc(assignedStockNumber).set({
        id: assignedStockNumber,
        stockNumber: assignedStockNumber,
        vehicleId,
        year: newVehicle.year,
        make: newVehicle.make,
        model: newVehicle.model,
        vin: newVehicle.vin,
        color: newVehicle.color,
        listingType: newVehicle.listingType,
        status: newVehicle.status,
        startingPrice: newVehicle.startingPrice,
        currentBid: newVehicle.currentBid,
        ownerId: uid,
        ownerUsername: username,
        ownerName: newVehicle.ownerName,
        ownerEmail: '',
        ownerPhone: '',
        listedAt: now,
        startTime: startTimeValue,
        endTime: endTimeValue
      }, { merge: true });

      await writeUserNotification(uid, {
        type: 'vehicle_listed',
        title: initialStatus === 'Pending Review' ? 'Vehicle Submitted for Review' : 'Vehicle Listed',
        message: initialStatus === 'Pending Review'
          ? `Your ${newVehicle.year} ${newVehicle.make} ${newVehicle.model} (Stock #${assignedStockNumber}) was submitted for admin review.`
          : `Your ${newVehicle.year} ${newVehicle.make} ${newVehicle.model} is active (Stock #${assignedStockNumber}).`,
        createdAt: now,
        link: `vehicle_${vehicleId}`,
        vehicleId,
        vehicleTitle: `${newVehicle.year} ${newVehicle.make} ${newVehicle.model}`.trim(),
        severity: 'success',
      });

      if (sessionId && String(sessionId).startsWith(`ai_${uid}_`)) {
        await upsertDocDual('ai_chats', String(sessionId), { status: 'resolved', updatedAt: now }, serverState.ai_chats);
      }

      res.json({ success: true, vehicle: newVehicle, stockNumber: assignedStockNumber, vehicleId });
    } catch (err: any) {
      console.error('AI publish vehicle error:', err);
      res.status(500).json({ success: false, error: "Failed to publish vehicle." });
    }
  });

  // ----------------------------------------------------
  // 8. Sessions & Device Intelligence (Authenticated + Firestore Persisted)
  // ----------------------------------------------------
  function parseClientDevice(req: express.Request) {
    const forwarded = req.headers['x-forwarded-for'];
    let ip = req.ip || '0.0.0.0';
    if (typeof forwarded === 'string' && forwarded.trim()) {
      ip = forwarded.split(',')[0].trim();
    } else if (Array.isArray(forwarded) && forwarded[0]) {
      ip = forwarded[0].trim();
    }
    ip = ip.replace('::ffff:', '');

    const ua = (req.headers['user-agent'] || '').toLowerCase();
    let browser = 'Chrome (Desktop)';
    let os = 'Windows';
    let device = 'Desktop';

    if (ua.includes('iphone') || ua.includes('ipad')) {
      device = 'Mobile (Apple)';
      os = 'iOS';
      browser = ua.includes('crios') ? 'Chrome iOS' : 'Safari Mobile';
    } else if (ua.includes('android')) {
      device = 'Mobile (Android)';
      os = 'Android';
      browser = ua.includes('chrome') ? 'Chrome Mobile' : 'Android Browser';
    } else if (ua.includes('macintosh') || ua.includes('mac os')) {
      device = 'Desktop (Mac)';
      os = 'macOS';
      browser = ua.includes('chrome') ? 'Chrome (macOS)' : 'Safari (macOS)';
    } else if (ua.includes('windows')) {
      device = 'Desktop (PC)';
      os = 'Windows';
      browser = ua.includes('edg') ? 'Edge (Windows)' : ua.includes('firefox') ? 'Firefox (Windows)' : 'Chrome (Windows)';
    } else if (ua.includes('linux')) {
      device = 'Desktop (Linux)';
      os = 'Linux';
      browser = ua.includes('chrome') ? 'Chrome (Linux)' : 'Firefox (Linux)';
    }

    return { ip, browser, os, device };
  }

  app.post('/api/sessions/device-login', requireAuth, async (req, res) => {
    try {
      const uid = req.authUser!.uid;
      const username = req.authUser!.name;
      const email = req.authUser!.email;
      const role = req.authUser!.role || 'user';
      const now = Date.now();
      const { ip, browser, os, device } = parseClientDevice(req);
      const rawDeviceId = String(req.body?.deviceId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
      const deviceId = rawDeviceId || `dev_${Buffer.from(`${browser}|${os}`).toString('base64url').slice(0, 24)}`;
      const timezone = typeof req.body?.timezone === 'string' ? req.body.timezone : '';
      const geo = await resolveClientGeo(req, ip, timezone);

      let existing = serverState.sessions[uid] || {};
      const dbAvailable = await checkAdminDbAvailable();
      if (dbAvailable) {
        try {
          const snap = await adminDb.collection('sessions').doc(uid).get();
          if (snap.exists) existing = { ...existing, ...(snap.data() || {}) };
        } catch {
          // Ignore fallback read error
        }
      }

      const devicesMap: Record<string, any> = {
        ...(existing.devicesMap && typeof existing.devicesMap === 'object' ? existing.devicesMap : {})
      };
      devicesMap[deviceId] = {
        deviceId,
        device,
        browser,
        os,
        ip,
        country: geo.country || '',
        state: geo.state || '',
        loginTime: now,
        lastActiveAt: now,
        isActive: true,
        loggedOutAt: null
      };

      const timeline: any[] = Array.isArray(existing.deviceTimeline) ? [...existing.deviceTimeline] : [];
      timeline.push({
        timestamp: now,
        event: 'device_login',
        deviceId,
        ip,
        browser,
        device,
        os,
        status: 'active',
        details: `Logged in on ${browser} (${os})`
      });

      await upsertDocDual('sessions', uid, {
        id: `sess_${uid}`,
        userId: uid,
        username,
        email,
        role,
        currentIp: ip,
        currentBrowser: browser,
        device,
        os,
        isOnline: true,
        lastActiveAt: now,
        loginTime: existing.loginTime || now,
        status: 'active',
        devicesMap,
        deviceTimeline: timeline.slice(-50)
      }, serverState.sessions);

      res.json({ success: true, deviceId });
    } catch (err: any) {
      console.error('Device login session error:', err);
      res.status(500).json({ success: false, error: 'Failed to register device login.' });
    }
  });

  app.post('/api/sessions/heartbeat', requireAuth, async (req, res) => {
    try {
      const uid = req.authUser!.uid;
      const username = req.authUser!.name;
      const email = req.authUser!.email;
      const role = req.authUser!.role || 'user';
      const now = Date.now();
      const { ip, browser, os, device } = parseClientDevice(req);
      const rawDeviceId = String(req.body?.deviceId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
      const deviceId = rawDeviceId || `dev_${Buffer.from(`${browser}|${os}`).toString('base64url').slice(0, 24)}`;
      const timezone = typeof req.body?.timezone === 'string' ? req.body.timezone : '';

      let existing = serverState.sessions[uid] || {};
      const dbAvailable = await checkAdminDbAvailable();
      if (dbAvailable && !serverState.sessions[uid]) {
        try {
          const snap = await adminDb.collection('sessions').doc(uid).get();
          if (snap.exists) existing = snap.data() || {};
        } catch {
          // Ignore fallback read error
        }
      }

      const revokedAt = serverState.revokedUserIds[uid] || req.authUser!.userDoc?.sessionRevokedAt || 0;
      const isRevoked = Boolean(req.authUser!.userDoc?.isRevoked) || (revokedAt > (existing.loginTime || now));

      if (isRevoked) {
        return res.json({
          success: false,
          revoked: true,
          message: 'Active session has been force-terminated by the administrator.'
        });
      }

      const devicesMap: Record<string, any> = {
        ...(existing.devicesMap && typeof existing.devicesMap === 'object' ? existing.devicesMap : {})
      };
      const existingDevice = devicesMap[deviceId];
      if (existingDevice && existingDevice.isActive === false && (existingDevice.loggedOutAt || 0) > 0) {
        return res.json({
          success: false,
          deviceLoggedOut: true,
          message: 'This device session has been signed out.'
        });
      }

      const prevIps: string[] = Array.isArray(existing.ipHistory) ? existing.ipHistory : [];
      const prevBrowsers: string[] = Array.isArray(existing.browserHistory) ? existing.browserHistory : [];
      const timeline: any[] = Array.isArray(existing.deviceTimeline) ? [...existing.deviceTimeline] : [];

      if (timeline.length === 0) {
        timeline.push({
          timestamp: req.authUser!.userDoc?.createdAt || now,
          event: 'signup',
          ip,
          browser,
          device,
          os,
          status: 'active',
          details: 'Session registered with initial device profile'
        });
      } else if (existing.currentBrowser && existing.currentBrowser !== browser) {
        timeline.push({
          timestamp: now,
          event: 'browser_switch',
          ip,
          browser,
          device,
          os,
          status: 'active',
          details: `Multi-browser switch: logged in on ${browser} (previous: ${existing.currentBrowser})`
        });
      } else if (existing.currentIp && existing.currentIp !== ip) {
        timeline.push({
          timestamp: now,
          event: 'ip_switch',
          ip,
          browser,
          device,
          os,
          status: 'active',
          details: `Network transition: IP changed from ${existing.currentIp} to ${ip}`
        });
      }

      let geoCountry = existingDevice?.country || '';
      let geoState = existingDevice?.state || '';
      if (!geoCountry && !geoState) {
        const geo = await resolveClientGeo(req, ip, timezone);
        geoCountry = geo.country;
        geoState = geo.state;
      }

      devicesMap[deviceId] = {
        deviceId,
        device,
        browser,
        os,
        ip,
        country: geoCountry,
        state: geoState,
        loginTime: existingDevice?.loginTime || existing.loginTime || now,
        lastActiveAt: now,
        isActive: true,
        loggedOutAt: null
      };

      const ipHistory = Array.from(new Set([ip, ...prevIps]));
      const browserHistory = Array.from(new Set([browser, ...prevBrowsers]));

      const sessionObj = {
        id: `sess_${uid}`,
        userId: uid,
        username,
        email,
        role,
        currentIp: ip,
        ipHistory,
        previousIps: ipHistory.filter(h => h !== ip),
        currentBrowser: browser,
        browserHistory,
        previousBrowsers: browserHistory.filter(b => b !== browser),
        distinctBrowsers: browserHistory,
        distinctBrowsersCount: browserHistory.length,
        deviceTimeline: timeline.slice(-50),
        devicesMap,
        device,
        os,
        isOnline: true,
        lastActiveAt: now,
        loginTime: existing.loginTime || now,
        status: 'active'
      };

      await upsertDocDual('sessions', uid, sessionObj, serverState.sessions);
      res.json({ success: true, userId: uid, deviceId, isOnline: true, currentIp: ip, currentBrowser: browser });
    } catch (err: any) {
      console.error('Session heartbeat error:', err);
      res.status(500).json({ success: false, error: 'Failed to update session heartbeat.' });
    }
  });

  app.get('/api/sessions/my-devices', requireAuth, async (req, res) => {
    try {
      const uid = req.authUser!.uid;
      const currentDeviceId = String(req.query.deviceId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);

      let sessionDoc = serverState.sessions[uid] || null;
      const dbAvailable = await checkAdminDbAvailable();
      if (dbAvailable) {
        try {
          const snap = await adminDb.collection('sessions').doc(uid).get();
          if (snap.exists) sessionDoc = { ...(sessionDoc || {}), ...(snap.data() || {}) };
        } catch {
          // Ignore Admin DB read fallback
        }
      }

      const rawMap = sessionDoc?.devicesMap && typeof sessionDoc.devicesMap === 'object' ? sessionDoc.devicesMap : {};
      let activeDevices = Object.values(rawMap).filter((d: any) => d && d.isActive !== false);

      // If no per-device entry has been recorded yet in this fresh session, record only the caller's actual current session
      if (activeDevices.length === 0 && currentDeviceId) {
        const now = Date.now();
        const { ip, browser, os, device } = parseClientDevice(req);
        const geo = await resolveClientGeo(req, ip);
        const currentEntry = {
          deviceId: currentDeviceId,
          device,
          browser,
          os,
          ip,
          country: geo.country || '',
          state: geo.state || '',
          loginTime: sessionDoc?.loginTime || now,
          lastActiveAt: now,
          isActive: true,
          loggedOutAt: null
        };
        const updatedMap = { ...(rawMap || {}), [currentDeviceId]: currentEntry };
        await upsertDocDual('sessions', uid, {
          id: `sess_${uid}`,
          userId: uid,
          username: req.authUser!.name,
          email: req.authUser!.email,
          role: req.authUser!.role || 'user',
          devicesMap: updatedMap,
          lastActiveAt: now,
          isOnline: true,
          status: 'active'
        }, serverState.sessions);
        activeDevices = [currentEntry];
      }

      const formatted = activeDevices
        .map((d: any) => ({
          deviceId: d.deviceId,
          device: d.device || 'Desktop',
          browser: d.browser || 'Web Browser',
          os: d.os || 'Unknown OS',
          ip: d.ip || '',
          loginTime: d.loginTime || d.lastActiveAt || Date.now(),
          lastActiveAt: d.lastActiveAt || Date.now(),
          isCurrent: Boolean(currentDeviceId && d.deviceId === currentDeviceId)
        }))
        .sort((a: any, b: any) => {
          if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
          return (b.lastActiveAt || 0) - (a.lastActiveAt || 0);
        });

      res.json({ success: true, devices: formatted });
    } catch (err: any) {
      console.error('Load login devices error:', err);
      res.status(500).json({ success: false, error: 'Failed to load login devices.' });
    }
  });

  app.post('/api/sessions/my-devices/logout', requireAuth, async (req, res) => {
    try {
      const uid = req.authUser!.uid;
      const targetDeviceId = String(req.body?.deviceId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
      if (!targetDeviceId) {
        return res.status(400).json({ success: false, error: 'deviceId is required.' });
      }

      let sessionDoc = serverState.sessions[uid] || {};
      const dbAvailable = await checkAdminDbAvailable();
      if (dbAvailable) {
        try {
          const snap = await adminDb.collection('sessions').doc(uid).get();
          if (snap.exists) sessionDoc = { ...sessionDoc, ...(snap.data() || {}) };
        } catch {
          // Ignore Admin DB read fallback
        }
      }

      const now = Date.now();
      const devicesMap: Record<string, any> = {
        ...(sessionDoc.devicesMap && typeof sessionDoc.devicesMap === 'object' ? sessionDoc.devicesMap : {})
      };
      const existingDev = devicesMap[targetDeviceId];
      if (!existingDev) {
        return res.status(404).json({ success: false, error: 'Device session not found.' });
      }

      devicesMap[targetDeviceId] = {
        ...existingDev,
        isActive: false,
        loggedOutAt: now
      };

      const timeline: any[] = Array.isArray(sessionDoc.deviceTimeline) ? [...sessionDoc.deviceTimeline] : [];
      timeline.push({
        timestamp: now,
        event: 'device_logout',
        deviceId: targetDeviceId,
        ip: existingDev.ip || '',
        browser: existingDev.browser || '',
        device: existingDev.device || '',
        os: existingDev.os || '',
        status: 'logged_out',
        details: `User logged out device (${existingDev.browser || 'Browser'} on ${existingDev.os || 'OS'})`
      });

      await upsertDocDual('sessions', uid, {
        devicesMap,
        deviceTimeline: timeline.slice(-50)
      }, serverState.sessions);

      res.json({ success: true, loggedOutDeviceId: targetDeviceId });
    } catch (err: any) {
      console.error('Logout device error:', err);
      res.status(500).json({ success: false, error: 'Failed to log out device.' });
    }
  });

  app.get('/api/sessions', requireRole(STAFF_ROLES), async (_req, res) => {
    try {
      const sessionsList = await readCollectionMerged('sessions', serverState.sessions);
      const now = Date.now();
      const ipCounts: Record<string, string[]> = {};
      sessionsList.forEach((s: any) => {
        if (s.currentIp) {
          if (!ipCounts[s.currentIp]) ipCounts[s.currentIp] = [];
          ipCounts[s.currentIp].push(s.username);
        }
      });

      const enriched = sessionsList.map((s: any) => {
        const isRevoked = s.status === 'revoked';
        const isOnline = !isRevoked && (now - (s.lastActiveAt || 0) < 300000);
        const collisionUsers = ipCounts[s.currentIp] || [];
        const hasCollision = collisionUsers.length > 1;
        const distinctBrowsers = s.distinctBrowsers || Array.from(new Set([s.currentBrowser, ...(s.previousBrowsers || [])].filter(Boolean)));

        return {
          ...s,
          isOnline,
          distinctBrowsers,
          distinctBrowsersCount: distinctBrowsers.length,
          ipCollisionWarning: hasCollision,
          collidingAccounts: hasCollision ? collisionUsers.filter((u: string) => u !== s.username) : []
        };
      });

      enriched.sort((a: any, b: any) => (a.isOnline === b.isOnline ? (b.lastActiveAt || 0) - (a.lastActiveAt || 0) : a.isOnline ? -1 : 1));

      res.json({
        success: true,
        totalAccounts: enriched.length,
        onlineAccounts: enriched.filter((s: any) => s.isOnline && s.status !== 'revoked').length,
        offlineAccounts: enriched.filter((s: any) => !s.isOnline && s.status !== 'revoked').length,
        ipCollisionAccounts: enriched.filter((s: any) => s.ipCollisionWarning).length,
        terminatedAccounts: enriched.filter((s: any) => s.status === 'revoked').length,
        ipChangedAccounts: enriched.filter((s: any) => s.previousIps && s.previousIps.length > 0).length,
        sessions: enriched
      });
    } catch (err: any) {
      console.error('Fetch sessions error:', err);
      res.status(500).json({ success: false, error: 'Failed to load sessions.' });
    }
  });

  app.post('/api/sessions/revoke', sensitiveLimiter, requireRole(STAFF_ROLES), requireAdminOtp, async (req, res) => {
    try {
      const { userId } = req.body;
      if (!userId) return res.status(400).json({ error: 'userId required' });
      const now = Date.now();
      serverState.revokedUserIds[String(userId)] = now;

      const existing = serverState.sessions[String(userId)] || { userId: String(userId), deviceTimeline: [] };
      const timeline = [...(existing.deviceTimeline || []), {
        timestamp: now,
        event: 'revocation',
        ip: existing.currentIp || 'N/A',
        browser: existing.currentBrowser || 'Active Session',
        device: existing.device || 'Device',
        os: existing.os || 'OS',
        status: 'revoked',
        details: `Session force-terminated by ${req.authUser!.name}`
      }];

      await upsertDocDual('sessions', String(userId), { status: 'revoked', isOnline: false, deviceTimeline: timeline }, serverState.sessions);
      if (await checkAdminDbAvailable()) {
        await Promise.all([
          adminDb.collection('user_private').doc(String(userId)).set({ isRevoked: true, sessionRevokedAt: now }, { merge: true }),
          adminDb.collection('users').doc(String(userId)).update({
            isOnline: false,
            isRevoked: FieldValue.delete(),
            sessionRevokedAt: FieldValue.delete()
          }).catch(() => {})
        ]);
        await adminAuth.revokeRefreshTokens(String(userId)).catch(() => {});
      }

      res.json({ success: true, message: `Active sessions force-terminated for user ${userId}` });
    } catch (err: any) {
      console.error('Revoke session error:', err);
      res.status(500).json({ success: false, error: 'Failed to revoke session.' });
    }
  });

  app.post('/api/sessions/reinstate', sensitiveLimiter, requireRole(STAFF_ROLES), requireAdminOtp, async (req, res) => {
    try {
      const { userId } = req.body;
      if (!userId) return res.status(400).json({ error: 'userId required' });
      delete serverState.revokedUserIds[String(userId)];

      await upsertDocDual('sessions', String(userId), { status: 'active', loginTime: Date.now() }, serverState.sessions);
      if (await checkAdminDbAvailable()) {
        await Promise.all([
          adminDb.collection('user_private').doc(String(userId)).set({ isRevoked: false, sessionRevokedAt: null }, { merge: true }),
          adminDb.collection('users').doc(String(userId)).update({
            isRevoked: FieldValue.delete(),
            sessionRevokedAt: FieldValue.delete()
          }).catch(() => {})
        ]);
      }
      res.json({ success: true, message: `Session reinstated for user ${userId}` });
    } catch (err: any) {
      console.error('Reinstate session error:', err);
      res.status(500).json({ success: false, error: 'Failed to reinstate session.' });
    }
  });

  app.post('/api/sessions/revoke-all', sensitiveLimiter, requireRole(ADMIN_ONLY), requireAdminOtp, async (req, res) => {
    try {
      const callerUid = req.authUser!.uid;
      const now = Date.now();
      const allSessions = await readCollectionMerged('sessions', serverState.sessions);
      for (const s of allSessions) {
        const uid = s.userId || s.id;
        if (uid && uid !== callerUid) {
          serverState.revokedUserIds[uid] = now;
          await upsertDocDual('sessions', uid, { status: 'revoked', isOnline: false }, serverState.sessions);
          if (await checkAdminDbAvailable()) {
            await Promise.all([
              adminDb.collection('user_private').doc(uid).set({ isRevoked: true, sessionRevokedAt: now }, { merge: true }).catch(() => {}),
              adminDb.collection('users').doc(uid).update({
                isOnline: false,
                isRevoked: FieldValue.delete(),
                sessionRevokedAt: FieldValue.delete()
              }).catch(() => {})
            ]);
            await adminAuth.revokeRefreshTokens(uid).catch(() => {});
          }
        }
      }
      res.json({ success: true, message: 'All non-admin sessions terminated globally.' });
    } catch (err: any) {
      console.error('Revoke-all sessions error:', err);
      res.status(500).json({ success: false, error: 'Failed to terminate sessions.' });
    }
  });

  // ----------------------------------------------------
  // 9. Admin AI Brain Executive Intel & Content CMS Banners
  // ----------------------------------------------------
  function initializeSeedBanners() {
    if (serverState.hasInitializedBanners) return;
    serverState.hasInitializedBanners = true;
    if (Object.keys(serverState.content_banners).length === 0) {
      const carouselId = 'banner_ai_supercar_carousel';
      serverState.content_banners[carouselId] = {
        id: carouselId,
        title: 'Auksion Premier Live Auctions & Supercar Drop',
        subtitle: 'Bid on authenticated luxury supercars, verified salvage exotics, and daily drivers with real-time transparent bidding.',
        imageUrl: 'https://images.unsplash.com/photo-1617814076367-b759c7d7e738?auto=format&fit=crop&w=1600&q=80',
        targetUrl: '/auctions',
        position: 'hero',
        isActive: true,
        isCarousel: true,
        createdAt: Date.now() - 3600000,
        badge: '🔥 LIVE AUCTIONS DAILY',
        ctaText: 'Explore Live Auctions →',
        slides: [
          {
            id: 'slide_1',
            title: 'Auksion Premier Live Auctions',
            subtitle: 'Bid on authenticated luxury supercars, verified salvage exotics, and daily drivers with real-time transparent bidding.',
            imageUrl: 'https://images.unsplash.com/photo-1617814076367-b759c7d7e738?auto=format&fit=crop&w=1600&q=80',
            targetUrl: '/auctions',
            badge: '🔥 LIVE AUCTIONS DAILY',
            ctaText: 'Explore Live Auctions →'
          },
          {
            id: 'slide_2',
            title: 'Zero Seller Listing Fees This Weekend',
            subtitle: 'List your sports car or trade vehicle with instant RC verification and verified buyer reach.',
            imageUrl: 'https://images.unsplash.com/photo-1503376780353-7e6692767b70?auto=format&fit=crop&w=1600&q=80',
            targetUrl: '/sell',
            badge: '⚡ SPECIAL PROMOTION',
            ctaText: 'List Your Vehicle Free →'
          },
          {
            id: 'slide_3',
            title: 'Unlock Stock Insights Analytics',
            subtitle: 'Gain algorithmic valuation predictions and inventory tracking before placing your bids.',
            imageUrl: 'https://images.unsplash.com/photo-1542282088-72c9c27ed0cd?auto=format&fit=crop&w=1600&q=80',
            targetUrl: '/wallet',
            badge: '🧠 AI STOCK INTEL',
            ctaText: 'Unlock Analytics Intel →'
          }
        ]
      };
    }
    persistLocalState();
  }
  initializeSeedBanners();

  function stripPrivilegedPrivateKeys(privDoc: Record<string, any> | undefined): Record<string, any> {
    if (!privDoc) return {};
    const {
      role: _privRole,
      isVerified: _privIsVerified,
      verificationStatus: _privVerificationStatus,
      hasStockInsightsAccess: _privHasStockInsightsAccess,
      stockInsightsUnlockedAt: _privStockInsightsUnlockedAt,
      ...safePrivData
    } = privDoc;
    return safePrivData;
  }

  async function readMergedUsersForAdmin(callerIdToken?: string) {
    const [pubUsers, privUsers] = await Promise.all([
      readCollectionMerged('users', undefined, callerIdToken),
      readCollectionMerged('user_private', undefined, callerIdToken)
    ]);
    const privMap = new Map(privUsers.map((p: any) => [p.id, stripPrivilegedPrivateKeys(p)]));
    const mergedMap = new Map<string, any>();
    for (const u of pubUsers) {
      mergedMap.set(u.id, {
        ...(serverState.users[u.id] || {}),
        ...u,
        ...(privMap.get(u.id) || {})
      });
    }
    // Include any users only present in serverState.users or user_private
    for (const p of privUsers) {
      if (!mergedMap.has(p.id)) {
        mergedMap.set(p.id, { ...(serverState.users[p.id] || {}), ...stripPrivilegedPrivateKeys(p) });
      }
    }
    return Array.from(mergedMap.values());
  }

  app.get('/api/admin/ai-brain/data-summary', requireRole(STAFF_ROLES), async (req, res) => {
    try {
      const token = req.authUser?.token;
      const [usersList, vehiclesList, txList, sessionsList, ticketsList, appealsList, verificationsList] = await Promise.all([
        readMergedUsersForAdmin(token),
        readCollectionMerged('vehicles', undefined, token),
        readCollectionMerged('transactions', undefined, token),
        readCollectionMerged('sessions', serverState.sessions, token),
        readCollectionMerged('tickets', serverState.support_tickets, token),
        readCollectionMerged('appeals', serverState.appeals, token),
        readCollectionMerged('verifications', undefined, token)
      ]);

      const verificationAnalytics = buildVerificationAnalytics(
        verificationsList,
        usersList,
        getConfiguredBotUsername()
      );

      const totalDepositsVolume = txList
        .filter((t: any) => (String(t.type || '').startsWith('deposit') || t.type === 'admin_credit') && t.status !== 'failed')
        .reduce((sum: number, t: any) => sum + (Number(t.amount) || 0), 0);
      const ctCollectionVolume = txList
        .filter((t: any) => t.channel === 'ct_collection' && t.status !== 'failed')
        .reduce((sum: number, t: any) => sum + (Number(t.amount) || 0), 0);
      const totalVirtualCirculation = usersList.reduce((sum: number, u: any) => sum + (Number(u.deposits) || 0), 0);
      const stockInsightsRevenue = usersList.filter((u: any) => u.hasStockInsightsAccess).length * 1999;

      res.json({
        success: true,
        metrics: {
          users: {
            total: usersList.length,
            online: sessionsList.filter((s: any) => s.isOnline && s.status !== 'revoked').length,
            verified: usersList.filter((u: any) => u.isVerified).length,
            admins: usersList.filter((u: any) => u.role === 'admin').length,
            ipChangedCount: sessionsList.filter((s: any) => s.previousIps && s.previousIps.length > 0).length
          },
          financial: {
            totalDepositsVolume,
            ctCollectionVolume,
            totalVirtualCirculation,
            stockInsightsRevenue,
            ctAccountConfigured: true
          },
          vehicles: {
            total: vehiclesList.length,
            live: vehiclesList.filter((v: any) => v.status === 'Live Auction').length,
            upcoming: vehiclesList.filter((v: any) => v.status === 'Upcoming').length,
            directSale: vehiclesList.filter((v: any) => v.status === 'Direct Sale').length,
            sold: vehiclesList.filter((v: any) => v.status === 'Sold').length,
            restricted: vehiclesList.filter((v: any) => v.isRestricted).length
          },
          moderation: {
            openTickets: ticketsList.filter((t: any) => t.status === 'open').length,
            pendingAppeals: appealsList.filter((a: any) => a.status === 'pending').length,
            pendingVerifications: verificationAnalytics.pendingRequests
          },
          verifications: {
            totalRequests: verificationAnalytics.totalRequests,
            verifiedRequests: verificationAnalytics.verifiedRequests,
            pendingRequests: verificationAnalytics.pendingRequests,
            rejectedRequests: verificationAnalytics.rejectedRequests,
            unverifiedRequests: verificationAnalytics.unverifiedRequests,
            telegramVerifiedUsers: verificationAnalytics.telegramBot.totalVerifiedUsers,
            distinctTelegramAccounts: verificationAnalytics.telegramBot.distinctTelegramAccounts,
            sharedTelegramAccountsCount: verificationAnalytics.telegramBot.sharedTelegramAccountsCount,
            byDocumentType: DOCUMENT_CATEGORIES.map(c => {
              const b = verificationAnalytics.byDocumentType[c.key];
              return {
                key: b.key,
                label: b.label,
                totalSubmissions: b.totalSubmissions,
                uniqueUsersCount: b.uniqueUsersCount,
                verifiedUsersCount: b.verifiedUsersCount,
                unverifiedUsersCount: b.unverifiedUsersCount,
                duplicateDocNumbersCount: b.duplicateGroups.length
              };
            })
          }
        }
      });
    } catch (err: any) {
      console.error('AI Brain data-summary error:', err);
      res.status(500).json({ success: false, error: 'Failed to load AI Brain metrics.' });
    }
  });

  app.post('/api/admin/ai-brain/chat', aiLimiter, requireRole(STAFF_ROLES), largePayloadParser, async (req, res) => {
    try {
      const { query, history = [], uploadedImageUrl, currentDraft, clientVerifications } = req.body;
      if (!query || typeof query !== 'string') {
        return res.status(400).json({ success: false, error: 'Query string required.' });
      }

      const token = req.authUser?.token;
      const [usersList, vehiclesList, txList, sessionsList, ticketsList, appealsList, activeBannersList, serverVerificationsList] = await Promise.all([
        readMergedUsersForAdmin(token),
        readCollectionMerged('vehicles', undefined, token),
        readCollectionMerged('transactions', undefined, token),
        readCollectionMerged('sessions', serverState.sessions, token),
        readCollectionMerged('tickets', serverState.support_tickets, token),
        readCollectionMerged('appeals', serverState.appeals, token),
        readCollectionMerged('content_banners', serverState.content_banners, token),
        readCollectionMerged('verifications', undefined, token)
      ]);

      // Use authoritative Firestore records when present; fall back to client snapshot only if server read returned 0 docs
      const verificationsList = serverVerificationsList.length > 0
        ? serverVerificationsList
        : (Array.isArray(clientVerifications) ? clientVerifications : []);

      const verificationAnalytics = buildVerificationAnalytics(
        verificationsList,
        usersList,
        getConfiguredBotUsername()
      );

      // Compact structured KYC & Telegram context for AI Brain reasoning (omits base64 photos)
      const verificationIntelligenceContext = {
        totals: {
          totalRequests: verificationAnalytics.totalRequests,
          verifiedRequests: verificationAnalytics.verifiedRequests,
          pendingRequests: verificationAnalytics.pendingRequests,
          rejectedRequests: verificationAnalytics.rejectedRequests,
          unverifiedRequests: verificationAnalytics.unverifiedRequests
        },
        byDocumentType: DOCUMENT_CATEGORIES.map(cat => {
          const b = verificationAnalytics.byDocumentType[cat.key];
          return {
            documentType: b.label,
            totalSubmissions: b.totalSubmissions,
            uniqueUsersCount: b.uniqueUsersCount,
            verifiedUsersCount: b.verifiedUsersCount,
            unverifiedUsersCount: b.unverifiedUsersCount,
            pendingCount: b.pendingCount,
            rejectedCount: b.rejectedCount,
            duplicateDocumentNumbers: b.duplicateGroups.map(dg => ({
              docNumber: dg.displayDocNumber,
              uniqueUsersCount: dg.uniqueUsersCount,
              verifiedCount: dg.verifiedCount,
              unverifiedCount: dg.unverifiedCount,
              users: dg.users.map(u => ({
                username: u.username,
                fullName: u.fullName,
                userId: u.userId,
                status: u.status,
                verified: u.isVerified
              }))
            })),
            users: b.entries.slice(0, 60).map(e => ({
              username: e.username,
              fullName: e.fullName,
              userId: e.userId,
              docNumber: e.documentNumber || 'N/A',
              nameOnDoc: e.nameOnDocument || e.fullName,
              dob: e.dob || 'N/A',
              status: e.status,
              verifiedByThisDoc: e.isVerified,
              phoneNumber: e.phoneNumber || 'N/A',
              telegramUsername: e.telegramUsername ? `@${e.telegramUsername}` : null,
              telegramVerified: e.telegramVerified
            }))
          };
        }),
        telegramBotVerification: {
          botUsername: `@${verificationAnalytics.telegramBot.botUsername}`,
          totalUsersVerifiedWithBot: verificationAnalytics.telegramBot.totalVerifiedUsers,
          totalLinkedUsers: verificationAnalytics.telegramBot.totalLinkedUsers,
          distinctTelegramAccounts: verificationAnalytics.telegramBot.distinctTelegramAccounts,
          sharedTelegramAccountsCount: verificationAnalytics.telegramBot.sharedTelegramAccountsCount,
          accounts: verificationAnalytics.telegramBot.accountGroups.slice(0, 50).map(g => ({
            telegramAccount: `@${g.telegramUsername}`,
            telegramUserId: g.telegramUserId || null,
            usersVerifiedWithThisTelegramCount: g.verifiedUsersCount,
            totalLinkedUsersCount: g.totalLinkedUsersCount,
            kycVerifiedCount: g.kycVerifiedCount,
            kycUnverifiedCount: g.kycUnverifiedCount,
            isSharedAcrossMultipleUsers: g.isSharedAccount,
            users: g.users.map(u => ({
              username: u.username,
              fullName: u.fullName,
              userId: u.userId,
              telegramVerified: u.telegramVerified,
              kycStatus: u.kycStatus,
              documentsSubmitted: u.documentLabels
            }))
          }))
        }
      };

      const totalDepositsVolume = txList
        .filter((t: any) => (String(t.type || '').startsWith('deposit') || t.type === 'admin_credit') && t.status !== 'failed')
        .reduce((sum: number, t: any) => sum + (Number(t.amount) || 0), 0);
      const ctCollectionVolume = txList
        .filter((t: any) => t.channel === 'ct_collection' && t.status !== 'failed')
        .reduce((sum: number, t: any) => sum + (Number(t.amount) || 0), 0);
      const totalVirtualCirculation = usersList.reduce((sum: number, u: any) => sum + (Number(u.deposits) || 0), 0);
      const stockInsightsRevenue = usersList.filter((u: any) => u.hasStockInsightsAccess).length * 1999;

      const qLower = query.toLowerCase();
      const matchedTx = txList.find((t: any) =>
        (t.id && qLower.includes(t.id.toLowerCase())) ||
        (t.transactionId && qLower.includes(t.transactionId.toLowerCase())) ||
        (t.paymentId && qLower.includes(t.paymentId.toLowerCase())) ||
        (t.orderId && qLower.includes(t.orderId.toLowerCase())) ||
        (t.username && qLower.includes(t.username.toLowerCase()))
      );
      const matchedUser = usersList.find((u: any) =>
        (u.username && qLower.includes(u.username.toLowerCase())) ||
        (u.email && qLower.includes(u.email.toLowerCase())) ||
        (u.id && qLower.includes(u.id.toLowerCase()))
      );
      const matchedVehicle = vehiclesList.find((v: any) =>
        (v.id && qLower.includes(v.id.toLowerCase())) ||
        (v.stockNumber && qLower.includes(v.stockNumber.toLowerCase())) ||
        (v.vin && qLower.includes(v.vin.toLowerCase()))
      );
      const matchedVerification = verificationsList.find((v: any) =>
        (v.panNumber && qLower.includes(String(v.panNumber).toLowerCase())) ||
        (v.nationalIdNumber && qLower.includes(String(v.nationalIdNumber).toLowerCase())) ||
        (v.telegramUsername && qLower.includes(String(v.telegramUsername).toLowerCase().replace(/^@/, '')))
      );

      const systemPrompt = `You are Auksion Groq AI Brain, the internal intelligence, KYC verification auditor, financial auditor, executive content manager, and operational helper model for the Auksion Administrator.
CURRENT LIVE PLATFORM METRICS SNAPSHOT:
• Users: ${usersList.length} (Online: ${sessionsList.filter((s: any) => s.isOnline && s.status !== 'revoked').length}, Verified: ${usersList.filter((u: any) => u.isVerified).length})
• CT Account Deposits Inflow: ₹${totalDepositsVolume.toLocaleString()}
• CT Collection Virtual Usage: ₹${ctCollectionVolume.toLocaleString()}
• Virtual Circulation in User Wallets: ₹${totalVirtualCirculation.toLocaleString()}
• Stock Insights Revenue: ₹${stockInsightsRevenue.toLocaleString()}
• Vehicles: ${vehiclesList.length} total, Support Tickets Open: ${ticketsList.filter((t: any) => t.status === 'open').length}, Pending Appeals: ${appealsList.filter((a: any) => a.status === 'pending').length}
• KYC Verifications: ${verificationAnalytics.totalRequests} requests (Verified: ${verificationAnalytics.verifiedRequests}, Unverified/Pending+Rejected: ${verificationAnalytics.unverifiedRequests}), Telegram Bot Verified Users: ${verificationAnalytics.telegramBot.totalVerifiedUsers}
• Active Homepage Banners: ${activeBannersList.length}

LIVE KYC DOCUMENT & TELEGRAM VERIFICATION DATA (USE EXACT NUMBERS & USERS BELOW WHEN ANSWERING DOCUMENT / KYC / TELEGRAM QUESTIONS):
${JSON.stringify(verificationIntelligenceContext)}

${uploadedImageUrl ? `[UPLOADED IMAGE]: ${String(uploadedImageUrl).slice(0, 120)}` : ''}
${currentDraft ? `[PENDING BANNER DRAFT]: ${JSON.stringify(currentDraft)}` : ''}
${matchedTx ? `[MATCHED TRANSACTION]: ${JSON.stringify(matchedTx)}` : ''}
${matchedUser ? `[MATCHED USER]: ${JSON.stringify({ id: matchedUser.id, username: matchedUser.username, email: matchedUser.email, role: matchedUser.role, deposits: matchedUser.deposits, isVerified: matchedUser.isVerified, telegramUsername: matchedUser.telegramUsername || null, telegramVerified: Boolean(matchedUser.telegramVerified) })}` : ''}
${matchedVerification ? `[MATCHED VERIFICATION RECORD]: ${JSON.stringify({ id: matchedVerification.id, userId: matchedVerification.userId, username: matchedVerification.username, userFullName: matchedVerification.userFullName, documentType: matchedVerification.documentType, nationalIdType: matchedVerification.nationalIdType, panNumber: matchedVerification.panNumber, nationalIdNumber: matchedVerification.nationalIdNumber, dob: matchedVerification.dob, status: matchedVerification.status, telegramUsername: matchedVerification.telegramUsername, telegramVerified: matchedVerification.telegramVerified })}` : ''}
${matchedVehicle ? `[MATCHED VEHICLE]: ${JSON.stringify({ id: matchedVehicle.id, stockNumber: matchedVehicle.stockNumber, title: `${matchedVehicle.year} ${matchedVehicle.make} ${matchedVehicle.model}`, status: matchedVehicle.status, currentBid: matchedVehicle.currentBid })}` : ''}

When drafting homepage banners or carousels, include a \`\`\`banner_draft ... \`\`\` JSON block, or \`\`\`banner_publish ... \`\`\` if the admin confirms.`;

      const reply = await callGroqAI({
        model: 'openai/gpt-oss-120b',
        messages: [
          { role: 'system', content: systemPrompt },
          ...history.slice(-8).map((m: any) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') })),
          { role: 'user', content: query }
        ],
        temperature: 0.15,
        max_tokens: 2800
      });

      let bannerDraft: any = null;
      let actionType: string | undefined = undefined;
      const draftMatch = reply.match(/```banner_draft\s*([\s\S]*?)\s*```/);
      const publishMatch = reply.match(/```banner_publish\s*([\s\S]*?)\s*```/);
      const isExplicitYes = /^(yes|publish|confirm|yes publish|publish it|confirm and publish|yes do it)$/i.test(query.trim());

      if (publishMatch || (isExplicitYes && currentDraft)) {
        try {
          const raw = publishMatch ? publishMatch[1] : JSON.stringify(currentDraft);
          bannerDraft = JSON.parse(raw);
          const bannerId = bannerDraft.id || `banner_${Date.now()}`;
          bannerDraft = { ...bannerDraft, id: bannerId, status: 'published', publishedAt: Date.now(), isActive: true, createdAt: bannerDraft.createdAt || Date.now() };
          actionType = 'banner_published';
          await upsertDocDual('content_banners', bannerId, bannerDraft, serverState.content_banners);
        } catch {}
      } else if (draftMatch) {
        try {
          bannerDraft = JSON.parse(draftMatch[1]);
          bannerDraft.status = 'draft';
          bannerDraft.id = bannerDraft.id || `draft_${Date.now()}`;
          actionType = 'banner_draft';
        } catch {}
      }

      const isVerificationQuery = /verif|kyc|aadhar|aadhaar|pan\b|licen[cs]e|passport|voter|telegram|duplicate|similar doc/i.test(qLower);

      let reportData: any = null;
      let reportTitle = 'Auksion Executive Intelligence Report';
      let reportType = 'general';
      if (bannerDraft) { reportType = 'banners'; reportTitle = `Banner - ${bannerDraft.title || 'Draft'}`; reportData = bannerDraft; }
      else if (isVerificationQuery) {
        reportType = 'verifications';
        reportTitle = 'KYC Document & Telegram Verification Audit';
        reportData = verificationIntelligenceContext.byDocumentType.flatMap(b =>
          b.users.map(u => ({
            DocumentType: b.documentType,
            Username: u.username,
            FullName: u.fullName,
            UserID: u.userId,
            DocumentNumber: u.docNumber,
            DOB: u.dob,
            VerificationStatus: u.status,
            Verified: u.verifiedByThisDoc,
            Phone: u.phoneNumber,
            Telegram: u.telegramUsername || '',
            TelegramVerified: u.telegramVerified
          }))
        );
      }
      else if (matchedTx || qLower.includes('transaction')) { reportType = 'transactions'; reportTitle = 'Transaction Audit Report'; reportData = matchedTx ? [matchedTx] : txList.slice(-25); }
      else if (qLower.includes('session') || qLower.includes('device') || qLower.includes('ip')) { reportType = 'sessions'; reportTitle = 'Session & Device Audit'; reportData = sessionsList; }
      else if (qLower.includes('financial') || qLower.includes('accounting') || qLower.includes('balance')) {
        reportType = 'accounting';
        reportTitle = 'Platform Treasury Balance Sheet';
        reportData = { totalDepositsVolume, ctCollectionVolume, totalVirtualCirculation, stockInsightsRevenue, timestamp: Date.now() };
      } else if (matchedUser) { reportType = 'general'; reportTitle = `User Dossier - @${matchedUser.username}`; reportData = [matchedUser]; }

      res.json({
        success: true,
        reply,
        modelUsed: 'openai/gpt-oss-120b',
        metadata: { reportDownloadable: true, reportTitle, reportType, reportData, bannerDraft, actionType }
      });
    } catch (err: any) {
      console.error('AI Brain chat error:', err);
      res.status(500).json({ success: false, error: 'Failed to process AI Brain query.' });
    }
  });

  app.get('/api/banners', requireRole(STAFF_ROLES), async (_req, res) => {
    try {
      const banners = await readCollectionMerged('content_banners', serverState.content_banners);
      banners.sort((a: any, b: any) => (b.createdAt || 0) - (a.createdAt || 0));
      res.json({ success: true, banners });
    } catch (err: any) {
      console.error('Fetch banners error:', err);
      res.status(500).json({ success: false, error: 'Failed to fetch banners.' });
    }
  });

  app.get('/api/banners/active', async (_req, res) => {
    try {
      const banners = (await readCollectionMerged('content_banners', serverState.content_banners))
        .filter((b: any) => b.isActive !== false)
        .sort((a: any, b: any) => (b.createdAt || 0) - (a.createdAt || 0));
      res.json({ success: true, banners });
    } catch (err: any) {
      console.error('Fetch active banners error:', err);
      res.status(500).json({ success: false, error: 'Failed to fetch active banners.' });
    }
  });

  app.post('/api/banners/publish', requireRole(STAFF_ROLES), largePayloadParser, async (req, res) => {
    try {
      const { banner } = req.body;
      if (!banner || !banner.title) {
        return res.status(400).json({ error: 'Banner object with title required' });
      }
      const id = banner.id || `banner_${Date.now()}`;
      const publishedBanner = {
        ...banner,
        id,
        isActive: banner.isActive !== undefined ? banner.isActive : true,
        createdAt: banner.createdAt || Date.now(),
        updatedAt: Date.now()
      };
      await upsertDocDual('content_banners', id, publishedBanner, serverState.content_banners);
      res.json({ success: true, message: 'Banner published successfully', banner: publishedBanner });
    } catch (err: any) {
      console.error('Publish banner error:', err);
      res.status(500).json({ success: false, error: 'Failed to publish banner.' });
    }
  });

  app.post('/api/banners/toggle', requireRole(STAFF_ROLES), async (req, res) => {
    try {
      const { id, isActive } = req.body;
      if (!id) return res.status(400).json({ error: 'Banner ID required' });
      await upsertDocDual('content_banners', String(id), { isActive: Boolean(isActive), updatedAt: Date.now() }, serverState.content_banners);
      res.json({ success: true, banner: serverState.content_banners[id] || { id, isActive: Boolean(isActive) } });
    } catch (err: any) {
      console.error('Toggle banner error:', err);
      res.status(500).json({ success: false, error: 'Failed to toggle banner.' });
    }
  });

  app.delete('/api/banners/:id', requireRole(STAFF_ROLES), async (req, res) => {
    try {
      const { id } = req.params;
      await deleteDocDual('content_banners', String(id), serverState.content_banners);
      res.json({ success: true, message: `Banner ${id} deleted successfully` });
    } catch (err: any) {
      console.error('Delete banner error:', err);
      res.status(500).json({ success: false, error: 'Failed to delete banner.' });
    }
  });

  app.get('/api/admin/ai-brain/sessions', requireRole(STAFF_ROLES), async (_req, res) => {
    try {
      const sessions = await readCollectionMerged('ai_brain_sessions', serverState.ai_brain_sessions);
      sessions.sort((a: any, b: any) => (b.updatedAt || 0) - (a.updatedAt || 0));
      res.json({ success: true, sessions });
    } catch (err: any) {
      console.error('Fetch AI Brain sessions error:', err);
      res.status(500).json({ success: false, error: 'Failed to fetch AI Brain sessions.' });
    }
  });

  app.post('/api/admin/ai-brain/sessions', requireRole(STAFF_ROLES), async (req, res) => {
    try {
      const { session } = req.body;
      if (!session || !session.id) return res.status(400).json({ error: 'Session with ID required' });
      const payload = { ...session, updatedAt: Date.now(), adminId: req.authUser!.uid };
      await upsertDocDual('ai_brain_sessions', String(session.id), payload, serverState.ai_brain_sessions);
      res.json({ success: true, session: payload });
    } catch (err: any) {
      console.error('Save AI Brain session error:', err);
      res.status(500).json({ success: false, error: 'Failed to save AI Brain session.' });
    }
  });

  app.delete('/api/admin/ai-brain/sessions/:id', requireRole(STAFF_ROLES), async (req, res) => {
    try {
      const { id } = req.params;
      await deleteDocDual('ai_brain_sessions', String(id), serverState.ai_brain_sessions);
      res.json({ success: true, message: 'Chat session deleted' });
    } catch (err: any) {
      console.error('Delete AI Brain session error:', err);
      res.status(500).json({ success: false, error: 'Failed to delete AI Brain session.' });
    }
  });

  // =========================================================================
  // DEAL ASSURANCE SYSTEM, SMART VEHICLE PICKER & SERVER-SIDE CONTACT CAUTION
  // =========================================================================
  const purchaseIntentCache = new Map<string, { value: boolean; expiresAt: number }>();

  function hasHeuristicPurchaseIntent(rawText: string): boolean {
    const t = String(rawText || '').trim().toLowerCase();
    if (!t || t.length < 4) return false;
    const buyPatterns = [
      /\b(?:want|like|looking|ready|wish|interested|need|going)\s+(?:to\s+)?(?:buy|purchase|take|get|inspect|book|deal)\b/i,
      /\b(?:is\s+(?:it|this|the\s+\w+|that)\s+(?:still\s+)?available|still\s+available|available\s*\?|for\s+sale|still\s+for\s+sale)\b/i,
      /\b(?:buy|purchase)\s+(?:your|this|the|that)\s+(?:car|bike|scooter|suv|truck|vehicle|auto|motorcycle)\b/i,
      /\b(?:interested\s+in\s+(?:your|this|buying)|can\s+i\s+buy|want\s+to\s+buy|wanna\s+buy|how\s+much\s+for\s+(?:your|this)|kharidna|lena\s+hai|available\s+hai)\b/i,
    ];
    return buyPatterns.some((rx) => rx.test(t));
  }

  async function detectPurchaseIntentWithAI(rawText: string): Promise<boolean> {
    const clean = String(rawText || '').trim().slice(0, 600);
    if (clean.length < 4) return false;

    const cacheKey = clean.toLowerCase();
    const cached = purchaseIntentCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const storeCache = (val: boolean) => {
      if (purchaseIntentCache.size > 300) {
        const firstKey = purchaseIntentCache.keys().next().value;
        if (firstKey) purchaseIntentCache.delete(firstKey);
      }
      purchaseIntentCache.set(cacheKey, { value: val, expiresAt: Date.now() + 5 * 60 * 1000 });
      return val;
    };

    const geminiKey = process.env.GEMINI_API_KEY?.trim();
    if (geminiKey) {
      try {
        const ai = new GoogleGenAI({
          apiKey: geminiKey,
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
        });
        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: `Analyze this marketplace chat message sent to a seller and decide if the sender is expressing intent to buy or asking about buying/availability of a vehicle (car, bike, scooter, SUV, truck, etc.).\n\nMessage: "${clean}"`,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                wantsToBuyVehicle: { type: Type.BOOLEAN },
              },
              required: ['wantsToBuyVehicle'],
            },
          },
        });
        const parsed = JSON.parse(response.text || '{}');
        if (typeof parsed?.wantsToBuyVehicle === 'boolean') {
          return storeCache(parsed.wantsToBuyVehicle);
        }
      } catch (err) {
        console.warn('[SmartVehiclePicker] Gemini intent check fallback:', (err as any)?.message || err);
      }
    }

    if (process.env.GROQ_API_KEY?.trim()) {
      try {
        const responseText = await callGroqAI({
          temperature: 0,
          max_tokens: 400,
          timeoutMs: 6000,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content:
                'Decide if this buyer-to-seller chat message expresses interest in buying a vehicle or asks if a vehicle is available (e.g., "I want to buy your bike", "is it available?", "interested in your car"). Reply strictly JSON: {"wantsToBuyVehicle": boolean}.',
            },
            {
              role: 'user',
              content: clean,
            },
          ],
        });
        const parsed = JSON.parse(responseText || '{}');
        if (typeof parsed?.wantsToBuyVehicle === 'boolean') {
          return storeCache(parsed.wantsToBuyVehicle);
        }
      } catch {
        // Fall through to heuristic fallback
      }
    }

    return storeCache(hasHeuristicPurchaseIntent(clean));
  }

  async function classifyUncertainContactWithGroq(rawText: string): Promise<boolean> {
    if (!process.env.GROQ_API_KEY?.trim()) return false;
    try {
      const responseText = await callGroqAI({
        temperature: 0,
        max_tokens: 400,
        timeoutMs: 8000,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content:
              'You classify whether a marketplace chat message between a car buyer and seller attempts to share or ask to exchange off-platform contact details: phone numbers (including digits split up or written as English/Hindi/Hinglish words), email addresses, or WhatsApp/Telegram/Instagram handles or links. Normal car prices, odometer numbers, years, or locations are NOT contact sharing. Reply strictly as JSON: {"hasContact": boolean}.'
          },
          {
            role: 'user',
            content: String(rawText || '').slice(0, 1000)
          }
        ]
      });
      const parsed = JSON.parse(responseText || '{}');
      return Boolean(parsed?.hasContact);
    } catch {
      return false;
    }
  }

  // Get deals where current user is buyer or seller (single-field query, limit 50, cursor pagination)
  app.get('/api/deals/my', requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const statusFilter = String(req.query.status || '').trim();
      const limitNum = Math.min(50, Math.max(1, Number(req.query.limit || 50)));
      const cursorId = String(req.query.cursor || '').trim();

      let q: FirebaseFirestore.Query = adminDb
        .collection('deals')
        .where('participantIds', 'array-contains', uid);

      if (cursorId) {
        const cursorSnap = await adminDb.collection('deals').doc(cursorId).get();
        if (cursorSnap.exists) {
          q = q.startAfter(cursorSnap);
        }
      }
      q = q.limit(limitNum);

      const snap = await q.get();
      let deals = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() || {}) }) as Record<string, any>);

      if (deals.length > 0) {
        const vehicleRefs = deals.map((d) =>
          adminDb.collection('vehicles').doc(String(d.vehicleId || d.id))
        );
        const vehicleSnaps = await adminDb.getAll(...vehicleRefs);
        const existingVehicleIds = new Set<string>();
        vehicleSnaps.forEach((vSnap) => {
          if (vSnap.exists && !vSnap.data()?.isDeleted) {
            existingVehicleIds.add(vSnap.id);
          }
        });
        deals = deals
          .filter((d) => existingVehicleIds.has(String(d.vehicleId || d.id)))
          .map((d) => ({ ...d, vehicleExists: true }));
      }

      if (statusFilter && statusFilter !== 'all') {
        deals = deals.filter((d) => String(d.status || '') === statusFilter);
      }

      deals.sort((a: any, b: any) => Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0));

      const hasMore = snap.docs.length === limitNum;
      const nextCursor = hasMore ? snap.docs[snap.docs.length - 1]?.id || null : null;

      res.json({ success: true, deals, hasMore, nextCursor });
    } catch (err: any) {
      console.error('Fetch my deals error:', err);
      res.status(500).json({ success: false, error: 'Failed to load Deal Assurance records.' });
    }
  });

  // Get single deal + recent 50 messages (load on demand)
  app.get('/api/deals/:vehicleId', requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const vehicleId = String(req.params.vehicleId || '').trim();
      if (!vehicleId) return res.status(400).json({ success: false, error: 'vehicleId required.' });

      const dealSnap = await adminDb.collection('deals').doc(vehicleId).get();
      if (!dealSnap.exists) {
        return res.status(404).json({ success: false, error: 'Deal not found.' });
      }
      const deal = { id: dealSnap.id, ...(dealSnap.data() || {}) } as any;
      const isParticipant = deal.buyerId === uid || deal.sellerId === uid;
      const isStaff = STAFF_ROLES.includes(req.authUser!.role);
      if (!isParticipant && !isStaff) {
        return res.status(403).json({ success: false, error: 'Forbidden' });
      }

      const msgSnap = await adminDb
        .collection('deals')
        .doc(vehicleId)
        .collection('messages')
        .orderBy('timestamp', 'desc')
        .limit(50)
        .get();

      const messages = msgSnap.docs
        .map((m) => ({ id: m.id, ...(m.data() || {}) }))
        .reverse();

      res.json({ success: true, deal, messages, isProtected: isDealProtected(deal) });
    } catch (err: any) {
      console.error('Fetch single deal error:', err);
      res.status(500).json({ success: false, error: 'Failed to load deal details.' });
    }
  });

  // Pay Deal Assurance fee (0.047% of finalPrice) — ONE PARTY PAYS (buyer OR seller), idempotent Firestore transaction
  app.post('/api/deals/:vehicleId/pay-fee', sensitiveLimiter, requireMoneyAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const vehicleId = String(req.params.vehicleId || '').trim();
      if (!vehicleId) return res.status(400).json({ success: false, error: 'vehicleId required.' });

      const chatIdHint = String(req.body?.chatId || '').trim();
      const counterpartyHint = String(req.body?.counterpartyId || '').trim();
      const now = Date.now();

      const txResult = await adminDb.runTransaction(async (tx) => {
        const dealRef = adminDb.collection('deals').doc(vehicleId);
        const vehicleRef = adminDb.collection('vehicles').doc(vehicleId);
        const chatRef = chatIdHint ? adminDb.collection('direct_chats').doc(chatIdHint) : null;

        const [dealSnap, uState, vSnap, chatSnap] = await Promise.all([
          tx.get(dealRef),
          readUserMergedInTx(tx, uid),
          tx.get(vehicleRef),
          chatRef ? tx.get(chatRef) : Promise.resolve(null),
        ]);

        if (!uState) throw new Error('USER_NOT_FOUND');
        const user = uState.merged;
        if (isAccountSuspended(user)) {
          throw new Error('Account is suspended.');
        }

        let deal: Record<string, any> | null = dealSnap.exists ? (dealSnap.data() || {}) : null;
        let newlyBootstrapped = false;

        if (!deal) {
          if (!vSnap.exists) throw new Error('DEAL_NOT_FOUND');
          const v = vSnap.data() || {};
          if (v.isDeleted) throw new Error('DEAL_NOT_FOUND');
          const sellerId = String(v.ownerId || '').trim();
          if (!sellerId) throw new Error('DEAL_NOT_FOUND');

          let buyerId = String(v.winningUserId || '').trim();
          let buyerUsername = String(v.winningUsername || '');
          const chatData = chatSnap && chatSnap.exists ? (chatSnap.data() || {}) : null;

          if (!buyerId) {
            if (uid !== sellerId) {
              buyerId = uid;
              buyerUsername = String(user.username || req.authUser!.name || 'Buyer');
            } else if (chatData && Array.isArray(chatData.participantIds) && chatData.participantIds.includes(uid)) {
              const other = chatData.participantIds.find((p: string) => p !== uid) || counterpartyHint;
              if (other && other !== sellerId) {
                buyerId = String(other);
                buyerUsername = String(chatData.participants?.[buyerId]?.username || 'Buyer');
              }
            } else if (counterpartyHint && counterpartyHint !== sellerId) {
              buyerId = counterpartyHint;
            }
          }

          if (!buyerId || buyerId === sellerId) {
            throw new Error('BUYER_REQUIRED');
          }

          const finalPrice = Number(
            v.finalSoldPrice || v.directPrice || v.buyNowPrice || v.currentBid || v.startingPrice || 0
          );
          if (!Number.isFinite(finalPrice) || finalPrice <= 0) {
            throw new Error('INVALID_VEHICLE_PRICE');
          }

          deal = buildInitialDealRecord({
            vehicleId,
            vehicle: v,
            buyerId,
            buyerUsername: buyerUsername || 'Buyer',
            sellerId,
            sellerUsername: String(v.ownerUsername || 'Seller'),
            finalPrice,
            now,
          });
          newlyBootstrapped = true;
        }

        const isBuyer = deal.buyerId === uid;
        const isSeller = deal.sellerId === uid;
        if (!isBuyer && !isSeller) throw new Error('FORBIDDEN');

        if (['completed', 'cancelled_mutual', 'cancelled_buyer', 'cancelled_seller'].includes(deal.status)) {
          throw new Error('DEAL_ALREADY_CLOSED');
        }

        // ONE PARTY PAYS: If this user already paid OR the other party already paid, do not charge twice
        if (isDealProtected(deal)) {
          const callerPaid = isBuyer ? Boolean(deal.buyerFeePaid) : Boolean(deal.sellerFeePaid);
          return {
            alreadyPaid: true,
            protectedByOtherParty: !callerPaid,
            newBalance: user.deposits,
            deal: { id: vehicleId, ...deal, feePaid: true },
          };
        }

        if (!newlyBootstrapped && deal.feeDeadlineAt && now > Number(deal.feeDeadlineAt)) {
          throw new Error('FEE_DEADLINE_EXPIRED');
        }

        const fee = roundCurrency2(Number(deal.fee || calculateDealAssuranceFee(Number(deal.finalPrice || 0))));
        if (fee <= 0) throw new Error('Invalid deal assurance fee.');

        const availableBal = Math.max(0, Number(user.deposits || 0) - Number(user.heldDeposits || 0));
        if (availableBal < fee) {
          throw new Error(`INSUFFICIENT_FUNDS:${fee}:${availableBal}`);
        }

        const nextBalance = roundCurrency2(Number(user.deposits || 0) - fee);
        tx.set(uState.privRef, { deposits: nextBalance }, { merge: true });

        const txnRef = adminDb.collection('transactions').doc();
        tx.set(txnRef, {
          id: txnRef.id,
          transactionId: `TXN_DEAL_${now}_${txnRef.id.slice(0, 6).toUpperCase()}`,
          userId: uid,
          username: user.username || req.authUser!.name,
          type: 'deal_assurance_fee',
          channel: 'deal_assurance',
          amount: fee,
          title: 'Deal Assurance Fee',
          description: `Deal Assurance Fee (0.047%) for ${deal.vehicleTitle || vehicleId}`,
          vehicleId,
          dealId: vehicleId,
          timestamp: now,
          status: 'success',
          balanceAfter: nextBalance
        });

        const nextStatus = deal.status === 'awaiting_fees' ? 'active' : deal.status;
        const dealPatch: Record<string, any> = {
          updatedAt: now,
          status: nextStatus,
          feePaid: true,
          feePaidBy: uid,
          feePaidByRole: isBuyer ? 'buyer' : 'seller',
          feePaidAt: now,
          feeAmountPaid: fee,
        };
        if (isBuyer) {
          dealPatch.buyerFeePaid = true;
          dealPatch.buyerFeePaidAt = now;
          dealPatch.buyerFeeAmountPaid = fee;
        } else {
          dealPatch.sellerFeePaid = true;
          dealPatch.sellerFeePaidAt = now;
          dealPatch.sellerFeeAmountPaid = fee;
        }

        const mergedDeal = { ...deal, ...dealPatch };
        if (newlyBootstrapped) {
          tx.set(dealRef, mergedDeal);
        } else {
          tx.update(dealRef, dealPatch);
        }

        if (vSnap.exists) {
          tx.set(vehicleRef, { dealStatus: nextStatus }, { merge: true });
        }

        const counterpartyId = isBuyer ? deal.sellerId : deal.buyerId;
        if (counterpartyId) {
          setNotificationInTx(tx, String(counterpartyId), {
            type: 'deal_fee_paid',
            title: 'Deal Protected by Auksion',
            message: `@${req.authUser!.name} paid ₹${fee.toLocaleString('en-IN')} (0.047%) Deal Protection fee for ${deal.vehicleTitle || 'your deal'}.`,
            createdAt: now,
            link: `vehicle_${vehicleId}`,
            actorId: uid,
            actorUsername: req.authUser!.name,
            vehicleId,
            vehicleTitle: String(deal.vehicleTitle || ''),
            vehicleImage: String(deal.vehicleImage || ''),
            amount: fee,
            severity: 'success',
          });
        }

        return {
          alreadyPaid: false,
          protectedByOtherParty: false,
          newBalance: nextBalance,
          feePaid: fee,
          deal: { id: vehicleId, ...mergedDeal }
        };
      });

      if (!txResult.alreadyPaid) {
        invalidateUserBidCache(uid);
        await writeAuditLog({
          action: 'DEAL_ASSURANCE_FEE_PAID',
          actorUid: uid,
          actorName: req.authUser!.name,
          targetCollection: 'deals',
          targetId: vehicleId,
          details: `Paid ₹${txResult.feePaid} single-party Deal Assurance fee; deal status=${(txResult.deal as Record<string, any>)?.status || 'active'}`
        });
      }

      res.json({ success: true, ...txResult });
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg.startsWith('INSUFFICIENT_FUNDS:')) {
        const [, reqFee, avail] = msg.split(':');
        return res.status(400).json({
          success: false,
          code: 'INSUFFICIENT_FUNDS',
          requiredFee: Number(reqFee || 0),
          availableBalance: Number(avail || 0),
          error: `Insufficient wallet balance. Fee required: ₹${Number(reqFee || 0).toLocaleString('en-IN')}.`
        });
      }
      if (msg === 'DEAL_NOT_FOUND') return res.status(404).json({ success: false, error: 'Vehicle or deal not found.' });
      if (msg === 'BUYER_REQUIRED') return res.status(400).json({ success: false, error: 'Select the interested buyer chat first so both parties can be linked.' });
      if (msg === 'INVALID_VEHICLE_PRICE') return res.status(400).json({ success: false, error: 'Vehicle has no valid price for fee calculation.' });
      if (msg === 'FORBIDDEN') return res.status(403).json({ success: false, error: 'Forbidden' });
      if (msg === 'FEE_DEADLINE_EXPIRED') {
        return res.status(400).json({ success: false, error: 'The 48-hour Deal Assurance payment window has expired.' });
      }
      if (msg === 'DEAL_ALREADY_CLOSED') {
        return res.status(409).json({ success: false, error: 'This deal has already been closed or cancelled.' });
      }
      res.status(400).json({ success: false, error: msg || 'Failed to pay Deal Assurance fee.' });
    }
  });

  // Record user's "OK, continue" unprotected acknowledgement for a specific deal (shown once)
  app.post('/api/deals/:vehicleId/acknowledge-risk', sensitiveLimiter, requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const vehicleId = String(req.params.vehicleId || '').trim();
      if (!vehicleId) return res.status(400).json({ success: false, error: 'vehicleId required.' });

      const now = Date.now();
      const dealRef = adminDb.collection('deals').doc(vehicleId);
      const updatedDeal = await adminDb.runTransaction(async (tx) => {
        const snap = await tx.get(dealRef);
        if (!snap.exists) throw new Error('DEAL_NOT_FOUND');
        const deal = snap.data() || {};
        if (deal.buyerId !== uid && deal.sellerId !== uid) throw new Error('FORBIDDEN');
        const nextMap = { ...(deal.unprotectedRiskAckBy || {}), [uid]: now };
        tx.update(dealRef, { unprotectedRiskAckBy: nextMap, updatedAt: now });
        return { id: snap.id, ...deal, unprotectedRiskAckBy: nextMap, updatedAt: now };
      });

      res.json({ success: true, deal: updatedDeal });
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg === 'DEAL_NOT_FOUND') return res.status(404).json({ success: false, error: 'Deal not found.' });
      if (msg === 'FORBIDDEN') return res.status(403).json({ success: false, error: 'Forbidden' });
      res.status(400).json({ success: false, error: msg || 'Failed to record acknowledgement.' });
    }
  });

  // Record user's "OK, continue" unprotected acknowledgement for a Direct Chat (shown once)
  app.post('/api/direct-chats/:chatId/acknowledge-risk', sensitiveLimiter, requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const chatId = String(req.params.chatId || '').trim();
      if (!chatId || !chatId.includes(uid)) {
        return res.status(403).json({ success: false, error: 'Invalid chat identifier.' });
      }
      const chatRef = adminDb.collection('direct_chats').doc(chatId);
      const chatSnap = await chatRef.get();
      if (chatSnap.exists) {
        const d = chatSnap.data() || {};
        if (Array.isArray(d.participantIds) && !d.participantIds.includes(uid)) {
          return res.status(403).json({ success: false, error: 'Forbidden' });
        }
      }
      const now = Date.now();
      await chatRef.set(
        {
          id: chatId,
          [`unprotectedRiskAckBy.${uid}`]: now,
          updatedAt: now,
        },
        { merge: true }
      );
      const refreshed = await chatRef.get();
      res.json({ success: true, chat: { id: refreshed.id, ...(refreshed.data() || {}) } });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err?.message || 'Failed to acknowledge.' });
    }
  });

  // Link or switch a specific seller vehicle on a Direct Chat (Smart Vehicle Picker)
  app.post('/api/direct-chats/:chatId/link-vehicle', sensitiveLimiter, requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const chatId = String(req.params.chatId || '').trim();
      const vehicleId = String(req.body?.vehicleId || '').trim();
      const recipientIdHint = String(req.body?.recipientId || '').trim();
      if (!chatId || !chatId.includes(uid)) {
        return res.status(403).json({ success: false, error: 'Invalid chat identifier.' });
      }

      const chatRef = adminDb.collection('direct_chats').doc(chatId);
      const chatSnap = await chatRef.get();
      const existingChat = chatSnap.exists ? (chatSnap.data() || {}) : {};
      const participantIds: string[] = Array.isArray(existingChat.participantIds)
        ? existingChat.participantIds
        : [uid, recipientIdHint].filter(Boolean).sort();

      if (!participantIds.includes(uid)) {
        return res.status(403).json({ success: false, error: 'Forbidden' });
      }

      const now = Date.now();
      if (!vehicleId) {
        await chatRef.set(
          {
            linkedVehicleId: null,
            linkedVehicleTitle: null,
            linkedVehicleImage: null,
            linkedVehiclePrice: null,
            linkedVehicleStatus: null,
            linkedVehicleListingType: null,
            linkedSellerId: null,
            linkedBuyerId: null,
            linkedVehicleUpdatedAt: now,
            updatedAt: now,
          },
          { merge: true }
        );
        const refreshed = await chatRef.get();
        return res.json({
          success: true,
          chat: { id: refreshed.id, ...(refreshed.data() || {}) },
          linkedDeal: null,
          isProtected: false,
          fee: 0,
        });
      }

      const [vSnap, dSnap] = await Promise.all([
        adminDb.collection('vehicles').doc(vehicleId).get(),
        adminDb.collection('deals').doc(vehicleId).get(),
      ]);
      if (!vSnap.exists) {
        return res.status(404).json({ success: false, error: 'Vehicle not found.' });
      }
      const v = vSnap.data() || {};
      if (v.isDeleted) {
        return res.status(404).json({ success: false, error: 'Vehicle is no longer available.' });
      }
      const sellerId = String(v.ownerId || '').trim();
      if (!participantIds.includes(sellerId)) {
        return res.status(403).json({ success: false, error: 'Vehicle does not belong to a participant in this chat.' });
      }
      const buyerId = participantIds.find((p) => p !== sellerId) || uid;
      const price = Number(v.finalSoldPrice || v.directPrice || v.buyNowPrice || v.currentBid || v.startingPrice || 0);
      const fee = calculateDealAssuranceFee(price);
      const title = `${v.year || ''} ${v.make || ''} ${v.model || ''}`.trim() || 'Vehicle Listing';
      const imgs = Array.isArray(v.images) ? v.images : [];
      const image = String(imgs[Number(v.coverImageIndex || 0)] || imgs[0] || '');

      const linkPatch = {
        id: chatId,
        participantIds,
        linkedVehicleId: vehicleId,
        linkedVehicleTitle: title,
        linkedVehicleImage: image,
        linkedVehiclePrice: price,
        linkedVehicleStatus: String(v.status || ''),
        linkedVehicleListingType: String(v.listingType || 'auction'),
        linkedSellerId: sellerId,
        linkedBuyerId: buyerId,
        linkedVehicleUpdatedAt: now,
        updatedAt: now,
      };
      await chatRef.set(linkPatch, { merge: true });

      const dealData = dSnap.exists ? { id: dSnap.id, ...(dSnap.data() || {}) } : null;
      const protectedMode = isDealProtected(dealData);

      res.json({
        success: true,
        chat: { ...existingChat, ...linkPatch },
        vehicle: { id: vehicleId, title, price, status: String(v.status || ''), listingType: String(v.listingType || 'auction'), image },
        linkedDeal: dealData,
        isProtected: protectedMode,
        fee,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'Failed to link vehicle to chat.' });
    }
  });

  // Load linked vehicle & protection context for a single Direct Chat (on demand, <= 3 doc reads)
  app.get('/api/direct-chats/:chatId/context', requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const chatId = String(req.params.chatId || '').trim();
      const vehicleIdOverride = String(req.query.vehicleId || '').trim();
      if (!chatId || !chatId.includes(uid)) {
        return res.status(403).json({ success: false, error: 'Forbidden' });
      }

      const chatSnap = await adminDb.collection('direct_chats').doc(chatId).get();
      const chatData = chatSnap.exists ? ({ id: chatSnap.id, ...(chatSnap.data() || {}) } as Record<string, any>) : null;
      if (chatData && Array.isArray(chatData.participantIds) && !chatData.participantIds.includes(uid)) {
        return res.status(403).json({ success: false, error: 'Forbidden' });
      }

      const targetVehicleId = vehicleIdOverride || String(chatData?.linkedVehicleId || '').trim();
      if (!targetVehicleId) {
        return res.json({
          success: true,
          chat: chatData,
          linkedDeal: null,
          isProtected: false,
          fee: 0,
        });
      }

      const [dSnap, vSnap] = await Promise.all([
        adminDb.collection('deals').doc(targetVehicleId).get(),
        adminDb.collection('vehicles').doc(targetVehicleId).get(),
      ]);

      const dealData = dSnap.exists ? ({ id: dSnap.id, ...(dSnap.data() || {}) } as Record<string, any>) : null;
      const vData = vSnap.exists ? (vSnap.data() || {}) : null;
      const price = Number(
        dealData?.finalPrice ||
        vData?.finalSoldPrice ||
        vData?.directPrice ||
        vData?.buyNowPrice ||
        vData?.currentBid ||
        vData?.startingPrice ||
        chatData?.linkedVehiclePrice ||
        0
      );
      const fee = dealData ? Number(dealData.fee || calculateDealAssuranceFee(price)) : calculateDealAssuranceFee(price);

      res.json({
        success: true,
        chat: chatData,
        linkedDeal: dealData,
        isProtected: isDealProtected(dealData),
        fee,
        finalPrice: price,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'Failed to load chat protection context.' });
    }
  });

  // Record user's "I understand" acknowledgement when sharing contact details (kept for audit logging)
  app.post('/api/deals/:vehicleId/acknowledge-contact-warning', sensitiveLimiter, requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const vehicleId = String(req.params.vehicleId || '').trim();
      if (!vehicleId) return res.status(400).json({ success: false, error: 'vehicleId required.' });

      const now = Date.now();
      const result = await adminDb.runTransaction(async (tx) => {
        const dealRef = adminDb.collection('deals').doc(vehicleId);
        const dealSnap = await tx.get(dealRef);
        if (!dealSnap.exists) throw new Error('DEAL_NOT_FOUND');
        const deal = dealSnap.data() || {};

        const isBuyer = deal.buyerId === uid;
        const isSeller = deal.sellerId === uid;
        if (!isBuyer && !isSeller) throw new Error('FORBIDDEN');

        const protectedMode = isDealProtected(deal);
        const patch: Record<string, any> = isBuyer
          ? { acknowledgedContactWarningBuyer: true, acknowledgedContactWarningBuyerAt: now, updatedAt: now }
          : { acknowledgedContactWarningSeller: true, acknowledgedContactWarningSellerAt: now, updatedAt: now };

        tx.update(dealRef, patch);

        const ackRef = adminDb.collection('deal_contact_acknowledgements').doc();
        tx.set(ackRef, {
          id: ackRef.id,
          dealId: vehicleId,
          vehicleId,
          userId: uid,
          username: req.authUser!.name,
          roleInDeal: isBuyer ? 'buyer' : 'seller',
          protectedMode,
          acknowledgedAt: now,
          warningText: protectedMode ? CONTACT_CAUTION_PROTECTED_TEXT : CONTACT_CAUTION_UNPROTECTED_TEXT,
          ip: req.ip || ''
        });

        return { deal: { id: dealSnap.id, ...deal, ...patch }, ackId: ackRef.id, roleInDeal: isBuyer ? 'buyer' : 'seller' };
      });

      await writeAuditLog({
        action: 'DEAL_CONTACT_WARNING_ACKNOWLEDGED',
        actorUid: uid,
        actorName: req.authUser!.name,
        targetCollection: 'deals',
        targetId: vehicleId,
        details: `${result.roleInDeal} acknowledged contact caution notice (ackId=${result.ackId})`
      });

      res.json({ success: true, deal: result.deal, acknowledgedAt: now });
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg === 'DEAL_NOT_FOUND') return res.status(404).json({ success: false, error: 'Deal not found.' });
      if (msg === 'FORBIDDEN') return res.status(403).json({ success: false, error: 'Forbidden' });
      res.status(400).json({ success: false, error: msg || 'Failed to record acknowledgement.' });
    }
  });

  // Server-moderated Deal Chat (allows chat even if unpaid after 1-time risk prompt; shows mode-specific caution on phone/contact sharing)
  app.post('/api/deals/:vehicleId/chat', sensitiveLimiter, requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const vehicleId = String(req.params.vehicleId || '').trim();
      const rawText = String(req.body?.text || '').trim();
      const unprotectedRiskAcknowledged = Boolean(req.body?.unprotectedRiskAcknowledged);
      const contactCautionAcknowledged = Boolean(req.body?.contactCautionAcknowledged);

      if (!vehicleId || !rawText) {
        return res.status(400).json({ success: false, error: 'vehicleId and message text are required.' });
      }
      if (rawText.length > 2000) {
        return res.status(400).json({ success: false, error: 'Message exceeds 2000 characters.' });
      }

      const [dealSnap, privSnap] = await Promise.all([
        adminDb.collection('deals').doc(vehicleId).get(),
        adminDb.collection('user_private').doc(uid).get()
      ]);
      if (!dealSnap.exists) return res.status(404).json({ success: false, error: 'Deal not found.' });
      const deal = dealSnap.data() || {};
      const priv = privSnap.exists ? (privSnap.data() || {}) : {};
      if (isAccountSuspended(priv)) {
        return res.status(403).json({ success: false, error: 'Your account is suspended.' });
      }

      const isBuyer = deal.buyerId === uid;
      const isSeller = deal.sellerId === uid;
      if (!isBuyer && !isSeller) {
        return res.status(403).json({ success: false, error: 'Forbidden' });
      }
      if (['cancelled_mutual', 'cancelled_buyer', 'cancelled_seller'].includes(deal.status)) {
        return res.status(400).json({ success: false, error: 'This deal is cancelled. Chat is closed.' });
      }

      const protectedMode = isDealProtected(deal);
      const hasRiskAck = Boolean(deal.unprotectedRiskAckBy && deal.unprotectedRiskAckBy[uid]);
      if (!protectedMode && !hasRiskAck && !unprotectedRiskAcknowledged) {
        return res.status(422).json({
          success: false,
          code: 'UNPROTECTED_RISK_NOTICE_REQUIRED',
          dealId: vehicleId,
          fee: Number(deal.fee || 0),
          message: UNPROTECTED_RISK_NOTICE_TEXT,
        });
      }

      const detection = !contactCautionAcknowledged
        ? await detectContactSharing(rawText, classifyUncertainContactWithGroq)
        : { blocked: false, detectionSource: 'clean' as const };

      if (detection.blocked && !contactCautionAcknowledged) {
        await dealSnap.ref.set(
          { contactWarningCount: FieldValue.increment(1) },
          { merge: true }
        ).catch(() => {});

        return res.status(422).json({
          success: false,
          cautionRequired: true,
          protectedMode,
          code: protectedMode ? 'CONTACT_CAUTION_PROTECTED' : 'CONTACT_CAUTION_UNPROTECTED',
          dealId: vehicleId,
          message: protectedMode ? CONTACT_CAUTION_PROTECTED_TEXT : CONTACT_CAUTION_UNPROTECTED_TEXT,
          detectionSource: detection.detectionSource
        });
      }

      const now = Date.now();
      const msgRef = adminDb.collection('deals').doc(vehicleId).collection('messages').doc();
      const messageDoc = {
        id: msgRef.id,
        dealId: vehicleId,
        vehicleId,
        senderId: uid,
        senderUsername: req.authUser!.name,
        senderRole: isBuyer ? 'buyer' : 'seller',
        text: rawText,
        timestamp: now,
        protectedMode,
        ...(contactCautionAcknowledged ? { acknowledgedWarning: true } : {}),
      };

      const dealUpdate: Record<string, any> = {
        lastMessage: rawText.slice(0, 160),
        lastMessageAt: now,
        updatedAt: now
      };
      if (!protectedMode && unprotectedRiskAcknowledged && !hasRiskAck) {
        dealUpdate[`unprotectedRiskAckBy.${uid}`] = now;
      }

      const writes: Promise<any>[] = [
        msgRef.set(messageDoc),
        dealSnap.ref.set(dealUpdate, { merge: true })
      ];
      if (contactCautionAcknowledged) {
        const ackRef = adminDb.collection('deal_contact_acknowledgements').doc();
        writes.push(
          ackRef.set({
            id: ackRef.id,
            dealId: vehicleId,
            vehicleId,
            userId: uid,
            username: req.authUser!.name,
            roleInDeal: isBuyer ? 'buyer' : 'seller',
            protectedMode,
            acknowledgedAt: now,
            warningText: protectedMode ? CONTACT_CAUTION_PROTECTED_TEXT : CONTACT_CAUTION_UNPROTECTED_TEXT,
            ip: req.ip || ''
          })
        );
      }

      await Promise.all(writes);
      const counterpartyId = isBuyer ? String(deal.sellerId || '') : String(deal.buyerId || '');
      if (counterpartyId && counterpartyId !== uid) {
        void writeUserNotification(
          counterpartyId,
          {
            type: 'new_message',
            title: 'New Deal Message',
            message: `@${req.authUser!.name}: ${rawText.slice(0, 120)}`,
            createdAt: now,
            link: `vehicle_${vehicleId}`,
            actorId: uid,
            actorUsername: req.authUser!.name,
            vehicleId,
            vehicleTitle: String(deal.vehicleTitle || ''),
            vehicleImage: String(deal.vehicleImage || ''),
            severity: 'info',
          },
          { docId: `msg_deal_${vehicleId}_${uid}` }
        );
      }
      res.json({ success: true, message: messageDoc, protectedMode });
    } catch (err: any) {
      console.error('Deal chat send error:', err);
      res.status(500).json({ success: false, error: 'Failed to send deal message.' });
    }
  });

  // Server-moderated Direct Chat endpoint with per-vehicle Protected Mode, once-only Unprotected Risk Prompt, mode-specific phone caution, and AI Smart Vehicle Picker
  app.post('/api/direct-chats/send', sensitiveLimiter, requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const {
        chatId: rawChatId,
        recipientId,
        type = 'text',
        text = '',
        audioData,
        audioDuration,
        vehicleId: rawVehicleId,
        unprotectedRiskAcknowledged = false,
        contactCautionAcknowledged = false,
      } = req.body || {};

      const cleanRecipientId = String(recipientId || '').trim();
      if (!cleanRecipientId || cleanRecipientId === uid) {
        return res.status(400).json({ success: false, error: 'Valid recipientId is required.' });
      }
      if (!['text', 'voice'].includes(String(type))) {
        return res.status(400).json({ success: false, error: 'Unsupported message type.' });
      }

      const expectedChatId = [uid, cleanRecipientId].sort().join('_');
      const chatId = String(rawChatId || expectedChatId).trim();
      if (chatId !== expectedChatId) {
        return res.status(403).json({ success: false, error: 'Invalid chat identifier.' });
      }

      const cleanText = String(text || '').trim();
      if (type === 'text') {
        if (!cleanText || cleanText.length > 2000) {
          return res.status(400).json({ success: false, error: 'Message text must be 1 to 2000 characters.' });
        }
      } else if (type === 'voice') {
        if (typeof audioData !== 'string' || !audioData.startsWith('data:audio/') || audioData.length > 1_500_000) {
          return res.status(400).json({ success: false, error: 'Invalid or oversized voice payload.' });
        }
      }

      const chatRef = adminDb.collection('direct_chats').doc(chatId);
      const [senderPubSnap, senderPrivSnap, recipientPubSnap, chatSnap] = await Promise.all([
        adminDb.collection('users').doc(uid).get(),
        adminDb.collection('user_private').doc(uid).get(),
        adminDb.collection('users').doc(cleanRecipientId).get(),
        chatRef.get(),
      ]);

      const senderPub = senderPubSnap.exists ? (senderPubSnap.data() || {}) : {};
      const senderPriv = senderPrivSnap.exists ? (senderPrivSnap.data() || {}) : {};
      const recipientPub = recipientPubSnap.exists ? (recipientPubSnap.data() || {}) : {};
      const chatData = chatSnap.exists ? (chatSnap.data() || {}) : {};

      if (isAccountSuspended(senderPriv)) {
        return res.status(403).json({ success: false, error: 'Your account is suspended from messaging.' });
      }
      if (
        (Array.isArray(senderPub.blockedUserIds) && senderPub.blockedUserIds.includes(cleanRecipientId)) ||
        (Array.isArray(recipientPub.blockedUserIds) && recipientPub.blockedUserIds.includes(uid))
      ) {
        return res.status(403).json({ success: false, error: 'Messaging between these accounts is blocked.' });
      }

      const effectiveVehicleId = String(rawVehicleId || chatData.linkedVehicleId || '').trim();
      let linkedDeal: Record<string, any> | null = null;
      if (effectiveVehicleId) {
        const dSnap = await adminDb.collection('deals').doc(effectiveVehicleId).get();
        if (dSnap.exists) {
          const dd = dSnap.data() || {};
          if (dd.buyerId === uid || dd.sellerId === uid) {
            linkedDeal = { id: dSnap.id, ...dd };
          }
        }
      }

      const protectedMode = isDealProtected(linkedDeal);
      const hasRiskAck = Boolean(
        (chatData.unprotectedRiskAckBy && chatData.unprotectedRiskAckBy[uid]) ||
        (linkedDeal?.unprotectedRiskAckBy && linkedDeal.unprotectedRiskAckBy[uid])
      );

      if (!protectedMode && !hasRiskAck && !Boolean(unprotectedRiskAcknowledged)) {
        return res.status(422).json({
          success: false,
          code: 'UNPROTECTED_RISK_NOTICE_REQUIRED',
          chatId,
          vehicleId: effectiveVehicleId || null,
          fee: linkedDeal?.fee ? Number(linkedDeal.fee) : (chatData.linkedVehiclePrice ? calculateDealAssuranceFee(Number(chatData.linkedVehiclePrice)) : null),
          message: UNPROTECTED_RISK_NOTICE_TEXT,
        });
      }

      if (type === 'text' && !Boolean(contactCautionAcknowledged)) {
        const detection = await detectContactSharing(cleanText, classifyUncertainContactWithGroq);
        if (detection.blocked) {
          return res.status(422).json({
            success: false,
            cautionRequired: true,
            protectedMode,
            code: protectedMode ? 'CONTACT_CAUTION_PROTECTED' : 'CONTACT_CAUTION_UNPROTECTED',
            chatId,
            vehicleId: effectiveVehicleId || null,
            message: protectedMode ? CONTACT_CAUTION_PROTECTED_TEXT : CONTACT_CAUTION_UNPROTECTED_TEXT,
            detectionSource: detection.detectionSource
          });
        }
      }

      // Smart Vehicle Picker: Detect buyer purchase intent via server-side AI
      let suggestedVehicles: Array<Record<string, any>> = [];
      if (type === 'text') {
        const hasBuyIntent = await detectPurchaseIntentWithAI(cleanText);
        if (hasBuyIntent) {
          const sellerVehiclesSnap = await adminDb
            .collection('vehicles')
            .where('ownerId', '==', cleanRecipientId)
            .limit(20)
            .get();

          suggestedVehicles = sellerVehiclesSnap.docs
            .map((d) => ({ id: d.id, ...(d.data() || {}) }) as Record<string, any>)
            .filter((v) => !v.isDeleted && v.status !== 'Blacklisted')
            .sort((a, b) => Number(b.listedAt || b.createdAt || 0) - Number(a.listedAt || a.createdAt || 0))
            .slice(0, 12)
            .map((v) => {
              const imgs = Array.isArray(v.images) ? v.images : [];
              const img = String(imgs[Number(v.coverImageIndex || 0)] || imgs[0] || '');
              return {
                id: String(v.id),
                title: `${v.year || ''} ${v.make || ''} ${v.model || ''}`.trim() || 'Vehicle Listing',
                price: Number(v.finalSoldPrice || v.directPrice || v.buyNowPrice || v.currentBid || v.startingPrice || 0),
                status: String(v.status || ''),
                listingType: String(v.listingType || 'auction'),
                image: img,
                year: Number(v.year || 0),
                make: String(v.make || ''),
                model: String(v.model || ''),
              };
            });
        }
      }

      const now = Date.now();
      const senderUsername = String(senderPub.username || req.authUser!.name || 'member');
      const recipientUsername = String(recipientPub.username || 'member');
      const msgRef = chatRef.collection('messages').doc();

      const msgPayload: Record<string, any> = {
        id: msgRef.id,
        chatId,
        senderId: uid,
        senderUsername,
        recipientId: cleanRecipientId,
        recipientUsername,
        type,
        timestamp: now,
        read: false,
        ...(effectiveVehicleId ? { vehicleId: effectiveVehicleId } : {}),
        ...(suggestedVehicles.length > 0 ? { suggestedVehicles } : {}),
      };

      let previewText = '';
      if (type === 'text') {
        msgPayload.text = cleanText;
        previewText = cleanText.slice(0, 160);
      } else {
        const dur = Math.max(1, Math.min(300, Number(audioDuration) || 1));
        const mins = Math.floor(dur / 60);
        const secs = dur % 60;
        msgPayload.audioData = audioData;
        msgPayload.audioDuration = dur;
        previewText = `Voice Message (${mins}:${secs < 10 ? '0' : ''}${secs})`;
      }

      const chatPatch: Record<string, any> = {
        id: chatId,
        participantIds: [uid, cleanRecipientId].sort(),
        participants: {
          [uid]: {
            username: senderUsername,
            fullName: senderPub.fullName || senderUsername,
            avatarUrl: senderPub.avatarUrl || ''
          },
          [cleanRecipientId]: {
            username: recipientUsername,
            fullName: recipientPub.fullName || recipientUsername,
            avatarUrl: recipientPub.avatarUrl || ''
          }
        },
        lastMessage: previewText,
        lastMessageType: type,
        lastMessageTimestamp: now,
        lastSenderId: uid,
        updatedAt: now,
        unreadCount: {
          [cleanRecipientId]: FieldValue.increment(1)
        }
      };
      if (!protectedMode && Boolean(unprotectedRiskAcknowledged)) {
        chatPatch[`unprotectedRiskAckBy.${uid}`] = now;
      }

      const writes: Promise<any>[] = [
        msgRef.set(msgPayload),
        chatRef.set(chatPatch, { merge: true })
      ];

      if (Boolean(contactCautionAcknowledged)) {
        const ackRef = adminDb.collection('deal_contact_acknowledgements').doc();
        writes.push(
          ackRef.set({
            id: ackRef.id,
            dealId: effectiveVehicleId || chatId,
            vehicleId: effectiveVehicleId || null,
            chatId,
            userId: uid,
            username: senderUsername,
            protectedMode,
            acknowledgedAt: now,
            warningText: protectedMode ? CONTACT_CAUTION_PROTECTED_TEXT : CONTACT_CAUTION_UNPROTECTED_TEXT,
            ip: req.ip || ''
          })
        );
      }

      await Promise.all(writes);

      void writeUserNotification(
        cleanRecipientId,
        {
          type: 'new_message',
          title: 'New Message',
          message: `@${senderUsername}: ${previewText}`,
          createdAt: now,
          link: 'chat',
          actorId: uid,
          actorUsername: senderUsername,
          actorAvatar: String(senderPub.avatarUrl || ''),
          vehicleId: effectiveVehicleId || undefined,
          severity: 'info',
        },
        { docId: `msg_dm_${chatId}_${uid}` }
      );

      res.json({
        success: true,
        message: msgPayload,
        suggestedVehicles,
        protectedMode,
      });
    } catch (err: any) {
      console.error('Direct chat send error:', err);
      res.status(500).json({ success: false, error: 'Failed to send message.' });
    }
  });

  async function finalizeCompromisedAuctionReset(
    vehicleId: string,
    vehicleData: Record<string, any> | null,
    deal: Record<string, any>,
    compromisedAt: number
  ): Promise<void> {
    removeActiveVehicleFromMap(vehicleId);
    await resetCompromisedAuctionMemory(vehicleId, compromisedAt);

    const participantUidSet = new Set<string>();
    if (deal?.buyerId) participantUidSet.add(String(deal.buyerId));
    if (Array.isArray(vehicleData?.liveParticipants)) {
      for (const id of vehicleData.liveParticipants) {
        if (id) participantUidSet.add(String(id));
      }
    }
    if (Array.isArray(vehicleData?.bidUserIds)) {
      for (const id of vehicleData.bidUserIds) {
        if (id) participantUidSet.add(String(id));
      }
    }
    try {
      const partSnap = await adminDb
        .collection('vehicles')
        .doc(vehicleId)
        .collection('participants')
        .select()
        .get();
      partSnap.forEach((docSnap) => {
        if (docSnap.id) participantUidSet.add(docSnap.id);
      });
    } catch (err) {
      console.warn(`[CompromisedReset] Failed reading subcollection participants for ${vehicleId}:`, err);
    }

    const uids = Array.from(participantUidSet);
    const CHUNK = 400;
    for (let i = 0; i < uids.length; i += CHUNK) {
      const batch = adminDb.batch();
      for (const pid of uids.slice(i, i + CHUNK)) {
        const ref = adminDb.collection('users').doc(pid).collection('participations').doc(vehicleId);
        batch.set(
          ref,
          {
            vehicleId,
            userId: pid,
            isCompromised: true,
            dealStatus: 'cancelled_mutual',
            compromisedAt,
            status: 'Ended',
            outcome: 'compromised',
            userBidStatus: FieldValue.delete(),
            isWinner: FieldValue.delete(),
            isLost: FieldValue.delete(),
          },
          { merge: true }
        );
      }
      await batch.commit().catch((err) => {
        console.warn(`[CompromisedReset] Participations batch error for ${vehicleId}:`, err);
      });
    }

    const stockNumber = vehicleData?.stockNumber ? String(vehicleData.stockNumber).trim() : '';
    if (stockNumber) {
      await adminDb
        .collection('stock')
        .doc(stockNumber)
        .set(
          {
            isCompromised: true,
            dealStatus: 'cancelled_mutual',
            compromisedAt,
            status: 'Ended',
            winningUserId: FieldValue.delete(),
            winningUsername: FieldValue.delete(),
            finalSoldPrice: FieldValue.delete(),
            updatedAt: compromisedAt,
          },
          { merge: true }
        )
        .catch((err) => {
          console.warn(`[CompromisedReset] Stock update error for ${stockNumber}:`, err);
        });
    }
  }

  // Cancel Deal: (a) Mutual request / agree / withdraw (no explanation needed -> Compromised + fee refunded), or (b) One-sided cancellation -> under_review
  app.post('/api/deals/:vehicleId/cancel', sensitiveLimiter, requireMoneyAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const vehicleId = String(req.params.vehicleId || '').trim();
      const { action, reason = '', explanation = '', vehicleCondition = '' } = req.body || {};

      if (!vehicleId || !['request_mutual', 'agree_mutual', 'withdraw_mutual', 'one_sided'].includes(String(action))) {
        return res.status(400).json({ success: false, error: 'Valid vehicleId and cancel action are required.' });
      }

      if (action === 'one_sided') {
        if (!String(reason).trim()) {
          return res.status(400).json({ success: false, error: 'Please select a cancellation reason.' });
        }
        if (String(explanation).trim().length < 5) {
          return res.status(400).json({ success: false, error: 'Please provide a brief reason/explanation (at least 5 characters).' });
        }
      }

      const now = Date.now();
      const result = await adminDb.runTransaction(async (tx) => {
        const dealRef = adminDb.collection('deals').doc(vehicleId);
        const vehicleRef = adminDb.collection('vehicles').doc(vehicleId);
        const [dealSnap, vehicleSnap] = await Promise.all([tx.get(dealRef), tx.get(vehicleRef)]);

        let deal: Record<string, any> | null = dealSnap.exists ? (dealSnap.data() || {}) : null;
        let dealBootstrapped = false;

        if (!deal) {
          if (!vehicleSnap.exists) throw new Error('DEAL_NOT_FOUND');
          const v = vehicleSnap.data() || {};
          const sellerId = String(v.ownerId || '').trim();
          const winnerId = String(v.winningUserId || '').trim();
          const isWon =
            Boolean(winnerId) &&
            Boolean(sellerId) &&
            winnerId !== sellerId &&
            (v.status === 'Sold' || Boolean(v.isConcluded) || (Number(v.endTime || 0) > 0 && Number(v.endTime) <= now));
          if (!isWon) throw new Error('DEAL_NOT_FOUND');
          if (uid !== winnerId && uid !== sellerId) throw new Error('FORBIDDEN');
          const finalPrice = Number(v.finalSoldPrice || v.currentBid || v.startingPrice || 0);
          deal = buildInitialDealRecord({
            vehicleId,
            vehicle: v,
            buyerId: winnerId,
            buyerUsername: String(v.winningUsername || 'Buyer'),
            sellerId,
            sellerUsername: String(v.ownerUsername || 'Seller'),
            finalPrice: Math.max(0, finalPrice),
            now,
          });
          dealBootstrapped = true;
        }

        const isBuyer = deal.buyerId === uid;
        const isSeller = deal.sellerId === uid;
        if (!isBuyer && !isSeller) throw new Error('FORBIDDEN');
        if (['completed', 'cancelled_mutual', 'cancelled_buyer', 'cancelled_seller'].includes(deal.status)) {
          throw new Error('DEAL_ALREADY_CLOSED');
        }

        const counterpartyId = isBuyer ? deal.sellerId : deal.buyerId;

        if (action === 'request_mutual') {
          if (deal.status === 'under_review') {
            throw new Error('Deal is currently under admin review.');
          }
          const patch = {
            mutualCancelRequestedBy: uid,
            mutualCancelRequestedAt: now,
            updatedAt: now
          };
          if (dealBootstrapped) {
            tx.set(dealRef, { ...deal, ...patch });
          } else {
            tx.update(dealRef, patch);
          }
          if (counterpartyId) {
            setNotificationInTx(tx, String(counterpartyId), {
              type: 'deal_cancel_request',
              title: 'Cancellation Requested',
              message: `@${req.authUser!.name} requested to cancel ${deal.vehicleTitle || 'this auction'}. Tap Agree to mark it Compromised.`,
              createdAt: now,
              link: `vehicle_${vehicleId}`,
              actorId: uid,
              actorUsername: req.authUser!.name,
              vehicleId,
              vehicleTitle: String(deal.vehicleTitle || ''),
              vehicleImage: String(deal.vehicleImage || ''),
              severity: 'warning',
            });
          }
          return { deal: { id: vehicleId, ...deal, ...patch } };
        }

        if (action === 'withdraw_mutual') {
          if (deal.mutualCancelRequestedBy !== uid) {
            throw new Error('Only the party who requested mutual cancellation can withdraw it.');
          }
          const patch = {
            mutualCancelRequestedBy: null,
            mutualCancelRequestedAt: null,
            updatedAt: now
          };
          tx.update(dealRef, patch);
          return { deal: { id: vehicleId, ...deal, ...patch } };
        }

        if (action === 'agree_mutual') {
          if (!deal.mutualCancelRequestedBy || deal.mutualCancelRequestedBy === uid) {
            throw new Error('There is no pending mutual cancellation request from the other party.');
          }

          const [buyerState, sellerState] = await Promise.all([
            deal.buyerId ? readUserMergedInTx(tx, String(deal.buyerId)) : Promise.resolve(null),
            deal.sellerId ? readUserMergedInTx(tx, String(deal.sellerId)) : Promise.resolve(null)
          ]);

          const buyerRefundAmt =
            deal.buyerFeePaid && !deal.buyerRefunded
              ? roundCurrency2(Number(deal.buyerFeeAmountPaid || deal.feeAmountPaid || deal.fee || 0))
              : deal.feePaid && deal.feePaidBy === deal.buyerId && !deal.buyerRefunded
              ? roundCurrency2(Number(deal.feeAmountPaid || deal.fee || 0))
              : 0;
          const sellerRefundAmt =
            deal.sellerFeePaid && !deal.sellerRefunded
              ? roundCurrency2(Number(deal.sellerFeeAmountPaid || deal.feeAmountPaid || deal.fee || 0))
              : deal.feePaid && deal.feePaidBy === deal.sellerId && !deal.sellerRefunded
              ? roundCurrency2(Number(deal.feeAmountPaid || deal.fee || 0))
              : 0;

          if (buyerState && buyerRefundAmt > 0) {
            const nextBal = roundCurrency2(Number(buyerState.merged.deposits || 0) + buyerRefundAmt);
            tx.set(buyerState.privRef, { deposits: nextBal }, { merge: true });
            const rRef = adminDb.collection('transactions').doc();
            tx.set(rRef, {
              id: rRef.id,
              transactionId: `TXN_DREF_${now}_${rRef.id.slice(0, 6).toUpperCase()}`,
              userId: deal.buyerId,
              username: buyerState.merged.username || deal.buyerUsername || 'Buyer',
              type: 'deal_assurance_refund',
              channel: 'deal_assurance',
              amount: buyerRefundAmt,
              title: 'Deal Assurance Fee Refund',
              description: `Deal Assurance Fee Refund (Compromised / Mutual Cancel) for ${deal.vehicleTitle || vehicleId}`,
              vehicleId,
              dealId: vehicleId,
              timestamp: now,
              status: 'success',
              balanceAfter: nextBal
            });
          }

          if (sellerState && sellerRefundAmt > 0) {
            const nextBal = roundCurrency2(Number(sellerState.merged.deposits || 0) + sellerRefundAmt);
            tx.set(sellerState.privRef, { deposits: nextBal }, { merge: true });
            const rRef = adminDb.collection('transactions').doc();
            tx.set(rRef, {
              id: rRef.id,
              transactionId: `TXN_DREF_${now}_${rRef.id.slice(0, 6).toUpperCase()}`,
              userId: deal.sellerId,
              username: sellerState.merged.username || deal.sellerUsername || 'Seller',
              type: 'deal_assurance_refund',
              channel: 'deal_assurance',
              amount: sellerRefundAmt,
              title: 'Deal Assurance Fee Refund',
              description: `Deal Assurance Fee Refund (Compromised / Mutual Cancel) for ${deal.vehicleTitle || vehicleId}`,
              vehicleId,
              dealId: vehicleId,
              timestamp: now,
              status: 'success',
              balanceAfter: nextBal
            });
          }

          const patch: Record<string, any> = {
            status: 'cancelled_mutual',
            faultParty: 'none',
            resolvedAt: now,
            updatedAt: now,
            buyerRefunded: buyerRefundAmt > 0 ? true : Boolean(deal.buyerRefunded),
            sellerRefunded: sellerRefundAmt > 0 ? true : Boolean(deal.sellerRefunded),
            ...(buyerRefundAmt > 0 ? { buyerRefundedAt: now } : {}),
            ...(sellerRefundAmt > 0 ? { sellerRefundedAt: now } : {})
          };
          tx.update(dealRef, patch);

          if (vehicleSnap.exists) {
            tx.set(
              vehicleRef,
              {
                isCompromised: true,
                dealStatus: 'cancelled_mutual',
                compromisedAt: now,
                status: 'Ended',
                isConcluded: true,
                winningUserId: FieldValue.delete(),
                winningUsername: FieldValue.delete(),
                winningBidderId: FieldValue.delete(),
                userBidStatus: FieldValue.delete(),
                finalSoldPrice: FieldValue.delete(),
                soldVia: FieldValue.delete(),
                heldAmount: FieldValue.delete(),
                heldBidderId: FieldValue.delete(),
              },
              { merge: true }
            );
          }

          for (const targetUid of [deal.buyerId, deal.sellerId]) {
            if (!targetUid) continue;
            setNotificationInTx(tx, String(targetUid), {
              type: 'deal_cancelled',
              title: 'Deal Marked Compromised',
              message: `${deal.vehicleTitle || 'Auction'} was mutually cancelled (Compromised).`,
              createdAt: now,
              link: `vehicle_${vehicleId}`,
              vehicleId,
              vehicleTitle: String(deal.vehicleTitle || ''),
              vehicleImage: String(deal.vehicleImage || ''),
              severity: 'warning',
            });
            const refundedForTarget = targetUid === deal.buyerId ? buyerRefundAmt : sellerRefundAmt;
            if (refundedForTarget > 0) {
              setNotificationInTx(tx, String(targetUid), {
                type: 'deal_refund',
                title: 'Deal Fee Refunded',
                message: `₹${refundedForTarget.toLocaleString('en-IN')} Deal Assurance fee refunded to your wallet for ${deal.vehicleTitle || 'this deal'}.`,
                createdAt: now + 1,
                link: 'wallet',
                vehicleId,
                vehicleTitle: String(deal.vehicleTitle || ''),
                vehicleImage: String(deal.vehicleImage || ''),
                amount: refundedForTarget,
                severity: 'success',
              });
            }
          }

          return {
            deal: { id: vehicleId, ...deal, ...patch },
            buyerRefundAmt,
            sellerRefundAmt,
            becameCompromised: true,
            vehicleData: vehicleSnap.exists ? (vehicleSnap.data() || {}) : null,
          };
        }

        // One-sided cancellation -> under_review
        const patch: Record<string, any> = {
          status: 'under_review',
          cancelInitiatedBy: uid,
          cancelInitiatorRole: isBuyer ? 'buyer' : 'seller',
          cancelInitiatedAt: now,
          cancelReason: String(reason).trim().slice(0, 120),
          cancelExplanation: String(explanation).trim().slice(0, 1500),
          cancelVehicleCondition: String(vehicleCondition || '').trim().slice(0, 500),
          mutualCancelRequestedBy: null,
          mutualCancelRequestedAt: null,
          updatedAt: now
        };
        if (dealBootstrapped) {
          tx.set(dealRef, { ...deal, ...patch });
        } else {
          tx.update(dealRef, patch);
        }

        if (vehicleSnap.exists) {
          tx.set(vehicleRef, { dealStatus: 'under_review' }, { merge: true });
        }

        if (counterpartyId) {
          setNotificationInTx(tx, String(counterpartyId), {
            type: 'deal_cancel_request',
            title: 'Auction Cancellation Under Review',
            message: `@${req.authUser!.name} requested cancellation of ${deal.vehicleTitle || 'your deal'} (${patch.cancelReason}). Submit your reply.`,
            createdAt: now,
            link: `vehicle_${vehicleId}`,
            actorId: uid,
            actorUsername: req.authUser!.name,
            vehicleId,
            vehicleTitle: String(deal.vehicleTitle || ''),
            vehicleImage: String(deal.vehicleImage || ''),
            severity: 'warning',
          });
        }

        return { deal: { id: vehicleId, ...deal, ...patch } };
      });

      if ((result as any)?.becameCompromised) {
        await finalizeCompromisedAuctionReset(
          vehicleId,
          (result as any).vehicleData || null,
          (result as any).deal || {},
          now
        );
      }

      void notifyStaffUsers({
        type: 'deal_under_review',
        title: 'Deal Assurance Dispute Opened',
        message: `@${req.authUser!.name} submitted a one-sided cancellation for ${(result?.deal as any)?.vehicleTitle || vehicleId}.`,
        createdAt: now,
        link: 'admin',
        actorId: uid,
        actorUsername: req.authUser!.name,
        vehicleId,
        severity: 'warning',
      });

      await writeAuditLog({
        action: `DEAL_CANCEL_${String(action).toUpperCase()}`,
        actorUid: uid,
        actorName: req.authUser!.name,
        targetCollection: 'deals',
        targetId: vehicleId,
        details:
          action === 'one_sided'
            ? `One-sided cancellation submitted (${reason})`
            : `Deal cancellation action=${action}`
      });

      const { vehicleData: _omitVehicleData, becameCompromised: _omitCompromised, ...clientResult } = result as any;
      res.json({ success: true, ...clientResult });
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg === 'DEAL_NOT_FOUND') return res.status(404).json({ success: false, error: 'Deal not found.' });
      if (msg === 'FORBIDDEN') return res.status(403).json({ success: false, error: 'Forbidden' });
      if (msg === 'DEAL_ALREADY_CLOSED') {
        return res.status(409).json({ success: false, error: 'This deal is already closed or resolved.' });
      }
      res.status(400).json({ success: false, error: msg || 'Failed to process deal cancellation.' });
    }
  });

  // Counterparty reply when a deal is under_review
  app.post('/api/deals/:vehicleId/reply', sensitiveLimiter, requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const vehicleId = String(req.params.vehicleId || '').trim();
      const reply = String(req.body?.reply || '').trim();
      if (!vehicleId || reply.length < 4 || reply.length > 1500) {
        return res.status(400).json({ success: false, error: 'Reply must be 4 to 1500 characters.' });
      }

      const now = Date.now();
      const dealRef = adminDb.collection('deals').doc(vehicleId);
      const updatedDeal = await adminDb.runTransaction(async (tx) => {
        const snap = await tx.get(dealRef);
        if (!snap.exists) throw new Error('DEAL_NOT_FOUND');
        const deal = snap.data() || {};
        const isParticipant = deal.buyerId === uid || deal.sellerId === uid;
        if (!isParticipant) throw new Error('FORBIDDEN');
        if (deal.status !== 'under_review') {
          throw new Error('Replies can only be submitted while a deal is under review.');
        }
        if (deal.cancelInitiatedBy === uid) {
          throw new Error('Only the counterparty can submit a response to the cancellation.');
        }

        const patch = {
          counterpartyReply: reply,
          counterpartyReplyBy: uid,
          counterpartyReplyAt: now,
          updatedAt: now
        };
        tx.update(dealRef, patch);

        if (deal.cancelInitiatedBy) {
          setNotificationInTx(tx, String(deal.cancelInitiatedBy), {
            type: 'new_message',
            title: 'Counterparty Replied to Deal Review',
            message: `@${req.authUser!.name} submitted a response on ${deal.vehicleTitle || 'your deal'}.`,
            createdAt: now,
            link: `vehicle_${vehicleId}`,
            actorId: uid,
            actorUsername: req.authUser!.name,
            vehicleId,
            vehicleTitle: String(deal.vehicleTitle || ''),
            vehicleImage: String(deal.vehicleImage || ''),
            severity: 'info',
          });
        }
        return { id: snap.id, ...deal, ...patch };
      });

      res.json({ success: true, deal: updatedDeal });
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg === 'DEAL_NOT_FOUND') return res.status(404).json({ success: false, error: 'Deal not found.' });
      if (msg === 'FORBIDDEN') return res.status(403).json({ success: false, error: 'Forbidden' });
      res.status(400).json({ success: false, error: msg || 'Failed to submit reply.' });
    }
  });

  // Mark active deal completed
  app.post('/api/deals/:vehicleId/complete', sensitiveLimiter, requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const vehicleId = String(req.params.vehicleId || '').trim();
      const now = Date.now();
      const dealRef = adminDb.collection('deals').doc(vehicleId);

      const updatedDeal = await adminDb.runTransaction(async (tx) => {
        const snap = await tx.get(dealRef);
        if (!snap.exists) throw new Error('DEAL_NOT_FOUND');
        const deal = snap.data() || {};
        const isParticipant = deal.buyerId === uid || deal.sellerId === uid;
        if (!isParticipant && !STAFF_ROLES.includes(req.authUser!.role)) {
          throw new Error('FORBIDDEN');
        }
        if (deal.status !== 'active' && !isDealProtected(deal)) {
          throw new Error('Only protected active deals can be marked completed.');
        }
        const patch = {
          status: 'completed',
          completedBy: uid,
          completedAt: now,
          updatedAt: now
        };
        tx.update(dealRef, patch);
        return { id: snap.id, ...deal, ...patch };
      });

      await writeAuditLog({
        action: 'DEAL_COMPLETED',
        actorUid: uid,
        actorName: req.authUser!.name,
        targetCollection: 'deals',
        targetId: vehicleId,
        details: 'Marked active deal as completed.'
      });

      res.json({ success: true, deal: updatedDeal });
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg === 'DEAL_NOT_FOUND') return res.status(404).json({ success: false, error: 'Deal not found.' });
      if (msg === 'FORBIDDEN') return res.status(403).json({ success: false, error: 'Forbidden' });
      res.status(400).json({ success: false, error: msg || 'Failed to complete deal.' });
    }
  });

  // Admin: paginated deals list (limit 50, single-field query so zero composite indexes needed)
  app.get('/api/admin/deals', requireRole(STAFF_ROLES), async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const status = String(req.query.status || 'all').trim();
      const limitNum = Math.min(50, Math.max(1, Number(req.query.limit || 50)));
      const cursorId = String(req.query.cursor || '').trim();

      let cursorSnap: FirebaseFirestore.DocumentSnapshot | null = null;
      if (cursorId) {
        const c = await adminDb.collection('deals').doc(cursorId).get();
        if (c.exists) cursorSnap = c;
      }

      let q: FirebaseFirestore.Query = adminDb.collection('deals');
      if (status && status !== 'all') {
        q = q.where('status', '==', status);
      } else {
        q = q.orderBy('createdAt', 'desc');
      }
      if (cursorSnap) {
        q = q.startAfter(cursorSnap);
      }
      q = q.limit(limitNum);

      const snap = await q.get();
      const deals = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() || {}) }))
        .sort((a: any, b: any) => Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0));

      const hasMore = snap.docs.length === limitNum;
      const nextCursor = hasMore ? snap.docs[snap.docs.length - 1]?.id || null : null;

      res.json({ success: true, deals, hasMore, nextCursor });
    } catch (err: any) {
      console.error('Admin fetch deals error:', err);
      res.status(500).json({ success: false, error: 'Failed to load Deal Assurance queue.' });
    }
  });

  // One-time admin cleanup: finds deals (limit 200) whose vehicle no longer exists and deletes them + messages
  app.post('/api/admin/deals/clean-orphans', sensitiveLimiter, requireRole(STAFF_ROLES), async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const dealsSnap = await adminDb.collection('deals').limit(200).get();
      if (dealsSnap.empty) {
        return res.json({ success: true, scannedDeals: 0, deletedOrphanDeals: 0, deletedOps: 0 });
      }

      const vehicleIdByDealId = new Map<string, string>();
      const uniqueVehicleIds = new Set<string>();
      for (const d of dealsSnap.docs) {
        const data = d.data() || {};
        const vid = String(data.vehicleId || d.id).trim();
        if (vid && !vid.includes('/')) {
          vehicleIdByDealId.set(d.id, vid);
          uniqueVehicleIds.add(vid);
        }
      }

      const allVehicleIds = Array.from(uniqueVehicleIds);
      const aliveVehicleIds = new Set<string>();
      for (let i = 0; i < allVehicleIds.length; i += 100) {
        const chunkRefs = allVehicleIds.slice(i, i + 100).map((id) => adminDb.collection('vehicles').doc(id));
        const vSnaps = await adminDb.getAll(...chunkRefs);
        for (const vSnap of vSnaps) {
          if (vSnap.exists && !vSnap.data()?.isDeleted) {
            aliveVehicleIds.add(vSnap.id);
          }
        }
      }

      const orphanDealDocs = dealsSnap.docs.filter((d) => {
        const vid = vehicleIdByDealId.get(d.id) || d.id;
        return !aliveVehicleIds.has(vid);
      });

      if (orphanDealDocs.length === 0) {
        return res.json({
          success: true,
          scannedDeals: dealsSnap.size,
          deletedOrphanDeals: 0,
          deletedOps: 0
        });
      }

      const deleteRefs: FirebaseFirestore.DocumentReference[] = [];
      for (const orphanDoc of orphanDealDocs) {
        deleteRefs.push(orphanDoc.ref);
        const msgsSnap = await orphanDoc.ref.collection('messages').limit(500).get();
        msgsSnap.docs.forEach((m) => deleteRefs.push(m.ref));
        const vid = vehicleIdByDealId.get(orphanDoc.id) || orphanDoc.id;
        removeActiveVehicleFromMap(vid);
        void removeLiveAuctionFromMemory(vid);
      }

      const BATCH_LIMIT = 450;
      for (let i = 0; i < deleteRefs.length; i += BATCH_LIMIT) {
        const chunk = deleteRefs.slice(i, i + BATCH_LIMIT);
        const batch = adminDb.batch();
        for (const ref of chunk) {
          batch.delete(ref);
        }
        await batch.commit();
      }

      res.json({
        success: true,
        scannedDeals: dealsSnap.size,
        deletedOrphanDeals: orphanDealDocs.length,
        deletedOps: deleteRefs.length
      });
    } catch (err: any) {
      console.error('Clean orphan deals error:', err);
      res.status(500).json({ success: false, error: err?.message || 'Failed cleaning orphan deals.' });
    }
  });

  // Admin: resolve disputed/cancelled deal (idempotent Firestore transaction + refunds + disciplinary actions + blocked ID preservation)
  app.post('/api/admin/deals/:vehicleId/resolve', sensitiveLimiter, requireRole(STAFF_ROLES), requireAdminOtp, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const vehicleId = String(req.params.vehicleId || '').trim();
      const {
        decision,
        explanation = '',
        remarks = '',
        disciplinaryAction = 'none',
        suspensionDays = 7
      } = req.body || {};

      if (!vehicleId || !['approve_refund', 'mark_buyer_at_fault', 'mark_seller_at_fault'].includes(String(decision))) {
        return res.status(400).json({ success: false, error: 'Valid vehicleId and decision are required.' });
      }
      const cleanExplanation = String(explanation || '').trim();
      if (cleanExplanation.length < 5) {
        return res.status(400).json({ success: false, error: 'Written explanation (min 5 characters) is required.' });
      }
      if (!['none', 'warning', 'temporary_suspension', 'permanent_termination'].includes(String(disciplinaryAction))) {
        return res.status(400).json({ success: false, error: 'Invalid disciplinaryAction.' });
      }

      // Pre-fetch deal buyer's verification ID docs before entering transaction so permanent termination always blocks reuse
      const preDealSnap = await adminDb.collection('deals').doc(vehicleId).get();
      if (!preDealSnap.exists) {
        return res.status(404).json({ success: false, error: 'Deal not found.' });
      }
      const preDeal = preDealSnap.data() || {};
      const buyerVerifDocsSnap = preDeal.buyerId
        ? await adminDb.collection('verifications').where('userId', '==', String(preDeal.buyerId)).limit(10).get()
        : null;

      const now = Date.now();
      const txResult = await adminDb.runTransaction(async (tx) => {
        const dealRef = adminDb.collection('deals').doc(vehicleId);
        const dealSnap = await tx.get(dealRef);
        if (!dealSnap.exists) throw new Error('DEAL_NOT_FOUND');
        const deal = dealSnap.data() || {};

        if (['completed', 'cancelled_mutual', 'cancelled_buyer', 'cancelled_seller'].includes(deal.status)) {
          throw new Error('ALREADY_RESOLVED');
        }

        const [buyerState, sellerState] = await Promise.all([
          deal.buyerId ? readUserMergedInTx(tx, String(deal.buyerId)) : Promise.resolve(null),
          deal.sellerId ? readUserMergedInTx(tx, String(deal.sellerId)) : Promise.resolve(null)
        ]);

        const buyerPaidThisDeal = Boolean(
          deal.buyerFeePaid || (deal.feePaid && deal.feePaidBy === deal.buyerId)
        );
        const sellerPaidThisDeal = Boolean(
          deal.sellerFeePaid || (deal.feePaid && deal.feePaidBy === deal.sellerId)
        );

        const refundBuyer =
          (decision === 'approve_refund' || decision === 'mark_seller_at_fault') &&
          buyerPaidThisDeal &&
          !Boolean(deal.buyerRefunded);
        const refundSeller =
          (decision === 'approve_refund' || decision === 'mark_buyer_at_fault') &&
          sellerPaidThisDeal &&
          !Boolean(deal.sellerRefunded);

        const buyerRefundAmt = refundBuyer
          ? roundCurrency2(Number(deal.buyerFeeAmountPaid || deal.feeAmountPaid || deal.fee || 0))
          : 0;
        const sellerRefundAmt = refundSeller
          ? roundCurrency2(Number(deal.sellerFeeAmountPaid || deal.feeAmountPaid || deal.fee || 0))
          : 0;

        if (buyerState && buyerRefundAmt > 0) {
          const nextBal = roundCurrency2(Number(buyerState.merged.deposits || 0) + buyerRefundAmt);
          tx.set(buyerState.privRef, { deposits: nextBal }, { merge: true });
          const rRef = adminDb.collection('transactions').doc();
          tx.set(rRef, {
            id: rRef.id,
            transactionId: `TXN_DREF_${now}_${rRef.id.slice(0, 6).toUpperCase()}`,
            userId: deal.buyerId,
            username: buyerState.merged.username || deal.buyerUsername || 'Buyer',
            type: 'deal_assurance_refund',
            channel: 'deal_assurance',
            amount: buyerRefundAmt,
            title: 'Deal Assurance Fee Refund',
            description: `Deal Assurance Refund (${deal.vehicleTitle || vehicleId}): ${cleanExplanation.slice(0, 120)}`,
            vehicleId,
            dealId: vehicleId,
            timestamp: now,
            status: 'success',
            balanceAfter: nextBal
          });
        }

        if (sellerState && sellerRefundAmt > 0) {
          const nextBal = roundCurrency2(Number(sellerState.merged.deposits || 0) + sellerRefundAmt);
          tx.set(sellerState.privRef, { deposits: nextBal }, { merge: true });
          const rRef = adminDb.collection('transactions').doc();
          tx.set(rRef, {
            id: rRef.id,
            transactionId: `TXN_DREF_${now}_${rRef.id.slice(0, 6).toUpperCase()}`,
            userId: deal.sellerId,
            username: sellerState.merged.username || deal.sellerUsername || 'Seller',
            type: 'deal_assurance_refund',
            channel: 'deal_assurance',
            amount: sellerRefundAmt,
            title: 'Deal Assurance Fee Refund',
            description: `Deal Assurance Refund (${deal.vehicleTitle || vehicleId}): ${cleanExplanation.slice(0, 120)}`,
            vehicleId,
            dealId: vehicleId,
            timestamp: now,
            status: 'success',
            balanceAfter: nextBal
          });
        }

        const faultParty: 'buyer' | 'seller' | 'none' =
          decision === 'mark_buyer_at_fault'
            ? 'buyer'
            : decision === 'mark_seller_at_fault'
            ? 'seller'
            : 'none';
        const nextStatus =
          faultParty === 'buyer'
            ? 'cancelled_buyer'
            : faultParty === 'seller'
            ? 'cancelled_seller'
            : 'cancelled_mutual';

        const cleanRemarks = String(remarks || '').trim().slice(0, 1000);
        const appliedAction = faultParty === 'none' ? 'none' : String(disciplinaryAction);

        let faultUidToRevoke: string | null = null;
        if (faultParty !== 'none' && appliedAction !== 'none') {
          const faultUid = faultParty === 'buyer' ? String(deal.buyerId) : String(deal.sellerId);
          const faultState = faultParty === 'buyer' ? buyerState : sellerState;
          const actionReason = `Deal Assurance violation (${deal.vehicleTitle || vehicleId}): ${cleanRemarks || cleanExplanation}`;

          if (appliedAction === 'warning' && faultState) {
            tx.set(
              faultState.privRef,
              {
                dealAssuranceWarnings: FieldValue.increment(1),
                lastWarningAt: now,
                lastWarningReason: actionReason
              },
              { merge: true }
            );
          } else if (appliedAction === 'temporary_suspension' && faultState) {
            const days = Math.max(1, Math.min(365, Number(suspensionDays) || 7));
            tx.set(
              faultState.privRef,
              {
                suspensionStatus: 'temporary',
                suspensionReason: actionReason,
                suspensionUntil: now + days * 24 * 60 * 60 * 1000
              },
              { merge: true }
            );
            faultUidToRevoke = faultUid;
          } else if (appliedAction === 'permanent_termination' && faultState) {
            const privPatch: Record<string, any> = {
              suspensionStatus: 'permanent',
              suspensionReason: actionReason,
              isRevoked: true,
              sessionRevokedAt: now
            };

            // For buyer permanent termination: preserve verified ID docs & record hashes in blocked_id_documents so IDs cannot be reused on a new account
            if (faultParty === 'buyer') {
              const panSet = new Set<string>();
              const natSet = new Set<string>();
              const privPan = normalizeIdDocValue(faultState.privData?.panNumber || '');
              const privNat = normalizeIdDocValue(faultState.privData?.nationalIdNumber || '');
              if (privPan.length >= 5) panSet.add(privPan);
              if (privNat.length >= 4) natSet.add(privNat);

              if (buyerVerifDocsSnap) {
                buyerVerifDocsSnap.docs.forEach((d) => {
                  const vd = d.data() || {};
                  const p = normalizeIdDocValue(vd.panNumber || '');
                  const n = normalizeIdDocValue(vd.nationalIdNumber || '');
                  if (p.length >= 5) panSet.add(p);
                  if (n.length >= 4) natSet.add(n);
                });
              }

              const firstPan = Array.from(panSet)[0] || privPan;
              const firstNat = Array.from(natSet)[0] || privNat;
              if (firstPan) privPatch.panNumber = firstPan;
              if (firstNat) privPatch.nationalIdNumber = firstNat;
              privPatch.blockedIdFromReuse = true;
              privPatch.blockedIdRecordedAt = now;

              for (const pVal of panSet) {
                const key = buildBlockedIdDocKey('pan', pVal);
                tx.set(adminDb.collection('blocked_id_documents').doc(key), {
                  docKind: 'pan',
                  hashKey: key,
                  userId: faultUid,
                  username: faultState.merged.username || deal.buyerUsername || '',
                  dealId: vehicleId,
                  reason: actionReason,
                  blockedAt: now,
                  blockedBy: req.authUser!.uid
                });
              }
              for (const nVal of natSet) {
                const key = buildBlockedIdDocKey('national_id', nVal);
                tx.set(adminDb.collection('blocked_id_documents').doc(key), {
                  docKind: 'national_id',
                  hashKey: key,
                  userId: faultUid,
                  username: faultState.merged.username || deal.buyerUsername || '',
                  dealId: vehicleId,
                  reason: actionReason,
                  blockedAt: now,
                  blockedBy: req.authUser!.uid
                });
              }
            }

            tx.set(faultState.privRef, privPatch, { merge: true });
            faultUidToRevoke = faultUid;
          }
        }

        const dealPatch: Record<string, any> = {
          status: nextStatus,
          faultParty,
          adminDecision: decision,
          adminExplanation: cleanExplanation.slice(0, 1500),
          adminRemarks: cleanRemarks,
          disciplinaryAction: appliedAction,
          resolvedBy: req.authUser!.uid,
          resolvedByUsername: req.authUser!.name,
          resolvedAt: now,
          updatedAt: now,
          buyerRefunded: buyerRefundAmt > 0 ? true : Boolean(deal.buyerRefunded),
          sellerRefunded: sellerRefundAmt > 0 ? true : Boolean(deal.sellerRefunded),
          ...(buyerRefundAmt > 0 ? { buyerRefundedAt: now } : {}),
          ...(sellerRefundAmt > 0 ? { sellerRefundedAt: now } : {})
        };
        tx.update(dealRef, dealPatch);

        const vehicleRef = adminDb.collection('vehicles').doc(vehicleId);
        const vehicleSnap = await tx.get(vehicleRef);
        const vehicleDataSnapshot = vehicleSnap.exists ? (vehicleSnap.data() || {}) : null;
        if (vehicleSnap.exists) {
          tx.set(
            vehicleRef,
            {
              dealStatus: nextStatus,
              ...(nextStatus === 'cancelled_mutual'
                ? {
                    isCompromised: true,
                    compromisedAt: now,
                    status: 'Ended',
                    isConcluded: true,
                    winningUserId: FieldValue.delete(),
                    winningUsername: FieldValue.delete(),
                    winningBidderId: FieldValue.delete(),
                    userBidStatus: FieldValue.delete(),
                    finalSoldPrice: FieldValue.delete(),
                    soldVia: FieldValue.delete(),
                    heldAmount: FieldValue.delete(),
                    heldBidderId: FieldValue.delete(),
                  }
                : {}),
            },
            { merge: true }
          );
        }

        if (deal.buyerId) {
          setNotificationInTx(tx, String(deal.buyerId), {
            type: buyerRefundAmt > 0 ? 'deal_refund' : 'deal_cancelled',
            title: buyerRefundAmt > 0 ? 'Deal Assurance Fee Refunded' : 'Deal Review Decision',
            message: `${deal.vehicleTitle || 'Deal'}: ${
              buyerRefundAmt > 0
                ? `₹${buyerRefundAmt.toLocaleString('en-IN')} fee refunded to your wallet. `
                : faultParty === 'buyer'
                ? 'Marked at fault; fee forfeited. '
                : ''
            }${cleanExplanation}`,
            createdAt: now,
            link: buyerRefundAmt > 0 ? 'wallet' : `vehicle_${vehicleId}`,
            vehicleId,
            vehicleTitle: String(deal.vehicleTitle || ''),
            vehicleImage: String(deal.vehicleImage || ''),
            amount: buyerRefundAmt > 0 ? buyerRefundAmt : undefined,
            severity: buyerRefundAmt > 0 ? 'success' : faultParty === 'buyer' ? 'error' : 'info',
          });
        }
        if (deal.sellerId) {
          setNotificationInTx(tx, String(deal.sellerId), {
            type: sellerRefundAmt > 0 ? 'deal_refund' : 'deal_cancelled',
            title: sellerRefundAmt > 0 ? 'Deal Assurance Fee Refunded' : 'Deal Review Decision',
            message: `${deal.vehicleTitle || 'Deal'}: ${
              sellerRefundAmt > 0
                ? `₹${sellerRefundAmt.toLocaleString('en-IN')} fee refunded to your wallet. `
                : faultParty === 'seller'
                ? 'Marked at fault; fee forfeited. '
                : ''
            }${cleanExplanation}`,
            createdAt: now,
            link: sellerRefundAmt > 0 ? 'wallet' : `vehicle_${vehicleId}`,
            vehicleId,
            vehicleTitle: String(deal.vehicleTitle || ''),
            vehicleImage: String(deal.vehicleImage || ''),
            amount: sellerRefundAmt > 0 ? sellerRefundAmt : undefined,
            severity: sellerRefundAmt > 0 ? 'success' : faultParty === 'seller' ? 'error' : 'info',
          });
        }

        return {
          deal: { id: dealSnap.id, ...deal, ...dealPatch },
          buyerRefundAmt,
          sellerRefundAmt,
          buyerRefundedAmount: buyerRefundAmt,
          sellerRefundedAmount: sellerRefundAmt,
          faultParty,
          appliedAction,
          faultUidToRevoke,
          nextStatus,
          vehicleData: vehicleDataSnapshot,
        };
      });

      if (txResult.faultUidToRevoke) {
        await adminAuth.revokeRefreshTokens(txResult.faultUidToRevoke).catch(() => {});
      }

      if (txResult.nextStatus === 'cancelled_mutual') {
        await finalizeCompromisedAuctionReset(
          vehicleId,
          txResult.vehicleData || null,
          txResult.deal || {},
          now
        );
      }

      await writeAuditLog({
        action: 'DEAL_ADMIN_RESOLVED',
        actorUid: req.authUser!.uid,
        actorName: req.authUser!.name,
        targetCollection: 'deals',
        targetId: vehicleId,
        details: `Decision=${decision}; faultParty=${txResult.faultParty}; buyerRefund=₹${txResult.buyerRefundAmt}; sellerRefund=₹${txResult.sellerRefundAmt}; disciplinary=${txResult.appliedAction}; explanation=${cleanExplanation}`
      });

      const { vehicleData: _omitAdminVehicleData, nextStatus: _omitNextStatus, ...clientTxResult } = txResult;
      res.json({ success: true, ...clientTxResult });
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg === 'DEAL_NOT_FOUND') return res.status(404).json({ success: false, error: 'Deal not found.' });
      if (msg === 'ALREADY_RESOLVED') {
        return res.status(409).json({ success: false, error: 'This deal has already been resolved.' });
      }
      res.status(400).json({ success: false, error: msg || 'Failed to resolve deal review.' });
    }
  });

  // Per-user hourly rate limit for saved toast notifications (20 per hour; extra requests succeed silently without saving)
  const toastHourlyLimiterMap = new Map<string, number[]>();
  const TOAST_HOURLY_LIMIT = 20;
  const TOAST_HOURLY_WINDOW_MS = 60 * 60 * 1000;

  // Server-only Notification Center API endpoints (toast save, profile events, mark-all-seen, admin broadcast/send)
  app.post('/api/notifications/toast', generalApiLimiter, requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const cleanMessage = String(req.body?.message || '').trim().slice(0, 400);
      const cleanTitle = String(req.body?.title || '').trim().slice(0, 120);
      const rawType = String(req.body?.type || 'info').trim();
      const link = req.body?.link ? String(req.body.link).trim().slice(0, 200) : undefined;
      const vehicleId = req.body?.vehicleId ? String(req.body.vehicleId).trim().slice(0, 128) : undefined;
      const vehicleTitle = req.body?.vehicleTitle ? String(req.body.vehicleTitle).trim().slice(0, 180) : undefined;
      const vehicleImage = req.body?.vehicleImage ? String(req.body.vehicleImage).trim().slice(0, 1000) : undefined;

      if (!cleanMessage) {
        return res.status(400).json({ success: false, error: 'Toast message is required.' });
      }

      const now = Date.now();
      const cutoff = now - TOAST_HOURLY_WINDOW_MS;
      if (toastHourlyLimiterMap.size > 5000) {
        for (const [k, list] of toastHourlyLimiterMap.entries()) {
          const valid = list.filter((ts) => ts > cutoff);
          if (valid.length === 0) toastHourlyLimiterMap.delete(k);
          else toastHourlyLimiterMap.set(k, valid);
        }
      }
      const recentTimestamps = (toastHourlyLimiterMap.get(uid) || []).filter((ts) => ts > cutoff);
      if (recentTimestamps.length >= TOAST_HOURLY_LIMIT) {
        toastHourlyLimiterMap.set(uid, recentTimestamps);
        return res.json({ success: true, skipped: true });
      }
      recentTimestamps.push(now);
      toastHourlyLimiterMap.set(uid, recentTimestamps);

      const severity: 'info' | 'success' | 'warning' | 'error' =
        rawType === 'error' ? 'error' : rawType === 'warning' ? 'warning' : rawType === 'success' ? 'success' : 'info';

      const docId = await writeUserNotification(uid, {
        type: 'toast',
        title: cleanTitle || (severity === 'error' ? 'Alert' : severity === 'warning' ? 'Notice' : 'Update'),
        message: cleanMessage,
        createdAt: now,
        link,
        vehicleId,
        vehicleTitle,
        vehicleImage,
        severity,
      });

      res.json({ success: true, id: docId });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'Failed saving notification.' });
    }
  });

  app.post('/api/notifications/event', generalApiLimiter, requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const eventType = String(req.body?.eventType || '').trim();
      if (!['profile_updated', 'profile_image_updated'].includes(eventType)) {
        return res.status(400).json({ success: false, error: 'Unsupported eventType.' });
      }
      const userSnap = await adminDb.collection('users').doc(uid).get().catch(() => null);
      const userData = userSnap?.exists ? (userSnap.data() || {}) : {};
      const username = String(userData.username || req.authUser!.name || '');
      const avatarUrl = String(userData.avatarUrl || '');

      const isImage = eventType === 'profile_image_updated';
      const detail = String(req.body?.detail || '').trim().slice(0, 160);
      const docId = await writeUserNotification(uid, {
        type: eventType,
        title: isImage ? 'Profile Image Updated' : 'Profile Updated',
        message: detail || (isImage ? 'Your profile image was updated.' : 'Your profile details were updated.'),
        createdAt: Date.now(),
        link: 'profile',
        actorId: uid,
        actorUsername: username,
        actorAvatar: avatarUrl,
        severity: 'success',
      });

      res.json({ success: true, id: docId });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'Failed recording event notification.' });
    }
  });

  app.get('/api/notifications/my', generalApiLimiter, requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const limitNum = Math.min(50, Math.max(1, Number(req.query.limit || 30)));
      const beforeTs = Number(req.query.before || 0);

      let q = getUserNotificationCollection(uid)
        .orderBy('createdAt', 'desc')
        .limit(limitNum);

      if (Number.isFinite(beforeTs) && beforeTs > 0) {
        q = getUserNotificationCollection(uid)
          .orderBy('createdAt', 'desc')
          .startAfter(beforeTs)
          .limit(limitNum);
      }

      const snap = await q.get();
      const items = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Record<string, any>),
      }));

      res.json({
        success: true,
        items,
        hasMore: snap.size >= limitNum,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'Failed loading notifications.' });
    }
  });

  app.post('/api/notifications/mark-seen', generalApiLimiter, requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const id = String(req.body?.id || '').trim();
      if (!id || id.length > 160 || id.includes('/')) {
        return res.status(400).json({ success: false, error: 'Valid notification id is required.' });
      }
      const now = Date.now();
      const ref = getUserNotificationCollection(uid).doc(id);
      await ref.set({ read: true, readAt: now, seen: true, seenAt: now }, { merge: true });
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'Failed marking notification seen.' });
    }
  });

  app.delete('/api/notifications/:id', generalApiLimiter, requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const id = String(req.params?.id || '').trim();
      if (!id || id.length > 160 || id.includes('/')) {
        return res.status(400).json({ success: false, error: 'Valid notification id is required.' });
      }
      await getUserNotificationCollection(uid).doc(id).delete();
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'Failed deleting notification.' });
    }
  });

  app.post('/api/notifications/mark-all-seen', generalApiLimiter, requireAuth, async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const uid = req.authUser!.uid;
      const now = Date.now();
      const unseenSnap = await getUserNotificationCollection(uid)
        .where('read', '==', false)
        .limit(100)
        .get();

      if (!unseenSnap.empty) {
        const batch = adminDb.batch();
        for (const docSnap of unseenSnap.docs) {
          batch.update(docSnap.ref, { read: true, readAt: now, seen: true, seenAt: now });
        }
        await batch.commit();
      }

      void pruneExpiredUserNotifications(uid);
      res.json({ success: true, updatedCount: unseenSnap.size });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'Failed marking notifications seen.' });
    }
  });

  app.post('/api/admin/notifications/send', sensitiveLimiter, requireRole(STAFF_ROLES), async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const {
        targetUserId,
        type = 'admin_announcement',
        title = 'Update from Auksion',
        message = '',
        link,
        vehicleId,
        vehicleTitle,
        vehicleImage,
        severity = 'info',
      } = req.body || {};

      const cleanTargetId = String(targetUserId || '').trim();
      const cleanMessage = String(message || '').trim().slice(0, 600);
      if (!cleanTargetId || !cleanMessage) {
        return res.status(400).json({ success: false, error: 'targetUserId and message are required.' });
      }

      const id = await writeUserNotification(cleanTargetId, {
        type: String(type || 'admin_announcement'),
        title: String(title || 'Update from Auksion').slice(0, 140),
        message: cleanMessage,
        createdAt: Date.now(),
        link: link ? String(link) : undefined,
        vehicleId: vehicleId ? String(vehicleId) : undefined,
        vehicleTitle: vehicleTitle ? String(vehicleTitle) : undefined,
        vehicleImage: vehicleImage ? String(vehicleImage) : undefined,
        severity: ['info', 'success', 'warning', 'error'].includes(severity) ? severity : 'info',
      });

      res.json({ success: true, id });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'Failed sending notification.' });
    }
  });

  app.post('/api/admin/notifications/broadcast', sensitiveLimiter, requireRole(STAFF_ROLES), async (req, res) => {
    try {
      if (!(await requireAdminSdk(res))) return;
      const {
        targetAudience = 'all',
        notifType = 'admin_announcement',
        title = '',
        message = '',
        actionLink = 'home',
      } = req.body || {};

      const cleanTitle = String(title || '').trim().slice(0, 140);
      const cleanMessage = String(message || '').trim().slice(0, 600);
      if (!cleanTitle || !cleanMessage) {
        return res.status(400).json({ success: false, error: 'Title and message are required.' });
      }

      const usersSnap = await adminDb.collection('users').limit(500).get();
      const recipients = usersSnap.docs
        .map((d) => ({ id: d.id, ...(d.data() || {}) }) as Record<string, any>)
        .filter((u) => {
          if (u.isDeleted) return false;
          if (targetAudience === 'sellers') return Boolean(u.isVerified);
          if (targetAudience === 'admins') {
            return ['admin', 'finance', 'accountant', 'support', 'employee'].includes(String(u.role || ''));
          }
          if (targetAudience === 'bidders') {
            return u.role === 'user' || !u.role;
          }
          return true;
        });

      const now = Date.now();
      const mappedType =
        notifType === 'announcement'
          ? 'admin_announcement'
          : ['promo', 'alert', 'system', 'admin_announcement'].includes(notifType)
          ? notifType
          : 'admin_announcement';

      const CHUNK = 400;
      for (let i = 0; i < recipients.length; i += CHUNK) {
        const slice = recipients.slice(i, i + CHUNK);
        const batch = adminDb.batch();
        for (const u of slice) {
          setNotificationInBatch(batch, String(u.id), {
            type: mappedType,
            title: cleanTitle,
            message: cleanMessage,
            createdAt: now,
            link: String(actionLink || 'home'),
            broadcast: true,
            severity: notifType === 'alert' ? 'warning' : 'info',
          });
        }
        await batch.commit();
      }

      const histRef = adminDb.collection('broadcast_history').doc();
      const historyDoc = {
        id: histRef.id,
        title: cleanTitle,
        message: cleanMessage,
        targetAudience,
        notifType: mappedType,
        recipientCount: recipients.length,
        sentBy: req.authUser!.email || req.authUser!.name,
        sentAt: now,
      };
      await histRef.set(historyDoc);

      await writeAuditLog({
        action: 'DISPATCH_BROADCAST_NOTIFICATION',
        actorUid: req.authUser!.uid,
        actorName: req.authUser!.name,
        targetCollection: 'notifications',
        targetId: String(targetAudience),
        details: `Broadcast "${cleanTitle}" to ${recipients.length} users (${targetAudience})`
      });

      res.json({ success: true, recipientCount: recipients.length, historyItem: historyDoc });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err?.message || 'Failed broadcasting notifications.' });
    }
  });

  // Protect all unknown /api routes from falling through to HTML fallback
  app.use("/api", (req, res) => {
    res.status(404).json({ success: false, error: `API route not found: ${req.method} ${req.originalUrl}` });
  });

  app.use((err: any, req: any, res: any, next: any) => {
    if (req.originalUrl?.startsWith('/api') || req.path?.startsWith('/api')) {
      console.error("Express API error:", err);
      const status = Number(err?.status) || 500;
      const clientError = status >= 500 ? "Internal server error" : (err?.message || "Bad request");
      return res.status(status).json({ success: false, error: clientError });
    }
    next(err);
  });

  // Firebase Auth helper pages proxy: lets Google sign-in run on our own domain (auksion.store)
  // instead of *.firebaseapp.com. Harmless until "customAuthDomain" is set in firebase-applet-config.json.
  {
    let upstreamHost = '';
    try {
      upstreamHost = String(JSON.parse(fs.readFileSync(path.join(process.cwd(), 'firebase-applet-config.json'), 'utf8')).authDomain || '').trim();
    } catch {}
    if (upstreamHost.endsWith('.firebaseapp.com') || upstreamHost.endsWith('.web.app')) {
      app.use(['/__/auth', '/__/firebase'], async (req: any, res: any) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(405).end();
        try {
          const upstream = await fetch(`https://${upstreamHost}${req.originalUrl}`, { redirect: 'follow' });
          const body = Buffer.from(await upstream.arrayBuffer());
          res.status(upstream.status);
          for (const h of ['content-type', 'cache-control', 'content-language']) {
            const v = upstream.headers.get(h);
            if (v) res.setHeader(h, v);
          }
          res.send(body);
        } catch (e) {
          console.error('Auth proxy error:', (e as any)?.message || e);
          res.status(502).send('Auth helper unavailable');
        }
      });
    }
  }

  // Vite middleware for dev, static dist for prod
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, allowedHosts: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*all', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // In-memory active vehicles scheduler (0 DB reads on ticks; single-field isConcluded == false safety resync every 30m)
  async function syncActiveVehiclesFromDb() {
    if (!(await checkAdminDbAvailable())) return;
    const snap = await adminDb.collection('vehicles')
      .where('isConcluded', '==', false)
      .get();

    const nextMap = new Map<string, ActiveVehicleScheduleEntry>();
    const nextStarted = new Set<string>();

    for (const docSnap of snap.docs) {
      const v = docSnap.data() || {};
      const vid = docSnap.id;
      if (
        v.isDeleted ||
        v.isConcluded ||
        v.status === 'Sold' ||
        v.status === 'Ended' ||
        v.isBlacklisted ||
        v.status === 'Blacklisted'
      ) {
        continue;
      }
      const listingType = String(v.listingType || (v.status === 'Direct Sale' ? 'direct' : 'auction'));
      nextMap.set(vid, {
        endTime: toScheduleTimestamp(v.endTime),
        startTime: toScheduleTimestamp(v.startTime),
        expiresAt: toScheduleTimestamp(v.expiresAt),
        listingType,
        status: String(v.status || '')
      });
      if (
        v.hasStartedLive ||
        v.status === 'Live Auction' ||
        listingType === 'direct' ||
        v.status === 'Direct Sale'
      ) {
        nextStarted.add(vid);
      }
    }

    activeVehiclesMap.clear();
    for (const [vid, entry] of nextMap.entries()) {
      activeVehiclesMap.set(vid, entry);
    }
    startedLiveVehicleIds.clear();
    for (const vid of nextStarted) {
      startedLiveVehicleIds.add(vid);
    }
    hasInitialVehiclesSync = true;
    lastVehiclesSyncAt = Date.now();
  }

  // One live server-side listener on active vehicles: keeps the schedule map correct no matter
  // which route (or admin/client write) changed a vehicle. Costs 1 read per changed document only.
  let vehicleScheduleListenerStarted = false;
  function startVehicleScheduleListener() {
    if (vehicleScheduleListenerStarted) return;
    vehicleScheduleListenerStarted = true;
    try {
      adminDb.collection('vehicles').where('isConcluded', '==', false).onSnapshot(
        (snap) => {
          snap.docChanges().forEach((change) => {
            if (change.type === 'removed') {
              removeActiveVehicleFromMap(change.doc.id);
            } else {
              upsertActiveVehicleInMap(change.doc.id, change.doc.data() || {});
            }
          });
        },
        (err) => {
          vehicleScheduleListenerStarted = false;
          console.warn('[AuctionScheduler] Vehicle listener stopped, will retry on next resync:', (err as any)?.message || err);
        }
      );
    } catch (err) {
      vehicleScheduleListenerStarted = false;
      console.warn('[AuctionScheduler] Could not start vehicle listener:', err);
    }
  }

  async function processAuctionLifecycle() {
    if (lifecycleRunning) return;
    lifecycleRunning = true;
    try {
      if (!(await checkAdminDbAvailable())) return;
      const syncNow = Date.now();

      if (!hasInitialVehiclesSync || (syncNow - lastVehiclesSyncAt >= LIFECYCLE_RESYNC_INTERVAL_MS)) {
        try {
          await syncActiveVehiclesFromDb();
          startVehicleScheduleListener();
        } finally {
          lastVehiclesSyncAt = Date.now();
        }
      }

      const now = Date.now();
      const entries = Array.from(activeVehiclesMap.entries());

      for (const [vid, entry] of entries) {
        // (c) Direct sale 3-month expiration -> Blacklisted
        if (entry.listingType === 'direct' && entry.expiresAt !== null && entry.expiresAt <= now) {
          let outcome: { action: 'remove' } | { action: 'update'; data: Record<string, any> } | null = null;
          await adminDb.runTransaction(async (tx) => {
            const vRef = adminDb.collection('vehicles').doc(vid);
            const fresh = await tx.get(vRef);
            const fv = fresh.data();
            if (!fv || fv.isDeleted || fv.isBlacklisted || fv.status === 'Blacklisted' || fv.status === 'Sold' || fv.status === 'Ended' || fv.isConcluded) {
              outcome = { action: 'remove' };
              return;
            }
            if (fv.listingType !== 'direct' || !fv.expiresAt || Number(fv.expiresAt) > now) {
              outcome = { action: 'update', data: fv };
              return;
            }
            tx.update(vRef, { status: 'Blacklisted', isBlacklisted: true, isConcluded: true });
            if (fv.ownerId) {
              const blTitle = `${fv.year || ''} ${fv.make || ''} ${fv.model || ''}`.trim() || 'Vehicle';
              setNotificationInTx(tx, String(fv.ownerId), {
                type: 'vehicle_blacklisted',
                title: 'Vehicle Blacklisted (3-Month Limit)',
                message: `Your direct sale listing for ${blTitle} reached the 3-month limit without being sold.`,
                createdAt: now,
                link: `vehicle_${vid}`,
                vehicleId: vid,
                vehicleTitle: blTitle,
                severity: 'warning',
              });
            }
            outcome = { action: 'remove' };
          }).catch(() => {});

          if (outcome?.action === 'remove') {
            removeActiveVehicleFromMap(vid);
          } else if (outcome?.action === 'update') {
            upsertActiveVehicleInMap(vid, outcome.data);
          }
          continue;
        }

        // (b) Upcoming auctions ready to start Live
        if (
          entry.listingType !== 'direct' &&
          !startedLiveVehicleIds.has(vid) &&
          entry.status !== 'Pending Review' &&
          entry.status !== 'Rejected' &&
          entry.startTime !== null &&
          entry.startTime <= now
        ) {
          let outcome: { action: 'remove' } | { action: 'started'; vehicle?: Record<string, any>; updates?: Record<string, any>; promotedParticipant?: any } | { action: 'update'; data: Record<string, any> } | null = null;
          await adminDb.runTransaction(async (tx) => {
            const vRef = adminDb.collection('vehicles').doc(vid);
            const fresh = await tx.get(vRef);
            const fv = fresh.data();
            if (!fv || fv.isDeleted || fv.isConcluded || fv.status === 'Sold' || fv.status === 'Ended' || fv.isBlacklisted || fv.status === 'Blacklisted') {
              outcome = { action: 'remove' };
              return;
            }
            if (fv.listingType === 'direct' || fv.status === 'Direct Sale' || fv.status === 'Pending Review' || fv.status === 'Rejected') {
              outcome = { action: 'update', data: fv };
              return;
            }
            if (fv.hasStartedLive) {
              outcome = { action: 'started', vehicle: fv, updates: { status: fv.status || 'Live Auction', hasStartedLive: true } };
              return;
            }
            if (!fv.startTime || Number(fv.startTime) > now) {
              outcome = { action: 'update', data: fv };
              return;
            }

            const upcomingBids: any[] = Array.isArray(fv.upcomingBids) ? fv.upcomingBids : [];
            const lastPreBidder = upcomingBids.length > 0 ? upcomingBids[upcomingBids.length - 1] : null;
            const askingPrice = Number(fv.startingPrice || fv.currentBid || 0);
            const updates: Record<string, any> = {
              status: 'Live Auction',
              hasStartedLive: true
            };
            let promotedParticipant: { userId: string; username: string; vehicle: Record<string, any>; amount: number } | null = null;
            if (lastPreBidder && lastPreBidder.userId) {
              updates.firstBidderId = lastPreBidder.userId;
              updates.firstBidderUsername = lastPreBidder.username;
              updates.winningUserId = lastPreBidder.userId;
              updates.winningUsername = lastPreBidder.username;
              updates.currentBid = askingPrice;
              updates.liveParticipants = [lastPreBidder.userId];
              updates.bidUserIds = [lastPreBidder.userId];
              promotedParticipant = {
                userId: String(lastPreBidder.userId),
                username: String(lastPreBidder.username || 'member'),
                vehicle: fv,
                amount: askingPrice
              };

              tx.set(adminDb.collection('bids').doc(), {
                vehicleId: vid,
                userId: lastPreBidder.userId,
                username: lastPreBidder.username,
                amount: askingPrice,
                timestamp: now,
                type: 'first_bidder_from_upcoming'
              });

              const startTitle = `${fv.year || ''} ${fv.make || ''} ${fv.model || ''}`.trim() || 'Vehicle Auction';
              const startImgs = Array.isArray(fv.images) ? fv.images : [];
              const startImg = String(startImgs[Number(fv.coverImageIndex || 0)] || startImgs[0] || '');
              setNotificationInTx(tx, String(lastPreBidder.userId), {
                type: 'highest_bidder',
                title: 'You Are the 1st Bidder',
                message: `The auction for ${startTitle} is LIVE! You hold the opening lead at ₹${askingPrice.toLocaleString('en-IN')}.`,
                createdAt: now,
                channel: 'email',
                link: `vehicle_${vid}`,
                vehicleId: vid,
                vehicleTitle: startTitle,
                vehicleImage: startImg,
                amount: askingPrice,
                severity: 'success',
              }, `highest_${vid}_${lastPreBidder.userId}`);
            }
            tx.update(vRef, updates);
            outcome = { action: 'started', vehicle: fv, updates, promotedParticipant } as any;
          }).catch(() => {});

          if (outcome?.action === 'remove') {
            removeActiveVehicleFromMap(vid);
            continue;
          } else if (outcome?.action === 'started') {
            startedLiveVehicleIds.add(vid);
            const startedVehicle = (outcome as any)?.vehicle;
            const startedUpdates = (outcome as any)?.updates;
            if (startedVehicle && startedUpdates) {
              const mergedStarted = { ...startedVehicle, ...startedUpdates };
              upsertActiveVehicleInMap(vid, mergedStarted);
              patchLiveAuctionScheduleInMemory(vid, mergedStarted);
            }
            const promoted = (outcome as any)?.promotedParticipant;
            if (promoted) {
              void recordVehicleParticipantBid({
                vehicleId: vid,
                vehicle: promoted.vehicle,
                userId: promoted.userId,
                username: promoted.username,
                bidAmount: promoted.amount,
                now,
                isPreBid: false
              });
            }
            if (startedVehicle) {
              void notifyAuctionStartedSubscribers({
                vehicleId: vid,
                vehicle: startedVehicle,
                now,
              });
            }
          } else if (outcome?.action === 'update') {
            upsertActiveVehicleInMap(vid, outcome.data);
          }
        }

        // (a) Auctions at/past endTime -> Sold or Ended (flush pending batch immediately, then conclude ONE vehicle)
        if (entry.listingType !== 'direct' && entry.endTime !== null && entry.endTime <= now) {
          await flushAuctionImmediately(vid);
          let outcome:
            | { action: 'remove'; status: string; finalPrice: number; winningUserId: string | null; winningUsername: string | null }
            | { action: 'update'; data: Record<string, any> }
            | null = null;
          await adminDb.runTransaction(async (tx) => {
            const vRef = adminDb.collection('vehicles').doc(vid);
            const fresh = await tx.get(vRef);
            const fv = fresh.data();
            if (!fv || fv.isDeleted || fv.isConcluded || fv.status === 'Sold' || fv.status === 'Ended') {
              outcome = {
                action: 'remove',
                status: String(fv?.status || 'Ended'),
                finalPrice: Number(fv?.finalSoldPrice || fv?.currentBid || 0),
                winningUserId: fv?.winningUserId ? String(fv.winningUserId) : null,
                winningUsername: fv?.winningUsername ? String(fv.winningUsername) : null
              };
              return;
            }
            if (fv.listingType === 'direct' || fv.status === 'Direct Sale' || !fv.endTime || Number(fv.endTime) > now) {
              outcome = { action: 'update', data: fv };
              return;
            }

            const finalPrice = Number(fv.currentBid || 0);
            const isSold = Boolean(fv.winningUserId && finalPrice > 0);
            const commission = isSold ? Math.round(finalPrice * 0.001) : 0;
            const ownerId = fv.ownerId ? String(fv.ownerId) : '';
            const heldBidderId = String(fv.heldBidderId || fv.winningUserId || '').trim();
            const heldAmount = Math.max(0, Number(fv.heldAmount || 0));
            const dealRef = adminDb.collection('deals').doc(vid);

            // Perform ALL reads BEFORE any writes inside the transaction
            const [ownerState, heldBidderState, dealSnap] = await Promise.all([
              isSold && ownerId ? readUserMergedInTx(tx, ownerId) : Promise.resolve(null),
              heldBidderId && heldAmount > 0 && heldBidderId !== ownerId
                ? readUserMergedInTx(tx, heldBidderId)
                : Promise.resolve(null),
              isSold ? tx.get(dealRef) : Promise.resolve(null)
            ]);

            if (isSold && ownerState && commission > 0) {
              const ownerBal = Number(ownerState.merged.deposits || 0);
              const deductedCommission = Math.min(ownerBal, commission);
              const unpaidCommission = commission - deductedCommission;
              const nextBal = ownerBal - deductedCommission;
              const prevDebt = Math.max(0, Number(ownerState.merged.commissionDebt || 0));
              const ownerPatch: Record<string, any> = {
                deposits: nextBal,
                commissionDebt: prevDebt + unpaidCommission,
                totalCommissionPaid: (Number(ownerState.merged.totalCommissionPaid) || 0) + deductedCommission
              };
              if (heldBidderId === ownerId && heldAmount > 0) {
                ownerPatch.heldDeposits = Math.max(0, Number(ownerState.merged.heldDeposits || 0) - heldAmount);
              }
              tx.set(ownerState.privRef, ownerPatch, { merge: true });
              tx.set(adminDb.collection('transactions').doc(), {
                userId: ownerId,
                username: ownerState.merged.username || fv.ownerUsername || 'Seller',
                type: 'commission_fee',
                channel: 'ct_collection',
                amount: deductedCommission,
                pendingCommissionDebt: unpaidCommission,
                description: `0.1% Auto-Concluded Sales Commission for ${fv.year} ${fv.make} ${fv.model}${unpaidCommission > 0 ? ` (₹${unpaidCommission.toLocaleString()} pending debt)` : ''}`,
                timestamp: now,
                status: unpaidCommission > 0 ? 'partial_debt' : 'success',
                balanceAfter: nextBal
              });
            }

            if (heldBidderState && heldAmount > 0) {
              const prevHeld = Math.max(0, Number(heldBidderState.merged.heldDeposits || 0));
              tx.set(heldBidderState.privRef, {
                heldDeposits: Math.max(0, prevHeld - heldAmount)
              }, { merge: true });
            }

            tx.update(vRef, {
              status: isSold ? 'Sold' : 'Ended',
              isConcluded: true,
              hasStartedLive: true,
              concludedAt: now,
              heldAmount: 0,
              ...(isSold ? { finalSoldPrice: finalPrice, commissionAmount: commission } : {})
            });

            const endTitle = `${fv.year || ''} ${fv.make || ''} ${fv.model || ''}`.trim() || 'Vehicle Auction';
            const endImgs = Array.isArray(fv.images) ? fv.images : [];
            const endImg = String(endImgs[Number(fv.coverImageIndex || 0)] || endImgs[0] || '');

            if (isSold && fv.winningUserId) {
              setNotificationInTx(tx, String(fv.winningUserId), {
                type: 'auction_won',
                title: 'You Won the Auction!',
                message: `You won ${endTitle} with ₹${finalPrice.toLocaleString('en-IN')}.`,
                createdAt: now,
                link: `vehicle_${vid}`,
                vehicleId: vid,
                vehicleTitle: endTitle,
                vehicleImage: endImg,
                amount: finalPrice,
                severity: 'success',
              }, `won_${vid}`);

              if (ownerId) {
                setNotificationInTx(tx, ownerId, {
                  type: 'auction_ended_sold',
                  title: 'Your Auction Ended (Sold)',
                  message: `${endTitle} sold to @${fv.winningUsername || 'Buyer'} for ₹${finalPrice.toLocaleString('en-IN')}.`,
                  createdAt: now,
                  link: `vehicle_${vid}`,
                  actorId: String(fv.winningUserId),
                  actorUsername: String(fv.winningUsername || 'Buyer'),
                  vehicleId: vid,
                  vehicleTitle: endTitle,
                  vehicleImage: endImg,
                  amount: finalPrice,
                  severity: 'success',
                }, `ended_${vid}`);
              }

              const otherLosers: string[] = Array.isArray(fv.liveParticipants)
                ? fv.liveParticipants.filter((pid: string) => pid && pid !== fv.winningUserId && pid !== ownerId)
                : [];
              for (const loserId of otherLosers) {
                setNotificationInTx(tx, String(loserId), {
                  type: 'auction_lost',
                  title: 'Auction Ended',
                  message: `${endTitle} ended. @${fv.winningUsername || 'Another participant'} won at ₹${finalPrice.toLocaleString('en-IN')}.`,
                  createdAt: now,
                  link: `vehicle_${vid}`,
                  vehicleId: vid,
                  vehicleTitle: endTitle,
                  vehicleImage: endImg,
                  amount: finalPrice,
                  severity: 'info',
                }, `lost_${vid}`);
              }

              const winnerId = String(fv.winningUserId || '').trim();
              if (winnerId && ownerId && winnerId !== ownerId && finalPrice > 0 && dealSnap) {
                writeDealCreatedInTx(tx, {
                  vehicleId: vid,
                  vehicle: fv,
                  buyerId: winnerId,
                  buyerUsername: String(fv.winningUsername || heldBidderState?.merged?.username || 'Buyer'),
                  sellerId: ownerId,
                  sellerUsername: String(ownerState?.merged?.username || fv.ownerUsername || 'Seller'),
                  finalPrice,
                  now,
                  dealExists: dealSnap.exists
                });
              }
            } else if (!isSold && ownerId) {
              setNotificationInTx(tx, ownerId, {
                type: 'auction_ended_unsold',
                title: 'Your Auction Ended (Unsold)',
                message: `Your auction for ${endTitle} ended with no winning bid.`,
                createdAt: now,
                link: `vehicle_${vid}`,
                vehicleId: vid,
                vehicleTitle: endTitle,
                vehicleImage: endImg,
                severity: 'warning',
              }, `ended_${vid}`);
            }
            outcome = {
              action: 'remove',
              status: isSold ? 'Sold' : 'Ended',
              finalPrice,
              winningUserId: fv.winningUserId ? String(fv.winningUserId) : null,
              winningUsername: fv.winningUsername ? String(fv.winningUsername) : null
            };
          }).catch(() => {});

          if (outcome?.action === 'remove') {
            removeActiveVehicleFromMap(vid);
            notifyAuctionConcluded(vid, {
              status: outcome.status,
              finalPrice: outcome.finalPrice,
              winningUserId: outcome.winningUserId,
              winningUsername: outcome.winningUsername
            });
          } else if (outcome?.action === 'update') {
            upsertActiveVehicleInMap(vid, outcome.data);
          }
        }
      }
    } catch (err) {
      if (isFirestoreNotFoundOrDeniedError(err)) {
        markAdminDbUnavailable(err);
      } else {
        console.warn('[AuctionScheduler] Tick warning:', err);
      }
    } finally {
      lifecycleRunning = false;
      scheduleNextLifecycleTick();
    }
  }

  async function ensureBootstrapAdmins() {
    try {
      const dbAvailable = await checkAdminDbAvailable();
      if (!dbAvailable) return;
      const emails = getBootstrapAdminEmails();
      for (const email of emails) {
        try {
          const fbUser = await adminAuth.getUserByEmail(email);
          if (!fbUser || fbUser.disabled) continue;
          const isVerified = fbUser.emailVerified === true;
          if (!isVerified) continue;

          const userRef = adminDb.collection('users').doc(fbUser.uid);
          const userSnap = await userRef.get();
          if (!userSnap.exists || userSnap.data()?.role !== 'admin') {
            await userRef.set({ role: 'admin' }, { merge: true });
          }

          const existingClaims = (fbUser.customClaims || {}) as Record<string, any>;
          if (existingClaims.role !== 'admin' || existingClaims.admin !== true) {
            await adminAuth.setCustomUserClaims(fbUser.uid, {
              ...existingClaims,
              role: 'admin',
              admin: true
            });
          }
          console.log(`[BootstrapAdmin] Verified admin privileges synced for ${email}`);
        } catch (err: any) {
          if (isFirestoreNotFoundOrDeniedError(err)) {
            markAdminDbUnavailable(err);
            return;
          }
          if (err?.code !== 'auth/user-not-found') {
            console.warn(`[BootstrapAdmin] Sync skipped for ${email}:`, err?.message || err);
          }
        }
      }
    } catch (err) {
      if (isFirestoreNotFoundOrDeniedError(err)) {
        markAdminDbUnavailable(err);
      } else {
        console.warn('[BootstrapAdmin] Startup check failed:', err);
      }
    }
  }

  // Startup reconciliation: backfill missing profiles/locks from Auth & sessions, and resolve any duplicates
  async function reconcileUniqueUsernames() {
    try {
      const dbAvailable = await checkAdminDbAvailable();
      if (!dbAvailable) return;

      const [usersSnap, usernamesSnap] = await Promise.all([
        adminDb.collection('users').get(),
        adminDb.collection('usernames').get()
      ]);

      const firestoreUsersMap = new Map<string, Record<string, any>>();
      usersSnap.docs.forEach((d) => firestoreUsersMap.set(d.id, d.data() || {}));

      // Also gather known users from Firebase Auth + serverState.sessions + serverState.users
      const candidateSeedMap = new Map<string, { fullName?: string; email?: string; avatarUrl?: string; role?: string; createdAt?: number; preferredUsername?: string }>();

      for (const [uid, u] of Object.entries(serverState.users || {})) {
        candidateSeedMap.set(uid, {
          fullName: (u as any)?.fullName,
          preferredUsername: (u as any)?.username,
          createdAt: Number((u as any)?.createdAt || 0) || undefined
        });
      }

      for (const sess of Object.values(serverState.sessions || {})) {
        const s = sess as Record<string, any>;
        const suid = String(s?.userId || '').trim();
        if (!suid) continue;
        const prev = candidateSeedMap.get(suid) || {};
        candidateSeedMap.set(suid, {
          ...prev,
          fullName: prev.fullName || (s.username ? String(s.username) : undefined),
          email: prev.email || (s.email ? String(s.email).toLowerCase().trim() : undefined),
          role: prev.role || (s.role ? String(s.role) : undefined),
          createdAt: prev.createdAt || Number(s.loginTime || s.lastActiveAt || 0) || undefined
        });
      }

      if (isAdminAuthIamAvailable()) {
        try {
          const listRes = await adminAuth.listUsers(1000);
          for (const fbUser of listRes.users) {
            if (fbUser.disabled) continue;
            const prev = candidateSeedMap.get(fbUser.uid) || {};
            candidateSeedMap.set(fbUser.uid, {
              ...prev,
              fullName: prev.fullName || fbUser.displayName || fbUser.email?.split('@')[0] || 'User',
              email: prev.email || fbUser.email?.toLowerCase().trim(),
              avatarUrl: prev.avatarUrl || fbUser.photoURL || undefined,
              createdAt: prev.createdAt || (fbUser.metadata?.creationTime ? Date.parse(fbUser.metadata.creationTime) : undefined)
            });
          }
        } catch {
          markAdminAuthIamUnavailable();
        }
      }

      const bootstrapEmails = getBootstrapAdminEmails();
      const now = Date.now();
      const allKnownUids = new Set<string>([...firestoreUsersMap.keys(), ...candidateSeedMap.keys()]);

      const existingLocks = new Map<string, string>();
      usernamesSnap.docs.forEach((d) => {
        const uid = String(d.data()?.uid || '').trim();
        if (uid) existingLocks.set(d.id, uid);
      });

      const takenNames = new Map<string, string>(); // normalized username -> uid
      const batch = adminDb.batch();
      let changes = 0;

      // Clean orphaned locks where user is no longer known
      for (const [uname, lockUid] of existingLocks.entries()) {
        if (!allKnownUids.has(lockUid)) {
          batch.delete(adminDb.collection('usernames').doc(uname));
          existingLocks.delete(uname);
          changes++;
        }
      }

      const sortedEntries = Array.from(allKnownUids)
        .map((uid) => ({
          uid,
          fsData: firestoreUsersMap.get(uid) || null,
          seed: candidateSeedMap.get(uid) || {}
        }))
        .sort((a, b) => Number(a.fsData?.createdAt || a.seed.createdAt || now) - Number(b.fsData?.createdAt || b.seed.createdAt || now));

      for (const { uid, fsData, seed } of sortedEntries) {
        if (fsData?.isDeleted) continue;
        const emailLower = (seed.email || '').toLowerCase().trim();
        const isAdminSeed = Boolean(emailLower && bootstrapEmails.has(emailLower));
        const rawSource = String(
          fsData?.username ||
          seed.preferredUsername ||
          fsData?.fullName ||
          seed.fullName ||
          emailLower.split('@')[0] ||
          `user_${uid.slice(0, 6)}`
        );
        const base = buildUniqueUsernameBase(rawSource);
        let chosen = base;
        let suffix = 2;
        while (takenNames.has(chosen) && takenNames.get(chosen) !== uid) {
          chosen = buildSuffixedUsername(base, suffix++);
        }
        takenNames.set(chosen, uid);

        if (!fsData) {
          const newUserDoc: Record<string, any> = {
            id: uid,
            username: chosen,
            fullName: seed.fullName || emailLower.split('@')[0] || chosen,
            avatarUrl: seed.avatarUrl || `https://i.pravatar.cc/150?u=${uid}`,
            isVerified: false,
            verificationStatus: 'unverified',
            followers: 0,
            following: 0,
            followingIds: [],
            followersIds: [],
            bio: 'New member at Auksion.',
            role: isAdminSeed ? 'admin' : (seed.role || 'user'),
            hasStockInsightsAccess: false,
            createdAt: seed.createdAt || now,
            agreedToTerms: true,
            agreedToTermsAt: seed.createdAt || now
          };
          batch.set(adminDb.collection('users').doc(uid), newUserDoc, { merge: true });
          batch.set(adminDb.collection('user_private').doc(uid), {
            email: emailLower,
            deposits: 0,
            suspensionStatus: 'none',
            isDeleted: false,
            isRevoked: false,
            ...(serverState.users[uid]?.createdCountry ? { createdCountry: serverState.users[uid].createdCountry } : {}),
            ...(serverState.users[uid]?.createdState ? { createdState: serverState.users[uid].createdState } : {}),
            ...(serverState.users[uid]?.createdDistrict ? { createdDistrict: serverState.users[uid].createdDistrict } : {})
          }, { merge: true });
          serverState.users[uid] = { ...(serverState.users[uid] || {}), ...newUserDoc };
          changes++;
        } else {
          const storedUsername = String(fsData.username || '').trim();
          if (storedUsername !== chosen) {
            batch.update(adminDb.collection('users').doc(uid), { username: chosen });
            changes++;
          }
          serverState.users[uid] = { ...(serverState.users[uid] || {}), ...fsData, id: uid, username: chosen };
        }

        if (existingLocks.get(chosen) !== uid) {
          batch.set(adminDb.collection('usernames').doc(chosen), { uid, updatedAt: now }, { merge: true });
          changes++;
        }
      }

      if (changes > 0) {
        await batch.commit();
        persistLocalState();
        console.log(`[UniqueUsernames] Reconciled ${changes} user profile/lock records on startup.`);
      }
    } catch (err) {
      if (isFirestoreNotFoundOrDeniedError(err)) {
        markAdminDbUnavailable(err);
      } else {
        console.warn('[UniqueUsernames] Startup reconciliation notice:', err);
      }
    }
  }

  async function runDailyMaintenanceScans() {
    try {
      const dbAvailable = await checkAdminDbAvailable();
      if (!dbAvailable) return;

      const maintRef = adminDb.collection('system').doc('maintenance');
      const maintSnap = await maintRef.get();
      const lastRun = Number(maintSnap.data()?.lastRun || 0);
      const now = Date.now();

      if (lastRun > 0 && now - lastRun < MAINTENANCE_SCAN_INTERVAL_MS) {
        return;
      }

      await cleanupUserPrivatePrivilegedFields();
      await reconcileUniqueUsernames();

      const completedAt = Date.now();
      await maintRef.set({ lastRun: completedAt, updatedAt: completedAt }, { merge: true });
    } catch (err) {
      if (isFirestoreNotFoundOrDeniedError(err)) {
        markAdminDbUnavailable(err);
      } else {
        console.warn('[Maintenance] Daily startup scan notice:', err);
      }
    }
  }

  // Run startup bootstrap admin sync, 24h-throttled maintenance scans, 60-day notification cleaner & auction scheduler
  setTimeout(() => {
    ensureBootstrapAdmins().catch(() => {});
    runDailyMaintenanceScans().catch(() => {});
    processAuctionLifecycle().catch(() => {});
    startNotificationCleanupScheduler();
  }, 5000);

  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });

  const gracefulFlushAndExit = () => {
    void flushAllPendingAuctions().finally(() => {
      server.close(() => process.exit(0));
    });
  };
  process.once('SIGTERM', gracefulFlushAndExit);
  process.once('SIGINT', gracefulFlushAndExit);
}

startServer();
