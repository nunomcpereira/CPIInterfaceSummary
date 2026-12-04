/**
 * attachmentInsights.js – troubleshooting context from MPL attachments
 *
 * For one MPL message: list its attachments, fetch the text ones within strict
 * size budgets, extract only lines that look like troubleshooting information
 * (exceptions, faults, HTTP errors, "caused by", timeouts…), redact secrets,
 * de-duplicate, and condense everything into one capped block that is sent to
 * the LLM as extra context.
 *
 * Disclosure rules:
 *   - Raw attachment content never leaves this module: it is not returned to
 *     the browser, not logged, and not sent to the LLM.
 *   - Only redacted, truncated extracted lines go to the LLM.
 *   - The browser only ever receives counts (see `stats`).
 *
 * Size safety (layered):
 *   1. PayloadSize from the attachment list is checked BEFORE downloading.
 *   2. The download itself aborts past maxBytes (size may be missing/wrong).
 *   3. Per-message caps on attachment count and total bytes; smallest first.
 *   4. Binary content (by content type or NUL bytes) is skipped.
 *   5. Per-line and per-attachment caps on extracted findings.
 *   6. Hard cap on the final context block (ATTACHMENT_CONTEXT_MAX_CHARS).
 */

const cpiApi = require('./cpiApi');
const { redactSensitive } = require('./llmService');
const { logSafe } = require('./logSafe');

