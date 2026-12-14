import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileSearch, RefreshCw, XCircle } from 'lucide-react';
import { safeFetchJson } from '../utils/safeFetch';
import { useI18n } from '../i18n/I18nContext';

type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

interface DoclingStatus {
  enabled: boolean;
  mode: 'managed' | 'external';
  phase: string;
  running: boolean;
  installed: boolean;
  baseUrl: string | null;
  reasonCode: string | null;
  reasonDetail: string | null;
  steps: Array<{ id: string; status: StepStatus }>;
  logTail: string[];
  preflight: {
    ok: boolean;
    checks: Array<{ id: string; ok: boolean; detail: string }>;
  } | null;
  homeDir: string;
  pinnedVersion: string;
}

const ACTIVE_PHASES = new Set(['preflight', 'venv', 'install', 'models', 'start', 'verify']);

export const DoclingPanel: React.FC = () => {
  const { pick } = useI18n();
  const [status, setStatus] = useState<DoclingStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [showLogs, setShowLogs] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [externalUrl, setExternalUrl] = useState('');
  const [modelsSource, setModelsSource] = useState('');
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    const res = await safeFetchJson<DoclingStatus>('/api/pdf/docling/status');
    if (mounted.current && res.ok && res.data) setStatus(res.data);
    return res.ok ? res.data ?? null : null;
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    void (async () => {
      const res = await safeFetchJson<{ credentials?: { DOCLING_BASE_URL?: { display?: string } } }>(
        '/api/credentials/status'
      );
      if (mounted.current && res.ok) setExternalUrl(res.data?.credentials?.DOCLING_BASE_URL?.display || '');
    })();
    return () => {
      mounted.current = false;
    };
  }, [refresh]);

  const activating = Boolean(status && ACTIVE_PHASES.has(status.phase));
  useEffect(() => {
    if (!activating) return;
    const timer = setInterval(() => void refresh(), 1500);
    return () => clearInterval(timer);
  }, [activating, refresh]);

  const post = async (url: string, body?: unknown) => {
    setError(null);
    setBusy(true);
    try {
      const res = await safeFetchJson<DoclingStatus & { status?: DoclingStatus }>(url, {
        method: 'POST',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!res.ok) {
        setError(res.error || pick('Não foi possível concluir a ação.', 'Could not complete the action.'));
        return null;
      }
      if (res.data?.status) setStatus(res.data.status);
      else if (res.data && 'phase' in res.data) setStatus(res.data);
      else await refresh();
      return res.data ?? null;
    } finally {
      setBusy(false);
    }
  };

  const handleActivate = async () => {
    setConfirming(false);
    await post('/api/pdf/docling/enable');
    await refresh();
  };

  const handleActivateWithWeights = async () => {
    setConfirming(false);
    const started = await post('/api/pdf/docling/enable', { modelsSource: modelsSource.trim() });
    if (started) await refresh();
  };

  const handleExternal = async () => {
    setError(null);
    setBusy(true);
    try {
      const saved = await safeFetchJson<{ ok?: boolean }>('/api/credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updates: { DOCLING_BASE_URL: externalUrl.trim() || null } }),
      });
      if (!saved.ok) {
        setError(
          saved.error ||
            pick(
              'Endereço inválido. Use apenas localhost ou 127.0.0.1.',
              'Invalid address. Use localhost or 127.0.0.1 only.'
            )
        );
        return;
      }
    } finally {
      setBusy(false);
    }
    await post('/api/pdf/docling/external', { enabled: true });
  };

  const stepLabel = (id: string): string => {
    switch (id) {
      case 'preflight':
        return pick('Verificar requisitos (Python, disco, PyPI, Hugging Face, porta)', 'Check requirements (Python, disk, PyPI, Hugging Face, port)');
      case 'venv':
        return pick('Criar ambiente isolado', 'Create isolated environment');
      case 'install':
        return pick('Instalar docling-serve', 'Install docling-serve');
      case 'models':
        return pick('Baixar modelos de tabelas e fórmulas', 'Download table and formula models');
      case 'start':
        return pick('Iniciar servidor local (127.0.0.1)', 'Start local server (127.0.0.1)');
      default:
        return pick('Testar uma conversão', 'Run a test conversion');
    }
  };

  const blocked = status?.phase === 'blocked';
  const failed = status?.phase === 'failed' || status?.phase === 'cancelled';
  const ready = Boolean(status?.enabled);

  const engineLabel = ready
    ? status?.mode === 'external'
      ? pick('IBM Docling (servidor próprio)', 'IBM Docling (own server)')
      : status?.running
      ? pick('IBM Docling ativo (0 tokens)', 'IBM Docling active (0 tokens)')
      : pick('IBM Docling habilitado, iniciando...', 'IBM Docling enabled, starting...')
    : pick('Extrator nativo Node.js + KaTeX', 'Native Node.js + KaTeX extractor');

  return (
    <section className="bg-white border border-[#E2E8F0] rounded-lg p-5 space-y-4 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="w-8 h-8 rounded-md bg-[#ECFDF5] text-[#059669] flex items-center justify-center shrink-0 mt-0.5">
            <FileSearch className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-[#0F172A]">
              {pick('Motor de PDF para .MD (opcional)', 'PDF to .MD engine (optional)')}
            </h2>
            <p className="text-xs text-[#64748B] mt-0.5 max-w-2xl">
              {pick(
                'O extrator nativo já funciona sem instalar nada. O IBM Docling é opcional: melhora tabelas e fórmulas, mas baixa vários GB e roda localmente.',
                'The native extractor already works without installing anything. IBM Docling is optional: it improves tables and formulas, but downloads several GB and runs locally.'
              )}
            </p>
          </div>
        </div>
        <span
          className={`inline-flex items-center px-2.5 py-1 rounded-md border text-[11px] font-medium ${
            ready ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#15803D]' : 'bg-[#F1F5F9] border-[#CBD5E1] text-[#475569]'
          }`}
        >
          {engineLabel}
        </span>
      </div>

      {activating && status && (
        <div className="space-y-2" aria-live="polite">
          <ol className="space-y-1.5">
            {status.steps.map((step) => (
              <li key={step.id} className="flex items-center gap-2 text-[#334155]">
                {step.status === 'running' ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#1D4ED8]" />
                ) : step.status === 'done' || step.status === 'skipped' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#15803D]" />
                ) : step.status === 'failed' ? (
                  <XCircle className="w-3.5 h-3.5 text-[#B91C1C]" />
                ) : (
                  <span className="w-3.5 h-3.5 rounded-full border border-[#CBD5E1]" />
                )}
                <span className={step.status === 'pending' ? 'text-[#94A3B8]' : ''}>{stepLabel(step.id)}</span>
              </li>
            ))}
          </ol>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => void post('/api/pdf/docling/cancel')}
              className="inline-flex items-center h-8 px-3 font-medium text-[#B91C1C] bg-white border border-[#FECACA] rounded-md hover:bg-[#FEF2F2]"
            >
              {pick('Cancelar', 'Cancel')}
            </button>
            <span className="text-[#64748B]">
              {pick(
                'Pode levar vários minutos. Você pode continuar usando o app.',
                'This can take several minutes. You can keep using the app.'
              )}
            </span>
          </div>
        </div>
      )}

      {!activating && (blocked || failed) && status && (
        <div
          className={`rounded-md border p-3 space-y-2 ${
            blocked ? 'bg-[#FFFBEB] border-[#FDE68A]' : 'bg-[#FEF2F2] border-[#FECACA]'
          }`}
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className={`w-4 h-4 shrink-0 mt-0.5 ${blocked ? 'text-[#B45309]' : 'text-[#B91C1C]'}`} />
            <div className="space-y-1">
              <p className="font-medium text-[#0F172A]">
                {blocked
                  ? pick('Não é possível ativar o Docling nesta rede.', 'Docling cannot be enabled on this network.')
                  : status.phase === 'cancelled'
                  ? pick('Ativação cancelada.', 'Activation cancelled.')
                  : pick('A ativação do Docling falhou.', 'Docling activation failed.')}
              </p>
              {status.reasonDetail && <p className="text-[#475569]">{status.reasonDetail}</p>}
              <p className="text-[#475569]">
                {pick(
                  'Nada de errado com o app: ele continua usando o extrator nativo normalmente.',
                  'Nothing is wrong with the app: it keeps using the native extractor as usual.'
                )}
              </p>
            </div>
          </div>
        </div>
      )}

      {!activating && status?.preflight && (
        <ul className="space-y-1">
          {status.preflight.checks.map((c) => (
            <li key={c.id} className="flex items-start gap-2 text-[#475569]">
              {c.ok ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-[#15803D] shrink-0 mt-0.5" />
              ) : (
                <XCircle className="w-3.5 h-3.5 text-[#B91C1C] shrink-0 mt-0.5" />
              )}
              <span>{c.detail}</span>
            </li>
          ))}
        </ul>
      )}

      {confirming && !activating && (
        <div className="rounded-md border border-[#BFDBFE] bg-[#EFF6FF] p-3 space-y-2 text-[#1E3A8A]">
          <p className="font-medium">
            {pick('Antes de começar, saiba o que vai acontecer:', 'Before starting, here is what will happen:')}
          </p>
          <ul className="list-disc pl-5 space-y-0.5">
            <li>{pick('O app confere primeiro se consegue baixar tudo; se a rede bloquear, para sem instalar nada.', 'The app first checks that it can download everything; if the network blocks it, it stops without installing anything.')}</li>
            <li>{pick(`Baixa pacotes do PyPI (docling-serve ${status?.pinnedVersion ?? ''}) e modelos do Hugging Face, vários GB no total.`, `Downloads packages from PyPI (docling-serve ${status?.pinnedVersion ?? ''}) and models from Hugging Face, several GB in total.`)}</li>
            <li>{pick('Executa código de terceiros na sua máquina, apenas em 127.0.0.1 e protegido por chave.', 'Runs third-party code on your machine, only on 127.0.0.1 and protected by a key.')}</li>
            <li>{pick(`Tudo fica em ${status?.homeDir ?? ''} e pode ser desativado a qualquer momento.`, `Everything lives in ${status?.homeDir ?? ''} and can be turned off at any time.`)}</li>
          </ul>
          <div className="flex gap-2 pt-1">
            <button
              type="button"
              onClick={() => void handleActivate()}
              disabled={busy}
              className="inline-flex items-center h-8 px-3 font-medium text-white bg-[#1D4ED8] rounded-md hover:bg-[#1E40AF] disabled:opacity-50"
            >
              {pick('Entendi, ativar', 'Got it, enable')}
            </button>
            <button
              type="button"
              onClick={() => setConfirming(false)}
              className="inline-flex items-center h-8 px-3 font-medium text-[#475569] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC]"
            >
              {pick('Continuar sem Docling', 'Continue without Docling')}
            </button>
          </div>
        </div>
      )}

      {error && <p className="text-[#B91C1C]">{error}</p>}

      {!activating && !confirming && (
        <div className="flex flex-wrap items-center gap-2">
          {ready ? (
            <button
              type="button"
              onClick={() => void post('/api/pdf/docling/disable')}
              disabled={busy}
              className="inline-flex items-center h-8 px-3 font-medium text-[#475569] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] disabled:opacity-50"
            >
              {pick('Desativar Docling', 'Turn off Docling')}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setConfirming(true)}
                disabled={busy}
                className="inline-flex items-center gap-1.5 h-8 px-3 font-medium text-[#059669] bg-[#ECFDF5] border border-[#A7F3D0] rounded-md hover:bg-[#D1FAE5] disabled:opacity-50"
              >
                {blocked || failed ? pick('Tentar novamente', 'Try again') : pick('Ativar automaticamente', 'Enable automatically')}
              </button>
              <button
                type="button"
                onClick={() => void post('/api/pdf/docling/preflight')}
                disabled={busy}
                className="inline-flex items-center gap-1.5 h-8 px-3 font-medium text-[#475569] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                {pick('Só verificar requisitos', 'Check requirements only')}
              </button>
            </>
          )}
        </div>
      )}

      {status && status.logTail.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setShowLogs((v) => !v)}
            className="text-[#64748B] underline underline-offset-2"
          >
            {showLogs ? pick('Ocultar detalhes', 'Hide details') : pick('Mostrar detalhes técnicos', 'Show technical details')}
          </button>
          {showLogs && (
            <pre className="mt-2 max-h-48 overflow-auto rounded-md bg-[#0F172A] p-3 text-[11px] leading-relaxed text-[#E2E8F0] whitespace-pre-wrap break-words">
              {status.logTail.join('\n')}
            </pre>
          )}
        </div>
      )}

      {!activating && !ready && (
        <details open={blocked} className="border-t border-[#F1F5F9] pt-3">
          <summary className="cursor-pointer text-[#64748B]">
            {pick(
              'Já baixei os modelos em outra rede (ou outro computador)',
              'I already downloaded the models on another network (or computer)'
            )}
          </summary>
          <div className="mt-3 space-y-2">
            <p className="text-[#475569] leading-relaxed">
              {pick(
                'Quando a rede bloqueia o huggingface.co, os modelos podem ser baixados em outro lugar e trazidos aqui. Em uma rede que libere o acesso, rode:',
                'When the network blocks huggingface.co, the models can be downloaded elsewhere and brought here. On a network that allows it, run:'
              )}
            </p>
            <pre className="rounded-md bg-[#F1F5F9] p-2 text-[11px] whitespace-pre-wrap break-all text-[#0F172A]">
              {`pip install docling-serve==${status?.pinnedVersion ?? ''}\npython -m docling.cli.tools models download --output-dir modelos-docling`}
            </pre>
            <p className="text-[#475569] leading-relaxed">
              {pick(
                'Depois copie a pasta modelos-docling para esta máquina e informe o caminho completo abaixo. O Papyr copia só as subpastas esperadas e não precisa acessar o huggingface.co.',
                'Then copy the modelos-docling folder to this machine and enter its full path below. Papyr copies only the expected subfolders and does not need to reach huggingface.co.'
              )}
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={modelsSource}
                onChange={(e) => setModelsSource(e.target.value)}
                placeholder={pick('C:\\caminho\\completo\\modelos-docling', 'C:\\full\\path\\modelos-docling')}
                aria-label={pick('Pasta com os modelos do Docling', 'Folder with the Docling models')}
                spellCheck={false}
                autoComplete="off"
                className="flex-1 min-w-[16rem] h-9 px-3 font-mono text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#A7F3D0]"
              />
              <button
                type="button"
                onClick={() => void handleActivateWithWeights()}
                disabled={busy || !modelsSource.trim()}
                className="inline-flex items-center h-9 px-3 font-medium text-[#059669] bg-[#ECFDF5] border border-[#A7F3D0] rounded-md hover:bg-[#D1FAE5] disabled:opacity-50"
              >
                {pick('Ativar usando estes modelos', 'Enable using these models')}
              </button>
            </div>
          </div>
        </details>
      )}

      <details className="border-t border-[#F1F5F9] pt-3">
        <summary className="cursor-pointer text-[#64748B]">
          {pick('Avançado: já tenho um servidor docling-serve rodando', 'Advanced: I already run a docling-serve server')}
        </summary>
        <div className="mt-3 space-y-1.5">
          <label htmlFor="docling-url" className="block font-medium text-[#475569]">
            {pick('Endereço (somente localhost ou 127.0.0.1)', 'Address (localhost or 127.0.0.1 only)')}
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id="docling-url"
              type="text"
              value={externalUrl}
              onChange={(e) => setExternalUrl(e.target.value)}
              placeholder="http://127.0.0.1:5001"
              spellCheck={false}
              autoComplete="off"
              className="flex-1 min-w-[16rem] h-9 px-3 font-mono text-[#0F172A] bg-white border border-[#CBD5E1] rounded-md focus:outline-none focus:ring-2 focus:ring-[#A7F3D0]"
            />
            <button
              type="button"
              onClick={() => void handleExternal()}
              disabled={busy}
              className="inline-flex items-center h-9 px-3 font-medium text-[#059669] bg-[#ECFDF5] border border-[#A7F3D0] rounded-md hover:bg-[#D1FAE5] disabled:opacity-50"
            >
              {pick('Salvar e usar este servidor', 'Save and use this server')}
            </button>
          </div>
        </div>
      </details>
    </section>
  );
};
