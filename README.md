# CPI Interface Summary

A web dashboard for monitoring SAP Cloud Integration (CPI) interfaces across multiple environments.

![Architecture](docs/architecture.png)

## Features

- **Environment Overview** – Select from the environments declared in `ENVIRONMENTS`
- **Message Processing Logs (MPLs)** – View latest messages with status, timestamps, sender/receiver, filterable by status
- **External Parameters** – View runtime configurations (externalized parameters) of deployed iFlows
- **Variables** – Inspect runtime variables of deployed artifacts
- **Runtime Info** – See deployment status, version, deployed by/on
- **Deep Linking** – Navigate directly to a specific interface, environment, and section via URL parameters

## URL Routing

The app uses query parameters for navigation:

| URL | View |
|-----|------|
| `/` | Welcome screen |
| `/?iflow=MyFlow` | Environment selector for "MyFlow" |
| `/?iflow=MyFlow&env=PROD` | Dashboard overview for "MyFlow" on PROD |
| `/?iflow=MyFlow&env=PROD&section=mpls` | MPL messages view |
| `/?iflow=MyFlow&env=PROD&section=configurations` | External parameters view |
| `/?iflow=MyFlow&env=PROD&section=variables` | Variables view |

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
For example, if `ENVIRONMENTS=DEV,QA`, the app will look for `DEV_CPI_HOST`, `DEV_TOKEN_URL`, `QA_CPI_HOST`, `QA_TOKEN_URL`, and so on.

`MPL_SEARCH_ADDITIONAL_FILTERS` defines which extra custom-header filters appear in the MPL search UI.
For example, `MPL_SEARCH_ADDITIONAL_FILTERS=IdTech,IdBusiness,SAP_Receiver` adds those three inputs next to the fixed MPL ID and Message Type filters.

`SHOW_PACKAGE_OVERVIEW_HEALTH` and `SHOW_PACKAGE_ENVIRONMENT_OVERVIEW_HEALTH` control whether the package health widget is shown on the package overview and package+environment overview pages.

`SHOW_MPLS_SECTION`, `SHOW_CONFIGURATIONS_SECTION`, and `SHOW_URLS_SECTION` control whether the Messages, External Parameters, and Configured URLs sections are available in the dashboard.
Leave these values blank to keep the default visible behavior, or set them to `false` to hide the corresponding UI.

For AI insight generation, the app now supports two configuration styles:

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
If you want to keep using a local OpenAI-compatible server, leave `OPENAI_API_KEY` unset and continue using `LLM_API_BASE` and `LLM_MODEL`.

#### How to get credentials

1. In SAP BTP Cockpit, go to your subaccount → **Service Instances**
2. Find or create a service instance for **Process Integration Runtime** with plan `api`
3. Create a **Service Key** – this gives you `clientid`, `clientsecret`, `tokenurl`, and `url`

### 3. Start the server

```bash
npm start
```

The app runs at **http://localhost:3000** by default.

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
- For production deployment, consider adding authentication to the app itself (e.g., passport.js, SAP BTP App Router)

## License

Internal use.
