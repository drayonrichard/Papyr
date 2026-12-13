import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  RefreshCw,
  Plus,
  ExternalLink,
  AlertCircle,
  Database,
  GitBranch,
  CheckCircle2,
  X,
  Lock,
  KeyRound,
  Copy,
  Check,
  ArrowRight,
} from 'lucide-react';
import type {
  AcademicSearchParams,
  AcademicSearchResponse,
  ArticleRecord,
  DiscoveredPaper,
  ProjectDiscoverySession,
  ProviderSearchStatus,
  ProviderVerificationResult,
  PublisherFilter,
  SearchProviderId,
  SearchProvidersAuthStatus,
  SearchSortMode,
  SnowballSearchResponse,
  SnowballSourceId,
} from '../types';
import { safeFetchJson } from '../utils/safeFetch';

const PROVIDERS_STATUS_TTL_MS = 2 * 60_000;
let cachedProvidersAuthStatus: { data: SearchProvidersAuthStatus; fetchedAt: number } | null = null;
let inFlightProvidersAuthStatus: Promise<SearchProvidersAuthStatus | null> | null = null;

async function fetchProvidersAuthStatusCached(): Promise<SearchProvidersAuthStatus | null> {
  if (
    cachedProvidersAuthStatus &&
    Date.now() - cachedProvidersAuthStatus.fetchedAt < PROVIDERS_STATUS_TTL_MS
  ) {
    return cachedProvidersAuthStatus.data;
  }
  if (inFlightProvidersAuthStatus) return inFlightProvidersAuthStatus;
  inFlightProvidersAuthStatus = safeFetchJson<SearchProvidersAuthStatus>(
    '/api/search/providers-status'
  )
    .then((res) => {
      if (res.ok && res.data) {
        cachedProvidersAuthStatus = { data: res.data, fetchedAt: Date.now() };
        return res.data;
      }
      return null;
    })
    .finally(() => {
      inFlightProvidersAuthStatus = null;
    });
  return inFlightProvidersAuthStatus;
}
import { getCachedSearch, saveCachedSearch } from '../utils/projectDb';
import { sanitizeExternalHref } from '../utils/sheetParser';
import { canonicalDoiKey, canonicalTitleKey } from '../utils/paperDedup';
import {
  consolidateSnowballWithBrowserOpenAlex,
  runBrowserFallbacksAndConsolidate,
} from '../utils/browserAcademicFallback';
import { useI18n } from '../i18n/I18nContext';

interface DiscoverySearchPanelProps {
  projectId: string;
  existingArticles: ArticleRecord[];
  defaultTopic?: string;
  initialSession?: ProjectDiscoverySession;
  onPersistDiscoverySession?: (session: ProjectDiscoverySession) => void;
  onAddDiscoveredPapers: (papers: DiscoveredPaper[], mode: 'append' | 'replace', label: string) => void;
  onGoToDownloadStep?: () => void;
}

type AuthModalProviderId = 'semantic_scholar' | 'core' | 'openalex';

interface ProviderMetaEntry {
  id: SearchProviderId;
  label: string;
  requiresKey?: boolean;
  optionalKey?: boolean;
  hintPt: string;
  hintEn: string;
}

const PROVIDER_META: ProviderMetaEntry[] = [
  {
    id: 'openalex',
    label: 'OpenAlex',
    optionalKey: true,
    hintPt: 'Cobre quase toda ACM & IEEE + citações + links OA (fallback automático pelo navegador)',
    hintEn: 'Covers nearly all ACM & IEEE + citations + OA links (automatic browser-IP fallback)',
  },
  {
    id: 'crossref',
    label: 'Crossref',
    hintPt: 'Filtro exato por prefixo DOI 10.1145 (ACM) e 10.1109 (IEEE) + datas recentes',
    hintEn: 'Exact DOI prefix filter 10.1145 (ACM) & 10.1109 (IEEE) + current dates',
  },
  {
    id: 'openaire',
    label: 'OpenAIRE',
    hintPt: 'Grafo científico europeu com retry automático por palavras-chave em queries longas',
    hintEn: 'OpenAIRE Graph v2 with automatic core-keyword retry on long queries',
  },
  {
    id: 'hal',
    label: 'HAL',
    hintPt: 'Repositório científico aberto forte em Computação com resumos e PDFs diretos',
    hintEn: 'Open scholarly repository strong in Computer Science with abstracts & direct PDFs',
  },
  {
    id: 'arxiv',
    label: 'arXiv',
    hintPt: 'Preprints recentes ordenados por submittedDate decrescente + PDF direto',
    hintEn: 'Recent preprints sorted by submittedDate descending + direct PDF',
  },
  {
    id: 'core',
    label: 'CORE',
    requiresKey: true,
    hintPt: 'Milhões de textos completos Open Access (requer CORE_API_KEY gratuita no servidor)',
    hintEn: 'Millions of Open Access full-text papers (requires free server CORE_API_KEY)',
  },
  {
    id: 'semantic_scholar',
    label: 'Semantic Scholar',
    requiresKey: true,
    hintPt: 'Foco em Computação, citações e snowballing (requer SEMANTIC_SCHOLAR_API_KEY validada)',
    hintEn: 'CS-focused abstracts, citations & snowballing (requires verified SEMANTIC_SCHOLAR_API_KEY)',
  },
];

interface AuthProviderGuide {
  id: AuthModalProviderId;
  name: string;
  envVar: string;
  portalUrl: string;
  required: boolean;
  whyPt: string;
  whyEn: string;
  portalCtaPt: string;
  portalCtaEn: string;
}

const AUTH_PROVIDER_GUIDES: Record<AuthModalProviderId, AuthProviderGuide> = {
  semantic_scholar: {
    id: 'semantic_scholar',
    name: 'Semantic Scholar',
    envVar: 'SEMANTIC_SCHOLAR_API_KEY',
    portalUrl: 'https://www.semanticscholar.org/product/api#api-key-form',
    required: true,
    whyPt:
      'A API pública sem chave do Semantic Scholar compartilha um limite global saturado (HTTP 429) e bloqueia requisições do navegador. Com uma chave gratuita dedicada, a busca e o snowballing operam sem bloqueios.',
    whyEn:
      'Semantic Scholar unauthenticated requests share a saturated global rate limit (HTTP 429) and fail browser CORS. A free dedicated API key unlocks reliable search and snowballing.',
    portalCtaPt: 'Solicitar API Key gratuita no Semantic Scholar',
    portalCtaEn: 'Request free API Key at Semantic Scholar',
  },
  core: {
    id: 'core',
    name: 'CORE (API v3)',
    envVar: 'CORE_API_KEY',
    portalUrl: 'https://core.ac.uk/services/api',
    required: true,
    whyPt:
      'O CORE indexa milhões de artigos Open Access com PDFs completos, mas impõe HTTP 429 imediato para requisições sem chave. Cadastre uma chave gratuita no portal do CORE para liberar até 10.000 consultas/dia.',
    whyEn:
      'CORE indexes millions of Open Access full-text papers, but rate-limits unauthenticated calls with HTTP 429. Register a free API key at CORE to unlock dedicated daily quota.',
    portalCtaPt: 'Solicitar API Key gratuita no CORE',
    portalCtaEn: 'Request free API Key at CORE',
  },
  openalex: {
    id: 'openalex',
    name: 'OpenAlex',
    envVar: 'OPENALEX_API_KEY',
    portalUrl: 'https://openalex.org/settings/api',
    required: false,
    whyPt:
      'O OpenAlex já funciona sem chave pelo fallback automático do seu navegador. Configurar uma chave gratuita no servidor é opcional e libera consultas diretas de alta cota pelo backend.',
    whyEn:
      'OpenAlex already works without a key via automatic browser-IP fallback. Configuring a free server key is optional and enables high-quota direct backend queries.',
    portalCtaPt: 'Gerar API Key gratuita no OpenAlex',
    portalCtaEn: 'Get free API Key at OpenAlex',
  },
};

const DEFAULT_OPEN_PROVIDERS: SearchProviderId[] = [
  'openalex',
  'crossref',
  'openaire',
  'hal',
  'arxiv',
];

