import React, { useMemo, useState } from 'react';
import { Sparkles, RefreshCw, Check, RotateCcw, Pencil } from 'lucide-react';
import type { ArticleRecord, AugmentationRow } from '../types';
import { useI18n } from '../i18n/I18nContext';

interface AugmentationTableViewProps {
  rows: AugmentationRow[];
  articles: ArticleRecord[];
  changeSummary?: string;
  isSynthesizing: boolean;
  onRunSynthesis: () => void;
  onUpdateRow: (code: string, patch: Partial<AugmentationRow>) => void;
  onInspectArticle: (articleId: string) => void;
}

type TableFilter = 'all' | 'changed' | 'unchanged';

export const AugmentationTableView: React.FC<AugmentationTableViewProps> = ({
  rows,
  articles,
  changeSummary,
  isSynthesizing,
  onRunSynthesis,
  onUpdateRow,
  onInspectArticle,
}) => {
  const { pick } = useI18n();
  const [filter, setFilter] = useState<TableFilter>('all');
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [draftChallenge, setDraftChallenge] = useState('');
  const [draftOpportunity, setDraftOpportunity] = useState('');

  const decisionMetaMap: Record<AugmentationRow['decision'], { label: string; color: string }> = {
    unchanged: { label: pick('Mantido original', 'Kept original'), color: 'text-[#64748B]' },
    pending: { label: pick('Atualização proposta', 'Proposed update'), color: 'text-[#B45309]' },
    accepted: { label: pick('Atualização aceita', 'Update accepted'), color: 'text-[#15803D]' },
    kept_original: {
      label: pick('Original preservado', 'Original preserved'),
      color: 'text-[#475569]',
    },
    edited: { label: pick('Editado manualmente', 'Edited manually'), color: 'text-[#1D4ED8]' },
  };

  const analyzedCount = useMemo(() => articles.filter((a) => a.analysis).length, [articles]);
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
    const useProposed =
      row.decision === 'accepted' || row.decision === 'edited' || row.decision === 'pending';
    setDraftChallenge(useProposed ? row.proposedChallenge : row.originalChallenge);
    setDraftOpportunity(useProposed ? row.proposedOpportunity : row.originalOpportunity);
  };

  const saveEdit = (code: string) => {
    onUpdateRow(code, {
      proposedChallenge: draftChallenge.trim(),
      proposedOpportunity: draftOpportunity.trim(),
      hasChanges: true,
      decision: 'edited',
    });
    setEditingCode(null);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
            {pick(
              'Tabela de Aumento com GenAI (A1–A10)',
              'GenAI Augmentation Table (A1–A10)'
            )}
          </h1>
          <p className="mt-1 text-sm text-[#475569] max-w-3xl">
            {pick('Baseada na ', 'Based on ')}
            <span className="font-medium text-[#0F172A]">Table 8</span>
            {pick(' e no mapeamento para a Tétrade de McLuhan (', ' and the McLuhan Tetrad mapping (')}
            <span className="font-medium text-[#0F172A]">Table 9</span>
            {pick(
              ', Amalfitano et al., ACM TOSEM). Os textos originais são preservados quando permanecem válidos e destacados para revisão quando novas conclusões justificam atualização.',
              ', Amalfitano et al., ACM TOSEM). Original texts are preserved when still valid and highlighted for review when new conclusions warrant an update.'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center gap-1 rounded-lg bg-[#E2E8F0]/70 p-1">
            {(
              [
                { id: 'all', label: pick(`Todas (${rows.length})`, `All (${rows.length})`) },
                {
                  id: 'changed',
                  label: pick(`Com Proposta (${changedCount})`, `Proposed (${changedCount})`),
                },
                {
                  id: 'unchanged',
                  label: pick(
                    `Mantidas (${rows.length - changedCount})`,
                    `Unchanged (${rows.length - changedCount})`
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

          <button
            type="button"
            disabled={isSynthesizing || analyzedCount === 0}
            onClick={onRunSynthesis}
            className="inline-flex items-center gap-2 h-9 px-4 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            {isSynthesizing ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            {isSynthesizing
              ? pick('Atualizando Tabela...', 'Updating Table...')
              : pick('Avaliar Atualizações com IA', 'Evaluate Updates with AI')}
          </button>
        </div>
      </div>

      {changeSummary && (
        <div className="bg-white border border-[#E2E8F0] rounded-lg px-5 py-4 text-sm text-[#334155] leading-relaxed">
          <span className="font-semibold text-[#0F172A]">
            {pick('Resumo das alterações na tabela: ', 'Summary of table updates: ')}
          </span>
          {changeSummary}
        </div>
      )}

      {/* Structured Comparison Rows */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg divide-y divide-[#E2E8F0]">
        {filteredRows.length === 0 ? (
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
            const showDiff = row.hasChanges && !row.isNew && row.decision !== 'kept_original';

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
                        {row.isNew
                          ? pick('Nova dimensão proposta', 'New proposed dimension')
                          : decisionMeta.label}
                      </span>
                    </div>
                    {row.tetradSource && (
                      <p className="text-xs text-[#64748B]">
                        <span className="font-medium text-[#475569]">
                          {pick('Fonte na Tétrade (Table 9): ', 'Tetrad Source (Table 9): ')}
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
                          {pick('Aceitar Atualização', 'Accept Update')}
                        </button>
                      )}
                      {row.hasChanges && !row.isNew && row.decision !== 'kept_original' && (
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
                    </div>
                  )}
                </div>

                {isEditing ? (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 bg-[#F8FAFC] p-4 rounded-md border border-[#E2E8F0]">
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
                              Original (PDF)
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
                            : row.proposedChallenge || row.originalChallenge}
                        </p>
                      )}
                    </div>

                    <div className="space-y-2">
                      <h3 className="text-xs font-semibold text-[#475569]">Opportunity</h3>
                      {showDiff ? (
                        <div className="space-y-2">
                          <div className="p-3 rounded-md bg-[#F8FAFC] border border-[#E2E8F0]">
                            <p className="text-[11px] font-medium text-[#64748B] mb-1">
                              Original (PDF)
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
                            : row.proposedOpportunity || row.originalOpportunity}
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
