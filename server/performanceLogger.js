const fs = require('fs/promises');
const path = require('path');

const logFilePath = path.join(__dirname, '..', 'performance.log');
let enabled = false;
let writeQueue = Promise.resolve();

function configure(options = {}) {
    enabled = !!options.enabled;
}

function getLogFilePath() {
    return logFilePath;
}

function appendEntry(entry) {
    if (!enabled) return Promise.resolve();

    const payload = JSON.stringify({
        timestamp: new Date().toISOString(),
        ...entry
    }) + '\n';

    writeQueue = writeQueue
        .then(() => fs.appendFile(logFilePath, payload, 'utf8'))
        .catch(err => {
            console.error('[performance] write error:', err.message);
        });

    return writeQueue;
}

function logRequest({ method, path: requestPath, statusCode, durationMs, query = {} }) {
    return appendEntry({
        source: 'server',
        type: 'http-request',
        method,
        path: requestPath,
        statusCode,
        durationMs,
        query
    });
}

function logClientMetrics(payload) {
    return appendEntry({
        source: 'client',
        type: 'loading-session',
        payload
    });
}

function logEvent(event, details = {}) {
    return appendEntry({
        source: 'server',
        type: 'event',
        event,
        details
    });
}

module.exports = {
    configure,
    getLogFilePath,
    logRequest,
    logClientMetrics,
    logEvent
};