export const DiscoverySearchPanel: React.FC<DiscoverySearchPanelProps> = ({
  projectId,
  existingArticles,
  defaultTopic = '',
  initialSession,
  onPersistDiscoverySession,
  onAddDiscoveredPapers,
  onGoToDownloadStep,
}) => {
  const { pick } = useI18n();
  const currentYear = new Date().getFullYear();

  const [query, setQuery] = useState(initialSession?.params.query || defaultTopic);
  const [providers, setProviders] = useState<SearchProviderId[]>(
    initialSession?.params.providers?.length ? initialSession.params.providers : DEFAULT_OPEN_PROVIDERS
  );
  const [authStatus, setAuthStatus] = useState<SearchProvidersAuthStatus>({
    semantic_scholar: false,
    core: false,
    openalex: false,
    politeEmail: false,
  });
  const [authModalProvider, setAuthModalProvider] = useState<AuthModalProviderId | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(false);
  const [authCheckFeedback, setAuthCheckFeedback] = useState<{
    type: 'ok' | 'pending' | 'error';
    text: string;
  } | null>(null);
  const [copiedEnvVar, setCopiedEnvVar] = useState<string | null>(null);

  const [publisher, setPublisher] = useState<PublisherFilter>(
    initialSession?.params.publisher || 'all'
  );
  const [yearFrom, setYearFrom] = useState<string>(
    initialSession?.params.yearFrom ? String(initialSession.params.yearFrom) : String(currentYear - 2)
  );
  const [yearTo, setYearTo] = useState<string>(
    initialSession?.params.yearTo ? String(initialSession.params.yearTo) : String(currentYear)
  );
  const [venue, setVenue] = useState(initialSession?.params.venue || '');
  const [openAccessOnly, setOpenAccessOnly] = useState(
    Boolean(initialSession?.params.openAccessOnly)
  );
  const [sortBy, setSortBy] = useState<SearchSortMode>(
    initialSession?.params.sortBy || 'recent'
  );
  const [maxPerProvider, setMaxPerProvider] = useState<number>(
    initialSession?.params.maxPerProvider || 50
  );
  const [maxTotalPapers, setMaxTotalPapers] = useState<number>(
    initialSession?.params.maxTotalPapers || 250
  );

  const [isSearching, setIsSearching] = useState(false);
  const [fallbackStatus, setFallbackStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<AcademicSearchResponse | null>(
    initialSession?.response || null
  );
  const [servedFromCache, setServedFromCache] = useState(false);
  const [cachedAt, setCachedAt] = useState<string | null>(initialSession?.savedAt || null);
  const [lastAddedCount, setLastAddedCount] = useState<number | null>(null);
  const hydratedProjectIdRef = useRef<string>(projectId);

  // Instant local refinement filters (zero extra API calls!)
  const [localFilterText, setLocalFilterText] = useState('');
  const [localMinCitations, setLocalMinCitations] = useState<string>('');
  const [localOaOnly, setLocalOaOnly] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());

  // Snowballing modal state
  const [snowballTarget, setSnowballTarget] = useState<DiscoveredPaper | null>(null);
  const [snowballDir, setSnowballDir] = useState<'citations' | 'references'>('citations');
  const [snowballLoading, setSnowballLoading] = useState(false);
  const [snowballProgress, setSnowballProgress] = useState<string | null>(null);
  const [snowballResults, setSnowballResults] = useState<DiscoveredPaper[]>([]);
  const [snowballProvidersUsed, setSnowballProvidersUsed] = useState<SnowballSourceId[]>([]);
  const [snowballSelectedKeys, setSnowballSelectedKeys] = useState<Set<string>>(new Set());
  const [snowballFilterText, setSnowballFilterText] = useState('');
  const [snowballError, setSnowballError] = useState<string | null>(null);
  const [snowballCache, setSnowballCache] = useState<
    Record<string, { papers: DiscoveredPaper[]; providersUsed: SnowballSourceId[] }>
  >({});

  const isProviderLocked = useCallback(
    (id: SearchProviderId, status: SearchProvidersAuthStatus = authStatus): boolean => {
      if (id === 'semantic_scholar') return !status.semantic_scholar;
      if (id === 'core') return !status.core;
      return false;
    },
    [authStatus]
  );

  const verifyProviderConnection = useCallback(
    async (target: AuthModalProviderId) => {
      setCheckingAuth(true);
      setAuthCheckFeedback(null);
      try {
        const res = await safeFetchJson<
          ProviderVerificationResult & { authStatus?: SearchProvidersAuthStatus }
        >('/api/search/verify-provider', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: target }),
        });

        if (!res.ok || !res.data) {
          setAuthCheckFeedback({
            type: 'error',
            text:
              res.error ||
              pick(
                'Não foi possível validar a conexão com o provedor.',
                'Could not validate the provider connection.'
              ),
          });
          return;
        }

        const result = res.data;
        const nextStatus: SearchProvidersAuthStatus = result.authStatus || {
          ...authStatus,
          [target]: Boolean(result.valid),
        };
        setAuthStatus(nextStatus);

        setProviders((prev) => {
          const cleaned = prev.filter((id) => !isProviderLocked(id, nextStatus));
          if (result.valid && (target === 'semantic_scholar' || target === 'core')) {
            if (!cleaned.includes(target)) cleaned.push(target);
          }
          return cleaned;
        });

        if (result.valid) {
          setAuthCheckFeedback({
            type: 'ok',
            text: pick(
              `${AUTH_PROVIDER_GUIDES[target].name} validado com sucesso (HTTP ${result.httpStatus || 200}) e ativado na busca!`,
              `${AUTH_PROVIDER_GUIDES[target].name} verified successfully (HTTP ${result.httpStatus || 200}) and enabled for search!`
            ),
          });
        } else if (!result.configured) {
          setAuthCheckFeedback({
            type: 'pending',
            text: pick(
              `Variável ${AUTH_PROVIDER_GUIDES[target].envVar} não configurada no servidor. Adicione em Settings → Secrets ou .env e clique em Verificar Conexão.`,
              `${AUTH_PROVIDER_GUIDES[target].envVar} is not configured on the server yet. Add it in Settings → Secrets or .env and click Verify Connection.`
            ),
          });
        } else {
          setAuthCheckFeedback({
            type: 'error',
            text:
              result.message ||
              pick(
                `A chave em ${AUTH_PROVIDER_GUIDES[target].envVar} foi rejeitada pela API (${result.httpStatus ? `HTTP ${result.httpStatus}` : 'erro de validação'}). Verifique se a chave está ativa.`,
                `The key in ${AUTH_PROVIDER_GUIDES[target].envVar} was rejected by the upstream API (${result.httpStatus ? `HTTP ${result.httpStatus}` : 'validation error'}). Please check that the key is active.`
              ),
          });
        }
      } finally {
        setCheckingAuth(false);
      }
    },
    [authStatus, isProviderLocked, pick]
  );

  useEffect(() => {
    let active = true;
    void (async () => {
      const next = await fetchProvidersAuthStatusCached();
      if (!active || !next) return;
      setAuthStatus(next);
      setProviders((prev) => {
        const nextList = prev.filter((id) => {
          if (id === 'semantic_scholar') return next.semantic_scholar;
          if (id === 'core') return next.core;
          return true;
        });
        if (next.core && !nextList.includes('core')) nextList.push('core');
        if (next.semantic_scholar && !nextList.includes('semantic_scholar')) {
          nextList.push('semantic_scholar');
        }
        return nextList;
      });
    })();
    return () => {
      active = false;
    };
  }, []);

  // Hydrate saved search session when switching projects (or once IndexedDB finishes loading)
  useEffect(() => {
    if (hydratedProjectIdRef.current === projectId) return;
    hydratedProjectIdRef.current = projectId;
    setError(null);
    setFallbackStatus(null);
    setSelectedKeys(new Set());
    setLocalFilterText('');
    setLocalMinCitations('');
    setLocalOaOnly(false);
    setLastAddedCount(null);
    setSnowballTarget(null);

    if (initialSession) {
      setQuery(initialSession.params.query || defaultTopic);
      if (initialSession.params.providers?.length) {
        setProviders(initialSession.params.providers);
      }
      setPublisher(initialSession.params.publisher || 'all');
      setYearFrom(
        initialSession.params.yearFrom
          ? String(initialSession.params.yearFrom)
          : String(currentYear - 2)
      );
      setYearTo(
        initialSession.params.yearTo
          ? String(initialSession.params.yearTo)
          : String(currentYear)
      );
      setVenue(initialSession.params.venue || '');
      setOpenAccessOnly(Boolean(initialSession.params.openAccessOnly));
      setSortBy(initialSession.params.sortBy || 'recent');
      setMaxPerProvider(initialSession.params.maxPerProvider || 50);
      setMaxTotalPapers(initialSession.params.maxTotalPapers || 250);
      setResponse(initialSession.response);
      setServedFromCache(false);
      setCachedAt(initialSession.savedAt || initialSession.response.fetchedAt);
    } else {
      setQuery(defaultTopic);
      setPublisher('all');
      setYearFrom(String(currentYear - 2));
      setYearTo(String(currentYear));
      setVenue('');
      setOpenAccessOnly(false);
      setSortBy('recent');
      setMaxPerProvider(50);
      setMaxTotalPapers(250);
      setResponse(null);
      setServedFromCache(false);
      setCachedAt(null);
    }
  }, [projectId, initialSession, defaultTopic, currentYear]);

  const persistLeanSession = useCallback(
    (params: AcademicSearchParams, resp: AcademicSearchResponse, savedAt: string) => {
      if (!onPersistDiscoverySession) return;
      const { rawByProvider: _stripRaw, ...leanResp } = resp;
      onPersistDiscoverySession({
        params,
        response: leanResp,
        savedAt,
      });
    },
    [onPersistDiscoverySession]
  );

  const lockedCount = useMemo(
    () => PROVIDER_META.filter((p) => isProviderLocked(p.id)).length,
    [isProviderLocked]
  );

  const existingDoiSet = useMemo(() => {
    const s = new Set<string>();
    existingArticles.forEach((a) => {
      const k = canonicalDoiKey(a.doi);
      if (k) s.add(k);
    });
    return s;
  }, [existingArticles]);

  const existingTitleSet = useMemo(() => {
    const s = new Set<string>();
    existingArticles.forEach((a) => {
      const k = canonicalTitleKey(a.title);
      if (k) s.add(k);
    });
    return s;
  }, [existingArticles]);

  const isAlreadyInProject = (paper: DiscoveredPaper) => {
    const dKey = canonicalDoiKey(paper.doi);
    if (dKey && existingDoiSet.has(dKey)) return true;
    const tKey = canonicalTitleKey(paper.title);
    return Boolean(tKey) && existingTitleSet.has(tKey);
  };

  const openAuthModal = (providerId: AuthModalProviderId) => {
    setAuthCheckFeedback(null);
    setAuthModalProvider(providerId);
  };

  const toggleProvider = (id: SearchProviderId) => {
    if (isProviderLocked(id)) {
      if (id === 'semantic_scholar' || id === 'core') {
        openAuthModal(id);
      }
      return;
    }
    setProviders((prev) =>
      prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]
    );
  };

  const handleCopyEnvVar = (envVar: string) => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(envVar);
      setCopiedEnvVar(envVar);
      window.setTimeout(() => {
        setCopiedEnvVar((curr) => (curr === envVar ? null : curr));
      }, 1800);
    }
  };

  const buildParams = (): AcademicSearchParams => {
    const yf = Number(yearFrom);
    const yt = Number(yearTo);
    const activeUnlockedProviders = providers.filter((id) => !isProviderLocked(id));
    return {
      query: query.trim(),
      providers: activeUnlockedProviders,
      publisher,
      yearFrom: Number.isFinite(yf) && yf >= 1950 ? yf : undefined,
      yearTo: Number.isFinite(yt) && yt >= 1950 ? yt : undefined,
      venue: venue.trim() || undefined,
      openAccessOnly,
      sortBy,
      maxPerProvider,
      maxTotalPapers,
    };
  };

  const executeSearch = async (forceRefresh = false) => {
    const params = buildParams();
    if (params.query.length < 2) {
      setError(
        pick(
          'Digite uma query acadêmica com pelo menos 2 caracteres.',
          'Enter an academic search query with at least 2 characters.'
        )
      );
      return;
    }
    if (params.providers.length === 0) {
      setError(
        pick('Selecione pelo menos um agregador ativo.', 'Select at least one active aggregator.')
      );
      return;
    }

    setError(null);
    setFallbackStatus(null);
    setIsSearching(true);

    try {
      if (!forceRefresh) {
        const cached = await getCachedSearch(params);
        const cacheHasUsableData =
          cached &&
          (cached.response.papers.length > 0 ||
            cached.response.providerStatuses.some((st) => !st.error));
        if (cached && cacheHasUsableData) {
          setResponse(cached.response);
          setServedFromCache(true);
          setCachedAt(cached.savedAt);
          setSelectedKeys(new Set());
          persistLeanSession(params, cached.response, cached.savedAt);
          setIsSearching(false);
          return;
        }
      }

      const res = await safeFetchJson<AcademicSearchResponse>('/api/search/papers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });

      if (!res.ok || !res.data) {
        throw new Error(res.error || 'Failed to query academic aggregators.');
      }

      // Immediately re-lock any auth-gated provider whose key was rejected at search time
      const rejectedAuthProviders = res.data.providerStatuses
        .filter(
          (st) =>
            st.statusReason === 'auth_required' &&
            (st.provider === 'semantic_scholar' || st.provider === 'core')
        )
        .map((st) => st.provider as 'semantic_scholar' | 'core');

      if (rejectedAuthProviders.length > 0) {
        setAuthStatus((prev) => {
          const updated = { ...prev };
          for (const pid of rejectedAuthProviders) updated[pid] = false;
          return updated;
        });
        setProviders((prev) => prev.filter((id) => !rejectedAuthProviders.includes(id as 'semantic_scholar' | 'core')));
      }

      const finalResponse = await runBrowserFallbacksAndConsolidate(
        params,
        res.data,
        (progressMsg) => setFallbackStatus(progressMsg)
      );

      setResponse(finalResponse);
      setServedFromCache(false);
      setCachedAt(finalResponse.fetchedAt);
      setSelectedKeys(new Set());

      const anySuccess =
        finalResponse.papers.length > 0 ||
        finalResponse.providerStatuses.some((st) => !st.error);
      if (anySuccess) {
        void saveCachedSearch(params, finalResponse);
        persistLeanSession(params, finalResponse, finalResponse.fetchedAt);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : pick('Erro ao buscar artigos nos agregadores.', 'Failed to search open aggregators.')
      );
    } finally {
      setFallbackStatus(null);
      setIsSearching(false);
    }
  };

  const filteredPapers = useMemo(() => {
    const all = response?.papers || [];
    const qLower = localFilterText.trim().toLowerCase();
    const minCit = localMinCitations.trim() ? Number(localMinCitations) : null;

    return all.filter((p) => {
      if (localOaOnly && !p.oaPdfUrl) return false;
      if (minCit !== null && Number.isFinite(minCit) && (p.citationCount ?? 0) < minCit) {
        return false;
      }
      if (!qLower) return true;
      return (
        p.title.toLowerCase().includes(qLower) ||
        p.authors.toLowerCase().includes(qLower) ||
        p.venue.toLowerCase().includes(qLower) ||
        p.abstract.toLowerCase().includes(qLower) ||
        p.doi.toLowerCase().includes(qLower)
      );
    });
  }, [response, localFilterText, localMinCitations, localOaOnly]);

  const allVisibleSelected =
    filteredPapers.length > 0 && filteredPapers.every((p) => selectedKeys.has(p.key));

  const toggleSelectAllVisible = () => {
    const next = new Set(selectedKeys);
    if (allVisibleSelected) {
      filteredPapers.forEach((p) => next.delete(p.key));
    } else {
      filteredPapers.forEach((p) => next.add(p.key));
    }
    setSelectedKeys(next);
  };

  const togglePaper = (key: string) => {
    const next = new Set(selectedKeys);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setSelectedKeys(next);
  };

  const handleImportSelected = (mode: 'append' | 'replace') => {
    const chosen = filteredPapers.filter((p) => selectedKeys.has(p.key));
    if (chosen.length === 0) return;
    const pubLabel =
      publisher === 'acm_ieee'
        ? 'ACM+IEEE'
        : publisher === 'acm'
        ? 'ACM'
        : publisher === 'ieee'
        ? 'IEEE'
        : 'All';
    const activeCount = providers.filter((id) => !isProviderLocked(id)).length;
    onAddDiscoveredPapers(
      chosen,
      mode,
      `Query "${query.trim()}" (${pubLabel} · ${activeCount} ${pick('fontes', 'sources')})`
    );
    setLastAddedCount(chosen.length);
    setSelectedKeys(new Set());
  };

  const formatSnowballSourceLabel = (src?: SnowballSourceId): string => {
    switch (src) {
      case 'crossref':
        return 'Crossref';
      case 'openalex':
        return 'OpenAlex';
      case 'opencitations':
        return 'OpenCitations';
      case 'semantic_scholar':
        return 'Semantic Scholar';
      default:
        return '';
    }
  };

  const resolvePaperExternalHref = (
    paper: DiscoveredPaper
  ): { href: string; isScholarFallback: boolean; isOaPdf: boolean } => {
    const oaHref = sanitizeExternalHref(paper.oaPdfUrl);
    if (oaHref) return { href: oaHref, isScholarFallback: false, isOaPdf: true };
    const doiHref = paper.doi ? sanitizeExternalHref(`https://doi.org/${paper.doi}`) : '';
    if (doiHref) return { href: doiHref, isScholarFallback: false, isOaPdf: false };
    const directHref = sanitizeExternalHref(paper.url);
    if (directHref) return { href: directHref, isScholarFallback: false, isOaPdf: false };
    const queryTitle = paper.title.trim().slice(0, 180);
    return {
      href: `https://scholar.google.com/scholar?q=${encodeURIComponent(queryTitle)}`,
      isScholarFallback: true,
      isOaPdf: false,
    };
  };

  const handleOpenSnowball = async (
    paper: DiscoveredPaper,
    direction: 'citations' | 'references'
  ) => {
    const isSamePaper = snowballTarget?.key === paper.key;
    setSnowballTarget(paper);
    setSnowballDir(direction);
    setSnowballError(null);
    setSnowballSelectedKeys(new Set());
    if (!isSamePaper) {
      setSnowballFilterText('');
    }

    const cacheKey = `${paper.key}::${direction}`;
    const cachedEntry = snowballCache[cacheKey];
    if (cachedEntry) {
      setSnowballResults(cachedEntry.papers);
      setSnowballProvidersUsed(cachedEntry.providersUsed);
      setSnowballLoading(false);
      setSnowballProgress(null);
      return;
    }

    setSnowballLoading(true);
    setSnowballProgress(
      pick(
        'Consultando Crossref, OpenAlex e OpenCitations...',
        'Querying Crossref, OpenAlex & OpenCitations...'
      )
    );
    setSnowballResults([]);
    setSnowballProvidersUsed([]);

    try {
      const res = await safeFetchJson<SnowballSearchResponse>('/api/search/snowball', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          doi: paper.doi || undefined,
          title: paper.title,
          direction,
          limit: 100,
        }),
      });

      const serverData = res.ok && res.data ? res.data : null;
      const consolidated = await consolidateSnowballWithBrowserOpenAlex(
        {
          doi: paper.doi || undefined,
          title: paper.title,
          direction,
          limit: 100,
        },
        serverData,
        (msg) => setSnowballProgress(msg)
      );

      setSnowballResults(consolidated.papers);
      setSnowballProvidersUsed(consolidated.providersUsed);
      setSnowballCache((prev) => ({
        ...prev,
        [cacheKey]: {
          papers: consolidated.papers,
          providersUsed: consolidated.providersUsed,
        },
      }));
    } catch (err) {
      try {
        const consolidated = await consolidateSnowballWithBrowserOpenAlex(
          {
            doi: paper.doi || undefined,
            title: paper.title,
            direction,
            limit: 100,
          },
          null,
          (msg) => setSnowballProgress(msg)
        );
        setSnowballResults(consolidated.papers);
        setSnowballProvidersUsed(consolidated.providersUsed);
      } catch {
        setSnowballError(
          err instanceof Error
            ? err.message
            : pick(
                'Erro ao carregar citações/referências no snowballing.',
                'Failed to load snowballing citations/references.'
              )
        );
      }
    } finally {
      setSnowballProgress(null);
      setSnowballLoading(false);
    }
  };

  const filteredSnowballResults = useMemo(() => {
    const qLower = snowballFilterText.trim().toLowerCase();
    if (!qLower) return snowballResults;
    return snowballResults.filter(
      (p) =>
        p.title.toLowerCase().includes(qLower) ||
        p.authors.toLowerCase().includes(qLower) ||
        p.venue.toLowerCase().includes(qLower) ||
        p.doi.toLowerCase().includes(qLower) ||
        p.year.toLowerCase().includes(qLower)
    );
  }, [snowballResults, snowballFilterText]);

  const selectableSnowballVisible = useMemo(
    () => filteredSnowballResults.filter((p) => !isAlreadyInProject(p)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filteredSnowballResults, existingDoiSet, existingTitleSet]
  );

  const allSelectableSnowballChecked =
    selectableSnowballVisible.length > 0 &&
    selectableSnowballVisible.every((p) => snowballSelectedKeys.has(p.key));

  const toggleSnowballSelectAll = () => {
    const next = new Set(snowballSelectedKeys);
    if (allSelectableSnowballChecked) {
      selectableSnowballVisible.forEach((p) => next.delete(p.key));
    } else {
      selectableSnowballVisible.forEach((p) => next.add(p.key));
    }
    setSnowballSelectedKeys(next);
  };

  const toggleSnowballPaper = (key: string) => {
    const next = new Set(snowballSelectedKeys);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setSnowballSelectedKeys(next);
  };

  const handleImportSelectedSnowball = () => {
    if (!snowballTarget) return;
    const chosen = snowballResults.filter(
      (p) => snowballSelectedKeys.has(p.key) && !isAlreadyInProject(p)
    );
    if (chosen.length === 0) return;
    onAddDiscoveredPapers(
      chosen,
      'append',
      `Snowball (${snowballDir}) · ${snowballTarget.title.slice(0, 40)}`
    );
    setSnowballSelectedKeys(new Set());
  };

  const renderProviderStatusValue = (st: ProviderSearchStatus) => {
    if (!st.error) {
      return (
        <>
          <span title={st.warning || undefined}>{st.count}</span>
          {typeof st.pagesFetched === 'number' && st.pagesFetched > 1 && (
            <span className="text-[#64748B] ml-0.5">({st.pagesFetched}p)</span>
          )}
          {st.viaBrowserFallback && (
            <span className="text-[#15803D] ml-1">
              ({pick('via navegador', 'via browser')})
            </span>
          )}
          {st.warning && (
            <span className="text-[#B45309] ml-1 cursor-help" title={st.warning}>
              (!)
            </span>
          )}
        </>
      );
    }

    if (st.statusReason === 'auth_required') {
      const canOpenModal = st.provider === 'semantic_scholar' || st.provider === 'core';
      return canOpenModal ? (
        <button
          type="button"
          onClick={() => openAuthModal(st.provider as AuthModalProviderId)}
          title={st.error}
          className="text-[#B45309] underline decoration-dotted hover:text-[#92400E] font-medium"
        >
          {pick('requer chave', 'key required')}
        </button>
      ) : (
        <span className="text-[#B45309]" title={st.error}>
          {pick('requer chave', 'key required')}
        </span>
      );
    }

    if (st.statusReason === 'blocked') {
      return (
        <span className="text-[#B91C1C] underline decoration-dotted cursor-help" title={st.error}>
          {pick('bloqueado', 'blocked')}
        </span>
      );
    }

    if (st.statusReason === 'rate_limited') {
      return (
        <span className="text-[#B45309] underline decoration-dotted cursor-help" title={st.error}>
          {pick('limite de IP', 'rate limit')}
        </span>
      );
    }

    return (
      <span className="text-[#B91C1C] underline decoration-dotted cursor-help" title={st.error}>
        err
      </span>
    );
  };

  const activeGuide = authModalProvider ? AUTH_PROVIDER_GUIDES[authModalProvider] : null;
  const activeGuideConfigured = authModalProvider ? authStatus[authModalProvider] : false;
  const activeProviderCount = providers.filter((id) => !isProviderLocked(id)).length;
  const papersWithCitationsCount = useMemo(
    () => (response?.papers || []).filter((p) => typeof p.citationCount === 'number').length,
    [response]
  );

  return (
    <div className="space-y-5">
      {/* Search Configuration Card */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void executeSearch(false);
          }}
          className="p-6 space-y-4"
        >
          <div>
            <label
              htmlFor="academic-query-input"
              className="block text-sm font-semibold text-[#0F172A] mb-1"
            >
              {pick(
                'Busca Aberta Multi-Agregador (Sem bloqueios da ACM e IEEE)',
                'Open Multi-Aggregator Search (No ACM/IEEE Paywall Blocks)'
              )}
            </label>
            <p className="text-xs text-[#64748B] mb-2.5">
              {pick(
                'Consulta fontes acadêmicas abertas com paginação automática (até 1.000 artigos), limpeza estrita de duplicidades por título/DOI (Set) e validação automática de citações ao final da busca.',
                'Queries open scholarly aggregators with automatic multi-page pagination (up to 1,000 papers), strict Title/DOI Set deduplication, and automatic post-search citation validation.'
              )}
            </p>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="academic-query-input"
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={pick(
                    'Ex.: generative AI copilots software engineering empirical study',
                    'e.g., generative AI copilots software engineering empirical study'
                  )}
                  disabled={isSearching}
                  className="w-full h-10 pl-9 pr-3.5 text-sm bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                />
              </div>
              <button
                type="submit"
                disabled={isSearching || query.trim().length < 2 || activeProviderCount === 0}
                className="inline-flex items-center justify-center gap-2 h-10 px-4 text-sm font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                {isSearching ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <Search className="w-4 h-4" />
                )}
                {isSearching
                  ? pick('Buscando nas fontes...', 'Searching sources...')
                  : pick('Pesquisar Artigos', 'Search Papers')}
              </button>
            </div>
          </div>

          {/* Dynamic Aggregator Counter & Toggle Strip */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-[#334155] font-mono tabular-nums">
                {pick(
                  `Agregadores ativos: ${activeProviderCount} de ${PROVIDER_META.length}`,
                  `Active aggregators: ${activeProviderCount} of ${PROVIDER_META.length}`
                )}
                {lockedCount > 0 && (
                  <span className="text-[#64748B] font-sans font-normal">
                    {' · '}
                    {pick(
                      `${lockedCount} aguardando API key`,
                      `${lockedCount} awaiting API key`
                    )}
                  </span>
                )}
              </span>
              <button
                type="button"
                onClick={() => openAuthModal('semantic_scholar')}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1D4ED8] hover:underline whitespace-nowrap"
              >
                <KeyRound className="w-3.5 h-3.5" />
                {pick('Chaves de API dos agregadores', 'Aggregator API keys')}
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {PROVIDER_META.map((prov) => {
                const locked = isProviderLocked(prov.id);
                const active = !locked && providers.includes(prov.id);
                return (
                  <button
                    key={prov.id}
                    type="button"
                    title={
                      locked
                        ? pick(
                            `${prov.label}: exige API key configurada no servidor. Clique para ver o link oficial e ativar.`,
                            `${prov.label}: requires a server API key. Click for the official link and setup.`
                          )
                        : pick(prov.hintPt, prov.hintEn)
                    }
                    onClick={() => toggleProvider(prov.id)}
                    className={`inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                      locked
                        ? 'bg-[#F8FAFC] border-dashed border-[#CBD5E1] text-[#64748B] hover:border-[#94A3B8] hover:text-[#0F172A]'
                        : active
                        ? 'bg-[#EFF6FF] border-[#93C5FD] text-[#1D4ED8]'
                        : 'bg-white border-[#CBD5E1] text-[#64748B] hover:text-[#0F172A]'
                    }`}
                  >
                    {locked ? (
                      <Lock className="w-3 h-3 text-[#B45309] shrink-0" aria-hidden="true" />
                    ) : (
                      <span
                        aria-hidden="true"
                        className={`w-3.5 h-3.5 rounded-xs border flex items-center justify-center text-[10px] ${
                          active
                            ? 'bg-[#1D4ED8] border-[#1D4ED8] text-white'
                            : 'border-[#94A3B8] bg-white'
                        }`}
                      >
                        {active ? '✓' : ''}
                      </span>
                    )}
                    <span>{prov.label}</span>
                    {locked && (
                      <span className="text-[11px] font-normal text-[#B45309]">
                        ({pick('API key', 'API key')})
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Publisher / DOI Prefix, Year Range, Sort, Page Size & Max Total */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3 pt-1">
            <div className="lg:col-span-2">
              <label className="block text-xs font-medium text-[#334155] mb-1">
                {pick('Editora / Prefixo DOI', 'Publisher / DOI Prefix')}
              </label>
              <select
                value={publisher}
                onChange={(e) => setPublisher(e.target.value as PublisherFilter)}
                className="w-full h-9 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
              >
                <option value="all">
                  {pick('Todas as editoras (Geral)', 'All publishers (General)')}
                </option>
                <option value="acm_ieee">
                  ACM + IEEE (DOI 10.1145 &amp; 10.1109)
                </option>
                <option value="acm">ACM Digital Library (DOI 10.1145)</option>
                <option value="ieee">IEEE Xplore (DOI 10.1109)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1">
                {pick('Ano inicial', 'From year')}
              </label>
              <input
                type="number"
                min={1970}
                max={currentYear + 1}
                value={yearFrom}
                onChange={(e) => setYearFrom(e.target.value)}
                placeholder="2023"
                className="w-full h-9 px-2.5 text-xs font-mono tabular-nums bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1">
                {pick('Ano final', 'To year')}
              </label>
              <input
                type="number"
                min={1970}
                max={currentYear + 1}
                value={yearTo}
                onChange={(e) => setYearTo(e.target.value)}
                placeholder={String(currentYear)}
                className="w-full h-9 px-2.5 text-xs font-mono tabular-nums bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1">
                {pick('Ordenação', 'Sort by')}
              </label>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SearchSortMode)}
                className="w-full h-9 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
              >
                <option value="recent">{pick('Mais recentes', 'Most recent')}</option>
                <option value="cited">{pick('Mais citados', 'Most cited')}</option>
                <option value="relevance">{pick('Relevância', 'Relevance')}</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1">
                {pick('Por agregador', 'Per provider')}
              </label>
              <select
                value={maxPerProvider}
                onChange={(e) => setMaxPerProvider(Number(e.target.value))}
                className="w-full h-9 px-2.5 text-xs font-mono tabular-nums bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
              >
                <option value={50}>50</option>
                <option value={100}>100</option>
                <option value={200}>200</option>
                <option value={500}>500</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="academic-max-total-select"
                className="block text-xs font-medium text-[#334155] mb-1"
                title={pick(
                  'Limita o total final de artigos únicos e ativa busca nas próximas páginas automaticamente.',
                  'Caps the final unique paper total and automatically paginates across subsequent pages.'
                )}
              >
                {pick('Máximo total', 'Max total')}
              </label>
              <select
                id="academic-max-total-select"
                value={maxTotalPapers}
                onChange={(e) => setMaxTotalPapers(Number(e.target.value))}
                className="w-full h-9 px-2.5 text-xs font-mono tabular-nums bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
              >
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
                <option value={250}>250</option>
                <option value={500}>500</option>
                <option value={750}>750</option>
                <option value={1000}>1000</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-4">
              <input
                type="text"
                value={venue}
                onChange={(e) => setVenue(e.target.value)}
                placeholder={pick(
                  'Filtrar venue/conferência opcional (ex.: ICSE, TOSEM, FSE)...',
                  'Optional venue/conference filter (e.g., ICSE, TOSEM, FSE)...'
                )}
                className="h-8 px-2.5 text-xs bg-[#F8FAFC] border border-[#CBD5E1] rounded-md text-[#0F172A] focus:bg-white focus:outline-none focus:border-[#1D4ED8] w-72"
              />

              <label className="inline-flex items-center gap-2 text-xs text-[#475569] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={openAccessOnly}
                  onChange={(e) => setOpenAccessOnly(e.target.checked)}
                  className="rounded border-[#CBD5E1] text-[#1D4ED8] focus:ring-[#1D4ED8]"
                />
                {pick('Somente com Open Access PDF', 'Open Access PDF only')}
              </label>
            </div>
          </div>
        </form>

        {fallbackStatus && (
          <div className="px-6 py-2.5 bg-[#EFF6FF] text-xs text-[#1D4ED8] flex items-center gap-2">
            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span>{fallbackStatus}</span>
          </div>
        )}

        {/* Cache & Dot-Separated Provider Status Strip */}
        {response && (
          <div className="px-6 py-3 bg-[#F8FAFC] flex flex-col lg:flex-row lg:items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[#475569]">
              {servedFromCache && (
                <>
                  <span className="inline-flex items-center gap-1 font-medium text-[#15803D]">
                    <Database className="w-3.5 h-3.5" />
                    {pick('Cache local', 'Local cache')}
                  </span>
                  <span aria-hidden="true" className="text-[#CBD5E1] select-none">
                    ·
                  </span>
                </>
              )}
              {response.providerStatuses.map((st, idx) => (
                <React.Fragment key={st.provider}>
                  {idx > 0 && (
                    <span aria-hidden="true" className="text-[#CBD5E1] select-none">
                      ·
                    </span>
                  )}
                  <span className="font-mono tabular-nums">
                    <span className="text-[#0F172A] font-medium">{st.provider}</span>:{' '}
                    {renderProviderStatusValue(st)}
                    {st.retries > 0 && (
                      <span className="text-[#B45309]"> ({st.retries}r)</span>
                    )}
                  </span>
                </React.Fragment>
              ))}
            </div>
            <div className="flex items-center gap-3 shrink-0">
              {cachedAt && (
                <span className="text-[#64748B] font-mono tabular-nums">
                  {new Date(cachedAt).toLocaleTimeString()}
                </span>
              )}
              <button
                type="button"
                disabled={isSearching}
                onClick={() => void executeSearch(true)}
                className="inline-flex items-center gap-1 text-[#1D4ED8] hover:underline font-medium whitespace-nowrap"
              >
                <RefreshCw className={`w-3 h-3 ${isSearching ? 'animate-spin' : ''}`} />
                {pick('Atualizar das APIs', 'Refresh from APIs')}
              </button>
            </div>
          </div>
        )}
      </section>

      {error && (
        <div className="flex items-start gap-2.5 p-4 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B]">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Next-Step Banner once articles exist in project */}
      {existingArticles.length > 0 && onGoToDownloadStep && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-lg bg-[#F0FDF4] border border-[#BBF7D0] text-xs text-[#166534]">
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-[#15803D]" />
            <span>
              {lastAddedCount !== null ? (
                <>
                  <strong className="font-mono tabular-nums">+{lastAddedCount}</strong>{' '}
                  {pick(
                    `artigo${lastAddedCount === 1 ? '' : 's'} adicionado${lastAddedCount === 1 ? '' : 's'} · `,
                    `paper${lastAddedCount === 1 ? '' : 's'} added · `
                  )}
                </>
              ) : null}
              <strong className="font-mono tabular-nums">{existingArticles.length}</strong>{' '}
              {pick(
                'artigos no projeto. A etapa de baixar PDFs e extrair conteúdo já está liberada.',
                'papers in project. The article download and PDF extraction stage is now unlocked.'
              )}
            </span>
          </div>
          <button
            type="button"
            onClick={onGoToDownloadStep}
            className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-white bg-[#15803D] rounded-md hover:bg-[#166534] transition-colors whitespace-nowrap shrink-0"
          >
            {pick('Seguir para 2. Baixar Artigos', 'Continue to 2. Download Articles')}
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Results Table */}
      {response && (
        <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-[#E2E8F0] flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <input
                type="text"
                value={localFilterText}
                onChange={(e) => setLocalFilterText(e.target.value)}
                placeholder={pick(
                  'Refinar resultados sem refazer busca...',
                  'Filter cached results without re-querying...'
                )}
                className="h-8 px-2.5 text-xs bg-[#F8FAFC] border border-[#CBD5E1] rounded-md text-[#0F172A] focus:bg-white focus:outline-none focus:border-[#1D4ED8] w-64"
              />
              <input
                type="number"
                min={0}
                value={localMinCitations}
                onChange={(e) => setLocalMinCitations(e.target.value)}
                placeholder={pick('Min. citações', 'Min. citations')}
                className="h-8 px-2.5 text-xs font-mono tabular-nums bg-[#F8FAFC] border border-[#CBD5E1] rounded-md text-[#0F172A] focus:bg-white focus:outline-none focus:border-[#1D4ED8] w-32"
              />
              <label className="inline-flex items-center gap-1.5 text-xs text-[#475569] cursor-pointer">
                <input
                  type="checkbox"
                  checked={localOaOnly}
                  onChange={(e) => setLocalOaOnly(e.target.checked)}
                  className="rounded border-[#CBD5E1] text-[#1D4ED8]"
                />
                {pick('Com PDF OA', 'Has OA PDF')}
              </label>
              <span className="text-xs font-mono tabular-nums text-[#64748B]">
                {filteredPapers.length} / {response.papers.length}{' '}
                {pick('únicos', 'unique')}
                {typeof response.duplicatesRemoved === 'number' &&
                  response.duplicatesRemoved > 0 && (
                    <span className="text-[#15803D]">
                      {' · '}
                      {response.duplicatesRemoved}{' '}
                      {pick('duplicatas descartadas', 'duplicates discarded')}
                    </span>
                  )}
                {response.papers.length > 0 && (
                  <span className="text-[#334155]">
                    {' · '}
                    {pick('citações', 'citations')}: {papersWithCitationsCount}/
                    {response.papers.length}
                    {typeof response.citationsEnrichedCount === 'number' &&
                      response.citationsEnrichedCount > 0 && (
                        <span className="text-[#1D4ED8]">
                          {' '}
                          (+{response.citationsEnrichedCount}{' '}
                          {pick('validadas', 'enriched')})
                        </span>
                      )}
                  </span>
                )}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={selectedKeys.size === 0}
                onClick={() => handleImportSelected('append')}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                {pick(
                  `Adicionar Selecionados (${selectedKeys.size})`,
                  `Add Selected (${selectedKeys.size})`
                )}
              </button>
              {existingArticles.length > 0 && (
                <button
                  type="button"
                  disabled={selectedKeys.size === 0}
                  onClick={() => handleImportSelected('replace')}
                  className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  {pick('Substituir Fila', 'Replace Queue')}
                </button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-xs font-medium text-[#475569]">
                  <th className="py-2.5 pl-4 pr-2 w-10">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAllVisible}
                      aria-label={pick('Selecionar todos', 'Select all')}
                      className="rounded border-[#CBD5E1] text-[#1D4ED8]"
                    />
                  </th>
                  <th className="py-2.5 px-3">{pick('Artigo e Resumo', 'Paper & Abstract')}</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">{pick('Ano', 'Year')}</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">{pick('Citações', 'Citations')}</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">{pick('Fontes', 'Sources')}</th>
                  <th className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">
                    {pick('Ações', 'Actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] text-xs">
                {filteredPapers.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-[#64748B]">
                      {pick(
                        'Nenhum resultado encontrado para os critérios atuais.',
                        'No papers match the current search and filters.'
                      )}
                    </td>
                  </tr>
                ) : (
                  filteredPapers.map((paper) => {
                    const alreadyAdded = isAlreadyInProject(paper);
                    const safeHref = sanitizeExternalHref(paper.oaPdfUrl || paper.url);
                    return (
                      <tr key={paper.key} className="hover:bg-[#F8FAFC] align-top">
                        <td className="py-3 pl-4 pr-2">
                          <input
                            type="checkbox"
                            checked={selectedKeys.has(paper.key)}
                            onChange={() => togglePaper(paper.key)}
                            className="mt-0.5 rounded border-[#CBD5E1] text-[#1D4ED8]"
                          />
                        </td>
                        <td className="py-3 px-3 max-w-2xl">
                          <div className="flex items-start gap-2">
                            <p className="font-medium text-sm text-[#0F172A] leading-snug">
                              {paper.title}
                            </p>
                            {alreadyAdded && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#15803D] shrink-0">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                {pick('No projeto', 'In project')}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-[#64748B]">
                            {[paper.authors, paper.venue, paper.doi ? `DOI: ${paper.doi}` : '']
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                          {paper.abstract && (
                            <p className="mt-1.5 text-xs text-[#475569] line-clamp-2 leading-relaxed">
                              {paper.abstract}
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-3 font-mono tabular-nums text-[#334155] whitespace-nowrap">
                          {paper.publishedDate || paper.year || '—'}
                        </td>
                        <td className="py-3 px-3 font-mono tabular-nums text-[#0F172A] whitespace-nowrap">
                          {typeof paper.citationCount === 'number' ? paper.citationCount : '—'}
                        </td>
                        <td className="py-3 px-3 text-[#475569] whitespace-nowrap">
                          <span className="font-mono text-[11px]">
                            {paper.providers.join(' · ')}
                          </span>
                          {paper.oaPdfUrl && (
                            <span className="block text-[11px] text-[#15803D] font-medium">
                              OA PDF
                            </span>
                          )}
                        </td>
                        <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleOpenSnowball(paper, 'citations')}
                              title={pick(
                                'Snowballing: artigos que citam ou são referenciados por este estudo',
                                'Snowballing: forward citations & backward references'
                              )}
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs text-[#475569] border border-[#CBD5E1] rounded hover:bg-white hover:text-[#1D4ED8]"
                            >
                              <GitBranch className="w-3 h-3" />
                              Snowball
                            </button>
                            {safeHref && (
                              <a
                                href={safeHref}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="p-1.5 text-[#475569] border border-[#CBD5E1] rounded hover:bg-white hover:text-[#1D4ED8]"
                                title={pick('Abrir artigo', 'Open paper')}
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Provider Authentication & Official API Key Portal Modal */}
      {authModalProvider && activeGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="provider-auth-modal-title"
        >
          <div className="bg-white border border-[#E2E8F0] rounded-lg max-w-xl w-full overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E2E8F0] flex items-start justify-between gap-3">
              <div>
                <h3
                  id="provider-auth-modal-title"
                  className="text-base font-semibold text-[#0F172A]"
                >
                  {pick('Autenticação de Agregadores', 'Aggregator Authentication')}
                </h3>
                <p className="text-xs text-[#64748B] mt-0.5">
                  {pick(
                    'Agregadores com exigência de API key só ficam ativos após a chave ser configurada no servidor.',
                    'Aggregators requiring an API key remain locked until their key is configured on the server.'
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAuthModalProvider(null)}
                aria-label={pick('Fechar', 'Close')}
                className="p-1.5 text-[#64748B] hover:text-[#0F172A] rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Provider Selector Tabs */}
            <div className="px-6 py-3 bg-[#F8FAFC] border-b border-[#E2E8F0] flex flex-wrap items-center gap-1.5">
              {(['semantic_scholar', 'core', 'openalex'] as AuthModalProviderId[]).map((pid) => {
                const guide = AUTH_PROVIDER_GUIDES[pid];
                const ready = authStatus[pid];
                const isSelected = authModalProvider === pid;
                return (
                  <button
                    key={pid}
                    type="button"
                    onClick={() => {
                      setAuthCheckFeedback(null);
                      setAuthModalProvider(pid);
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      isSelected
                        ? 'bg-white text-[#0F172A] border border-[#CBD5E1]'
                        : 'text-[#475569] hover:text-[#0F172A] border border-transparent'
                    }`}
                  >
                    {ready ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#15803D]" />
                    ) : (
                      <Lock className="w-3.5 h-3.5 text-[#B45309]" />
                    )}
                    <span>{guide.name}</span>
                  </button>
                );
              })}
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-[#0F172A]">{activeGuide.name}</span>
                <span
                  className={`font-medium ${
                    activeGuideConfigured ? 'text-[#15803D]' : 'text-[#B45309]'
                  }`}
                >
                  {activeGuideConfigured
                    ? pick('Chave configurada no servidor', 'Key configured on server')
                    : activeGuide.required
                    ? pick('Bloqueado · Chave obrigatória', 'Locked · Key required')
                    : pick('Opcional · Ativo via navegador', 'Optional · Active via browser')}
                </span>
              </div>

              <p className="text-[#475569] leading-relaxed">
                {pick(activeGuide.whyPt, activeGuide.whyEn)}
              </p>

              {/* Step 1: Direct redirect link to provider's official API key portal */}
              <div className="p-4 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] space-y-2.5">
                <p className="font-medium text-[#0F172A]">
                  {pick('1. Gere sua chave gratuita no site oficial', '1. Request your free key on the official site')}
                </p>
                <a
                  href={activeGuide.portalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] transition-colors whitespace-nowrap"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  {pick(activeGuide.portalCtaPt, activeGuide.portalCtaEn)}
                </a>
                <p className="text-[11px] font-mono text-[#64748B] break-all">
                  {activeGuide.portalUrl}
                </p>
              </div>

              {/* Step 2: Secure server-side secret configuration */}
              <div className="p-4 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] space-y-2">
                <p className="font-medium text-[#0F172A]">
                  {pick(
                    '2. Adicione a chave nas variáveis do servidor (Settings → Secrets ou .env)',
                    '2. Add the key to server environment variables (Settings → Secrets or .env)'
                  )}
                </p>
                <div className="flex items-center justify-between gap-2 px-3 py-2 bg-white border border-[#CBD5E1] rounded">
                  <code className="font-mono text-xs text-[#0F172A]">{activeGuide.envVar}</code>
                  <button
                    type="button"
                    onClick={() => handleCopyEnvVar(activeGuide.envVar)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:underline whitespace-nowrap"
                  >
                    {copiedEnvVar === activeGuide.envVar ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#15803D]" />
                        {pick('Copiado', 'Copied')}
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        {pick('Copiar nome', 'Copy name')}
                      </>
                    )}
                  </button>
                </div>
                <p className="text-[11px] text-[#64748B] leading-relaxed">
                  {pick(
                    'Por segurança, chaves privadas nunca são digitadas nem salvas no navegador; o backend envia a credencial diretamente nas requisições.',
                    'For security, private API keys are never entered or saved in the browser; the backend sends the credential directly on server requests.'
                  )}
                </p>
              </div>

              {authCheckFeedback && (
                <div
                  className={`p-3 rounded-md border text-xs ${
                    authCheckFeedback.type === 'ok'
                      ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#166534]'
                      : authCheckFeedback.type === 'error'
                      ? 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
                      : 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
                  }`}
                >
                  {authCheckFeedback.text}
                </div>
              )}
            </div>

            <div className="px-6 py-3.5 bg-[#F8FAFC] border-t border-[#E2E8F0] flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={checkingAuth}
                onClick={() => void verifyProviderConnection(authModalProvider)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checkingAuth ? 'animate-spin' : ''}`} />
                {checkingAuth
                  ? pick('Validando na API...', 'Validating with API...')
                  : pick('Verificar Conexão', 'Verify Connection')}
              </button>
              <button
                type="button"
                onClick={() => setAuthModalProvider(null)}
                className="px-3.5 py-2 text-xs font-medium text-[#475569] hover:text-[#0F172A] whitespace-nowrap"
              >
                {pick('Fechar', 'Close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Snowballing Modal */}
      {snowballTarget && (() => {
        const seedLink = resolvePaperExternalHref(snowballTarget);
        const selectedSnowballCount = snowballResults.filter(
          (p) => snowballSelectedKeys.has(p.key) && !isAlreadyInProject(p)
        ).length;
        const sourceListLabel =
          snowballProvidersUsed.length > 0
            ? snowballProvidersUsed.map(formatSnowballSourceLabel).filter(Boolean).join(' · ')
            : `Crossref · OpenAlex · OpenCitations${
                authStatus.semantic_scholar ? ' · Semantic Scholar' : ''
              }`;

        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/40 p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="snowball-modal-title"
          >
            <div className="bg-white border border-[#E2E8F0] rounded-lg max-w-4xl w-full max-h-[86vh] flex flex-col overflow-hidden">
              {/* Header */}
              <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-start justify-between gap-3 shrink-0">
                <div className="min-w-0">
                  <p className="text-xs font-mono text-[#1D4ED8] truncate">
                    Snowballing · {sourceListLabel}
                  </p>
                  <div className="mt-1 flex items-start gap-2">
                    <h3
                      id="snowball-modal-title"
                      className="text-sm font-semibold text-[#0F172A] leading-snug line-clamp-2"
                    >
                      {snowballTarget.title}
                    </h3>
                    <a
                      href={seedLink.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={
                        seedLink.isScholarFallback
                          ? pick('Buscar artigo-semente no Google Scholar', 'Search seed paper on Google Scholar')
                          : pick('Abrir artigo-semente em nova aba', 'Open seed paper in new tab')
                      }
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:underline whitespace-nowrap shrink-0 mt-0.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      {pick('Abrir artigo', 'Open paper')}
                    </a>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSnowballTarget(null)}
                  aria-label={pick('Fechar modal de snowballing', 'Close snowballing modal')}
                  className="p-1.5 text-[#64748B] hover:text-[#0F172A] rounded shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Direction Tabs & Batch Controls */}
              <div className="px-5 py-3 bg-[#F8FAFC] border-b border-[#E2E8F0] space-y-2.5 shrink-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1 rounded-md bg-[#E2E8F0]/70 p-0.5">
                    <button
                      type="button"
                      onClick={() => void handleOpenSnowball(snowballTarget, 'citations')}
                      className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                        snowballDir === 'citations'
                          ? 'bg-white text-[#0F172A]'
                          : 'text-[#475569] hover:text-[#0F172A]'
                      }`}
                    >
                      {pick('Forward (Quem cita)', 'Forward (Citing Papers)')}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleOpenSnowball(snowballTarget, 'references')}
                      className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                        snowballDir === 'references'
                          ? 'bg-white text-[#0F172A]'
                          : 'text-[#475569] hover:text-[#0F172A]'
                      }`}
                    >
                      {pick('Backward (Referências)', 'Backward (References)')}
                    </button>
                  </div>

                  <span className="text-xs font-mono tabular-nums text-[#64748B]">
                    {filteredSnowballResults.length} / {snowballResults.length}{' '}
                    {pick('encontrados', 'found')}
                  </span>
                </div>

                {!snowballLoading && snowballResults.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#E2E8F0]">
                    <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[220px]">
                      <label className="inline-flex items-center gap-1.5 text-xs text-[#334155] cursor-pointer select-none whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={allSelectableSnowballChecked}
                          disabled={selectableSnowballVisible.length === 0}
                          onChange={toggleSnowballSelectAll}
                          className="rounded border-[#CBD5E1] text-[#1D4ED8]"
                        />
                        {pick('Selecionar todos', 'Select all')}
                      </label>
                      <input
                        type="text"
                        value={snowballFilterText}
                        onChange={(e) => setSnowballFilterText(e.target.value)}
                        placeholder={pick(
                          'Filtrar por título, autor, venue ou DOI...',
                          'Filter by title, author, venue, or DOI...'
                        )}
                        className="h-8 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8] flex-1 min-w-[180px] max-w-sm"
                      />
                    </div>

                    <button
                      type="button"
                      disabled={selectedSnowballCount === 0}
                      onClick={handleImportSelectedSnowball}
                      className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      {pick(
                        `Adicionar Selecionados (${selectedSnowballCount})`,
                        `Add Selected (${selectedSnowballCount})`
                      )}
                    </button>
                  </div>
                )}
              </div>

              {/* Scrollable Results List */}
              <div className="flex-1 overflow-y-auto divide-y divide-[#E2E8F0]">
                {snowballLoading ? (
                  <div className="p-10 text-center space-y-2">
                    <RefreshCw className="w-4 h-4 text-[#1D4ED8] animate-spin mx-auto" />
                    <p className="text-xs text-[#475569]">
                      {snowballProgress ||
                        pick('Consultando grafo de citações...', 'Querying citation graph...')}
                    </p>
                  </div>
                ) : snowballError ? (
                  <div className="p-6 text-xs text-[#991B1B]">{snowballError}</div>
                ) : filteredSnowballResults.length === 0 ? (
                  <div className="p-8 text-center text-xs text-[#64748B] space-y-1">
                    <p className="font-medium text-[#334155]">
                      {snowballResults.length > 0
                        ? pick(
                            'Nenhum item corresponde ao filtro digitado.',
                            'No items match the current filter.'
                          )
                        : snowballDir === 'citations'
                        ? pick(
                            'Nenhuma citação encontrada para este artigo até o momento.',
                            'No citing papers found for this article yet.'
                          )
                        : pick(
                            'Nenhuma referência registrada encontrada nas bases abertas para este artigo.',
                            'No indexed references found across open sources for this article.'
                          )}
                    </p>
                    {snowballResults.length === 0 && (
                      <p className="text-[11px] text-[#64748B]">
                        {snowballDir === 'citations'
                          ? pick(
                              'Artigos publicados recentemente costumam levar algumas semanas para acumular citações no OpenAlex e OpenCitations.',
                              'Recently published articles typically take time before citations appear in OpenAlex and OpenCitations.'
                            )
                          : pick(
                              'Algumas editoras ou preprints não disponibilizam a lista de referências em metadados abertos.',
                              'Some publishers or preprints do not deposit open reference lists in Crossref or OpenAlex.'
                            )}
                      </p>
                    )}
                  </div>
                ) : (
                  filteredSnowballResults.map((p) => {
                    const inProj = isAlreadyInProject(p);
                    const isChecked = snowballSelectedKeys.has(p.key);
                    const linkInfo = resolvePaperExternalHref(p);
                    const sourceLabel = formatSnowballSourceLabel(p.snowballSource);

                    return (
                      <div
                        key={p.key}
                        className="px-5 py-3 flex items-start justify-between gap-3 hover:bg-[#F8FAFC]"
                      >
                        <div className="flex items-start gap-2.5 min-w-0 flex-1">
                          <input
                            type="checkbox"
                            checked={inProj ? false : isChecked}
                            disabled={inProj}
                            onChange={() => toggleSnowballPaper(p.key)}
                            aria-label={pick(`Selecionar ${p.title}`, `Select ${p.title}`)}
                            className="mt-1 rounded border-[#CBD5E1] text-[#1D4ED8] shrink-0 disabled:opacity-40"
                          />
                          <div className="min-w-0 flex-1">
                            <a
                              href={linkInfo.href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-xs font-medium text-[#0F172A] hover:text-[#1D4ED8] hover:underline leading-snug block"
                            >
                              {p.title}
                            </a>
                            <p className="mt-1 text-[11px] text-[#64748B] flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                              {p.authors && <span>{p.authors}</span>}
                              {p.year && (
                                <>
                                  {p.authors && <span aria-hidden="true">·</span>}
                                  <span className="font-mono tabular-nums">{p.year}</span>
                                </>
                              )}
                              {p.venue && (
                                <>
                                  {(p.authors || p.year) && <span aria-hidden="true">·</span>}
                                  <span>{p.venue}</span>
                                </>
                              )}
                              {typeof p.citationCount === 'number' && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono tabular-nums text-[#334155]">
                                    {p.citationCount} {pick('citações', 'cites')}
                                  </span>
                                </>
                              )}
                              {p.doi ? (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono text-[#475569]">DOI: {p.doi}</span>
                                </>
                              ) : (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-medium text-[#B45309]">
                                    {pick('Sem DOI', 'No DOI')}
                                  </span>
                                </>
                              )}
                              {linkInfo.isOaPdf && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-medium text-[#15803D]">OA PDF</span>
                                </>
                              )}
                              {sourceLabel && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono text-[#64748B]">{sourceLabel}</span>
                                </>
                              )}
                            </p>
                          </div>
                        </div>

                        <div className="inline-flex items-center gap-1.5 shrink-0">
                          <a
                            href={linkInfo.href}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={
                              linkInfo.isOaPdf
                                ? pick('Abrir PDF Open Access', 'Open Open Access PDF')
                                : linkInfo.isScholarFallback
                                ? pick(
                                    'Buscar artigo no Google Scholar (referência sem DOI)',
                                    'Search paper on Google Scholar (no DOI)'
                                  )
                                : pick('Abrir artigo na fonte (DOI/URL)', 'Open paper at source (DOI/URL)')
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-[#475569] bg-white border border-[#CBD5E1] rounded hover:text-[#1D4ED8] hover:border-[#93C5FD] whitespace-nowrap"
                          >
                            <ExternalLink className="w-3 h-3" />
                            {linkInfo.isScholarFallback
                              ? 'Scholar'
                              : linkInfo.isOaPdf
                              ? 'PDF'
                              : pick('Abrir', 'Open')}
                          </a>
                          <button
                            type="button"
                            disabled={inProj}
                            onClick={() =>
                              onAddDiscoveredPapers(
                                [p],
                                'append',
                                `Snowball (${snowballDir}) · ${snowballTarget.title.slice(0, 40)}`
                              )
                            }
                            className="px-2.5 py-1 text-xs font-medium text-[#1D4ED8] bg-[#EFF6FF] border border-[#BFDBFE] rounded hover:bg-[#DBEAFE] disabled:opacity-50 whitespace-nowrap"
                          >
                            {inProj ? pick('No projeto', 'Added') : pick('+ Adicionar', '+ Add')}
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
