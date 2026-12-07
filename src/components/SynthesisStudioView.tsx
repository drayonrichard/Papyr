import React, { useMemo, useRef, useState } from 'react';
import {
  FileUp,
  Plus,
  Trash2,
  Sparkles,
  Table2,
  LayoutGrid,
  Check,
  RotateCcw,
  Edit3,
  BookOpen,
  AlertCircle,
  CheckCircle2,
  X,
  RefreshCw,
  HelpCircle,
} from 'lucide-react';
import type {
  ArticleRecord,
  BaseDocumentSpec,
  CustomSynthesisView,
  GeminiModelId,
  SynthesisBoardBucket,
  SynthesisBoardEntry,
  SynthesisTableColumn,
  SynthesisTableEntry,
  SynthesisViewKind,
} from '../types';
import { safeFetchJson } from '../utils/safeFetch';
import { useI18n } from '../i18n/I18nContext';

interface SynthesisStudioViewProps {
  projectName: string;
  researchTopic: string;
  researchObjective: string;
  articles: ArticleRecord[];
  baseDocuments: BaseDocumentSpec[];
  customViews: CustomSynthesisView[];
  selectedModel: GeminiModelId;
  allowModelFallback: boolean;
  onChangeBaseDocuments: (next: BaseDocumentSpec[]) => void;
  onChangeCustomViews: (next: CustomSynthesisView[]) => void;
  onApplySuggestedQuestions: (
    questions: Array<{ code: string; text: string; criteria?: string }>
  ) => void;
  onInspectArticle: (id: string) => void;
}

type ArticleScopeMode = 'coherent_or_validated' | 'validated' | 'all_with_text';

