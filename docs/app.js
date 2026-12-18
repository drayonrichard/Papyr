(() => {
  "use strict";

  const STORAGE_KEY = "papyr-site-lang";

  const TRANSLATIONS = {
    "pt-BR": {
      "skip": "Pular para o conteúdo principal",
      "nav.workflow": "Fluxo",
      "nav.features": "Recursos",
      "nav.install": "Instalação",
      "nav.privacy": "Privacidade",
      "nav.cite": "Citar",
      "nav.github": "GitHub",
      "hero.badge": "Open Source · AGPL-3.0 · Local-First",
      "hero.title": "Revisão Sistemática de Literatura do PDF à síntese científica",
      "hero.lead": "Plataforma web local-first para descobrir artigos acadêmicos, converter PDFs em Markdown (.MD) sem gastar tokens automaticamente, validar evidências com rigor e sintetizar resultados com o provedor de IA que você escolher.",
      "hero.ctaInstall": "Instalação Rápida",
      "hero.ctaGithub": "Ver no GitHub",
      "hero.note": "O Papyr executa localmente na sua máquina (Node.js + navegador), mantendo seus PDFs, dados e chaves de API sob seu controle — com modo 100% offline.",
      "mockup.provider": "Gemini Flash-Lite · 0 tokens no PDF",
      "mockup.workspace": "Fluxo RSL",
      "mockup.nav1": "Descoberta",
      "mockup.nav2": "Biblioteca .MD",
      "mockup.nav3": "Validação",
      "mockup.nav4": "Síntese",
      "mockup.heading": "Artigos convertidos localmente",
      "mockup.pill1": "100% Local-First",
      "mockup.pill2": "KaTeX validado",
      "mockup.pill3": "Refinamento IA opcional",
      "mockup.colPaper": "Artigo",
      "mockup.colConv": "Conversão",
      "mockup.colStatus": "Status",
      "mockup.colScore": "Score",
      "mockup.conv1": "Node.js nativo · 12 págs.",
      "mockup.conv2": "IBM Docling · 18 págs.",
      "mockup.conv3": "Node.js + 2 págs. IA",
      "mockup.status1": "Validado",
      "mockup.status2": "Validado",
      "mockup.status3": "Em revisão",
      "workflow.eyebrow": "Como funciona",
      "workflow.title": "Um pipeline único em quatro etapas",
      "workflow.lead": "Da coleta inicial à exportação final, cada artigo permanece rastreável, auditável e armazenado no seu ambiente local.",
      "workflow.s1Title": "Descobrir & Importar",
      "workflow.s1Desc": "Pesquise em múltiplos agregadores acadêmicos, execute snowballing bidirecional ou importe planilhas CSV, Google Sheets e lotes de PDFs.",
      "workflow.s2Title": "Baixar & Converter (.MD)",
      "workflow.s2Desc": "Resolva PDFs Open Access e converta localmente (0 tokens) para Markdown estruturado com tabelas GFM reparadas e fórmulas normalizadas.",
      "workflow.s3Title": "Validar & Pontuar",
      "workflow.s3Desc": "Avalie coerência científica, perguntas de pesquisa e impacto de citações com um validador unificado e score composto transparente.",
      "workflow.s4Title": "Sintetizar & Exportar",
      "workflow.s4Desc": "Extraia frameworks analíticos de artigos-base, organize quadros de síntese ou Tétrade de McLuhan e exporte em Markdown e CSV.",
      "features.eyebrow": "Recursos principais",
      "features.title": "Projetado para rigor acadêmico e previsibilidade de custo",
      "features.lead": "Recursos atualizados da arquitetura local-first do Papyr, com controle granular sobre quando e qual modelo de IA é acionado.",
      "features.f1Title": "IA Multi-Provedor e Controle de Custos",
      "features.f1Desc": "Use Gemini (Flash-Lite padrão), OpenAI GPT (Luna), Anthropic Claude (Haiku), Vertex AI, Ollama/LM Studio com detecção automática ou modo Sem IA (0 tokens). Modelos caros exibem aviso explícito antes da seleção.",
      "features.f2Title": "PDF → Markdown 100% Local-First",
      "features.f2Desc": "Conversão nativa em Node.js sem chamadas automáticas à IA, reparo de tabelas GFM, validação real de fórmulas com KaTeX, suporte opcional ao IBM Docling (127.0.0.1:5001), refinamento opt-in por página e editor .md inline.",
      "features.f3Title": "Descoberta & Snowballing",
      "features.f3Desc": "Integre buscas em 5+ agregadores científicos, deduplicação assistida e expansão de referências e citações para não perder trabalhos seminais.",
      "features.f4Title": "Validação Unificada & Score",
      "features.f4Desc": "Aplique critérios de inclusão/exclusão, analise coerência científica e combine métricas em um score composto transparente para priorizar leituras.",
      "features.f5Title": "Estúdio de Síntese",
      "features.f5Desc": "Construa matrizes comparativas, quadros temáticos e sínteses estruturadas a partir dos textos completos em Markdown, prontas para exportação.",
      "features.f6Title": "Interface Bilíngue & Responsiva",
      "features.f6Desc": "Alterne entre Português (PT-BR) e Inglês (EN) a qualquer momento, com onboarding guiado para configurar o provedor desejado em segundos.",
      "features.providersLabel": "Provedores suportados:",
      "features.providerNoAi": "Sem IA (0 tokens)",
      "install.eyebrow": "Início rápido",
      "install.title": "Execute localmente em menos de dois minutos",
      "install.lead": "Esta página no GitHub Pages apresenta o projeto. Para usar o Papyr, clone o repositório e inicie o servidor local — sem contas obrigatórias.",
      "install.prereq": "Pré-requisito: Node.js v22.18 ou superior (o backend TypeScript executa nativamente via node server.ts).",
      "install.codeLabel": "terminal",
      "install.copy": "Copiar",
      "install.copied": "Copiado!",
      "install.doclingSummary": "Opcional: ativar IBM Docling local para PDFs com tabelas ou fórmulas muito complexas",
      "install.doclingDesc": "O Papyr detecta automaticamente uma instância local do docling-serve em 127.0.0.1:5001 (restrita a loopback) na tela de Configurações, mantendo o fluxo 100% privado.",
      "install.doclingLabel": "opcional · docling-serve",
      "privacy.eyebrow": "Privacidade & Segurança",
      "privacy.title": "Seus artigos e chaves nunca saem da sua máquina sem permissão",
      "privacy.lead": "Construído para pesquisadores que trabalham com dados sensíveis, revisões em andamento e chaves de API próprias.",
      "privacy.p1Title": "Credenciais com permissão 0600",
      "privacy.p1Desc": "As chaves de API ficam armazenadas em cofre local restrito ao seu usuário e nunca são enviadas ao repositório ou a terceiros.",
      "privacy.p2Title": "Banco de dados no navegador",
      "privacy.p2Desc": "Artigos, textos em Markdown, notas e validações ficam persistidos em IndexedDB com backup e restauração sob demanda.",
      "privacy.p3Title": "Servidor restrito a loopback",
      "privacy.p3Desc": "O backend Express aceita conexões apenas em 127.0.0.1 e protege rotas críticas com tokens de sessão HMAC locais e rate limit.",
      "privacy.p5Title": "Proteção anti-SSRF",
      "privacy.p5Desc": "Downloads externos validam cada IP no momento da conexão, bloqueiam redes internas e aceitam apenas portas 80/443 por padrão. Usuários avançados podem liberar outras portas com PAPYR_ALLOW_NONSTANDARD_PORTS=true no .env.",
      "privacy.p4Title": "Zero telemetria",
      "privacy.p4Desc": "Nenhum rastreador, script de analytics ou envio silencioso de uso. No modo Sem IA, nenhuma requisição a provedores de LLM é realizada.",
      "cite.eyebrow": "Citação acadêmica",
      "cite.title": "Como citar o Papyr",
      "cite.lead": "Se você utilizar o Papyr em sua revisão sistemática, dissertação ou artigo científico, cite o software usando os metadados abaixo.",
      "cite.metaPrefix": "Autor: Drayon R. M. D. Silva · Versão 1.1.1 · Licença AGPL-3.0-or-later ·",
      "cite.metaCff": "Metadados completos (CITATION.cff)",
      "footer.copy": "Papyr · Drayon R. M. D. Silva · Licença AGPL-3.0-or-later",
      "footer.repo": "Repositório",
      "footer.issues": "Issues",
      "footer.readmeEn": "README (EN)",
      "footer.readmePt": "README (PT-BR)"
    },
    "en": {
      "skip": "Skip to main content",
      "nav.workflow": "Workflow",
      "nav.features": "Features",
      "nav.install": "Quick Start",
      "nav.privacy": "Privacy",
      "nav.cite": "Cite",
      "nav.github": "GitHub",
      "hero.badge": "Open Source · AGPL-3.0 · Local-First",
      "hero.title": "Systematic Literature Reviews from PDF to scientific synthesis",
      "hero.lead": "A local-first web platform to discover scholarly papers, convert PDFs into clean Markdown (.MD) without spending tokens automatically, validate evidence rigorously, and synthesize findings with the AI provider of your choice.",
      "hero.ctaInstall": "Quick Start",
      "hero.ctaGithub": "View on GitHub",
      "hero.note": "Papyr runs locally on your machine (Node.js + browser), keeping your PDFs, data, and API keys under your control — including a 100% offline mode.",
      "mockup.provider": "Gemini Flash-Lite · 0 PDF tokens",
      "mockup.workspace": "SLR Workflow",
      "mockup.nav1": "Discovery",
      "mockup.nav2": ".MD Library",
      "mockup.nav3": "Validation",
      "mockup.nav4": "Synthesis",
      "mockup.heading": "Locally converted papers",
      "mockup.pill1": "100% Local-First",
      "mockup.pill2": "KaTeX validated",
      "mockup.pill3": "Opt-in AI refinement",
      "mockup.colPaper": "Paper",
      "mockup.colConv": "Conversion",
      "mockup.colStatus": "Status",
      "mockup.colScore": "Score",
      "mockup.conv1": "Native Node.js · 12 pp.",
      "mockup.conv2": "IBM Docling · 18 pp.",
      "mockup.conv3": "Node.js + 2 AI pp.",
      "mockup.status1": "Validated",
      "mockup.status2": "Validated",
      "mockup.status3": "In review",
      "workflow.eyebrow": "How it works",
      "workflow.title": "A single four-stage pipeline",
      "workflow.lead": "From initial discovery to final export, every paper remains traceable, auditable, and stored in your local workspace.",
      "workflow.s1Title": "Discover & Import",
      "workflow.s1Desc": "Search across multiple scholarly aggregators, run bidirectional snowballing, or import from CSVs, Google Sheets, and batch PDFs.",
      "workflow.s2Title": "Download & Convert (.MD)",
      "workflow.s2Desc": "Resolve Open Access PDFs and convert them locally (0 tokens) into structured Markdown with repaired GFM tables and normalized formulas.",
      "workflow.s3Title": "Validate & Score",
      "workflow.s3Desc": "Evaluate scientific coherence, research questions, and citation impact with a unified validator and transparent composite score.",
      "workflow.s4Title": "Synthesize & Export",
      "workflow.s4Desc": "Extract analytical frameworks from base papers, build synthesis tables or McLuhan's Tetrad, and export in Markdown and CSV.",
      "features.eyebrow": "Key features",
      "features.title": "Built for academic rigor and predictable costs",
      "features.lead": "Up-to-date capabilities from Papyr's local-first architecture, with granular control over when and which AI model is called.",
      "features.f1Title": "Multi-Provider AI & Cost Guardrails",
      "features.f1Desc": "Use Gemini (Flash-Lite default), OpenAI GPT (Luna), Anthropic Claude (Haiku), Vertex AI, Ollama/LM Studio with auto-detection, or No-AI mode (0 tokens). Expensive models trigger an explicit warning before selection.",
      "features.f2Title": "100% Local-First PDF → Markdown",
      "features.f2Desc": "Native Node.js conversion with zero automatic AI calls, GFM table repair, real KaTeX formula validation, optional IBM Docling support (127.0.0.1:5001), opt-in per-page AI refinement, and an inline .md editor.",
      "features.f3Title": "Discovery & Snowballing",
      "features.f3Desc": "Search 5+ scholarly aggregators with assisted deduplication and bidirectional citation/reference tracing so you never miss seminal work.",
      "features.f4Title": "Unified Validation & Scoring",
      "features.f4Desc": "Apply inclusion/exclusion criteria, evaluate scientific coherence, and combine metrics into a transparent composite score to prioritize reading.",
      "features.f5Title": "Synthesis Studio",
      "features.f5Desc": "Build comparative matrices, thematic boards, and structured syntheses grounded in full-text Markdown, ready for your writing workflow.",
      "features.f6Title": "Bilingual & Responsive UI",
      "features.f6Desc": "Switch between Portuguese (PT-BR) and English (EN) at any time, with guided onboarding to configure your preferred provider in seconds.",
      "features.providersLabel": "Supported providers:",
      "features.providerNoAi": "No AI (0 tokens)",
      "install.eyebrow": "Quick start",
      "install.title": "Run locally in under two minutes",
      "install.lead": "This GitHub Pages site showcases the project. To use Papyr, clone the repository and start the local server — no mandatory accounts.",
      "install.prereq": "Prerequisite: Node.js v22.18 or later (the TypeScript backend runs natively via node server.ts).",
      "install.codeLabel": "terminal",
      "install.copy": "Copy",
      "install.copied": "Copied!",
      "install.doclingSummary": "Optional: enable local IBM Docling for PDFs with complex tables or formulas",
      "install.doclingDesc": "Papyr automatically detects a local docling-serve instance at 127.0.0.1:5001 (loopback-only) from Settings, keeping the entire workflow private.",
      "install.doclingLabel": "optional · docling-serve",
      "privacy.eyebrow": "Privacy & Security",
      "privacy.title": "Your papers and keys never leave your machine without consent",
      "privacy.lead": "Designed for researchers working with unpublished drafts, sensitive data, and personal API keys.",
      "privacy.p1Title": "0600-permission credential store",
      "privacy.p1Desc": "API keys are stored in a local vault restricted to your user account and are never committed or shared with third parties.",
      "privacy.p2Title": "In-browser database",
      "privacy.p2Desc": "Papers, Markdown full texts, notes, and validations live in IndexedDB with on-demand backup and restore.",
      "privacy.p3Title": "Loopback-only local server",
      "privacy.p3Desc": "The Express backend binds to 127.0.0.1 and protects sensitive routes with local HMAC session tokens and rate limiting.",
      "privacy.p5Title": "Anti-SSRF protection",
      "privacy.p5Desc": "Outbound downloads validate every IP at connection time, block internal networks and only allow ports 80/443 by default. Advanced users can allow other ports with PAPYR_ALLOW_NONSTANDARD_PORTS=true in .env.",
      "privacy.p4Title": "Zero telemetry",
      "privacy.p4Desc": "No trackers, analytics scripts, or silent usage pings. In No-AI mode, zero requests are made to any LLM provider.",
      "cite.eyebrow": "Academic citation",
      "cite.title": "How to cite Papyr",
      "cite.lead": "If you use Papyr in your systematic review, thesis, or scientific paper, please cite the software using the metadata below.",
      "cite.metaPrefix": "Author: Drayon R. M. D. Silva · Version 1.1.1 · License AGPL-3.0-or-later ·",
      "cite.metaCff": "Full metadata (CITATION.cff)",
      "footer.copy": "Papyr · Drayon R. M. D. Silva · AGPL-3.0-or-later License",
      "footer.repo": "Repository",
      "footer.issues": "Issues",
      "footer.readmeEn": "README (EN)",
      "footer.readmePt": "README (PT-BR)"
    }
  };

  let currentLang = "pt-BR";

  function detectInitialLang() {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === "pt-BR" || saved === "en") return saved;
    } catch {
      // Ignore storage access errors in restricted contexts
    }
    const navLang = (navigator.language || "pt-BR").toLowerCase();
    return navLang.startsWith("pt") ? "pt-BR" : "en";
  }

  function applyLanguage(lang) {
    currentLang = lang === "en" ? "en" : "pt-BR";
    const dict = TRANSLATIONS[currentLang];
    document.documentElement.lang = currentLang;

    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.getAttribute("data-i18n");
      if (key && Object.prototype.hasOwnProperty.call(dict, key)) {
        el.textContent = dict[key];
      }
    });

    document.querySelectorAll(".lang-btn").forEach((btn) => {
      const isActive = btn.getAttribute("data-lang") === currentLang;
      btn.setAttribute("aria-pressed", String(isActive));
    });

    try {
      window.localStorage.setItem(STORAGE_KEY, currentLang);
    } catch {
      // Ignore storage access errors
    }
  }

  function setupLanguageSwitcher() {
    document.querySelectorAll(".lang-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const lang = btn.getAttribute("data-lang");
        if (lang) applyLanguage(lang);
      });
    });
    applyLanguage(detectInitialLang());
  }

  function setupMobileMenu() {
    const toggle = document.getElementById("menu-toggle");
    const nav = document.getElementById("primary-nav");
    if (!toggle || !nav) return;

    toggle.addEventListener("click", () => {
      const isOpen = nav.classList.toggle("open");
      toggle.setAttribute("aria-expanded", String(isOpen));
    });

    nav.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => {
        nav.classList.remove("open");
        toggle.setAttribute("aria-expanded", "false");
      });
    });
  }

  function setupCopyButtons() {
    document.querySelectorAll("[data-copy-target]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const targetId = btn.getAttribute("data-copy-target");
        const target = targetId ? document.getElementById(targetId) : null;
        if (!target) return;

        const text = target.textContent || "";
        const label = btn.querySelector("span");
        const dict = TRANSLATIONS[currentLang];

        try {
          await navigator.clipboard.writeText(text.trim());
        } catch {
          const area = document.createElement("textarea");
          area.value = text.trim();
          area.setAttribute("readonly", "");
          area.style.position = "absolute";
          area.style.left = "-9999px";
          document.body.appendChild(area);
          area.select();
          document.execCommand("copy");
          document.body.removeChild(area);
        }

        btn.classList.add("copied");
        if (label) label.textContent = dict["install.copied"];
        window.setTimeout(() => {
          btn.classList.remove("copied");
          if (label) label.textContent = TRANSLATIONS[currentLang]["install.copy"];
        }, 1800);
      });
    });
  }

  function setupCitationTabs() {
    const tabs = Array.from(document.querySelectorAll("[data-cite-tab]"));
    const panels = Array.from(document.querySelectorAll("[data-cite-panel]"));
    if (!tabs.length) return;

    tabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        const selected = tab.getAttribute("data-cite-tab");
        tabs.forEach((t) => {
          t.setAttribute("aria-selected", String(t === tab));
        });
        panels.forEach((panel) => {
          const match = panel.getAttribute("data-cite-panel") === selected;
          panel.classList.toggle("hidden", !match);
        });
      });
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    setupLanguageSwitcher();
    setupMobileMenu();
    setupCopyButtons();
    setupCitationTabs();
  });
})();
