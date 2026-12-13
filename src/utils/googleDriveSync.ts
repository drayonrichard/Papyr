import type { DriveBackupFile } from '../types';

const DRIVE_SCOPE =
  'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile';
const BACKUP_FOLDER_NAME = 'Papyr Backups';
const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client';

interface GisTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

interface GoogleIdentityWindow extends Window {
  google?: {
    accounts?: {
      oauth2?: {
        initTokenClient: (config: {
          client_id: string;
          scope: string;
          callback: (resp: GisTokenResponse) => void;
          error_callback?: (err: { type?: string; message?: string }) => void;
        }) => GisTokenClient;
        revoke?: (token: string, done?: () => void) => void;
      };
    };
  };
}

// Strictly in-memory OAuth access token — NEVER persisted to localStorage or sessionStorage.
let memoryDriveAccessToken: string | null = null;
let currentProfile: { email: string | null; displayName: string | null; photoURL: string | null } = {
  email: null,
  displayName: null,
  photoURL: null,
};
const authListeners = new Set<(state: DriveAuthState) => void>();
let gisLoadPromise: Promise<void> | null = null;

export interface DriveAuthState {
  signedIn: boolean;
  hasDriveToken: boolean;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
}

function getGoogleClientId(): string {
  return (import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim();
}

export function isGoogleDriveConfigured(): boolean {
  return getGoogleClientId().length > 0;
}

function loadGoogleIdentityScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Google Sign-In is only available in browser environments.'));
  }
  const win = window as GoogleIdentityWindow;
  if (win.google?.accounts?.oauth2) {
    return Promise.resolve();
  }
  if (gisLoadPromise) return gisLoadPromise;

  gisLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector(`script[src="${GIS_SCRIPT_URL}"]`) as HTMLScriptElement | null;
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => {
          gisLoadPromise = null;
          reject(new Error('Failed to load Google Identity Services script.'));
        },
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.src = GIS_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisLoadPromise = null;
      reject(new Error('Failed to load Google Identity Services script.'));
    };
    document.head.appendChild(script);
  });

  return gisLoadPromise;
}

function emitAuthState() {
  const snapshot = getDriveAuthState();
  authListeners.forEach((cb) => cb(snapshot));
}

export function getDriveAuthState(): DriveAuthState {
  return {
    signedIn: Boolean(memoryDriveAccessToken),
    hasDriveToken: Boolean(memoryDriveAccessToken),
    email: currentProfile.email,
    displayName: currentProfile.displayName,
    photoURL: currentProfile.photoURL,
  };
}

export function subscribeDriveAuth(listener: (state: DriveAuthState) => void): () => void {
  authListeners.add(listener);
  listener(getDriveAuthState());
  return () => {
    authListeners.delete(listener);
  };
}

export async function signInWithGoogleDrive(): Promise<DriveAuthState> {
  const clientId = getGoogleClientId();
  if (!clientId) {
    throw new Error(
      'Backup opcional no Google Drive não configurado (defina VITE_GOOGLE_CLIENT_ID no arquivo .env). Você pode usar normalmente os backups e snapshots locais (.papyr.json.gz).'
    );
  }

  await loadGoogleIdentityScript();
  const oauth2 = (window as GoogleIdentityWindow).google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error('Google Identity Services OAuth client unavailable in this browser.');
  }

  const token = await new Promise<string>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      callback: (resp) => {
        if (resp.error || !resp.access_token) {
          reject(
            new Error(
              resp.error_description ||
              resp.error ||
              'Google Drive permission was not granted. Please retry and approve file access.'
            )
          );
          return;
        }
        resolve(resp.access_token);
      },
      error_callback: (err) => {
        reject(new Error(err?.message || err?.type || 'Google Sign-In popup was closed or blocked.'));
      },
    });
    client.requestAccessToken({ prompt: 'select_account' });
  });

  memoryDriveAccessToken = token;

  // Fetch basic Google account profile for UI display
  try {
    const profileRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (profileRes.ok) {
      const info = (await profileRes.json()) as {
        email?: string;
        name?: string;
        picture?: string;
      };
      currentProfile = {
        email: info.email || null,
        displayName: info.name || null,
        photoURL: info.picture || null,
      };
    }
  } catch {
    // Non-fatal: Drive backup still works even if userinfo fetch fails
  }

  emitAuthState();
  return getDriveAuthState();
}

