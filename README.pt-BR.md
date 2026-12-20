# Papyr

**Revisão Sistemática de Literatura, Descoberta Acadêmica, Conversão PDF para Markdown (`.MD`) e Síntese Científica via IA**

🌐 **Idioma / Language:** **[English](./README.md)** · **[Português (PT-BR)](./README.pt-BR.md)**

**Website:** [https://drayonrichard.github.io/Papyr/](https://drayonrichard.github.io/Papyr/) · **Repository:** [https://github.com/drayonrichard/Papyr](https://github.com/drayonrichard/Papyr) · **Author:** Drayon R. M. D. Silva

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

O **Papyr** é uma plataforma web *local-first* que centraliza todo o ciclo de trabalho de uma **Revisão Sistemática de Literatura (RSL)** ou de um mapeamento científico:

1. **Descoberta e Importação:** Pesquise em vários agregadores acadêmicos, execute *snowballing* bidirecional ou importe de planilhas do Google Sheets, CSVs locais e PDFs em lote.
2. **Coleta de Textos Completos e Conversão Estrutural:** Resolva automaticamente PDFs Open Access e converta-os localmente (0 tokens) em Markdown (`.MD`) estruturado e sem links, com normalização de fórmulas LaTeX/KaTeX e refinamento multimodal opcional por IA, página a página.
3. **Inspeção, Validação e Pontuação:** Avalie os artigos frente a perguntas de pesquisa personalizadas, critérios de coerência científica e impacto de citações.
4. **Síntese Científica e Relatórios:** Extraia esquemas analíticos de PDFs-base, monte tabelas e quadros de síntese personalizados ou a Tétrade de McLuhan, e exporte relatórios em Markdown (`.md`) e CSV.

---

## 2. Principais Recursos

- **Busca Acadêmica Unificada & Snowballing:** Consultas integradas a **OpenAlex**, **Crossref**, **arXiv**, **DBLP**, **Semantic Scholar** e **CORE**, com deduplicação automática por DOI/título e *snowballing* bidirecional (referências citadas pelo artigo e artigos que o citam).
- **Pipeline PDF → Markdown (`.MD`) de Alta Integridade:**
  - Resolução automática de repositórios Open Access (*arXiv*, *HAL*, *Europe PMC*, *OpenReview*, *ACL Anthology*, *DOI*).
  - Conversão local (0 tokens) do PDF para Markdown, removendo 100% dos links espúrios e normalizando os delimitadores matemáticos LaTeX (`$...$` e `$$...$$`).
  - Detecção automática de páginas com figuras, tabelas complexas, fórmulas densas ou codificação de fonte corrompida, para refinamento multimodal seletivo por IA, uma página por vez.
- **Validador Científico Unificado:**
  - Seleção das seções avaliadas (*Title*, *Abstract*, *Keywords*, *Introduction*, *Methodology*, *Results*, *Resume*, *Conclusion*), com extração automática sob demanda a partir do arquivo salvo.
  - Avaliação simultânea de **Perguntas de Pesquisa** (*Sim / Parcial / Não* + citações textuais como evidência) e de **Critérios de Coerência Científica**.
  - **Score Composto (0–100)** que combina pesos configuráveis para Perguntas de Pesquisa, Coerência Científica e Citações.
- **Estúdio de Síntese & Exportação:**
  - Extração de dimensões analíticas a partir de **PDFs-Base** de referência.
  - Criação de visões de síntese personalizadas (Tabelas e Quadros) ou uso do modelo **Síntese Estruturada (Tétrade de McLuhan + Tabela Sintetizada)**.
  - Exportação de relatórios completos em **Markdown (`.md`)** e **CSV** (filtrando entre *Apenas Validados* ou *Todos os Artigos*).

---

## 3. Instalação e Configuração

### Pré-requisitos
- **Node.js** `v22.18+` (ou `v24+` / `v26+`, que executam TypeScript nativamente, sem `esbuild`/`tsx`)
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

# E-mail de contato para o Polite Pool do OpenAlex e do Crossref (recomendado)
ACADEMIC_API_EMAIL=seu_email@dominio.com

# Chaves opcionais para agregadores com cota dedicada no servidor:
OPENALEX_API_KEY=
SEMANTIC_SCHOLAR_API_KEY=
CORE_API_KEY=

# Avançado: libera URLs de artigos em portas não padrão (padrão: false = apenas 80/443).
# IPs privados/loopback continuam bloqueados mesmo com true.
# PAPYR_ALLOW_NONSTANDARD_PORTS=false
```

> **Dica:** Você pode iniciar o servidor antes de preencher a `GEMINI_API_KEY`. A tela de configuração inicial do Papyr recarrega o `.env` dinamicamente ao clicar em **"Verificar & Liberar Gemini"**, sem reiniciar o terminal, ou permite continuar em **Modo Local (0 tokens)** para descoberta e download de PDFs.

### Passo 3: Iniciar a aplicação

```bash
npm run dev
```

Acesse no navegador:
**[http://localhost:15547](http://localhost:15547)**

### Opcional: tabelas e fórmulas melhores com o IBM Docling

O Papyr converte PDFs com um extrator Node.js embutido. Ele preserva o texto e, como reconstrói as tabelas a partir da posição das palavras (sem precisar de linhas de grade e juntando células de várias linhas), as tabelas saem como tabelas Markdown sempre que as colunas são separadas por vãos claros e a página tem uma legenda "Table N" ou ao menos 6 linhas. Quando não tem certeza, deixa as linhas originais intactas, e só reformata palavras que já estão na página. Os símbolos matemáticos, porém, ainda podem se perder. O [IBM Docling](https://github.com/docling-project/docling-serve) recupera os dois, mas é **opcional**: o app funciona por completo sem ele, e ele vem desligado por padrão.

**Ativação em um clique.** Abra **Backup & Configurações → Motor de PDF para .MD (opcional) → Ativar automaticamente**. Antes de qualquer coisa, o Papyr verifica, sem instalar nada, se consegue mesmo fazer isso: Python 3.10+, cerca de 8 GB livres em disco, uma pasta segura (fora do OneDrive/Dropbox) e acesso a `pypi.org` e `huggingface.co`. Se a sua rede bloqueia o Hugging Face (comum em proxies corporativos como o Zscaler), ele para ali mesmo e continua usando o extrator nativo. Quando todas as verificações passam, cria um ambiente isolado em `~/.papyr/docling`, instala uma versão fixa do `docling-serve` (somente *wheels*; nas plataformas com um arquivo de hashes em `server/doclingLocks/`, todas as dependências são verificadas por SHA-256, hoje Windows x64 com Python 3.12), baixa os modelos, inicia o servidor em `127.0.0.1` com uma chave de API aleatória e executa uma conversão de teste. Você pode cancelar a qualquer momento e desativá-lo depois. O resultado de cada PDF só é usado quando não perde texto em comparação com o nativo.

**Sua rede bloqueia o Hugging Face?** Baixe os modelos em outra rede ou computador com `pip install docling-serve==1.43.0` e `python -m docling.cli.tools models download --output-dir docling-models`, copie essa pasta para dentro da sua pasta de usuário (por exemplo `~/Downloads/docling-models`; para autorizar outro disco/partição, defina `PAPYR_DOCLING_MODELS_ROOT` no `.env`) e use **Já baixei os modelos em outra rede** no mesmo cartão (caminho completo). O Papyr copia apenas as subpastas esperadas e, a partir daí, não precisa mais do `huggingface.co`.

**Regenerar o arquivo de hashes.** `node scripts/generateDoclingLock.ts` grava o arquivo de hashes para a plataforma e o Python em que você o executar.

**Manual / avançado.** Se você já executa o `docling-serve` por conta própria, expanda **Avançado** no mesmo cartão, informe o endereço dele (só `localhost` / `127.0.0.1` são aceitos) e salve.

### Avançado: trava de portas de saída (anti-SSRF)

Por padrão, a raspagem e o download de artigos aceitam apenas as portas HTTP/HTTPS padrão (**80** e **443**) para reduzir o risco de SSRF contra serviços internos. Se você precisar baixar artigos de um repositório institucional em uma porta alternativa (por exemplo `:8080`), verá uma mensagem como:

> `Porta :8080 bloqueada por segurança. Usuários avançados podem liberar com PAPYR_ALLOW_NONSTANDARD_PORTS=true no .env.`

- **O que faz:** libera portas não padrão (1–65535) em hosts **públicos** na raspagem e nos downloads de artigos.
- **Padrão:** `false` (trava ativa).
- **Como ativar:** defina `PAPYR_ALLOW_NONSTANDARD_PORTS=true` no `.env` e reinicie o servidor (`npm run dev`).
- **O que NÃO libera:** IPs privados, loopback (`127.0.0.1`, `::1`), link-local / metadados de nuvem (`169.254.169.254`), `localhost` e `*.internal` continuam bloqueados mesmo com a trava desligada.
- **Por que não há opção na interface:** de propósito, para que nenhuma requisição web consiga desligar a proteção. Ative apenas se confiar nas URLs que serão raspadas.

---

## 4. Guia Breve de Usabilidade (Fluxo em 4 Etapas)

### Etapa 0 — Configuração Inicial & Criação do Primeiro Projeto
1. Ao abrir o Papyr pela primeira vez, clique em **"Verificar & Liberar Gemini"** na **Etapa 1** para validar a chave do seu `.env` (ou ative o *Modo Local 0 tokens*).
2. Na **Etapa 2**, escolha o modelo do projeto:
   - **Pesquisa Livre:** Revisões sistemáticas gerais, com visões de síntese personalizadas no Estúdio de Síntese.
   - **Síntese Estruturada (Tétrade + Tabela):** Acrescenta visões dedicadas aos quadrantes da Tétrade de McLuhan e à Tabela de Pontos Sintetizados.
3. Informe o **Nome do Projeto**, o **Tema da Pesquisa** e o **Objetivo Científico** (você pode renomear ou editar esses dados a qualquer momento clicando no ícone de lápis **Editar** na barra lateral ou no cabeçalho).

### Etapa 1 — Descoberta & Importar
- **Busca Acadêmica:** Pesquise por palavras-chave, filtre por ano de publicação, veículo ou Open Access e adicione os artigos selecionados ao projeto. Clique em **Snowballing** em qualquer artigo para explorar as referências citadas ou as citações recebidas.
- **Google Sheets / CSV Local / PDFs em Lote:** Importe planilhas públicas do Google Sheets (com seleção de subplanilha/aba), arquivos CSV locais ou arraste vários PDFs de uma só vez.

### Etapa 2 — Baixar Artigos (OA + PDFs)
- Clique em **"Baixar Pendentes (Bruto)"** para localizar e baixar automaticamente os PDFs Open Access e gerar o Markdown estrutural (`.MD`) localmente, sem gasto de tokens.
- Para artigos sob *paywall*, envie o PDF manualmente no botão **"Enviar PDF"** da linha correspondente.
- Clique em **"Ver PDF / .MD"** para inspecionar o PDF original ao lado do Markdown renderizado (com fórmulas KaTeX) e do código-fonte `.md`, ou para acionar o refinamento seletivo por IA nas páginas com elementos visuais ou fórmulas.

### Etapa 3 — Inspecionar, Validar & Pontuar
1. **Seções Analisadas:** Selecione quais seções do artigo avaliar (*Title*, *Abstract*, *Introduction*, *Methodology*, *Results*, *Conclusion*, etc.). O Papyr extrai automaticamente as seções escolhidas a partir do documento salvo.
2. **Perguntas & Coerência:** Configure suas perguntas de pesquisa, os critérios de coerência científica, os pesos da pontuação e o modelo Gemini desejado.
3. **Executar Validação:** Clique em **"Validar Todos"** (ou valide artigos individualmente). Clique em qualquer linha de artigo para abrir a gaveta de inspeção, com citações de evidência e notas do revisor.

### Etapa 4 — Estúdio de Síntese & Exportação de Relatórios
- Assim que **pelo menos 1 artigo** estiver baixado e validado, o **4. Estúdio de Síntese** e o **Exportar Relatório** são liberados automaticamente.
- No **Estúdio de Síntese**, envie PDFs-base de referência para extrair dimensões analíticas ou sintetizar tabelas e quadros comparativos personalizados.
- Em **Exportar Relatório**, escolha o escopo da exportação (**Apenas Validados** ou **Todos os Artigos**) e baixe os relatórios em **Markdown (`.md`)** ou **CSV**.

---

## 5. Armazenamento, Backups e Segurança

- **Persistência 100% Local (Sem Login):** Todos os projetos, PDFs originais, arquivos `.MD` e resultados de validação ficam armazenados localmente no IndexedDB do navegador (`papyr_research_db_v1`), com acesso direto e imediato e sem nenhuma dependência do Firebase.
- **Central de Backup em 3 Camadas (em Backup & Configurações):**
  1. **Snapshots Gzip Locais e Exportação Manual (`.papyr.json.gz`):** Crie snapshots compactados instantâneos dentro do IndexedDB, ou baixe/restaure manualmente arquivos completos com vários projetos.
  2. **Pasta Local Sincronizada (OneDrive / Google Drive Desktop — Sem Login):** No Chrome/Edge, vincule qualquer pasta local (por exemplo, uma pasta sincronizada do OneDrive ou do Google Drive Desktop) usando a File System Access API do navegador para gravar, listar e restaurar backups `.papyr.json.gz` diretamente no disco.
  3. **Backup Opcional na Nuvem do Google Drive (OAuth nativo do Google Identity Services, Sem Firebase):** Defina `VITE_GOOGLE_CLIENT_ID` no `.env` (um OAuth 2.0 Web Client ID com `http://localhost:15547` em *Authorized JavaScript origins* e a *Google Drive API* habilitada) para sincronizar arquivos `.papyr.json.gz` na pasta `"Papyr Backups"`, usando tokens OAuth estritamente em memória e o escopo restrito `drive.file`.
- **Detecção Automática de Idioma do Navegador:** A interface inicia automaticamente em **Português (`PT`)** quando o idioma do navegador é `pt-BR` ou `pt-PT`, e em **Inglês (`EN`)** para qualquer outro idioma (com um botão `PT / EN` no app para alternar manualmente).
- **Segurança por Padrão:**
  - Todas as chaves de API privadas (`GEMINI_API_KEY`, `OPENALEX_API_KEY`, `SEMANTIC_SCHOLAR_API_KEY`, `CORE_API_KEY`) são lidas estritamente no servidor, via `.env`, e nunca são expostas ao navegador.
  - Todos os endpoints `/api/*` exigem verificação de mesma origem (*same-origin*), cabeçalhos customizados e tokens de sessão HMAC efêmeros em memória.
  - Proteção anti-SSRF em todos os downloads externos: cada IP resolvido é validado no momento da conexão (proteção contra DNS rebinding), redirecionamentos são revalidados e apenas portas 80/443 são aceitas por padrão (veja `PAPYR_ALLOW_NONSTANDARD_PORTS`). Neutralização de injeção de fórmulas nas exportações CSV.

---

## 6. Scripts Disponíveis

| Comando | Descrição |
| :--- | :--- |
| `npm run dev` | Inicia o servidor de desenvolvimento Express + Vite na porta `15547` (ou na `PORT` definida no `.env`). |
| `npm run build` | Compila o bundle de produção do frontend na pasta `dist/`. |
| `npm start` | Inicia o servidor em modo de produção. |
| `npm run lint` | Executa a verificação estática de tipos TypeScript (`tsc --noEmit`). |
| `npm run test:pdf` | Executa a suíte automatizada de testes de extração PDF → Markdown, normalização de LaTeX, remoção de links e guardas de identidade do título da Página 1. |
