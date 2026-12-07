import {
  ALL_GEMINI_MODEL_IDS,
  type ArticleRecord,
  type CoherenceCriterion,
  type CustomSynthesisView,
  type DiscussionScope,
  type GeminiModelId,
  type ResearchProject,
  type ResearchWorkspaceState,
  type TetradQuadrant,
  type ValidationQuestion,
  type ValidationVerdict,
} from '../types';
import { BASELINE_AUGMENTATION_TABLE, BASELINE_TETRAD, TETRAD_QUADRANT_META } from '../data/baseline';
import {
  createDefaultValidationQuestions,
  DEFAULT_VALIDATION_FIELDS,
  VALIDATION_FIELD_LABEL_MAP,
} from '../data/validationDefaults';
import { sanitizeExternalHref } from './sheetParser';
import { isStructuredTetradTemplate } from './projectDb';

const SCOPE_LABELS: Record<DiscussionScope, string> = {
  broader_discussion: 'Broader Discussion',
  single_task: 'Single Statements or Tasks',
  out_of_scope: 'Out of Scope',
};

const VERDICT_LABELS: Record<ValidationVerdict, string> = {
  yes: 'Yes',
  partial: 'Partial',
  no: 'No',
};

const FORMULA_TRIGGER_REGEX = /^[=+\-@\t\r]/;

