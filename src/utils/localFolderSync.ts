import { deleteAppMetaValue, getAppMetaValue, setAppMetaValue } from './projectDb';

const META_KEY_FOLDER_HANDLE = 'localSyncFolderHandle';
const META_KEY_LAST_SYNC_AT = 'localSyncFolderLastSyncAt';

type PermissionStateMode = 'granted' | 'denied' | 'prompt';

interface WritableFileStreamLike {
    write: (data: BlobPart | BufferSource) => Promise<void>;
    close: () => Promise<void>;
}

interface FileHandleLike {
    kind: 'file';
    name: string;
    getFile: () => Promise<File>;
    createWritable: () => Promise<WritableFileStreamLike>;
}

interface DirectoryHandleLike {
    kind: 'directory';
    name: string;
    queryPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionStateMode>;
    requestPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionStateMode>;
    values?: () => AsyncIterable<FileHandleLike | DirectoryHandleLike>;
    getFileHandle: (name: string, options?: { create?: boolean }) => Promise<FileHandleLike>;
    removeEntry: (name: string) => Promise<void>;
}

interface DirectoryPickerWindow extends Window {
    showDirectoryPicker?: (options?: {
        id?: string;
        mode?: 'read' | 'readwrite';
        startIn?: 'desktop' | 'documents' | 'downloads' | 'music' | 'pictures' | 'videos';
    }) => Promise<DirectoryHandleLike>;
}

export interface LocalFolderBackupFile {
    name: string;
    size: number;
    lastModified: number;
}

export interface LocalFolderSyncState {
    supported: boolean;
    folderName: string | null;
    permission: PermissionStateMode | 'none';
    lastSyncedAt: string | null;
}

export function isLocalFolderSyncSupported(): boolean {
    return (
        typeof window !== 'undefined' &&
        typeof (window as DirectoryPickerWindow).showDirectoryPicker === 'function'
    );
}

function isPapyrBackupFilename(name: string): boolean {
    const lower = name.toLowerCase();
    return (
        lower.endsWith('.papyr.json.gz') ||
        lower.endsWith('.json.gz') ||
        lower.endsWith('.papyr.json') ||
        (lower.startsWith('papyr') && lower.endsWith('.json'))
    );
}

async function queryHandlePermission(handle: DirectoryHandleLike): Promise<PermissionStateMode> {
    if (typeof handle.queryPermission !== 'function') {
        return 'granted';
    }
    try {
        return await handle.queryPermission({ mode: 'readwrite' });
    } catch {
        return 'prompt';
    }
}

async function requestHandlePermission(handle: DirectoryHandleLike): Promise<PermissionStateMode> {
    if (typeof handle.requestPermission !== 'function') {
        return 'granted';
    }
    try {
        return await handle.requestPermission({ mode: 'readwrite' });
    } catch {
        return 'denied';
    }
}

async function getSavedHandle(): Promise<DirectoryHandleLike | null> {
    try {
        const raw = await getAppMetaValue<DirectoryHandleLike>(META_KEY_FOLDER_HANDLE);
        if (raw && raw.kind === 'directory' && typeof raw.getFileHandle === 'function') {
            return raw;
        }
        return null;
    } catch {
        return null;
    }
}

export async function getSavedFolderSyncState(): Promise<LocalFolderSyncState> {
    const supported = isLocalFolderSyncSupported();
    const lastSyncedAt = await getAppMetaValue<string>(META_KEY_LAST_SYNC_AT).catch(() => null);
    if (!supported) {
        return {
            supported: false,
            folderName: null,
            permission: 'none',
            lastSyncedAt,
        };
    }

    const handle = await getSavedHandle();
    if (!handle) {
        return {
            supported: true,
            folderName: null,
            permission: 'none',
            lastSyncedAt: null,
        };
    }

    const permission = await queryHandlePermission(handle);
    return {
        supported: true,
        folderName: handle.name,
        permission,
        lastSyncedAt,
    };
}

