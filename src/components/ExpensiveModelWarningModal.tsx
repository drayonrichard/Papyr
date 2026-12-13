import React, { useEffect } from 'react';
import { AlertTriangle, DollarSign, Sparkles, X } from 'lucide-react';
import {
  estimateArticleCostUsd,
  findCatalogModel,
  getRecommendedBalancedModel,
  type AIProviderId,
} from '../data/aiModelCatalog';
import { useI18n } from '../i18n/I18nContext';

interface ExpensiveModelWarningModalProps {
  open: boolean;
  provider: AIProviderId;
  modelId: string;
  onConfirm: (modelId: string) => void;
  onChooseCheaper: (recommendedModelId: string) => void;
  onCancel: () => void;
}

function formatUsd(amount: number): string {
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  if (amount < 1) return `$${amount.toFixed(3)}`;
  return `$${amount.toFixed(2)}`;
}

function getProviderName(provider: AIProviderId): string {
  switch (provider) {
    case 'gemini':
      return 'Gemini (AI Studio)';
    case 'vertex':
      return 'Gemini (Vertex AI)';
    case 'openai':
      return 'OpenAI (GPT)';
    case 'anthropic':
      return 'Anthropic (Claude)';
    case 'openai_compatible':
      return 'Local / OpenAI-Compat';
    case 'none':
      return 'Sem IA';
  }
}

export const ExpensiveModelWarningModal: React.FC<ExpensiveModelWarningModalProps> = ({
  open,
  provider,
  modelId,
  onConfirm,
  onChooseCheaper,
  onCancel,
}) => {
  const { pick } = useI18n();

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onCancel]);

  if (!open) return null;

  const entry = findCatalogModel(provider, modelId);
  const recommended = getRecommendedBalancedModel(provider);
  const perArticle = estimateArticleCostUsd(entry);
  const tierLabel =
    entry?.tier === 'flagship'
      ? pick('Topo de linha', 'Flagship')
      : pick('Premium', 'Premium');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-[1px] p-4"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="expensive-model-warning-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="bg-white border border-[#FCD34D] rounded-xl shadow-xl max-w-md w-full overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 bg-[#FFFBEB] border-b border-[#FDE68A] flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-[#FEF3C7] border border-[#FCD34D] flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5 text-[#B45309]" />
            </div>
            <div>
              <h2
                id="expensive-model-warning-title"
                className="text-sm font-semibold text-[#92400E]"
              >
                {pick(
                  'Atenção: Modelo de custo elevado',
                  'Warning: High-cost model selected'
                )}
              </h2>
              <p className="text-xs text-[#B45309] mt-0.5">
                {getProviderName(provider)} · {tierLabel}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label={pick('Fechar aviso', 'Close warning')}
            className="text-[#92400E]/70 hover:text-[#92400E] p-1 rounded"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="px-5 py-4 space-y-3.5 text-xs text-[#334155]">
          <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#0F172A]">
                {entry?.label || modelId}
              </span>
              <code className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white border border-[#E2E8F0] text-[#475569]">
                {modelId}
              </code>
            </div>

            {entry && typeof entry.inputPerM === 'number' && typeof entry.outputPerM === 'number' && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#475569]">
                <span className="inline-flex items-center gap-1">
                  <DollarSign className="w-3 h-3 text-[#B45309]" />
                  {pick('Entrada:', 'Input:')}{' '}
                  <strong className="text-[#0F172A]">${entry.inputPerM.toFixed(2)} / 1M</strong>
                </span>
                <span className="inline-flex items-center gap-1">
                  <DollarSign className="w-3 h-3 text-[#B45309]" />
                  {pick('Saída:', 'Output:')}{' '}
                  <strong className="text-[#0F172A]">${entry.outputPerM.toFixed(2)} / 1M</strong>
                </span>
              </div>
            )}

            {perArticle !== null && (
              <div className="pt-1.5 border-t border-[#E2E8F0] text-[11px] text-[#475569]">
                {pick(
                  `Estimativa de referência: ~${formatUsd(perArticle)} por artigo analisado (~${formatUsd(perArticle * 100)} para um lote de 100 artigos).`,
                  `Reference estimate: ~${formatUsd(perArticle)} per analyzed article (~${formatUsd(perArticle * 100)} for a 100-article batch).`
                )}
              </div>
            )}
          </div>

          <p className="leading-relaxed text-[#475569]">
            {pick(
              'Este modelo pertence à faixa cara do provedor e pode consumir créditos de API rapidamente em revisões sistemáticas com muitos artigos ou PDFs longos. Recomendamos reservá-lo para sínteses finais e usar um modelo econômico/equilibrado para triagem em lote.',
              'This model belongs to the provider’s high-cost tier and can consume API credits quickly during systematic reviews with many papers or long PDFs. We recommend reserving it for final synthesis and using a budget/balanced model for batch screening.'
            )}
          </p>
        </div>

        {/* Actions */}
        <div className="px-5 py-3.5 bg-[#F8FAFC] border-t border-[#E2E8F0] flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-8 px-3 text-xs font-medium text-[#475569] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F1F5F9]"
          >
            {pick('Cancelar', 'Cancel')}
          </button>

          {recommended && recommended.id !== modelId && (
            <button
              type="button"
              onClick={() => onChooseCheaper(recommended.id)}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF]"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {pick(
                `Usar ${recommended.label} (Mais barato)`,
                `Use ${recommended.label} (Cheaper)`
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => onConfirm(modelId)}
            className="h-8 px-3 text-xs font-semibold text-[#92400E] bg-[#FEF3C7] border border-[#F59E0B] rounded-md hover:bg-[#FDE68A]"
          >
            {pick('Usar mesmo assim', 'Use anyway')}
          </button>
        </div>
      </div>
    </div>
  );
};
