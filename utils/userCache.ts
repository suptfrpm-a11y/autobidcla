import { db, collection, doc, getDoc, getDocs, query, where, orderBy, limit, documentId } from '../firebase';
import { User } from '../types';

// In-memory public user profile cache to avoid global collection(db, 'users') listeners.
const userByIdCache = new Map<string, User>();
const uidByUsernameCache = new Map<string, string>();
const inFlightById = new Map<string, Promise<User | null>>();
const listeners = new Set<() => void>();

let hasLoadedInitialPage = false;
let initialPagePromise: Promise<User[]> | null = null;

function notifyListeners() {
  listeners.forEach((cb) => {
    try {
      cb();
    } catch {
      // Ignore subscriber error
    }
  });
}

function sanitizePublicUser(raw: Record<string, any> | undefined, uid: string): User | null {
  if (!raw) return null;
  if (raw.isDeleted || raw.suspensionStatus === 'permanent') return null;
  return {
    ...raw,
    id: raw.id || uid,
  } as User;
}

export function subscribeUserCache(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getCachedUser(uid?: string | null): User | undefined {
  if (!uid) return undefined;
  return userByIdCache.get(uid);
}

export function getCachedUserByUsername(username?: string | null): User | undefined {
  if (!username) return undefined;
  const clean = username.trim().replace(/^@+/, '').toLowerCase();
  if (!clean) return undefined;
  const uid = uidByUsernameCache.get(clean);
  if (uid) return userByIdCache.get(uid);
  for (const u of userByIdCache.values()) {
    if ((u.username || '').toLowerCase() === clean) {
      uidByUsernameCache.set(clean, u.id);
      return u;
    }
  }
  return undefined;
}

export function getAllCachedUsers(): User[] {
  return Array.from(userByIdCache.values());
}

export function primeUserCache(user: User | null | undefined, notify = true): void {
  if (!user || !user.id) return;
  if (user.isDeleted || user.suspensionStatus === 'permanent') return;
  const prev = userByIdCache.get(user.id);
  const merged = prev ? { ...prev, ...user } : user;
  userByIdCache.set(user.id, merged);
  if (merged.username) {
    uidByUsernameCache.set(merged.username.trim().toLowerCase(), merged.id);
  }
  if (notify) notifyListeners();
}

export function primeUsersCache(users: Array<User | null | undefined>): void {
  let changed = false;
  users.forEach((u) => {
    if (!u || !u.id) return;
    if (u.isDeleted || u.suspensionStatus === 'permanent') return;
    const prev = userByIdCache.get(u.id);
    const merged = prev ? { ...prev, ...u } : u;
    userByIdCache.set(u.id, merged);
    if (merged.username) {
      uidByUsernameCache.set(merged.username.trim().toLowerCase(), merged.id);
    }
    changed = true;
  });
  if (changed) notifyListeners();
}

export async function fetchUserById(uid?: string | null, forceRefresh = false): Promise<User | null> {
  if (!uid) return null;
  if (!forceRefresh) {
    const cached = userByIdCache.get(uid);
    if (cached) return cached;
  }

  const existing = inFlightById.get(uid);
  if (existing) return existing;

  const task = (async () => {
    try {
      const snap = await getDoc(doc(db, 'users', uid));
      if (!snap.exists()) return null;
      const user = sanitizePublicUser(snap.data() as Record<string, any>, snap.id);
      if (user) {
        primeUserCache(user, true);
      }
      return user;
    } catch {
      return null;
    } finally {
      inFlightById.delete(uid);
    }
  })();

  inFlightById.set(uid, task);
  return task;
}

export async function fetchUsersByIds(uids: Array<string | null | undefined>): Promise<User[]> {
  const uniqueMissing: string[] = [];
  const resolved: User[] = [];
  const seen = new Set<string>();

  uids.forEach((id) => {
    const clean = typeof id === 'string' ? id.trim() : '';
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    const cached = userByIdCache.get(clean);
    if (cached) {
      resolved.push(cached);
    } else {
      uniqueMissing.push(clean);
    }
  });

  if (uniqueMissing.length === 0) return resolved;

  const CHUNK_SIZE = 10;
  const newlyFetched: User[] = [];

  for (let i = 0; i < uniqueMissing.length; i += CHUNK_SIZE) {
    const chunk = uniqueMissing.slice(i, i + CHUNK_SIZE);
    try {
      const snap = await getDocs(query(collection(db, 'users'), where(documentId(), 'in', chunk)));
      snap.forEach((docSnap) => {
        const user = sanitizePublicUser(docSnap.data() as Record<string, any>, docSnap.id);
        if (user) {
          newlyFetched.push(user);
        }
      });
    } catch {
      // Fallback to individual getDoc calls if documentId() 'in' fails
      const docs = await Promise.all(chunk.map((uid) => fetchUserById(uid)));
      docs.forEach((u) => {
        if (u) newlyFetched.push(u);
      });
    }
  }

  if (newlyFetched.length > 0) {
    primeUsersCache(newlyFetched);
    resolved.push(...newlyFetched);
  }
  return resolved;
}

export async function fetchUserByUsername(username?: string | null): Promise<User | null> {
  if (!username) return null;
  const clean = username.trim().replace(/^@+/, '').toLowerCase();
  if (!clean) return null;

  const cached = getCachedUserByUsername(clean);
  if (cached) return cached;

  try {
    // Check username lookup map first (1 doc read)
    const unameSnap = await getDoc(doc(db, 'usernames', clean));
    if (unameSnap.exists()) {
      const uid = String(unameSnap.data()?.uid || unameSnap.data()?.userId || '').trim();
      if (uid) {
        const u = await fetchUserById(uid);
        if (u) return u;
      }
    }

    // Fallback: targeted username equality query (limit 1)
    const qSnap = await getDocs(
      query(collection(db, 'users'), where('username', '==', clean), limit(1))
    );
    if (!qSnap.empty) {
      const d = qSnap.docs[0];
      const u = sanitizePublicUser(d.data() as Record<string, any>, d.id);
      if (u) {
        primeUserCache(u, true);
        return u;
      }
    }
  } catch {
    // Ignore transient lookup error
  }
  return null;
}

export async function fetchUsersSamplePage(maxCount = 30): Promise<User[]> {
  if (hasLoadedInitialPage && userByIdCache.size >= Math.min(maxCount, 10)) {
    return getAllCachedUsers().slice(0, maxCount);
  }
  if (initialPagePromise) return initialPagePromise;

  initialPagePromise = (async () => {
    try {
      let snap;
      try {
        snap = await getDocs(query(collection(db, 'users'), orderBy('followers', 'desc'), limit(maxCount)));
      } catch {
        snap = await getDocs(query(collection(db, 'users'), limit(maxCount)));
      }
      const list: User[] = [];
      snap.forEach((d) => {
        const u = sanitizePublicUser(d.data() as Record<string, any>, d.id);
        if (u) list.push(u);
      });
      hasLoadedInitialPage = true;
      primeUsersCache(list);
      return list;
    } catch {
      return getAllCachedUsers();
    } finally {
      initialPagePromise = null;
    }
  })();

  return initialPagePromise;
}

export async function searchUsersByPrefix(searchText: string, maxLimit = 20): Promise<User[]> {
  const clean = searchText.trim().replace(/^@+/, '').toLowerCase();
  if (!clean) {
    return fetchUsersSamplePage(maxLimit);
  }

  const results = new Map<string, User>();
  // Include any already-cached matches first
  userByIdCache.forEach((u) => {
    if (
      (u.username || '').toLowerCase().includes(clean) ||
      (u.fullName || '').toLowerCase().includes(clean)
    ) {
      results.set(u.id, u);
    }
  });

  try {
    const q = query(
      collection(db, 'users'),
      where('username', '>=', clean),
      where('username', '<=', clean + '\uf8ff'),
      limit(maxLimit)
    );
    const snap = await getDocs(q);
    const fetched: User[] = [];
    snap.forEach((d) => {
      const u = sanitizePublicUser(d.data() as Record<string, any>, d.id);
      if (u) {
        fetched.push(u);
        results.set(u.id, u);
      }
    });
    if (fetched.length > 0) {
      primeUsersCache(fetched);
    }
  } catch {
    // Prefix range query requires index on single field 'username' (auto-indexed by Firestore); ignore transient failure
  }

  return Array.from(results.values()).slice(0, maxLimit);
}
