import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Database,
  HardDrive,
  Cloud,
  Download,
  Upload,
  RefreshCw,
  Trash2,
  AlertCircle,
  CheckCircle2,
  Archive,
  LogOut,
  RotateCcw,
  X,
} from 'lucide-react';
import type { DriveBackupFile, LocalSnapshotRecord, ResearchProject } from '../types';
import {
  buildCompressedWorkspaceBackup,
  clearSearchCache,
  deleteLocalSnapshot,
  getDbStorageStats,
  listLocalSnapshots,
  parseCompressedWorkspaceBackup,
  saveLocalSnapshot,
  type DbStorageStats,
  type FullBackupEnvelope,
} from '../utils/projectDb';
import {
  deleteDriveBackup,
  downloadDriveBackup,
  listDriveBackups,
  signInWithGoogleDrive,
  signOutGoogleDrive,
  subscribeDriveAuth,
  uploadCompressedBackupToDrive,
  type DriveAuthState,
} from '../utils/googleDriveSync';
import { useI18n } from '../i18n/I18nContext';

interface CloudBackupPanelProps {
  projects: ResearchProject[];
  activeProjectId: string;
  onRestoreAllProjects: (envelope: FullBackupEnvelope, sourceLabel: string) => Promise<void>;
}

type ConfirmAction =
  | { kind: 'restore_envelope'; label: string; envelope: FullBackupEnvelope }
  | { kind: 'delete_snapshot'; snapshot: LocalSnapshotRecord }
  | { kind: 'delete_drive'; file: DriveBackupFile }
  | { kind: 'clear_cache' };