function intFromEnv(name, fallback) {
    const parsed = parseInt(process.env[name] || '', 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const LIMITS = {
    maxCount: intFromEnv('ATTACHMENT_MAX_COUNT', 20),
    maxBytes: intFromEnv('ATTACHMENT_MAX_BYTES', 1024 * 1024),
    totalMaxBytes: intFromEnv('ATTACHMENT_TOTAL_MAX_BYTES', 5 * 1024 * 1024),
    contextMaxChars: intFromEnv('ATTACHMENT_CONTEXT_MAX_CHARS', 4000),
    maxLineChars: 300,
    maxFindingsPerAttachment: 10,
    // Long single-line payloads (minified JSON/XML) are split into segments;
    // never scan more than this many segments per attachment.
    maxSegmentsPerAttachment: 20000
};

// Debug switch: write a per-attachment report (names, sizes, skip reasons,
// findings, short redacted previews) to llm.log. Off by default because it puts
// attachment excerpts in the log; never affects what the browser receives.
const LOG_DETAILS = ['1', 'true', 'yes', 'on']
    .includes(String(process.env.LLM_LOG_ATTACHMENT_DETAILS || '').trim().toLowerCase());
const PREVIEW_CHARS = 300;

const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX_ENTRIES = 200;
const contextCache = new Map(); // `${env}|${guid}` -> { value, expiresAt }

// ── Text detection ──────────────────────────────

const TEXT_CONTENT_TYPE = /^(text\/|application\/(json|xml|soap\+xml|x-www-form-urlencoded|edi|csv|javascript)|[a-z]+\/[a-z0-9.+-]*\+(json|xml))/i;

function isTextual(contentType, sample) {
    if (contentType && !TEXT_CONTENT_TYPE.test(contentType)) return false;
    return !sample.includes('\u0000');
}

// ── Extraction ──────────────────────────────────

// Ranked signals: lower rank = stronger troubleshooting signal.
const SIGNALS = [
    { rank: 0, re: /\b(caused by|exception|stack ?trace|faultstring|faultcode|soap[- ]?fault)\b/i },
    { rank: 0, re: /\b(http[^\s]{0,10}\s)?5\d\d\b.{0,40}\b(error|internal|unavailable|gateway|timeout)\b/i },
    { rank: 1, re: /\b(error|errors|failed|failure|fault|fatal|aborted|rejected)\b/i },
    { rank: 1, re: /\b4\d\d\b.{0,40}\b(bad request|unauthori[sz]ed|forbidden|not found|conflict|unprocessable)\b/i },
    { rank: 2, re: /\b(time[d ]?out|timed out|refused|denied|unauthori[sz]ed|forbidden|not found|unavailable|unreachable|invalid|not valid|missing|mandatory|required|not allowed|not permitted|duplicate|inactive|does not exist|doesn't exist|cannot|can't|unable|blocked|locked|expired|exceeds?|exceeded)\b/i },
    { rank: 2, re: /\b(status ?code|http ?status|return ?code|response ?code)\b/i }
];

// Element / field names that carry the signal themselves (ErrorMessage, errorCode,
// faultDetail, rejectionReason…) and generic names that only count when their
// parent is such a name (<error><message>…</message></error>).
const SIGNAL_NAME = /(error|fault|exception|fail|reject|warning|reason)/i;
const GENERIC_NAME = /^(message|msg|text|description|desc|details?|code|title|summary|value|status|statustext)$/i;

// Java/Groovy stack frames add noise without adding signal.
const STACK_FRAME = /^\s*(at\s+[\w$.<>]+\(|\.\.\.\s*\d+\s+more)/;

function rankOf(segment) {
    for (const signal of SIGNALS) {
        if (signal.re.test(segment)) return signal.rank;
    }
    return -1;
}

function cleanSegment(segment) {
    const collapsed = segment.replace(/\s+/g, ' ').trim();
    const truncated = collapsed.length > LIMITS.maxLineChars
        ? `${collapsed.slice(0, LIMITS.maxLineChars)}…`
        : collapsed;
    return redactSensitive(truncated);
}

function decodeEntities(text) {
    return text
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&');
}

const localName = (tag) => tag.replace(/^.*:/, '');

/**
 * Walk XML as structure: yields { name, parent, text } for every text node and
 * attribute value. Hand-written scanner (indexOf, no regex over the document):
 * CDATA sections are unwrapped and parsed again as XML / JSON / text (error
 * responses are often embedded that way), comments and declarations skipped.
 */
function* xmlValues(xml, counter = { n: 0 }, outer = []) {
    const stack = [...outer];
    const take = () => ++counter.n <= LIMITS.maxSegmentsPerAttachment;
    let i = 0;
    while (i < xml.length) {
        if (xml.startsWith('<![CDATA[', i)) {
            const end = xml.indexOf(']]>', i + 9);
            const inner = xml.slice(i + 9, end < 0 ? xml.length : end);
            i = end < 0 ? xml.length : end + 3;
            yield* valuesOf(inner, counter, stack);
            continue;
        }
        if (xml.startsWith('<!--', i)) {
            const end = xml.indexOf('-->', i + 4);
            i = end < 0 ? xml.length : end + 3;
            continue;
        }
        if (xml[i] === '<') {
            const end = xml.indexOf('>', i);
            if (end < 0) break;
            const tok = xml.slice(i, end + 1);
            i = end + 1;
            if (tok.startsWith('<?') || tok.startsWith('<!')) continue;
            if (tok.startsWith('</')) { stack.pop(); continue; }
            const nameMatch = /^<([A-Za-z_][\w:.-]*)/.exec(tok);
            if (!nameMatch) continue;
            const name = localName(nameMatch[1]);
            // Attribute values, e.g. <error code="AU000" message="…"/>
            const attrs = /([A-Za-z_][\w:.-]*)\s*=\s*("[^"]*"|'[^']*')/g;
            let a;
            while ((a = attrs.exec(tok))) {
                if (/^xmlns\b/.test(a[1])) continue;
                if (!take()) return;
                yield { name: localName(a[1]), parent: name, text: decodeEntities(a[2].slice(1, -1)) };
            }
            if (!tok.endsWith('/>')) stack.push(name);
            continue;
        }
        const next = xml.indexOf('<', i);
        const raw = xml.slice(i, next < 0 ? xml.length : next);
        i = next < 0 ? xml.length : next;
        // A text node may hold several lines (logs, stack traces): one value per line.
        for (const line of decodeEntities(raw).split(/\r?\n/)) {
            const text = line.trim();
            if (!text) continue;
            if (!take()) return;
            yield { name: stack[stack.length - 1] || '', parent: stack[stack.length - 2] || '', text };
        }
    }
}

/** Walk parsed JSON: yields { name, parent, text } for every scalar value. */
function* jsonValues(value, name = '', parent = '', counter = { n: 0 }) {
    if (counter.n > LIMITS.maxSegmentsPerAttachment) return;
    if (Array.isArray(value)) {
        for (const v of value) yield* jsonValues(v, name, parent, counter);
    } else if (value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) yield* jsonValues(v, k, name, counter);
    } else if (value !== null && value !== undefined && String(value).trim()) {
        counter.n += 1;
        yield { name, parent, text: String(value) };
    }
}

/** Plain text: one value per line, named after the enclosing element (if any). */
function* textValues(text, counter = { n: 0 }, outer = []) {
    const name = outer[outer.length - 1] || '';
    const parent = outer[outer.length - 2] || '';
    for (const line of text.split(/\r?\n/)) {
        if (++counter.n > LIMITS.maxSegmentsPerAttachment) return;
        yield { name, parent, text: line };
    }
}

function valuesOf(text, counter = { n: 0 }, outer = []) {
    const head = text.trimStart();
    if (head.startsWith('<')) return xmlValues(text, counter, outer);
    if (head.startsWith('{') || head.startsWith('[')) {
        try {
            const name = outer[outer.length - 1] || '';
            return jsonValues(JSON.parse(text), name, outer[outer.length - 2] || '', counter);
        } catch { /* not JSON: fall through */ }
    }
    return textValues(text, counter, outer);
}

/**
 * Extract ranked troubleshooting findings from one attachment's text.
 * XML / JSON are read as structure, so a finding is a single value with its
 * element path ("error/message: …"): the signal may sit in the element name
 * (common in error responses) while sibling payload fields are never included.
 * Returns [{ rank, text }] (at most maxFindingsPerAttachment, strongest first).
 */
function extractTroubleshootingInfo(text) {
    const found = [];
    const seen = new Set();
    for (const { name, parent, text: value } of valuesOf(String(text || ''))) {
        if (!value.trim() || STACK_FRAME.test(value)) continue;
        const textRank = rankOf(name ? `${name} ${value}` : value);
        const nameSignal = SIGNAL_NAME.test(name) || (GENERIC_NAME.test(name) && SIGNAL_NAME.test(parent));
        const rank = nameSignal ? (textRank >= 0 ? Math.min(textRank, 1) : 1) : textRank;
        if (rank < 0) continue;
        const label = name ? `${parent ? `${parent}/` : ''}${name}: ` : '';
        const cleaned = cleanSegment(label + value);
        if (cleaned.length < 8 || seen.has(cleaned)) continue;
        seen.add(cleaned);
        found.push({ rank, text: cleaned });
    }
    return found
        .sort((a, b) => a.rank - b.rank)
        .slice(0, LIMITS.maxFindingsPerAttachment);
}

/**
 * Merge per-attachment findings into one capped context block.
 * perAttachment: [{ label, findings: [{ rank, text }] }]
 * Returns the block; `omitted` (findings dropped by the cap) is reported via the out param.
 */
function buildAttachmentContext(perAttachment, out = {}) {
    const all = [];
    const seen = new Set();
    perAttachment.forEach(({ label, findings }) => {
        findings.forEach(f => {
            if (seen.has(f.text)) return; // same line in several attachments
            seen.add(f.text);
            all.push({ ...f, label });
        });
    });
    all.sort((a, b) => a.rank - b.rank);

    const lines = [];
    let used = 0;
    let omitted = 0;
    for (const f of all) {
        const line = `- [${f.label}] ${f.text}`;
        if (used + line.length + 1 > LIMITS.contextMaxChars) {
            omitted += 1;
            continue;
        }
        lines.push(line);
        used += line.length + 1;
    }
    if (omitted) lines.push(`- (${omitted} more finding(s) omitted to stay within the size limit)`);
    out.omitted = omitted;
    return lines.join('\n');
}

/** Human-readable diagnostic for llm.log (LLM_LOG_ATTACHMENT_DETAILS only). */
function formatReport(diag, stats, omitted, context) {
    const lines = [
        `${stats.total} attachment(s): ${stats.checked} checked, ${stats.withFindings} with findings, ${stats.skipped} skipped`,
        `Limits: max ${LIMITS.maxBytes} B each, ${LIMITS.totalMaxBytes} B total, ${LIMITS.maxCount} attachments, ${LIMITS.contextMaxChars} chars of context`
    ];
    diag.forEach((d, i) => {
        const a = d.attachment;
        lines.push('');
        lines.push(`#${i + 1} "${a.name || '(no name)'}"  type=${a.contentType || '?'}  listed size=${a.size} B${d.label ? `  → sent as [${d.label}]` : ''}`);
        lines.push(`   ${d.outcome || 'not processed'}`);
        d.findings.forEach(f => lines.push(`   [rank ${f.rank}] ${f.text}`));
        if (d.preview !== undefined) {
            lines.push(`   No line matched the troubleshooting patterns. Content starts with:`);
            lines.push(`   ${d.preview || '(empty)'}`);
        }
    });
    lines.push('');
    lines.push(omitted
        ? `Context sent: ${context.length} chars, ${omitted} finding(s) dropped by ATTACHMENT_CONTEXT_MAX_CHARS`
        : `Context sent: ${context.length} chars`);
    return lines.join('\n');
}

// ── Orchestration ───────────────────────────────

function getCached(key) {
    const hit = contextCache.get(key);
    if (!hit) return null;
    if (hit.expiresAt <= Date.now()) {
        contextCache.delete(key);
        return null;
    }
    return hit.value;
}

function setCached(key, value) {
    if (contextCache.size >= CACHE_MAX_ENTRIES) {
        contextCache.delete(contextCache.keys().next().value); // oldest insert
    }
    contextCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

/**
 * Collect troubleshooting context from all attachments of one MPL.
 * Returns { context, stats: { total, checked, withFindings, skipped }, report }.
 * `report` is a human-readable per-attachment diagnostic, only filled when
 * LLM_LOG_ATTACHMENT_DETAILS is on, and only ever written to llm.log.
 * Never throws: attachment problems must not block the AI insight itself.
 */
async function collectForMessage(env, messageGuid, api = cpiApi) {
    const key = `${env}|${messageGuid}`;
    const cached = getCached(key);
    if (cached) return cached;

    const stats = { total: 0, checked: 0, withFindings: 0, skipped: 0 };
    const diag = []; // per-attachment diagnostics (debug report only)
    let attachments;
    try {
        attachments = await api.getMessageAttachments(env, messageGuid);
    } catch (err) {
        console.warn('[Attachments] [%s] list failed for %s: %s', logSafe(env), logSafe(messageGuid), logSafe(err.message));
        const report = LOG_DETAILS ? `Attachment list request failed: ${err.message}` : '';
        return { context: '', stats, report };
    }
    stats.total = attachments.length;
    const noteFor = new Map(attachments.map(a => [a, { attachment: a, outcome: '', findings: [] }]));
    attachments.forEach(a => diag.push(noteFor.get(a)));

    // Layer 1 + 3: size check from metadata before any download; smallest first.
    // Unknown size (0) is allowed through; layer 2 still caps the download.
    const candidates = attachments
        .filter(a => {
            if (a.size > LIMITS.maxBytes) {
                noteFor.get(a).outcome = `SKIPPED: listed size ${a.size} B > ATTACHMENT_MAX_BYTES (${LIMITS.maxBytes} B), not downloaded`;
            } else if (a.contentType && !TEXT_CONTENT_TYPE.test(a.contentType)) {
                noteFor.get(a).outcome = `SKIPPED: content type "${a.contentType}" is not text, not downloaded`;
            } else {
                return true;
            }
            stats.skipped += 1;
            return false;
        })
        .sort((a, b) => a.size - b.size);

    const perAttachment = [];
    let budget = LIMITS.totalMaxBytes;
    for (const attachment of candidates) {
        const note = noteFor.get(attachment);
        if (stats.checked >= LIMITS.maxCount) {
            note.outcome = `SKIPPED: ATTACHMENT_MAX_COUNT (${LIMITS.maxCount}) reached`;
            stats.skipped += 1;
            continue;
        }
        if (attachment.size > budget) {
            note.outcome = `SKIPPED: would exceed ATTACHMENT_TOTAL_MAX_BYTES (${budget} B left)`;
            stats.skipped += 1;
            continue;
        }
        let text;
        try {
            // Layer 2: download aborts past maxBytes even if the listed size lied.
            text = await api.getMessageAttachmentContent(env, attachment.id, { maxBytes: Math.min(LIMITS.maxBytes, budget) });
        } catch (err) {
            note.outcome = `SKIPPED: download failed (${err.message})`;
            stats.skipped += 1;
            continue;
        }
        const bytes = Buffer.byteLength(text, 'utf8');
        budget -= bytes;
        stats.checked += 1;

        // Layer 4: binary payloads are ignored.
        if (!isTextual(attachment.contentType, text.slice(0, 4096))) {
            note.outcome = `CHECKED (${bytes} B): looks binary (NUL bytes), not scanned`;
            continue;
        }

        const findings = extractTroubleshootingInfo(text);
        if (LOG_DETAILS && !findings.length) {
            // Help explain a miss: what does the content even look like?
            note.preview = redactSensitive(text.slice(0, PREVIEW_CHARS).replace(/\s+/g, ' ').trim());
        }
        text = null; // drop raw content as soon as possible
        note.findings = findings;
        note.outcome = `CHECKED (${bytes} B): ${findings.length} troubleshooting finding(s)`;
        if (findings.length) {
            stats.withFindings += 1;
            note.label = `attachment ${perAttachment.length + 1}`;
            perAttachment.push({ label: note.label, findings });
        }
    }

    const built = {};
    const context = buildAttachmentContext(perAttachment, built);
    const report = LOG_DETAILS ? formatReport(diag, stats, built.omitted || 0, context) : '';
    const result = { context, stats, report };
    console.log('[Attachments] [%s] %s: %d total, %d checked, %d with findings, %d skipped',
        logSafe(env), logSafe(messageGuid), stats.total, stats.checked, stats.withFindings, stats.skipped);
    setCached(key, result);
    return result;
}

module.exports = {
    collectForMessage,
    extractTroubleshootingInfo,
    buildAttachmentContext,
    LIMITS
};
