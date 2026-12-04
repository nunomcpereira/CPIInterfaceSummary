# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm install   # Install dependencies
npm start     # Start Express server (port 50900 by default)
npm test      # Run API tests (node --test test/api/*.test.js)
npm run test:ui  # Run Playwright UI tests (test/ui), auto-starts server on port 3900
```

No build step or linter is configured. Frontend changes (in `public/`) take effect immediately; backend changes (in `server/`) require a server restart.

`server/index.js` exports `{ app, start, loadDocsFromUrl }` and only auto-starts when run directly (`require.main === module`), so tests/tools can `require()` it without binding the port.

### Docker

`Dockerfile` + `docker-compose.yml` build a production image (Node 20-alpine, multi-stage). The app listens on port 50900 inside the container; `insight_cache.db`/`insight_cache.json` are mounted from `./data`.

## Architecture

This is a **Node.js/Express** backend + **vanilla JS** SPA frontend that acts as a dashboard for monitoring SAP Cloud Integration (CPI) iFlows across multiple environments (DEV, TEST, PREPROD, PROD).

### Request flow

```
Browser SPA (public/)
  └─ public/api.js (fetch wrapper)
       └─ Express routes (server/index.js)
            ├─ server/cpiApi.js  →  SAP CPI OData API (OAuth2)
            ├─ server/llmService.js  →  Local LLM (OpenAI-compatible)
            └─ server/insightCache.js  →  SQLite or JSON cache
```

### Backend (`server/`)

- **`index.js`**: Entry point. Defines all Express routes (`/api/environments`, `/api/packages`, `/api/:env/package/*`, `/api/llm/*`), loads `docsAndTags.csv` for MID→package mapping, validates env config.
- **`cpiApi.js`**: SAP CPI OData client. Handles OAuth2 client-credentials token fetching (with server-side caching), and exposes functions to fetch packages, iFlows, runtime artifacts, configurations, and Message Processing Logs (MPLs).
- **`llmService.js`**: Calls a local OpenAI-compatible LLM API (or OpenAI itself) to generate failure insights from MPL error messages. Also parses URL and `sap-client` from external parameters. Redacts secrets (tokens, keys, passwords) before writing to `llm.log` (0600 permissions).
- **`insightCache.js`**: Caches LLM responses. Uses SQLite (`better-sqlite3`) with a JSON file fallback. Deduplicates by SHA-256 hashing of normalized error text (GUIDs/timestamps stripped).

### Frontend (`public/`)

- **`app.js`**: Main controller — reads URL params, calls `api.js`, orchestrates rendering.
- **`router.js`**: Query-parameter-based routing (no client-side framework).
- **`api.js`**: Thin fetch wrapper for all backend endpoints.
- **`components.js`**: Pure DOM rendering functions for each view.

### URL routing

Navigation is entirely via query parameters:

| URL | View |
|-----|------|
| `/` | Package directory |
| `?mid=MID-965` | Resolves MID → package, redirects |
| `?package=MyFlow` | Environment selector |
| `?package=MyFlow&env=PROD` | iFlow dashboard (overview tab) |
| `?package=MyFlow&env=PROD&section=mpls` | Message Processing Logs |
| `?package=MyFlow&env=PROD&section=configurations` | External parameters |
| `?package=MyFlow&env=PROD&status=FAILED` | MPLs filtered by status |

### Configuration

Copy `.env.example` to `.env`. Each CPI environment needs four variables:

```
<ENV>_CPI_HOST, <ENV>_TOKEN_URL, <ENV>_CLIENT_ID, <ENV>_CLIENT_SECRET
```

Optional LLM config: `LLM_API_BASE`, `LLM_MODEL`, `LLM_API_KEY`, `LLM_DISABLE_THINKING` (local reasoning models: `enable_thinking:false` + `/no_think`; `<think>` blocks are always stripped).

AI insights (`POST /api/llm/mpl-insight`, body includes `env` + `messageGuid`) mine the MPL attachments via `server/attachmentInsights.js`: sizes are checked from attachment metadata before download, binary is skipped, only troubleshooting lines are extracted (split at XML/JSON field boundaries so sibling payload fields are not included), redacted, de-duplicated and capped (`ATTACHMENT_MAX_COUNT`, `ATTACHMENT_MAX_BYTES`, `ATTACHMENT_TOTAL_MAX_BYTES`, `ATTACHMENT_CONTEXT_MAX_CHARS`). **Invariant: raw attachment content must never reach the browser, logs (`llm.log` stores a placeholder) or the LLM** — the browser gets counts only. The insight cache key includes the extracted findings. XML/JSON are read as structure (element path + value; CDATA is unwrapped and re-parsed), so an error's signal can sit in the element name (`<error><message>…`) without pulling in payload siblings. Debug: `LLM_LOG_ATTACHMENT_DETAILS=true` writes a per-attachment report (skip reasons, findings, previews of misses) to `llm.log` — the one sanctioned exception to the logging invariant, off by default.

MPL time range: presets or `timerange=custom&from=<ISO>&to=<ISO>`. Server routes validate `dateFrom`/`dateTo` (`readDateRange` → 400 on invalid/inverted) and `cpiApi` builds OData literals via `toODataDateTime`/`odataString` — never interpolate raw query values into `$filter`.

Package directory (`/api/packages`) merges `docsAndTags.csv` rows with CPI packages from the first configured env (CSV metadata wins; CPI-only packages are added). `PACKAGE_NAME_PREFIX` (e.g. `FER`) optionally filters both sources. Browser caches the directory for 30 min (`cpi_pkg_directory_v3`).

Other options: `PORT` (default 50900), `MODE=DEBUG` (verbose debug logging), `SUMMARY_CONCURRENCY` (max concurrent CPI API calls when building package summaries, default 3), `ALLOW_INSECURE_TLS=true` (sets `NODE_TLS_REJECT_UNAUTHORIZED=0` process-wide at startup; off by default — prefer `NODE_EXTRA_CA_CERTS`).

### Data files

- **`docsAndTags.csv`**: Maps MID identifiers to package names (used by MID-resolution route).
- **`insight_cache.json` / `insight_cache.db`**: LLM insight cache (auto-created).