export const SynthesisStudioView: React.FC<SynthesisStudioViewProps> = ({
  projectName,
  researchTopic,
  researchObjective,
  articles,
  baseDocuments,
  customViews,
  selectedModel,
  allowModelFallback,
  onChangeBaseDocuments,
  onChangeCustomViews,
  onApplySuggestedQuestions,
  onInspectArticle,
}) => {
  const { pick } = useI18n();
  const basePdfInputRef = useRef<HTMLInputElement>(null);

  const [selectedViewId, setSelectedViewId] = useState<string>(customViews[0]?.id || '');
  const [articleScope, setArticleScope] = useState<ArticleScopeMode>('coherent_or_validated');

  // Base PDF extraction state
  const [isExtractingBasePdf, setIsExtractingBasePdf] = useState(false);
  const [studioError, setStudioError] = useState<string | null>(null);
  const [studioNotice, setStudioNotice] = useState<string | null>(null);

  // Create new custom view modal state
  const [createViewOpen, setCreateViewOpen] = useState(false);
  const [newViewTitle, setNewViewTitle] = useState('');
  const [newViewDescription, setNewViewDescription] = useState('');
  const [newViewKind, setNewViewKind] = useState<SynthesisViewKind>('table');

  // View synthesis loading state
  const [isSynthesizingView, setIsSynthesizingView] = useState(false);

  // Column / Bucket creation state
  const [newColLabel, setNewColLabel] = useState('');
  const [newColDesc, setNewColDesc] = useState('');
  const [newBucketTitle, setNewBucketTitle] = useState('');
  const [newBucketSubtitle, setNewBucketSubtitle] = useState('');

  // Manual board item state
  const [addingItemBucketId, setAddingItemBucketId] = useState<string | null>(null);
  const [manualItemLabel, setManualItemLabel] = useState('');
  const [manualItemExplanation, setManualItemExplanation] = useState('');

  // Inline table cell edit modal/row
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [editingCells, setEditingCells] = useState<Record<string, string>>({});

  // Confirm delete view modal
  const [confirmDeleteViewId, setConfirmDeleteViewId] = useState<string | null>(null);

  const activeView = useMemo(() => {
    if (customViews.length === 0) return null;
    return customViews.find((v) => v.id === selectedViewId) || customViews[0];
  }, [customViews, selectedViewId]);

  const eligibleArticles = useMemo(() => {
    const withText = articles.filter(
      (a) =>
        Boolean(a.abstract?.trim()) ||
        Boolean(a.conclusionText?.trim()) ||
        Boolean(a.methodologyText?.trim()) ||
        Boolean(a.resultsText?.trim()) ||
        Boolean(a.analysis)
    );
    if (articleScope === 'all_with_text') return withText;

    const validated = withText.filter(
      (a) => a.questionValidation?.status === 'completed' || Boolean(a.analysis)
    );
    if (articleScope === 'validated') return validated.length > 0 ? validated : withText;

    const coherentOrApproved = validated.filter((a) => {
      const coh = a.questionValidation?.coherence?.overallStatus;
      if (coh === 'coherent' || coh === 'partial') return true;
      const yesAnswers = (a.questionValidation?.answers || []).filter((x) => x.verdict === 'yes');
      if (yesAnswers.length > 0) return true;
      if (a.analysis?.classification?.q1Pass && a.analysis?.classification?.q2Pass) return true;
      return false;
    });
    return coherentOrApproved.length > 0
      ? coherentOrApproved
      : validated.length > 0
      ? validated
      : withText;
  }, [articles, articleScope]);

  const updateActiveView = (updater: (view: CustomSynthesisView) => CustomSynthesisView) => {
    if (!activeView) return;
    onChangeCustomViews(customViews.map((v) => (v.id === activeView.id ? updater(v) : v)));
  };

  const handleUploadBasePdf = async (file?: File) => {
    if (!file) return;
    setStudioError(null);
    setStudioNotice(null);
    setIsExtractingBasePdf(true);

    try {
      const formData = new FormData();
      formData.append('pdf', file);
      formData.append('model', selectedModel);
      formData.append('allowFallback', String(allowModelFallback));
      formData.append('researchTopic', researchTopic);
      formData.append('researchObjective', researchObjective);

      const res = await safeFetchJson<{ baseDocument?: BaseDocumentSpec; error?: string }>(
        '/api/framework/extract-base-pdf',
        {
          method: 'POST',
          body: formData,
        }
      );

      if (!res.ok || !res.data?.baseDocument) {
        throw new Error(
          res.error ||
            pick(
              'Falha ao extrair a estrutura conceitual do PDF base.',
              'Failed to extract conceptual structure from base PDF.'
            )
        );
      }

      onChangeBaseDocuments([res.data.baseDocument, ...baseDocuments]);
      setStudioNotice(
        pick(
          `Estrutura extraída de "${file.name}": ${res.data.baseDocument.suggestedColumns.length} colunas, ${res.data.baseDocument.suggestedBuckets.length} quadrantes e ${res.data.baseDocument.suggestedQuestions.length} perguntas sugeridas.`,
          `Structure extracted from "${file.name}": ${res.data.baseDocument.suggestedColumns.length} columns, ${res.data.baseDocument.suggestedBuckets.length} buckets, and ${res.data.baseDocument.suggestedQuestions.length} suggested questions.`
        )
      );
    } catch (err) {
      setStudioError(
        err instanceof Error
          ? err.message
          : pick('Erro ao ler PDF base.', 'Error reading base PDF.')
      );
    } finally {
      setIsExtractingBasePdf(false);
      if (basePdfInputRef.current) basePdfInputRef.current.value = '';
    }
  };

  const handleCreateTableFromBaseDoc = (doc: BaseDocumentSpec) => {
    const columns: SynthesisTableColumn[] = (
      doc.suggestedColumns.length > 0
        ? doc.suggestedColumns
        : [
            { label: 'Method & Tools', description: 'Tools and protocol reported' },
            { label: 'Empirical Data', description: 'Datasets, metrics, and results' },
            { label: 'Key Findings', description: 'Main validated conclusions' },
          ]
    ).map((c, idx) => ({
      id: `col-${Date.now()}-${idx}`,
      label: c.label,
      description: c.description,
    }));

    const newView: CustomSynthesisView = {
      id: `view-${Date.now()}`,
      title: `${doc.title.slice(0, 48)} — Comparative Table`,
      description: `Comparative evidence table derived from base PDF "${doc.filename}".`,
      kind: 'table',
      columns,
      tableEntries: [],
      createdFromBaseDocId: doc.id,
    };

    onChangeCustomViews([...customViews, newView]);
    setSelectedViewId(newView.id);
    setStudioNotice(
      pick(
        `Tabela comparativa criada com ${columns.length} colunas a partir do PDF base.`,
        `Comparative table created with ${columns.length} columns from the base PDF.`
      )
    );
  };

  const handleCreateBoardFromBaseDoc = (doc: BaseDocumentSpec) => {
    const buckets: SynthesisBoardBucket[] = (
      doc.suggestedBuckets.length > 0
        ? doc.suggestedBuckets
        : [
            { title: 'Core Mechanisms', subtitle: 'Primary methods and workflows' },
            { title: 'Empirical Evidence', subtitle: 'Validated outcomes and metrics' },
            { title: 'Risks & Limitations', subtitle: 'Threats to validity and constraints' },
            { title: 'Open Gaps', subtitle: 'Future directions and unresolved challenges' },
          ]
    ).map((b, idx) => ({
      id: `bkt-${Date.now()}-${idx}`,
      title: b.title,
      subtitle: b.subtitle,
    }));

    const newView: CustomSynthesisView = {
      id: `view-${Date.now()}`,
      title: `${doc.title.slice(0, 48)} — Framework Board`,
      description: `Conceptual framework board derived from base PDF "${doc.filename}".`,
      kind: 'board',
      buckets,
      boardEntries: [],
      createdFromBaseDocId: doc.id,
    };

    onChangeCustomViews([...customViews, newView]);
    setSelectedViewId(newView.id);
    setStudioNotice(
      pick(
        `Quadro de framework criado com ${buckets.length} blocos a partir do PDF base.`,
        `Framework board created with ${buckets.length} buckets from the base PDF.`
      )
    );
  };

  const handleCreateBlankView = (e: React.FormEvent) => {
    e.preventDefault();
    const title = newViewTitle.trim();
    if (!title) return;

    const newView: CustomSynthesisView =
      newViewKind === 'table'
        ? {
            id: `view-${Date.now()}`,
            title,
            description: newViewDescription.trim() || 'Custom comparative evidence matrix.',
            kind: 'table',
            columns: [
              {
                id: `col-${Date.now()}-1`,
                label: 'Method / Intervention',
                description: 'How the tool, technique, or method was applied',
              },
              {
                id: `col-${Date.now()}-2`,
                label: 'Empirical Data & Metrics',
                description: 'Datasets, sample size, and quantitative/qualitative metrics',
              },
              {
                id: `col-${Date.now()}-3`,
                label: 'Main Conclusions & Limitations',
                description: 'Validated findings and explicit limitations',
              },
            ],
            tableEntries: [],
          }
        : {
            id: `view-${Date.now()}`,
            title,
            description: newViewDescription.trim() || 'Custom thematic synthesis framework board.',
            kind: 'board',
            buckets: [
              { id: `bkt-${Date.now()}-1`, title: 'Strengths / Gains', subtitle: 'Positive empirical outcomes' },
              { id: `bkt-${Date.now()}-2`, title: 'Risks / Trade-offs', subtitle: 'Failure modes and threats' },
              { id: `bkt-${Date.now()}-3`, title: 'Methods & Practices', subtitle: 'Recurring protocols and setups' },
              { id: `bkt-${Date.now()}-4`, title: 'Research Gaps', subtitle: 'Open questions for future work' },
            ],
            boardEntries: [],
          };

    onChangeCustomViews([...customViews, newView]);
    setSelectedViewId(newView.id);
    setNewViewTitle('');
    setNewViewDescription('');
    setCreateViewOpen(false);
  };

  const handleDeleteViewConfirmed = () => {
    if (!confirmDeleteViewId) return;
    const remaining = customViews.filter((v) => v.id !== confirmDeleteViewId);
    onChangeCustomViews(remaining);
    if (selectedViewId === confirmDeleteViewId) {
      setSelectedViewId(remaining[0]?.id || '');
    }
    setConfirmDeleteViewId(null);
  };

  const handleAddColumn = () => {
    if (!activeView || activeView.kind !== 'table' || !newColLabel.trim()) return;
    const nextCol: SynthesisTableColumn = {
      id: `col-${Date.now()}`,
      label: newColLabel.trim(),
      description: newColDesc.trim() || 'Extract factual evidence concisely',
    };
    updateActiveView((v) => ({ ...v, columns: [...(v.columns || []), nextCol] }));
    setNewColLabel('');
    setNewColDesc('');
  };

  const handleRemoveColumn = (colId: string) => {
    if (!activeView || activeView.kind !== 'table') return;
    updateActiveView((v) => ({
      ...v,
      columns: (v.columns || []).filter((c) => c.id !== colId),
    }));
  };

  const handleAddBucket = () => {
    if (!activeView || activeView.kind !== 'board' || !newBucketTitle.trim()) return;
    const nextBucket: SynthesisBoardBucket = {
      id: `bkt-${Date.now()}`,
      title: newBucketTitle.trim(),
      subtitle: newBucketSubtitle.trim() || 'Conceptual theme',
    };
    updateActiveView((v) => ({ ...v, buckets: [...(v.buckets || []), nextBucket] }));
    setNewBucketTitle('');
    setNewBucketSubtitle('');
  };

  const handleRemoveBucket = (bucketId: string) => {
    if (!activeView || activeView.kind !== 'board') return;
    updateActiveView((v) => ({
      ...v,
      buckets: (v.buckets || []).filter((b) => b.id !== bucketId),
      boardEntries: (v.boardEntries || []).filter((e) => e.bucketId !== bucketId),
    }));
  };

  const handleSynthesizeActiveView = async () => {
    if (!activeView) return;
    if (eligibleArticles.length === 0) {
      setStudioError(
        pick(
          'Importe ou extraia texto de ao menos um artigo antes de sintetizar esta visão.',
          'Import or extract text for at least one article before synthesizing this view.'
        )
      );
      return;
    }

    setStudioError(null);
    setStudioNotice(null);
    setIsSynthesizingView(true);

    try {
      const res = await safeFetchJson<{
        changeSummary?: string;
        tableEntries?: SynthesisTableEntry[];
        boardEntries?: SynthesisBoardEntry[];
        modelUsed?: string;
        error?: string;
      }>('/api/synthesis/custom-view', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectContext: {
            name: projectName,
            researchTopic,
            researchObjective,
          },
          view: activeView,
          articles: eligibleArticles,
          model: selectedModel,
          allowFallback: allowModelFallback,
        }),
      });

      if (!res.ok || !res.data) {
        throw new Error(
          res.error ||
            pick('Erro ao sintetizar visão customizada.', 'Failed to synthesize custom view.')
        );
      }

      const now = new Date().toISOString();
      updateActiveView((v) => ({
        ...v,
        changeSummary: res.data?.changeSummary || v.changeSummary,
        tableEntries:
          v.kind === 'table' && Array.isArray(res.data?.tableEntries)
            ? res.data.tableEntries
            : v.tableEntries,
        boardEntries:
          v.kind === 'board' && Array.isArray(res.data?.boardEntries)
            ? res.data.boardEntries
            : v.boardEntries,
        lastSynthesizedAt: now,
      }));

      setStudioNotice(
        pick(
          `Visão "${activeView.title}" atualizada com ${eligibleArticles.length} artigos em inglês acadêmico.`,
          `View "${activeView.title}" updated using ${eligibleArticles.length} articles in academic English.`
        )
      );
    } catch (err) {
      setStudioError(
        err instanceof Error
          ? err.message
          : pick('Falha ao sintetizar visão.', 'Failed to synthesize view.')
      );
    } finally {
      setIsSynthesizingView(false);
    }
  };

  const handleTableRowDecision = (
    rowId: string,
    decision: 'accepted' | 'kept_original'
  ) => {
    updateActiveView((v) => ({
      ...v,
      tableEntries: (v.tableEntries || []).map((row) => {
        if (row.id !== rowId) return row;
        if (decision === 'accepted' && row.proposedCells) {
          return { ...row, cells: { ...row.proposedCells }, decision: 'accepted', hasChanges: false };
        }
        return { ...row, decision: 'kept_original', hasChanges: false };
      }),
    }));
  };

  const handleStartEditRow = (row: SynthesisTableEntry) => {
    setEditingRowId(row.id);
    setEditingCells({ ...(row.proposedCells && row.decision === 'pending' ? row.proposedCells : row.cells) });
  };

  const handleSaveEditRow = (rowId: string) => {
    updateActiveView((v) => ({
      ...v,
      tableEntries: (v.tableEntries || []).map((row) =>
        row.id === rowId
          ? { ...row, cells: { ...editingCells }, proposedCells: { ...editingCells }, decision: 'edited', hasChanges: false }
          : row
      ),
    }));
    setEditingRowId(null);
    setEditingCells({});
  };

  const handleToggleBoardItemAccept = (entryId: string) => {
    updateActiveView((v) => ({
      ...v,
      boardEntries: (v.boardEntries || []).map((item) =>
        item.id === entryId ? { ...item, accepted: !item.accepted } : item
      ),
    }));
  };

  const handleAddManualBoardItem = (bucketId: string) => {
    if (!manualItemLabel.trim()) return;
    const entry: SynthesisBoardEntry = {
      id: `bitem-manual-${Date.now()}`,
      bucketId,
      label: manualItemLabel.trim(),
      status: 'new',
      explanation: manualItemExplanation.trim() || 'Added manually by researcher.',
      supportingArticleIds: [],
      accepted: true,
    };
    updateActiveView((v) => ({
      ...v,
      boardEntries: [...(v.boardEntries || []), entry],
    }));
    setManualItemLabel('');
    setManualItemExplanation('');
    setAddingItemBucketId(null);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
            {pick('Estúdio de Síntese & PDFs Base', 'Synthesis Studio & Base PDFs')}
          </h1>
          <p className="mt-1 text-sm text-[#475569] max-w-3xl">
            {pick(
              'Envie artigos base/âncora em PDF para extrair dimensões conceituais automaticamente ou monte livremente suas próprias tabelas comparativas e quadros de síntese (framework/quadrantes) em inglês acadêmico.',
              'Upload anchor/base PDF papers to extract conceptual frameworks automatically, or freely build your own comparative evidence tables and conceptual synthesis boards in academic English.'
            )}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setCreateViewOpen(true)}
          className="inline-flex items-center gap-2 h-10 px-4 text-sm font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          {pick('Nova Visão de Síntese', 'New Synthesis View')}
        </button>
      </div>

      {/* Notices & Errors */}
      {studioError && (
        <div className="px-4 py-3 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#991B1B] flex items-center justify-between gap-3">
          <span className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {studioError}
          </span>
          <button type="button" onClick={() => setStudioError(null)} className="p-1">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {studioNotice && (
        <div className="px-4 py-3 rounded-lg bg-[#F0FDF4] border border-[#BBF7D0] text-xs text-[#166534] flex items-center justify-between gap-3">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {studioNotice}
          </span>
          <button type="button" onClick={() => setStudioNotice(null)} className="p-1">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Section 1: Base / Anchor PDF Framework Extractor */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
        <div className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-[#0F172A]">
              <BookOpen className="w-4 h-4 text-[#1D4ED8] shrink-0" />
              <h2 className="text-sm font-semibold">
                {pick(
                  'Artigos Base / Referência (Extrair Framework de PDFs)',
                  'Anchor / Base PDFs (Extract Research Framework)'
                )}
              </h2>
            </div>
            <p className="text-xs text-[#475569] max-w-2xl">
              {pick(
                'Carregue um paper seminal ou survey de referência em PDF. A IA analisa sua taxonomia e gera sugestões prontas de colunas comparativas, blocos de framework e perguntas para o validador.',
                'Upload a seminal paper or reference survey PDF. AI extracts its taxonomy and suggests ready-to-use comparative columns, framework buckets, and validator questions.'
              )}
            </p>
          </div>

          <div className="shrink-0">
            <input
              ref={basePdfInputRef}
              type="file"
              accept="application/pdf,.pdf"
              className="hidden"
              onChange={(e) => void handleUploadBasePdf(e.target.files?.[0])}
            />
            <button
              type="button"
              disabled={isExtractingBasePdf}
              onClick={() => basePdfInputRef.current?.click()}
              className="inline-flex items-center gap-2 h-9 px-3.5 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              {isExtractingBasePdf ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#1D4ED8]" />
              ) : (
                <FileUp className="w-3.5 h-3.5 text-[#1D4ED8]" />
              )}
              {isExtractingBasePdf
                ? pick('Extraindo estrutura do PDF...', 'Extracting PDF structure...')
                : pick('Enviar PDF Base (.pdf)', 'Upload Base PDF (.pdf)')}
            </button>
          </div>
        </div>

        {baseDocuments.length > 0 && (
          <div className="divide-y divide-[#E2E8F0]">
            {baseDocuments.map((doc) => (
              <div key={doc.id} className="p-5 space-y-3">
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <h3 className="text-sm font-semibold text-[#0F172A]">{doc.title}</h3>
                    <p className="text-xs text-[#64748B] font-mono">
                      {doc.filename} · {doc.extractedDimensions.length}{' '}
                      {pick('dimensões', 'dimensions')} · {doc.suggestedColumns.length}{' '}
                      {pick('colunas', 'columns')} · {doc.suggestedBuckets.length}{' '}
                      {pick('blocos', 'buckets')}
                    </p>
                    <p className="text-xs text-[#334155] leading-relaxed">{doc.summary}</p>
                    {doc.extractedDimensions.length > 0 && (
                      <p className="text-xs text-[#475569]">
                        <span className="font-medium text-[#0F172A]">
                          {pick('Dimensões:', 'Dimensions:')}{' '}
                        </span>
                        {doc.extractedDimensions.join(' · ')}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onChangeBaseDocuments(baseDocuments.filter((item) => item.id !== doc.id))
                    }
                    title={pick('Remover PDF base', 'Remove base PDF')}
                    className="p-1.5 text-[#64748B] hover:text-[#B91C1C] transition-colors shrink-0 self-start"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => handleCreateTableFromBaseDoc(doc)}
                    className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#1D4ED8] bg-[#EFF6FF] border border-[#BFDBFE] rounded-md hover:bg-[#DBEAFE] transition-colors whitespace-nowrap"
                  >
                    <Table2 className="w-3.5 h-3.5" />
                    {pick('Criar Tabela Comparativa', 'Create Comparative Table')}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCreateBoardFromBaseDoc(doc)}
                    className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#15803D] bg-[#F0FDF4] border border-[#BBF7D0] rounded-md hover:bg-[#DCFCE7] transition-colors whitespace-nowrap"
                  >
                    <LayoutGrid className="w-3.5 h-3.5" />
                    {pick('Criar Quadro de Framework', 'Create Framework Board')}
                  </button>
                  {doc.suggestedQuestions.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        onApplySuggestedQuestions(doc.suggestedQuestions);
                        setStudioNotice(
                          pick(
                            `${doc.suggestedQuestions.length} perguntas adicionadas ao Validador.`,
                            `${doc.suggestedQuestions.length} questions added to the Validator.`
                          )
                        );
                      }}
                      className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap"
                    >
                      <HelpCircle className="w-3.5 h-3.5 text-[#475569]" />
                      {pick(
                        `Adicionar ${doc.suggestedQuestions.length} Perguntas ao Validador`,
                        `Add ${doc.suggestedQuestions.length} Questions to Validator`
                      )}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Section 2: Custom Views Switcher & Active Canvas */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        {/* View Tabs Strip */}
        <div className="px-4 py-3 border-b border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {customViews.map((v) => {
              const selected = activeView?.id === v.id;
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setSelectedViewId(v.id)}
                  className={`inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                    selected
                      ? 'bg-white border-[#1D4ED8] text-[#1D4ED8]'
                      : 'bg-transparent border-transparent text-[#475569] hover:bg-white hover:border-[#CBD5E1] hover:text-[#0F172A]'
                  }`}
                >
                  {v.kind === 'table' ? (
                    <Table2 className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <LayoutGrid className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="max-w-[200px] truncate">{v.title}</span>
                </button>
              );
            })}
            {customViews.length === 0 && (
              <span className="text-xs text-[#64748B]">
                {pick(
                  'Nenhuma visão criada ainda. Clique em "Nova Visão de Síntese".',
                  'No synthesis views yet. Click "New Synthesis View".'
                )}
              </span>
            )}
          </div>

          {activeView && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <select
                value={articleScope}
                onChange={(e) => setArticleScope(e.target.value as ArticleScopeMode)}
                className="h-8 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#0F172A]"
                aria-label={pick('Escopo de artigos para síntese', 'Article scope for synthesis')}
              >
                <option value="coherent_or_validated">
                  {pick('Coerentes / Aprovados', 'Coherent / Approved')}
                </option>
                <option value="validated">
                  {pick('Todos os Validados', 'All Validated')}
                </option>
                <option value="all_with_text">
                  {pick('Todos com Texto Extraído', 'All with Extracted Text')}
                </option>
              </select>

              <button
                type="button"
                disabled={isSynthesizingView || eligibleArticles.length === 0}
                onClick={() => void handleSynthesizeActiveView()}
                className="inline-flex items-center gap-1.5 h-8 px-3.5 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                {isSynthesizingView ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                {isSynthesizingView
                  ? pick('Sintetizando...', 'Synthesizing...')
                  : pick(
                      `Sintetizar com IA (${eligibleArticles.length} artigos)`,
                      `Synthesize with AI (${eligibleArticles.length} articles)`
                    )}
              </button>

              <button
                type="button"
                onClick={() => setConfirmDeleteViewId(activeView.id)}
                className="inline-flex items-center justify-center h-8 w-8 text-[#64748B] hover:text-[#B91C1C] border border-[#CBD5E1] bg-white rounded-md transition-colors"
                title={pick('Excluir visão', 'Delete view')}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Active View Editor & Renderer */}
        {activeView && (
          <div className="p-5 space-y-5">
            {/* Editable title & description */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-[#64748B] mb-1">
                  {pick('Título da Visão', 'View Title')}
                </label>
                <input
                  type="text"
                  value={activeView.title}
                  onChange={(e) =>
                    updateActiveView((v) => ({ ...v, title: e.target.value }))
                  }
                  className="w-full h-9 px-3 text-sm font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-[#64748B] mb-1">
                  {pick('Descrição / Objetivo da Visão', 'View Description / Goal')}
                </label>
                <input
                  type="text"
                  value={activeView.description}
                  onChange={(e) =>
                    updateActiveView((v) => ({ ...v, description: e.target.value }))
                  }
                  className="w-full h-9 px-3 text-xs text-[#334155] bg-white border border-[#CBD5E1] rounded-md focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
            </div>

            {activeView.changeSummary && (
              <div className="px-4 py-3 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] text-xs text-[#334155] leading-relaxed">
                <span className="font-semibold text-[#0F172A]">
                  {pick('Resumo da última síntese (EN):', 'Latest synthesis summary (EN):')}{' '}
                </span>
                {activeView.changeSummary}
              </div>
            )}

            {/* TABLE VIEW */}
            {activeView.kind === 'table' && (
              <div className="space-y-4">
                {/* Column Builder */}
                <div className="p-4 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-[#0F172A]">
                      {pick('Colunas Customizadas da Tabela', 'Custom Table Columns')} (
                      {(activeView.columns || []).length})
                    </h3>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {(activeView.columns || []).map((col) => (
                      <div
                        key={col.id}
                        className="p-2.5 bg-white border border-[#E2E8F0] rounded-md flex items-start justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[#0F172A] truncate">
                            {col.label}
                          </p>
                          <p className="text-[11px] text-[#64748B] mt-0.5 line-clamp-2">
                            {col.description}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveColumn(col.id)}
                          className="p-1 text-[#94A3B8] hover:text-[#B91C1C] shrink-0"
                          title={pick('Remover coluna', 'Remove column')}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
                    <input
                      type="text"
                      value={newColLabel}
                      onChange={(e) => setNewColLabel(e.target.value)}
                      placeholder={pick('Nova coluna (ex.: Benchmark / Dataset)', 'New column (e.g. Benchmark / Dataset)')}
                      className="h-8 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md flex-1"
                    />
                    <input
                      type="text"
                      value={newColDesc}
                      onChange={(e) => setNewColDesc(e.target.value)}
                      placeholder={pick('O que a IA deve extrair nesta coluna', 'What AI should extract in this column')}
                      className="h-8 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md flex-[1.5]"
                    />
                    <button
                      type="button"
                      disabled={!newColLabel.trim()}
                      onClick={handleAddColumn}
                      className="inline-flex items-center justify-center gap-1 h-8 px-3 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F1F5F9] disabled:opacity-50 whitespace-nowrap"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      {pick('Adicionar Coluna', 'Add Column')}
                    </button>
                  </div>
                </div>

                {/* Synthesized Comparative Table */}
                {(activeView.tableEntries || []).length === 0 ? (
                  <div className="p-8 text-center border border-dashed border-[#CBD5E1] rounded-lg text-xs text-[#64748B]">
                    {pick(
                      'Clique em "Sintetizar com IA" acima para preencher automaticamente esta tabela comparativa com as evidências dos artigos.',
                      'Click "Synthesize with AI" above to automatically populate this comparative table with article evidence.'
                    )}
                  </div>
                ) : (
                  <div className="border border-[#E2E8F0] rounded-lg overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569]">
                          <th className="py-2.5 px-3 font-semibold min-w-[200px]">
                            {pick('Artigo', 'Article')}
                          </th>
                          {(activeView.columns || []).map((col) => (
                            <th key={col.id} className="py-2.5 px-3 font-semibold min-w-[180px]">
                              {col.label}
                            </th>
                          ))}
                          <th className="py-2.5 px-3 font-semibold min-w-[140px]">
                            {pick('Revisão', 'Review')}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0]">
                        {(activeView.tableEntries || []).map((row) => {
                          const isEditing = editingRowId === row.id;
                          const isPendingDiff = row.decision === 'pending' && Boolean(row.proposedCells);
                          const displayCells = isPendingDiff && row.proposedCells ? row.proposedCells : row.cells;

                          return (
                            <tr
                              key={row.id}
                              className={isPendingDiff ? 'bg-[#FFFBEB]/50' : 'bg-white'}
                            >
                              <td className="py-3 px-3 align-top">
                                <button
                                  type="button"
                                  onClick={() => row.articleId && onInspectArticle(row.articleId)}
                                  className="font-mono text-[11px] font-semibold text-[#1D4ED8] hover:underline"
                                >
                                  {row.code}
                                </button>
                                <p className="mt-0.5 text-[#0F172A] font-medium line-clamp-2">
                                  {row.title}
                                </p>
                                {row.rationale && (
                                  <p className="mt-1 text-[11px] text-[#64748B] leading-snug">
                                    {row.rationale}
                                  </p>
                                )}
                              </td>

                              {(activeView.columns || []).map((col) => (
                                <td key={col.id} className="py-3 px-3 align-top text-[#1E293B] leading-relaxed">
                                  {isEditing ? (
                                    <textarea
                                      rows={3}
                                      value={editingCells[col.id] || ''}
                                      onChange={(e) =>
                                        setEditingCells((prev) => ({
                                          ...prev,
                                          [col.id]: e.target.value,
                                        }))
                                      }
                                      className="w-full p-1.5 text-xs border border-[#93C5FD] rounded bg-white"
                                    />
                                  ) : (
                                    <span>{displayCells[col.id] || '—'}</span>
                                  )}
                                </td>
                              ))}

                              <td className="py-3 px-3 align-top">
                                <div className="flex flex-col gap-1.5">
                                  {isEditing ? (
                                    <div className="flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => handleSaveEditRow(row.id)}
                                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-white bg-[#15803D] rounded"
                                      >
                                        <Check className="w-3 h-3" />
                                        {pick('Salvar', 'Save')}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEditingRowId(null)}
                                        className="px-2 py-1 text-[11px] text-[#475569] border border-[#CBD5E1] rounded"
                                      >
                                        {pick('Cancelar', 'Cancel')}
                                      </button>
                                    </div>
                                  ) : (
                                    <>
                                      {isPendingDiff && (
                                        <div className="flex flex-wrap gap-1">
                                          <button
                                            type="button"
                                            onClick={() => handleTableRowDecision(row.id, 'accepted')}
                                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-white bg-[#15803D] rounded"
                                          >
                                            <Check className="w-3 h-3" />
                                            {pick('Aceitar', 'Accept')}
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => handleTableRowDecision(row.id, 'kept_original')}
                                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#475569] bg-white border border-[#CBD5E1] rounded"
                                          >
                                            <RotateCcw className="w-3 h-3" />
                                            {pick('Manter', 'Keep')}
                                          </button>
                                        </div>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => handleStartEditRow(row)}
                                        className="inline-flex items-center gap-1 text-[11px] text-[#475569] hover:text-[#0F172A]"
                                      >
                                        <Edit3 className="w-3 h-3" />
                                        {pick('Editar linha', 'Edit row')}
                                      </button>
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* BOARD / FRAMEWORK VIEW */}
            {activeView.kind === 'board' && (
              <div className="space-y-4">
                {/* Bucket Builder */}
                <div className="p-4 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] space-y-3">
                  <h3 className="text-xs font-semibold text-[#0F172A]">
                    {pick('Blocos / Quadrantes do Framework', 'Framework Buckets / Quadrants')} (
                    {(activeView.buckets || []).length})
                  </h3>

                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <input
                      type="text"
                      value={newBucketTitle}
                      onChange={(e) => setNewBucketTitle(e.target.value)}
                      placeholder={pick('Nome do bloco (ex.: Governança & Segurança)', 'Bucket title (e.g. Governance & Security)')}
                      className="h-8 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md flex-1"
                    />
                    <input
                      type="text"
                      value={newBucketSubtitle}
                      onChange={(e) => setNewBucketSubtitle(e.target.value)}
                      placeholder={pick('Subtítulo / critério deste bloco', 'Subtitle / criterion for this bucket')}
                      className="h-8 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md flex-[1.5]"
                    />
                    <button
                      type="button"
                      disabled={!newBucketTitle.trim()}
                      onClick={handleAddBucket}
                      className="inline-flex items-center justify-center gap-1 h-8 px-3 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F1F5F9] disabled:opacity-50 whitespace-nowrap"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      {pick('Adicionar Bloco', 'Add Bucket')}
                    </button>
                  </div>
                </div>

                {/* 2-Column Grid of Buckets */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {(activeView.buckets || []).map((bucket) => {
                    const items = (activeView.boardEntries || []).filter(
                      (e) => e.bucketId === bucket.id
                    );
                    return (
                      <div
                        key={bucket.id}
                        className="bg-white border border-[#E2E8F0] rounded-lg flex flex-col"
                      >
                        <div className="px-4 py-3 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h4 className="text-sm font-semibold text-[#0F172A]">
                              {bucket.title}
                            </h4>
                            <p className="text-xs text-[#64748B]">{bucket.subtitle}</p>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                setAddingItemBucketId(
                                  addingItemBucketId === bucket.id ? null : bucket.id
                                )
                              }
                              className="p-1 text-[#475569] hover:text-[#1D4ED8]"
                              title={pick('Adicionar item manual', 'Add manual item')}
                            >
                              <Plus className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveBucket(bucket.id)}
                              className="p-1 text-[#94A3B8] hover:text-[#B91C1C]"
                              title={pick('Remover bloco', 'Remove bucket')}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {addingItemBucketId === bucket.id && (
                          <div className="p-3 bg-[#F8FAFC] border-b border-[#E2E8F0] space-y-2">
                            <input
                              type="text"
                              value={manualItemLabel}
                              onChange={(e) => setManualItemLabel(e.target.value)}
                              placeholder={pick('Título do tema / achado (EN)', 'Theme / finding label (EN)')}
                              className="w-full h-8 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded"
                            />
                            <input
                              type="text"
                              value={manualItemExplanation}
                              onChange={(e) => setManualItemExplanation(e.target.value)}
                              placeholder={pick('Justificativa breve (opcional)', 'Brief explanation (optional)')}
                              className="w-full h-8 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded"
                            />
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => handleAddManualBoardItem(bucket.id)}
                                className="h-7 px-3 text-xs font-medium text-white bg-[#1D4ED8] rounded"
                              >
                                {pick('Adicionar', 'Add')}
                              </button>
                              <button
                                type="button"
                                onClick={() => setAddingItemBucketId(null)}
                                className="h-7 px-2.5 text-xs text-[#475569]"
                              >
                                {pick('Cancelar', 'Cancel')}
                              </button>
                            </div>
                          </div>
                        )}

                        <div className="p-4 space-y-3 flex-1">
                          {items.length === 0 ? (
                            <p className="text-xs text-[#94A3B8] italic">
                              {pick(
                                'Sem itens neste bloco ainda. Sintetize com IA ou clique em +.',
                                'No items in this bucket yet. Synthesize with AI or click +.'
                              )}
                            </p>
                          ) : (
                            items.map((item) => (
                              <div
                                key={item.id}
                                className={`p-3 rounded-md border text-xs space-y-1.5 ${
                                  item.accepted
                                    ? 'bg-white border-[#E2E8F0]'
                                    : 'bg-[#F8FAFC] border-[#E2E8F0] opacity-60'
                                }`}
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="space-y-0.5 min-w-0">
                                    <p className="font-semibold text-[#0F172A] leading-snug">
                                      {item.label}
                                    </p>
                                    <p className="text-[11px] font-mono text-[#64748B]">
                                      {item.status.toUpperCase()}
                                      {item.category ? ` · ${item.category}` : ''}
                                    </p>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => handleToggleBoardItemAccept(item.id)}
                                    className={`px-2 py-0.5 rounded text-[11px] font-medium border whitespace-nowrap shrink-0 ${
                                      item.accepted
                                        ? 'text-[#15803D] border-[#BBF7D0] bg-[#F0FDF4]'
                                        : 'text-[#64748B] border-[#CBD5E1] bg-white'
                                    }`}
                                  >
                                    {item.accepted
                                      ? pick('Incluído', 'Included')
                                      : pick('Ignorado', 'Excluded')}
                                  </button>
                                </div>

                                {item.explanation && (
                                  <p className="text-[#475569] leading-relaxed">
                                    {item.explanation}
                                  </p>
                                )}

                                {item.supportingArticleIds.length > 0 && (
                                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5 font-mono text-[11px]">
                                    <span className="text-[#64748B]">
                                      {pick('Evidências:', 'Evidence:')}
                                    </span>
                                    {item.supportingArticleIds.map((artId) => (
                                      <button
                                        key={artId}
                                        type="button"
                                        onClick={() => onInspectArticle(artId)}
                                        className="text-[#1D4ED8] hover:underline"
                                      >
                                        {artId}
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Modal: Create New Custom View */}
      {createViewOpen && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateBlankView}
            className="bg-white border border-[#E2E8F0] rounded-lg w-full max-w-md p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-[#0F172A]">
                {pick('Criar Nova Visão de Síntese', 'Create New Synthesis View')}
              </h3>
              <button
                type="button"
                onClick={() => setCreateViewOpen(false)}
                className="p-1 text-[#64748B] hover:text-[#0F172A]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1">
                  {pick('Formato da Visão', 'View Format')}
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setNewViewKind('table')}
                    className={`p-3 rounded-md border text-left text-xs space-y-1 ${
                      newViewKind === 'table'
                        ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]'
                        : 'border-[#CBD5E1] bg-white text-[#475569]'
                    }`}
                  >
                    <Table2 className="w-4 h-4" />
                    <p className="font-semibold">
                      {pick('Tabela Comparativa', 'Comparative Table')}
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewViewKind('board')}
                    className={`p-3 rounded-md border text-left text-xs space-y-1 ${
                      newViewKind === 'board'
                        ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]'
                        : 'border-[#CBD5E1] bg-white text-[#475569]'
                    }`}
                  >
                    <LayoutGrid className="w-4 h-4" />
                    <p className="font-semibold">
                      {pick('Quadro de Framework', 'Framework Board')}
                    </p>
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1">
                  {pick('Nome da Visão', 'View Title')}
                </label>
                <input
                  type="text"
                  required
                  value={newViewTitle}
                  onChange={(e) => setNewViewTitle(e.target.value)}
                  placeholder={pick(
                    'Ex.: Matriz de Metodologias e Métricas',
                    'e.g. Methodology & Metrics Matrix'
                  )}
                  className="w-full h-9 px-3 text-sm border border-[#CBD5E1] rounded-md"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1">
                  {pick('Descrição (opcional)', 'Description (optional)')}
                </label>
                <textarea
                  rows={2}
                  value={newViewDescription}
                  onChange={(e) => setNewViewDescription(e.target.value)}
                  placeholder={pick(
                    'Explique qual recorte esta visão deve consolidar.',
                    'Describe what cross-paper synthesis this view should capture.'
                  )}
                  className="w-full p-2.5 text-xs border border-[#CBD5E1] rounded-md"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCreateViewOpen(false)}
                className="h-9 px-3.5 text-xs font-medium text-[#475569] border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC]"
              >
                {pick('Cancelar', 'Cancel')}
              </button>
              <button
                type="submit"
                className="h-9 px-4 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF]"
              >
                {pick('Criar Visão', 'Create View')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Custom Confirmation Modal: Delete View */}
      {confirmDeleteViewId && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/40 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-lg w-full max-w-sm p-5 space-y-4">
            <h3 className="text-sm font-semibold text-[#0F172A]">
              {pick('Confirmar exclusão da visão?', 'Confirm deleting this view?')}
            </h3>
            <p className="text-xs text-[#475569] leading-relaxed">
              {pick(
                'Esta visão customizada e seus dados sintetizados serão removidos deste projeto. Os artigos e validações permanecem intactos.',
                'This custom view and its synthesized entries will be removed from this project. Your articles and validations remain intact.'
              )}
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteViewId(null)}
                className="h-8 px-3 text-xs font-medium text-[#475569] border border-[#CBD5E1] rounded-md"
              >
                {pick('Cancelar', 'Cancel')}
              </button>
              <button
                type="button"
                onClick={handleDeleteViewConfirmed}
                className="h-8 px-3.5 text-xs font-medium text-white bg-[#B91C1C] rounded-md hover:bg-[#991B1B]"
              >
                {pick('Excluir Visão', 'Delete View')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
