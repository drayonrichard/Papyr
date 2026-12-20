# Security Policy

## Supported Versions

We actively maintain and apply security updates to the latest version on the `main` branch:

| Version | Supported          |
| ------- | ------------------ |
| `main` (latest) | :white_check_mark: |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues or discussions.**

Because this repository has **GitHub Private Vulnerability Reporting** enabled, please submit any suspected vulnerability privately:

1. Go to the [**Security Advisories**](../../security/advisories/new)) page of this repository.
2. Click **"Report a vulnerability"** and describe the issue, steps to reproduce, and potential impact.

We aim to acknowledge reports within **72 hours** and coordinate a fix and disclosure timeline with you.

## Security Architecture Scope (Papyr)

Papyr is designed as a **local-first** platform running on `localhost`:

- **Server-side API keys:** Private keys (`GEMINI_API_KEY`, `OPENALEX_API_KEY`, `SEMANTIC_SCHOLAR_API_KEY`, `CORE_API_KEY`) are read strictly on the local Node.js backend via `.env` and must never be exposed to client bundles.
- **Endpoint & Network Protections:** Reports involving bypasses of `/api/*` same-origin checks, ephemeral HMAC session tokens, SSRF protections on PDF/external downloads (bypassing private/internal IP blocking regardless of `PAPYR_ALLOW_NONSTANDARD_PORTS`), CSV formula injection on exports, or unsafe local file handling are treated as **in-scope**. Voluntarily disabling the port lock via `PAPYR_ALLOW_NONSTANDARD_PORTS=true` on your own server is an intentional advanced setting and is not a vulnerability by itself.
- **User Local Environment:** Issues requiring pre-existing administrative/local shell access to the user's machine or voluntary exposure of the local port (`15547`) to untrusted public networks are generally **out-of-scope**, though hardening suggestions are welcome via standard Issues.

## SSRF Protection

All outbound article scraping, PDF downloads, and public Google Sheets fetches pass through `server/ssrfGuard.ts`:

- **Scheme & credentials:** Only `http:` and `https:` URLs are allowed; embedded credentials (`http://user:pass@host`) are rejected.
- **IP & hostname blocklist:** Rejects `localhost`, `*.localhost`, `*.local`, `*.internal`, `metadata.google.internal`, and all private, loopback, link-local/cloud metadata (`169.254.169.254`), CGNAT (`100.64.0.0/10`), benchmarking (`198.18.0.0/15`), documentation, multicast, broadcast, and reserved IPv4/IPv6 ranges — including compressed and hex IPv4-mapped IPv6 (`::ffff:7f00:1`), NAT64 (`64:ff9b::/96`), and 6to4 (`2002::/16`).
- **Connection-time IP pinning (DNS-rebinding defense):** Outbound requests use a dedicated `undici` `Agent` whose socket-level `connect.lookup` resolves DNS and validates every returned IP **at connection time**, eliminating TOCTOU / DNS-rebinding gaps.
- **Manual redirect validation:** Automatic redirects are disabled (`redirect: 'manual'`), and every hop (up to 5) is re-validated before connecting.
- **Strict DOI handling:** DOIs are validated against `^10\.\d{4,9}\/\S+$` (max 300 chars) and resolved exclusively against the constant host `https://doi.org/`.
- **Outbound port lock:**

| Setting | Default | What it allows | What stays blocked |
| :--- | :--- | :--- | :--- |
| `PAPYR_ALLOW_NONSTANDARD_PORTS` | `false` (lock active) | When set to `true` in `.env` (server restart required), allows non-standard ports (1–65535) on **public** hosts (e.g., institutional repositories on `:8080`). | Private IPs, loopback, link-local/cloud metadata, `localhost`, `*.internal`, non-HTTP(S) schemes, and embedded credentials remain blocked. |
| `PAPYR_DOCLING_MODELS_ROOT` | User home directory (`os.homedir()`) | Overrides the trusted root directory allowed when importing offline IBM Docling weights (`modelsSource`). | UNC network shares (`\\server\share`), symbolic-link escapes, and paths outside the configured root remain blocked. |

The port lock is intentionally **not** exposed in the UI or any HTTP endpoint so that an untrusted request cannot weaken server-side network restrictions.

### Static Analysis Note (CodeQL `js/request-forgery`)

Fetching user-supplied article URLs is an intentional core feature of Papyr. Static taint analyzers such as CodeQL only treat hostname allowlists as sanitizers and do not model socket-level IP validation (`connect.lookup`). Accordingly, the residual `js/request-forgery` alert on the free-form `url` parameter is an accepted, mitigated risk backed by the controls above.
