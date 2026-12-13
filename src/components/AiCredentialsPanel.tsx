import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  Cpu,
  ExternalLink,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Lock,
  Radar,
  RefreshCw,
  Save,
  Server,
  ShieldCheck,
  ShieldOff,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  getDefaultModel,
  normalizeStoredModelId,
  type AIProviderId,
} from '../data/aiModelCatalog';
import { invalidateAiModelsCache } from '../hooks/useAiModels';
import {
  safeFetchJson,
  type LocalProviderStatus,
} from '../utils/safeFetch';
import { useI18n } from '../i18n/I18nContext';
import { ModelPicker } from './ModelPicker';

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

export interface DetectedLocalServer {
  kind: 'ollama' | 'lmstudio';
  label: string;
  baseUrl: string;
  models: string[];
}

interface AiCredentialsPanelProps {
  providerStatus: LocalProviderStatus | null;
  onProviderStatusChange: (status: LocalProviderStatus) => void;
  onVerified?: (status: LocalProviderStatus) => void;
  showAcademicKeys?: boolean;
  allowedProviders?: AIProviderId[];
  /** When true, shows the default model selector only after validation or when already configured. */
  deferModelSelectionUntilVerified?: boolean;
}

interface ProviderOption {
  id: AIProviderId;
  group: 'cloud' | 'local';
  shortLabelPt: string;
  shortLabelEn: string;
  subtitlePt: string;
  subtitleEn: string;
  badgePt?: string;
  badgeEn?: string;
  badgeTone?: 'blue' | 'green' | 'slate';
  namePt: string;
  nameEn: string;
  descPt: string;
  descEn: string;
  docsUrl?: string;
  docsLabelPt?: string;
  docsLabelEn?: string;
}

