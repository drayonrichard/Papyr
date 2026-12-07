import type {
  ArticleRecord,
  CoherenceCriterion,
  CustomSynthesisView,
  PaperScoreBreakdown,
  ScoringWeights,
  ValidationFieldKey,
  ValidationQuestion,
} from '../types';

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
    hintPt: 'Título do artigo importado ou descoberto',
    hintEn: 'Article title imported or discovered',
  },
  {
    key: 'abstract',
    label: 'Abstract',
    shortLabel: 'Abstract',
    requiresFullText: false,
    hintPt: 'Abstract do artigo',
    hintEn: 'Article abstract',
  },
  {
    key: 'keywords',
    label: 'Keywords',
    shortLabel: 'Keywords',
    requiresFullText: false,
    hintPt: 'Palavras-chave do artigo',
    hintEn: 'Article keywords',
  },
  {
    key: 'introduction',
    label: 'Introduction',
    shortLabel: 'Introduction',
    requiresFullText: true,
    hintPt: 'Introdução, motivação e objetivos de pesquisa extraídos do PDF/HTML',
    hintEn: 'Introduction, motivation, and research objectives extracted from PDF/HTML',
  },
  {
    key: 'methodology',
    label: 'Methodology',
    shortLabel: 'Methodology',
    requiresFullText: true,
    hintPt: 'Metodologia, desenho experimental e uso de ferramentas/protocolos',
    hintEn: 'Methodology, experimental design, and tool/protocol usage',
  },
  {
    key: 'results',
    label: 'Results',
    shortLabel: 'Results',
    requiresFullText: true,
    hintPt: 'Resultados empíricos, métricas e dados coletados',
    hintEn: 'Empirical results, metrics, and collected data',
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
];

export const VALIDATION_FIELD_LABEL_MAP: Record<ValidationFieldKey | 'multiple' | 'none', string> = {
  title: 'Title',
  abstract: 'Abstract',
  keywords: 'Keywords',
  introduction: 'Introduction',
  methodology: 'Methodology',
  results: 'Results',
  resume: 'Resume',
  conclusion: 'Conclusion',
  multiple: 'Multiple sections',
  none: 'No evidence found',
};

