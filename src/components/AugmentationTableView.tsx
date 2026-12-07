import React, { useMemo, useState } from 'react';
import { Sparkles, RefreshCw, Check, RotateCcw, Pencil, Plus, Trash2 } from 'lucide-react';
import type { ArticleRecord, AugmentationRow } from '../types';
import { useI18n } from '../i18n/I18nContext';

interface AugmentationTableViewProps {
  researchTopic?: string;
  rows: AugmentationRow[];
  articles: ArticleRecord[];
  changeSummary?: string;
  isSynthesizing: boolean;
  onRunSynthesis: () => void;
  onUpdateRow: (code: string, patch: Partial<AugmentationRow>) => void;
  onAddManualRow: (row: AugmentationRow) => void;
  onDeleteRow?: (code: string) => void;
  onInspectArticle: (articleId: string) => void;
}

type TableFilter = 'all' | 'changed' | 'unchanged';

function computeNextPointCode(rows: AugmentationRow[]): string {
  const usesA = rows.length > 0 && rows.every((r) => /^A\d+$/i.test(r.code));
  const prefix = usesA ? 'A' : 'P';
  let maxNum = 0;
  for (const r of rows) {
    const m = r.code.match(/(\d+)/);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return `${prefix}${maxNum + 1}`;
}

export const AugmentationTableView: React.FC<AugmentationTableViewProps> = ({
  researchTopic,
  rows,
  articles,
  changeSummary,
  isSynthesizing,
  onRunSynthesis,
  onUpdateRow,
  onAddManualRow,
  onDeleteRow,
  onInspectArticle,
}) => {
  const { pick } = useI18n();
  const [filter, setFilter] = useState<TableFilter>('all');
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [draftForm, setDraftForm] = useState('');
  const [draftTetradSource, setDraftTetradSource] = useState('');
  const [draftChallenge, setDraftChallenge] = useState('');
  const [draftOpportunity, setDraftOpportunity] = useState('');

  const [addingRow, setAddingRow] = useState(false);
  const [newForm, setNewForm] = useState('');
  const [newTetradSource, setNewTetradSource] = useState('');
  const [newChallenge, setNewChallenge] = useState('');
  const [newOpportunity, setNewOpportunity] = useState('');

  const decisionMetaMap: Record<AugmentationRow['decision'], { label: string; color: string }> = {
    unchanged: { label: pick('Mantido', 'Kept'), color: 'text-[#64748B]' },
    pending: { label: pick('Proposta pendente', 'Pending review'), color: 'text-[#B45309]' },
    accepted: { label: pick('Aceito', 'Accepted'), color: 'text-[#15803D]' },
    kept_original: {
      label: pick('Original preservado', 'Original preserved'),
      color: 'text-[#475569]',
    },
    edited: { label: pick('Editado manualmente', 'Edited manually'), color: 'text-[#1D4ED8]' },
  };

  const eligibleCount = useMemo(
    () =>
      articles.filter(
        (a) =>
          Boolean(a.analysis) ||
          a.questionValidation?.status === 'completed' ||
          a.conclusionText.trim().length >= 60 ||
          a.abstract.trim().length >= 60
      ).length,
    [articles]
  );

  const changedCount = useMemo(() => rows.filter((r) => r.hasChanges || r.isNew).length, [rows]);

  const filteredRows = useMemo(() => {
    return rows.filter((r) => {
      if (filter === 'changed') return r.hasChanges || r.isNew;
      if (filter === 'unchanged') return !r.hasChanges && !r.isNew;
      return true;
    });
  }, [rows, filter]);

  const startEditing = (row: AugmentationRow) => {
    setEditingCode(row.code);
    setDraftForm(row.form);
    setDraftTetradSource(row.tetradSource || '');
    const useProposed =
      row.decision === 'accepted' || row.decision === 'edited' || row.decision === 'pending';
    setDraftChallenge(useProposed ? row.proposedChallenge : row.originalChallenge);
    setDraftOpportunity(useProposed ? row.proposedOpportunity : row.originalOpportunity);
  };

  const saveEdit = (code: string) => {
    onUpdateRow(code, {
      form: draftForm.trim() || code,
      tetradSource: draftTetradSource.trim() || undefined,
      proposedChallenge: draftChallenge.trim(),
      proposedOpportunity: draftOpportunity.trim(),
      hasChanges: true,
      decision: 'edited',
    });
    setEditingCode(null);
  };

  const handleCreateManualRow = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newForm.trim()) return;
    const code = computeNextPointCode(rows);
    onAddManualRow({
      code,
      form: newForm.trim(),
      tetradSource: newTetradSource.trim() || undefined,
      isNew: true,
      originalChallenge: newChallenge.trim(),
      originalOpportunity: newOpportunity.trim(),
      proposedChallenge: newChallenge.trim(),
      proposedOpportunity: newOpportunity.trim(),
      hasChanges: false,
      changeRationale: 'Added manually by the researcher.',
      supportingArticleIds: [],
      decision: 'edited',
    });
    setAddingRow(false);
    setNewForm('');
    setNewTetradSource('');
    setNewChallenge('');
    setNewOpportunity('');
  };

  const isEmpty = rows.length === 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
            {pick('Tabela de Pontos Sintetizados', 'Synthesized Points Table')}
          </h1>
          <p className="mt-1 text-sm text-[#475569] max-w-3xl">
            {researchTopic ? (
              <>
                <span className="font-medium text-[#0F172A]">
                  {pick('Tema:', 'Topic:')} {researchTopic}
                </span>
                {' · '}
              </>
            ) : null}
            {pick(
              'Consolide dimensões, desafios e oportunidades evidenciados pelos artigos do projeto, conectando cada ponto à Tétrade de McLuhan e às citações de apoio.',
              'Consolidate dimensions, challenges, and opportunities evidenced across your articles, linking each synthesized point to McLuhan’s Tetrad and supporting citations.'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!isEmpty && (
            <div className="inline-flex items-center gap-1 rounded-lg bg-[#E2E8F0]/70 p-1">
              {(
                [
                  { id: 'all', label: pick(`Todos (${rows.length})`, `All (${rows.length})`) },
                  {
                    id: 'changed',
                    label: pick(`Novos / Propostos (${changedCount})`, `New / Proposed (${changedCount})`),
                  },
                  {
                    id: 'unchanged',
                    label: pick(
                      `Estáveis (${rows.length - changedCount})`,
                      `Stable (${rows.length - changedCount})`
                    ),
                  },
                ] as Array<{ id: TableFilter; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                    filter === tab.id
                      ? 'bg-white text-[#0F172A] shadow-xs'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={() => setAddingRow((prev) => !prev)}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            {pick('Adicionar Ponto', 'Add Point')}
          </button>

          <button
            type="button"
            disabled={isSynthesizing || eligibleCount === 0}
            onClick={onRunSynthesis}
            className="inline-flex items-center gap-2 h-9 px-4 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            {isSynthesizing ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            {isSynthesizing
              ? pick('Sintetizando Tabela...', 'Synthesizing Table...')
              : isEmpty
              ? pick('Gerar Tabela com IA', 'Generate Table with AI')
              : pick('Atualizar Tabela com IA', 'Update Table with AI')}
          </button>
        </div>
      </div>

      {/* Add Manual Row Form */}
      {addingRow && (
        <form
          onSubmit={handleCreateManualRow}
          className="bg-white border border-[#CBD5E1] rounded-lg p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#0F172A]">
              {pick('Novo Ponto Sintetizado', 'New Synthesized Point')} ({computeNextPointCode(rows)})
            </h2>
            <button
              type="button"
              onClick={() => setAddingRow(false)}
              className="text-xs text-[#64748B] hover:text-[#0F172A]"
            >
              {pick('Cancelar', 'Cancel')}
            </button>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1">
                {pick('Título da Dimensão / Ponto (em inglês acadêmico)', 'Dimension / Point Title (academic English)')}
              </label>
              <input
                type="text"
                required
                value={newForm}
                onChange={(e) => setNewForm(e.target.value)}
                placeholder={pick(
                  'Ex.: Empirical Benchmarking & Reproducibility',
                  'e.g. Empirical Benchmarking & Reproducibility'
                )}
                className="w-full h-9 px-3 text-xs border border-[#CBD5E1] rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1">
                {pick('Origem na Tétrade (opcional)', 'Tetrad Source (optional)')}
              </label>
              <input
                type="text"
                value={newTetradSource}
                onChange={(e) => setNewTetradSource(e.target.value)}
                placeholder={pick(
                  'Ex.: Enhances / Reverses — Automated synthesis',
                  'e.g. Enhances / Reverses — Automated synthesis'
                )}
                className="w-full h-9 px-3 text-xs border border-[#CBD5E1] rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1">
                Challenge
              </label>
              <textarea
                rows={3}
                value={newChallenge}
                onChange={(e) => setNewChallenge(e.target.value)}
                placeholder={pick(
                  'Principais desafios, riscos ou tensões encontrados na literatura...',
                  'Key challenges, risks, or tensions observed in the literature...'
                )}
                className="w-full p-2.5 text-xs border border-[#CBD5E1] rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#334155] mb-1">
                Opportunity
              </label>
              <textarea
                rows={3}
                value={newOpportunity}
                onChange={(e) => setNewOpportunity(e.target.value)}
                placeholder={pick(
                  'Principais oportunidades, contribuições ou direções futuras...',
                  'Key opportunities, contributions, or future research directions...'
                )}
                className="w-full p-2.5 text-xs border border-[#CBD5E1] rounded-md"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setAddingRow(false)}
              className="h-9 px-3.5 text-xs font-medium text-[#475569] border border-[#CBD5E1] rounded-md"
            >
              {pick('Cancelar', 'Cancel')}
            </button>
            <button
              type="submit"
              className="h-9 px-4 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF]"
            >
              {pick('Adicionar à Tabela', 'Add to Table')}
            </button>
          </div>
        </form>
      )}

      {changeSummary && (
        <div className="bg-white border border-[#E2E8F0] rounded-lg px-5 py-4 text-sm text-[#334155] leading-relaxed">
          <span className="font-semibold text-[#0F172A]">
            {pick('Resumo da síntese na tabela: ', 'Summary of table synthesis: ')}
          </span>
          {changeSummary}
        </div>
      )}

      {/* Structured Comparison Rows or Clean-Slate Empty State */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
        {isEmpty ? (
          <div className="p-10 text-center space-y-4">
            <div className="space-y-1.5 max-w-xl mx-auto">
              <h2 className="text-base font-semibold text-[#0F172A]">
                {pick('Tabela limpa pronta para qualquer tema', 'Clean-slate table ready for any topic')}
              </h2>
              <p className="text-sm text-[#64748B] leading-relaxed">
                {eligibleCount > 0
                  ? pick(
                      `Você tem ${eligibleCount} artigo(s) prontos para síntese. Clique em "Gerar Tabela com IA" para consolidar automaticamente os pontos sintetizados (P1..Pn) em inglês acadêmico, ou adicione pontos manualmente.`,
                      `You have ${eligibleCount} article(s) ready for synthesis. Click "Generate Table with AI" to automatically synthesize structured points (P1..Pn) in academic English, or add rows manually.`
                    )
                  : pick(
                      'Importe e valide artigos na aba Artigos & Validador para gerar os pontos sintetizados com IA, ou clique em "Adicionar Ponto" para montar sua tabela manualmente.',
                      'Import and validate articles in Articles & Validator to synthesize points with AI, or click "Add Point" to build your table manually.'
                    )}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                disabled={isSynthesizing || eligibleCount === 0}
                onClick={onRunSynthesis}
                className="inline-flex items-center gap-1.5 h-9 px-4 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {pick('Gerar Tabela Inicial com IA', 'Generate Initial Table with AI')}
              </button>
              <button
                type="button"
                onClick={() => setAddingRow(true)}
                className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC]"
              >
                <Plus className="w-3.5 h-3.5" />
                {pick('Adicionar Primeiro Ponto', 'Add First Point')}
              </button>
            </div>
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="p-10 text-center text-sm text-[#64748B]">
            {pick(
              'Nenhuma dimensão corresponde ao filtro selecionado.',
              'No dimensions match the selected filter.'
            )}
          </div>
        ) : (
          filteredRows.map((row) => {
            const decisionMeta = decisionMetaMap[row.decision];
            const isEditing = editingCode === row.code;
            const showDiff =
              row.hasChanges &&
              !row.isNew &&
              Boolean(row.originalChallenge || row.originalOpportunity) &&
              row.decision !== 'kept_original';

            return (
              <article key={row.code} className="p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <span className="font-mono text-sm font-semibold text-[#1D4ED8]">
                        {row.code}.
                      </span>
                      <h2 className="text-base font-semibold text-[#0F172A]">{row.form}</h2>
                      <span className="text-xs text-[#CBD5E1]" aria-hidden="true">
                        ·
                      </span>
                      <span className={`text-xs font-medium ${decisionMeta.color}`}>
                        {row.isNew && row.decision === 'pending'
                          ? pick('Novo ponto proposto', 'New proposed point')
                          : decisionMeta.label}
                      </span>
                    </div>
                    {row.tetradSource && (
                      <p className="text-xs text-[#64748B]">
                        <span className="font-medium text-[#475569]">
                          {pick('Origem na Tétrade: ', 'Tetrad Source: ')}
                        </span>
                        {row.tetradSource}
                      </p>
                    )}
                  </div>

                  {!isEditing && (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {row.hasChanges && row.decision !== 'accepted' && (
                        <button
                          type="button"
                          onClick={() => onUpdateRow(row.code, { decision: 'accepted' })}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#15803D] rounded-md hover:bg-[#166534] transition-colors whitespace-nowrap"
                        >
                          <Check className="w-3.5 h-3.5" />
                          {pick('Aceitar', 'Accept')}
                        </button>
                      )}
                      {showDiff && (
                        <button
                          type="button"
                          onClick={() => onUpdateRow(row.code, { decision: 'kept_original' })}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#475569] border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          {pick('Manter Original', 'Keep Original')}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => startEditing(row)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F172A] border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] transition-colors whitespace-nowrap"
                      >
                        <Pencil className="w-3.5 h-3.5 text-[#64748B]" />
                        {pick('Editar', 'Edit')}
                      </button>
                      {onDeleteRow && (
                        <button
                          type="button"
                          onClick={() => onDeleteRow(row.code)}
                          aria-label={pick('Remover linha', 'Remove row')}
                          className="inline-flex items-center justify-center h-8 w-8 text-[#94A3B8] hover:text-[#B91C1C] border border-[#E2E8F0] rounded-md"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {isEditing ? (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 bg-[#F8FAFC] p-4 rounded-md border border-[#E2E8F0]">
                    <div>
                      <label className="block text-xs font-semibold text-[#334155] mb-1.5">
                        {pick('Dimensão / Título', 'Dimension / Title')}
                      </label>
                      <input
                        type="text"
                        value={draftForm}
                        onChange={(e) => setDraftForm(e.target.value)}
                        className="w-full h-9 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#334155] mb-1.5">
                        {pick('Origem na Tétrade', 'Tetrad Source')}
                      </label>
                      <input
                        type="text"
                        value={draftTetradSource}
                        onChange={(e) => setDraftTetradSource(e.target.value)}
                        className="w-full h-9 px-2.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#334155] mb-1.5">
                        Challenge
                      </label>
                      <textarea
                        rows={4}
                        value={draftChallenge}
                        onChange={(e) => setDraftChallenge(e.target.value)}
                        className="w-full p-2.5 text-xs leading-relaxed bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-[#334155] mb-1.5">
                        Opportunity
                      </label>
                      <textarea
                        rows={4}
                        value={draftOpportunity}
                        onChange={(e) => setDraftOpportunity(e.target.value)}
                        className="w-full p-2.5 text-xs leading-relaxed bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </div>
                    <div className="lg:col-span-2 flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingCode(null)}
                        className="px-3 py-1.5 text-xs text-[#475569] hover:text-[#0F172A] whitespace-nowrap"
                      >
                        {pick('Cancelar', 'Cancel')}
                      </button>
                      <button
                        type="button"
                        onClick={() => saveEdit(row.code)}
                        className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] whitespace-nowrap"
                      >
                        {pick('Salvar Texto', 'Save Text')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    <div className="space-y-2">
                      <h3 className="text-xs font-semibold text-[#475569]">Challenge</h3>
                      {showDiff ? (
                        <div className="space-y-2">
                          <div className="p-3 rounded-md bg-[#F8FAFC] border border-[#E2E8F0]">
                            <p className="text-[11px] font-medium text-[#64748B] mb-1">
                              {pick('Texto Anterior', 'Previous Text')}
                            </p>
                            <p className="text-xs leading-relaxed text-[#64748B]">
                              {row.originalChallenge}
                            </p>
                          </div>
                          <div className="p-3 rounded-md bg-[#F0FDF4] border border-[#BBF7D0]">
                            <p className="text-[11px] font-medium text-[#15803D] mb-1">
                              {pick('Texto Atualizado', 'Updated Text')}
                            </p>
                            <p className="text-xs leading-relaxed text-[#0F172A]">
                              {row.proposedChallenge}
                            </p>
                          </div>
                        </div>
                      ) : (
                        <p className="text-sm leading-relaxed text-[#1E293B]">
                          {row.decision === 'kept_original'
                            ? row.originalChallenge
                            : row.proposedChallenge || row.originalChallenge || '—'}
                        </p>
                      )}
                    </div>

                    <div className="space-y-2">
                      <h3 className="text-xs font-semibold text-[#475569]">Opportunity</h3>
                      {showDiff ? (
                        <div className="space-y-2">
                          <div className="p-3 rounded-md bg-[#F8FAFC] border border-[#E2E8F0]">
                            <p className="text-[11px] font-medium text-[#64748B] mb-1">
                              {pick('Texto Anterior', 'Previous Text')}
                            </p>
                            <p className="text-xs leading-relaxed text-[#64748B]">
                              {row.originalOpportunity}
                            </p>
                          </div>
                          <div className="p-3 rounded-md bg-[#F0FDF4] border border-[#BBF7D0]">
                            <p className="text-[11px] font-medium text-[#15803D] mb-1">
                              {pick('Texto Atualizado', 'Updated Text')}
                            </p>
                            <p className="text-xs leading-relaxed text-[#0F172A]">
                              {row.proposedOpportunity}
                            </p>
                          </div>
                        </div>
                      ) : (
                        <p className="text-sm leading-relaxed text-[#1E293B]">
                          {row.decision === 'kept_original'
                            ? row.originalOpportunity
                            : row.proposedOpportunity || row.originalOpportunity || '—'}
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {(row.changeRationale || row.supportingArticleIds.length > 0) && (
                  <div className="pt-3 border-t border-[#F1F5F9] flex flex-col gap-1.5 text-xs text-[#475569]">
                    {row.changeRationale && (
                      <p className="leading-relaxed">
                        <span className="font-semibold text-[#0F172A]">
                          {pick('Justificativa: ', 'Rationale: ')}
                        </span>
                        {row.changeRationale}
                      </p>
                    )}
                    {row.supportingArticleIds.length > 0 && (
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <span className="font-semibold text-[#0F172A]">
                          {pick('Artigos citados:', 'Cited articles:')}
                        </span>
                        {row.supportingArticleIds.map((id) => (
                          <button
                            key={id}
                            type="button"
                            onClick={() => onInspectArticle(id)}
                            className="font-mono text-[#1D4ED8] hover:underline"
                          >
                            [{id}]
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>
    </div>
  );
};
