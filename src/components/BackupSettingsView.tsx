import React from 'react';
import { Bot, RefreshCw, ShieldCheck } from 'lucide-react';
import type { ResearchProject } from '../types';
import type { FullBackupEnvelope } from '../utils/projectDb';
import type { LocalProviderStatus } from '../utils/safeFetch';
import { AiCredentialsPanel } from './AiCredentialsPanel';
import { CloudBackupPanel } from './CloudBackupPanel';
import { DoclingPanel } from './DoclingPanel';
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
            'Altere o provedor e o modelo padrão de IA a qualquer momento (Gemini, OpenAI GPT, Anthropic Claude, Ollama/LM Studio ou Sem IA), escolha o motor de conversão de PDF (nativo ou IBM Docling), gerencie backups locais (.papyr.json.gz) e sincronize seus projetos.',
            'Switch your AI provider and default model anytime (Gemini, OpenAI GPT, Anthropic Claude, Ollama/LM Studio, or No AI), choose the PDF conversion engine (native or IBM Docling), manage local backups (.papyr.json.gz), and sync your projects.'
          )}
        </p>
      </div>

      {/* AI Provider & Default Model Section */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="w-8 h-8 rounded-md bg-[#EFF6FF] text-[#1D4ED8] flex items-center justify-center shrink-0 mt-0.5">
              <Bot className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-[#0F172A]">
                {pick('Provedor de IA & Modelo Padrão', 'AI Provider & Default Model')}
              </h2>
              <p className="text-xs text-[#64748B] mt-0.5">
                {pick(
                  'Troque livremente entre Gemini, OpenAI (GPT), Anthropic (Claude), Vertex AI, servidor local (Ollama / LM Studio) ou Modo sem IA.',
                  'Switch freely between Gemini, OpenAI (GPT), Anthropic (Claude), Vertex AI, local server (Ollama / LM Studio), or No AI Mode.'
                )}
              </p>
            </div>
          </div>

          {providerStatus && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border font-medium ${
                  providerStatus.activeProvider === 'none'
                    ? 'bg-[#F1F5F9] border-[#CBD5E1] text-[#475569]'
                    : providerStatus.configured
                    ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#15803D]'
                    : 'bg-[#FFFBEB] border-[#FDE68A] text-[#B45309]'
                }`}
              >
                {providerStatus.activeProviderLabel}
                {providerStatus.defaultModel ? ` · ${providerStatus.defaultModel}` : ''}
              </span>
            </div>
          )}
        </div>

        <AiCredentialsPanel
          providerStatus={providerStatus}
          onProviderStatusChange={onProviderStatusChange}
          showAcademicKeys
        />
      </section>

      <div id="pdf-engine-settings" className="scroll-mt-6">
        <DoclingPanel />
      </div>

      <CloudBackupPanel
        projects={projects}
        activeProjectId={activeProjectId}
        onRestoreAllProjects={onRestoreAllProjects}
      />

      {/* Compact Local Server & PDF Engine Status Strip */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg px-5 py-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[#64748B]">
            <ShieldCheck className="w-4 h-4 text-[#1D4ED8] shrink-0" />
            <span className="font-medium text-[#0F172A]">
              {pick('Sessão & Servidor IA:', 'Session & AI Server:')}
            </span>
            <span
              className={
                providerStatus?.activeProvider === 'none'
                  ? 'text-[#475569] font-medium'
                  : providerStatus?.configured
                  ? 'text-[#15803D] font-medium'
                  : 'text-[#B45309] font-medium'
              }
            >
              {providerStatus
                ? providerStatus.activeProvider === 'none'
                  ? pick('Modo sem IA (0 tokens) ativo', 'No AI Mode (0 tokens) active')
                  : providerStatus.configured
                  ? `${providerStatus.activeProviderLabel}${providerStatus.defaultModel ? ` (${providerStatus.defaultModel})` : ''}`
                  : pick(
                      `${providerStatus.activeProviderLabel} sem credencial configurada`,
                      `${providerStatus.activeProviderLabel} missing credentials`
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
        </div>

      </section>
    </div>
  );
};
