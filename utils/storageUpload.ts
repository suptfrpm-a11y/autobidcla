import { getStorage, ref, uploadString, getDownloadURL } from 'firebase/storage';
import { app, auth } from '../firebase';

let storageInstance: ReturnType<typeof getStorage> | null = null;
let storageUnavailableInSession = false;
const STORAGE_UPLOAD_TIMEOUT_MS = 4000;

function getSafeStorage() {
  if (!storageInstance) {
    storageInstance = getStorage(app);
    // Prevent Firebase Storage SDK's default 10-minute retry backoff from hanging form submits
    storageInstance.maxUploadRetryTime = 3500;
    storageInstance.maxOperationRetryTime = 3500;
  }
  return storageInstance;
}

function withUploadTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Storage upload timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export type UploadFolder = 'vehicles' | 'kyc' | 'kyc_rc' | 'banners' | 'avatars' | 'profile_banners';

function buildObjectPath(folder: UploadFolder, uid: string, safePrefix: string, ext: string): string {
  const fileName = `${safePrefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
  if (folder === 'kyc_rc') {
    return `kyc/${uid}/rc/${fileName}`;
  }
  return `${folder}/${uid}/${fileName}`;
}

/**
 * Uploads a base64 data URL image to Firebase Storage under scoped paths
 * (e.g., vehicles/{uid}/{file} or kyc/{uid}/rc/{file}) and returns both url and storagePath.
 */
export async function uploadDataUrlToStorageWithPath(
  dataUrl: string,
  folder: UploadFolder,
  fileNamePrefix = 'img'
): Promise<{ url: string; storagePath?: string }> {
  if (!dataUrl || !dataUrl.startsWith('data:image/') || storageUnavailableInSession) {
    return { url: dataUrl };
  }

  const uid = auth.currentUser?.uid;
  if (!uid) {
    return { url: dataUrl };
  }

  try {
    const storage = getSafeStorage();
    const safePrefix = fileNamePrefix.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'img';
    const extMatch = dataUrl.match(/^data:image\/([a-zA-Z0-9+]+);/);
    const ext = extMatch?.[1]?.replace('jpeg', 'jpg') || 'jpg';
    const objectPath = buildObjectPath(folder, uid, safePrefix, ext);
    const storageRef = ref(storage, objectPath);

    const downloadUrl = await withUploadTimeout(
      uploadString(storageRef, dataUrl, 'data_url').then(() => getDownloadURL(storageRef)),
      STORAGE_UPLOAD_TIMEOUT_MS
    );
    return { url: downloadUrl, storagePath: objectPath };
  } catch (err: any) {
    const code = String(err?.code || '').toLowerCase();
    const msg = String(err?.message || '').toLowerCase();
    if (
      code.includes('unauthorized') ||
      code.includes('bucket-not-found') ||
      code.includes('retry-limit-exceeded') ||
      msg.includes('timed out') ||
      msg.includes('not found') ||
      msg.includes('cors')
    ) {
      storageUnavailableInSession = true;
    }
    console.warn(`[StorageUpload] Cloud Storage upload fallback for ${folder}:`, err?.message || err);
    return { url: dataUrl };
  }
}

export async function uploadDataUrlToStorage(
  dataUrl: string,
  folder: UploadFolder,
  fileNamePrefix = 'img'
): Promise<string> {
  const res = await uploadDataUrlToStorageWithPath(dataUrl, folder, fileNamePrefix);
  return res.url;
}

export async function uploadMultipleDataUrlsToStorage(
  urls: string[],
  folder: UploadFolder,
  prefix = 'photo'
): Promise<string[]> {
  if (!Array.isArray(urls) || urls.length === 0) return [];
  return Promise.all(
    urls.map((u, idx) => uploadDataUrlToStorage(u, folder, `${prefix}_${idx}`))
  );
}
