import React from 'react';
import { FileSpreadsheet } from 'lucide-react';
import type {
  AIModelId,
  ArticleRecord,
  BatchConcurrency,
  CoherenceCriterion,
  ProjectTemplateKind,
  ScoringWeights,
  ValidationFieldKey,
  ValidationQuestion,
} from '../types';
import type { AIProviderId } from '../data/aiModelCatalog';
import { QuestionValidatorView } from './QuestionValidatorView';
import { useI18n } from '../i18n/I18nContext';

interface ArticlesViewProps {
  projectTemplateKind: ProjectTemplateKind;
  researchTopic?: string;
  researchObjective?: string;
  onChangeResearchContext?: (patch: { researchTopic?: string; researchObjective?: string }) => void;
  articles: ArticleRecord[];
  sourceLabel: string;
  activeProvider: AIProviderId;
  aiEnabled: boolean;
  onOpenAiSettings?: () => void;
  selectedModel: AIModelId;
  allowModelFallback: boolean;
  batchConcurrency: BatchConcurrency;
  onChangeModel: (model: AIModelId) => void;
  onChangeAllowFallback: (allow: boolean) => void;
  onChangeBatchConcurrency: (concurrency: BatchConcurrency) => void;
  isSynthesizing: boolean;
  onSelectArticle: (id: string) => void;
  onGenerateSample: (percentage: number) => void;
  onRunSynthesis: () => void;
  onOpenSynthesisStudio?: () => void;
  onGoToImport: () => void;
  onGoToDownload?: () => void;
  onOpenRawViewer?: (article: ArticleRecord) => void;
  // Unified Validator props
  validationQuestions: ValidationQuestion[];
  coherenceCriteria: CoherenceCriterion[];
  scoringWeights: ScoringWeights;
  validationDefaultFields: ValidationFieldKey[];
  validationAutoScrape: boolean;
  onChangeValidationQuestions: (next: ValidationQuestion[]) => void;
  onChangeCoherenceCriteria: (next: CoherenceCriterion[]) => void;
  onChangeScoringWeights: (next: ScoringWeights) => void;
  onChangeValidationDefaultFields: (next: ValidationFieldKey[]) => void;
  onChangeValidationAutoScrape: (next: boolean) => void;
  isEnrichingCitations?: boolean;
  onEnrichCitations?: () => void;
  isValidatingBatch: boolean;
  validationProgress: {
    done: number;
    total: number;
    activeCount: number;
    currentTitle: string;
    downgradedToSingle: boolean;
    effectiveConcurrency: BatchConcurrency;
  };
  onStartValidationBatch: (ids: string[]) => void;
  onStopValidationBatch: () => void;
  onValidateSingle: (article: ArticleRecord) => void;
}

export const ArticlesView: React.FC<ArticlesViewProps> = ({
  projectTemplateKind,
  researchTopic,
  researchObjective,
  onChangeResearchContext,
  articles,
  sourceLabel,
  activeProvider,
  aiEnabled,
  onOpenAiSettings,
  selectedModel,
  allowModelFallback,
  batchConcurrency,
  onChangeModel,
  onChangeAllowFallback,
  onChangeBatchConcurrency,
  isSynthesizing,
  onSelectArticle,
  onGenerateSample,
  onRunSynthesis,
  onOpenSynthesisStudio,
  onGoToImport,
  onGoToDownload,
  onOpenRawViewer,
  validationQuestions,
  coherenceCriteria,
  scoringWeights,
  validationDefaultFields,
  validationAutoScrape,
  onChangeValidationQuestions,
  onChangeCoherenceCriteria,
  onChangeScoringWeights,
  onChangeValidationDefaultFields,
  onChangeValidationAutoScrape,
  isEnrichingCitations,
  onEnrichCitations,
  isValidatingBatch,
  validationProgress,
  onStartValidationBatch,
  onStopValidationBatch,
  onValidateSingle,
}) => {
  const { pick } = useI18n();

  if (articles.length === 0) {
    return (
      <div className="bg-white border border-[#E2E8F0] rounded-lg px-6 py-16 text-center max-w-2xl mx-auto mt-8">
        <FileSpreadsheet className="w-8 h-8 text-[#64748B] mx-auto" />
        <h2 className="mt-4 text-lg font-semibold text-[#0F172A]">
          {pick('Nenhum artigo carregado ainda', 'No articles loaded yet')}
        </h2>
        <p className="mt-1.5 text-sm text-[#475569] max-w-md mx-auto">
          {pick(
            'Conecte sua planilha do Google Sheets ou importe um CSV na Etapa 1 e baixe os artigos na Etapa 2 para iniciar a inspeção e validação.',
            'Connect your Google Sheets spreadsheet or import a CSV in Stage 1 and download articles in Stage 2 to begin inspecting and validating.'
          )}
        </p>
        <button
          type="button"
          onClick={onGoToImport}
          className="mt-6 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] transition-colors whitespace-nowrap"
        >
          {pick('Ir para 1. Importar Planilha', 'Go to 1. Import Spreadsheet')}
        </button>
      </div>
    );
  }

  return (
    <QuestionValidatorView
      projectTemplateKind={projectTemplateKind}
      articles={articles}
      sourceLabel={sourceLabel}
      researchTopic={researchTopic}
      researchObjective={researchObjective}
      onChangeResearchContext={onChangeResearchContext}
      activeProvider={activeProvider}
      aiEnabled={aiEnabled}
      onOpenAiSettings={onOpenAiSettings}
      selectedModel={selectedModel}
      allowModelFallback={allowModelFallback}
      batchConcurrency={batchConcurrency}
      onChangeModel={onChangeModel}
      onChangeAllowFallback={onChangeAllowFallback}
      onChangeBatchConcurrency={onChangeBatchConcurrency}
      isSynthesizing={isSynthesizing}
      onGenerateSample={onGenerateSample}
      onRunSynthesis={onRunSynthesis}
      onOpenSynthesisStudio={onOpenSynthesisStudio}
      onGoToDownload={onGoToDownload}
      onOpenRawViewer={onOpenRawViewer}
      questions={validationQuestions}
      coherenceCriteria={coherenceCriteria}
      scoringWeights={scoringWeights}
      defaultFields={validationDefaultFields}
      autoScrape={validationAutoScrape}
      onChangeQuestions={onChangeValidationQuestions}
      onChangeCoherenceCriteria={onChangeCoherenceCriteria}
      onChangeScoringWeights={onChangeScoringWeights}
      onChangeDefaultFields={onChangeValidationDefaultFields}
      onChangeAutoScrape={onChangeValidationAutoScrape}
      isEnrichingCitations={isEnrichingCitations}
      onEnrichCitations={onEnrichCitations}
      isValidatingBatch={isValidatingBatch}
      validationProgress={validationProgress}
      onStartValidationBatch={onStartValidationBatch}
      onStopValidationBatch={onStopValidationBatch}
      onValidateSingle={onValidateSingle}
      onSelectArticle={onSelectArticle}
    />
  );
};
