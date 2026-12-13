import {
  DEFAULT_SCORING_WEIGHTS,
  DEFAULT_VALIDATION_FIELDS,
  LEGACY_PT_DEFAULT_Q1_TEXT,
  LEGACY_PT_DEFAULT_Q2_TEXT,
  createDefaultCoherenceCriteria,
  createDefaultGeneralQuestions,
  createDefaultGeneralViews,
  createDefaultValidationQuestions,
} from '../data/validationDefaults';
import type {
  AcademicSearchParams,
  AcademicSearchResponse,
  CachedSearchEntry,
  LocalSnapshotRecord,
  ProjectTemplateKind,
  RawArticleRecord,
  ResearchProject,
  ResearchWorkspaceState,
} from '../types';

const DB_NAME = 'papyr_research_db_v1';
const LEGACY_DB_NAME = 'sinteze_research_db_v1';
const DB_VERSION = 2;
const STORE_PROJECTS = 'projects';
const STORE_SEARCH_CACHE = 'searchCache';
const STORE_SNAPSHOTS = 'snapshots';
const STORE_APP_META = 'appMeta';
const STORE_RAW_ARTICLES = 'rawArticles';

const LEGACY_LOCALSTORAGE_KEY = 'sinteze_sdlc_workspace_v1';

export interface DbStorageStats {
  projectCount: number;
  totalArticles: number;
  searchCacheEntries: number;
  searchCacheBytes: number;
  snapshotCount: number;
  estimatedUsageBytes?: number;
  estimatedQuotaBytes?: number;
}

export interface FullBackupEnvelope {
  schemaVersion: 2;
  exportedAt: string;
  activeProjectId: string;
  projects: ResearchProject[];
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_SEARCH_CACHE)) {
        db.createObjectStore(STORE_SEARCH_CACHE, { keyPath: 'cacheKey' });
      }
      if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
        db.createObjectStore(STORE_SNAPSHOTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_APP_META)) {
        db.createObjectStore(STORE_APP_META, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_RAW_ARTICLES)) {
        const rawStore = db.createObjectStore(STORE_RAW_ARTICLES, { keyPath: 'key' });
        rawStore.createIndex('byProjectId', 'projectId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Failed to open IndexedDB database.'));
    };
  });
  return dbPromise;
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed.'));
  });
}

export function isStructuredTetradTemplate(kind?: ProjectTemplateKind | string): boolean {
  return kind === 'structured_tetrad' || kind === 'amalfitano_sdlc';
}