function escapeCsvCell(value: string): string {
  const normalized = String(value ?? '').replace(/\r?\n/g, ' ');
  // Neutralize spreadsheet formula injection when opened in Excel or Google Sheets
  const safe = FORMULA_TRIGGER_REGEX.test(normalized.trimStart())
    ? `'${normalized}`
    : normalized;
  if (safe.includes('"') || safe.includes(',') || safe.includes(';')) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function generateArticlesCsv(articles: ArticleRecord[]): string {
  const headers = [
    'Row',
    'ID',
    'Title',
    'Authors',
    'Year',
    'Venue',
    'DOI',
    'Citations',
    'Composite Score',
    'Questions Score',
    'Coherence Score',
    'Citation Score',
    'Coherence Status',
    'Coherence Summary',
    'Original URL',
    'Resolved URL',
    'Status',
    'Content Source',
    'In Sample',
    'Manually Verified',
    'Reviewer Note',
    'Screening Q1',
    'Q1 Justification',
    'Screening Q2',
    'Q2 Justification',
    'Discussion Scope',
    'Coherence Warning',
    'Analysis Model',
    'Conclusion Summary',
    'Key Points',
    'Domain Phases',
    'Tetrad Signals',
    'Synthesized Table Signals',
    'Introduction Text',
    'Methodology Text',
    'Results Text',
    'Conclusion Text',
  ];

  const rows = articles.map((a) => {
    const cls = a.analysis?.classification;
    const coh = a.questionValidation?.coherence;
    const sc = a.scoreBreakdown;
    return [
      String(a.rowIndex),
      a.id,
      a.title,
      a.authors,
      a.year,
      a.venue,
      a.doi,
      typeof a.citationCount === 'number' ? String(a.citationCount) : '',
      sc ? String(sc.totalScore) : '',
      sc && sc.questionsScore !== null ? String(sc.questionsScore) : '',
      sc && sc.coherenceScore !== null ? String(sc.coherenceScore) : '',
      sc && sc.citationScore !== null ? String(sc.citationScore) : '',
      coh?.overallStatus || '',
      coh?.overallSummary || '',
      a.url,
      a.resolvedUrl || '',
      a.scrapeStatus,
      a.contentSource,
      a.inSample ? 'Yes' : 'No',
      a.manuallyVerified ? 'Yes' : 'No',
      a.reviewerNote || '',
      cls ? (cls.q1Pass ? 'Pass' : 'Fail') : '',
      cls?.q1Justification || '',
      cls ? (cls.q2Pass ? 'Pass' : 'Fail') : '',
      cls?.q2Justification || '',
      cls ? SCOPE_LABELS[cls.discussionScope] : '',
      a.analysis?.coherenceWarning || '',
      a.analysis?.modelUsed || '',
      a.analysis?.summary || '',
      (a.analysis?.keyPoints || []).join(' | '),
      (a.analysis?.sdlcPhases || []).join('; '),
      (a.analysis?.tetradSignals || [])
        .map((s) => `[${s.quadrant.toUpperCase()} / ${s.relation}] ${s.item}`)
        .join(' | '),
      (a.analysis?.tableSignals || [])
        .map((t) => `${t.code}${t.requiresTextUpdate ? ' (Update)' : ''}`)
        .join('; '),
      (a.introductionText || '').slice(0, 2000),
      (a.methodologyText || '').slice(0, 2000),
      (a.resultsText || '').slice(0, 2000),
      a.conclusionText.slice(0, 2500),
    ];
  });

  const lines = [headers, ...rows].map((r) => r.map(escapeCsvCell).join(','));
  return '\uFEFF' + lines.join('\r\n');
}

export function generateValidationMatrixCsv(
  articles: ArticleRecord[],
  questions: ValidationQuestion[],
  coherenceCriteria: CoherenceCriterion[] = []
): string {
  const activeQuestions = questions.filter((q) => q.enabled && q.text.trim().length > 0);
  const activeCriteria = coherenceCriteria.filter((c) => c.enabled && c.label.trim().length > 0);
  const headers: string[] = [
    'Row',
    'ID',
    'Title',
    'Authors',
    'Year',
    'Venue',
    'DOI',
    'Citations',
    'Composite Score',
    'Validation Status',
    'Overall Coherence',
    'Coherence Summary',
    'Coherence Gaps',
    'Evaluated Sections',
    'Model',
  ];

  for (const q of activeQuestions) {
    headers.push(
      `${q.code} Verdict`,
      `${q.code} Justification`,
      `${q.code} Cited Excerpt`,
      `${q.code} Source Section`
    );
  }

  for (const c of activeCriteria) {
    headers.push(`${c.code} Status`, `${c.code} Justification`, `${c.code} Section`);
  }

  const rows = articles.map((a) => {
    const val = a.questionValidation;
    const coh = val?.coherence;
    const baseCols = [
      String(a.rowIndex),
      a.id,
      a.title,
      a.authors,
      a.year,
      a.venue,
      a.doi,
      typeof a.citationCount === 'number' ? String(a.citationCount) : '',
      a.scoreBreakdown ? String(a.scoreBreakdown.totalScore) : '',
      val?.status === 'completed'
        ? 'Validated'
        : val?.status === 'error'
        ? 'Error'
        : 'Pending',
      coh?.overallStatus || '',
      coh?.overallSummary || '',
      (coh?.coherenceGaps || []).join(' | '),
      (val?.fieldsEvaluated || []).map((f) => VALIDATION_FIELD_LABEL_MAP[f]).join('; '),
      val?.modelUsed || '',
    ];

    for (const q of activeQuestions) {
      const ans = val?.answers?.find((item) => item.questionId === q.id);
      baseCols.push(
        ans ? VERDICT_LABELS[ans.verdict] : '',
        ans?.justification || '',
        ans?.evidenceQuote || '',
        ans?.evidenceSection ? VALIDATION_FIELD_LABEL_MAP[ans.evidenceSection] : ''
      );
    }

    for (const c of activeCriteria) {
      const dim = coh?.dimensions?.find(
        (d) => d.criterionId === c.id || d.code.toUpperCase() === c.code.toUpperCase()
      );
      baseCols.push(
        dim?.status || '',
        dim?.justification || '',
        dim?.evidenceSection ? VALIDATION_FIELD_LABEL_MAP[dim.evidenceSection] : ''
      );
    }

    return baseCols;
  });

  const lines = [headers, ...rows].map((r) => r.map(escapeCsvCell).join(','));
  return '\uFEFF' + lines.join('\r\n');
}

export function generateCustomViewCsv(view: CustomSynthesisView): string {
  if (view.kind === 'table') {
    const cols = view.columns || [];
    const headers = ['Code', 'Article ID', 'Title', ...cols.map((c) => c.label), 'Rationale', 'Decision'];
    const rows = (view.tableEntries || []).map((entry) => {
      const activeCells =
        entry.decision === 'pending' && entry.proposedCells ? entry.proposedCells : entry.cells;
      return [
        entry.code,
        entry.articleId || '',
        entry.title,
        ...cols.map((c) => activeCells[c.id] || ''),
        entry.rationale || '',
        entry.decision,
      ];
    });
    const lines = [headers, ...rows].map((r) => r.map(escapeCsvCell).join(','));
    return '\uFEFF' + lines.join('\r\n');
  }

  const bucketMap = new Map((view.buckets || []).map((b) => [b.id, b.title]));
  const headers = ['Bucket', 'Category', 'Item', 'Status', 'Accepted', 'Explanation', 'Supporting Articles'];
  const rows = (view.boardEntries || []).map((item) => [
    bucketMap.get(item.bucketId) || item.bucketId,
    item.category || '',
    item.label,
    item.status,
    item.accepted ? 'Yes' : 'No',
    item.explanation,
    item.supportingArticleIds.join('; '),
  ]);
  const lines = [headers, ...rows].map((r) => r.map(escapeCsvCell).join(','));
  return '\uFEFF' + lines.join('\r\n');
}

function formatArticleRef(id: string, articleMap: Map<string, ArticleRecord>): string {
  const a = articleMap.get(id);
  if (!a) return `[${id}]`;
  const shortTitle = a.title.length > 70 ? `${a.title.slice(0, 67)}...` : a.title;
  return `[${a.id}] ${shortTitle}${a.year ? ` (${a.year})` : ''}`;
}

export function generateSynthesisMarkdown(
  state: ResearchWorkspaceState | ResearchProject
): string {
  const project = 'templateKind' in state ? state : null;
  const isStructured = !project || isStructuredTetradTemplate(project.templateKind);
  const articleMap = new Map(state.articles.map((a) => [a.id, a]));
  const total = state.articles.length;
  const analyzed = state.articles.filter((a) => a.analysis);
  const classified = analyzed.filter((a) => a.analysis?.classification);
  const validatedArticles = state.articles.filter(
    (a) => a.questionValidation?.status === 'completed'
  );
  const paywall = state.articles.filter((a) => a.scrapeStatus === 'paywall');
  const sampled = state.articles.filter((a) => a.inSample);
  const verified = state.articles.filter((a) => a.manuallyVerified);

  const lines: string[] = [];
  lines.push(
    `# ${
      project
        ? `${project.name} — Systematic Synthesis Report`
        : 'Systematic Review Update Report — GenAI Copilots in SDLC'
    }`
  );
  lines.push('');
  if (project?.researchTopic) {
    lines.push(`- **Research Topic:** ${project.researchTopic}`);
  }
  if (project?.researchObjective) {
    lines.push(`- **Research Objective:** ${project.researchObjective}`);
  }
  lines.push(
    `- **Repository:** [Papyr](https://github.com/drayonrichard/Papyr)`
  );
  lines.push(`- **Article Source:** ${state.sourceLabel || 'Imported dataset'}`);
  lines.push(`- **Export Date:** ${new Date().toISOString()}`);
  lines.push(`- **Total Articles Listed:** ${total}`);
  lines.push(`- **Unified Validator Completed:** ${validatedArticles.length}`);
  if (isStructured && analyzed.length > 0) {
    lines.push(`- **AI-Analyzed Conclusions:** ${analyzed.length}`);
    if (classified.length > 0) {
      lines.push(`- **Screened Articles:** ${classified.length}`);
    }
  }
  lines.push(`- **Pending / Paywall:** ${paywall.length}`);
  lines.push(
    `- **Manual Sample Inspection:** ${verified.length} verified out of ${sampled.length} sampled`
  );
  lines.push('');

  // Scientific Coherence & Composite Score Summary
  const scoredArticles = state.articles
    .filter((a) => Boolean(a.scoreBreakdown))
    .sort((a, b) => (b.scoreBreakdown?.totalScore ?? 0) - (a.scoreBreakdown?.totalScore ?? 0));

  if (validatedArticles.length > 0) {
    const coherentCount = validatedArticles.filter(
      (a) => a.questionValidation?.coherence?.overallStatus === 'coherent'
    ).length;
    const partialCohCount = validatedArticles.filter(
      (a) => a.questionValidation?.coherence?.overallStatus === 'partial'
    ).length;
    const incoherentCount = validatedArticles.filter(
      (a) => a.questionValidation?.coherence?.overallStatus === 'incoherent'
    ).length;

    lines.push(`## Scientific Coherence & Validation Overview`);
    lines.push('');
    lines.push(
      `- **Coherence Distribution:** Coherent (**${coherentCount}**) · Partial (**${partialCohCount}**) · Incoherent (**${incoherentCount}**)`
    );

    const activeQuestions = (state.validationQuestions || []).filter(
      (q) => q.enabled && q.text.trim().length > 0
    );
    for (const q of activeQuestions) {
      const yesCount = validatedArticles.filter(
        (a) => a.questionValidation?.answers.find((x) => x.questionId === q.id)?.verdict === 'yes'
      ).length;
      const partialCount = validatedArticles.filter(
        (a) =>
          a.questionValidation?.answers.find((x) => x.questionId === q.id)?.verdict === 'partial'
      ).length;
      const noCount = validatedArticles.filter(
        (a) => a.questionValidation?.answers.find((x) => x.questionId === q.id)?.verdict === 'no'
      ).length;
      lines.push(
        `- **${q.code}:** ${q.text} — Yes: **${yesCount}** · Partial: **${partialCount}** · No: **${noCount}**`
      );
    }
    lines.push('');
  }

  if (scoredArticles.length > 0) {
    lines.push(`## Top Ranked Papers (Composite Score)`);
    lines.push('');
    lines.push(`| ID | Row | Title | Year | Citations | Coherence | Score |`);
    lines.push(`| --- | --- | --- | --- | --- | --- | --- |`);
    for (const a of scoredArticles.slice(0, 30)) {
      const safeTitle = a.title.replace(/\|/g, '\\|').slice(0, 90);
      lines.push(
        `| ${a.id} | ${a.rowIndex} | ${safeTitle} | ${a.year || '—'} | ${
          typeof a.citationCount === 'number' ? a.citationCount : '—'
        } | ${a.questionValidation?.coherence?.overallStatus || '—'} | **${
          a.scoreBreakdown?.totalScore ?? 0
        }** |`
      );
    }
    lines.push('');
  }

  // Custom Synthesis Studio Views (Generalist or Amalfitano extras)
  if (project && project.customViews && project.customViews.length > 0) {
    const populatedViews = project.customViews.filter(
      (v) =>
        (v.kind === 'table' && (v.tableEntries || []).length > 0) ||
        (v.kind === 'board' && (v.boardEntries || []).length > 0)
    );
    if (populatedViews.length > 0) {
      lines.push(`## Custom Synthesis Views`);
      lines.push('');
      for (const view of populatedViews) {
        lines.push(`### ${view.title}`);
        if (view.description) {
          lines.push(`*${view.description}*`);
        }
        lines.push('');
        if (view.changeSummary) {
          lines.push(view.changeSummary);
          lines.push('');
        }

        if (view.kind === 'table' && view.columns && view.tableEntries) {
          lines.push(
            `| Article | ${view.columns.map((c) => c.label.replace(/\|/g, '\\|')).join(' | ')} |`
          );
          lines.push(`| --- | ${view.columns.map(() => '---').join(' | ')} |`);
          for (const row of view.tableEntries) {
            const cells =
              row.decision === 'pending' && row.proposedCells ? row.proposedCells : row.cells;
            const vals = view.columns.map((c) => (cells[c.id] || '—').replace(/\|/g, '\\|'));
            lines.push(`| **${row.code}** ${row.title.replace(/\|/g, '\\|').slice(0, 60)} | ${vals.join(' | ')} |`);
          }
          lines.push('');
        } else if (view.kind === 'board' && view.buckets && view.boardEntries) {
          for (const bucket of view.buckets) {
            const items = view.boardEntries.filter((e) => e.bucketId === bucket.id && e.accepted);
            lines.push(`#### ${bucket.title}`);
            if (items.length === 0) {
              lines.push(`- *(No accepted items)*`);
            } else {
              for (const item of items) {
                const refs = item.supportingArticleIds.length
                  ? ` (${item.supportingArticleIds.join(', ')})`
                  : '';
                lines.push(`- **${item.label}**${refs}: ${item.explanation}`);
              }
            }
            lines.push('');
          }
        }
      }
    }
  }

  // Structured Synthesis Sections (McLuhan Tetrad + Synthesized Points Table)
  if (isStructured) {
    if (classified.length > 0) {
      const q1Passed = classified.filter((a) => a.analysis!.classification!.q1Pass).length;
      const q2Passed = classified.filter((a) => a.analysis!.classification!.q2Pass).length;
      const broader = classified.filter(
        (a) => a.analysis!.classification!.discussionScope === 'broader_discussion'
      ).length;
      const singleTask = classified.filter(
        (a) => a.analysis!.classification!.discussionScope === 'single_task'
      ).length;
      const outScope = classified.filter(
        (a) => a.analysis!.classification!.discussionScope === 'out_of_scope'
      ).length;

      lines.push(`## Screening Summary`);
      lines.push('');
      lines.push(
        `- **Q1 & Q2 Criteria:** Q1 passed: ${q1Passed}/${classified.length} · Q2 passed: ${q2Passed}/${classified.length}`
      );
      lines.push(
        `- **Discussion Scope:** Broader Discussion (${broader}) · Single Statements or Tasks (${singleTask}) · Out of Scope (${outScope})`
      );
      lines.push('');
    }

    if (state.tetrad.length > 0) {
      const tetradSubject = project?.researchTopic || project?.name || 'Structured Synthesis';
      lines.push(`## McLuhan Tetrad — ${tetradSubject}`);
      lines.push('');
      if (state.tetradChangeSummary) {
        lines.push(`### Summary of Tetrad Synthesis`);
        lines.push('');
        lines.push(state.tetradChangeSummary);
        lines.push('');
      }

    const quadrants: TetradQuadrant[] = ['enhances', 'reverses', 'retrieves', 'obsolesces'];
    for (const q of quadrants) {
      const meta = TETRAD_QUADRANT_META[q];
      const items = state.tetrad.filter((it) => it.quadrant === q && it.accepted);
      lines.push(`### ${meta.title}`);
      lines.push('');

      if (q === 'enhances') {
        const categories = Array.from(new Set(items.map((i) => i.category || 'Other')));
        for (const cat of categories) {
          lines.push(`#### ${cat}`);
          const catItems = items.filter((i) => (i.category || 'Other') === cat);
          for (const it of catItems) {
            const tag =
              it.status === 'new'
                ? ' **(NEW)**'
                : it.status === 'updated'
                ? ' **(UPDATED)**'
                : it.status === 'reinforced'
                ? ' *(reinforced)*'
                : '';
            const refs = [
              it.baselineRefs,
              it.supportingArticleIds.length ? `+ ${it.supportingArticleIds.join(', ')}` : '',
            ]
              .filter(Boolean)
              .join(' ');
            lines.push(`- ${it.label}${refs ? ` ${refs}` : ''}${tag}`);
          }
          lines.push('');
        }
      } else {
        for (const it of items) {
          const tag =
            it.status === 'new'
              ? ' **(NEW)**'
              : it.status === 'updated'
              ? ' **(UPDATED)**'
              : it.status === 'reinforced'
              ? ' *(reinforced)*'
              : '';
          const refs = [
            it.baselineRefs,
            it.supportingArticleIds.length ? `+ ${it.supportingArticleIds.join(', ')}` : '',
          ]
            .filter(Boolean)
            .join(' ');
          lines.push(`- ${it.label}${refs ? ` ${refs}` : ''}${tag}`);
        }
        lines.push('');
      }
    }

    const modifiedTetradItems = state.tetrad.filter(
      (it) => it.accepted && (it.status === 'new' || it.status === 'updated')
    );
    lines.push(`### Detailed Explanation of Tetrad Changes`);
    lines.push('');
    if (modifiedTetradItems.length === 0) {
      lines.push(
        'No new or structurally modified items were confirmed in the Tetrad beyond the baseline concepts.'
      );
      lines.push('');
    } else {
      for (const it of modifiedTetradItems) {
        lines.push(
          `- **${TETRAD_QUADRANT_META[it.quadrant].title} — ${it.label}** (${
            it.status === 'new' ? 'New item' : 'Updated item'
          }): ${it.changeExplanation || 'No rationale recorded.'}`
        );
        if (it.supportingArticleIds.length > 0) {
          lines.push(
            `  - *Supporting articles:* ${it.supportingArticleIds
              .map((id) => formatArticleRef(id, articleMap))
              .join('; ')}`
          );
        }
      }
      lines.push('');
    }
    }

    if (state.augmentationTable.length > 0) {
      lines.push(`## Synthesized Points Table`);
      lines.push('');
      if (state.tableChangeSummary) {
        lines.push(state.tableChangeSummary);
        lines.push('');
      }

      lines.push(`| Synthesized Dimension / Point | Tetrad Source | Challenge | Opportunity |`);
      lines.push(`| --- | --- | --- | --- |`);
      for (const row of state.augmentationTable) {
        const useProposed =
          row.decision === 'accepted' ||
          row.decision === 'edited' ||
          (row.decision === 'pending' && Boolean(row.proposedChallenge || row.proposedOpportunity));
        const source = (row.tetradSource || '—').replace(/\|/g, '\\|');
        const challenge = (
          (useProposed ? row.proposedChallenge : row.originalChallenge) ||
          row.originalChallenge ||
          '—'
        ).replace(/\|/g, '\\|');
        const opportunity = (
          (useProposed ? row.proposedOpportunity : row.originalOpportunity) ||
          row.originalOpportunity ||
          '—'
        ).replace(/\|/g, '\\|');
        lines.push(`| **${row.code}. ${row.form}** | ${source} | ${challenge} | ${opportunity} |`);
      }
      lines.push('');
    }
  }

  // Per-Article Evidence & Coherence Appendix
  const appendixArticles = state.articles.filter(
    (a) => a.analysis || a.questionValidation?.status === 'completed'
  );
  if (appendixArticles.length > 0) {
    lines.push(`## Article Evidence & Scientific Coherence Appendix (${appendixArticles.length})`);
    lines.push('');
    for (const a of appendixArticles) {
      lines.push(`### [${a.id}] (Row ${a.rowIndex}) ${a.title}`);
      lines.push(
        `> ${[
          a.authors,
          a.year,
          a.venue,
          typeof a.citationCount === 'number' ? `Citations: ${a.citationCount}` : '',
          a.scoreBreakdown ? `Score: ${a.scoreBreakdown.totalScore}/100` : '',
          a.doi ? `DOI: ${a.doi}` : '',
        ]
          .filter(Boolean)
          .join(' · ')}`
      );
      lines.push('');
      if (a.questionValidation?.coherence) {
        const coh = a.questionValidation.coherence;
        lines.push(`**Scientific Coherence (${coh.overallStatus.toUpperCase()}):** ${coh.overallSummary}`);
        if (coh.coherenceGaps.length > 0) {
          lines.push(`- **Coherence Gaps:** ${coh.coherenceGaps.join('; ')}`);
        }
        lines.push('');
      }
      if (a.analysis) {
        lines.push(`**Conclusion summary:** ${a.analysis.summary}`);
        lines.push('');
        if (a.analysis.keyPoints.length > 0) {
          for (const kp of a.analysis.keyPoints) {
            lines.push(`- ${kp}`);
          }
          lines.push('');
        }
      }
    }
  }

  return lines.join('\n');
}

export function downloadTextFile(content: string, filename: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface WorkspaceBackupPayload {
  schemaVersion: 1;
  app: 'papyr' | 'sinteze-sdlc';
  exportedAt: string;
  workspace: ResearchWorkspaceState;
}

export interface ParsedBackupResult {
  ok: true;
  exportedAt: string;
  workspace: ResearchWorkspaceState;
  stats: {
    totalArticles: number;
    analyzedArticles: number;
    validatedArticles: number;
    questionsCount: number;
  };
}

export interface ParsedBackupError {
  ok: false;
  error: string;
}

const MAX_BACKUP_BYTES = 15 * 1024 * 1024; // 15 MB
const MAX_BACKUP_ARTICLES = 2000;
const VALID_SCRAPE_STATUSES = new Set<ArticleRecord['scrapeStatus']>([
  'pending',
  'completed',
  'paywall',
  'error',
]);
const VALID_CONTENT_SOURCES = new Set<ArticleRecord['contentSource']>([
  'none',
  'direct_html',
  'direct_pdf',
  'openalex_oa',
  'arxiv',
  'manual_pdf',
  'manual_text',
  'abstract_only',
]);

/**
 * Serializes only non-sensitive local research state into a versioned JSON snapshot.
 * Never includes API keys, tokens, or credentials.
 */
export function generateWorkspaceBackupJson(state: ResearchWorkspaceState): string {
  const payload: WorkspaceBackupPayload = {
    schemaVersion: 1,
    app: 'papyr',
    exportedAt: new Date().toISOString(),
    workspace: {
      sourceLabel: state.sourceLabel || '',
      spreadsheetId: state.spreadsheetId,
      selectedSheet: state.selectedSheet,
      selectedModel:
        state.selectedModel &&
        (ALL_GEMINI_MODEL_IDS as readonly string[]).includes(state.selectedModel)
          ? state.selectedModel
          : 'gemini-4-hydrogen',
      allowModelFallback: state.allowModelFallback !== false,
      batchConcurrency:
        state.batchConcurrency === 1 || state.batchConcurrency === 3 ? state.batchConcurrency : 2,
      articles: state.articles,
      tetrad: state.tetrad,
      augmentationTable: state.augmentationTable,
      lastSynthesizedAt: state.lastSynthesizedAt,
      tetradChangeSummary: state.tetradChangeSummary,
      tableChangeSummary: state.tableChangeSummary,
      validationQuestions: state.validationQuestions,
      validationDefaultFields: state.validationDefaultFields,
      validationAutoScrape: state.validationAutoScrape,
    },
  };
  return JSON.stringify(payload, null, 2);
}

export function parseAndValidateWorkspaceBackup(
  rawText: string
): ParsedBackupResult | ParsedBackupError {
  if (!rawText || !rawText.trim()) {
    return { ok: false, error: 'O arquivo JSON selecionado está vazio.' };
  }
  if (rawText.length > MAX_BACKUP_BYTES) {
    return { ok: false, error: 'O arquivo de backup excede o limite de 15 MB.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: 'Arquivo JSON inválido ou corrompido.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Formato de backup inválido: objeto raiz esperado.' };
  }

  const root = parsed as Record<string, unknown>;
  const rawWorkspace =
    (root.app === 'papyr' || root.app === 'sinteze-sdlc') &&
    root.workspace &&
    typeof root.workspace === 'object'
      ? (root.workspace as Record<string, unknown>)
      : Array.isArray(root.articles)
      ? root
      : null;

  if (!rawWorkspace || !Array.isArray(rawWorkspace.articles)) {
    return {
      ok: false,
      error: 'Este arquivo JSON não corresponde a um backup válido do Papyr.',
    };
  }

  if (rawWorkspace.articles.length > MAX_BACKUP_ARTICLES) {
    return {
      ok: false,
      error: `O backup ultrapassa o limite máximo permitido de ${MAX_BACKUP_ARTICLES} artigos.`,
    };
  }

  const sanitizedArticles: ArticleRecord[] = [];
  for (let i = 0; i < rawWorkspace.articles.length; i++) {
    const item = rawWorkspace.articles[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const rawUrl = typeof rec.url === 'string' ? rec.url.trim() : '';
    const rawResolved = typeof rec.resolvedUrl === 'string' ? rec.resolvedUrl.trim() : '';
    const safeUrl = rawUrl ? sanitizeExternalHref(rawUrl) || '' : '';
    const safeResolved = rawResolved ? sanitizeExternalHref(rawResolved) || undefined : undefined;
    const rawStatus = String(rec.scrapeStatus || 'pending') as ArticleRecord['scrapeStatus'];
    const rawSource = String(rec.contentSource || 'none') as ArticleRecord['contentSource'];
    const conclusionText = typeof rec.conclusionText === 'string' ? rec.conclusionText : '';

    sanitizedArticles.push({
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim().slice(0, 64) : `ART-${i + 1}`,
      rowIndex:
        typeof rec.rowIndex === 'number' && Number.isFinite(rec.rowIndex) ? rec.rowIndex : i + 2,
      title:
        typeof rec.title === 'string' && rec.title.trim()
          ? rec.title.trim().slice(0, 1000)
          : `Artigo ${i + 1}`,
      authors: typeof rec.authors === 'string' ? rec.authors.slice(0, 1000) : '',
      year: typeof rec.year === 'string' ? rec.year.slice(0, 32) : '',
      venue: typeof rec.venue === 'string' ? rec.venue.slice(0, 500) : '',
      abstract: typeof rec.abstract === 'string' ? rec.abstract.slice(0, 15000) : '',
      keywords: typeof rec.keywords === 'string' ? rec.keywords.slice(0, 2000) : '',
      doi: typeof rec.doi === 'string' ? rec.doi.slice(0, 256) : '',
      url: safeUrl,
      resolvedUrl: safeResolved,
      scrapeStatus: VALID_SCRAPE_STATUSES.has(rawStatus) ? rawStatus : 'pending',
      contentSource: VALID_CONTENT_SOURCES.has(rawSource) ? rawSource : 'none',
      scrapeNote: typeof rec.scrapeNote === 'string' ? rec.scrapeNote.slice(0, 1000) : undefined,
      conclusionText,
      methodologyText:
        typeof rec.methodologyText === 'string' ? rec.methodologyText : undefined,
      resumeText: typeof rec.resumeText === 'string' ? rec.resumeText : undefined,
      analysis:
        rec.analysis && typeof rec.analysis === 'object' && !Array.isArray(rec.analysis)
          ? (rec.analysis as ArticleRecord['analysis'])
          : undefined,
      questionValidation:
        rec.questionValidation &&
        typeof rec.questionValidation === 'object' &&
        !Array.isArray(rec.questionValidation)
          ? (rec.questionValidation as ArticleRecord['questionValidation'])
          : undefined,
      inSample: Boolean(rec.inSample),
      manuallyVerified: Boolean(rec.manuallyVerified),
      reviewerNote: typeof rec.reviewerNote === 'string' ? rec.reviewerNote.slice(0, 3000) : '',
    });
  }

  const tetrad =
    Array.isArray(rawWorkspace.tetrad) && rawWorkspace.tetrad.length > 0
      ? (rawWorkspace.tetrad as ResearchWorkspaceState['tetrad'])
      : BASELINE_TETRAD.map((item) => ({ ...item, supportingArticleIds: [] }));

  const augmentationTable =
    Array.isArray(rawWorkspace.augmentationTable) && rawWorkspace.augmentationTable.length > 0
      ? (rawWorkspace.augmentationTable as ResearchWorkspaceState['augmentationTable'])
      : BASELINE_AUGMENTATION_TABLE.map((row) => ({ ...row, supportingArticleIds: [] }));

  const validationQuestions = Array.isArray(rawWorkspace.validationQuestions)
    ? (rawWorkspace.validationQuestions as ValidationQuestion[]).filter(
        (q) => q && typeof q.id === 'string' && typeof q.text === 'string'
      )
    : createDefaultValidationQuestions();

  const workspace: ResearchWorkspaceState = {
    sourceLabel:
      typeof rawWorkspace.sourceLabel === 'string'
        ? rawWorkspace.sourceLabel.slice(0, 300)
        : 'Backup Restaurado',
    spreadsheetId:
      typeof rawWorkspace.spreadsheetId === 'string'
        ? rawWorkspace.spreadsheetId.slice(0, 120)
        : undefined,
    selectedSheet:
      typeof rawWorkspace.selectedSheet === 'string'
        ? rawWorkspace.selectedSheet.slice(0, 150)
        : undefined,
    selectedModel:
      rawWorkspace.selectedModel === 'gemini-3.1-flash-lite'
        ? 'gemini-3.5-flash-lite'
        : typeof rawWorkspace.selectedModel === 'string' &&
          (ALL_GEMINI_MODEL_IDS as readonly string[]).includes(rawWorkspace.selectedModel)
        ? (rawWorkspace.selectedModel as GeminiModelId)
        : 'gemini-4-hydrogen',
    allowModelFallback: rawWorkspace.allowModelFallback !== false,
    batchConcurrency:
      rawWorkspace.batchConcurrency === 1 || rawWorkspace.batchConcurrency === 3
        ? rawWorkspace.batchConcurrency
        : 2,
    articles: sanitizedArticles,
    tetrad,
    augmentationTable,
    lastSynthesizedAt:
      typeof rawWorkspace.lastSynthesizedAt === 'string'
        ? rawWorkspace.lastSynthesizedAt
        : undefined,
    tetradChangeSummary:
      typeof rawWorkspace.tetradChangeSummary === 'string'
        ? rawWorkspace.tetradChangeSummary
        : undefined,
    tableChangeSummary:
      typeof rawWorkspace.tableChangeSummary === 'string'
        ? rawWorkspace.tableChangeSummary
        : undefined,
    validationQuestions,
    validationDefaultFields: Array.isArray(rawWorkspace.validationDefaultFields)
      ? (rawWorkspace.validationDefaultFields as ResearchWorkspaceState['validationDefaultFields'])
      : [...DEFAULT_VALIDATION_FIELDS],
    validationAutoScrape: rawWorkspace.validationAutoScrape !== false,
  };

  return {
    ok: true,
    exportedAt: typeof root.exportedAt === 'string' ? root.exportedAt : new Date().toISOString(),
    workspace,
    stats: {
      totalArticles: workspace.articles.length,
      analyzedArticles: workspace.articles.filter((a) => Boolean(a.analysis)).length,
      validatedArticles: workspace.articles.filter(
        (a) => a.questionValidation?.status === 'completed'
      ).length,
      questionsCount: validationQuestions.length,
    },
  };
}
