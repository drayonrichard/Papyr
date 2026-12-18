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
- **Endpoint & Network Protections:** Reports involving bypasses of `/api/*` same-origin checks, ephemeral HMAC session tokens, SSRF protections on PDF/external downloads, CSV formula injection on exports, or unsafe local file handling are treated as **in-scope**.
- **User Local Environment:** Issues requiring pre-existing administrative/local shell access to the user's machine or voluntary exposure of the local port (`15547`) to untrusted public networks are generally **out-of-scope**, though hardening suggestions are welcome via standard Issues.
