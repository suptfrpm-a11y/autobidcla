import fs from 'fs';
import { isDisposableEmail, DISPOSABLE_EMAIL_MESSAGE } from './emailPolicy';
import path from 'path';
import type express from 'express';
import { initializeApp, getApps, cert, applicationDefault, App } from 'firebase-admin/app';
import { getAuth, DecodedIdToken } from 'firebase-admin/auth';
import { getFirestore, Firestore, FieldValue, WriteBatch } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

interface FirebaseWebConfig {
  projectId: string;
  apiKey?: string;
  storageBucket?: string;
  firestoreDatabaseId?: string;
}

function loadFirebaseWebConfig(): FirebaseWebConfig {
  try {
    const configPath = path.join(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      return JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    }
  } catch (err) {
    console.warn('[FirebaseAdmin] Could not read firebase-applet-config.json:', err);
  }
  return {
    projectId: process.env.FIREBASE_PROJECT_ID || 'autobidone',
    apiKey: process.env.FIREBASE_API_KEY,
    storageBucket: process.env.FIREBASE_STORAGE_BUCKET,
    firestoreDatabaseId: process.env.FIREBASE_DATABASE_ID || ''
  };
}

export const firebaseWebConfig = loadFirebaseWebConfig();

let adminApp: App;
let hasExplicitServiceAccount = false;

function initAdminApp(): App {
  if (getApps().length > 0) {
    return getApps()[0];
  }

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (serviceAccountJson) {
    try {
      const parsed = JSON.parse(serviceAccountJson);
      hasExplicitServiceAccount = true;
      return initializeApp({
        credential: cert(parsed),
        projectId: parsed.project_id || firebaseWebConfig.projectId,
        storageBucket: firebaseWebConfig.storageBucket
      });
    } catch (err) {
      console.error('[FirebaseAdmin] Invalid FIREBASE_SERVICE_ACCOUNT_JSON:', err);
    }
  }

  // Fallback to Application Default Credentials (works on Cloud Run / GCP when IAM is granted)
  // or projectId-only mode (supports verifyIdToken via Google public JWKS certificates)
  try {
    return initializeApp({
      credential: applicationDefault(),
      projectId: firebaseWebConfig.projectId,
      storageBucket: firebaseWebConfig.storageBucket
    });
  } catch {
    return initializeApp({
      projectId: firebaseWebConfig.projectId,
      storageBucket: firebaseWebConfig.storageBucket
    });
  }
}

adminApp = initAdminApp();

export const adminAuth = getAuth(adminApp);

const dbId =
  firebaseWebConfig.firestoreDatabaseId &&
  firebaseWebConfig.firestoreDatabaseId.trim() &&
  firebaseWebConfig.firestoreDatabaseId !== '(default)'
    ? firebaseWebConfig.firestoreDatabaseId.trim()
    : undefined;

export const adminDb: Firestore = dbId ? getFirestore(adminApp, dbId) : getFirestore(adminApp);
export const adminStorage = getStorage(adminApp);
export { FieldValue };

let serverWritesThisMinute = 0;
let writeMetricsInstalled = false;

export function recordServerFirestoreWrites(count: number): void {
  if (Number.isFinite(count) && count > 0) {
    serverWritesThisMinute += Math.floor(count);
  }
}

function installServerWriteMetrics(): void {
  if (writeMetricsInstalled) return;
  writeMetricsInstalled = true;

  const proto = WriteBatch?.prototype as any;
  if (proto && typeof proto._commit === 'function' && !proto._commit.__autobidWriteWrapped) {
    const origCommit = proto._commit;
    const wrappedCommit = async function (this: any, ...args: any[]) {
      const res = await origCommit.apply(this, args);
      try {
        if (!this?._firestore || this._firestore === adminDb) {
          const opCount = Number(
            this?._opCount ?? (Array.isArray(this?._writes) ? this._writes.length : 0)
          );
          if (opCount > 0) {
            recordServerFirestoreWrites(opCount);
          }
        }
      } catch {
        // Never disrupt Firestore commit on telemetry error
      }
      return res;
    };
    (wrappedCommit as any).__autobidWriteWrapped = true;
    proto._commit = wrappedCommit;
  }

  const minuteTimer = setInterval(() => {
    const total = serverWritesThisMinute;
    serverWritesThisMinute = 0;
    console.log(`[WRITES/MIN] totalWrites=${total}`);
  }, 60_000);
  if (typeof minuteTimer.unref === 'function') {
    minuteTimer.unref();
  }
}

installServerWriteMetrics();

