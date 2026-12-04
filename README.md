# CPI Interface Summary

A web dashboard for monitoring SAP Cloud Integration (CPI) interfaces across multiple environments.

## Screenshots

> Captured against demo/mock data — no real tenant hostnames, credentials, or package names are shown.

| Interface Directory | Environment Selector |
|---|---|
| ![Interface directory listing all CPI packages](docs/screenshots/directory.jpg) | ![Environment selector with health summary](docs/screenshots/env-selector.jpg) |

| Dashboard Overview | Message Processing Logs |
|---|---|
| ![iFlow dashboard overview with package health and artifacts](docs/screenshots/dashboard-overview.jpg) | ![MPL list with status, sender/receiver, and filters](docs/screenshots/mpls.jpg) |

**External Parameters**

![External parameters (configurations) per iFlow](docs/screenshots/external-parameters.jpg)

## Features

- **Environment Overview** – Select from the environments declared in `ENVIRONMENTS`
- **Message Processing Logs (MPLs)** – View latest messages with status, timestamps, sender/receiver, filterable by status and by time range: presets (last 5 min … last month) or a **custom date/time range** (`&timerange=custom&from=<ISO>&to=<ISO>`, shareable via URL)
- **AI insights with attachment context** – For failed messages, the server also reads the MPL's attachments, extracts only troubleshooting information (exceptions, faults, HTTP errors, "caused by"…), redacts secrets and adds a condensed summary to the AI prompt. Attachment content is never shown in the browser, written to logs or sent raw to the LLM; the UI only shows counts. Attachment sizes are checked before download and the summary is hard-capped (see `ATTACHMENT_*` in `.env.example`). To troubleshoot why an attachment wasn't used, set `LLM_LOG_ATTACHMENT_DETAILS=true` (debug only): `llm.log` then gets a per-attachment report with skip reasons, extracted findings and previews
- **External Parameters** – View runtime configurations (externalized parameters) of deployed iFlows
- **Variables** – Inspect runtime variables of deployed artifacts
- **Runtime Info** – See deployment status, version, deployed by/on
- **Deep Linking** – Navigate directly to a specific interface, environment, and section via URL parameters
- **ALL Environments** – A special aggregate tile that queries every configured environment for a package at once, for cross-environment monitoring and comparison (see below)

### The "ALL Environments" tile

Alongside the real environment tiles (DEV, TEST, PREPROD, PROD, …), the environment selector always shows an extra **ALL Environments** tile once at least one real environment is configured. Selecting it (`&env=ALL`) fans a single request out to every configured environment in parallel and merges the results, rather than showing one tenant at a time:

- **Overview** – package health and deployment status per environment, side by side.
- **Messages (MPLs)** – MPLs from every environment merged into one timeline, each row tagged with its source environment, so you can see a failure in PROD next to the same message flow succeeding in TEST without switching tiles.
- **External Parameters** – one comparison table per iFlow with a column per environment. Rows where a parameter's value differs across environments are highlighted, so drift (e.g. a receiver URL that was updated in TEST but not promoted to PROD) is visible at a glance.
- **Configured URLs** – one panel per environment showing its extracted endpoint URLs and `sap-client`, laid out side by side for the same kind of drift check.

![ALL Environments external parameters comparison, with a differing receiver.url row highlighted between DEV and PROD](docs/screenshots/all-environments-configurations.jpg)

This is the fastest way to answer "is this package configured consistently everywhere?" or "did this message fail only in PROD?" without opening each environment tile individually.

## URL Routing

The app uses query parameters for navigation — there is no client-side framework, every view is a distinct, shareable URL:

| URL | View |
|-----|------|
| `/` | Package directory (all known interfaces) |
| `/?mid=MID-965` | Resolves an MID reference to its package, then redirects |
| `/?package=MyFlow` | Environment selector for "MyFlow" |
| `/?package=MyFlow&env=PROD` | Dashboard overview for "MyFlow" on PROD |
| `/?package=MyFlow&env=PROD&section=mpls` | Message Processing Logs |
| `/?package=MyFlow&env=PROD&section=configurations` | External parameters view |
| `/?package=MyFlow&env=PROD&section=urls` | Configured URLs view |
| `/?package=MyFlow&env=PROD&section=mpls&status=FAILED` | MPLs pre-filtered by status |
| `/?package=MyFlow&env=ALL` | Aggregated overview across every configured environment |

### Bookmarking a package for ongoing monitoring

