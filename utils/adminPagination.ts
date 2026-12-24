import { db, collection, doc, getDoc, getDocs, query, orderBy, limit, startAfter, QueryConstraint } from '../firebase';

export const ADMIN_PAGE_SIZE = 50;

export interface PaginatedResult<T> {
  items: T[];
  lastDoc: any | null;
  hasMore: boolean;
  usedOrderBy: boolean;
}

export interface AdminCollectionCacheEntry<T = any> {
  items: T[];
  lastDoc: any | null;
  hasMore: boolean;
  usedOrderBy: boolean;
  loadedAt: number;
}

// Per-page-load in-memory caches so switching Admin tabs reads each doc at most once per page load
const collectionCache = new Map<string, AdminCollectionCacheEntry<any>>();
const docCache = new Map<string, { data: any; exists: boolean; loadedAt: number }>();

export function getAdminCollectionCache<T>(key: string): AdminCollectionCacheEntry<T> | undefined {
  return collectionCache.get(key) as AdminCollectionCacheEntry<T> | undefined;
}

export function setAdminCollectionCache<T>(key: string, entry: AdminCollectionCacheEntry<T>): void {
  collectionCache.set(key, entry);
}

export function updateAdminCollectionCacheItems<T>(key: string, updater: (prev: T[]) => T[]): void {
  const existing = collectionCache.get(key);
  if (!existing) return;
  collectionCache.set(key, {
    ...existing,
    items: updater(existing.items as T[]),
  });
}

export function clearAdminCollectionCache(key?: string): void {
  if (key) {
    collectionCache.delete(key);
  } else {
    collectionCache.clear();
  }
}

export function getAdminDocCache<T>(key: string): { data: T | null; exists: boolean; loadedAt: number } | undefined {
  return docCache.get(key);
}

export function setAdminDocCache<T>(key: string, data: T | null, exists: boolean): void {
  docCache.set(key, { data, exists, loadedAt: Date.now() });
}

export function clearAdminDocCache(key?: string): void {
  if (key) {
    docCache.delete(key);
  } else {
    docCache.clear();
  }
}

export function clearAllAdminCaches(): void {
  collectionCache.clear();
  docCache.clear();
}

export async function fetchCollectionPage<T extends { id?: string }>(
  collectionName: string,
  options?: {
    orderByField?: string;
    orderDirection?: 'asc' | 'desc';
    pageSize?: number;
    cursor?: any | null;
    canOrderBy?: boolean;
    extraConstraints?: QueryConstraint[];
    mapDoc?: (id: string, data: Record<string, any>) => T;
  }
): Promise<PaginatedResult<T>> {
  const pageSize = options?.pageSize ?? ADMIN_PAGE_SIZE;
  const orderField = options?.orderByField;
  const orderDir = options?.orderDirection ?? 'desc';
  const cursor = options?.cursor ?? null;
  const extra = options?.extraConstraints ?? [];
  let usedOrderBy = Boolean(orderField) && (options?.canOrderBy ?? true);

  let snap;
  if (usedOrderBy && orderField) {
    try {
      const constraints: QueryConstraint[] = [
        ...extra,
        orderBy(orderField, orderDir),
        ...(cursor ? [startAfter(cursor)] : []),
        limit(pageSize),
      ];
      snap = await getDocs(query(collection(db, collectionName), ...constraints));
    } catch (err: any) {
      if (err?.code === 'failed-precondition' || err?.code === 'invalid-argument') {
        usedOrderBy = false;
        const fallbackConstraints: QueryConstraint[] = [
          ...extra,
          ...(cursor ? [startAfter(cursor)] : []),
          limit(pageSize),
        ];
        snap = await getDocs(query(collection(db, collectionName), ...fallbackConstraints));
      } else {
        throw err;
      }
    }
  } else {
    const constraints: QueryConstraint[] = [
      ...extra,
      ...(cursor ? [startAfter(cursor)] : []),
      limit(pageSize),
    ];
    snap = await getDocs(query(collection(db, collectionName), ...constraints));
  }

  const items: T[] = [];
  snap.forEach((d) => {
    const data = d.data() as Record<string, any>;
    items.push(
      options?.mapDoc
        ? options.mapDoc(d.id, data)
        : ({ id: d.id, ...data } as T)
    );
  });

  const lastDoc = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : cursor;
  return {
    items,
    lastDoc,
    hasMore: snap.docs.length === pageSize,
    usedOrderBy,
  };
}

export function mergeUniqueById<T extends { id?: string }>(prev: T[], incoming: T[]): T[] {
  const map = new Map<string, T>();
  prev.forEach((item) => {
    if (item?.id) map.set(item.id, item);
  });
  incoming.forEach((item) => {
    if (item?.id) map.set(item.id, item);
  });
  return Array.from(map.values());
}

export async function fetchSingleAdminDoc<T>(
  collectionName: string,
  docId: string,
  options?: { forceRefresh?: boolean }
): Promise<{ exists: boolean; data: T | null }> {
  const cacheKey = `${collectionName}/${docId}`;
  if (!options?.forceRefresh) {
    const cached = getAdminDocCache<T>(cacheKey);
    if (cached) {
      return { exists: cached.exists, data: cached.data };
    }
  }
  const snap = await getDoc(doc(db, collectionName, docId));
  const exists = snap.exists();
  const data = exists ? (snap.data() as T) : null;
  setAdminDocCache(cacheKey, data, exists);
  return { exists, data };
}