let adminDbStatusChecked = false;
let adminDbAvailable = false;
let adminDbCheckedAt = 0;
let adminDbCheckPromise: Promise<boolean> | null = null;
let loggedAdminDbUnavailable = false;
const ADMIN_DB_RECHECK_MS = 5 * 60 * 1000;
const ADMIN_SDK_PROBE_TIMEOUT_MS = 2000;
const REST_FALLBACK_TIMEOUT_MS = 3500;

let adminAuthIamStatusChecked = false;
let adminAuthIamAvailable = false;
let adminAuthIamCheckedAt = 0;

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = REST_FALLBACK_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function isFirestoreNotFoundOrDeniedError(err: any): boolean {
  const code = err?.code;
  if (code === 5 || code === 7 || code === 16) return true;
  const msg = String(err?.message || '').toLowerCase();
  return (
    msg.includes('not_found') ||
    msg.includes('not found') ||
    msg.includes('does not exist') ||
    msg.includes('permission_denied') ||
    msg.includes('permission denied') ||
    msg.includes('unauthenticated') ||
    msg.includes('could not load the default credentials') ||
    msg.includes('timed out')
  );
}

export function markAdminDbUnavailable(err?: any) {
  adminDbAvailable = false;
  adminDbStatusChecked = true;
  adminDbCheckedAt = Date.now();
  if (!hasExplicitServiceAccount) {
    adminAuthIamAvailable = false;
    adminAuthIamStatusChecked = true;
    adminAuthIamCheckedAt = adminDbCheckedAt;
  }
  if (!loggedAdminDbUnavailable) {
    loggedAdminDbUnavailable = true;
    const reason = err?.message || err || 'Firestore Admin access unavailable';
    console.info(`[FirebaseAdmin] Admin Firestore inactive (using fallback/client rules): ${reason}`);
  }
}

export function isAdminAuthIamAvailable(): boolean {
  if (hasExplicitServiceAccount) return true;
  const now = Date.now();
  if (adminAuthIamStatusChecked) {
    if (adminAuthIamAvailable) return true;
    if (now - adminAuthIamCheckedAt < ADMIN_DB_RECHECK_MS) return false;
  }
  if (adminDbStatusChecked && !adminDbAvailable && now - adminDbCheckedAt < ADMIN_DB_RECHECK_MS) {
    return false;
  }
  return true;
}

export function markAdminAuthIamUnavailable() {
  if (hasExplicitServiceAccount) return;
  adminAuthIamAvailable = false;
  adminAuthIamStatusChecked = true;
  adminAuthIamCheckedAt = Date.now();
}

export async function checkAdminDbAvailable(): Promise<boolean> {
  const now = Date.now();
  if (adminDbStatusChecked) {
    if (adminDbAvailable) return true;
    if (now - adminDbCheckedAt < ADMIN_DB_RECHECK_MS) return false;
  }

  if (adminDbCheckPromise) {
    return adminDbCheckPromise;
  }

  adminDbCheckPromise = (async () => {
    try {
      await withTimeout(
        adminDb.collection('settings').doc('app_config').get(),
        ADMIN_SDK_PROBE_TIMEOUT_MS,
        'Admin Firestore probe'
      );
      adminDbAvailable = true;
      adminDbStatusChecked = true;
      adminDbCheckedAt = Date.now();
      return true;
    } catch (err: any) {
      markAdminDbUnavailable(err);
      return false;
    } finally {
      adminDbCheckPromise = null;
    }
  })();

  return adminDbCheckPromise;
}

export interface AuthenticatedContext {
  uid: string;
  email: string;
  name: string;
  role: string;
  claims: Record<string, any>;
  token: string;
  userDoc: Record<string, any> | null;
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthenticatedContext;
    }
  }
}

const BUILTIN_BOOTSTRAP_ADMIN_EMAILS = ['mmwajnnd@gmail.com'];

