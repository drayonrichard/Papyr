import React, { createContext, useContext, useEffect, useState } from 'react';
import type {
  ContentSource,
  DiscussionScope,
  ScrapeStatus,
  UiLanguage,
  ValidationFieldKey,
  ValidationVerdict,
} from '../types';

const UI_LANG_STORAGE_KEY = 'papyr_ui_lang_v2';

interface I18nContextValue {
  lang: UiLanguage;
  setLang: (next: UiLanguage) => void;
  isEn: boolean;
  pick: <T>(pt: T, en: T) => T;
}

function detectBrowserLanguage(): UiLanguage {
  if (typeof navigator === 'undefined') return 'en';
  const primary = (
    navigator.language ||
    (Array.isArray(navigator.languages) && navigator.languages[0]) ||
    ''
  )
    .trim()
    .toLowerCase();

  if (primary === 'pt' || primary.startsWith('pt-') || primary.startsWith('pt_')) {
    return 'pt';
  }
  return 'en';
}

const I18nContext = createContext<I18nContextValue>({
  lang: detectBrowserLanguage(),
  setLang: () => {},
  isEn: detectBrowserLanguage() === 'en',
  pick: (pt, en) => (detectBrowserLanguage() === 'en' ? en : pt),
});

function loadInitialLang(): UiLanguage {
  try {
    const raw = localStorage.getItem(UI_LANG_STORAGE_KEY);
    if (raw === 'en' || raw === 'pt') return raw;
  } catch {
    // Ignore storage access errors
  }
  return detectBrowserLanguage();
}

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<UiLanguage>(() => loadInitialLang());

  const setLang = (next: UiLanguage) => {
    setLangState(next);
    try {
      localStorage.setItem(UI_LANG_STORAGE_KEY, next);
    } catch {
      // Ignore storage access errors
    }
  };

  useEffect(() => {
    const handleLanguageChange = () => {
      try {
        const saved = localStorage.getItem(UI_LANG_STORAGE_KEY);
        if (saved !== 'en' && saved !== 'pt') {
          setLangState(detectBrowserLanguage());
        }
      } catch {
        setLangState(detectBrowserLanguage());
      }
    };
    window.addEventListener('languagechange', handleLanguageChange);
    return () => window.removeEventListener('languagechange', handleLanguageChange);
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang === 'en' ? 'en' : 'pt-BR';
  }, [lang]);

  const value: I18nContextValue = {
    lang,
    setLang,
    isEn: lang === 'en',
    pick: (pt, en) => (lang === 'en' ? en : pt),
  };

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  return useContext(I18nContext);
}

/**
 * The 8 article sections in the Unified Validator remain strictly in English
 * in both PT and EN interface modes per user preference.
 */
export const INVARIANT_SECTION_LABELS: Record<ValidationFieldKey, string> = {
  title: 'Title',
  abstract: 'Abstract',
  keywords: 'Keywords',
  introduction: 'Introduction',
  methodology: 'Methodology',
  results: 'Results',
  resume: 'Resume',
  conclusion: 'Conclusion',
};

export function formatEvidenceSectionLabel(
  sec: ValidationFieldKey | 'multiple' | 'none',
  lang: UiLanguage
): string {
  if (sec === 'multiple') {
    return lang === 'en' ? 'Multiple sections' : 'Múltiplas seções';
  }
  if (sec === 'none') {
    return lang === 'en' ? 'No evidence found' : 'Sem evidência localizada';
  }
  return INVARIANT_SECTION_LABELS[sec];
}

export function formatVerdictLabel(verdict: ValidationVerdict, lang: UiLanguage): string {
  if (verdict === 'yes') return lang === 'en' ? 'Yes' : 'Sim';
  if (verdict === 'partial') return lang === 'en' ? 'Partial' : 'Parcial';
  return lang === 'en' ? 'No' : 'Não';
}

export function formatCoherenceStatusLabel(
  status: 'coherent' | 'partial' | 'incoherent',
  lang: UiLanguage
): string {
  if (status === 'coherent') return lang === 'en' ? 'Coherent' : 'Coerente';
  if (status === 'partial') return lang === 'en' ? 'Partial' : 'Parcial';
  return lang === 'en' ? 'Incoherent' : 'Incoerente';
}

export function formatScopeLabel(scope: DiscussionScope, lang: UiLanguage): string {
  if (scope === 'broader_discussion') return 'Broader Discussion';
  if (scope === 'single_task') return 'Single Statements / Tasks';
  return lang === 'en' ? 'Out of Scope' : 'Fora do Escopo';
}

export function formatScrapeStatusLabel(status: ScrapeStatus, lang: UiLanguage): string {
  switch (status) {
    case 'pending':
      return lang === 'en' ? 'Pending' : 'Pendente';
    case 'downloading':
      return lang === 'en' ? 'Downloading...' : 'Baixando...';
    case 'downloaded':
      return lang === 'en' ? 'Raw Saved (Untreated)' : 'Bruto Salvo (Não Tratado)';
    case 'uploading_pdf':
      return lang === 'en' ? 'Reading PDF...' : 'Lendo PDF...';
    case 'scraping':
      return lang === 'en' ? 'Scraping...' : 'Raspando...';
    case 'analyzing':
      return lang === 'en' ? 'Analyzing (EN)...' : 'Analisando (EN)...';
    case 'completed':
      return lang === 'en' ? 'Analyzed' : 'Analisado';
    case 'paywall':
      return lang === 'en' ? 'Paywall / Manual PDF' : 'Paywall / PDF manual';
    case 'error':
      return lang === 'en' ? 'Error' : 'Erro';
  }
}

export function formatContentSourceLabel(source: ContentSource, lang: UiLanguage): string {
  switch (source) {
    case 'none':
      return lang === 'en' ? 'Not extracted' : 'Não extraído';
    case 'direct_html':
      return lang === 'en' ? 'HTML (Direct link)' : 'HTML (Link direto)';
    case 'direct_pdf':
      return lang === 'en' ? 'PDF (Direct link)' : 'PDF (Link direto)';
    case 'openalex_oa':
      return 'OpenAlex (Open Access)';
    case 'arxiv':
      return 'arXiv (Open Access)';
    case 'manual_pdf':
      return lang === 'en' ? 'Uploaded PDF' : 'PDF enviado';
    case 'manual_text':
      return lang === 'en' ? 'Pasted manually' : 'Colado manualmente';
    case 'abstract_only':
      return lang === 'en' ? 'Abstract (fallback)' : 'Abstract (fallback)';
  }
}
