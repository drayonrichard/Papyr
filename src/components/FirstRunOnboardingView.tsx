import React, { useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  FolderPlus,
  Globe,
  KeyRound,
  Lock,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import type { ProjectTemplateKind } from '../types';
import {
  isStructuredTetradTemplate,
  parseCompressedWorkspaceBackup,
  type FullBackupEnvelope,
} from '../utils/projectDb';
import type { LocalProviderStatus } from '../utils/safeFetch';
import { AiCredentialsPanel } from './AiCredentialsPanel';
import { useI18n } from '../i18n/I18nContext';

interface FirstRunOnboardingViewProps {
  providerStatus: LocalProviderStatus | null;
  localSessionActive: boolean;
  isRenewingSession: boolean;
  onProviderStatusChange: (status: LocalProviderStatus) => void;
  onVerifyAndUnlockGemini: () => Promise<{ ok: boolean; configured: boolean }>;
  onCreateFirstProject: (input: {
    name: string;
    researchTopic: string;
    researchObjective: string;
    templateKind: ProjectTemplateKind;
  }) => Promise<void>;
  onRestoreBackup: (envelope: FullBackupEnvelope, sourceLabel: string) => Promise<void>;
}

export const FirstRunOnboardingView: React.FC<FirstRunOnboardingViewProps> = ({
  providerStatus,
  localSessionActive,
  onProviderStatusChange,
  onCreateFirstProject,
  onRestoreBackup,
}) => {
  const { lang, setLang, pick } = useI18n();

  const [aiVerified, setAiVerified] = useState(false);
  const [localOnlyBypass, setLocalOnlyBypass] = useState(false);
  const [localBypassNote, setLocalBypassNote] = useState<string | null>(null);

  const [projectName, setProjectName] = useState('');
  const [researchTopic, setResearchTopic] = useState('');
  const [researchObjective, setResearchObjective] = useState('');
  const [templateKind, setTemplateKind] = useState<ProjectTemplateKind>('general');
  const [isCreating, setIsCreating] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isServerAiConfigured = Boolean(providerStatus?.configured);
  const step2Unlocked = isServerAiConfigured || aiVerified || localOnlyBypass;

  const handleSubmitCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = projectName.trim();
    if (!cleanName || !step2Unlocked) return;
    setIsCreating(true);
    try {
      await onCreateFirstProject({
        name: cleanName,
        researchTopic: researchTopic.trim(),
        researchObjective: researchObjective.trim(),
        templateKind,
      });
    } finally {
      setIsCreating(false);
    }
  };

  const handleBackupFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setRestoreError(null);
    try {
      const buf = await file.arrayBuffer();
      const envelope = await parseCompressedWorkspaceBackup(new Uint8Array(buf));
      await onRestoreBackup(envelope, file.name);
    } catch (err) {
      setRestoreError(
        err instanceof Error
          ? err.message
          : pick('Falha ao ler o arquivo de backup.', 'Failed to read backup archive.')
      );
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col">
      {/* Top Header */}
      <header className="h-14 bg-white border-b border-[#E2E8F0] px-6 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <span className="font-display text-lg font-bold tracking-tight text-[#0F172A]">
            Papyr
          </span>
          <span className="text-xs text-[#64748B] border-l border-[#E2E8F0] pl-2.5">
            {pick('Configuração Inicial', 'Initial Setup')}
          </span>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <Globe className="w-3.5 h-3.5 text-[#64748B]" />
          <div
            className="inline-flex items-center p-0.5 rounded-md bg-[#F1F5F9] border border-[#E2E8F0]"
            role="group"
            aria-label={pick('Selecionar idioma', 'Select language')}
          >
            <button
              type="button"
              onClick={() => setLang('pt')}
              className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors ${
                lang === 'pt'
                  ? 'bg-white text-[#0F172A] shadow-xs'
                  : 'text-[#64748B] hover:text-[#0F172A]'
              }`}
            >
              PT
            </button>
            <button
              type="button"
              onClick={() => setLang('en')}
              className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors ${
                lang === 'en'
                  ? 'bg-white text-[#0F172A] shadow-xs'
                  : 'text-[#64748B] hover:text-[#0F172A]'
              }`}
            >
              EN
            </button>
          </div>
        </div>
      </header>

      {/* Main Centered Onboarding Flow */}
      <main className="flex-1 max-w-3xl w-full mx-auto px-4 sm:px-6 py-10 space-y-6">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
            {pick('Bem-vindo ao Papyr', 'Welcome to Papyr')}
          </h1>
          <p className="text-sm text-[#475569]">
            {pick(
              'Configure o provedor de IA de sua preferência diretamente abaixo (as credenciais ficam salvas apenas no servidor local) e crie seu primeiro projeto de revisão sistemática.',
              'Configure your preferred AI provider right below (credentials are stored strictly on your local server) and create your first systematic review project.'
            )}
          </p>
        </div>

        {/* STEP 1: Configure & Validate AI Provider */}
        <section
          className={`bg-white border rounded-lg p-6 space-y-4 transition-colors ${
            aiVerified && isServerAiConfigured
              ? 'border-[#86EFAC]'
              : 'border-[#E2E8F0]'
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div
                className={`w-7 h-7 rounded-md flex items-center justify-center text-xs font-bold shrink-0 mt-0.5 ${
                  isServerAiConfigured
                    ? 'bg-[#DCFCE7] text-[#15803D]'
                    : 'bg-[#EFF6FF] text-[#1D4ED8]'
                }`}
              >
                {isServerAiConfigured ? <Check className="w-4 h-4" /> : '1'}
              </div>
              <div>
                <h2 className="text-base font-semibold text-[#0F172A] flex items-center gap-2">
                  <span>
                    {pick(
                      'Configurar Provedor de IA (Local)',
                      'Configure AI Provider (Local)'
                    )}
                  </span>
                </h2>
                <p className="text-xs text-[#64748B] mt-0.5">
                  {pick(
                    'Escolha entre Gemini (AI Studio), Vertex AI, OpenAI, Anthropic Claude ou um servidor local compatível (Ollama / LM Studio).',
                    'Choose between Gemini (AI Studio), Vertex AI, OpenAI, Anthropic Claude, or a local OpenAI-compatible server (Ollama / LM Studio).'
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 text-xs font-medium">
              {aiVerified && isServerAiConfigured ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#F0FDF4] border border-[#BBF7D0] text-[#15803D]">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {providerStatus?.activeProviderLabel || pick('IA Verificada', 'AI Verified')}
                </span>
              ) : isServerAiConfigured ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8]">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  {providerStatus?.activeProviderLabel ||
                    pick('Credencial detectada no servidor', 'Credential detected on server')}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#FFFBEB] border border-[#FDE68A] text-[#B45309]">
                  <KeyRound className="w-3.5 h-3.5" />
                  {pick('Aguardando configuração de IA', 'Awaiting AI setup')}
                </span>
              )}
            </div>
          </div>

          <AiCredentialsPanel
            providerStatus={providerStatus}
            onProviderStatusChange={(next) => {
              onProviderStatusChange(next);
              if (next.configured) setLocalOnlyBypass(false);
            }}
            onVerified={(next) => {
              onProviderStatusChange(next);
              setAiVerified(true);
              setLocalOnlyBypass(false);
            }}
          />

          {localBypassNote && (
            <div className="p-3 rounded-md border bg-[#F0FDF4] border-[#BBF7D0] text-xs text-[#166534]">
              {localBypassNote}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#F1F5F9]">
            <div>
              {!step2Unlocked && (
                <button
                  type="button"
                  onClick={() => {
                    setLocalOnlyBypass(true);
                    setLocalBypassNote(
                      pick(
                        'Modo local (0 tokens) ativado. Você pode criar seu projeto, buscar artigos e baixar PDFs/Markdown localmente.',
                        'Local mode (0 tokens) enabled. You can create your project, discover papers, and download PDFs/Markdown locally.'
                      )
                    );
                  }}
                  className="h-8 text-xs font-medium text-[#475569] hover:text-[#0F172A] underline"
                >
                  {pick(
                    'Continuar sem IA por enquanto (Modo Local 0 tokens)',
                    'Continue without AI for now (0-token Local Mode)'
                  )}
                </button>
              )}
            </div>

            <span className="text-[11px] text-[#64748B]">
              {localSessionActive
                ? pick('Sessão local segura ativa', 'Secure local session active')
                : pick('Sessão local aguardando ativação', 'Local session awaiting activation')}
            </span>
          </div>
        </section>

        {/* STEP 2: Create First Research Project (or Restore Backup) */}
        <section
          className={`bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-5 transition-opacity ${
            step2Unlocked ? 'opacity-100' : 'opacity-60'
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div
                className={`w-7 h-7 rounded-md flex items-center justify-center text-xs font-bold shrink-0 mt-0.5 ${
                  step2Unlocked
                    ? 'bg-[#EFF6FF] text-[#1D4ED8]'
                    : 'bg-[#F1F5F9] text-[#94A3B8]'
                }`}
              >
                2
              </div>
              <div>
                <h2 className="text-base font-semibold text-[#0F172A] flex items-center gap-2">
                  <span>
                    {pick(
                      'Criar seu Primeiro Projeto de Pesquisa',
                      'Create Your First Research Project'
                    )}
                  </span>
                  {!step2Unlocked && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-normal text-[#94A3B8]">
                      <Lock className="w-3 h-3" />
                      {pick('Libere a Etapa 1 primeiro', 'Complete Step 1 first')}
                    </span>
                  )}
                </h2>
                <p className="text-xs text-[#64748B] mt-0.5">
                  {pick(
                    'Escolha o nome do seu projeto, o modelo de síntese e o tema científico (você poderá editar o nome e tema a qualquer momento depois).',
                    'Choose your project name, synthesis template, and research topic (you can edit the name and topic anytime later).'
                  )}
                </p>
              </div>
            </div>

            <div>
              <input
                ref={fileInputRef}
                type="file"
                accept=".gz,.json"
                onChange={(e) => void handleBackupFileSelected(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={!step2Unlocked}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#475569] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5" />
                {pick('Restaurar Backup (.papyr.json.gz)', 'Restore Backup (.papyr.json.gz)')}
              </button>
            </div>
          </div>

          {restoreError && (
            <div className="p-3 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]">
              {restoreError}
            </div>
          )}

          <form onSubmit={(e) => void handleSubmitCreate(e)} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1.5">
                {pick('Modelo do Projeto', 'Project Template')}
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={!step2Unlocked}
                  onClick={() => setTemplateKind('general')}
                  className={`p-3.5 rounded-md border text-left text-xs space-y-1 transition-colors ${
                    templateKind === 'general'
                      ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]'
                      : 'border-[#CBD5E1] bg-white text-[#475569]'
                  }`}
                >
                  <p className="font-semibold">
                    {pick('Pesquisa Livre', 'Open Research')}
                  </p>
                  <p className="text-[11px] opacity-85">
                    {pick(
                      'Busca aberta em 5 agregadores, PDFs em lote, coerência científica e visões customizadas no Estúdio de Síntese.',
                      'Open search across 5 aggregators, batch PDFs, scientific coherence, and custom views in Synthesis Studio.'
                    )}
                  </p>
                </button>
                <button
                  type="button"
                  disabled={!step2Unlocked}
                  onClick={() => setTemplateKind('structured_tetrad')}
                  className={`p-3.5 rounded-md border text-left text-xs space-y-1 transition-colors ${
                    isStructuredTetradTemplate(templateKind)
                      ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]'
                      : 'border-[#CBD5E1] bg-white text-[#475569]'
                  }`}
                >
                  <p className="font-semibold">
                    {pick(
                      'Síntese Estruturada (Tétrade + Tabela)',
                      'Structured Synthesis (Tetrad + Table)'
                    )}
                  </p>
                  <p className="text-[11px] opacity-85">
                    {pick(
                      'Adiciona a Tétrade de McLuhan e a Tabela de Pontos Sintetizados adaptáveis a qualquer domínio.',
                      'Adds McLuhan Tetrad quadrants and Synthesized Points Table adaptable to any research domain.'
                    )}
                  </p>
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1">
                {pick('Nome do Projeto *', 'Project Name *')}
              </label>
              <input
                type="text"
                required
                disabled={!step2Unlocked}
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder={pick(
                  'Ex.: Revisão Sistemática — Agentes LLM em Engenharia de Software',
                  'e.g. Systematic Review — LLM Agents in Software Engineering'
                )}
                className="w-full h-9 px-3 text-sm border border-[#CBD5E1] rounded-md disabled:bg-[#F8FAFC]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1">
                  {pick(
                    'Tema da Pesquisa (opcional)',
                    'Research Topic (optional)'
                  )}
                </label>
                <input
                  type="text"
                  disabled={!step2Unlocked}
                  value={researchTopic}
                  onChange={(e) => setResearchTopic(e.target.value)}
                  placeholder={pick(
                    'Ex.: Empirical evaluations of GenAI copilots in testing',
                    'e.g. Empirical evaluations of GenAI copilots in testing'
                  )}
                  className="w-full h-9 px-3 text-xs border border-[#CBD5E1] rounded-md disabled:bg-[#F8FAFC]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1">
                  {pick(
                    'Objetivo Científico (opcional)',
                    'Scientific Objective (optional)'
                  )}
                </label>
                <input
                  type="text"
                  disabled={!step2Unlocked}
                  value={researchObjective}
                  onChange={(e) => setResearchObjective(e.target.value)}
                  placeholder={pick(
                    'Ex.: Mapear evidências empíricas, ferramentas e limitações',
                    'e.g. Map empirical evidence, tools, and limitations'
                  )}
                  className="w-full h-9 px-3 text-xs border border-[#CBD5E1] rounded-md disabled:bg-[#F8FAFC]"
                />
              </div>
            </div>

            <div className="flex items-center justify-end pt-2">
              <button
                type="submit"
                disabled={!step2Unlocked || !projectName.trim() || isCreating}
                className="inline-flex items-center gap-2 h-10 px-5 text-xs font-semibold text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 transition-colors"
              >
                <FolderPlus className="w-4 h-4" />
                {pick('Criar Projeto e Abrir Papyr', 'Create Project & Open Papyr')}
              </button>
            </div>
          </form>
        </section>
      </main>

      {/* Repository Footer */}
      <footer className="py-4 px-6 border-t border-[#E2E8F0] bg-white text-center text-xs text-[#64748B]">
        <span>{pick('Repositório: ', 'Repository: ')}</span>
        <a
          href="https://github.com/drayonrichard/Papyr"
          target="_blank"
          rel="noopener noreferrer"
          className="font-semibold text-[#1D4ED8] hover:underline"
        >
          Papyr
        </a>
      </footer>
    </div>
  );
};