export function createResearchProject(input: {
  id?: string;
  name: string;
  description?: string;
  researchTopic?: string;
  researchObjective?: string;
  templateKind: ProjectTemplateKind;
}): ResearchProject {
  const now = new Date().toISOString();
  const normalizedTemplate: ProjectTemplateKind = isStructuredTetradTemplate(input.templateKind)
    ? 'structured_tetrad'
    : 'general';
  const isStructured = normalizedTemplate === 'structured_tetrad';

  return {
    id: input.id || `proj-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name:
      input.name.trim() ||
      (isStructured ? 'Síntese Estruturada — Novo Estudo' : 'Novo Projeto de Pesquisa'),
    description:
      input.description?.trim() ||
      (isStructured
        ? 'Domain-agnostic structured synthesis workspace combining McLuhan Tetrad quadrants and a synthesized points table.'
        : 'Domain-agnostic systematic literature synthesis workspace with scientific coherence auditing and customizable synthesis views.'),
    researchTopic: input.researchTopic?.trim() || '',
    researchObjective: input.researchObjective?.trim() || '',
    templateKind: normalizedTemplate,
    createdAt: now,
    updatedAt: now,
    sourceLabel: 'Nenhuma fonte carregada',
    selectedModel: 'gemini-4-hydrogen',
    allowModelFallback: true,
    batchConcurrency: 2,
    articles: [],
    tetrad: [],
    augmentationTable: [],
    validationQuestions: createDefaultGeneralQuestions(),
    validationDefaultFields: [...DEFAULT_VALIDATION_FIELDS],
    validationAutoScrape: true,
    baseDocuments: [],
    coherenceCriteria: createDefaultCoherenceCriteria(),
    scoringWeights: { ...DEFAULT_SCORING_WEIGHTS },
    customViews: createDefaultGeneralViews(),
  };
}

function normalizeLegacyQuestions(
  rawQuestions?: ResearchWorkspaceState['validationQuestions']
) {
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    return createDefaultValidationQuestions();
  }
  const defaults = createDefaultValidationQuestions();
  return rawQuestions.map((q) => {
    if (q.id === 'q-default-1' && q.text.trim() === LEGACY_PT_DEFAULT_Q1_TEXT) {
      return { ...q, text: defaults[0].text, criteria: defaults[0].criteria };
    }
    if (q.id === 'q-default-2' && q.text.trim() === LEGACY_PT_DEFAULT_Q2_TEXT) {
      return { ...q, text: defaults[1].text, criteria: defaults[1].criteria };
    }
    return q;
  });
}

function hydrateProjectDefaults(raw: Partial<ResearchProject>): ResearchProject {
  const templateKind: ProjectTemplateKind = isStructuredTetradTemplate(raw.templateKind)
    ? 'structured_tetrad'
    : 'general';
  const base = createResearchProject({
    id: raw.id,
    name:
      raw.name ||
      (templateKind === 'structured_tetrad'
        ? 'Síntese Estruturada — Estudo'
        : 'Research Project'),
    description: raw.description,
    researchTopic: raw.researchTopic,
    researchObjective: raw.researchObjective,
    templateKind,
  });

  const rawModel = (raw as { selectedModel?: string }).selectedModel;
  const normalizedSelectedModel: ResearchProject['selectedModel'] =
    rawModel === 'gemini-3.1-flash-lite'
      ? 'gemini-3.5-flash-lite'
      : rawModel === 'gemini-4-neon' ||
        rawModel === 'gemini-4-hydrogen' ||
        rawModel === 'gemini-4-argon' ||
        rawModel === 'gemini-3.5-flash-lite' ||
        rawModel === 'gemini-flash-latest' ||
        rawModel === 'gemini-flash-lite-latest'
        ? rawModel
        : 'gemini-4-hydrogen';

  return {
    ...base,
    ...raw,
    selectedModel: normalizedSelectedModel,
    templateKind,
    articles: Array.isArray(raw.articles) ? raw.articles : [],
    tetrad: Array.isArray(raw.tetrad) ? raw.tetrad : [],
    augmentationTable: Array.isArray(raw.augmentationTable) ? raw.augmentationTable : [],
    validationQuestions:
      Array.isArray(raw.validationQuestions) && raw.validationQuestions.length > 0
        ? normalizeLegacyQuestions(raw.validationQuestions)
        : base.validationQuestions,
    validationDefaultFields: Array.isArray(raw.validationDefaultFields)
      ? raw.validationDefaultFields
      : base.validationDefaultFields,
    baseDocuments: Array.isArray(raw.baseDocuments) ? raw.baseDocuments : [],
    coherenceCriteria:
      Array.isArray(raw.coherenceCriteria) && raw.coherenceCriteria.length > 0
        ? raw.coherenceCriteria
        : base.coherenceCriteria,
    scoringWeights: raw.scoringWeights
      ? {
        questionsWeight: Number(raw.scoringWeights.questionsWeight ?? 40),
        coherenceWeight: Number(raw.scoringWeights.coherenceWeight ?? 40),
        citationsWeight: Number(raw.scoringWeights.citationsWeight ?? 20),
      }
      : base.scoringWeights,
    customViews:
      Array.isArray(raw.customViews) && raw.customViews.length > 0
        ? raw.customViews
        : base.customViews,
    updatedAt: raw.updatedAt || new Date().toISOString(),
  };
}

export async function loadAllProjects(): Promise<{
  projects: ResearchProject[];
  activeProjectId: string;
}> {
  // Purge legacy localStorage and legacy IndexedDB database from earlier development/testing sessions
  try {
    localStorage.removeItem(LEGACY_LOCALSTORAGE_KEY);
    if (typeof indexedDB !== 'undefined') {
      indexedDB.deleteDatabase(LEGACY_DB_NAME);
    }
  } catch {
    // Ignore storage cleanup errors in restricted environments
  }

  const db = await openDb();
  const tx = db.transaction([STORE_PROJECTS, STORE_APP_META], 'readonly');
  const rawProjects = (await idbRequest(
    tx.objectStore(STORE_PROJECTS).getAll()
  )) as ResearchProject[];
  const activeMeta = (await idbRequest(
    tx.objectStore(STORE_APP_META).get('activeProjectId')
  )) as { key: string; value: string } | undefined;

  // Remove any empty auto-generated default project from earlier builds so onboarding starts clean
  const userProjects = rawProjects.filter(
    (p) => !(p.id === 'proj-general-research' && (!Array.isArray(p.articles) || p.articles.length === 0))
  );
  if (userProjects.length !== rawProjects.length) {
    try {
      const cleanupTx = db.transaction(STORE_PROJECTS, 'readwrite');
      cleanupTx.objectStore(STORE_PROJECTS).delete('proj-general-research');
    } catch {
      // Ignore cleanup errors
    }
  }

  if (userProjects.length > 0) {
    const hydrated = userProjects
      .map((p) => hydrateProjectDefaults(p))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const activeId =
      activeMeta?.value && hydrated.some((p) => p.id === activeMeta.value)
        ? activeMeta.value
        : hydrated[0].id;
    return { projects: hydrated, activeProjectId: activeId };
  }

  // Do not auto-create a project: let the user unlock Gemini and create their first project explicitly
  return { projects: [], activeProjectId: '' };
}

export async function saveProject(project: ResearchProject): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_PROJECTS, 'readwrite');
  const updated: ResearchProject = {
    ...project,
    updatedAt: new Date().toISOString(),
  };
  tx.objectStore(STORE_PROJECTS).put(updated);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteProjectById(projectId: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([STORE_PROJECTS, STORE_RAW_ARTICLES], 'readwrite');
  tx.objectStore(STORE_PROJECTS).delete(projectId);
  const rawStore = tx.objectStore(STORE_RAW_ARTICLES);
  const idx = rawStore.index('byProjectId');
  const keys = (await idbRequest(idx.getAllKeys(projectId))) as IDBValidKey[];
  for (const k of keys) {
    rawStore.delete(k);
  }
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ============================================================================
// Raw Articles Store (Original PDF Blobs + 100% Full Raw Text, separate from JSON)
// ============================================================================

export function makeRawArticleKey(projectId: string, articleId: string): string {
  return `${projectId}::${articleId}`;
}

export async function saveRawArticle(record: RawArticleRecord): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_RAW_ARTICLES, 'readwrite');
  tx.objectStore(STORE_RAW_ARTICLES).put(record);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getRawArticle(
  projectId: string,
  articleId: string
): Promise<RawArticleRecord | null> {
  const db = await openDb();
  const tx = db.transaction(STORE_RAW_ARTICLES, 'readonly');
  const rec = (await idbRequest(
    tx.objectStore(STORE_RAW_ARTICLES).get(makeRawArticleKey(projectId, articleId))
  )) as RawArticleRecord | undefined;
  return rec || null;
}

export async function getRawArticlesForProject(
  projectId: string
): Promise<RawArticleRecord[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_RAW_ARTICLES, 'readonly');
  const idx = tx.objectStore(STORE_RAW_ARTICLES).index('byProjectId');
  const rows = (await idbRequest(idx.getAll(projectId))) as RawArticleRecord[];
  return rows || [];
}

export async function deleteRawArticlesForProject(projectId: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_RAW_ARTICLES, 'readwrite');
  const rawStore = tx.objectStore(STORE_RAW_ARTICLES);
  const idx = rawStore.index('byProjectId');
  const keys = (await idbRequest(idx.getAllKeys(projectId))) as IDBValidKey[];
  for (const k of keys) {
    rawStore.delete(k);
  }
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveActiveProjectId(projectId: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_APP_META, 'readwrite');
  tx.objectStore(STORE_APP_META).put({ key: 'activeProjectId', value: projectId });
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAppMetaValue<T = unknown>(key: string): Promise<T | null> {
  const db = await openDb();
  const tx = db.transaction(STORE_APP_META, 'readonly');
  const rec = (await idbRequest(tx.objectStore(STORE_APP_META).get(key))) as
    | { key: string; value: T }
    | undefined;
  return rec ? rec.value : null;
}

export async function setAppMetaValue(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_APP_META, 'readwrite');
  tx.objectStore(STORE_APP_META).put({ key, value });
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteAppMetaValue(key: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_APP_META, 'readwrite');
  tx.objectStore(STORE_APP_META).delete(key);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function replaceAllProjectsFromRestore(
  projects: ResearchProject[],
  activeProjectId: string
): Promise<{ projects: ResearchProject[]; activeProjectId: string }> {
  const hydrated = projects.map((p) => hydrateProjectDefaults(p));
  if (hydrated.length === 0) {
    throw new Error('The backup archive contains no valid projects.');
  }
  const safeActiveId = hydrated.some((p) => p.id === activeProjectId)
    ? activeProjectId
    : hydrated[0].id;

  const db = await openDb();
  const tx = db.transaction([STORE_PROJECTS, STORE_APP_META], 'readwrite');
  const projStore = tx.objectStore(STORE_PROJECTS);
  projStore.clear();
  for (const p of hydrated) {
    projStore.put(p);
  }
  tx.objectStore(STORE_APP_META).put({ key: 'activeProjectId', value: safeActiveId });

  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  return { projects: hydrated, activeProjectId: safeActiveId };
}

// ============================================================================
// Local Search Cache (IndexedDB) — avoids re-hitting OpenAlex/Crossref/S2/DBLP/arXiv
// ============================================================================
export function computeSearchCacheKey(params: AcademicSearchParams): string {
  const canonical = {
    q: params.query.trim().toLowerCase().replace(/\s+/g, ' '),
    p: [...params.providers].sort(),
    pub: params.publisher,
    y1: params.yearFrom || null,
    y2: params.yearTo || null,
    v: (params.venue || '').trim().toLowerCase(),
    oa: Boolean(params.openAccessOnly),
    s: params.sortBy,
    m: params.maxPerProvider || 50,
    mt: params.maxTotalPapers || 250,
  };
  return JSON.stringify(canonical);
}

export async function getCachedSearch(
  params: AcademicSearchParams
): Promise<CachedSearchEntry | null> {
  try {
    const db = await openDb();
    const key = computeSearchCacheKey(params);
    const tx = db.transaction(STORE_SEARCH_CACHE, 'readonly');
    const entry = (await idbRequest(
      tx.objectStore(STORE_SEARCH_CACHE).get(key)
    )) as CachedSearchEntry | undefined;
    return entry || null;
  } catch {
    return null;
  }
}

export async function saveCachedSearch(
  params: AcademicSearchParams,
  response: AcademicSearchResponse
): Promise<CachedSearchEntry> {
  const cacheKey = computeSearchCacheKey(params);
  const serialized = JSON.stringify(response);
  const entry: CachedSearchEntry = {
    cacheKey,
    params,
    response,
    savedAt: new Date().toISOString(),
    sizeBytes: new Blob([serialized]).size,
  };
  const db = await openDb();
  const tx = db.transaction(STORE_SEARCH_CACHE, 'readwrite');
  tx.objectStore(STORE_SEARCH_CACHE).put(entry);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return entry;
}

export async function clearSearchCache(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_SEARCH_CACHE, 'readwrite');
  tx.objectStore(STORE_SEARCH_CACHE).clear();
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ============================================================================
// Gzip Compression / Decompression (Native browser CompressionStream)
// ============================================================================
export async function gzipCompressJson(data: unknown): Promise<Uint8Array> {
  const jsonText = JSON.stringify(data);
  const rawBytes = new TextEncoder().encode(jsonText);

  if (typeof CompressionStream === 'undefined') {
    return rawBytes;
  }

  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  await writer.write(rawBytes);
  await writer.close();

  const compressedBuf = await new Response(cs.readable).arrayBuffer();
  return new Uint8Array(compressedBuf);
}

export async function gzipDecompressJson<T = unknown>(bytes: Uint8Array): Promise<T> {
  // Detect gzip magic bytes (0x1f 0x8b)
  const isGzip = bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (!isGzip) {
    const text = new TextDecoder().decode(bytes);
    return JSON.parse(text) as T;
  }

  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser does not support native gzip DecompressionStream.');
  }

  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  await writer.write(copy);
  await writer.close();

  const decompressedText = await new Response(ds.readable).text();
  return JSON.parse(decompressedText) as T;
}

export async function buildCompressedWorkspaceBackup(
  projects: ResearchProject[],
  activeProjectId: string
): Promise<{ bytes: Uint8Array; rawBytes: number; compressedBytes: number; filename: string }> {
  const envelope: FullBackupEnvelope = {
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    activeProjectId,
    projects,
  };
  const rawJson = JSON.stringify(envelope);
  const rawBytes = new TextEncoder().encode(rawJson).byteLength;
  const bytes = await gzipCompressJson(envelope);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return {
    bytes,
    rawBytes,
    compressedBytes: bytes.byteLength,
    filename: `papyr-backup-${stamp}.papyr.json.gz`,
  };
}

export async function parseCompressedWorkspaceBackup(
  bytes: Uint8Array
): Promise<FullBackupEnvelope> {
  const parsed = await gzipDecompressJson<Partial<FullBackupEnvelope>>(bytes);
  if (!parsed || !Array.isArray(parsed.projects) || parsed.projects.length === 0) {
    throw new Error('Invalid Papyr backup file: missing projects list.');
  }
  return {
    schemaVersion: 2,
    exportedAt: parsed.exportedAt || new Date().toISOString(),
    activeProjectId: parsed.activeProjectId || parsed.projects[0].id,
    projects: parsed.projects.map((p) => hydrateProjectDefaults(p)),
  };
}

// ============================================================================
// Local Compressed Snapshots + DB Stats
// ============================================================================
export async function saveLocalSnapshot(
  label: string,
  projects: ResearchProject[],
  activeProjectId: string
): Promise<LocalSnapshotRecord> {
  const { bytes, compressedBytes } = await buildCompressedWorkspaceBackup(
    projects,
    activeProjectId
  );
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);

  const record: LocalSnapshotRecord = {
    id: `snap-${Date.now()}`,
    label: label.trim() || `Snapshot ${new Date().toLocaleString()}`,
    createdAt: new Date().toISOString(),
    projectCount: projects.length,
    articleCount: projects.reduce((sum, p) => sum + p.articles.length, 0),
    compressedBytes,
    payloadGzip: buf,
  };

  const db = await openDb();
  const tx = db.transaction(STORE_SNAPSHOTS, 'readwrite');
  tx.objectStore(STORE_SNAPSHOTS).put(record);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return record;
}

export async function listLocalSnapshots(): Promise<LocalSnapshotRecord[]> {
  const db = await openDb();
  const tx = db.transaction(STORE_SNAPSHOTS, 'readonly');
  const all = (await idbRequest(
    tx.objectStore(STORE_SNAPSHOTS).getAll()
  )) as LocalSnapshotRecord[];
  return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function deleteLocalSnapshot(snapshotId: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORE_SNAPSHOTS, 'readwrite');
  tx.objectStore(STORE_SNAPSHOTS).delete(snapshotId);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getDbStorageStats(): Promise<DbStorageStats> {
  const db = await openDb();
  const tx = db.transaction([STORE_PROJECTS, STORE_SEARCH_CACHE, STORE_SNAPSHOTS], 'readonly');
  const [projects, cacheEntries, snapshots] = await Promise.all([
    idbRequest(tx.objectStore(STORE_PROJECTS).getAll()) as Promise<ResearchProject[]>,
    idbRequest(tx.objectStore(STORE_SEARCH_CACHE).getAll()) as Promise<CachedSearchEntry[]>,
    idbRequest(tx.objectStore(STORE_SNAPSHOTS).getAll()) as Promise<LocalSnapshotRecord[]>,
  ]);

  let estimatedUsageBytes: number | undefined;
  let estimatedQuotaBytes: number | undefined;
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      estimatedUsageBytes = est.usage;
      estimatedQuotaBytes = est.quota;
    } catch {
      // Ignore storage estimate errors
    }
  }

  return {
    projectCount: projects.length,
    totalArticles: projects.reduce((sum, p) => sum + (p.articles?.length || 0), 0),
    searchCacheEntries: cacheEntries.length,
    searchCacheBytes: cacheEntries.reduce((sum, e) => sum + (e.sizeBytes || 0), 0),
    snapshotCount: snapshots.length,
    estimatedUsageBytes,
    estimatedQuotaBytes,
  };
}