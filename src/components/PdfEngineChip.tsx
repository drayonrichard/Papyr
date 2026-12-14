import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FileSearch } from 'lucide-react';
import { safeFetchJson } from '../utils/safeFetch';
import { useI18n } from '../i18n/I18nContext';

interface PdfEngineChipProps {
  /** Opens Settings already scrolled to the PDF engine card. */
  onOpenSettings: () => void;
  className?: string;
}

interface EngineStatus {
  enabled: boolean;
  mode: 'managed' | 'external';
  phase: string;
  running: boolean;
}

const ACTIVATING = new Set(['preflight', 'venv', 'install', 'models', 'start', 'verify']);

/**
 * Small, always-visible entry point to the optional IBM Docling engine: shows which engine converts
 * PDFs right now and jumps to the full configuration card in Settings.
 */
export const PdfEngineChip: React.FC<PdfEngineChipProps> = ({ onOpenSettings, className }) => {
  const { pick } = useI18n();
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    const res = await safeFetchJson<EngineStatus>('/api/pdf/docling/status');
    if (mounted.current && res.ok && res.data) setStatus(res.data);
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh]);

  const activating = Boolean(status && ACTIVATING.has(status.phase));
  useEffect(() => {
    if (!activating) return;
    const timer = setInterval(() => void refresh(), 3000);
    return () => clearInterval(timer);
  }, [activating, refresh]);

  const label = activating
    ? pick('IBM Docling: ativando...', 'IBM Docling: enabling...')
    : status?.enabled
    ? pick('Motor de PDF: IBM Docling', 'PDF engine: IBM Docling')
    : pick('Motor de PDF: nativo', 'PDF engine: native');

  return (
    <div
      className={`inline-flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs text-[#475569] ${className ?? ''}`}
    >
      <FileSearch className="w-3.5 h-3.5 text-[#059669] shrink-0" />
      <span className="font-medium text-[#0F172A]">{label}</span>
      <button
        type="button"
        onClick={onOpenSettings}
        className="font-medium text-[#1D4ED8] underline underline-offset-2 hover:text-[#1E40AF]"
      >
        {status?.enabled
          ? pick('Configurar', 'Configure')
          : pick('Melhorar tabelas e fórmulas (opcional)', 'Improve tables and formulas (optional)')}
      </button>
    </div>
  );
};
