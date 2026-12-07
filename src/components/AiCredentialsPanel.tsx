import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  Save,
  Server,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  safeFetchJson,
  type AIProviderId,
  type LocalProviderStatus,
} from '../utils/safeFetch';
import { useI18n } from '../i18n/I18nContext';

interface CredentialPublicInfo {
  configured: boolean;
  source: 'env' | 'file' | 'none';
  display: string;
}

interface CredentialsStatusResponse {
  provider: LocalProviderStatus;
  storagePath: string;
  credentials: Record<string, CredentialPublicInfo>;
}

interface ProviderTestResponse {
  ok: boolean;
  provider: AIProviderId;
  code: string;
  message: string;
  model?: string;
  availableModels?: string[];
}

interface AiCredentialsPanelProps {
  providerStatus: LocalProviderStatus | null;
  onProviderStatusChange: (status: LocalProviderStatus) => void;
  onVerified?: (status: LocalProviderStatus) => void;
  showAcademicKeys?: boolean;
}

interface ProviderOption {
  id: AIProviderId;
  shortLabel: string;
  namePt: string;
  nameEn: string;
  descPt: string;
  descEn: string;
  docsUrl?: string;
  docsLabelPt?: string;
  docsLabelEn?: string;
}

const PROVIDER_OPTIONS: ProviderOption[] = [
  {
    id: 'gemini',
    shortLabel: 'Gemini (AI Studio)',
    namePt: 'Gemini — Google AI Studio',
    nameEn: 'Gemini — Google AI Studio',
    descPt: 'Chave de API direta do Google AI Studio. Suporta leitura multimodal de PDFs e síntese.',
    descEn: 'Direct Google AI Studio API key. Supports multimodal PDF reading and synthesis.',
    docsUrl: 'https://aistudio.google.com/apikey',
    docsLabelPt: 'Obter chave no AI Studio',
    docsLabelEn: 'Get AI Studio key',
  },
  {
    id: 'vertex',
    shortLabel: 'Vertex AI',
    namePt: 'Gemini — Google Cloud Vertex AI',
    nameEn: 'Gemini — Google Cloud Vertex AI',
    descPt: 'Use uma chave express do Vertex AI ou o ID do projeto Google Cloud com Application Default Credentials.',
    descEn: 'Use a Vertex AI express API key or a Google Cloud project ID with Application Default Credentials.',
    docsUrl: 'https://cloud.google.com/vertex-ai/generative-ai/docs/start/express-mode/overview',
    docsLabelPt: 'Documentação Vertex AI',
    docsLabelEn: 'Vertex AI docs',
  },
  {
    id: 'openai',
    shortLabel: 'OpenAI',
    namePt: 'OpenAI (GPT)',
    nameEn: 'OpenAI (GPT)',
    descPt: 'Use sua própria chave da OpenAI e escolha o modelo (ex.: gpt-4.1-mini, gpt-4.1, o4-mini).',
    descEn: 'Use your own OpenAI API key and pick any model (e.g. gpt-4.1-mini, gpt-4.1, o4-mini).',
    docsUrl: 'https://platform.openai.com/api-keys',
    docsLabelPt: 'Chaves da OpenAI',
    docsLabelEn: 'OpenAI API keys',
  },
  {
    id: 'anthropic',
    shortLabel: 'Anthropic Claude',
    namePt: 'Anthropic Claude',
    nameEn: 'Anthropic Claude',
    descPt: 'Use sua chave da Anthropic com suporte nativo a PDFs e saída estruturada (ex.: claude-sonnet-4-5).',
    descEn: 'Use your Anthropic API key with native PDF support and structured output (e.g. claude-sonnet-4-5).',
    docsUrl: 'https://console.anthropic.com/settings/keys',
    docsLabelPt: 'Chaves da Anthropic',
    docsLabelEn: 'Anthropic API keys',
  },
  {
    id: 'openai_compatible',
    shortLabel: 'Local / OpenAI-Compat',
    namePt: 'Ollama, LM Studio, vLLM ou OpenRouter',
    nameEn: 'Ollama, LM Studio, vLLM, or OpenRouter',
    descPt: 'Conecte-se a qualquer servidor compatível com a API OpenAI local ou remoto (chave opcional para modelos locais).',
    descEn: 'Connect to any local or remote OpenAI-compatible server (API key optional for local models).',
  },
];