const ALL_PROVIDER_OPTIONS: ProviderOption[] = [
  {
    id: 'gemini',
    group: 'cloud',
    shortLabelPt: 'Gemini',
    shortLabelEn: 'Gemini',
    subtitlePt: 'Google AI Studio',
    subtitleEn: 'Google AI Studio',
    badgePt: 'Recomendado',
    badgeEn: 'Recommended',
    badgeTone: 'blue',
    namePt: 'Gemini — Google AI Studio',
    nameEn: 'Gemini — Google AI Studio',
    descPt:
      'Chave de API direta do Google AI Studio. Suporta leitura multimodal de PDFs, camada gratuita e modelos do econômico ao topo de linha.',
    descEn:
      'Direct Google AI Studio API key. Supports multimodal PDF reading, free tier, and models from budget to flagship.',
    docsUrl: 'https://aistudio.google.com/apikey',
    docsLabelPt: 'Obter chave no AI Studio',
    docsLabelEn: 'Get AI Studio key',
  },
  {
    id: 'openai',
    group: 'cloud',
    shortLabelPt: 'OpenAI (GPT)',
    shortLabelEn: 'OpenAI (GPT)',
    subtitlePt: 'Família GPT-6 / GPT-5.4',
    subtitleEn: 'GPT-6 / GPT-5.4 Family',
    namePt: 'OpenAI — Família GPT-6',
    nameEn: 'OpenAI — GPT-6 Family',
    descPt:
      'Use sua chave da OpenAI e escolha entre os modelos ativos mais recentes, do mais econômico (GPT-6 Luna) ao topo de linha (GPT-6.3 Astra).',
    descEn:
      'Use your OpenAI API key and choose from the latest active models, from most affordable (GPT-6 Luna) to flagship (GPT-6.3 Astra).',
    docsUrl: 'https://platform.openai.com/api-keys',
    docsLabelPt: 'Chaves da OpenAI',
    docsLabelEn: 'OpenAI API keys',
  },
  {
    id: 'anthropic',
    group: 'cloud',
    shortLabelPt: 'Anthropic (Claude)',
    shortLabelEn: 'Anthropic (Claude)',
    subtitlePt: 'Família Claude 5',
    subtitleEn: 'Claude 5 Family',
    namePt: 'Anthropic — Família Claude 5',
    nameEn: 'Anthropic — Claude 5 Family',
    descPt:
      'Use sua chave da Anthropic com suporte nativo a PDFs, do mais barato (Claude Haiku 5.5) ao topo de linha (Claude Fable 5.2).',
    descEn:
      'Use your Anthropic API key with native PDF support, from most affordable (Claude Haiku 5.5) to flagship (Claude Fable 5.2).',
    docsUrl: 'https://console.anthropic.com/settings/keys',
    docsLabelPt: 'Chaves da Anthropic',
    docsLabelEn: 'Anthropic API keys',
  },
  {
    id: 'vertex',
    group: 'cloud',
    shortLabelPt: 'Vertex AI',
    shortLabelEn: 'Vertex AI',
    subtitlePt: 'Google Cloud',
    subtitleEn: 'Google Cloud',
    namePt: 'Gemini — Google Cloud Vertex AI',
    nameEn: 'Gemini — Google Cloud Vertex AI',
    descPt:
      'Use uma chave express do Vertex AI ou o ID do projeto Google Cloud com Application Default Credentials.',
    descEn:
      'Use a Vertex AI express API key or a Google Cloud project ID with Application Default Credentials.',
    docsUrl: 'https://cloud.google.com/vertex-ai/generative-ai/docs/start/express-mode/overview',
    docsLabelPt: 'Documentação Vertex AI',
    docsLabelEn: 'Vertex AI docs',
  },
  {
    id: 'openai_compatible',
    group: 'local',
    shortLabelPt: 'Local (Ollama / LM Studio)',
    shortLabelEn: 'Local (Ollama / LM Studio)',
    subtitlePt: 'Detecção automática na máquina',
    subtitleEn: 'Auto-detect on this machine',
    badgePt: 'Gratuito',
    badgeEn: 'Free',
    badgeTone: 'green',
    namePt: 'Servidor Local — Ollama / LM Studio',
    nameEn: 'Local Server — Ollama / LM Studio',
    descPt:
      'Execute modelos localmente sem custo de API. Use a detecção automática ou informe a URL do servidor compatível com OpenAI.',
    descEn:
      'Run models locally with zero API cost. Use auto-detection or enter any OpenAI-compatible server URL.',
  },
  {
    id: 'none',
    group: 'local',
    shortLabelPt: 'Sem IA (0 tokens)',
    shortLabelEn: 'No AI (0 tokens)',
    subtitlePt: 'Busca, PDFs e Markdown locais',
    subtitleEn: 'Local search, PDFs & Markdown',
    badgePt: 'Offline',
    badgeEn: 'Offline',
    badgeTone: 'slate',
    namePt: 'Modo Sem IA — Apenas Local (0 tokens)',
    nameEn: 'No AI Mode — Local Only (0 tokens)',
    descPt:
      'Trabalhe com busca acadêmica, download de PDFs e organização de projetos sem nenhuma chamada de IA ou chave de API.',
    descEn:
      'Work with academic search, PDF downloads, and project organization with zero AI calls or API keys.',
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

const PROVIDER_FIELDS: Record<
  AIProviderId,
  { secret: readonly string[]; plain: readonly string[]; modelKey: string | null }
> = {
  gemini: { secret: ['GEMINI_API_KEY'], plain: ['GEMINI_MODEL'], modelKey: 'GEMINI_MODEL' },
  vertex: {
    secret: ['VERTEX_API_KEY'],
    plain: ['VERTEX_MODEL', 'VERTEX_PROJECT', 'VERTEX_LOCATION'],
    modelKey: 'VERTEX_MODEL',
  },
  openai: {
    secret: ['OPENAI_API_KEY'],
    plain: ['OPENAI_MODEL', 'OPENAI_BASE_URL'],
    modelKey: 'OPENAI_MODEL',
  },
  anthropic: {
    secret: ['ANTHROPIC_API_KEY'],
    plain: ['ANTHROPIC_MODEL', 'ANTHROPIC_BASE_URL'],
    modelKey: 'ANTHROPIC_MODEL',
  },
  openai_compatible: {
    secret: ['OPENAI_COMPAT_API_KEY'],
    plain: ['OPENAI_COMPAT_BASE_URL', 'OPENAI_COMPAT_MODEL'],
    modelKey: 'OPENAI_COMPAT_MODEL',
  },
  none: { secret: [], plain: [], modelKey: null },
};

export const AiCredentialsPanel: React.FC<AiCredentialsPanelProps> = ({
  providerStatus,
  onProviderStatusChange,
  onVerified,
  showAcademicKeys = false,
  allowedProviders,
  deferModelSelectionUntilVerified = false,
}) => {
  const { pick } = useI18n();

  const allowedProvidersKey = (allowedProviders || []).join(',');
  const onProviderStatusChangeRef = useRef(onProviderStatusChange);
  onProviderStatusChangeRef.current = onProviderStatusChange;

  const visibleProviders = useMemo(() => {
    if (!allowedProvidersKey) return ALL_PROVIDER_OPTIONS;
    const set = new Set(allowedProvidersKey.split(','));
    return ALL_PROVIDER_OPTIONS.filter((opt) => set.has(opt.id));
  }, [allowedProvidersKey]);

  const cloudProviders = useMemo(
    () => visibleProviders.filter((p) => p.group === 'cloud'),
    [visibleProviders]
  );
  const localProviders = useMemo(
    () => visibleProviders.filter((p) => p.group === 'local'),
    [visibleProviders]
  );

  const initialProvider: AIProviderId = useMemo(() => {
    const active = providerStatus?.activeProvider || 'gemini';
    if (visibleProviders.some((p) => p.id === active)) return active;
    return visibleProviders[0]?.id || 'gemini';
  }, [providerStatus?.activeProvider, visibleProviders]);

  const [selectedProvider, setSelectedProvider] = useState<AIProviderId>(initialProvider);
  const [snapshot, setSnapshot] = useState<CredentialsStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [detectingLocal, setDetectingLocal] = useState(false);
  const [detectedServers, setDetectedServers] = useState<DetectedLocalServer[] | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);
  const [verifiedProviders, setVerifiedProviders] = useState<Record<string, boolean>>({});
  const [showSecrets, setShowSecrets] = useState<Record<string, boolean>>({});
  const [academicExpanded, setAcademicExpanded] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});

  const [feedback, setFeedback] = useState<{
    type: 'ok' | 'warn' | 'error';
    text: string;
  } | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await safeFetchJson<CredentialsStatusResponse>('/api/credentials/status');
      if (res.ok && res.data) {
        setSnapshot(res.data);
        const active = res.data.provider.activeProvider;
        const allowedSet = allowedProvidersKey ? new Set(allowedProvidersKey.split(',')) : null;
        if (!allowedSet || allowedSet.has(active)) {
          setSelectedProvider(active);
        }
        onProviderStatusChangeRef.current(res.data.provider);
        const creds = res.data.credentials;
        setDraft((prev) => ({
          ...prev,
          GEMINI_MODEL:
            prev.GEMINI_MODEL ??
            (normalizeStoredModelId(creds.GEMINI_MODEL?.display) || getDefaultModel('gemini')),
          VERTEX_MODEL:
            prev.VERTEX_MODEL ??
            (normalizeStoredModelId(creds.VERTEX_MODEL?.display) || getDefaultModel('vertex')),
          VERTEX_PROJECT: prev.VERTEX_PROJECT ?? creds.VERTEX_PROJECT?.display ?? '',
          VERTEX_LOCATION: prev.VERTEX_LOCATION ?? creds.VERTEX_LOCATION?.display ?? 'global',
          OPENAI_MODEL:
            prev.OPENAI_MODEL ??
            (normalizeStoredModelId(creds.OPENAI_MODEL?.display) || getDefaultModel('openai')),
          OPENAI_BASE_URL: prev.OPENAI_BASE_URL ?? creds.OPENAI_BASE_URL?.display ?? '',
          ANTHROPIC_MODEL:
            prev.ANTHROPIC_MODEL ??
            (normalizeStoredModelId(creds.ANTHROPIC_MODEL?.display) || getDefaultModel('anthropic')),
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
  }, [allowedProvidersKey]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const setField = (key: string, value: string) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const getInfo = (key: string): CredentialPublicInfo =>
    snapshot?.credentials?.[key] || { configured: false, source: 'none', display: '' };

  const currentModelKey = PROVIDER_FIELDS[selectedProvider].modelKey;
  const currentSelectedModel = currentModelKey
    ? draft[currentModelKey] || getDefaultModel(selectedProvider)
    : '';

  const buildProviderOverrides = (provider: AIProviderId): Record<string, string> => {
    const out: Record<string, string> = {};
    const { secret, plain } = PROVIDER_FIELDS[provider];
    for (const k of [...secret, ...plain]) {
      const val = (draft[k] || '').trim();
      if (val) out[k] = val;
    }
    return out;
  };

  const buildSaveUpdates = (
    provider: AIProviderId,
    extraUpdates?: Record<string, string | null>
  ): Record<string, string | null> => {
    const updates: Record<string, string | null> = {
      AI_PROVIDER: provider,
    };
    const { plain, secret } = PROVIDER_FIELDS[provider];

    for (const key of plain) {
      if (key in draft) {
        updates[key] = draft[key].trim() || null;
      }
    }
    for (const key of secret) {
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
    if (extraUpdates) {
      Object.assign(updates, extraUpdates);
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

  const handleDetectLocalServers = async () => {
    setDetectingLocal(true);
    setFeedback(null);
    try {
      const res = await safeFetchJson<{ servers?: DetectedLocalServer[] }>('/api/ai/local/detect', {
        method: 'POST',
      });
      if (!res.ok || !res.data) {
        setFeedback({
          type: 'error',
          text:
            res.error ||
            pick(
              'Falha ao consultar servidores locais (Ollama / LM Studio).',
              'Failed to probe local servers (Ollama / LM Studio).'
            ),
        });
        setDetectedServers([]);
        return;
      }
      const servers = res.data.servers || [];
      setDetectedServers(servers);
      if (servers.length === 0) {
        setFeedback({
          type: 'warn',
          text: pick(
            'Nenhum servidor local encontrado nas portas padrão (Ollama :11434 ou LM Studio :1234). Inicie "ollama serve" ou ative o Local Server no LM Studio e tente novamente, ou digite a URL manualmente abaixo.',
            'No local server found on default ports (Ollama :11434 or LM Studio :1234). Start "ollama serve" or enable LM Studio Local Server and try again, or enter the URL manually below.'
          ),
        });
      } else {
        const first = servers[0];
        setField('OPENAI_COMPAT_BASE_URL', first.baseUrl);
        if (first.models.length > 0) {
          setField('OPENAI_COMPAT_MODEL', first.models[0]);
          setDiscoveredModels(first.models);
        }
        setFeedback({
          type: 'ok',
          text: pick(
            `${servers.length} servidor(es) local(is) detectado(s). Endereço preenchido automaticamente (${first.label}).`,
            `${servers.length} local server(s) detected. Endpoint filled automatically (${first.label}).`
          ),
        });
      }
    } finally {
      setDetectingLocal(false);
    }
  };

  const handlePickDetectedServer = (srv: DetectedLocalServer) => {
    setField('OPENAI_COMPAT_BASE_URL', srv.baseUrl);
    if (srv.models.length > 0) {
      setField('OPENAI_COMPAT_MODEL', srv.models[0]);
      setDiscoveredModels(srv.models);
    }
  };

  const runTest = async (
    provider: AIProviderId,
    currentProviderStatus: LocalProviderStatus | null,
    overrides: Record<string, string>
  ) => {
    setTesting(true);
    setFeedback(null);
    try {
      const res = await safeFetchJson<ProviderTestResponse>('/api/credentials/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, overrides }),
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
        return false;
      }
      if (res.data.availableModels && res.data.availableModels.length > 0) {
        setDiscoveredModels(res.data.availableModels);
      }
      if (res.data.ok) {
        setVerifiedProviders((prev) => ({ ...prev, [provider]: true }));
        invalidateAiModelsCache(provider);
        setFeedback({
          type: 'ok',
          text: res.data.message,
        });
        if (currentProviderStatus?.configured && onVerified) {
          onVerified(currentProviderStatus);
        }
        return true;
      } else {
        setFeedback({
          type: res.data.code === 'missing_credentials' ? 'warn' : 'error',
          text: res.data.message,
        });
        return false;
      }
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (
    alsoTest: boolean,
    extraUpdates?: Record<string, string | null>
  ) => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await safeFetchJson<CredentialsStatusResponse & { ok?: boolean }>(
        '/api/credentials',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ updates: buildSaveUpdates(selectedProvider, extraUpdates) }),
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
      invalidateAiModelsCache(selectedProvider);
      onProviderStatusChange(res.data.provider);
      clearDraftSecrets();

      if (selectedProvider === 'none') {
        setVerifiedProviders((prev) => ({ ...prev, none: true }));
        setFeedback({
          type: 'ok',
          text: pick(
            'Modo sem IA (0 tokens) ativado e salvo. A Etapa 2 está liberada abaixo.',
            'No AI Mode (0 tokens) enabled and saved. Step 2 is now unlocked below.'
          ),
        });
        if (onVerified) onVerified(res.data.provider);
        return;
      }

      if (alsoTest) {
        await runTest(selectedProvider, res.data.provider, {});
      } else {
        setFeedback({
          type: 'ok',
          text: pick(
            'Configuração salva com segurança no servidor local (permissão 0600).',
            'Configuration saved securely on the local server (0600 permissions).'
          ),
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDefaultModelChange = async (nextModelId: string) => {
    if (!currentModelKey) return;
    setField(currentModelKey, nextModelId);
    const isAlreadyActive =
      snapshot?.provider.activeProvider === selectedProvider && snapshot?.provider.configured;
    if (isAlreadyActive) {
      await handleSave(false, { [currentModelKey]: nextModelId });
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
    visibleProviders.find((p) => p.id === selectedProvider) || visibleProviders[0];

  const isSelectedProviderReady =
    selectedProvider !== 'none' &&
    (Boolean(verifiedProviders[selectedProvider]) ||
      (snapshot?.provider.activeProvider === selectedProvider && Boolean(snapshot?.provider.configured)));

  const showModelSelector =
    selectedProvider !== 'none' &&
    (!deferModelSelectionUntilVerified || isSelectedProviderReady) &&
    (selectedProvider !== 'openai_compatible' ||
      discoveredModels.length > 0 ||
      Boolean(draft.OPENAI_COMPAT_MODEL));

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
          {info.display} ({info.source === 'env' ? '.env' : pick('arquivo local', 'local file')})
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

  const getProviderIcon = (id: AIProviderId) => {
    if (id === 'openai_compatible') return <Cpu className="w-4 h-4 shrink-0" />;
    if (id === 'none') return <ShieldOff className="w-4 h-4 shrink-0" />;
    return <Sparkles className="w-4 h-4 shrink-0" />;
  };

  const getBadgeStyle = (tone?: 'blue' | 'green' | 'slate') => {
    if (tone === 'green') return 'bg-[#DCFCE7] text-[#15803D] border-[#86EFAC]';
    if (tone === 'slate') return 'bg-[#E2E8F0] text-[#334155] border-[#CBD5E1]';
    return 'bg-[#DBEAFE] text-[#1D4ED8] border-[#93C5FD]';
  };

  const renderProviderCardButton = (opt: ProviderOption) => {
    const active = selectedProvider === opt.id;
    const isServerActive =
      snapshot?.provider.activeProvider === opt.id && snapshot?.provider.configured;

    return (
      <button
        key={opt.id}
        type="button"
        onClick={() => {
          setSelectedProvider(opt.id);
          setFeedback(null);
          setDiscoveredModels([]);
        }}
        className={`relative p-3 rounded-lg border text-left transition-all ${
          active
            ? opt.id === 'none'
              ? 'border-2 border-[#475569] bg-[#F1F5F9] shadow-xs'
              : opt.id === 'openai_compatible'
              ? 'border-2 border-[#059669] bg-[#ECFDF5] shadow-xs'
              : 'border-2 border-[#1D4ED8] bg-[#EFF6FF] shadow-xs'
            : 'border-[#CBD5E1] bg-white hover:border-[#94A3B8] hover:bg-[#F8FAFC]'
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-7 h-7 rounded-md flex items-center justify-center shrink-0 ${
                active
                  ? opt.id === 'none'
                    ? 'bg-[#334155] text-white'
                    : opt.id === 'openai_compatible'
                    ? 'bg-[#059669] text-white'
                    : 'bg-[#1D4ED8] text-white'
                  : 'bg-[#F1F5F9] text-[#475569]'
              }`}
            >
              {getProviderIcon(opt.id)}
            </span>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-[#0F172A] truncate">
                {pick(opt.shortLabelPt, opt.shortLabelEn)}
              </p>
              <p className="text-[11px] text-[#64748B] truncate">
                {pick(opt.subtitlePt, opt.subtitleEn)}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {opt.badgePt && (
              <span
                className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${getBadgeStyle(opt.badgeTone)}`}
              >
                {pick(opt.badgePt, opt.badgeEn || opt.badgePt)}
              </span>
            )}
            {isServerActive && <CheckCircle2 className="w-4 h-4 text-[#15803D]" />}
          </div>
        </div>
      </button>
    );
  };

  return (
    <div className="space-y-4">
      {/* Grouped Provider Selector */}
      <div className="space-y-3">
        {cloudProviders.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#475569]">
              <Cloud className="w-3.5 h-3.5 text-[#1D4ED8]" />
              <span>{pick('APIs em Nuvem', 'Cloud APIs')}</span>
            </div>
            <div
              className={`grid grid-cols-1 gap-2 ${
                cloudProviders.length === 4 ? 'sm:grid-cols-2 lg:grid-cols-4' : 'sm:grid-cols-3'
              }`}
            >
              {cloudProviders.map(renderProviderCardButton)}
            </div>
          </div>
        )}

        {localProviders.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#475569]">
              <Cpu className="w-3.5 h-3.5 text-[#059669]" />
              <span>{pick('Local & Offline (Sem custo de API)', 'Local & Offline (Zero API Cost)')}</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {localProviders.map(renderProviderCardButton)}
            </div>
          </div>
        )}
      </div>

      {/* Selected Provider Detail Card */}
      <div className="rounded-lg bg-white border border-[#CBD5E1] shadow-xs overflow-hidden">
        {/* Card Header */}
        <div
          className={`px-4 py-3.5 border-b flex flex-wrap items-start justify-between gap-3 ${
            selectedProvider === 'none'
              ? 'bg-[#F1F5F9] border-[#CBD5E1]'
              : selectedProvider === 'openai_compatible'
              ? 'bg-[#ECFDF5] border-[#A7F3D0]'
              : 'bg-[#F8FAFC] border-[#E2E8F0]'
          }`}
        >
          <div className="flex items-start gap-2.5">
            <div
              className={`w-8 h-8 rounded-md flex items-center justify-center shrink-0 mt-0.5 ${
                selectedProvider === 'none'
                  ? 'bg-[#334155] text-white'
                  : selectedProvider === 'openai_compatible'
                  ? 'bg-[#059669] text-white'
                  : 'bg-[#1D4ED8] text-white'
              }`}
            >
              {getProviderIcon(selectedProvider)}
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[#0F172A]">
                {pick(activeMeta.namePt, activeMeta.nameEn)}
              </h3>
              <p className="text-xs text-[#475569] mt-0.5">
                {pick(activeMeta.descPt, activeMeta.descEn)}
              </p>
            </div>
          </div>

          {activeMeta.docsUrl && (
            <a
              href={activeMeta.docsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#1D4ED8] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#EFF6FF] whitespace-nowrap"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              {pick(activeMeta.docsLabelPt || 'Documentação', activeMeta.docsLabelEn || 'Docs')}
            </a>
          )}
        </div>

        {/* Card Body */}
        <div className="p-4 space-y-4">
          {loading ? (
            <div className="text-xs text-[#64748B] flex items-center gap-2 py-2">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              {pick('Verificando credenciais no servidor local...', 'Checking credentials on local server...')}
            </div>
          ) : (
            <div className="space-y-3.5">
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
                    pick(
                      'Chave Express do Vertex AI (opcional se usar Projeto + ADC)',
                      'Vertex AI Express Key (optional if using Project + ADC)'
                    ),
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
                  {renderPlainInput(
                    'OPENAI_BASE_URL',
                    pick('Base URL (opcional)', 'Base URL (optional)'),
                    'https://api.openai.com/v1'
                  )}
                </>
              )}

              {selectedProvider === 'anthropic' && (
                <>
                  {renderSecretInput('ANTHROPIC_API_KEY', 'Anthropic API Key', 'sk-ant-...')}
                  {renderPlainInput(
                    'ANTHROPIC_BASE_URL',
                    pick('Base URL (opcional)', 'Base URL (optional)'),
                    'https://api.anthropic.com'
                  )}
                </>
              )}

              {selectedProvider === 'openai_compatible' && (
                <>
                  {/* Highlighted Auto-Detect Local Server Panel */}
                  <div className="p-3.5 rounded-lg bg-[#EFF6FF] border border-[#BFDBFE] space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold text-[#1E3A8A]">
                          {pick('Detecção Automática Local', 'Local Auto-Detection')}
                        </p>
                        <p className="text-[11px] text-[#1E40AF]/80 mt-0.5">
                          {pick(
                            'Procura Ollama (porta 11434) e LM Studio (porta 1234) em execução nesta máquina.',
                            'Scans for Ollama (port 11434) and LM Studio (port 1234) running on this machine.'
                          )}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={detectingLocal || saving || testing}
                        onClick={() => void handleDetectLocalServers()}
                        className="inline-flex items-center gap-1.5 h-8 px-3.5 text-xs font-semibold text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50"
                      >
                        {detectingLocal ? (
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Radar className="w-3.5 h-3.5" />
                        )}
                        {pick('Detectar automaticamente', 'Auto-detect')}
                      </button>
                    </div>

                    {detectedServers && detectedServers.length > 0 && (
                      <div className="space-y-1.5 pt-2 border-t border-[#BFDBFE]">
                        <p className="text-[11px] font-semibold text-[#15803D]">
                          {pick('Servidores encontrados (clique para preencher):', 'Servers found (click to fill):')}
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {detectedServers.map((srv) => {
                            const isCurrent = draft.OPENAI_COMPAT_BASE_URL === srv.baseUrl;
                            return (
                              <button
                                key={`${srv.kind}-${srv.baseUrl}`}
                                type="button"
                                onClick={() => handlePickDetectedServer(srv)}
                                className={`p-2.5 rounded-md border text-left transition-colors ${
                                  isCurrent
                                    ? 'border-[#1D4ED8] bg-white ring-1 ring-[#1D4ED8]'
                                    : 'border-[#CBD5E1] bg-white hover:border-[#94A3B8]'
                                }`}
                              >
                                <p className="text-xs font-semibold text-[#0F172A]">{srv.label}</p>
                                <code className="block text-[10px] font-mono text-[#475569]">
                                  {srv.baseUrl}
                                </code>
                                <p className="text-[10px] text-[#64748B] mt-1">
                                  {srv.models.length > 0
                                    ? pick(
                                        `${srv.models.length} modelo(s): ${srv.models.slice(0, 3).join(', ')}${srv.models.length > 3 ? '…' : ''}`,
                                        `${srv.models.length} model(s): ${srv.models.slice(0, 3).join(', ')}${srv.models.length > 3 ? '…' : ''}`
                                      )
                                    : pick('Nenhum modelo carregado ainda', 'No models loaded yet')}
                                </p>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Subtle Divider */}
                  <div className="flex items-center gap-2 text-[11px] text-[#64748B]">
                    <div className="flex-1 h-px bg-[#E2E8F0]" />
                    <span>{pick('ou configure o endereço manualmente', 'or enter endpoint manually')}</span>
                    <div className="flex-1 h-px bg-[#E2E8F0]" />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {renderPlainInput(
                      'OPENAI_COMPAT_BASE_URL',
                      pick('URL Base do Servidor *', 'Server Base URL *'),
                      'http://127.0.0.1:11434/v1'
                    )}
                    {renderPlainInput(
                      'OPENAI_COMPAT_MODEL',
                      pick('Nome do Modelo *', 'Model Name *'),
                      'llama3.2'
                    )}
                  </div>
                  {renderSecretInput(
                    'OPENAI_COMPAT_API_KEY',
                    pick('Chave de API (opcional para Ollama / LM Studio)', 'API Key (optional for Ollama / LM Studio)'),
                    'sk-...'
                  )}
                </>
              )}

              {selectedProvider === 'none' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {/* Available Column */}
                    <div className="p-3.5 rounded-lg bg-[#F0FDF4] border border-[#BBF7D0] space-y-2">
                      <p className="text-xs font-semibold text-[#166534] flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" />
                        {pick('Disponível no Modo Sem IA', 'Available in No AI Mode')}
                      </p>
                      <ul className="space-y-1.5 text-xs text-[#14532D]">
                        <li className="flex items-start gap-2">
                          <Check className="w-3.5 h-3.5 text-[#16A34A] shrink-0 mt-0.5" />
                          <span>
                            {pick(
                              'Busca em 5 agregadores acadêmicos (OpenAlex, Crossref, arXiv, Semantic Scholar, CORE)',
                              'Search across 5 academic aggregators (OpenAlex, Crossref, arXiv, Semantic Scholar, CORE)'
                            )}
                          </span>
                        </li>
                        <li className="flex items-start gap-2">
                          <Check className="w-3.5 h-3.5 text-[#16A34A] shrink-0 mt-0.5" />
                          <span>
                            {pick(
                              'Importação de planilhas e download em lote de PDFs',
                              'Spreadsheet import and batch PDF downloads'
                            )}
                          </span>
                        </li>
                        <li className="flex items-start gap-2">
                          <Check className="w-3.5 h-3.5 text-[#16A34A] shrink-0 mt-0.5" />
                          <span>
                            {pick(
                              'Extração local de Markdown, organização de artigos e backup',
                              'Local Markdown extraction, article organization, and backup'
                            )}
                          </span>
                        </li>
                      </ul>
                    </div>

                    {/* Disabled Column */}
                    <div className="p-3.5 rounded-lg bg-[#FFFBEB] border border-[#FDE68A] space-y-2">
                      <p className="text-xs font-semibold text-[#92400E] flex items-center gap-1.5">
                        <Lock className="w-4 h-4 text-[#D97706] shrink-0" />
                        {pick('Desabilitado (requer IA)', 'Disabled (requires AI)')}
                      </p>
                      <ul className="space-y-1.5 text-xs text-[#78350F]">
                        <li className="flex items-start gap-2">
                          <span className="text-[#D97706] font-bold leading-4">•</span>
                          <span>
                            {pick(
                              'Análise automática de artigos e conclusões por LLM',
                              'Automated LLM analysis of papers and conclusions'
                            )}
                          </span>
                        </li>
                        <li className="flex items-start gap-2">
                          <span className="text-[#D97706] font-bold leading-4">•</span>
                          <span>
                            {pick(
                              'Estúdio de Síntese, Tétrade e Tabela de Pontos',
                              'Synthesis Studio, Tetrad, and Synthesized Points Table'
                            )}
                          </span>
                        </li>
                        <li className="flex items-start gap-2">
                          <span className="text-[#D97706] font-bold leading-4">•</span>
                          <span>
                            {pick(
                              'Validação automática de perguntas científicas',
                              'Automated scientific question validation'
                            )}
                          </span>
                        </li>
                      </ul>
                    </div>
                  </div>

                  <div className="flex items-start gap-2 px-3 py-2.5 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] text-xs text-[#475569]">
                    <Info className="w-4 h-4 text-[#1D4ED8] shrink-0 mt-0.5" />
                    <span>
                      {pick(
                        'Você poderá ativar Gemini, OpenAI (GPT), Anthropic (Claude) ou Ollama / LM Studio a qualquer momento em Backup & Configurações.',
                        'You can enable Gemini, OpenAI (GPT), Anthropic (Claude), or Ollama / LM Studio anytime in Backup & Settings.'
                      )}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            {selectedProvider === 'none' ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave(false)}
                className="inline-flex items-center gap-2 h-9 px-4 text-xs font-semibold text-white bg-[#334155] rounded-md hover:bg-[#1E293B] disabled:opacity-50 transition-colors"
              >
                {saving ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ShieldOff className="w-3.5 h-3.5" />
                )}
                {pick('Ativar Modo Sem IA (0 tokens)', 'Enable No AI Mode (0 tokens)')}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={saving || testing}
                  onClick={() => void handleSave(true)}
                  className="inline-flex items-center gap-2 h-9 px-4 text-xs font-semibold text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 transition-colors"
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
                  onClick={() =>
                    void runTest(
                      selectedProvider,
                      snapshot?.provider || providerStatus,
                      buildProviderOverrides(selectedProvider)
                    )
                  }
                  className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-[#334155] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] disabled:opacity-50"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-[#1D4ED8]" />
                  {pick('Testar sem Salvar', 'Test without Saving')}
                </button>
              </>
            )}
          </div>

          {/* Feedback Banner */}
          {feedback && (
            <div
              className={`p-3 rounded-md border text-xs flex items-start gap-2 ${
                feedback.type === 'ok'
                  ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534]'
                  : feedback.type === 'warn'
                  ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
                  : 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
              }`}
            >
              {feedback.type === 'ok' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          {/* Default Model Selection */}
          {showModelSelector && (
            <div className="pt-4 border-t border-[#E2E8F0] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-[#0F172A]">
                    {pick('Modelo Padrão do Provedor', 'Provider Default Model')}
                  </p>
                  <p className="text-[11px] text-[#64748B] mt-0.5">
                    {pick(
                      'Ordenados do mais econômico ao mais caro. Modelos com ⚠ exibem aviso de custo; você poderá trocar a qualquer momento.',
                      'Ordered from most affordable to most expensive. Models with ⚠ show a cost warning; you can switch anytime.'
                    )}
                  </p>
                </div>
                {currentSelectedModel && (
                  <code className="text-[11px] font-mono font-medium px-2 py-0.5 rounded bg-[#F1F5F9] border border-[#CBD5E1] text-[#0F172A]">
                    {currentSelectedModel}
                  </code>
                )}
              </div>

              <ModelPicker
                provider={selectedProvider}
                value={currentSelectedModel}
                onChange={(modelId) => void handleDefaultModelChange(modelId)}
                variant="cards"
                disabled={saving}
                extraModels={discoveredModels}
                allowCustomInput
              />
            </div>
          )}

          {/* Storage path security note (hidden in No AI mode to reduce visual clutter) */}
          {selectedProvider !== 'none' && (
            <div className="flex items-start gap-2 pt-2 border-t border-[#F1F5F9] text-[11px] text-[#64748B]">
              <Server className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0 mt-0.5" />
              <span>
                {pick(
                  'As credenciais são gravadas exclusivamente no servidor local (permissão 0600, nunca no navegador nem no backup)',
                  'Credentials are written strictly on the local server (0600 permissions, never in browser storage or backups)'
                )}
                {snapshot?.storagePath ? (
                  <>
                    {': '}
                    <code className="font-mono text-[10px] bg-[#F8FAFC] px-1.5 py-0.5 rounded border border-[#E2E8F0] text-[#334155]">
                      {snapshot.storagePath}
                    </code>
                  </>
                ) : null}
              </span>
            </div>
          )}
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
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave(false)}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                {pick('Salvar Chaves Acadêmicas', 'Save Academic Keys')}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
