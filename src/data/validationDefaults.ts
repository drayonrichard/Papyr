import type { ValidationFieldKey, ValidationQuestion } from '../types';

export interface ValidationFieldOption {
  key: ValidationFieldKey;
  label: string;
  shortLabel: string;
  requiresFullText: boolean;
  hintPt: string;
  hintEn: string;
}

export const VALIDATION_FIELD_OPTIONS: ValidationFieldOption[] = [
  {
    key: 'title',
    label: 'Title',
    shortLabel: 'Title',
    requiresFullText: false,
    hintPt: 'Título do artigo importado da planilha',
    hintEn: 'Article title imported from the spreadsheet',
  },
  {
    key: 'abstract',
    label: 'Abstract',
    shortLabel: 'Abstract',
    requiresFullText: false,
    hintPt: 'Abstract importado da planilha',
    hintEn: 'Abstract imported from the spreadsheet',
  },
  {
    key: 'keywords',
    label: 'Keywords',
    shortLabel: 'Keywords',
    requiresFullText: false,
    hintPt: 'Palavras-chave importadas da planilha',
    hintEn: 'Keywords imported from the spreadsheet',
  },
  {
    key: 'resume',
    label: 'Resume',
    shortLabel: 'Resume',
    requiresFullText: true,
    hintPt: 'Resumo / visão geral extraída do artigo (PDF/HTML) ou da análise',
    hintEn: 'Overview / summary extracted from the article (PDF/HTML) or analysis',
  },
  {
    key: 'conclusion',
    label: 'Conclusion',
    shortLabel: 'Conclusion',
    requiresFullText: true,
    hintPt: 'Seção de conclusão extraída ou colada manualmente',
    hintEn: 'Conclusion section extracted or pasted manually',
  },
  {
    key: 'methodology',
    label: 'Methodology',
    shortLabel: 'Methodology',
    requiresFullText: true,
    hintPt: 'Seção de metodologia / desenho experimental extraída do PDF/HTML ou colada',
    hintEn: 'Methodology / experimental design extracted from PDF/HTML or pasted',
  },
];

export const VALIDATION_FIELD_LABEL_MAP: Record<ValidationFieldKey | 'multiple' | 'none', string> = {
  title: 'Title',
  abstract: 'Abstract',
  keywords: 'Keywords',
  resume: 'Resume',
  conclusion: 'Conclusion',
  methodology: 'Methodology',
  multiple: 'Multiple sections',
  none: 'No evidence found',
};

export const DEFAULT_VALIDATION_FIELDS: ValidationFieldKey[] = [
  'title',
  'abstract',
  'keywords',
  'conclusion',
];

export const LEGACY_PT_DEFAULT_Q1_TEXT =
  'O artigo envolve modelos ou técnicas de Inteligência Artificial Generativa (GenAI / LLMs) aplicados à Engenharia de Software?';
export const LEGACY_PT_DEFAULT_Q2_TEXT =
  'O artigo discute explicitamente como a GenAI apoia, aumenta ou transforma etapas do ciclo de vida de desenvolvimento de software (SDLC) ou o trabalho de engenheiros de software?';

export function createDefaultValidationQuestions(): ValidationQuestion[] {
  return [
    {
      id: 'q-default-1',
      code: 'Q1',
      text: 'Does the article involve Generative AI (GenAI / LLM) models or techniques applied to Software Engineering?',
      criteria:
        'Yes if GenAI/LLMs are a central component of the study; Partial if mentioned only secondarily; No if it relies exclusively on traditional ML/DL or does not involve GenAI.',
      enabled: true,
    },
    {
      id: 'q-default-2',
      code: 'Q2',
      text: 'Does the article explicitly discuss how GenAI supports, augments, or transforms stages of the Software Development Life Cycle (SDLC) or the work of software engineers?',
      criteria:
        'Yes if it analyzes concrete impacts on software development processes or SDLC practices; Partial if it only evaluates an isolated single-task benchmark; No if outside the SDLC scope.',
      enabled: true,
    },
  ];
}

export function getEffectiveQuestionFields(
  question: ValidationQuestion,
  defaultFields: ValidationFieldKey[]
): ValidationFieldKey[] {
  if (Array.isArray(question.fieldsOverride) && question.fieldsOverride.length > 0) {
    return question.fieldsOverride;
  }
  return defaultFields;
}

export function computeValidationSignature(
  questions: ValidationQuestion[],
  defaultFields: ValidationFieldKey[]
): string {
  const active = questions
    .filter((q) => q.enabled && q.text.trim().length > 0)
    .map((q) => ({
      id: q.id,
      code: q.code.trim(),
      text: q.text.trim(),
      criteria: (q.criteria || '').trim(),
      fields: [...getEffectiveQuestionFields(q, defaultFields)].sort(),
    }));
  const normalizedDefaults = [...defaultFields].sort();
  return JSON.stringify({ defaults: normalizedDefaults, active });
}