export function getBootstrapAdminEmails(): Set<string> {
  const raw = process.env.ADMIN_BOOTSTRAP_EMAILS || '';
  const combined = [...BUILTIN_BOOTSTRAP_ADMIN_EMAILS, ...raw.split(',')];
  return new Set(
    combined
      .map(s => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

/**
 * Fetches the authoritative user profile from Firestore using Admin SDK
 * or fallback to Firestore REST API using the caller's own verified ID token.
 */
export async function fetchUserDocAuthoritative(
  uid: string,
  callerIdToken?: string
): Promise<Record<string, any> | null> {
  const dbOk = await checkAdminDbAvailable();
  if (dbOk) {
    try {
      const [pubSnap, privSnap] = await withTimeout(
        Promise.all([
          adminDb.collection('users').doc(uid).get(),
          adminDb.collection('user_private').doc(uid).get()
        ]),
        ADMIN_SDK_PROBE_TIMEOUT_MS,
        'Admin user lookup'
      );
      if (pubSnap.exists || privSnap.exists) {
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
        return {
          id: uid,
          ...pubData,
          ...safePrivData
        };
      }
      return null;
    } catch (err) {
      if (isFirestoreNotFoundOrDeniedError(err)) {
        markAdminDbUnavailable(err);
      }
      // Fallback to caller-scoped Firestore REST API below
    }
  }

  if (callerIdToken) {
    try {
      const dbSegment = dbId || '(default)';
      const pubUrl = `https://firestore.googleapis.com/v1/projects/${firebaseWebConfig.projectId}/databases/${encodeURIComponent(dbSegment)}/documents/users/${encodeURIComponent(uid)}`;
      const privUrl = `https://firestore.googleapis.com/v1/projects/${firebaseWebConfig.projectId}/databases/${encodeURIComponent(dbSegment)}/documents/user_private/${encodeURIComponent(uid)}`;
      const [pubRes, privRes] = await Promise.all([
        fetchWithTimeout(pubUrl, { headers: { Authorization: `Bearer ${callerIdToken}` } }),
        fetchWithTimeout(privUrl, { headers: { Authorization: `Bearer ${callerIdToken}` } })
      ]);
      const pubData = pubRes.ok ? parseFirestoreRestDoc(uid, await pubRes.json()) : null;
      const privData = privRes.ok ? parseFirestoreRestDoc(uid, await privRes.json()) : null;
      if (pubData || privData) {
        const {
          role: _privRole,
          isVerified: _privIsVerified,
          verificationStatus: _privVerificationStatus,
          hasStockInsightsAccess: _privHasStockInsightsAccess,
          stockInsightsUnlockedAt: _privStockInsightsUnlockedAt,
          ...safePrivData
        } = privData || {};
        return { id: uid, ...(pubData || {}), ...safePrivData };
      }
    } catch {
      // Ignore network fallback failures
    }
  }
  return null;
}

function parseFirestoreValue(val: any): any {
  if (!val || typeof val !== 'object') return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    return Array.isArray(val.arrayValue?.values)
      ? val.arrayValue.values.map(parseFirestoreValue)
      : [];
  }
  if ('mapValue' in val) {
    const obj: Record<string, any> = {};
    const fields = val.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      obj[k] = parseFirestoreValue(v);
    }
    return obj;
  }
  return undefined;
}

function parseFirestoreRestDoc(id: string, docJson: any): Record<string, any> {
  const out: Record<string, any> = { id };
  const fields = docJson?.fields || {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = parseFirestoreValue(v);
  }
  return out;
}

function toFirestoreValue(val: any): Record<string, any> {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFirestoreValue) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export async function patchFirestoreDocViaRest(
  collectionName: string,
  docId: string,
  data: Record<string, any>,
  callerIdToken: string
): Promise<{ ok: boolean; status: number; error?: string }> {
  const dbSegment = dbId || '(default)';
  const entries = Object.entries(data).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return { ok: true, status: 200 };

  const params = entries
    .map(([k]) => `updateMask.fieldPaths=${encodeURIComponent(k)}`)
    .join('&');
  const url = `https://firestore.googleapis.com/v1/projects/${firebaseWebConfig.projectId}/databases/${encodeURIComponent(dbSegment)}/documents/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}?${params}`;

  const fields: Record<string, any> = {};
  for (const [k, v] of entries) {
    fields[k] = toFirestoreValue(v);
  }

  const res = await fetchWithTimeout(
    url,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${callerIdToken}`
      },
      body: JSON.stringify({ fields })
    },
    5000
  );

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    return { ok: false, status: res.status, error: text || `Firestore REST HTTP ${res.status}` };
  }
  recordServerFirestoreWrites(1);
  return { ok: true, status: res.status };
}

export async function listCollectionViaRest(
  collectionName: string,
  callerIdToken?: string,
  maxDocs = 1000
): Promise<any[]> {
  if (!callerIdToken || !firebaseWebConfig.projectId) return [];
  const dbSegment = dbId || '(default)';
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${firebaseWebConfig.projectId}/databases/${encodeURIComponent(dbSegment)}/documents/${encodeURIComponent(collectionName)}`;
  const results: any[] = [];
  let pageToken = '';

  try {
    while (results.length < maxDocs) {
      const pageSize = Math.min(300, maxDocs - results.length);
      const url = pageToken
        ? `${baseUrl}?pageSize=${pageSize}&pageToken=${encodeURIComponent(pageToken)}`
        : `${baseUrl}?pageSize=${pageSize}`;
      const res = await fetchWithTimeout(url, {
        headers: { Authorization: `Bearer ${callerIdToken}` }
      }, 5000);
      if (!res.ok) break;
      const payload: any = await res.json();
      const docs = Array.isArray(payload?.documents) ? payload.documents : [];
      for (const docJson of docs) {
        const nameParts = String(docJson?.name || '').split('/');
        const docId = nameParts[nameParts.length - 1] || '';
        if (docId) {
          results.push(parseFirestoreRestDoc(docId, docJson));
        }
      }
      if (!payload?.nextPageToken || docs.length === 0) break;
      pageToken = String(payload.nextPageToken);
    }
  } catch {
    // Ignore transient REST read errors
  }

  return results;
}

export async function verifyIdTokenStrict(token: string, checkRevoked = false): Promise<DecodedIdToken> {
  const effectiveCheckRevoked = checkRevoked && isAdminAuthIamAvailable();
  try {
    return await withTimeout(
      adminAuth.verifyIdToken(token, effectiveCheckRevoked),
      REST_FALLBACK_TIMEOUT_MS,
      'verifyIdToken'
    );
  } catch (adminErr: any) {
    // Do not fall back to unrevoked lookup when explicit token revocation was detected
    if (adminErr?.code === 'auth/id-token-revoked' || adminErr?.code === 'auth/user-disabled') {
      throw adminErr;
    }
    if (effectiveCheckRevoked) {
      markAdminAuthIamUnavailable();
    }
    // Fallback verification via Google Identity Toolkit accounts:lookup (only when Admin SDK ADC is absent)
    if (!hasExplicitServiceAccount && firebaseWebConfig.apiKey) {
      const res = await fetchWithTimeout(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseWebConfig.apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken: token })
        }
      );
      if (res.ok) {
        const data: any = await res.json();
        const fbUser = data?.users?.[0];
        if (fbUser?.localId && !fbUser.disabled) {
          let customAttrs: Record<string, any> = {};
          try {
            if (fbUser.customAttributes) {
              customAttrs = JSON.parse(fbUser.customAttributes);
            }
          } catch {}
          let jwtPayload: Record<string, any> = {};
          try {
            const parts = token.split('.');
            if (parts.length === 3) {
              jwtPayload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
            }
          } catch {}
          const fallbackProvider =
            jwtPayload?.firebase?.sign_in_provider ||
            (Array.isArray(fbUser.providerUserInfo) && fbUser.providerUserInfo.length === 1
              ? fbUser.providerUserInfo[0]?.providerId
              : undefined);
          return {
            uid: fbUser.localId,
            sub: fbUser.localId,
            email: fbUser.email,
            email_verified: fbUser.emailVerified,
            phone_number: fbUser.phoneNumber,
            name: fbUser.displayName,
            firebase: jwtPayload.firebase || (fallbackProvider ? { sign_in_provider: fallbackProvider } : undefined),
            ...customAttrs
          } as unknown as DecodedIdToken;
        }
      }
    }
    throw adminErr;
  }
}

