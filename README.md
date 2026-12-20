# Papyr

**Systematic Literature Review, Academic Discovery, PDF-to-Markdown (`.MD`) Conversion & AI Scientific Synthesis**

🌐 **Language / Idioma:** **[English](./README.md)** · **[Português (PT-BR)](./README.pt-BR.md)**

**Website:** [https://drayonrichard.github.io/Papyr/](https://drayonrichard.github.io/Papyr/) · **Repository:** [https://github.com/drayonrichard/Papyr](https://github.com/drayonrichard/Papyr) · **Author:** Drayon R. M. D. Silva

---

> You are viewing the **English** documentation. Switch to **[Português (PT-BR)](./README.pt-BR.md)** or expand the Portuguese section at the bottom of this page.

---

## Table of Contents

1. [Overview](#1-overview)
2. [Key Features](#2-key-features)
3. [Installation & Setup](#3-installation--setup)
4. [Quick Usability Guide (4-Stage Workflow)](#4-quick-usability-guide-4-stage-workflow)
5. [Storage, Backups & Security](#5-storage-backups--security)
6. [Available Scripts](#6-available-scripts)
7. [Versão em Português](#7-versão-em-português)

---

## 1. Overview

**Papyr** is a local-first web platform designed to manage the end-to-end lifecycle of **Systematic Literature Reviews (SLR)** and scientific mapping studies:

1. **Academic Discovery & Import:** Search across multiple scholarly aggregators, run bidirectional snowballing, or import from Google Sheets, local CSVs, and batch PDFs.
2. **Full-Text Collection & Structural Conversion:** Automatically resolve Open Access PDFs and convert them locally (0 tokens) into clean, link-free structural Markdown (`.MD`) with LaTeX/KaTeX formula normalization and optional page-level multimodal AI refinement.
3. **Inspection, Validation & Scoring:** Evaluate papers against custom research questions, scientific coherence criteria, and citation impact.
4. **Scientific Synthesis & Reporting:** Extract analytical frameworks from base PDFs, build custom synthesis tables/boards or McLuhan's Tetrad, and export reports in Markdown (`.md`) and CSV.

---

## 2. Key Features

- **Unified Academic Search & Snowballing:** Integrated queries across **OpenAlex**, **Crossref**, **arXiv**, **DBLP**, **Semantic Scholar**, and **CORE**, featuring automatic DOI/title deduplication and bidirectional *snowballing* (backward references and forward citations).
- **High-Integrity PDF → Markdown (`.MD`) Pipeline:**
  - Automatic Open Access resolution (*arXiv*, *HAL*, *Europe PMC*, *OpenReview*, *ACL Anthology*, *DOI*).
  - Local 0-token PDF-to-Markdown conversion that strips 100% of spurious links and normalizes LaTeX math delimiters (`$...$` and `$$...$$`).
  - Automatic detection of pages containing figures, complex tables, dense formulas, or corrupted font encodings for selective 1-page-at-a-time multimodal AI refinement.
- **Unified Scientific Validator:**
  - Select which article sections to evaluate (*Title*, *Abstract*, *Keywords*, *Introduction*, *Methodology*, *Results*, *Resume*, *Conclusion*) with automatic on-demand section extraction from the saved file.
  - Simultaneous evaluation of **Research Questions** (*Yes / Partial / No* + verbatim evidence quotes) and **Scientific Coherence Criteria**.
  - **Composite Score (0–100)** combining configurable weights for Research Questions, Scientific Coherence, and Citations.
- **Synthesis Studio & Exports:**
  - Extract analytical dimensions from reference **Base PDFs**.
  - Build custom synthesis views (Tables and Boards) or use the **Structured Synthesis (McLuhan's Tetrad + Synthesized Table)** template.
  - Export complete reports in **Markdown (`.md`)** and **CSV** (filtering by *Validated Only* or *All Articles*).

---

## 3. Installation & Setup

### Prerequisites
- **Node.js** `v22.18+` (or `v24+` / `v26+`, which execute TypeScript natively without `esbuild`/`tsx`)
- **npm** (included with Node.js)

### Step 1: Clone the repository and install dependencies

```bash
git clone https://github.com/drayonrichard/Papyr.git
cd Papyr
npm install
```

### Step 2: Configure environment variables (`.env`)

Copy `.env.example` to `.env` in the project root:

```bash
cp .env.example .env
```

Open `.env` and configure your variables:

```env
# Default HTTP server port (default: 15547)
PORT=15547

# Gemini API key (read strictly on the backend, never exposed to the browser)
GEMINI_API_KEY=your_gemini_api_key_here

# Contact email for OpenAlex and Crossref Polite Pool headers (recommended)
ACADEMIC_API_EMAIL=your_email@domain.com

# Optional server-side keys for dedicated aggregator quotas:
OPENALEX_API_KEY=
SEMANTIC_SCHOLAR_API_KEY=
CORE_API_KEY=

# Advanced: allow article URLs on non-standard ports (default: false = only 80/443).
# Private/loopback IPs stay blocked even when true.
# PAPYR_ALLOW_NONSTANDARD_PORTS=false
```

> **Tip:** You can start the server before setting `GEMINI_API_KEY`. The initial setup screen in Papyr dynamically reloads `.env` when you click **"Verify & Unlock Gemini"** without requiring a terminal restart, or lets you continue in **0-Token Local Mode** for discovery and PDF downloading.

### Step 3: Start the application

```bash
npm run dev
```

Open in your browser:
**[http://localhost:15547](http://localhost:15547)**

### Optional: better tables and formulas with IBM Docling

Papyr converts PDFs with a built-in Node.js extractor. It keeps the text and, since it rebuilds tables from the position of the words (no grid lines needed, multi-line cells joined), tables come out as Markdown tables whenever the columns are separated by clear white gaps and the page has a "Table N" caption or at least 6 rows. When it is not sure it leaves the original lines untouched, and it only reformats words that are already on the page. Math symbols, however, can still be lost. [IBM Docling](https://github.com/docling-project/docling-serve) recovers both, but it is **optional**: the app works fully without it, and it is off by default.

**One-click activation.** Open **Settings → PDF to .MD engine (optional) → Enable automatically**. Papyr first checks, without installing anything, that it can really do it: Python 3.10+, about 8 GB free disk, a safe folder (not OneDrive/Dropbox), and access to `pypi.org` and `huggingface.co`. If your network blocks Hugging Face (common with corporate proxies such as Zscaler) it stops right there and keeps using the native extractor. When every check passes it creates an isolated environment in `~/.papyr/docling`, installs a pinned `docling-serve` version (wheels only; on platforms with a lock in `server/doclingLocks/` every dependency is verified by SHA-256, currently Windows x64 with Python 3.12), downloads the models, starts the server on `127.0.0.1` with a random API key, and runs a test conversion. You can cancel at any time and turn it off afterwards. The result of each PDF is only used when it does not lose text compared with the native one.

**Network blocks Hugging Face?** Download the models on another network or computer with `pip install docling-serve==1.43.0` and `python -m docling.cli.tools models download --output-dir docling-models`, copy that folder inside your user home directory (for example `~/Downloads/docling-models`; to authorize another drive/mount, set `PAPYR_DOCLING_MODELS_ROOT` in `.env`), and use *I already downloaded the models* in the same card (full path). Papyr copies only the expected subfolders and then no longer needs `huggingface.co`.

**Regenerating the lock.** `node scripts/generateDoclingLock.ts` writes the hashed lock for the platform and Python you run it on.

**Manual / advanced.** If you already run `docling-serve` yourself, expand *Advanced* in the same card, enter its address (only `localhost` / `127.0.0.1` are accepted) and save.

### Advanced: outbound port lock (anti-SSRF)

By default, outbound article scraping and PDF downloads only accept standard HTTP/HTTPS ports (**80** and **443**) to reduce SSRF exposure against internal services. If you need to fetch papers from an institutional repository running on a custom port (for example `:8080`), you will see an error like:

> `Porta :8080 bloqueada por segurança. Usuários avançados podem liberar com PAPYR_ALLOW_NONSTANDARD_PORTS=true no .env.`

- **What it does:** allows non-standard ports (1–65535) on **public** hosts during article scraping and downloads.
- **Default:** `false` (port lock active).
- **How to enable:** set `PAPYR_ALLOW_NONSTANDARD_PORTS=true` in `.env` and restart the server (`npm run dev`).
- **What stays blocked:** private networks, loopback (`127.0.0.1`, `::1`), link-local / cloud metadata (`169.254.169.254`), `localhost`, and `*.internal` remain strictly blocked even when enabled.
- **Why there is no UI toggle:** intentionally restricted to server-side `.env` configuration so no web request can disable the lock. Only enable this when you trust the URLs being scraped.

---

## 4. Quick Usability Guide (4-Stage Workflow)

### Stage 0 — Initial Setup & First Project Creation
1. When opening Papyr for the first time, click **"Verify & Unlock Gemini"** in **Step 1** to validate your `.env` key (or enable *0-token Local Mode*).
2. In **Step 2**, choose your project template:
   - **Open Research:** General systematic reviews with custom synthesis views in Synthesis Studio.
   - **Structured Synthesis (Tetrad + Table):** Adds dedicated views for McLuhan's Tetrad quadrants and Synthesized Points Table.
3. Enter your **Project Name**, **Research Topic**, and **Scientific Objective** (you can rename or edit these anytime by clicking the **Edit** pencil icon in the sidebar or top header).

### Stage 1 — Discovery & Import
- **Academic Search:** Search by keywords, filter by publication year, venue, or Open Access, and add selected papers to your project. Click **Snowballing** on any paper to explore backward references or forward citations.
- **Google Sheets / Local CSV / Batch PDFs:** Import public Google Sheets (with subsheet/tab selection), local CSV files, or drag-and-drop multiple PDFs at once.

### Stage 2 — Download Articles (OA + PDFs)
- Click **"Download Pending (Raw)"** to automatically locate and download Open Access PDFs and generate structural Markdown (`.MD`) locally with zero token usage.
- For paywalled papers, upload the PDF manually using the **"Upload PDF"** button on the corresponding row.
- Click **"View PDF / .MD"** to inspect the original PDF side-by-side with the rendered Markdown (with KaTeX math) and raw `.md` source, or trigger selective AI refinement on visual/formula pages.

### Stage 3 — Inspect, Validate & Score
1. **Analyzed Sections:** Select which sections of the article to evaluate (*Title*, *Abstract*, *Introduction*, *Methodology*, *Results*, *Conclusion*, etc.). Papyr automatically extracts the selected sections from the saved document.
2. **Questions & Coherence:** Configure your research questions, scientific coherence criteria, scoring weights, and desired Gemini model.
3. **Run Validation:** Click **"Validate All"** (or validate single articles). Click any article row to open the inspection drawer with evidence quotes and reviewer notes.

### Stage 4 — Synthesis Studio & Report Export
- Once **at least 1 article** is downloaded and validated, **4. Synthesis Studio** and **Export Report** unlock automatically.
- In **Synthesis Studio**, upload reference base PDFs to extract analytical dimensions or synthesize custom comparative tables and boards.
- In **Export Report**, choose the export scope (**Validated Only** or **All Articles**) and download your reports in **Markdown (`.md`)** or **CSV**.

---

## 5. Storage, Backups & Security

- **100% Local Persistence (No Login Required):** All projects, original PDFs, `.MD` files, and validation results are stored locally in your browser's IndexedDB (`papyr_research_db_v1`) with direct immediate access and zero Firebase dependency.
- **3-Tier Backup Hub (Under Backup & Settings):**
  1. **Local Gzip Snapshots & Manual Export (`.papyr.json.gz`):** Create instant compressed snapshots inside IndexedDB or download/restore full multi-project archives manually.
  2. **Local Synced Folder (OneDrive / Google Drive Desktop — Zero Login):** In Chrome/Edge, link any local folder (e.g., an OneDrive or Google Drive Desktop synced directory) using the browser's File System Access API to write, list, and restore `.papyr.json.gz` backups directly on disk.
  3. **Optional Google Drive Cloud Backup (Native Google Identity Services OAuth, Zero Firebase):** Set `VITE_GOOGLE_CLIENT_ID` in `.env` (OAuth 2.0 Web Client ID with `http://localhost:15547` in *Authorized JavaScript origins* and the *Google Drive API* enabled) to sync `.papyr.json.gz` archives to `"Papyr Backups"` using strictly in-memory OAuth tokens and the restricted `drive.file` scope.
- **Automatic Browser Language Detection:** The UI automatically starts in **Portuguese (`PT`)** when the browser locale is `pt-BR` or `pt-PT`, and defaults to **English (`EN`)** for all other locales (with an in-app `PT / EN` toggle).
- **Security by Default:**
  - All private API keys (`GEMINI_API_KEY`, `OPENALEX_API_KEY`, `SEMANTIC_SCHOLAR_API_KEY`, `CORE_API_KEY`) are read strictly on the server via `.env` and never exposed to the browser.
  - All `/api/*` endpoints enforce same-origin checks, custom headers, and ephemeral in-memory HMAC session tokens.
  - Anti-SSRF protection on all outbound downloads: every resolved IP is validated at connection time (DNS-rebinding safe), redirects are re-validated, and only ports 80/443 are allowed by default (see `PAPYR_ALLOW_NONSTANDARD_PORTS`). CSV formula-injection neutralization on exports.

---

## 6. Available Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Starts the Express + Vite development server on port `15547` (or `PORT` from `.env`). |
| `npm run build` | Builds the production frontend bundle into `dist/`. |
| `npm start` | Starts the production server. |
| `npm run lint` | Runs static TypeScript type checking (`tsc --noEmit`). |
| `npm run test:pdf` | Runs the automated test suite for PDF → Markdown extraction, LaTeX normalization, link stripping, and Page-1 title identity guards. |

---

## 7. Versão em Português

👉 **[Abrir documentação completa em Português (`README.pt-BR.md`)](./README.pt-BR.md)**

<details>
<summary>🇧🇷 Clique aqui para expandir o guia rápido em Português nesta página</summary>

### O que é o Papyr

**Papyr** é uma plataforma web local para condução de **Revisões Sistemáticas de Literatura (RSL)**, descoberta acadêmica multi-agregador, conversão estrutural de artigos **PDF para Markdown (`.MD`)**, auditoria de coerência científica por perguntas de pesquisa e síntese assistida por IA.

### Instalação Rápida

```bash
git clone https://github.com/drayonrichard/Papyr.git
cd Papyr
npm install
cp .env.example .env
```

Edite o arquivo `.env` definindo `GEMINI_API_KEY=sua_chave` (e opcionalmente `ACADEMIC_API_EMAIL`, `SEMANTIC_SCHOLAR_API_KEY`, `CORE_API_KEY`, `OPENALEX_API_KEY`; para liberar portas não padrão na raspagem, veja `PAPYR_ALLOW_NONSTANDARD_PORTS` em [Advanced: outbound port lock (anti-SSRF)](#advanced-outbound-port-lock-anti-ssrf)) e inicie o servidor na porta **15547**:

```bash
npm run dev
```

Acesse: **[http://localhost:15547](http://localhost:15547)**

### Fluxo de Uso em 4 Etapas

1. **Configuração Inicial:** Verifique e libere a conexão com o Gemini IA (ou ative o *Modo Local 0 tokens*) e crie seu primeiro projeto escolhendo o modelo (*Pesquisa Livre* ou *Síntese Estruturada*). Você pode editar o nome, tema e objetivo do projeto a qualquer momento no botão **Editar** (ícone de lápis).
2. **1. Descoberta & Importar:** Busque artigos nos agregadores acadêmicos, execute *snowballing* ou importe via Google Sheets público, CSV local ou PDFs em lote.
3. **2. Baixar Artigos (OA + PDFs):** Baixe os PDFs Open Access automaticamente (gerando o `.MD` estrutural local sem gasto de tokens), envie PDFs manuais para artigos em *paywall* e visualize PDF e `.MD` lado a lado em **Ver PDF / .MD**.
4. **3. Inspecionar, Validar & Pontuar:** Selecione as seções analisadas do artigo (extraídas automaticamente sob demanda), configure as perguntas de pesquisa e critérios de coerência, escolha o modelo Gemini e execute a validação.
5. **4. Estúdio de Síntese & Exportação:** Com pelo menos 1 artigo baixado e validado, gere tabelas e quadros de síntese customizados (ou Tétrade de McLuhan) e exporte relatórios em Markdown (`.md`) e CSV filtrando entre **Apenas Validados** ou **Todos os Artigos**.

</details>