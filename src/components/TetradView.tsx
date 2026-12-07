import React, { useMemo, useState } from 'react';
import { Sparkles, RefreshCw, Plus, Check, X, Trash2 } from 'lucide-react';
import type { ArticleRecord, TetradItem, TetradQuadrant } from '../types';
import { TETRAD_QUADRANT_META } from '../data/baseline';
import { useI18n } from '../i18n/I18nContext';

interface TetradViewProps {
  researchTopic?: string;
  tetrad: TetradItem[];
  articles: ArticleRecord[];
  changeSummary?: string;
  lastSynthesizedAt?: string;
  isSynthesizing: boolean;
  onRunSynthesis: () => void;
  onToggleAcceptItem: (id: string) => void;
  onUpdateItem: (id: string, patch: Partial<TetradItem>) => void;
  onAddManualItem: (item: Omit<TetradItem, 'id'>) => void;
  onDeleteItem?: (id: string) => void;
  onInspectArticle: (articleId: string) => void;
}

type TetradFilter = 'all' | 'changed' | 'evidenced';

const QUADRANTS: TetradQuadrant[] = ['enhances', 'reverses', 'retrieves', 'obsolesces'];

export const TetradView: React.FC<TetradViewProps> = ({
  researchTopic,
  tetrad,
  articles,
  changeSummary,
  lastSynthesizedAt,
  isSynthesizing,
  onRunSynthesis,
  onToggleAcceptItem,
  onUpdateItem,
  onAddManualItem,
  onDeleteItem,
  onInspectArticle,
}) => {
  const { isEn, pick } = useI18n();
  const [filter, setFilter] = useState<TetradFilter>('all');
  const [addingQuadrant, setAddingQuadrant] = useState<TetradQuadrant | null>(null);
  const [newLabel, setNewLabel] = useState('');
  const [newCategory, setNewCategory] = useState('');
  const [newExplanation, setNewExplanation] = useState('');

  const statusMetaMap: Record<TetradItem['status'], { text: string; color: string }> = {
    baseline: { text: pick('Base', 'Baseline'), color: 'text-[#64748B]' },
    reinforced: { text: pick('Reforçado', 'Reinforced'), color: 'text-[#1D4ED8]' },
    updated: { text: pick('Atualizado', 'Updated'), color: 'text-[#B45309]' },
    new: { text: pick('Novo na Tétrade', 'New in Tetrad'), color: 'text-[#15803D]' },
  };

  const quadrantSubtitleMap: Record<TetradQuadrant, string> = {
    enhances: pick(
      'O que o fenômeno ou tecnologia estudada amplifica ou acelera',
      'What the studied phenomenon or technology amplifies or accelerates'
    ),
    reverses: pick(
      'Quais efeitos reversos, riscos ou limites emergem sob uso intenso',
      'What reversals, risks, or limits emerge when pushed to the extreme'
    ),
    retrieves: pick(
      'Quais práticas, conceitos ou dinâmicas anteriores são resgatados',
      'What earlier practices, concepts, or dynamics it brings back'
    ),
    obsolesces: pick(
      'O que tende a ser substituído, reduzido ou tornado obsoleto',
      'What existing practices it displaces or renders obsolete'
    ),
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

  const articleMap = useMemo(() => new Map(articles.map((a) => [a.id, a])), [articles]);

  const modifiedItems = useMemo(
    () => tetrad.filter((it) => it.status === 'new' || it.status === 'updated'),
    [tetrad]
  );

  const filterItem = (item: TetradItem) => {
    if (filter === 'changed') return item.status === 'new' || item.status === 'updated';
    if (filter === 'evidenced') return item.supportingArticleIds.length > 0;
    return true;
  };

  const handleCreateManualItem = (e: React.FormEvent) => {
    e.preventDefault();
    if (!addingQuadrant || !newLabel.trim()) return;
    onAddManualItem({
      quadrant: addingQuadrant,
      category: addingQuadrant === 'enhances' ? newCategory.trim() || 'Core Capabilities' : undefined,
      label: newLabel.trim(),
      status: 'new',
      changeExplanation:
        newExplanation.trim() ||
        'Item added manually by the researcher during synthesis.',
      supportingArticleIds: [],
      accepted: true,
    });
    setAddingQuadrant(null);
    setNewLabel('');
    setNewCategory('');
    setNewExplanation('');
  };

  const isEmpty = tetrad.length === 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
            {pick('Tétrade de McLuhan', "McLuhan's Tetrad")}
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
              'Estruture os quatro quadrantes (Enhances, Reverses, Retrieves, Obsolesces) a partir dos artigos validados e analisados do projeto ou construa a matriz manualmente.',
              'Synthesize the four quadrants (Enhances, Reverses, Retrieves, Obsolesces) directly from validated and analyzed articles in this project, or curate items manually.'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {!isEmpty && (
            <div className="inline-flex items-center gap-1 rounded-lg bg-[#E2E8F0]/70 p-1">
              {(
                [
                  { id: 'all', label: pick(`Todos (${tetrad.length})`, `All (${tetrad.length})`) },
                  {
                    id: 'changed',
                    label: pick(
                      `Novos / Alterados (${modifiedItems.length})`,
                      `New / Updated (${modifiedItems.length})`
                    ),
                  },
                  { id: 'evidenced', label: pick('Com Evidências', 'With Evidence') },
                ] as Array<{ id: TetradFilter; label: string }>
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
              ? pick('Sintetizando Tétrade...', 'Synthesizing Tetrad...')
              : isEmpty
              ? pick(
                  `Gerar Tétrade Inicial (${eligibleCount} artigo${eligibleCount === 1 ? '' : 's'})`,
                  `Generate Initial Tetrad (${eligibleCount} article${eligibleCount === 1 ? '' : 's'})`
                )
              : pick(
                  `Atualizar com ${eligibleCount} Artigo${eligibleCount === 1 ? '' : 's'}`,
                  `Update with ${eligibleCount} Article${eligibleCount === 1 ? '' : 's'}`
                )}
          </button>
        </div>
      </div>

      {/* Clean-Slate Empty State Callout */}
      {isEmpty && (
        <section className="bg-white border border-[#E2E8F0] rounded-lg p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <h2 className="text-base font-semibold text-[#0F172A]">
              {pick('Tétrade limpa pronta para o seu tema de pesquisa', 'Clean-slate Tetrad ready for your research topic')}
            </h2>
            <p className="text-sm text-[#475569] leading-relaxed">
              {eligibleCount > 0
                ? pick(
                    `Você já tem ${eligibleCount} artigo(s) com conteúdo ou validação neste projeto. Clique em "Gerar Tétrade Inicial" para a IA propor os 4 quadrantes e a Tabela Sintetizada em inglês acadêmico, ou adicione o primeiro item manualmente.`,
                    `You have ${eligibleCount} article(s) with content or validation in this project. Click "Generate Initial Tetrad" to synthesize all 4 quadrants and the Synthesized Table in academic English, or add your first item manually.`
                  )
                : pick(
                    'Importe e valide artigos na aba Artigos & Validador para gerar a Tétrade automaticamente com IA, ou clique em "Adicionar" em qualquer quadrante abaixo para começar manualmente.',
                    'Import and validate articles in Articles & Validator to synthesize the Tetrad automatically with AI, or click "Add" on any quadrant below to start manually.'
                  )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isSynthesizing || eligibleCount === 0}
              onClick={onRunSynthesis}
              className="inline-flex items-center gap-1.5 h-9 px-4 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50 whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {pick('Gerar Síntese Inicial', 'Generate Initial Synthesis')}
            </button>
            <button
              type="button"
              onClick={() => {
                setAddingQuadrant('enhances');
                setNewLabel('');
                setNewCategory('');
                setNewExplanation('');
              }}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              {pick('Adicionar Manualmente', 'Add Manually')}
            </button>
          </div>
        </section>
      )}

      {/* Explanation of Tetrad Modifications */}
      {(!isEmpty || changeSummary) && (
        <section className="bg-white border border-[#E2E8F0] rounded-lg p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#E2E8F0]">
            <h2 className="text-base font-semibold text-[#0F172A]">
              {pick('Resumo da Síntese na Tétrade', 'Tetrad Synthesis Summary')}
            </h2>
            {lastSynthesizedAt && (
              <span className="text-xs font-mono tabular-nums text-[#64748B]">
                {pick('Última síntese:', 'Last synthesis:')}{' '}
                {new Date(lastSynthesizedAt).toLocaleString(isEn ? 'en-US' : 'pt-BR')}
              </span>
            )}
          </div>

          {changeSummary ? (
            <p className="text-sm leading-relaxed text-[#334155]">{changeSummary}</p>
          ) : (
            <p className="text-sm text-[#64748B]">
              {pick(
                'Clique em Atualizar para cruzar os artigos validados/analisados e consolidar novos pontos e justificativas em inglês acadêmico.',
                'Click Update to cross-reference validated/analyzed articles and consolidate new points and rationales in academic English.'
              )}
            </p>
          )}

          {modifiedItems.length > 0 && (
            <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-md">
              {modifiedItems.map((item) => (
                <div key={item.id} className="p-4 flex flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-semibold text-[#0F172A]">{item.label}</span>
                      <span className="text-xs text-[#64748B]" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-xs text-[#475569]">
                        {TETRAD_QUADRANT_META[item.quadrant].title}
                      </span>
                      <span className="text-xs text-[#64748B]" aria-hidden="true">
                        ·
                      </span>
                      <span className={`text-xs font-medium ${statusMetaMap[item.status].color}`}>
                        {statusMetaMap[item.status].text}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => onToggleAcceptItem(item.id)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
                        item.accepted
                          ? 'text-[#15803D] border-[#BBF7D0] bg-[#F0FDF4]'
                          : 'text-[#64748B] border-[#CBD5E1] bg-white'
                      }`}
                    >
                      {item.accepted ? <Check className="w-3.5 h-3.5" /> : <X className="w-3.5 h-3.5" />}
                      {item.accepted
                        ? pick('Incluído na Exportação', 'Included in Export')
                        : pick('Descartado', 'Excluded')}
                    </button>
                  </div>

                  {item.changeExplanation && (
                    <p className="text-xs leading-relaxed text-[#334155]">{item.changeExplanation}</p>
                  )}

                  {item.supportingArticleIds.length > 0 && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#475569]">
                      <span className="font-medium text-[#0F172A]">
                        {pick('Evidências:', 'Evidence:')}
                      </span>
                      {item.supportingArticleIds.map((artId) => {
                        const art = articleMap.get(artId);
                        return (
                          <button
                            key={artId}
                            type="button"
                            onClick={() => onInspectArticle(artId)}
                            className="font-mono text-[#1D4ED8] hover:underline"
                          >
                            [{artId}]{' '}
                            {art ? `${art.title.slice(0, 48)}${art.title.length > 48 ? '...' : ''}` : ''}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Symmetrical 2x2 Tetrad Matrix */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {QUADRANTS.map((quadrant) => {
          const meta = TETRAD_QUADRANT_META[quadrant];
          const quadrantItems = tetrad.filter((it) => it.quadrant === quadrant && filterItem(it));
          const categories =
            quadrant === 'enhances'
              ? Array.from(new Set(quadrantItems.map((it) => it.category || 'General')))
              : [];

          return (
            <section
              key={quadrant}
              className="bg-white border border-[#E2E8F0] rounded-lg flex flex-col"
            >
              <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-[#0F172A]">{meta.title}</h3>
                  <p className="mt-0.5 text-xs text-[#64748B]">{quadrantSubtitleMap[quadrant]}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setAddingQuadrant(quadrant);
                    setNewLabel('');
                    setNewCategory('');
                    setNewExplanation('');
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#475569] border border-[#CBD5E1] rounded hover:bg-[#F8FAFC] hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {pick('Adicionar', 'Add')}
                </button>
              </div>

              {addingQuadrant === quadrant && (
                <form
                  onSubmit={handleCreateManualItem}
                  className="p-4 bg-[#F8FAFC] border-b border-[#E2E8F0] space-y-3"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <input
                      type="text"
                      required
                      value={newLabel}
                      onChange={(e) => setNewLabel(e.target.value)}
                      placeholder={pick(
                        'Nome do item em inglês acadêmico...',
                        'Item label in academic English...'
                      )}
                      className="h-9 px-3 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                    />
                    {quadrant === 'enhances' && (
                      <input
                        type="text"
                        value={newCategory}
                        onChange={(e) => setNewCategory(e.target.value)}
                        placeholder={pick(
                          'Categoria / Dimensão (opcional)',
                          'Category / Dimension (optional)'
                        )}
                        className="h-9 px-3 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                      />
                    )}
                  </div>
                  <input
                    type="text"
                    value={newExplanation}
                    onChange={(e) => setNewExplanation(e.target.value)}
                    placeholder={pick(
                      'Justificativa ou evidência sintetizada em inglês...',
                      'Synthesized rationale or evidence in English...'
                    )}
                    className="w-full h-9 px-3 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8]"
                  />
                  <div className="flex items-center gap-2 justify-end">
                    <button
                      type="button"
                      onClick={() => setAddingQuadrant(null)}
                      className="px-3 py-1.5 text-xs text-[#475569] hover:text-[#0F172A] whitespace-nowrap"
                    >
                      {pick('Cancelar', 'Cancel')}
                    </button>
                    <button
                      type="submit"
                      className="px-3 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] rounded hover:bg-[#1E40AF] whitespace-nowrap"
                    >
                      {pick('Salvar na Tétrade', 'Save to Tetrad')}
                    </button>
                  </div>
                </form>
              )}

              <div className="p-5 flex-1">
                {quadrantItems.length === 0 ? (
                  <p className="text-xs text-[#64748B]">
                    {isEmpty
                      ? pick(
                          'Nenhum item cadastrado neste quadrante ainda.',
                          'No items in this quadrant yet.'
                        )
                      : pick(
                          'Nenhum item neste quadrante para o filtro selecionado.',
                          'No items in this quadrant match the selected filter.'
                        )}
                  </p>
                ) : quadrant === 'enhances' ? (
                  <div className="space-y-5">
                    {categories.map((cat) => (
                      <div key={cat}>
                        <h4 className="text-xs font-semibold text-[#334155] pb-1.5 border-b border-[#F1F5F9]">
                          {cat}
                        </h4>
                        <ul className="mt-2 divide-y divide-[#F1F5F9]">
                          {quadrantItems
                            .filter((it) => (it.category || 'General') === cat)
                            .map((item) => (
                              <TetradRow
                                key={item.id}
                                item={item}
                                statusMeta={statusMetaMap[item.status]}
                                onToggleAccept={() => onToggleAcceptItem(item.id)}
                                onRename={(label) => onUpdateItem(item.id, { label })}
                                onDelete={onDeleteItem ? () => onDeleteItem(item.id) : undefined}
                                onInspectArticle={onInspectArticle}
                              />
                            ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                ) : (
                  <ul className="divide-y divide-[#F1F5F9]">
                    {quadrantItems.map((item) => (
                      <TetradRow
                        key={item.id}
                        item={item}
                        statusMeta={statusMetaMap[item.status]}
                        onToggleAccept={() => onToggleAcceptItem(item.id)}
                        onRename={(label) => onUpdateItem(item.id, { label })}
                        onDelete={onDeleteItem ? () => onDeleteItem(item.id) : undefined}
                        onInspectArticle={onInspectArticle}
                      />
                    ))}
                  </ul>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
};

interface TetradRowProps {
  item: TetradItem;
  statusMeta: { text: string; color: string };
  onToggleAccept: () => void;
  onRename: (label: string) => void;
  onDelete?: () => void;
  onInspectArticle: (articleId: string) => void;
}

const TetradRow: React.FC<TetradRowProps> = ({
  item,
  statusMeta,
  onToggleAccept,
  onRename,
  onDelete,
  onInspectArticle,
}) => {
  const { pick } = useI18n();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.label);

  const handleSave = () => {
    if (draft.trim()) onRename(draft.trim());
    setEditing(false);
  };

  return (
    <li className={`py-2.5 flex flex-col gap-1 ${!item.accepted ? 'opacity-50' : ''}`}>
      <div className="flex items-start justify-between gap-3">
        {editing ? (
          <div className="flex-1 flex items-center gap-2">
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              className="flex-1 h-8 px-2.5 text-xs bg-white border border-[#1D4ED8] rounded text-[#0F172A]"
            />
            <button
              type="button"
              onClick={handleSave}
              className="px-2.5 py-1 text-xs font-medium text-white bg-[#1D4ED8] rounded whitespace-nowrap"
            >
              {pick('Salvar', 'Save')}
            </button>
            <button
              type="button"
              onClick={() => {
                setDraft(item.label);
                setEditing(false);
              }}
              className="px-2 py-1 text-xs text-[#64748B] whitespace-nowrap"
            >
              {pick('Cancelar', 'Cancel')}
            </button>
          </div>
        ) : (
          <div className="min-w-0">
            <span className="text-sm text-[#0F172A] font-medium leading-snug">{item.label}</span>
            {item.baselineRefs && (
              <span className="ml-2 font-mono text-xs text-[#64748B]">{item.baselineRefs}</span>
            )}
          </div>
        )}

        <div className="flex items-center gap-2.5 shrink-0 text-xs">
          <span className={`font-medium whitespace-nowrap ${statusMeta.color}`}>
            {statusMeta.text}
          </span>
          {!editing && (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="text-[#64748B] hover:text-[#0F172A] underline whitespace-nowrap"
            >
              {pick('Editar', 'Edit')}
            </button>
          )}
          {(item.status === 'new' || item.status === 'updated') && (
            <button
              type="button"
              onClick={onToggleAccept}
              className="text-[#475569] hover:text-[#0F172A] underline whitespace-nowrap"
            >
              {item.accepted ? pick('Ocultar', 'Hide') : pick('Restaurar', 'Restore')}
            </button>
          )}
          {onDelete && !editing && (
            <button
              type="button"
              onClick={onDelete}
              aria-label={pick('Remover item', 'Remove item')}
              className="text-[#94A3B8] hover:text-[#B91C1C]"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {item.supportingArticleIds.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#475569]">
          <span>{pick('Citações:', 'Citations:')}</span>
          {item.supportingArticleIds.map((id) => (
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
    </li>
  );
};
