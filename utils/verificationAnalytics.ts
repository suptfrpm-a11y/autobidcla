import { User, VerificationRequest } from '../types';

export type DocumentCategoryKey =
  | 'aadhaar'
  | 'pan'
  | 'driving_license'
  | 'passport'
  | 'voter_id';

export interface DocumentCategoryMeta {
  key: DocumentCategoryKey;
  label: string;
  shortLabel: string;
  icon: string;
  accentBg: string;
  accentBorder: string;
  accentText: string;
}

export const DOCUMENT_CATEGORIES: DocumentCategoryMeta[] = [
  {
    key: 'aadhaar',
    label: 'Aadhaar Card',
    shortLabel: 'Aadhaar',
    icon: '🪪',
    accentBg: 'bg-indigo-50',
    accentBorder: 'border-indigo-200',
    accentText: 'text-indigo-700',
  },
  {
    key: 'pan',
    label: 'PAN Card',
    shortLabel: 'PAN Card',
    icon: '💳',
    accentBg: 'bg-red-50',
    accentBorder: 'border-red-200',
    accentText: 'text-red-700',
  },
  {
    key: 'driving_license',
    label: 'Driving License',
    shortLabel: 'Driving License',
    icon: '🚗',
    accentBg: 'bg-amber-50',
    accentBorder: 'border-amber-200',
    accentText: 'text-amber-700',
  },
  {
    key: 'passport',
    label: 'Passport',
    shortLabel: 'Passport',
    icon: '🛂',
    accentBg: 'bg-sky-50',
    accentBorder: 'border-sky-200',
    accentText: 'text-sky-700',
  },
  {
    key: 'voter_id',
    label: 'Voter ID',
    shortLabel: 'Voter ID',
    icon: '🗳️',
    accentBg: 'bg-purple-50',
    accentBorder: 'border-purple-200',
    accentText: 'text-purple-700',
  },
];

export interface DocumentUserEntry {
  verificationId: string;
  userId: string;
  username: string;
  fullName: string;
  email: string;
  phoneNumber: string;
  telegramUsername: string;
  telegramUserId: string;
  telegramVerified: boolean;
  documentCategory: DocumentCategoryKey;
  documentLabel: string;
  documentNumber: string;
  normalizedDocNumber: string;
  nameOnDocument: string;
  dob: string;
  status: 'verified' | 'pending' | 'rejected';
  isVerified: boolean;
  submittedAt: number;
}

export interface DuplicateDocumentGroup {
  documentCategory: DocumentCategoryKey;
  documentLabel: string;
  normalizedDocNumber: string;
  displayDocNumber: string;
  totalSubmissions: number;
  uniqueUsersCount: number;
  verifiedCount: number;
  unverifiedCount: number;
  users: {
    userId: string;
    username: string;
    fullName: string;
    status: 'verified' | 'pending' | 'rejected';
    isVerified: boolean;
  }[];
}

export interface DocumentCategoryBreakdown {
  key: DocumentCategoryKey;
  label: string;
  icon: string;
  totalSubmissions: number;
  uniqueUsersCount: number;
  verifiedUsersCount: number;
  unverifiedUsersCount: number;
  pendingCount: number;
  rejectedCount: number;
  duplicateGroups: DuplicateDocumentGroup[];
  entries: DocumentUserEntry[];
}

export interface TelegramAccountUserSummary {
  userId: string;
  username: string;
  fullName: string;
  email: string;
  telegramVerified: boolean;
  telegramVerifiedAt: number;
  kycStatus: 'verified' | 'pending' | 'rejected' | 'not_submitted';
  isKycVerified: boolean;
  documentLabels: string[];
}

export interface TelegramAccountGroup {
  key: string;
  telegramUsername: string;
  telegramUserId: string;
  verifiedUsersCount: number;
  totalLinkedUsersCount: number;
  kycVerifiedCount: number;
  kycUnverifiedCount: number;
  isSharedAccount: boolean;
  users: TelegramAccountUserSummary[];
}