export async function linkLocalBackupFolder(): Promise<LocalFolderSyncState | null> {
    if (!isLocalFolderSyncSupported()) {
        throw new Error('UNSUPPORTED_BROWSER');
    }

    const picker = (window as DirectoryPickerWindow).showDirectoryPicker!;
    let handle: DirectoryHandleLike;
    try {
        handle = await picker({
            id: 'papyr-backups',
            mode: 'readwrite',
            startIn: 'documents',
        });
    } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
            return null;
        }
        if (err instanceof DOMException && err.name === 'SecurityError') {
            throw new Error('IFRAME_BLOCKED');
        }
        throw err;
    }

    let permission = await queryHandlePermission(handle);
    if (permission !== 'granted') {
        permission = await requestHandlePermission(handle);
    }

    await setAppMetaValue(META_KEY_FOLDER_HANDLE, handle);
    const lastSyncedAt = await getAppMetaValue<string>(META_KEY_LAST_SYNC_AT).catch(() => null);

    return {
        supported: true,
        folderName: handle.name,
        permission,
        lastSyncedAt,
    };
}

export async function reauthorizeLocalBackupFolder(): Promise<LocalFolderSyncState> {
    const handle = await getSavedHandle();
    if (!handle) {
        return {
            supported: isLocalFolderSyncSupported(),
            folderName: null,
            permission: 'none',
            lastSyncedAt: null,
        };
    }

    const permission = await requestHandlePermission(handle);
    const lastSyncedAt = await getAppMetaValue<string>(META_KEY_LAST_SYNC_AT).catch(() => null);
    return {
        supported: true,
        folderName: handle.name,
        permission,
        lastSyncedAt,
    };
}

export async function unlinkLocalBackupFolder(): Promise<void> {
    await Promise.all([
        deleteAppMetaValue(META_KEY_FOLDER_HANDLE),
        deleteAppMetaValue(META_KEY_LAST_SYNC_AT),
    ]);
}

async function requireWritableHandle(): Promise<DirectoryHandleLike> {
    const handle = await getSavedHandle();
    if (!handle) {
        throw new Error('NO_FOLDER_LINKED');
    }
    let permission = await queryHandlePermission(handle);
    if (permission !== 'granted') {
        permission = await requestHandlePermission(handle);
    }
    if (permission !== 'granted') {
        throw new Error('FOLDER_PERMISSION_DENIED');
    }
    return handle;
}

export async function listLocalFolderBackups(): Promise<LocalFolderBackupFile[]> {
    const handle = await getSavedHandle();
    if (!handle) return [];

    const permission = await queryHandlePermission(handle);
    if (permission !== 'granted' || typeof handle.values !== 'function') {
        return [];
    }

    const items: LocalFolderBackupFile[] = [];
    for await (const entry of handle.values()) {
        if (entry.kind === 'file' && isPapyrBackupFilename(entry.name)) {
            try {
                const file = await entry.getFile();
                items.push({
                    name: entry.name,
                    size: file.size,
                    lastModified: file.lastModified,
                });
            } catch {
                // Ignore unreadable transient files
            }
        }
    }

    return items.sort((a, b) => b.lastModified - a.lastModified);
}

export async function saveBackupToLocalFolder(
    filename: string,
    gzipBytes: Uint8Array
): Promise<{ file: LocalFolderBackupFile; syncedAt: string }> {
    const handle = await requireWritableHandle();
    const fileHandle = await handle.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();

    const copy = new Uint8Array(gzipBytes.byteLength);
    copy.set(gzipBytes);
    await writable.write(copy);
    await writable.close();

    const syncedAt = new Date().toISOString();
    await setAppMetaValue(META_KEY_LAST_SYNC_AT, syncedAt);

    const saved = await fileHandle.getFile();
    return {
        file: {
            name: saved.name,
            size: saved.size,
            lastModified: saved.lastModified,
        },
        syncedAt,
    };
}

export async function readBackupFromLocalFolder(filename: string): Promise<Uint8Array> {
    const handle = await requireWritableHandle();
    const fileHandle = await handle.getFileHandle(filename);
    const file = await fileHandle.getFile();
    const buf = await file.arrayBuffer();
    return new Uint8Array(buf);
}

export async function deleteBackupFromLocalFolder(filename: string): Promise<void> {
    const handle = await requireWritableHandle();
    await handle.removeEntry(filename);
}