# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm install   # Install dependencies
npm start     # Start Express server on port 3000 (default)
```

No build step, test framework, or linter is configured. Frontend changes (in `public/`) take effect immediately; backend changes (in `server/`) require a server restart.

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
- **`llmService.js`**: Calls a local OpenAI-compatible LLM API to generate failure insights from MPL error messages. Also parses URL and `sap-client` from external parameters.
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

Optional LLM config: `LLM_API_BASE`, `LLM_MODEL`, `LLM_API_KEY`.

### Data files

- **`docsAndTags.csv`**: Maps MID identifiers to package names (used by MID-resolution route).
- **`insight_cache.json` / `insight_cache.db`**: LLM insight cache (auto-created).