function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const CloudBackupPanel: React.FC<CloudBackupPanelProps> = ({
  projects,
  activeProjectId,
  onRestoreAllProjects,
}) => {
  const { pick } = useI18n();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [stats, setStats] = useState<DbStorageStats | null>(null);
  const [snapshots, setSnapshots] = useState<LocalSnapshotRecord[]>([]);
  const [snapshotLabel, setSnapshotLabel] = useState('');

  const [authState, setAuthState] = useState<DriveAuthState>({
    signedIn: false,
    hasDriveToken: false,
    email: null,
    displayName: null,
    photoURL: null,
  });
  const [driveFiles, setDriveFiles] = useState<DriveBackupFile[]>([]);
  const [isDriveBusy, setIsDriveBusy] = useState(false);
  const [isLocalBusy, setIsLocalBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // Mandatory explicit confirmation modal before any destructive / overwriting action
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);

  const refreshLocalMeta = useCallback(async () => {
    try {
      const [nextStats, nextSnaps] = await Promise.all([
        getDbStorageStats(),
        listLocalSnapshots(),
      ]);
      setStats(nextStats);
      setSnapshots(nextSnaps);
    } catch {
      // Ignore stats error
    }
  }, []);

  useEffect(() => {
    void refreshLocalMeta();
  }, [refreshLocalMeta, projects]);

  useEffect(() => {
    return subscribeDriveAuth((next) => {
      setAuthState(next);
    });
  }, []);

  const handleRefreshDriveList = useCallback(async () => {
    setErrorMsg(null);
    setIsDriveBusy(true);
    try {
      const files = await listDriveBackups();
      setDriveFiles(files);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : pick('Erro ao listar backups no Google Drive.', 'Failed to list Google Drive backups.')
      );
    } finally {
      setIsDriveBusy(false);
    }
  }, [pick]);

  const handleDownloadCompressedFile = async () => {
    setErrorMsg(null);
    setNoticeMsg(null);
    setIsLocalBusy(true);
    try {
      const { bytes, rawBytes, compressedBytes, filename } = await buildCompressedWorkspaceBackup(
        projects,
        activeProjectId
      );
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy], { type: 'application/gzip' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      const ratio = rawBytes > 0 ? Math.round((1 - compressedBytes / rawBytes) * 100) : 0;
      setNoticeMsg(
        pick(
          `Arquivo compactado baixado (${formatBytes(compressedBytes)}, ${ratio}% menor que JSON puro).`,
          `Compressed archive downloaded (${formatBytes(compressedBytes)}, ${ratio}% smaller than raw JSON).`
        )
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : pick('Erro ao compactar backup.', 'Failed to compress backup.')
      );
    } finally {
      setIsLocalBusy(false);
    }
  };

  const handleSelectCompressedFile = async (file?: File) => {
    if (!file) return;
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const buf = await file.arrayBuffer();
      const envelope = await parseCompressedWorkspaceBackup(new Uint8Array(buf));
      setConfirmAction({
        kind: 'restore_envelope',
        label: file.name,
        envelope,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : pick('Arquivo de backup inválido ou corrompido.', 'Invalid or corrupted backup file.')
      );
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSaveSnapshot = async () => {
    setErrorMsg(null);
    setNoticeMsg(null);
    setIsLocalBusy(true);
    try {
      const snap = await saveLocalSnapshot(
        snapshotLabel || `Snapshot ${new Date().toLocaleDateString()}`,
        projects,
        activeProjectId
      );
      setSnapshotLabel('');
      await refreshLocalMeta();
      setNoticeMsg(
        pick(
          `Snapshot "${snap.label}" salvo no IndexedDB (${formatBytes(snap.compressedBytes)}).`,
          `Snapshot "${snap.label}" saved in IndexedDB (${formatBytes(snap.compressedBytes)}).`
        )
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : pick('Erro ao salvar snapshot.', 'Failed to save snapshot.')
      );
    } finally {
      setIsLocalBusy(false);
    }
  };

  const handlePrepareSnapshotRestore = async (snap: LocalSnapshotRecord) => {
    setErrorMsg(null);
    try {
      const envelope = await parseCompressedWorkspaceBackup(new Uint8Array(snap.payloadGzip));
      setConfirmAction({
        kind: 'restore_envelope',
        label: `Snapshot "${snap.label}"`,
        envelope,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : pick('Falha ao descomprimir snapshot.', 'Failed to decompress snapshot.')
      );
    }
  };

  const handleSignInDrive = async () => {
    setErrorMsg(null);
    setNoticeMsg(null);
    setIsDriveBusy(true);
    try {
      await signInWithGoogleDrive();
      const files = await listDriveBackups();
      setDriveFiles(files);
      setNoticeMsg(
        pick(
          'Conectado ao Google Drive com escopo restrito (apenas arquivos criados pelo app).',
          'Connected to Google Drive with restricted scope (app-created files only).'
        )
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : pick('Não foi possível conectar ao Google Drive.', 'Could not sign in to Google Drive.')
      );
    } finally {
      setIsDriveBusy(false);
    }
  };

  const handleSignOutDrive = async () => {
    setErrorMsg(null);
    await signOutGoogleDrive();
    setDriveFiles([]);
  };

  const handleBackupNowToDrive = async () => {
    setErrorMsg(null);
    setNoticeMsg(null);
    setIsDriveBusy(true);
    try {
      const { bytes, rawBytes, compressedBytes, filename } = await buildCompressedWorkspaceBackup(
        projects,
        activeProjectId
      );
      await uploadCompressedBackupToDrive(filename, bytes);
      const files = await listDriveBackups();
      setDriveFiles(files);
      const ratio = rawBytes > 0 ? Math.round((1 - compressedBytes / rawBytes) * 100) : 0;
      setNoticeMsg(
        pick(
          `Backup enviado para "Papyr Backups" no Google Drive (${formatBytes(compressedBytes)}, ${ratio}% compactado).`,
          `Backup uploaded to "Papyr Backups" in Google Drive (${formatBytes(compressedBytes)}, ${ratio}% compressed).`
        )
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : pick('Erro ao enviar backup ao Google Drive.', 'Failed to upload backup to Google Drive.')
      );
    } finally {
      setIsDriveBusy(false);
    }
  };

  const handlePrepareDriveRestore = async (file: DriveBackupFile) => {
    setErrorMsg(null);
    setIsDriveBusy(true);
    try {
      const bytes = await downloadDriveBackup(file.id);
      const envelope = await parseCompressedWorkspaceBackup(bytes);
      setConfirmAction({
        kind: 'restore_envelope',
        label: `Google Drive: ${file.name}`,
        envelope,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : pick('Erro ao baixar backup do Google Drive.', 'Failed to download backup from Google Drive.')
      );
    } finally {
      setIsDriveBusy(false);
    }
  };

  const executeConfirmedAction = async () => {
    if (!confirmAction) return;
    const action = confirmAction;
    setConfirmAction(null);
    setErrorMsg(null);
    setNoticeMsg(null);

    try {
      if (action.kind === 'restore_envelope') {
        await onRestoreAllProjects(action.envelope, action.label);
        await refreshLocalMeta();
        setNoticeMsg(
          pick(
            `Projetos restaurados de ${action.label} (${action.envelope.projects.length} projetos).`,
            `Projects restored from ${action.label} (${action.envelope.projects.length} projects).`
          )
        );
      } else if (action.kind === 'delete_snapshot') {
        await deleteLocalSnapshot(action.snapshot.id);
        await refreshLocalMeta();
        setNoticeMsg(pick('Snapshot local excluído.', 'Local snapshot deleted.'));
      } else if (action.kind === 'delete_drive') {
        setIsDriveBusy(true);
        try {
          await deleteDriveBackup(action.file.id);
          const files = await listDriveBackups();
          setDriveFiles(files);
          setNoticeMsg(
            pick(
              `Backup "${action.file.name}" removido do Google Drive.`,
              `Backup "${action.file.name}" removed from Google Drive.`
            )
          );
        } finally {
          setIsDriveBusy(false);
        }
      } else if (action.kind === 'clear_cache') {
        await clearSearchCache();
        await refreshLocalMeta();
        setNoticeMsg(
          pick(
            'Cache local de buscas acadêmicas limpo com sucesso.',
            'Local academic search cache cleared successfully.'
          )
        );
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : pick('Falha ao executar ação.', 'Failed to execute action.')
      );
    }
  };

  return (
    <div className="space-y-5">
      {errorMsg && (
        <div className="px-4 py-3 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B] flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {errorMsg}
          </span>
          <button type="button" onClick={() => setErrorMsg(null)}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {noticeMsg && (
        <div className="px-4 py-3 rounded-lg bg-[#F0FDF4] border border-[#BBF7D0] text-xs text-[#166534] flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {noticeMsg}
          </span>
          <button type="button" onClick={() => setNoticeMsg(null)}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 1. IndexedDB Browser Database Overview */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
        <div className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-[#0F172A]">
              <Database className="w-4 h-4 text-[#1D4ED8] shrink-0" />
              <h2 className="text-sm font-semibold">
                {pick(
                  'Banco de Dados do Navegador (IndexedDB) & Snapshots Compactados',
                  'Browser Database (IndexedDB) & Compressed Snapshots'
                )}
              </h2>
            </div>
            <p className="text-xs text-[#475569]">
              {pick(
                'Todos os projetos, artigos, critérios de coerência, visões customizadas e o cache bruto das APIs acadêmicas ficam salvos automaticamente no IndexedDB deste navegador.',
                'All projects, articles, coherence criteria, custom views, and raw academic API search caches are automatically persisted in this browser’s IndexedDB.'
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isLocalBusy}
              onClick={() => void handleDownloadCompressedFile()}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              {pick('Baixar Backup (.papyr.json.gz)', 'Download Backup (.papyr.json.gz)')}
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".gz,.json,application/gzip,application/json"
              className="hidden"
              onChange={(e) => void handleSelectCompressedFile(e.target.files?.[0])}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5 text-[#475569]" />
              {pick('Restaurar Arquivo (.gz / .json)', 'Restore File (.gz / .json)')}
            </button>
          </div>
        </div>

        {/* Storage Metrics Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#E2E8F0] text-xs">
          <div className="px-5 py-3">
            <p className="text-[#64748B]">{pick('Projetos Salvos', 'Saved Projects')}</p>
            <p className="mt-0.5 text-base font-semibold font-mono tabular-nums text-[#0F172A]">
              {stats?.projectCount ?? projects.length}
            </p>
          </div>
          <div className="px-5 py-3">
            <p className="text-[#64748B]">{pick('Total de Artigos', 'Total Articles')}</p>
            <p className="mt-0.5 text-base font-semibold font-mono tabular-nums text-[#0F172A]">
              {stats?.totalArticles ?? 0}
            </p>
          </div>
          <div className="px-5 py-3 flex items-center justify-between gap-2">
            <div>
              <p className="text-[#64748B]">{pick('Cache de Buscas', 'Search Cache')}</p>
              <p className="mt-0.5 text-base font-semibold font-mono tabular-nums text-[#0F172A]">
                {stats?.searchCacheEntries ?? 0}{' '}
                <span className="text-[11px] font-normal text-[#64748B]">
                  ({formatBytes(stats?.searchCacheBytes)})
                </span>
              </p>
            </div>
            {(stats?.searchCacheEntries ?? 0) > 0 && (
              <button
                type="button"
                onClick={() => setConfirmAction({ kind: 'clear_cache' })}
                className="text-[11px] text-[#64748B] hover:text-[#B91C1C] underline"
              >
                {pick('Limpar', 'Clear')}
              </button>
            )}
          </div>
          <div className="px-5 py-3">
            <p className="text-[#64748B]">{pick('Uso Estimado (Browser)', 'Estimated Usage')}</p>
            <p className="mt-0.5 text-base font-semibold font-mono tabular-nums text-[#0F172A]">
              {formatBytes(stats?.estimatedUsageBytes)}
            </p>
          </div>
        </div>

        {/* Local Snapshots */}
        <div className="p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#0F172A] shrink-0">
              <HardDrive className="w-3.5 h-3.5 text-[#475569]" />
              {pick('Snapshots Locais Gzip', 'Local Gzip Snapshots')} ({snapshots.length})
            </div>
            <div className="flex flex-1 items-center gap-2">
              <input
                type="text"
                value={snapshotLabel}
                onChange={(e) => setSnapshotLabel(e.target.value)}
                placeholder={pick(
                  'Rótulo do snapshot (ex.: Pré-triagem ACM/IEEE)',
                  'Snapshot label (e.g. Pre-screening ACM/IEEE)'
                )}
                className="h-8 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md flex-1"
              />
              <button
                type="button"
                disabled={isLocalBusy}
                onClick={() => void handleSaveSnapshot()}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] whitespace-nowrap"
              >
                <Archive className="w-3.5 h-3.5 text-[#1D4ED8]" />
                {pick('Salvar Snapshot', 'Save Snapshot')}
              </button>
            </div>
          </div>

          {snapshots.length > 0 && (
            <div className="border border-[#E2E8F0] rounded-md divide-y divide-[#E2E8F0]">
              {snapshots.slice(0, 6).map((snap) => (
                <div
                  key={snap.id}
                  className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <span className="font-medium text-[#0F172A]">{snap.label}</span>
                    <span className="ml-2 font-mono text-[11px] text-[#64748B]">
                      {new Date(snap.createdAt).toLocaleString()} · {snap.projectCount}{' '}
                      {pick('proj.', 'proj.')} · {snap.articleCount}{' '}
                      {pick('art.', 'art.')} · {formatBytes(snap.compressedBytes)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handlePrepareSnapshotRestore(snap)}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1D4ED8] hover:underline"
                    >
                      <RotateCcw className="w-3 h-3" />
                      {pick('Restaurar', 'Restore')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmAction({ kind: 'delete_snapshot', snapshot: snap })}
                      className="p-1 text-[#94A3B8] hover:text-[#B91C1C]"
                      title={pick('Excluir snapshot', 'Delete snapshot')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* 2. Google Drive Compressed Cloud Backup */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
        <div className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-[#0F172A]">
              <Cloud className="w-4 h-4 text-[#15803D] shrink-0" />
              <h2 className="text-sm font-semibold">
                {pick(
                  'Backup Compactado em Nuvem (Google Drive)',
                  'Compressed Cloud Backup (Google Drive)'
                )}
              </h2>
            </div>
            <p className="text-xs text-[#475569] max-w-2xl">
              {pick(
                'Salve todos os seus projetos compactados em Gzip (.papyr.json.gz) na pasta "Papyr Backups" do seu Google Drive. O token OAuth permanece apenas em memória (nunca salvo em disco) e o escopo drive.file acessa somente arquivos criados por este app.',
                'Back up all your projects as Gzip-compressed archives (.papyr.json.gz) inside your Google Drive "Papyr Backups" folder. The OAuth token stays strictly in memory and drive.file only touches app-created files.'
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {!authState.hasDriveToken ? (
              <button
                type="button"
                disabled={isDriveBusy}
                onClick={() => void handleSignInDrive()}
                className="gsi-material-button"
              >
                <div className="gsi-material-button-state" />
                <div className="gsi-material-button-content-wrapper">
                  <div className="gsi-material-button-icon">
                    <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">
                      <path
                        fill="#EA4335"
                        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                      />
                      <path
                        fill="#4285F4"
                        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                      />
                      <path
                        fill="#34A853"
                        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                      />
                    </svg>
                  </div>
                  <span className="gsi-material-button-contents">
                    {pick('Conectar Google Drive', 'Sign in with Google')}
                  </span>
                </div>
              </button>
            ) : (
              <>
                <span className="text-xs font-medium text-[#15803D]">
                  {authState.email || pick('Conectado', 'Connected')}
                </span>
                <button
                  type="button"
                  disabled={isDriveBusy}
                  onClick={() => void handleBackupNowToDrive()}
                  className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-white bg-[#15803D] rounded-md hover:bg-[#166534] disabled:opacity-50 whitespace-nowrap"
                >
                  {isDriveBusy ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Cloud className="w-3.5 h-3.5" />
                  )}
                  {pick('Enviar Backup Agora (.gz)', 'Backup Now (.gz)')}
                </button>
                <button
                  type="button"
                  disabled={isDriveBusy}
                  onClick={() => void handleRefreshDriveList()}
                  className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isDriveBusy ? 'animate-spin' : ''}`} />
                  {pick('Atualizar', 'Refresh')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleSignOutDrive()}
                  className="inline-flex items-center gap-1 h-9 px-3 text-xs font-medium text-[#64748B] hover:text-[#B91C1C] border border-[#E2E8F0] rounded-md whitespace-nowrap"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  {pick('Desconectar', 'Sign Out')}
                </button>
              </>
            )}
          </div>
        </div>

        {authState.hasDriveToken && (
          <div className="p-5">
            {driveFiles.length === 0 ? (
              <p className="text-xs text-[#64748B]">
                {pick(
                  'Nenhum backup encontrado na pasta "Papyr Backups" ainda. Clique em "Enviar Backup Agora (.gz)" para criar o primeiro.',
                  'No backups found in "Papyr Backups" yet. Click "Backup Now (.gz)" to create your first cloud archive.'
                )}
              </p>
            ) : (
              <div className="border border-[#E2E8F0] rounded-md divide-y divide-[#E2E8F0]">
                {driveFiles.map((file) => (
                  <div
                    key={file.id}
                    className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-mono font-medium text-[#0F172A]">{file.name}</span>
                      <span className="ml-2 text-[11px] font-mono text-[#64748B]">
                        {new Date(file.modifiedTime).toLocaleString()} ·{' '}
                        {file.size ? formatBytes(Number(file.size)) : '—'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isDriveBusy}
                        onClick={() => void handlePrepareDriveRestore(file)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-[#1D4ED8] bg-[#EFF6FF] border border-[#BFDBFE] rounded hover:bg-[#DBEAFE]"
                      >
                        <RotateCcw className="w-3 h-3" />
                        {pick('Restaurar', 'Restore')}
                      </button>
                      <button
                        type="button"
                        disabled={isDriveBusy}
                        onClick={() => setConfirmAction({ kind: 'delete_drive', file })}
                        className="p-1 text-[#94A3B8] hover:text-[#B91C1C]"
                        title={pick('Excluir backup do Drive', 'Delete Drive backup')}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Mandatory Custom React Confirmation Modal */}
      {confirmAction && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/40 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-lg w-full max-w-md p-5 space-y-4">
            <h3 className="text-sm font-semibold text-[#0F172A]">
              {confirmAction.kind === 'restore_envelope'
                ? pick('Confirmar restauração de projetos?', 'Confirm restoring projects?')
                : confirmAction.kind === 'delete_drive'
                ? pick('Excluir backup do Google Drive?', 'Delete Google Drive backup?')
                : confirmAction.kind === 'delete_snapshot'
                ? pick('Excluir snapshot local?', 'Delete local snapshot?')
                : pick('Limpar cache local de buscas?', 'Clear local search cache?')}
            </h3>

            <div className="text-xs text-[#475569] leading-relaxed space-y-1.5">
              {confirmAction.kind === 'restore_envelope' && (
                <>
                  <p>
                    {pick(
                      `Você está prestes a restaurar "${confirmAction.label}". Esta ação substituirá os projetos atuais neste navegador.`,
                      `You are about to restore "${confirmAction.label}". This will replace your current projects in this browser.`
                    )}
                  </p>
                  <p className="font-mono text-[11px] text-[#0F172A] bg-[#F8FAFC] p-2 rounded border border-[#E2E8F0]">
                    {confirmAction.envelope.projects.length} {pick('projetos', 'projects')} ·{' '}
                    {confirmAction.envelope.projects.reduce((s, p) => s + p.articles.length, 0)}{' '}
                    {pick('artigos', 'articles')} ·{' '}
                    {new Date(confirmAction.envelope.exportedAt).toLocaleString()}
                  </p>
                </>
              )}
              {confirmAction.kind === 'delete_drive' && (
                <p>
                  {pick(
                    `O arquivo "${confirmAction.file.name}" será removido permanentemente do seu Google Drive.`,
                    `The file "${confirmAction.file.name}" will be permanently removed from your Google Drive.`
                  )}
                </p>
              )}
              {confirmAction.kind === 'delete_snapshot' && (
                <p>
                  {pick(
                    `O snapshot "${confirmAction.snapshot.label}" será removido do IndexedDB local.`,
                    `The snapshot "${confirmAction.snapshot.label}" will be removed from local IndexedDB.`
                  )}
                </p>
              )}
              {confirmAction.kind === 'clear_cache' && (
                <p>
                  {pick(
                    'As respostas em cache de OpenAlex, Crossref, Semantic Scholar, DBLP e arXiv serão apagadas. Seus projetos e artigos importados não serão afetados.',
                    'Cached responses from OpenAlex, Crossref, Semantic Scholar, DBLP, and arXiv will be cleared. Your projects and imported articles are unaffected.'
                  )}
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="h-9 px-3.5 text-xs font-medium text-[#475569] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC]"
              >
                {pick('Cancelar', 'Cancel')}
              </button>
              <button
                type="button"
                onClick={() => void executeConfirmedAction()}
                className={`h-9 px-4 text-xs font-medium text-white rounded-md ${
                  confirmAction.kind === 'restore_envelope'
                    ? 'bg-[#B45309] hover:bg-[#92400E]'
                    : 'bg-[#B91C1C] hover:bg-[#991B1B]'
                }`}
              >
                {confirmAction.kind === 'restore_envelope'
                  ? pick('Confirmar Restauração', 'Confirm Restore')
                  : pick('Confirmar Exclusão', 'Confirm Delete')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
