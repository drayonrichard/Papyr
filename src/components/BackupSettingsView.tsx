import React from 'react';
import { KeyRound, RefreshCw, ShieldCheck } from 'lucide-react';
import type { ResearchProject } from '../types';
import type { FullBackupEnvelope } from '../utils/projectDb';
import type { LocalProviderStatus } from '../utils/safeFetch';
import { AiCredentialsPanel } from './AiCredentialsPanel';
import { CloudBackupPanel } from './CloudBackupPanel';
import { useI18n } from '../i18n/I18nContext';

interface BackupSettingsViewProps {
  projects: ResearchProject[];
  activeProjectId: string;
  providerStatus: LocalProviderStatus | null;
  localSessionActive: boolean;
  isRenewingSession: boolean;
  onProviderStatusChange: (status: LocalProviderStatus) => void;
  onRenewLocalSession: () => Promise<void>;
  onRestoreAllProjects: (envelope: FullBackupEnvelope, sourceLabel: string) => Promise<void>;
}

export const BackupSettingsView: React.FC<BackupSettingsViewProps> = ({
  projects,
  activeProjectId,
  providerStatus,
  localSessionActive,
  isRenewingSession,
  onProviderStatusChange,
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
            'Gerencie o provedor de IA e credenciais locais do servidor, crie snapshots compactados (.papyr.json.gz) e sincronize backups com o Google Drive.',
            'Manage your local server AI provider and credentials, create Gzip-compressed snapshots (.papyr.json.gz), and sync backups to Google Drive.'
          )}
        </p>
      </div>

      {/* AI Provider & Server-Local Credentials */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-start gap-2.5">
            <KeyRound className="w-4 h-4 text-[#1D4ED8] shrink-0 mt-0.5" />
            <div>
              <h2 className="text-sm font-semibold text-[#0F172A]">
                {pick('Provedor de IA & Credenciais Locais', 'AI Provider & Local Credentials')}
              </h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                {pick(
                  'Configure e valide Gemini (AI Studio), Vertex AI, OpenAI, Anthropic Claude ou um servidor compatível local. As chaves ficam apenas no servidor local.',
                  'Configure and validate Gemini (AI Studio), Vertex AI, OpenAI, Anthropic Claude, or a local compatible server. Keys remain strictly on the local server.'
                )}
              </p>
            </div>
          </div>
        </div>

        <AiCredentialsPanel
          providerStatus={providerStatus}
          onProviderStatusChange={onProviderStatusChange}
          showAcademicKeys
        />
      </section>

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
                ? `${providerStatus.activeProviderLabel}${
                    providerStatus.activeModel ? ` (${providerStatus.activeModel})` : ''
                  } · ${
                    providerStatus.authMode === 'local_file'
                      ? pick('arquivo local', 'local file')
                      : '.env'
                  }`
                : pick(
                    `${providerStatus.activeProviderLabel}: credencial pendente`,
                    `${providerStatus.activeProviderLabel}: credential pending`
                  )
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