export interface VerificationAnalyticsSummary {
  totalRequests: number;
  verifiedRequests: number;
  pendingRequests: number;
  rejectedRequests: number;
  unverifiedRequests: number;
  byDocumentType: Record<DocumentCategoryKey, DocumentCategoryBreakdown>;
  telegramBot: {
    botUsername: string;
    totalVerifiedUsers: number;
    totalLinkedUsers: number;
    distinctTelegramAccounts: number;
    sharedTelegramAccountsCount: number;
    accountGroups: TelegramAccountGroup[];
  };
}

export function normalizeDocNumber(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = raw.replace(/[\s\-./_]+/g, '').toUpperCase().trim();
  if (!cleaned || cleaned === 'NA' || cleaned === 'NONE' || cleaned === 'AUTOEXTRACTED' || cleaned.length < 4) {
    return '';
  }
  return cleaned;
}

export function detectNationalIdCategory(rawType?: string | null, aiNotes?: string | null): DocumentCategoryKey | null {
  const combined = `${rawType || ''} ${aiNotes || ''}`.toLowerCase();
  if (!combined.trim()) return null;
  if (combined.includes('aadhaar') || combined.includes('aadhar')) return 'aadhaar';
  if (combined.includes('driving') || combined.includes('licence') || combined.includes('license')) return 'driving_license';
  if (combined.includes('passport')) return 'passport';
  if (combined.includes('voter') || combined.includes('epic')) return 'voter_id';
  if (combined.includes('pan card') || combined.includes('permanent account')) return 'pan';
  return null;
}

export function getVerificationDocumentMatches(req: Partial<VerificationRequest>): Array<{
  key: DocumentCategoryKey;
  label: string;
  docNumber: string;
  nameOnDocument: string;
}> {
  const matches: Array<{
    key: DocumentCategoryKey;
    label: string;
    docNumber: string;
    nameOnDocument: string;
  }> = [];

  const hasPan =
    req.documentType === 'pan_card' ||
    req.documentType === 'both' ||
    Boolean(req.panNumber && req.panNumber.trim()) ||
    Boolean(req.panCardPhotoUrl);

  if (hasPan) {
    matches.push({
      key: 'pan',
      label: 'PAN Card',
      docNumber: (req.panNumber || '').trim(),
      nameOnDocument: (req.panCardName || req.userFullName || req.username || '').trim(),
    });
  }

  const hasNationalId =
    req.documentType === 'national_id' ||
    req.documentType === 'both' ||
    Boolean(req.nationalIdNumber && req.nationalIdNumber.trim()) ||
    Boolean(req.nationalIdType && req.nationalIdType.trim()) ||
    Boolean(req.nationalIdPhotoUrl);

  if (hasNationalId) {
    const detected = detectNationalIdCategory(req.nationalIdType, req.aiNotes);
    if (detected && !(detected === 'pan' && hasPan)) {
      const meta = DOCUMENT_CATEGORIES.find(c => c.key === detected)!;
      matches.push({
        key: detected,
        label: meta.label,
        docNumber: (req.nationalIdNumber || '').trim(),
        nameOnDocument: (req.nationalIdName || req.userFullName || req.username || '').trim(),
      });
    }
  }

  return matches;
}

