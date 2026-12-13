import React from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import type { ResearchProject } from '../types';
import type { FullBackupEnvelope } from '../utils/projectDb';
import type { LocalProviderStatus } from '../utils/safeFetch';
import { CloudBackupPanel } from './CloudBackupPanel';
import { useI18n } from '../i18n/I18nContext';

interface BackupSettingsViewProps {
  projects: ResearchProject[];
  activeProjectId: string;
  providerStatus: LocalProviderStatus | null;
  localSessionActive: boolean;
  isRenewingSession: boolean;
  onRenewLocalSession: () => Promise<void>;
  onRestoreAllProjects: (envelope: FullBackupEnvelope, sourceLabel: string) => Promise<void>;
}

export const BackupSettingsView: React.FC<BackupSettingsViewProps> = ({
  projects,
  activeProjectId,
  providerStatus,
  localSessionActive,
  isRenewingSession,
  onRenewLocalSession,
  onRestoreAllProjects,
}) => {
  const { pick } = useI18n();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
          {pick('Backup & Configurações', 'Backup & Settings')}
        </h1>
        <p className="mt-1 text-sm text-[#475569] max-w-2xl">
          {pick(
            'Gerencie a persistência local no IndexedDB (sem tela de login), crie snapshots compactados (.papyr.json.gz), sincronize direto com uma pasta local (OneDrive / Drive Desktop) ou conecte opcionalmente ao Google Drive via OAuth nativo sem Firebase.',
            'Manage local IndexedDB persistence (no login required), create compressed snapshots (.papyr.json.gz), sync directly to a local folder (OneDrive / Drive Desktop), or optionally connect Google Drive via native Firebase-free OAuth.'
          )}
        </p>
      </div>

      <CloudBackupPanel
        projects={projects}
        activeProjectId={activeProjectId}
        onRestoreAllProjects={onRestoreAllProjects}
      />

      {/* Compact Local Server Session Status Strip */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg px-5 py-4 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[#64748B]">
          <ShieldCheck className="w-4 h-4 text-[#1D4ED8] shrink-0" />
          <span className="font-medium text-[#0F172A]">
            {pick('Sessão & Servidor IA:', 'Session & AI Server:')}
          </span>
          <span
            className={
              providerStatus?.configured
                ? 'text-[#15803D] font-medium'
                : 'text-[#B45309] font-medium'
            }
          >
            {providerStatus
              ? providerStatus.configured
                ? pick('Gemini configurado no servidor', 'Gemini configured on server')
                : pick('Gemini sem chave configurada', 'Gemini key not configured')
              : pick('Verificando...', 'Checking...')}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {localSessionActive
              ? pick('Sessão em memória ativa', 'In-memory session active')
              : pick('Sessão aguardando renovação', 'Session awaiting renewal')}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void onRenewLocalSession()}
          disabled={isRenewingSession}
          className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#475569] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] disabled:opacity-50 whitespace-nowrap"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isRenewingSession ? 'animate-spin' : ''}`} />
          {pick('Renovar Sessão', 'Renew Session')}
        </button>
      </section>
    </div>
  );
};