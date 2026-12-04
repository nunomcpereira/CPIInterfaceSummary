# Ignite pre-push acknowledgments - meant to be committed: a filled-in
# justification is a real audit record, reviewable like code.
#
# Fill in a justification after "Acknowledge:" for any issue below you want
# to override, save, commit, then `git push` again. Blank = stays blocking.
# Entries are sorted by ID, one per finding. The file is only rewritten when
# a new finding needs an entry - then entries for findings that are no
# longer reported are dropped.
# A `# Code:` line, when present, is the flagged source line's own text -
# it lets this justification keep matching after an unrelated edit
# elsewhere in the file shifts its line number. Do not hand-edit it.

ID: codeql-sast::public/js/app.js::580::js/incomplete-multi-character-sanitization
# [ERROR] codeql-sast - This string may still contain <script, which may cause an HTML element injection vulnerability.
#   public/js/app.js:580
# Code: const plainDesc = pkg && pkg.Description ? pkg.Description.replace(/<[^>]*>/g, '').trim() : '';
Acknowledge: 

ID: codeql-sast::public/js/components.js::425::js/incomplete-multi-character-sanitization
# [ERROR] codeql-sast - This string may still contain <script, which may cause an HTML element injection vulnerability.
#   public/js/components.js:425
# Code: ${p.description ? `<div class="package-row-desc">${esc(p.description.replace(/<[^>]*>/g, ''))}</div>` : ''}
Acknowledge: 

ID: codeql-sast::server/cpiApi.js::414::js/log-injection::53c14dec
# [ERROR] codeql-sast - Log entry depends on a user-provided value.
#   server/cpiApi.js:414
# Code: console.log('[%s] ErrorInformation raw response for %s: %s', logSafe(env), logSafe(messageGuid), logSafe(JSON.stringify(data).substring(0, 500)));
Acknowledge: 

ID: codeql-sast::server/cpiApi.js::421::js/log-injection
# [ERROR] codeql-sast - Log entry depends on a user-provided value.
#   server/cpiApi.js:421
# Code: console.log('[%s] ErrorInformation.Message was empty, trying $value endpoint…', logSafe(env));
Acknowledge: 

ID: codeql-sast::server/cpiApi.js::429::js/log-injection
# [ERROR] codeql-sast - Log entry depends on a user-provided value.
#   server/cpiApi.js:429
# Code: console.log('[%s] ErrorInformation $value (%d chars): %s', logSafe(env), valText.length, logSafe(valText.substring(0, 300)));
Acknowledge: 

ID: codeql-sast::server/cpiApi.js::432::js/log-injection::53c14dec
# [ERROR] codeql-sast - Log entry depends on a user-provided value.
#   server/cpiApi.js:432
# Code: console.error('[%s] ErrorInformation request failed for %s: %s', logSafe(env), logSafe(messageGuid), logSafe(err.message));
Acknowledge: 

ID: codeql-sast::server/index.js::101::js/incomplete-multi-character-sanitization
# [ERROR] codeql-sast - This string may still contain <script, which may cause an HTML element injection vulnerability.
#   server/index.js:101
# Code: return String(value || '').replace(/<[^>]*>/g, '').replace(/[<>]/g, '').trim();
Acknowledge: 

ID: codeql-sast::server/index.js::134::js/log-injection::53c14dec
# [ERROR] codeql-sast - Log entry depends on a user-provided value.
#   server/index.js:134
# Code: console.error('%s %s', logSafe(logPrefix), logSafe(err.message));
Acknowledge: 

ID: codeql-sast::server/index.js::15::js/disabling-certificate-validation
# [ERROR] codeql-sast - Disabling certificate validation is strongly discouraged.
#   server/index.js:15
# Code: process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
Acknowledge: Intentional opt-in escape hatch. Only runs when ALLOW_INSECURE_TLS=true is set explicitly (default false in .env.example; certificate validation stays on otherwise) and logs a [Security] warning at startup. Needed for networks with TLS-intercepting proxies / self-signed CPI tenants; README recommends NODE_EXTRA_CA_CERTS first and says never to use it in production.

ID: codeql-sast::server/index.js::344::js/log-injection::53c14dec
# [ERROR] codeql-sast - Log entry depends on a user-provided value.
#   server/index.js:344
# Code: console.error('[%s] resolve-package error: %s', logSafe(req.env), logSafe(err.message));
Acknowledge: 

ID: codeql-sast::server/index.js::344::js/log-injection::54538cf6
# [ERROR] codeql-sast - Log entry depends on a user-provided value. Log entry depends on a user-provided value.
#   server/index.js:344
# Code: console.error('[%s] resolve-package error: %s', logSafe(req.env), logSafe(err.message));
Acknowledge: 

ID: codeql-sast::server/index.js::361::js/log-injection::53c14dec
# [ERROR] codeql-sast - Log entry depends on a user-provided value.
#   server/index.js:361
# Code: console.error('[%s] package health error: %s', logSafe(req.env), logSafe(err.message));
Acknowledge: 

ID: codeql-sast::server/index.js::361::js/log-injection::54538cf6
# [ERROR] codeql-sast - Log entry depends on a user-provided value. Log entry depends on a user-provided value.
#   server/index.js:361
# Code: console.error('[%s] package health error: %s', logSafe(req.env), logSafe(err.message));
Acknowledge: 

ID: codeql-sast::server/index.js::372::js/log-injection::53c14dec
# [ERROR] codeql-sast - Log entry depends on a user-provided value.
#   server/index.js:372
# Code: console.error('[%s] list packages error: %s', logSafe(req.env), logSafe(err.message));
Acknowledge: 

ID: codeql-sast::server/index.js::383::js/log-injection::53c14dec
# [ERROR] codeql-sast - Log entry depends on a user-provided value.
#   server/index.js:383
# Code: console.error('[%s] package error: %s', logSafe(req.env), logSafe(err.message));
Acknowledge: 

ID: codeql-sast::server/index.js::394::js/log-injection::53c14dec
# [ERROR] codeql-sast - Log entry depends on a user-provided value.
#   server/index.js:394
# Code: console.error('[%s] package iflows error: %s', logSafe(req.env), logSafe(err.message));
Acknowledge: 

ID: codeql-sast::server/index.js::414::js/log-injection::53c14dec
# [ERROR] codeql-sast - Log entry depends on a user-provided value.
#   server/index.js:414
# Code: console.error('[%s] package summary error: %s', logSafe(req.env), logSafe(err.message));
Acknowledge: 

ID: codeql-sast::server/index.js::433::js/log-injection
# [ERROR] codeql-sast - Log entry depends on a user-provided value.
#   server/index.js:433
# Code: console.error('[%s] mpl detail error: %s', logSafe(req.env), logSafe(err.message));
Acknowledge: 

ID: codeql-sast::server/insightCache.js::163::js/log-injection
# [ERROR] codeql-sast - Log entry depends on a user-provided value.
#   server/insightCache.js:163
# Code: console.log('[Cache] MISS hash=%s… norm="%s…"', hash.substring(0, 12), logSafe(norm.substring(0, 80)));
Acknowledge: 
