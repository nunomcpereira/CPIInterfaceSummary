#!/usr/bin/env bash
# ──────────────────────────────────────────────────
# start.sh – Bootstrap and run CPI Interface Summary
# Usage:  chmod +x start.sh && ./start.sh
# ──────────────────────────────────────────────────
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
NODE_MIN_VERSION=18
LOG_PREFIX="[cpi-summary]"

# ── Colours (no-op if not a terminal) ────────────
if [ -t 1 ]; then
    GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'
else
    GREEN=''; YELLOW=''; RED=''; NC=''
fi

info()  { echo -e "${GREEN}${LOG_PREFIX}${NC} $*"; }
warn()  { echo -e "${YELLOW}${LOG_PREFIX} WARN:${NC} $*"; }
error() { echo -e "${RED}${LOG_PREFIX} ERROR:${NC} $*" >&2; }

# ── 1. Check Node.js ─────────────────────────────
if ! command -v node &>/dev/null; then
    error "Node.js is not installed."
    echo "  Install it with:  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt-get install -y nodejs"
    exit 1
fi

NODE_VERSION=$(node -v | sed 's/v//' | cut -d. -f1)
if [ "$NODE_VERSION" -lt "$NODE_MIN_VERSION" ]; then
    error "Node.js v${NODE_MIN_VERSION}+ is required (found v$(node -v))."
    exit 1
fi
info "Node.js $(node -v) ✔"

# ── 2. Check npm ─────────────────────────────────
if ! command -v npm &>/dev/null; then
    error "npm is not installed. It usually ships with Node.js."
    exit 1
fi
info "npm $(npm -v) ✔"

# ── 3. Move to project root ──────────────────────
cd "$APP_DIR"
info "Working directory: $APP_DIR"

# ── 4. Ensure .env exists ────────────────────────
if [ ! -f ".env" ]; then
    if [ -f ".env.example" ]; then
        warn ".env not found – copying from .env.example"
        cp .env.example .env
        warn "Review .env and fill in your real credentials before going to production."
    else
        error ".env file is missing and no .env.example found."
        error "Create a .env file with your CPI tenant credentials. See README.md."
        exit 1
    fi
fi
info ".env loaded ✔"

# ── 5. Ensure native build tools for better-sqlite3 ──
# better-sqlite3 compiles a native C++ addon; needs python3, make, g++
NEED_BUILD_TOOLS=false
for tool in python3 make g++; do
    if ! command -v "$tool" &>/dev/null; then
        NEED_BUILD_TOOLS=true
        warn "Missing build tool: $tool"
    fi
done

if $NEED_BUILD_TOOLS; then
    info "Installing build essentials for native modules (better-sqlite3)…"
    if command -v apt-get &>/dev/null; then
        sudo apt-get update -qq && sudo apt-get install -y -qq build-essential python3 >/dev/null 2>&1
    elif command -v yum &>/dev/null; then
        sudo yum groupinstall -y "Development Tools" && sudo yum install -y python3 >/dev/null 2>&1
    else
        error "Cannot auto-install build tools. Please install: build-essential (gcc, g++, make) and python3"
        exit 1
    fi
    info "Build tools installed ✔"
else
    info "Build tools available ✔"
fi

# ── 6. Install / update dependencies ─────────────
if [ ! -d "node_modules" ]; then
    info "Installing dependencies (first run)…"
    npm install --production
elif [ "package.json" -nt "node_modules" ]; then
    info "package.json changed – updating dependencies…"
    npm install --production
else
    info "Dependencies up to date ✔"
fi

# Ensure better-sqlite3 native addon is compiled for this platform
if [ ! -f "node_modules/better-sqlite3/build/Release/better_sqlite3.node" ]; then
    info "Rebuilding better-sqlite3 native addon…"
    npm rebuild better-sqlite3 || {
        warn "better-sqlite3 rebuild failed – AI insight cache will use JSON fallback."
    }
else
    info "better-sqlite3 native addon ✔"
fi

# ── 7. Resolve port ──────────────────────────────
PORT=$(grep -E '^PORT=' .env 2>/dev/null | cut -d= -f2 | tr -d '[:space:]')
PORT=${PORT:-3000}

# ── 8. Start the server ──────────────────────────
info "Starting CPI Interface Summary on port ${PORT}…"
echo ""
exec node server/index.js
