# Papyr

**Revisão Sistemática de Literatura, Descoberta Acadêmica, Conversão PDF para Markdown (`.MD`) e Síntese Científica via IA**

🌐 **Idioma / Language:** **[English](./README.md)** · **[Português (PT-BR)](./README.pt-BR.md)**

**Repositório:** [https://github.com/drayonrichard/Papyr](https://github.com/drayonrichard/Papyr) · **Autor:** Drayon R. M. D. Silva

---

> Você está visualizando a documentação em **Português (PT-BR)**. Clique em **[English](./README.md)** acima para alternar para a versão em Inglês.

---

## Sumário

1. [O que é o Papyr](#1-o-que-é-o-papyr)
2. [Principais Recursos](#2-principais-recursos)
3. [Instalação e Configuração](#3-instalação-e-configuração)
4. [Guia Breve de Usabilidade (Fluxo em 4 Etapas)](#4-guia-breve-de-usabilidade-fluxo-em-4-etapas)
5. [Armazenamento, Backups e Segurança](#5-armazenamento-backups-e-segurança)
6. [Scripts Disponíveis](#6-scripts-disponíveis)

---

## 1. O que é o Papyr

O **Papyr** centraliza todo o ciclo de trabalho de uma **Revisão Sistemática de Literatura (RSL)** ou mapeamento científico em um único ambiente local:

1. **Descoberta e Importação** de artigos em bases científicas abertas, planilhas ou arquivos PDF locais.
2. **Coleta e Conversão Estrutural** dos textos completos (PDF original + conversão local 0-tokens para Markdown limpo com suporte a fórmulas LaTeX/KaTeX e refinamento seletivo página-a-página).
3. **Inspeção, Validação e Pontuação** automatizada frente às questões de pesquisa do estudo, critérios de coerência metodológica e impacto de citações.
4. **Síntese Científica e Exportação** em visões estruturadas (tabelas comparativas, quadros temáticos, Tétrade de McLuhan) e relatórios prontos em Markdown e CSV.

---

## 2. Principais Recursos

- **Busca Acadêmica Unificada & Snowballing:** Consulta integrada a múltiplos agregadores (**OpenAlex**, **Crossref**, **arXiv**, **DBLP**, **Semantic Scholar** e **CORE**), com deduplicação automática por DOI/título e *snowballing* bidirecional (referências citadas pelo artigo e artigos que o citam).
- **Pipeline PDF → Markdown (`.MD`) de Alta Integridade:**
  - Resolução automática de repositórios Open Access (*arXiv*, *HAL*, *Europe PMC*, *OpenReview*, *ACL Anthology*, *DOI*).
  - Conversão local (0 tokens) do PDF para Markdown estruturado, removendo 100% dos links espúrios e normalizando delimitadores matemáticos LaTeX (`$...$` e `$$...$$`).
  - Detecção automática de páginas com figuras, tabelas complexas, fórmulas densas ou fontes corrompidas para refinamento multimodal seletivo (1 página por vez).
- **Validação Científica Unificada:**
  - Seleção das seções analisadas (*Title*, *Abstract*, *Keywords*, *Introduction*, *Methodology*, *Results*, *Resume*, *Conclusion*) com extração automática sob demanda a partir do arquivo salvo.
  - Avaliação simultânea de **Perguntas de Pesquisa** (*Sim / Parcial / Não* + citação textual da evidência) e **Critérios de Coerência Científica**.
  - Cálculo de **Score Composto (0–100)** combinando pesos configuráveis para Questões, Coerência e Citações.
- **Estúdio de Síntese & Relatórios:**
  - Extração de esquemas analíticos a partir de **PDFs-Base** de referência.
  - Criação de visões customizadas (Tabelas e Quadros), além do modelo **Síntese Estruturada (Tétrade de McLuhan + Tabela Sintetizada)**.
  - Exportação de relatórios completos em **Markdown (`.md`)** e **CSV** (com filtro entre *Apenas Validados* ou *Todos os Artigos*).

---

## 3. Instalação e Configuração

### Pré-requisitos
- **Node.js** `v20+` (ou **Bun** `v1.1+`)
- **npm** (incluído com o Node.js)

### Passo 1: Clonar o repositório e instalar dependências

```bash
git clone https://github.com/drayonrichard/Papyr.git
cd Papyr
npm install
```

### Passo 2: Configurar variáveis de ambiente (`.env`)

Copie o arquivo de exemplo `.env.example` para `.env` na raiz do projeto:

```bash
cp .env.example .env
```

Abra o arquivo `.env` e preencha suas configurações:

```env
# Porta padrão do servidor HTTP (padrão: 15547)
PORT=15547

# Chave da API Gemini (lida exclusivamente no backend, nunca exposta ao navegador)
GEMINI_API_KEY=sua_chave_gemini_aqui

# E-mail de contato para Polite Pool do OpenAlex e Crossref (recomendado para maior estabilidade)
ACADEMIC_API_EMAIL=seu_email@dominio.com

# Chaves opcionais para agregadores com cota dedicada no servidor:
OPENALEX_API_KEY=
SEMANTIC_SCHOLAR_API_KEY=
CORE_API_KEY=
```

> **Dica:** Você pode iniciar o servidor mesmo antes de preencher a `GEMINI_API_KEY` — a tela inicial do Papyr permite recarregar o `.env` dinamicamente ao clicar em **"Verificar & Liberar Gemini"** sem precisar reiniciar o terminal, ou continuar em **Modo Local (0 tokens)** para descoberta e download de artigos.

### Passo 3: Iniciar a aplicação

```bash
npm run dev
```

Acesse no navegador:
**[http://localhost:15547](http://localhost:15547)**

---

## 4. Guia Breve de Usabilidade (Fluxo em 4 Etapas)

### Etapa 0 — Configuração Inicial & Criação do Projeto
1. Ao abrir o Papyr pela primeira vez, clique em **"Verificar & Liberar Gemini"** na **Etapa 1** para validar sua chave configurada no `.env` (ou ative o *Modo Local 0 tokens*).
2. Na **Etapa 2**, escolha o modelo do projeto:
   - **Pesquisa Livre:** Ideal para revisões sistemáticas gerais com visões customizadas no Estúdio de Síntese.
   - **Síntese Estruturada (Tétrade + Tabela):** Inclui abas dedicadas para os 4 quadrantes da Tétrade de McLuhan e Tabela de Pontos Sintetizados.
3. Defina o **Nome do Projeto**, **Tema da Pesquisa** e **Objetivo Científico** (você pode renomear ou editar esses dados a qualquer momento clicando no ícone de lápis **Editar** na barra lateral ou no cabeçalho).

### Etapa 1 — Descoberta & Importar
- **Busca Acadêmica:** Pesquise por termos, filtre por ano, veículo ou Open Access e adicione artigos selecionados ao projeto. Use o botão **Snowballing** em qualquer artigo para explorar referências citadas ou citações recebidas.
- **Google Sheets / CSV / PDFs em Lote:** Importe planilhas públicas do Google Sheets (com seleção de subplanilha/aba), arquivos CSV locais ou arraste múltiplos PDFs de uma só vez.

### Etapa 2 — Baixar Artigos (OA + PDFs)
- Clique em **"Baixar Pendentes (Bruto)"** para que o Papyr localize e baixe automaticamente os PDFs Open Access e gere o Markdown estrutural (`.MD`) localmente sem gasto de tokens.
- Para artigos sob *paywall*, envie o PDF manualmente no botão **"Enviar PDF"** da linha correspondente.
- Clique em **"Ver PDF / .MD"** para abrir o visualizador integrado lado a lado (PDF original, Markdown renderizado com LaTeX/KaTeX e código-fonte `.md`) e, se desejar, acionar o refinamento seletivo por IA apenas nas páginas com tabelas, figuras ou fórmulas complexas.

### Etapa 3 — Inspecionar, Validar & Pontuar
1. **Seções Analisadas:** Selecione quais seções do artigo devem ser avaliadas (*Title*, *Abstract*, *Introduction*, *Methodology*, *Results*, *Conclusion*, etc.). O Papyr segmenta automaticamente as seções selecionadas a partir do arquivo salvo.
2. **Perguntas & Coerência:** Configure suas perguntas de pesquisa e critérios de coerência científica, ajuste os pesos da pontuação e escolha o modelo Gemini desejado.
3. **Executar Validação:** Clique em **"Validar Todos"** (ou valide individualmente). Clique em qualquer artigo na tabela para abrir a gaveta de inspeção detalhada com citações de evidência e notas do revisor.

### Etapa 4 — Estúdio de Síntese & Exportação de Relatórios
- Assim que **pelo menos 1 artigo** estiver baixado e validado, as abas **4. Estúdio de Síntese** e **Exportar Relatório** são liberadas automaticamente.
- No **Estúdio de Síntese**, anexe PDFs-base para extrair dimensões analíticas ou crie tabelas e quadros comparativos alimentados pelas evidências validadas.
- Em **Exportar Relatório**, escolha o escopo (**Apenas Validados** ou **Todos os Artigos**) e baixe os relatórios em **Markdown (`.md`)** ou **CSV** para Excel / Google Sheets.

---

## 5. Armazenamento, Backups e Segurança

- **Persistência 100% Local (IndexedDB):** Todos os projetos, PDFs originais, arquivos `.MD` e avaliações ficam armazenados localmente no navegador (`papyr_research_db_v1`), suportando centenas de artigos e PDFs sem limites de `localStorage`.
- **Snapshots e Backups Compactados (`.papyr.json.gz`):** Na aba **Backup & Configurações**, exporte arquivos compactados Gzip contendo todos os seus projetos ou crie snapshots instantâneos locais.
- **Detecção Automática de Idioma do Navegador:** A interface inicia automaticamente em **Português (`PT`)** quando o navegador está configurado em `pt-BR` ou `pt-PT`, e em **Inglês (`EN`)** para qualquer outro idioma (com botão `PT / EN` para alternância manual).
- **Segurança por Padrão:**
  - Nenhuma chave de API (`GEMINI_API_KEY`, `OPENALEX_API_KEY`, `SEMANTIC_SCHOLAR_API_KEY`, `CORE_API_KEY`) é exposta ao frontend.
  - Todas as rotas `/api/*` exigem verificação de origem (`same-origin`), cabeçalho customizado e token de sessão HMAC efêmero em memória.
  - Proteção anti-SSRF em todos os downloads externos e neutralização de injeção de fórmulas em exportações CSV.

---

## 6. Scripts Disponíveis

| Comando | Descrição |
| :--- | :--- |
| `npm run dev` | Inicia o servidor Express + Vite em modo de desenvolvimento na porta `15547` (ou `PORT` definida no `.env`). |
| `npm run build` | Compila o bundle de produção do frontend na pasta `dist/`. |
| `npm start` | Inicia o servidor em modo de produção. |
| `npm run lint` | Executa a verificação estática de tipos TypeScript (`tsc --noEmit`). |
| `npm run test:pdf` | Executa a suíte automatizada de testes de extração PDF → Markdown, LaTeX, remoção de links e guarda de identidade de título. |