export function buildVerificationAnalytics(
  verifications: Partial<VerificationRequest>[],
  users: Partial<User>[] = [],
  botUsername = 'Auksion_store_bot'
): VerificationAnalyticsSummary {
  const usersMap = new Map<string, Partial<User>>();
  users.forEach(u => {
    if (u.id) usersMap.set(u.id, u);
  });

  const byDocumentType = {} as Record<DocumentCategoryKey, DocumentCategoryBreakdown>;
  DOCUMENT_CATEGORIES.forEach(cat => {
    byDocumentType[cat.key] = {
      key: cat.key,
      label: cat.label,
      icon: cat.icon,
      totalSubmissions: 0,
      uniqueUsersCount: 0,
      verifiedUsersCount: 0,
      unverifiedUsersCount: 0,
      pendingCount: 0,
      rejectedCount: 0,
      duplicateGroups: [],
      entries: [],
    };
  });

  // Sort newest first so latest user submission appears first
  const sortedVerifs = [...verifications].sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0));

  for (const req of sortedVerifs) {
    const userId = String(req.userId || (req.id?.startsWith('verif_') ? req.id.split('_')[1] : req.id) || '');
    const linkedUser = userId ? usersMap.get(userId) : undefined;
    const rawStatus: 'verified' | 'pending' | 'rejected' =
      req.status === 'verified' ? 'verified' : req.status === 'rejected' ? 'rejected' : 'pending';
    const isVerified = rawStatus === 'verified';

    const docMatches = getVerificationDocumentMatches(req);
    for (const m of docMatches) {
      const bucket = byDocumentType[m.key];
      const normNum = normalizeDocNumber(m.docNumber);
      bucket.entries.push({
        verificationId: String(req.id || ''),
        userId,
        username: String(req.username || linkedUser?.username || 'user'),
        fullName: String(req.userFullName || linkedUser?.fullName || req.username || 'User'),
        email: String(req.userEmail || linkedUser?.email || ''),
        phoneNumber: String(req.phoneNumber || linkedUser?.phoneNumber || ''),
        telegramUsername: String(req.telegramUsername || linkedUser?.telegramUsername || '').replace(/^@/, ''),
        telegramUserId: String(req.telegramUserId || linkedUser?.telegramUserId || ''),
        telegramVerified: Boolean(req.telegramVerified ?? linkedUser?.telegramVerified),
        documentCategory: m.key,
        documentLabel: m.label,
        documentNumber: m.docNumber,
        normalizedDocNumber: normNum,
        nameOnDocument: m.nameOnDocument,
        dob: String(req.dob || ''),
        status: rawStatus,
        isVerified,
        submittedAt: Number(req.submittedAt || 0),
      });
    }
  }

  // Compute per-document unique user verified/unverified stats and duplicate numbers
  for (const cat of DOCUMENT_CATEGORIES) {
    const bucket = byDocumentType[cat.key];
    bucket.totalSubmissions = bucket.entries.length;
    bucket.pendingCount = bucket.entries.filter(e => e.status === 'pending').length;
    bucket.rejectedCount = bucket.entries.filter(e => e.status === 'rejected').length;

    const userStatusMap = new Map<string, 'verified' | 'unverified'>();
    const docNumberMap = new Map<string, DocumentUserEntry[]>();

    for (const entry of bucket.entries) {
      const uKey = entry.userId || entry.verificationId || entry.username;
      const existing = userStatusMap.get(uKey);
      if (entry.isVerified) {
        userStatusMap.set(uKey, 'verified');
      } else if (!existing) {
        userStatusMap.set(uKey, 'unverified');
      }

      if (entry.normalizedDocNumber) {
        const list = docNumberMap.get(entry.normalizedDocNumber) || [];
        list.push(entry);
        docNumberMap.set(entry.normalizedDocNumber, list);
      }
    }

    bucket.uniqueUsersCount = userStatusMap.size;
    let vCount = 0;
    let uCount = 0;
    userStatusMap.forEach(st => {
      if (st === 'verified') vCount += 1;
      else uCount += 1;
    });
    bucket.verifiedUsersCount = vCount;
    bucket.unverifiedUsersCount = uCount;

    const duplicates: DuplicateDocumentGroup[] = [];
    docNumberMap.forEach((entries, normNum) => {
      const uniqueIds = new Set(entries.map(e => e.userId || e.username || e.verificationId));
      if (uniqueIds.size > 1 || entries.length > 1) {
        const perUser = new Map<string, { userId: string; username: string; fullName: string; status: 'verified' | 'pending' | 'rejected'; isVerified: boolean }>();
        entries.forEach(e => {
          const uk = e.userId || e.username || e.verificationId;
          const prev = perUser.get(uk);
          if (!prev || (e.isVerified && !prev.isVerified)) {
            perUser.set(uk, {
              userId: e.userId,
              username: e.username,
              fullName: e.fullName,
              status: e.status,
              isVerified: e.isVerified,
            });
          }
        });
        const uniqueUsersList = Array.from(perUser.values());
        duplicates.push({
          documentCategory: cat.key,
          documentLabel: cat.label,
          normalizedDocNumber: normNum,
          displayDocNumber: entries[0]?.documentNumber || normNum,
          totalSubmissions: entries.length,
          uniqueUsersCount: uniqueUsersList.length,
          verifiedCount: uniqueUsersList.filter(u => u.isVerified).length,
          unverifiedCount: uniqueUsersList.filter(u => !u.isVerified).length,
          users: uniqueUsersList,
        });
      }
    });

    duplicates.sort((a, b) => b.uniqueUsersCount - a.uniqueUsersCount || b.totalSubmissions - a.totalSubmissions);
    bucket.duplicateGroups = duplicates;
  }

  // Merge user-level and verification-level Telegram bot data
  const userTelegramRecordMap = new Map<string, TelegramAccountUserSummary & { telegramUsername: string; telegramUserId: string }>();

  for (const u of users) {
    if (!u.id) continue;
    const tgUser = String(u.telegramUsername || '').trim().replace(/^@/, '');
    const tgId = String(u.telegramUserId || '').trim();
    const tgVerified = Boolean(u.telegramVerified);
    if (!tgVerified && !tgUser && !tgId) continue;

    const kycStatus: 'verified' | 'pending' | 'rejected' | 'not_submitted' = u.isVerified
      ? 'verified'
      : u.verificationStatus === 'pending'
      ? 'pending'
      : u.verificationStatus === 'rejected'
      ? 'rejected'
      : 'not_submitted';

    userTelegramRecordMap.set(u.id, {
      userId: u.id,
      username: String(u.username || 'user'),
      fullName: String(u.fullName || u.username || 'User'),
      email: String(u.email || ''),
      telegramUsername: tgUser,
      telegramUserId: tgId,
      telegramVerified: tgVerified,
      telegramVerifiedAt: Number(u.telegramVerifiedAt || 0),
      kycStatus,
      isKycVerified: kycStatus === 'verified',
      documentLabels: [],
    });
  }

  for (const req of sortedVerifs) {
    const userId = String(req.userId || (req.id?.startsWith('verif_') ? req.id.split('_')[1] : req.id) || '');
    if (!userId) continue;
    const existing = userTelegramRecordMap.get(userId);
    const tgUser = String(req.telegramUsername || existing?.telegramUsername || '').trim().replace(/^@/, '');
    const tgId = String(req.telegramUserId || existing?.telegramUserId || '').trim();
    const tgVerified = Boolean(req.telegramVerified || existing?.telegramVerified);
    if (!tgVerified && !tgUser && !tgId) continue;

    const docs = getVerificationDocumentMatches(req).map(d => d.label);
    const mergedDocs = Array.from(new Set([...(existing?.documentLabels || []), ...docs]));
    const kycStatus: 'verified' | 'pending' | 'rejected' | 'not_submitted' =
      req.status === 'verified' || existing?.isKycVerified
        ? 'verified'
        : req.status === 'pending'
        ? 'pending'
        : req.status === 'rejected'
        ? 'rejected'
        : existing?.kycStatus || 'not_submitted';

    userTelegramRecordMap.set(userId, {
      userId,
      username: String(req.username || existing?.username || 'user'),
      fullName: String(req.userFullName || existing?.fullName || req.username || 'User'),
      email: String(req.userEmail || existing?.email || ''),
      telegramUsername: tgUser,
      telegramUserId: tgId,
      telegramVerified: tgVerified,
      telegramVerifiedAt: Number(req.telegramVerifiedAt || existing?.telegramVerifiedAt || 0),
      kycStatus,
      isKycVerified: kycStatus === 'verified',
      documentLabels: mergedDocs,
    });
  }

  // Group by canonical Telegram identity (ID takes precedence; handle fallback links matching usernames)
  const tgGroupsMap = new Map<string, TelegramAccountGroup>();
  const handleToIdKey = new Map<string, string>();

  for (const rec of userTelegramRecordMap.values()) {
    if (rec.telegramUserId && rec.telegramUsername) {
      handleToIdKey.set(rec.telegramUsername.toLowerCase(), `id:${rec.telegramUserId}`);
    }
  }

  for (const rec of userTelegramRecordMap.values()) {
    const handleLower = rec.telegramUsername.toLowerCase();
    const key = rec.telegramUserId
      ? `id:${rec.telegramUserId}`
      : handleLower && handleToIdKey.has(handleLower)
      ? handleToIdKey.get(handleLower)!
      : handleLower
      ? `handle:${handleLower}`
      : `user:${rec.userId}`;

    let grp = tgGroupsMap.get(key);
    if (!grp) {
      grp = {
        key,
        telegramUsername: rec.telegramUsername || (rec.telegramUserId ? `id_${rec.telegramUserId}` : 'unknown'),
        telegramUserId: rec.telegramUserId,
        verifiedUsersCount: 0,
        totalLinkedUsersCount: 0,
        kycVerifiedCount: 0,
        kycUnverifiedCount: 0,
        isSharedAccount: false,
        users: [],
      };
      tgGroupsMap.set(key, grp);
    }

    if (!grp.telegramUsername && rec.telegramUsername) grp.telegramUsername = rec.telegramUsername;
    if (!grp.telegramUserId && rec.telegramUserId) grp.telegramUserId = rec.telegramUserId;

    grp.users.push({
      userId: rec.userId,
      username: rec.username,
      fullName: rec.fullName,
      email: rec.email,
      telegramVerified: rec.telegramVerified,
      telegramVerifiedAt: rec.telegramVerifiedAt,
      kycStatus: rec.kycStatus,
      isKycVerified: rec.isKycVerified,
      documentLabels: rec.documentLabels,
    });
    grp.totalLinkedUsersCount += 1;
    if (rec.telegramVerified) grp.verifiedUsersCount += 1;
    if (rec.isKycVerified) grp.kycVerifiedCount += 1;
    else grp.kycUnverifiedCount += 1;
  }

  const accountGroups = Array.from(tgGroupsMap.values())
    .map(g => ({
      ...g,
      isSharedAccount: g.totalLinkedUsersCount > 1,
    }))
    .sort((a, b) => b.verifiedUsersCount - a.verifiedUsersCount || b.totalLinkedUsersCount - a.totalLinkedUsersCount);

  const verifiedRequests = verifications.filter(v => v.status === 'verified').length;
  const pendingRequests = verifications.filter(v => v.status === 'pending').length;
  const rejectedRequests = verifications.filter(v => v.status === 'rejected').length;

  return {
    totalRequests: verifications.length,
    verifiedRequests,
    pendingRequests,
    rejectedRequests,
    unverifiedRequests: pendingRequests + rejectedRequests,
    byDocumentType,
    telegramBot: {
      botUsername,
      totalVerifiedUsers: Array.from(userTelegramRecordMap.values()).filter(r => r.telegramVerified).length,
      totalLinkedUsers: userTelegramRecordMap.size,
      distinctTelegramAccounts: accountGroups.length,
      sharedTelegramAccountsCount: accountGroups.filter(g => g.isSharedAccount).length,
      accountGroups,
    },
  };
}