export const DEFAULT_VALIDATION_FIELDS: ValidationFieldKey[] = [
  'title',
  'abstract',
  'keywords',
  'introduction',
  'methodology',
  'results',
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

export function createDefaultGeneralQuestions(): ValidationQuestion[] {
  return [
    {
      id: 'q-gen-1',
      code: 'Q1',
      text: 'Does the article directly investigate the core topic and research objective of this study?',
      criteria:
        'Yes if the core research question directly addresses the project topic; Partial if tangential; No if out of scope.',
      enabled: true,
    },
    {
      id: 'q-gen-2',
      code: 'Q2',
      text: 'Does the article explicitly detail how the studied tool, intervention, or method was applied and present empirical data or measurable outcomes?',
      criteria:
        'Yes if usage protocol and empirical data/metrics are explicitly reported; Partial if anecdotal or high-level; No if purely conceptual without empirical data.',
      enabled: true,
    },
  ];
}

export function createDefaultCoherenceCriteria(): CoherenceCriterion[] {
  return [
    {
      id: 'coh-1',
      code: 'C1',
      label: 'Research Alignment & Scope',
      description:
        'Verify whether the article directly addresses the project research topic and objective rather than merely mentioning keywords superficially.',
      enabled: true,
    },
    {
      id: 'coh-2',
      code: 'C2',
      label: 'Tool / Method Usage Transparency',
      description:
        'Check whether the paper clearly explains HOW the tool, model, or intervention was configured and applied in practice (protocol, workflow, constraints, or experimental setup).',
      enabled: true,
    },
    {
      id: 'coh-3',
      code: 'C3',
      label: 'Empirical Data & Substantiation',
      description:
        'Check whether concrete empirical data, datasets, participants, metrics, or artifacts are reported from that usage to substantiate claims.',
      enabled: true,
    },
    {
      id: 'coh-4',
      code: 'C4',
      label: 'Methodological Rigor & Interlocking Chain',
      description:
        'Audit whether Introduction/Objectives -> Methodology -> Results -> Conclusion interlock logically without unsupported leaps, cherry-picking, or contradictions.',
      enabled: true,
    },
  ];
}

export const DEFAULT_SCORING_WEIGHTS: ScoringWeights = {
  questionsWeight: 40,
  coherenceWeight: 40,
  citationsWeight: 20,
};

export function createDefaultGeneralViews(): CustomSynthesisView[] {
  return [
    {
      id: 'view-evidence-matrix',
      title: 'Comparative Evidence Matrix',
      description:
        'Cross-study comparison of research objectives, how tools/methods were applied, empirical data collected, key findings, and limitations.',
      kind: 'table',
      columns: [
        {
          id: 'col-method',
          label: 'Methodology & Tool Usage',
          description: 'How the studied tool, model, or method was configured and applied.',
        },
        {
          id: 'col-data',
          label: 'Empirical Data & Context',
          description: 'Dataset, sample size, participants, repositories, or metrics collected.',
        },
        {
          id: 'col-findings',
          label: 'Key Findings',
          description: 'Primary validated outcomes reported by the authors.',
        },
        {
          id: 'col-gaps',
          label: 'Limitations & Coherence Notes',
          description: 'Threats to validity, open challenges, or methodological gaps.',
        },
      ],
      tableEntries: [],
    },
    {
      id: 'view-theme-board',
      title: 'Thematic Synthesis Board',
      description:
        'Organize recurring cross-paper themes into customizable conceptual dimensions or quadrants.',
      kind: 'board',
      buckets: [
        {
          id: 'bkt-strengths',
          title: 'Core Contributions & Gains',
          subtitle: 'Validated improvements, mechanisms, or capabilities.',
        },
        {
          id: 'bkt-methods',
          title: 'Methodological Practices',
          subtitle: 'How instruments, models, or protocols are applied.',
        },
        {
          id: 'bkt-risks',
          title: 'Risks, Biases & Challenges',
          subtitle: 'Empirical pitfalls, failure modes, and constraints.',
        },
        {
          id: 'bkt-agenda',
          title: 'Open Gaps & Future Agenda',
          subtitle: 'Unresolved questions and next research opportunities.',
        },
      ],
      boardEntries: [],
    },
  ];
}

/**
 * Deterministic, transparent 0-100 Composite Paper Score combining:
 * 1) Questions Fit (yes=100, partial=50, no=0)
 * 2) Scientific Coherence (coherent=100, partial=50, incoherent=0 across dimensions)
 * 3) Year-Normalized Citation Impact (log-scaled citations/year so recent papers aren't unfairly penalized)
 *
 * When a component has no data yet (e.g. missing citations or no coherence evaluated yet),
 * its weight is proportionally redistributed across available components.
 */
export function computePaperScore(
  article: ArticleRecord,
  weights: ScoringWeights = DEFAULT_SCORING_WEIGHTS
): PaperScoreBreakdown | undefined {
  const answers = article.questionValidation?.answers || [];
  const coherence = article.questionValidation?.coherence;

  let questionsScore: number | null = null;
  if (answers.length > 0) {
    const sum = answers.reduce(
      (acc, ans) => acc + (ans.verdict === 'yes' ? 100 : ans.verdict === 'partial' ? 50 : 0),
      0
    );
    questionsScore = Math.round(sum / answers.length);
  }

  let coherenceScore: number | null = null;
  if (coherence) {
    if (coherence.dimensions && coherence.dimensions.length > 0) {
      const sum = coherence.dimensions.reduce(
        (acc, dim) => acc + (dim.status === 'coherent' ? 100 : dim.status === 'partial' ? 50 : 0),
        0
      );
      coherenceScore = Math.round(sum / coherence.dimensions.length);
    } else {
      coherenceScore =
        coherence.overallStatus === 'coherent'
          ? 100
          : coherence.overallStatus === 'partial'
          ? 50
          : 0;
    }
  }

  let citationScore: number | null = null;
  let citationCountUsed: number | null = null;
  if (typeof article.citationCount === 'number' && Number.isFinite(article.citationCount)) {
    citationCountUsed = Math.max(0, Math.floor(article.citationCount));
    const currentYear = new Date().getFullYear();
    const pubYear = Number(article.year);
    const ageYears =
      Number.isFinite(pubYear) && pubYear >= 1950 && pubYear <= currentYear + 1
        ? Math.max(1, currentYear - pubYear + 1)
        : 2;
    const citationsPerYear = citationCountUsed / ageYears;
    // Log scale: ~100 cites/yr saturates near 100; 10 cites/yr ~ 52; 1 cite/yr ~ 15; 0 cites = 0
    citationScore = Math.min(100, Math.round((Math.log10(1 + citationsPerYear) / Math.log10(101)) * 100));
  }

  const rawQ = questionsScore !== null ? Math.max(0, weights.questionsWeight) : 0;
  const rawC = coherenceScore !== null ? Math.max(0, weights.coherenceWeight) : 0;
  const rawCit = citationScore !== null ? Math.max(0, weights.citationsWeight) : 0;
  const weightSum = rawQ + rawC + rawCit;

  if (weightSum <= 0) {
    return undefined;
  }

  const effQ = rawQ / weightSum;
  const effC = rawC / weightSum;
  const effCit = rawCit / weightSum;

  const totalScore = Math.round(
    (questionsScore ?? 0) * effQ + (coherenceScore ?? 0) * effC + (citationScore ?? 0) * effCit
  );

  return {
    totalScore: Math.max(0, Math.min(100, totalScore)),
    questionsScore,
    coherenceScore,
    citationScore,
    citationCountUsed,
    effectiveWeights: {
      questionsWeight: Math.round(effQ * 100),
      coherenceWeight: Math.round(effC * 100),
      citationsWeight: Math.round(effCit * 100),
    },
    computedAt: new Date().toISOString(),
  };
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
  defaultFields: ValidationFieldKey[],
  coherenceCriteria?: CoherenceCriterion[]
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
  const activeCoh = (coherenceCriteria || [])
    .filter((c) => c.enabled && c.label.trim().length > 0)
    .map((c) => ({
      id: c.id,
      code: c.code.trim(),
      label: c.label.trim(),
      description: c.description.trim(),
    }));
  const normalizedDefaults = [...defaultFields].sort();
  return JSON.stringify({ defaults: normalizedDefaults, active, activeCoh });
}
