import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import type { DriveBackupFile } from '../types';

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const BACKUP_FOLDER_NAME = 'Papyr Backups';

// Strictly in-memory OAuth access token — NEVER persisted to localStorage or sessionStorage.
let memoryDriveAccessToken: string | null = null;
let currentUser: User | null = null;
const authListeners = new Set<(state: DriveAuthState) => void>();

export interface DriveAuthState {
  signedIn: boolean;
  hasDriveToken: boolean;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
}

function hasFirebaseEnvConfig(): boolean {
  return Boolean(
    import.meta.env.VITE_FIREBASE_API_KEY?.trim() &&
      import.meta.env.VITE_FIREBASE_AUTH_DOMAIN?.trim() &&
      import.meta.env.VITE_FIREBASE_PROJECT_ID?.trim()
  );
}

function getFirebaseAuth() {
  const apiKey = import.meta.env.VITE_FIREBASE_API_KEY?.trim();
  const authDomain = import.meta.env.VITE_FIREBASE_AUTH_DOMAIN?.trim();
  const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID?.trim();

  if (!apiKey || !authDomain || !projectId) {
    throw new Error(
      'Login OAuth do Google Drive não configurado no .env (VITE_FIREBASE_API_KEY / VITE_FIREBASE_AUTH_DOMAIN / VITE_FIREBASE_PROJECT_ID). Utilize a exportação/importação de arquivo local (.papyr.json.gz).'
    );
  }

  const effectiveConfig = {
    apiKey,
    authDomain,
    projectId,
    storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET?.trim() || undefined,
    messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() || undefined,
    appId: import.meta.env.VITE_FIREBASE_APP_ID?.trim() || undefined,
  };
  const app = getApps().length > 0 ? getApp() : initializeApp(effectiveConfig);
  return getAuth(app);
}

function emitAuthState() {
  const snapshot = getDriveAuthState();
  authListeners.forEach((cb) => cb(snapshot));
}

let initializedAuthObserver = false;

function ensureAuthObserver() {
  if (initializedAuthObserver || typeof window === 'undefined' || !hasFirebaseEnvConfig()) return;
  initializedAuthObserver = true;
  try {
    const auth = getFirebaseAuth();
    onAuthStateChanged(auth, (user) => {
      currentUser = user;
      if (!user) {
        memoryDriveAccessToken = null;
      }
      emitAuthState();
    });
  } catch (err) {
    console.error('Firebase Auth init error:', err);
  }
}

export function getDriveAuthState(): DriveAuthState {
  return {
    signedIn: Boolean(currentUser),
    hasDriveToken: Boolean(memoryDriveAccessToken),
    email: currentUser?.email || null,
    displayName: currentUser?.displayName || null,
    photoURL: currentUser?.photoURL || null,
  };
}

export function subscribeDriveAuth(listener: (state: DriveAuthState) => void): () => void {
  ensureAuthObserver();
  authListeners.add(listener);
  listener(getDriveAuthState());
  return () => {
    authListeners.delete(listener);
  };
}

export async function signInWithGoogleDrive(): Promise<DriveAuthState> {
  ensureAuthObserver();
  const auth = getFirebaseAuth();
  const provider = new GoogleAuthProvider();
  provider.addScope(DRIVE_SCOPE);
  provider.setCustomParameters({ prompt: 'select_account' });

  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  memoryDriveAccessToken = credential?.accessToken || null;
  currentUser = result.user;
  emitAuthState();

  if (!memoryDriveAccessToken) {
    throw new Error(
      'Google Sign-In succeeded, but Drive permission was not granted. Please retry and approve Google Drive file access.'
    );
  }

  return getDriveAuthState();
}

export async function signOutGoogleDrive(): Promise<void> {
  memoryDriveAccessToken = null;
  try {
    const auth = getFirebaseAuth();
    await signOut(auth);
  } finally {
    currentUser = null;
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