Because every view lives entirely in the URL (no login, no client-side state that isn't reconstructible from the query string), any of the links above can be bookmarked and reopened later and it will render exactly the same view again — same package, same environment, same tab, same filters.

This is intended for business analysts and interface owners who track a small set of packages day to day: bookmark `/?package=MyFlow&env=PROD` (or the `&env=ALL` variant to watch every environment at once) for each interface you own, and put them in a browser favorites folder. Opening the folder gives a one-click health check across your portfolio without re-navigating the directory or re-applying filters each time. The same applies to a deep link into a specific failed message (`section=mpls&status=FAILED`) if you want a bookmark that always shows current failures for that flow.

## Prerequisites

- **Node.js** ≥ 18
- **SAP CPI** tenants with OAuth2 client credentials (service keys) for the Integration Suite API

## Quick Start

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environments

Copy the example env file and fill in your tenant details:

```bash
cp .env.example .env
```

Edit `.env` with your real values. Each environment needs:

```bash
ENVIRONMENTS=DEV,TEST,PREPROD,PROD
MPL_SEARCH_ADDITIONAL_FILTERS=IdTech,IdBusiness,SAP_Receiver
SHOW_PACKAGE_OVERVIEW_HEALTH=
SHOW_PACKAGE_ENVIRONMENT_OVERVIEW_HEALTH=
SHOW_MPLS_SECTION=
SHOW_CONFIGURATIONS_SECTION=
SHOW_URLS_SECTION=
```

| Variable | Description |
|----------|-------------|
| `<ENV>_CPI_HOST` | CPI runtime URL, e.g. `https://xxxxxx.it-cpi018.cfapps.eu10.hana.ondemand.com` |
| `<ENV>_TOKEN_URL` | OAuth token endpoint, e.g. `https://xxxxxx.authentication.eu10.hana.ondemand.com/oauth/token` |
| `<ENV>_CLIENT_ID` | OAuth client ID from the service key |
| `<ENV>_CLIENT_SECRET` | OAuth client secret from the service key |

`ENVIRONMENTS` defines both the environment tiles shown in the UI and the prefixes used for the matching CPI settings.
For example, if `ENVIRONMENTS=DEV,QA`, the app will look for `DEV_CPI_HOST`, `DEV_TOKEN_URL`, `QA_CPI_HOST`, `QA_TOKEN_URL`, and so on. Every environment you list must have all four `<ENV>_*` variables set, or the app refuses to use it.

#### Where these four values come from (SAP BTP)

Each `<ENV>_*` block corresponds to one SAP BTP subaccount / CPI tenant. The app authenticates as a technical OAuth2 client, not a user — so per environment you need a **Process Integration Runtime service instance with plan `api`**, not a user login:

1. In **SAP BTP Cockpit**, open the subaccount for that environment (DEV, TEST, PREPROD, PROD, …).
2. Go to **Instances and Subscriptions → Create** (or **Service Marketplace** → find *Process Integration Runtime*).
3. Create a service instance of **Process Integration Runtime** with plan **`api`**. This is what exposes the CPI OData API to an OAuth2 client — the standard end-user CPI login/plan will not work here.
4. Open the new instance → **Create Service Key**. The generated JSON contains the four values you need:
   - `url` → `<ENV>_CPI_HOST`
   - `tokenurl` (or `uaa.url` + `/oauth/token`) → `<ENV>_TOKEN_URL`
   - `clientid` (or `uaa.clientid`) → `<ENV>_CLIENT_ID`
   - `clientsecret` (or `uaa.clientsecret`) → `<ENV>_CLIENT_SECRET`
5. Repeat per environment/tenant, using the matching `<ENV>_` prefix from your `ENVIRONMENTS` list.

The resulting client only needs read access to the Integration Content and Message Processing Log APIs — it never needs deploy/write scopes for this dashboard to function.

`MPL_SEARCH_ADDITIONAL_FILTERS` defines which extra custom-header filters appear in the MPL search UI.
For example, `MPL_SEARCH_ADDITIONAL_FILTERS=IdTech,IdBusiness,SAP_Receiver` adds those three inputs next to the fixed MPL ID and Message Type filters.

`SHOW_PACKAGE_OVERVIEW_HEALTH` and `SHOW_PACKAGE_ENVIRONMENT_OVERVIEW_HEALTH` control whether the package health widget is shown on the package overview and package+environment overview pages.

`SHOW_MPLS_SECTION`, `SHOW_CONFIGURATIONS_SECTION`, and `SHOW_URLS_SECTION` control whether the Messages, External Parameters, and Configured URLs sections are available in the dashboard.
Leave these values blank to keep the default visible behavior, or set them to `false` to hide the corresponding UI.

### 3. (Optional) Configure AI failure insights

AI-generated insights for failed MPLs are **entirely optional** and off by default. If none of `OPENAI_API_KEY`, `LLM_API_KEY`, `LLM_API_BASE`, or `OPENAI_BASE_URL` is set, the app runs normally without ever calling an LLM: no outbound calls are attempted, and the "AI Insight" panel simply doesn't render on failed messages — only the raw error text and headers are shown.

To enable it, the app supports two configuration styles:

```bash
# Preferred for OpenAI-hosted usage
OPENAI_API_KEY=
OPENAI_MODEL=gpt-4.1-mini
OPENAI_BASE_URL=https://api.openai.com/v1

# Optional for OpenAI organization/project scoping
OPENAI_ORGANIZATION=
OPENAI_PROJECT=

# Backward-compatible for local or other OpenAI-compatible providers
LLM_API_KEY=
LLM_API_BASE=http://127.0.0.1:8050/v1
LLM_MODEL=local-model
```

If `OPENAI_API_KEY` is set, the service defaults to the hosted OpenAI endpoint and uses `OPENAI_MODEL` when provided.
If you want to use a local OpenAI-compatible server instead (LM Studio, Ollama, etc.), leave `OPENAI_API_KEY` unset and set `LLM_API_BASE` (and `LLM_MODEL`) explicitly — an explicit `LLM_API_BASE` is what turns the feature on for local setups.
For local reasoning models (e.g. Qwen3), set `LLM_DISABLE_THINKING=true` to send `enable_thinking: false` and prefix prompts with `/no_think`. Any `<think>…</think>` blocks in replies are always stripped.

### 4. Start the server

```bash
npm start
```

This runs `node server/index.js`, which serves both the API and the static frontend from a single Express process — there's no separate frontend build/dev server to start.

The app listens on **`PORT`** from your `.env` — `.env.example` ships with `PORT=50900`, and the server falls back to `3000` if `PORT` is unset entirely. Open **http://localhost:50900** (or whatever `PORT` you set) once the server logs `🚀 CPI Interface Summary running at http://localhost:<port>`.

For local frontend iteration, edit files under `public/` and just refresh the browser — no build step or restart needed. Backend changes under `server/` require restarting `npm start`.

### Alternative: run with Docker

Instead of `npm install` / `npm start`, you can build and run the app in a container:

```bash
docker compose up --build
```

This builds the image from the included `Dockerfile` (Node 20-alpine, multi-stage) and starts it via `docker-compose.yml`, which:

- Loads your `.env` file (same one from step 2 — create it before running this)
- Exposes the app on **http://localhost:50900**
- Mounts `./data/insight_cache.db` and `./data/insight_cache.json` from the host, so the LLM insight cache survives container restarts

Use `docker compose up --build -d` to run it in the background, and `docker compose down` to stop it.

## Architecture

```
┌──────────────────────────────────────────────────┐
│                  Browser (SPA)                    │
│  ┌──────────┐ ┌─────────┐ ┌───────────────────┐  │
│  │ router.js│ │ api.js  │ │   components.js   │  │
│  └──────────┘ └────┬────┘ └───────────────────┘  │
│                    │                              │
│                    │ fetch /api/...               │
└────────────────────┼─────────────────────────────┘
                     │
┌────────────────────┼─────────────────────────────┐
│   Express Server   │  (server/index.js)           │
│                    │                              │
│   ┌────────────────▼───────────────────────────┐  │
│   │           cpiApi.js                        │  │
│   │  OAuth2 token management + OData calls     │  │
│   └──────┬─────────┬──────────┬───────────────┘  │
│          │         │          │                   │
└──────────┼─────────┼──────────┼──────────────────┘
           │         │          │
     ┌─────▼──┐ ┌────▼───┐ ┌───▼────┐
     │  DEV   │ │  TEST  │ │  PROD  │  ... SAP CPI Tenants
     └────────┘ └────────┘ └────────┘
```

## Project Structure

```
CPIInterfaceSummary/
├── public/                  # Frontend SPA
│   ├── index.html           # Single page shell
│   ├── css/
│   │   └── styles.css       # SAP Fiori-inspired styling
│   └── js/
│       ├── api.js           # Frontend API client
│       ├── router.js        # Query-parameter based routing
│       ├── components.js    # UI rendering functions
│       └── app.js           # Main application controller
├── server/
│   ├── index.js             # Express server + API routes
│   └── cpiApi.js            # SAP CPI OData API client with OAuth2
├── .env.example             # Environment configuration template
├── .gitignore
├── package.json
└── README.md
```

## SAP CPI APIs Used

| API Endpoint | Purpose |
|-------------|---------|
| `IntegrationDesigntimeArtifacts` | iFlow metadata (design-time) |
| `IntegrationDesigntimeArtifacts/.../Configurations` | Externalized parameters |
| `IntegrationRuntimeArtifacts` | Deployed artifact status |
| `IntegrationRuntimeArtifacts/.../Variables` | Runtime variables |
| `MessageProcessingLogs` | Message execution logs (MPLs) |
| `MessageProcessingLogs/.../ErrorInformation` | Error details per message |

All accessed via the **SAP Cloud Integration OData API** (`/api/v1/`).

## Development

To modify the frontend, just edit files in `public/` – no build step required.

For backend changes, restart the server after editing files in `server/`.

## Security Notes

- The backend server acts as a proxy – **credentials never reach the browser**
- OAuth tokens are cached server-side until near expiry
- The `.env` file with secrets is excluded from git via `.gitignore`
- TLS certificates are validated by default. Behind a TLS-intercepting proxy, set `NODE_EXTRA_CA_CERTS=/path/to/ca.pem`. As a last resort, `ALLOW_INSECURE_TLS=true` disables certificate validation for all outbound calls; never use it in production
- For production deployment, consider adding authentication to the app itself (e.g., passport.js, SAP BTP App Router)

## License

MIT