export async function signOutGoogleDrive(): Promise<void> {
  const token = memoryDriveAccessToken;
  memoryDriveAccessToken = null;
  currentProfile = { email: null, displayName: null, photoURL: null };
  try {
    const revoke = (window as GoogleIdentityWindow).google?.accounts?.oauth2?.revoke;
    if (token && revoke) {
      await new Promise<void>((resolve) => revoke(token, () => resolve()));
    }
  } finally {
    emitAuthState();
  }
}

function requireToken(): string {
  if (!memoryDriveAccessToken) {
    throw new Error(
      'Google Drive session token is not active in memory. Click "Sign in with Google" to reconnect.'
    );
  }
  return memoryDriveAccessToken;
}

async function driveFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const token = requireToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    memoryDriveAccessToken = null;
    currentProfile = { email: null, displayName: null, photoURL: null };
    emitAuthState();
    throw new Error('Google Drive access token expired. Please click "Sign in with Google" again.');
  }
  return res;
}

async function getOrCreateBackupFolderId(): Promise<string> {
  const q = `mimeType='application/vnd.google-apps.folder' and name='${BACKUP_FOLDER_NAME}' and trashed=false`;
  const listRes = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
      q
    )}&fields=files(id,name)&pageSize=5`
  );
  if (!listRes.ok) {
    const txt = await listRes.text();
    throw new Error(`Failed to query Google Drive folder (HTTP ${listRes.status}): ${txt.slice(0, 160)}`);
  }
  const listJson = (await listRes.json()) as { files?: Array<{ id: string; name: string }> };
  if (listJson.files && listJson.files.length > 0) {
    return listJson.files[0].id;
  }

  const createRes = await driveFetch('https://www.googleapis.com/drive/v3/files?fields=id,name', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: BACKUP_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });
  if (!createRes.ok) {
    const txt = await createRes.text();
    throw new Error(
      `Failed to create "${BACKUP_FOLDER_NAME}" folder in Google Drive (HTTP ${createRes.status}): ${txt.slice(
        0,
        160
      )}`
    );
  }
  const created = (await createRes.json()) as { id: string };
  return created.id;
}

export async function uploadCompressedBackupToDrive(
  filename: string,
  gzipBytes: Uint8Array
): Promise<DriveBackupFile> {
  const folderId = await getOrCreateBackupFolderId();
  const metadata = {
    name: filename,
    parents: [folderId],
    mimeType: 'application/gzip',
    description: 'Papyr compressed multi-project backup (.papyr.json.gz)',
  };

  const boundary = `papyr_boundary_${Date.now()}`;
  const encoder = new TextEncoder();
  const metaPart = encoder.encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(
      metadata
    )}\r\n--${boundary}\r\nContent-Type: application/gzip\r\n\r\n`
  );
  const closingPart = encoder.encode(`\r\n--${boundary}--`);

  const multipartBody = new Uint8Array(
    metaPart.byteLength + gzipBytes.byteLength + closingPart.byteLength
  );
  multipartBody.set(metaPart, 0);
  multipartBody.set(gzipBytes, metaPart.byteLength);
  multipartBody.set(closingPart, metaPart.byteLength + gzipBytes.byteLength);

  const res = await driveFetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,size',
    {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartBody,
    }
  );

  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Drive backup upload failed (HTTP ${res.status}): ${txt.slice(0, 180)}`);
  }

  return (await res.json()) as DriveBackupFile;
}

export async function listDriveBackups(): Promise<DriveBackupFile[]> {
  const folderId = await getOrCreateBackupFolderId();
  const q = `'${folderId}' in parents and trashed=false`;
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
      q
    )}&orderBy=modifiedTime desc&pageSize=30&fields=files(id,name,modifiedTime,size)`
  );
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Failed to list Google Drive backups (HTTP ${res.status}): ${txt.slice(0, 160)}`);
  }
  const json = (await res.json()) as { files?: DriveBackupFile[] };
  return Array.isArray(json.files) ? json.files : [];
}

export async function downloadDriveBackup(fileId: string): Promise<Uint8Array> {
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`
  );
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(
      `Failed to download backup from Google Drive (HTTP ${res.status}): ${txt.slice(0, 160)}`
    );
  }
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

export async function deleteDriveBackup(fileId: string): Promise<void> {
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
    { method: 'DELETE' }
  );
  if (!res.ok && res.status !== 204) {
    const txt = await res.text();
    throw new Error(
      `Failed to delete backup from Google Drive (HTTP ${res.status}): ${txt.slice(0, 160)}`
    );
  }
}