/**
 * insightCache.js – SQLite cache for AI failure insights
 *
 * Before querying the LLM, the error message is "normalised":
 *   – GUIDs, message-processing-log IDs, timestamps, numbers that
 *     look like unique IDs are stripped / replaced with placeholders.
 * The normalised text is hashed (SHA-256) and used as the cache key.
 *
 * Falls back to a simple JSON file if better-sqlite3 is not installed.
 */

const crypto = require('crypto');
const path   = require('path');
const fs     = require('fs');
const { logSafe } = require('./logSafe');

// INSIGHT_CACHE_DIR lets tests (or deployments) keep the cache elsewhere; default is the app root.
const CACHE_DIR = process.env.INSIGHT_CACHE_DIR || path.join(__dirname, '..');
const DB_PATH = path.join(CACHE_DIR, 'insight_cache.db');

// ── Normalisation ────────────────────────────────
// The goal is to collapse error messages that only differ by runtime-unique
// values (message GUIDs, timestamps, numeric IDs) into one canonical form
// so we get a single cache entry instead of thousands of near-duplicates.

function normaliseError(text) {
    if (!text) return '';
    let s = text;

    // 1. Replace UUIDs / GUIDs  (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)
    s = s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<GUID>');

    // 2. Replace SAP CPI-style MPL / message IDs  (AGm4-0bcyjo-_gMq… base64-ish)
    s = s.replace(/\b[A-Za-z0-9_-]{16,}\b/g, (match) => {
        // Only replace if it looks like an ID (mix of upper, lower, digits)
        if (/[A-Z]/.test(match) && /[a-z0-9]/.test(match) && /\d/.test(match)) {
            return '<ID>';
        }
        return match;
    });

    // 3. Replace ISO timestamps  (2026-03-27T06:57:10.123Z  or  2026-03-27 06:57:10)
    s = s.replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}[.\d]*/g, '<TIMESTAMP>');

    // 4. Replace OData Date(nnnnn) timestamps
    s = s.replace(/Date\(\d+\)/g, 'Date(<TS>)');

    // 5. Replace long numeric sequences that look like IDs (6+ digits)
    s = s.replace(/\b\d{6,}\b/g, '<NUM>');

    // 6. Collapse whitespace
    s = s.replace(/\s+/g, ' ').trim();

    return s;
}