const SECRET_KEYS = [
  'GEMINI_API_KEY',
  'VERTEX_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'OPENAI_COMPAT_API_KEY',
  'SEMANTIC_SCHOLAR_API_KEY',
  'CORE_API_KEY',
  'OPENALEX_API_KEY',
] as const;

export const AiCredentialsPanel: React.FC<AiCredentialsPanelProps> = ({
  providerStatus,
  onProviderStatusChange,
  onVerified,
  showAcademicKeys = false,
}) => {
  const { pick } = useI18n();

  const [selectedProvider, setSelectedProvider] = useState<AIProviderId>(
    providerStatus?.activeProvider || 'gemini'
  );
  const [snapshot, setSnapshot] = useState<CredentialsStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [showSecrets, setShowSecrets] = useState<Record<string, boolean>>({});
  const [academicExpanded, setAcademicExpanded] = useState(false);

  // Draft values typed by the user; secret fields are cleared immediately after saving.
  const [draft, setDraft] = useState<Record<string, string>>({});

  const [feedback, setFeedback] = useState<{
    type: 'ok' | 'warn' | 'error';
    text: string;
    availableModels?: string[];
  } | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await safeFetchJson<CredentialsStatusResponse>('/api/credentials/status');
      if (res.ok && res.data) {
        setSnapshot(res.data);
        setSelectedProvider(res.data.provider.activeProvider);
        onProviderStatusChange(res.data.provider);
        // Pre-populate non-secret plain settings so they can be edited directly.
        const creds = res.data.credentials;
        setDraft((prev) => ({
          ...prev,
          VERTEX_PROJECT: prev.VERTEX_PROJECT ?? creds.VERTEX_PROJECT?.display ?? '',
          VERTEX_LOCATION: prev.VERTEX_LOCATION ?? creds.VERTEX_LOCATION?.display ?? 'global',
          OPENAI_MODEL: prev.OPENAI_MODEL ?? creds.OPENAI_MODEL?.display ?? '',
          OPENAI_BASE_URL: prev.OPENAI_BASE_URL ?? creds.OPENAI_BASE_URL?.display ?? '',
          ANTHROPIC_MODEL: prev.ANTHROPIC_MODEL ?? creds.ANTHROPIC_MODEL?.display ?? '',
          ANTHROPIC_BASE_URL: prev.ANTHROPIC_BASE_URL ?? creds.ANTHROPIC_BASE_URL?.display ?? '',
          OPENAI_COMPAT_BASE_URL:
            prev.OPENAI_COMPAT_BASE_URL ?? creds.OPENAI_COMPAT_BASE_URL?.display ?? '',
          OPENAI_COMPAT_MODEL:
            prev.OPENAI_COMPAT_MODEL ?? creds.OPENAI_COMPAT_MODEL?.display ?? '',
          ACADEMIC_API_EMAIL: prev.ACADEMIC_API_EMAIL ?? creds.ACADEMIC_API_EMAIL?.display ?? '',
        }));
      }
    } finally {
      setLoading(false);
    }
  }, [onProviderStatusChange]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const setField = (key: string, value: string) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const getInfo = (key: string): CredentialPublicInfo =>
    snapshot?.credentials?.[key] || { configured: false, source: 'none', display: '' };

  const buildProviderOverrides = (): Record<string, string> => {
    const out: Record<string, string> = {};
    const keysByProvider: Record<AIProviderId, string[]> = {
      gemini: ['GEMINI_API_KEY'],
      vertex: ['VERTEX_API_KEY', 'VERTEX_PROJECT', 'VERTEX_LOCATION'],
      openai: ['OPENAI_API_KEY', 'OPENAI_MODEL', 'OPENAI_BASE_URL'],
      anthropic: ['ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'ANTHROPIC_BASE_URL'],
      openai_compatible: ['OPENAI_COMPAT_BASE_URL', 'OPENAI_COMPAT_MODEL', 'OPENAI_COMPAT_API_KEY'],
    };
    for (const k of keysByProvider[selectedProvider]) {
      const val = (draft[k] || '').trim();
      if (val) out[k] = val;
    }
    return out;
  };

  const buildSaveUpdates = (): Record<string, string | null> => {
    const updates: Record<string, string | null> = {
      AI_PROVIDER: selectedProvider,
    };
    const plainByProvider: Record<AIProviderId, string[]> = {
      gemini: [],
      vertex: ['VERTEX_PROJECT', 'VERTEX_LOCATION'],
      openai: ['OPENAI_MODEL', 'OPENAI_BASE_URL'],
      anthropic: ['ANTHROPIC_MODEL', 'ANTHROPIC_BASE_URL'],
      openai_compatible: ['OPENAI_COMPAT_BASE_URL', 'OPENAI_COMPAT_MODEL'],
    };
    const secretByProvider: Record<AIProviderId, string[]> = {
      gemini: ['GEMINI_API_KEY'],
      vertex: ['VERTEX_API_KEY'],
      openai: ['OPENAI_API_KEY'],
      anthropic: ['ANTHROPIC_API_KEY'],
      openai_compatible: ['OPENAI_COMPAT_API_KEY'],
    };

    for (const key of plainByProvider[selectedProvider]) {
      if (key in draft) {
        updates[key] = draft[key].trim() || null;
      }
    }
    for (const key of secretByProvider[selectedProvider]) {
      const typed = (draft[key] || '').trim();
      if (typed) updates[key] = typed;
    }
    if (showAcademicKeys) {
      if ('ACADEMIC_API_EMAIL' in draft) {
        updates.ACADEMIC_API_EMAIL = draft.ACADEMIC_API_EMAIL.trim() || null;
      }
      for (const k of ['SEMANTIC_SCHOLAR_API_KEY', 'CORE_API_KEY', 'OPENALEX_API_KEY']) {
        const typed = (draft[k] || '').trim();
        if (typed) updates[k] = typed;
      }
    }
    return updates;
  };

  const clearDraftSecrets = () => {
    setDraft((prev) => {
      const next = { ...prev };
      for (const k of SECRET_KEYS) delete next[k];
      return next;
    });
  };

  const handleSave = async (alsoTest: boolean) => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await safeFetchJson<CredentialsStatusResponse & { ok?: boolean }>(
        '/api/credentials',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ updates: buildSaveUpdates() }),
        }
      );
      if (!res.ok || !res.data) {
        setFeedback({
          type: 'error',
          text:
            res.error ||
            pick(
              'Não foi possível salvar as credenciais no servidor local.',
              'Failed to save credentials on the local server.'
            ),
        });
        return;
      }
      setSnapshot(res.data);
      onProviderStatusChange(res.data.provider);
      clearDraftSecrets();

      if (alsoTest) {
        await runTest(res.data.provider, {});
      } else {
        setFeedback({
          type: 'ok',
          text: pick(
            'Credenciais salvas com segurança no servidor local (permissão 0600).',
            'Credentials saved securely on the local server (0600 permissions).'
          ),
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const runTest = async (
    currentProviderStatus: LocalProviderStatus | null,
    overrides: Record<string, string>
  ) => {
    setTesting(true);
    setFeedback(null);
    try {
      const res = await safeFetchJson<ProviderTestResponse>('/api/credentials/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: selectedProvider, overrides }),
      });
      if (!res.ok || !res.data) {
        setFeedback({
          type: 'error',
          text:
            res.error ||
            pick(
              'Falha ao testar a credencial com o provedor selecionado.',
              'Failed to test credential against the selected provider.'
            ),
        });
        return;
      }
      if (res.data.ok) {
        setFeedback({
          type: 'ok',
          text: res.data.message,
          availableModels: res.data.availableModels,
        });
        if (currentProviderStatus?.configured && onVerified) {
          onVerified(currentProviderStatus);
        }
      } else {
        setFeedback({
          type: res.data.code === 'missing_credentials' ? 'warn' : 'error',
          text: res.data.message,
          availableModels: res.data.availableModels,
        });
      }
    } finally {
      setTesting(false);
    }
  };

  const handleClearStoredKey = async (keyName: string) => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await safeFetchJson<CredentialsStatusResponse>('/api/credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updates: { [keyName]: null } }),
      });
      if (res.ok && res.data) {
        setSnapshot(res.data);
        onProviderStatusChange(res.data.provider);
        setFeedback({
          type: 'ok',
          text: pick(
            `Credencial ${keyName} removida do arquivo local.`,
            `Credential ${keyName} removed from the local file.`
          ),
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const activeMeta =
    PROVIDER_OPTIONS.find((p) => p.id === selectedProvider) || PROVIDER_OPTIONS[0];

  const renderSourceBadge = (keyName: string) => {
    const info = getInfo(keyName);
    if (!info.configured) {
      return (
        <span className="text-[11px] text-[#94A3B8]">
          {pick('Não configurada', 'Not configured')}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#15803D]">
        <CheckCircle2 className="w-3 h-3" />
        <span>
          {info.display}{' '}
          ({info.source === 'env' ? '.env' : pick('arquivo local', 'local file')})
        </span>
        {info.source === 'file' && (
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleClearStoredKey(keyName)}
            title={pick('Remover chave salva localmente', 'Remove locally stored key')}
            className="text-[#94A3B8] hover:text-[#DC2626] p-0.5"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        )}
      </span>
    );
  };

  const renderSecretInput = (keyName: string, label: string, placeholder: string) => {
    const info = getInfo(keyName);
    const visible = Boolean(showSecrets[keyName]);
    return (
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="text-xs font-medium text-[#334155]">{label}</label>
          {renderSourceBadge(keyName)}
        </div>
        <div className="relative">
          <input
            type={visible ? 'text' : 'password'}
            autoComplete="off"
            spellCheck={false}
            value={draft[keyName] || ''}
            onChange={(e) => setField(keyName, e.target.value)}
            placeholder={
              info.configured
                ? pick(
                    'Já configurada — digite apenas para substituir',
                    'Already configured — type only to replace'
                  )
                : placeholder
            }
            className="w-full h-9 pl-3 pr-9 text-xs font-mono border border-[#CBD5E1] rounded-md bg-white focus:outline-none focus:border-[#1D4ED8]"
          />
          <button
            type="button"
            onClick={() => setShowSecrets((prev) => ({ ...prev, [keyName]: !prev[keyName] }))}
            aria-label={visible ? pick('Ocultar chave', 'Hide key') : pick('Mostrar chave', 'Show key')}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0F172A] p-1"
          >
            {visible ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>
    );
  };

  const renderPlainInput = (keyName: string, label: string, placeholder: string) => {
    const info = getInfo(keyName);
    return (
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="text-xs font-medium text-[#334155]">{label}</label>
          {info.source === 'env' && (
            <span className="text-[11px] text-[#1D4ED8]">
              {pick('Definido via .env', 'Set via .env')}
            </span>
          )}
        </div>
        <input
          type="text"
          autoComplete="off"
          spellCheck={false}
          value={draft[keyName] || ''}
          onChange={(e) => setField(keyName, e.target.value)}
          placeholder={placeholder}
          className="w-full h-9 px-3 text-xs font-mono border border-[#CBD5E1] rounded-md bg-white focus:outline-none focus:border-[#1D4ED8]"
        />
      </div>
    );
  };

  const handleModelChipClick = (modelId: string) => {
    if (selectedProvider === 'openai') setField('OPENAI_MODEL', modelId);
    if (selectedProvider === 'anthropic') setField('ANTHROPIC_MODEL', modelId);
    if (selectedProvider === 'openai_compatible') setField('OPENAI_COMPAT_MODEL', modelId);
  };

  return (
    <div className="space-y-4">
      {/* Provider Selector */}
      <div className="space-y-1.5">
        <label className="block text-xs font-medium text-[#334155]">
          {pick('Escolha o Provedor de IA', 'Choose AI Provider')}
        </label>
        <div className="flex flex-wrap gap-1.5">
          {PROVIDER_OPTIONS.map((opt) => {
            const active = selectedProvider === opt.id;
            const isServerActive = snapshot?.provider.activeProvider === opt.id && snapshot?.provider.configured;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setSelectedProvider(opt.id);
                  setFeedback(null);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs font-medium transition-colors ${
                  active
                    ? 'bg-[#EFF6FF] border-[#1D4ED8] text-[#1D4ED8]'
                    : 'bg-white border-[#CBD5E1] text-[#475569] hover:bg-[#F8FAFC]'
                }`}
              >
                <span>{opt.shortLabel}</span>
                {isServerActive && <CheckCircle2 className="w-3.5 h-3.5 text-[#15803D]" />}
              </button>
            );
          })}
        </div>
      </div>

      {/* Selected Provider Card */}
      <div className="p-4 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] space-y-3.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-[#0F172A]">
              {pick(activeMeta.namePt, activeMeta.nameEn)}
            </p>
            <p className="text-xs text-[#475569] mt-0.5">
              {pick(activeMeta.descPt, activeMeta.descEn)}
            </p>
          </div>
          {activeMeta.docsUrl && (
            <a
              href={activeMeta.docsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-[#1D4ED8] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#EFF6FF] whitespace-nowrap"
            >
              <ExternalLink className="w-3 h-3" />
              {pick(activeMeta.docsLabelPt || 'Documentação', activeMeta.docsLabelEn || 'Docs')}
            </a>
          )}
        </div>

        {loading ? (
          <div className="text-xs text-[#64748B] flex items-center gap-2 py-2">
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            {pick('Verificando credenciais no servidor local...', 'Checking credentials on local server...')}
          </div>
        ) : (
          <div className="space-y-3">
            {selectedProvider === 'gemini' && (
              <>
                {renderSecretInput(
                  'GEMINI_API_KEY',
                  pick('Chave da API Gemini (AI Studio)', 'Gemini API Key (AI Studio)'),
                  'AIza...'
                )}
              </>
            )}

            {selectedProvider === 'vertex' && (
              <>
                {renderSecretInput(
                  'VERTEX_API_KEY',
                  pick('Chave Express do Vertex AI (opcional se usar Projeto + ADC)', 'Vertex AI Express Key (optional if using Project + ADC)'),
                  'AQ.Ab8...'
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {renderPlainInput(
                    'VERTEX_PROJECT',
                    pick('ID do Projeto Google Cloud (ADC)', 'Google Cloud Project ID (ADC)'),
                    'meu-projeto-gcp'
                  )}
                  {renderPlainInput(
                    'VERTEX_LOCATION',
                    pick('Região Vertex AI', 'Vertex AI Location'),
                    'global'
                  )}
                </div>
              </>
            )}

            {selectedProvider === 'openai' && (
              <>
                {renderSecretInput('OPENAI_API_KEY', 'OpenAI API Key', 'sk-...')}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {renderPlainInput(
                    'OPENAI_MODEL',
                    pick('Modelo OpenAI *', 'OpenAI Model *'),
                    'gpt-4.1-mini'
                  )}
                  {renderPlainInput(
                    'OPENAI_BASE_URL',
                    pick('Base URL (opcional)', 'Base URL (optional)'),
                    'https://api.openai.com/v1'
                  )}
                </div>
              </>
            )}

            {selectedProvider === 'anthropic' && (
              <>
                {renderSecretInput('ANTHROPIC_API_KEY', 'Anthropic API Key', 'sk-ant-...')}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {renderPlainInput(
                    'ANTHROPIC_MODEL',
                    pick('Modelo Claude *', 'Claude Model *'),
                    'claude-sonnet-4-5'
                  )}
                  {renderPlainInput(
                    'ANTHROPIC_BASE_URL',
                    pick('Base URL (opcional)', 'Base URL (optional)'),
                    'https://api.anthropic.com'
                  )}
                </div>
              </>
            )}

            {selectedProvider === 'openai_compatible' && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {renderPlainInput(
                    'OPENAI_COMPAT_BASE_URL',
                    pick('URL Base do Servidor *', 'Server Base URL *'),
                    'http://127.0.0.1:11434/v1'
                  )}
                  {renderPlainInput(
                    'OPENAI_COMPAT_MODEL',
                    pick('Nome do Modelo *', 'Model Name *'),
                    'llama3.1'
                  )}
                </div>
                {renderSecretInput(
                  'OPENAI_COMPAT_API_KEY',
                  pick('Chave de API (opcional para Ollama / LM Studio)', 'API Key (optional for Ollama / LM Studio)'),
                  'sk-...'
                )}
              </>
            )}
          </div>
        )}

        {/* Storage path security note */}
        <div className="flex items-start gap-2 pt-1 text-[11px] text-[#475569]">
          <Server className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0 mt-0.5" />
          <span>
            {pick(
              'Suas credenciais são gravadas exclusivamente no servidor local (permissão 0600, nunca no navegador nem no backup)',
              'Credentials are written strictly on the local server (0600 permissions, never in browser storage or backups)'
            )}
            {snapshot?.storagePath ? (
              <>
                {': '}
                <code className="font-mono text-[10px] bg-white px-1.5 py-0.5 rounded border border-[#E2E8F0] text-[#0F172A]">
                  {snapshot.storagePath}
                </code>
              </>
            ) : null}
          </span>
        </div>
      </div>

      {/* Optional Academic Keys Section (shown in Settings) */}
      {showAcademicKeys && (
        <div className="border border-[#E2E8F0] rounded-md bg-white">
          <button
            type="button"
            onClick={() => setAcademicExpanded((v) => !v)}
            className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-medium text-[#334155] hover:bg-[#F8FAFC]"
          >
            <span className="inline-flex items-center gap-2">
              <KeyRound className="w-3.5 h-3.5 text-[#64748B]" />
              {pick(
                'Chaves Opcionais dos Agregadores Acadêmicos (Semantic Scholar, CORE, OpenAlex)',
                'Optional Academic Aggregator Keys (Semantic Scholar, CORE, OpenAlex)'
              )}
            </span>
            {academicExpanded ? (
              <ChevronUp className="w-4 h-4 text-[#64748B]" />
            ) : (
              <ChevronDown className="w-4 h-4 text-[#64748B]" />
            )}
          </button>
          {academicExpanded && (
            <div className="px-4 pb-4 pt-2 border-t border-[#E2E8F0] space-y-3">
              {renderSecretInput('SEMANTIC_SCHOLAR_API_KEY', 'Semantic Scholar API Key', 'x-api-key...')}
              {renderSecretInput('CORE_API_KEY', 'CORE API v3 Key', 'Bearer...')}
              {renderSecretInput('OPENALEX_API_KEY', 'OpenAlex API Key (opcional)', 'api_key...')}
              {renderPlainInput(
                'ACADEMIC_API_EMAIL',
                pick('E-mail educado para Crossref/OpenAlex (opcional)', 'Polite email for Crossref/OpenAlex (optional)'),
                'voce@universidade.edu'
              )}
            </div>
          )}
        </div>
      )}

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`p-3 rounded-md border text-xs space-y-2 ${
            feedback.type === 'ok'
              ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534]'
              : feedback.type === 'warn'
              ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
              : 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
          }`}
        >
          <div className="flex items-start gap-2">
            {feedback.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span>{feedback.text}</span>
          </div>
          {feedback.availableModels &&
            feedback.availableModels.length > 0 &&
            selectedProvider !== 'gemini' &&
            selectedProvider !== 'vertex' && (
              <div className="pt-1">
                <p className="text-[11px] font-medium mb-1">
                  {pick('Modelos disponíveis neste servidor (clique para preencher):', 'Available models on this server (click to fill):')}
                </p>
                <div className="flex flex-wrap gap-1">
                  {feedback.availableModels.slice(0, 12).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => handleModelChipClick(m)}
                      className="px-2 py-0.5 rounded bg-white/80 border border-current/20 font-mono text-[10px] hover:bg-white"
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>
            )}
        </div>
      )}

      {/* Action Buttons */}
      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          disabled={saving || testing}
          onClick={() => void handleSave(true)}
          className="inline-flex items-center gap-2 h-9 px-4 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 transition-colors"
        >
          {saving || testing ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Save className="w-3.5 h-3.5" />
          )}
          {pick('Salvar e Validar Conexão', 'Save & Validate Connection')}
        </button>

        <button
          type="button"
          disabled={saving || testing}
          onClick={() => void runTest(snapshot?.provider || providerStatus, buildProviderOverrides())}
          className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-[#334155] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] disabled:opacity-50"
        >
          <ShieldCheck className="w-3.5 h-3.5 text-[#1D4ED8]" />
          {pick('Testar sem Salvar', 'Test without Saving')}
        </button>
      </div>
    </div>
  );
};
