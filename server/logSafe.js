/**
 * logSafe.js – neutralise untrusted values before they reach console logs.
 *
 * Environment names, message GUIDs and upstream error texts can carry CR/LF or
 * other control characters; left as-is they could forge extra log lines.
 * Always pass such values as %s arguments to a constant format string:
 *   console.error('[%s] thing failed: %s', logSafe(env), logSafe(err.message));
 */

function logSafe(value) {
    return String(value === undefined || value === null ? '' : value)
        .replace(/\n|\r/g, '')
        .replace(/\u2028|\u2029/g, '')
        .replace(/[\u0000-\u001f\u007f]/g, '');
}

module.exports = { logSafe };