function hashKey(normalisedText, iflowName) {
    // Include iflow name in hash so different flows with identical errors get separate insights
    const input = `${(iflowName || '').trim()}||${normalisedText}`;
    return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

// ═══════════════════════════════════════════════════
// SQLite backend (preferred)
// ═══════════════════════════════════════════════════

let db = null;

function initSqlite() {
    try {
        const Database = require('better-sqlite3');
        db = new Database(DB_PATH);
        db.pragma('journal_mode = WAL');
        db.exec(`
            CREATE TABLE IF NOT EXISTS insight_cache (
                hash        TEXT PRIMARY KEY,
                normalised  TEXT NOT NULL,
                iflow       TEXT NOT NULL DEFAULT '',
                insight     TEXT NOT NULL,
                model       TEXT NOT NULL DEFAULT '',
                created_at  TEXT NOT NULL DEFAULT (datetime('now')),
                hit_count   INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_cache_created ON insight_cache(created_at);

            CREATE TABLE IF NOT EXISTS mpl_log (
                guid              TEXT PRIMARY KEY,
                env               TEXT NOT NULL DEFAULT '',
                iflow             TEXT NOT NULL DEFAULT '',
                status            TEXT NOT NULL DEFAULT '',
                log_start         TEXT,
                log_end           TEXT,
                sender            TEXT DEFAULT '',
                receiver          TEXT DEFAULT '',
                correlation_id    TEXT DEFAULT '',
                error_message     TEXT,
                insight           TEXT,
                fetched_at        TEXT NOT NULL DEFAULT (datetime('now')),
                detail_fetched_at TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_mpl_env_iflow ON mpl_log(env, iflow);
            CREATE INDEX IF NOT EXISTS idx_mpl_status    ON mpl_log(status);
            CREATE INDEX IF NOT EXISTS idx_mpl_fetched   ON mpl_log(fetched_at);
        `);
        console.log('[Cache] SQLite insight cache ready:', DB_PATH);
        return true;
    } catch (err) {
        console.warn('[Cache] better-sqlite3 not available, falling back to JSON file cache:', err.message);
        return false;
    }
}

// ═══════════════════════════════════════════════════
// JSON file fallback
// ═══════════════════════════════════════════════════

const JSON_PATH = path.join(CACHE_DIR, 'insight_cache.json');
let jsonCache = null;

function initJson() {
    try {
        if (fs.existsSync(JSON_PATH)) {
            jsonCache = JSON.parse(fs.readFileSync(JSON_PATH, 'utf-8'));
        } else {
            jsonCache = {};
        }
        console.log('[Cache] JSON file insight cache ready:', JSON_PATH, `(${Object.keys(jsonCache).length} entries)`);
    } catch {
        jsonCache = {};
    }
}

function saveJson() {
    try {
        fs.writeFileSync(JSON_PATH, JSON.stringify(jsonCache, null, 2), 'utf-8');
    } catch { /* ignore */ }
}

// ═══════════════════════════════════════════════════
// Public API
// ═══════════════════════════════════════════════════

/** Look up cached insight. Returns { insight, cached: true } or null. */
function get(errorMessage, iflowName) {
    const norm = normaliseError(errorMessage);
    const hash = hashKey(norm, iflowName);

    if (db) {
        const row = db.prepare('SELECT insight FROM insight_cache WHERE hash = ?').get(hash);
        if (row) {
            db.prepare('UPDATE insight_cache SET hit_count = hit_count + 1 WHERE hash = ?').run(hash);
            console.log(`[Cache] HIT  hash=${hash.substring(0, 12)}…`);
            return { insight: row.insight, cached: true };
        }
    } else if (jsonCache) {
        const entry = jsonCache[hash];
        if (entry) {
            entry.hitCount = (entry.hitCount || 0) + 1;
            saveJson();
            console.log(`[Cache] HIT  hash=${hash.substring(0, 12)}…`);
            return { insight: entry.insight, cached: true };
        }
    }

    console.log('[Cache] MISS hash=%s…  norm="%s…"', hash.substring(0, 12), logSafe(norm.substring(0, 80)));
    return null;
}

/** Store an insight in the cache. */
function set(errorMessage, iflowName, insight, model) {
    const norm = normaliseError(errorMessage);
    const hash = hashKey(norm, iflowName);

    if (db) {
        db.prepare(`
            INSERT OR REPLACE INTO insight_cache (hash, normalised, iflow, insight, model, created_at, hit_count)
            VALUES (?, ?, ?, ?, ?, datetime('now'), 0)
        `).run(hash, norm, iflowName || '', insight, model || '');
    } else if (jsonCache !== null) {
        jsonCache[hash] = {
            normalised: norm,
            iflow: iflowName || '',
            insight,
            model: model || '',
            createdAt: new Date().toISOString(),
            hitCount: 0
        };
        saveJson();
    }

    console.log(`[Cache] STORED hash=${hash.substring(0, 12)}…`);
}

/** Get cache stats. */
function stats() {
    if (db) {
        const row = db.prepare('SELECT COUNT(*) as total, SUM(hit_count) as hits FROM insight_cache').get();
        return { entries: row.total, totalHits: row.hits || 0, backend: 'sqlite' };
    }
    if (jsonCache) {
        const keys = Object.keys(jsonCache);
        const hits = keys.reduce((sum, k) => sum + (jsonCache[k].hitCount || 0), 0);
        return { entries: keys.length, totalHits: hits, backend: 'json' };
    }
    return { entries: 0, totalHits: 0, backend: 'none' };
}

// ═══════════════════════════════════════════════════
// MPL log persistence (SQLite only — no JSON fallback needed for this)
// ═══════════════════════════════════════════════════

/**
 * Upsert an array of MPL records.
 * On conflict (same guid) only updates the non-insight fields so we never
 * overwrite an existing error_message or insight on a re-fetch.
 */
function saveMpls(env, mpls) {
    if (!db || !Array.isArray(mpls)) return;
    const upsert = db.prepare(`
        INSERT INTO mpl_log (guid, env, iflow, status, log_start, log_end, sender, receiver, correlation_id, fetched_at)
        VALUES (@guid, @env, @iflow, @status, @log_start, @log_end, @sender, @receiver, @correlation_id, datetime('now'))
        ON CONFLICT(guid) DO UPDATE SET
            status     = excluded.status,
            log_end    = excluded.log_end,
            fetched_at = excluded.fetched_at
    `);
    const run = db.transaction(() => {
        for (const m of mpls) {
            if (!m.messageGuid) continue;
            upsert.run({
                guid:           m.messageGuid,
                env:            env || '',
                iflow:          m.integrationFlowName || m._iflow || '',
                status:         m.status || '',
                log_start:      m.logStart || null,
                log_end:        m.logEnd || null,
                sender:         m.sender || '',
                receiver:       m.receiver || '',
                correlation_id: m.correlationId || ''
            });
        }
    });
    run();
}

/**
 * Update the error_message for a specific MPL once the detail is fetched.
 * Also tries to link an existing cached insight so the record is complete.
 */
function updateMplDetail(guid, iflowName, errorMessage) {
    if (!db || !guid) return;
    db.prepare(`
        UPDATE mpl_log
        SET error_message = ?, detail_fetched_at = datetime('now')
        WHERE guid = ?
    `).run(errorMessage || null, guid);

    // If there's already a cached insight for this error, attach it now
    if (errorMessage) {
        const cached = get(errorMessage, iflowName);
        if (cached) {
            db.prepare(`UPDATE mpl_log SET insight = ? WHERE guid = ? AND insight IS NULL`)
              .run(cached.insight, guid);
        }
    }
}

/**
 * Attach an AI insight to a specific MPL record.
 */
function saveMplInsight(guid, insight) {
    if (!db || !guid) return;
    db.prepare(`UPDATE mpl_log SET insight = ? WHERE guid = ?`).run(insight || null, guid);
}

// ── Initialise on load ───────────────────────────
if (!initSqlite()) {
    initJson();
}

module.exports = { get, set, stats, normaliseError, saveMpls, updateMplDetail, saveMplInsight };