export function extractBearerToken(req: express.Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  if (header.startsWith('Bearer ')) {
    const t = header.slice(7).trim();
    return t || null;
  }
  return null;
}

export async function resolveAuthContext(req: express.Request, checkRevoked = false): Promise<AuthenticatedContext | null> {
  const token = extractBearerToken(req);
  if (!token) return null;

  const decoded = await verifyIdTokenStrict(token, checkRevoked);
  const uid = decoded.uid;
  const email = (decoded.email || '').toLowerCase().trim();

  // Temporary / disposable mailboxes are not allowed on the platform (bootstrap admins are exempt).
  if (email && isDisposableEmail(email) && !getBootstrapAdminEmails().has(email)) {
    const blocked: any = new Error('EMAIL_NOT_ALLOWED');
    blocked.code = 'EMAIL_NOT_ALLOWED';
    throw blocked;
  }

  const userDoc = await fetchUserDocAuthoritative(uid, token);

  let role = 'user';
  if (decoded.admin === true || decoded.role === 'admin') {
    role = 'admin';
  } else if (isClaimEmailVerified(decoded) && email && getBootstrapAdminEmails().has(email)) {
    role = 'admin';
  } else if (typeof decoded.role === 'string' && decoded.role.trim()) {
    role = decoded.role.trim();
  } else if (userDoc?.role) {
    role = String(userDoc.role);
  }

  return {
    uid,
    email,
    name: String(userDoc?.username || userDoc?.fullName || decoded.name || email.split('@')[0] || 'User'),
    role,
    claims: decoded,
    token,
    userDoc
  };
}

