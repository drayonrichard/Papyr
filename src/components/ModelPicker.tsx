import React, { useMemo, useState } from 'react';
import { AlertTriangle, Check, Edit3 } from 'lucide-react';
import {
  getModelsForProvider,
  isCatalogModelExpensive,
  isExpensiveModel,
  type AIProviderId,
  type CatalogModel,
  type ModelTier,
} from '../data/aiModelCatalog';
import { useAiModels } from '../hooks/useAiModels';
import { useI18n } from '../i18n/I18nContext';
import { ExpensiveModelWarningModal } from './ExpensiveModelWarningModal';

interface ModelPickerProps {
  provider: AIProviderId;
  value: string;
  onChange: (modelId: string) => void;
  variant?: 'compact' | 'cards';
  disabled?: boolean;
  extraModels?: string[];
  allowCustomInput?: boolean;
  id?: string;
  className?: string;
}

const TIER_ORDER: ModelTier[] = ['budget', 'balanced', 'premium', 'flagship'];

function formatPriceRange(model: CatalogModel): string {
  if (typeof model.inputPerM !== 'number' || typeof model.outputPerM !== 'number') return '';
  return `$${model.inputPerM.toFixed(2)} / $${model.outputPerM.toFixed(2)}`;
}

export const ModelPicker: React.FC<ModelPickerProps> = ({
  provider,
  value,
  onChange,
  variant = 'compact',
  disabled = false,
  extraModels = [],
  allowCustomInput = false,
  id,
  className = '',
}) => {
  const { pick } = useI18n();
  const { discovered } = useAiModels(provider, provider === 'openai_compatible');

  const [pendingExpensiveModel, setPendingExpensiveModel] = useState<string | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState('');

  const catalogModels = useMemo(
    () => getModelsForProvider(provider),
    [provider]
  );

  const catalogIds = useMemo(() => new Set(catalogModels.map((m) => m.id)), [catalogModels]);

  const extraOnlyModels = useMemo(() => {
    const merged = new Set<string>();
    // Only merge server-discovered models for local OpenAI-compatible servers (Ollama / LM Studio)
    // so cloud providers don't get polluted by deprecated/legacy IDs returned by /models.
    if (provider === 'openai_compatible') {
      for (const m of extraModels) {
        if (m && !catalogIds.has(m)) merged.add(m);
      }
      for (const m of discovered) {
        if (m && !catalogIds.has(m)) merged.add(m);
      }
    }
    if (value && !catalogIds.has(value)) merged.add(value);
    return Array.from(merged);
  }, [provider, extraModels, discovered, catalogIds, value]);

  const tierLabel = (tier: ModelTier): string => {
    switch (tier) {
      case 'budget':
        return pick('Econômico', 'Budget');
      case 'balanced':
        return pick('Equilibrado', 'Balanced');
      case 'premium':
        return pick('Premium ⚠️', 'Premium ⚠️');
      case 'flagship':
        return pick('Topo de linha ⚠️', 'Flagship ⚠️');
    }
  };

  const tierBadgeClass = (tier: ModelTier): string => {
    switch (tier) {
      case 'budget':
        return 'bg-[#F0FDF4] text-[#15803D] border-[#BBF7D0]';
      case 'balanced':
        return 'bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]';
      case 'premium':
        return 'bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]';
      case 'flagship':
        return 'bg-[#FEF2F2] text-[#B91C1C] border-[#FECACA]';
    }
  };

  const requestSelectModel = (nextModelId: string) => {
    const clean = nextModelId.trim();
    if (!clean) return;
    if (clean === value) return;
    if (isExpensiveModel(provider, clean)) {
      setPendingExpensiveModel(clean);
      return;
    }
    onChange(clean);
  };

  const warningModal = (
    <ExpensiveModelWarningModal
      open={Boolean(pendingExpensiveModel)}
      provider={provider}
      modelId={pendingExpensiveModel || ''}
      onConfirm={(confirmedId) => {
        setPendingExpensiveModel(null);
        onChange(confirmedId);
      }}
      onChooseCheaper={(cheaperId) => {
        setPendingExpensiveModel(null);
        onChange(cheaperId);
      }}
      onCancel={() => setPendingExpensiveModel(null)}
    />
  );

  if (provider === 'none') {
    return (
      <span className="inline-flex items-center h-8 px-2.5 text-xs rounded-md bg-[#F1F5F9] border border-[#E2E8F0] text-[#64748B]">
        {pick('Modo sem IA (0 tokens)', 'No AI Mode (0 tokens)')}
      </span>
    );
  }

  if (variant === 'compact') {
    const groupedByTier = TIER_ORDER.map((tier) => ({
      tier,
      items: catalogModels.filter((m) => m.tier === tier),
    })).filter((g) => g.items.length > 0);

    return (
      <>
        <select
          id={id}
          value={value}
          disabled={disabled}
          onChange={(e) => requestSelectModel(e.target.value)}
          className={`h-8 px-2.5 text-xs bg-[#F8FAFC] border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#1D4ED8] disabled:opacity-60 ${className}`}
        >
          {groupedByTier.map((group) => (
            <optgroup key={group.tier} label={tierLabel(group.tier)}>
              {group.items.map((m) => {
                const price = formatPriceRange(m);
                const warn = isCatalogModelExpensive(m) ? '⚠ ' : '';
                return (
                  <option key={m.id} value={m.id}>
                    {`${warn}${m.label}${m.isDefault ? pick(' (Padrão)', ' (Default)') : ''}${price ? ` · ${price}/1M` : ''}`}
                  </option>
                );
              })}
            </optgroup>
          ))}
          {extraOnlyModels.length > 0 && (
            <optgroup
              label={
                provider === 'openai_compatible'
                  ? pick('Modelos do servidor local', 'Local server models')
                  : pick('Outros modelos detectados', 'Other detected models')
              }
            >
              {extraOnlyModels.map((modelId) => (
                <option key={modelId} value={modelId}>
                  {modelId}
                </option>
              ))}
            </optgroup>
          )}
          {groupedByTier.length === 0 && extraOnlyModels.length === 0 && (
            <option value={value || ''}>
              {value || pick('Nenhum modelo configurado', 'No model configured')}
            </option>
          )}
        </select>
        {warningModal}
      </>
    );
  }

  // Cards variant (Onboarding Step 1b & Settings)
  return (
    <div className={`space-y-3 ${className}`}>
      {catalogModels.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {catalogModels.map((m) => {
            const selected = value === m.id;
            const expensive = isCatalogModelExpensive(m);
            const price = formatPriceRange(m);
            return (
              <button
                key={m.id}
                type="button"
                disabled={disabled}
                onClick={() => requestSelectModel(m.id)}
                className={`p-3 rounded-md border text-left transition-colors disabled:opacity-50 ${
                  selected
                    ? expensive
                      ? 'border-[#F59E0B] bg-[#FFFBEB]'
                      : 'border-[#1D4ED8] bg-[#EFF6FF]'
                    : 'border-[#E2E8F0] bg-white hover:border-[#CBD5E1] hover:bg-[#F8FAFC]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs font-semibold text-[#0F172A]">{m.label}</span>
                      {m.isDefault && (
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[#DBEAFE] text-[#1D4ED8]">
                          {pick('Recomendado', 'Recommended')}
                        </span>
                      )}
                    </div>
                    <code className="block text-[10px] font-mono text-[#64748B] truncate mt-0.5">
                      {m.id}
                    </code>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <span
                      className={`inline-flex items-center gap-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded border ${tierBadgeClass(m.tier)}`}
                    >
                      {expensive && <AlertTriangle className="w-2.5 h-2.5" />}
                      {tierLabel(m.tier).replace(' ⚠️', '')}
                    </span>
                    {selected && <Check className="w-3.5 h-3.5 text-[#1D4ED8]" />}
                  </div>
                </div>

                {(m.notePt || m.noteEn) && (
                  <p className="text-[11px] text-[#475569] mt-1.5 line-clamp-2">
                    {pick(m.notePt || '', m.noteEn || '')}
                  </p>
                )}

                {price && (
                  <p className="text-[10px] font-mono text-[#64748B] mt-1.5">
                    {pick('Entrada / Saída:', 'In / Out:')} {price} / 1M tokens
                  </p>
                )}
              </button>
            );
          })}
        </div>
      )}

      {extraOnlyModels.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[11px] font-medium text-[#475569]">
            {provider === 'openai_compatible'
              ? pick('Modelos detectados no servidor local:', 'Models detected on local server:')
              : pick('Outros modelos disponíveis na conta:', 'Other models available on account:')}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {extraOnlyModels.slice(0, 24).map((modelId) => {
              const selected = value === modelId;
              return (
                <button
                  key={modelId}
                  type="button"
                  disabled={disabled}
                  onClick={() => requestSelectModel(modelId)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border font-mono text-[11px] transition-colors ${
                    selected
                      ? 'bg-[#EFF6FF] border-[#1D4ED8] text-[#1D4ED8] font-semibold'
                      : 'bg-white border-[#CBD5E1] text-[#334155] hover:bg-[#F8FAFC]'
                  }`}
                >
                  {selected && <Check className="w-3 h-3" />}
                  {modelId}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {allowCustomInput && (
        <div className="pt-1">
          {!customOpen ? (
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                setCustomDraft(value || '');
                setCustomOpen(true);
              }}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[#475569] hover:text-[#0F172A]"
            >
              <Edit3 className="w-3 h-3" />
              {pick('Digitar outro ID de modelo manualmente', 'Enter another model ID manually')}
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={customDraft}
                onChange={(e) => setCustomDraft(e.target.value)}
                placeholder={
                  provider === 'openai_compatible'
                    ? 'llama3.2, qwen2.5:14b...'
                    : pick('ID exato do modelo', 'Exact model ID')
                }
                className="flex-1 h-8 px-2.5 text-xs font-mono border border-[#CBD5E1] rounded-md bg-white focus:outline-none focus:border-[#1D4ED8]"
              />
              <button
                type="button"
                onClick={() => {
                  const clean = customDraft.trim();
                  if (clean) {
                    requestSelectModel(clean);
                  }
                  setCustomOpen(false);
                }}
                className="h-8 px-3 text-xs font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF]"
              >
                {pick('Aplicar', 'Apply')}
              </button>
              <button
                type="button"
                onClick={() => setCustomOpen(false)}
                className="h-8 px-2.5 text-xs text-[#64748B] hover:text-[#0F172A]"
              >
                {pick('Cancelar', 'Cancel')}
              </button>
            </div>
          )}
        </div>
      )}

      {warningModal}
    </div>
  );
};
