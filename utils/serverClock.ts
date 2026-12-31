// Synchronized server clock offset utility.
// Fetches GET /api/health on init and every 4 minutes to maintain offset = serverTime - Date.now().
// All client countdowns and auction-end checks call getServerNow() locally with zero per-second network calls.

const CLOCK_SYNC_INTERVAL_MS = 4 * 60 * 1000; // 4 minutes

let serverOffsetMs = 0;
let lastSyncedAt = 0;
let inFlightSync: Promise<number> | null = null;
let syncTimer: ReturnType<typeof setInterval> | null = null;
let refCount = 0;
let visibilityBound = false;

export function getServerOffsetMs(): number {
  return serverOffsetMs;
}

export function getServerNow(): number {
  return Date.now() + serverOffsetMs;
}

export function syncServerClockFromTimestamp(serverTimestampMs: number): void {
  if (typeof serverTimestampMs !== 'number' || !Number.isFinite(serverTimestampMs) || serverTimestampMs <= 0) {
    return;
  }
  serverOffsetMs = serverTimestampMs - Date.now();
  lastSyncedAt = Date.now();
}

export async function syncServerClock(): Promise<number> {
  if (inFlightSync) return inFlightSync;
  inFlightSync = (async () => {
    try {
      const requestStart = Date.now();
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (!res.ok) return serverOffsetMs;
      const data = await res.json().catch(() => null);
      const responseEnd = Date.now();
      if (typeof data?.timestamp === 'number' && Number.isFinite(data.timestamp)) {
        const localMidpoint = Math.round((requestStart + responseEnd) / 2);
        serverOffsetMs = data.timestamp - localMidpoint;
        lastSyncedAt = responseEnd;
      }
    } catch {
      // Retain previous offset if network request fails transiently
    } finally {
      inFlightSync = null;
    }
    return serverOffsetMs;
  })();
  return inFlightSync;
}

function handleVisibilityChange() {
  if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
  if (Date.now() - lastSyncedAt >= CLOCK_SYNC_INTERVAL_MS) {
    void syncServerClock();
  }
}

export function startServerClockSync(): () => void {
  refCount += 1;

  if (lastSyncedAt === 0) {
    void syncServerClock();
  }

  if (!syncTimer) {
    syncTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void syncServerClock();
    }, CLOCK_SYNC_INTERVAL_MS);
  }

  if (!visibilityBound && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
    visibilityBound = true;
  }

  return () => {
    refCount = Math.max(0, refCount - 1);
    if (refCount === 0) {
      if (syncTimer) {
        clearInterval(syncTimer);
        syncTimer = null;
      }
      if (visibilityBound && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        visibilityBound = false;
      }
    }
  };
}