function isAccountDeletedOrRevoked(userDoc: Record<string, any> | null): boolean {
  if (!userDoc) return false;
  return Boolean(userDoc.isDeleted === true || userDoc.isRevoked === true);
}

export function isAccountSuspended(userDoc: Record<string, any> | null): boolean {
  if (!userDoc) return false;
  const status = String(userDoc.suspensionStatus || 'none');
  if (status === 'permanent') return true;
  if (status === 'temporary') {
    const until = Number(userDoc.suspensionUntil || 0);
    if (!until || until > Date.now()) return true;
  }
  return false;
}

export function isClaimEmailVerified(claims: Record<string, any> | null | undefined): boolean {
  return claims?.email_verified === true;
}

export const requireAuth: express.RequestHandler = async (req, res, next) => {
  try {
    const ctx = await resolveAuthContext(req, false);
    if (!ctx) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required. Please sign in again.'
      });
    }
    if (!isClaimEmailVerified(ctx.claims)) {
      return res.status(403).json({
        success: false,
        code: 'EMAIL_NOT_VERIFIED',
        error: 'Email verification required. Please verify your email address before continuing.'
      });
    }
    if (isAccountDeletedOrRevoked(ctx.userDoc)) {
      return res.status(403).json({
        success: false,
        error: 'Your account has been deleted or revoked. Access denied.'
      });
    }
    req.authUser = ctx;
    next();
  } catch (err: any) {
    if ((err as any)?.code === 'EMAIL_NOT_ALLOWED') {
      return res.status(403).json({ success: false, code: 'EMAIL_NOT_ALLOWED', error: DISPOSABLE_EMAIL_MESSAGE });
    }
    return res.status(401).json({
      success: false,
      error: 'Invalid or expired authentication token.'
    });
  }
};

export const requireMoneyAuth: express.RequestHandler = async (req, res, next) => {
  try {
    const ctx = await resolveAuthContext(req, true);
    if (!ctx) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required. Please sign in again.'
      });
    }
    if (!isClaimEmailVerified(ctx.claims)) {
      return res.status(403).json({
        success: false,
        code: 'EMAIL_NOT_VERIFIED',
        error: 'Email verification required. Please verify your email address before accessing wallet, bidding, or payment features.'
      });
    }
    if (isAccountDeletedOrRevoked(ctx.userDoc)) {
      return res.status(403).json({
        success: false,
        error: 'Your account has been deleted or revoked. Financial actions are blocked.'
      });
    }
    if (isAccountSuspended(ctx.userDoc)) {
      return res.status(403).json({
        success: false,
        error: 'Your account is currently suspended from financial transactions.'
      });
    }
    req.authUser = ctx;
    next();
  } catch (err: any) {
    if ((err as any)?.code === 'EMAIL_NOT_ALLOWED') {
      return res.status(403).json({ success: false, code: 'EMAIL_NOT_ALLOWED', error: DISPOSABLE_EMAIL_MESSAGE });
    }
    return res.status(401).json({
      success: false,
      error: 'Session revoked or expired. Please sign in again.'
    });
  }
};

export function requireRole(allowedRoles: string[]): express.RequestHandler {
  const normalized = new Set(allowedRoles.map(r => r.toLowerCase()));
  return async (req, res, next) => {
    try {
      const ctx = req.authUser || (await resolveAuthContext(req, true));
      if (!ctx) {
        return res.status(401).json({
          success: false,
          error: 'Authentication required.'
        });
      }
      if (isAccountDeletedOrRevoked(ctx.userDoc)) {
        return res.status(403).json({
          success: false,
          error: 'Your account has been deleted or revoked.'
        });
      }
      req.authUser = ctx;
      const userRole = (ctx.role || 'user').toLowerCase();
      if (userRole === 'admin' || normalized.has(userRole)) {
        return next();
      }
      return res.status(403).json({
        success: false,
        error: `Forbidden. Requires one of roles: ${Array.from(normalized).join(', ')}`
      });
    } catch (err: any) {
      if (err?.code === 'EMAIL_NOT_ALLOWED') {
        return res.status(403).json({ success: false, code: 'EMAIL_NOT_ALLOWED', error: DISPOSABLE_EMAIL_MESSAGE });
      }
      return res.status(401).json({
        success: false,
        error: 'Invalid, revoked, or expired authentication token.'
      });
    }
  };
}

export const STAFF_ROLES = ['admin', 'finance', 'support', 'accountant', 'employee', 'staff', 'moderator', 'manager', 'supervisor'];
export const FINANCE_ROLES = ['admin', 'finance', 'accountant'];
export const ADMIN_ONLY = ['admin'];
