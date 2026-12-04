// Test-only environment: isolated fake CPI tenant + no live LLM/docs calls.
// Must be required before server/index.js or server/cpiApi.js in any test file.
process.env.PORT = process.env.PORT || '0';
process.env.ENVIRONMENTS = 'DEV,TEST';
process.env.DOCS_AND_TAGS_URL = '';

process.env.DEV_CPI_HOST = 'https://fake-dev-cpi.test';
process.env.DEV_TOKEN_URL = 'https://fake-dev-cpi.test/oauth/token';
process.env.DEV_CLIENT_ID = 'test-client-id';
process.env.DEV_CLIENT_SECRET = 'test-client-secret';

process.env.TEST_CPI_HOST = 'https://fake-test-cpi.test';
process.env.TEST_TOKEN_URL = 'https://fake-test-cpi.test/oauth/token';
process.env.TEST_CLIENT_ID = 'test-client-id';
process.env.TEST_CLIENT_SECRET = 'test-client-secret';

process.env.OPENAI_API_KEY = '';
process.env.LLM_API_KEY = '';
// dotenv never overrides variables that are already set, so blank these to keep
// a developer's .env (e.g. a real OPENAI_BASE_URL) out of the tests.
process.env.OPENAI_BASE_URL = '';
process.env.OPENAI_API_BASE = '';
process.env.OPENAI_MODEL = '';
process.env.LLM_DISABLE_THINKING = process.env.LLM_DISABLE_THINKING || '';
process.env.PACKAGE_NAME_PREFIX = process.env.PACKAGE_NAME_PREFIX || '';
process.env.ALLOW_INSECURE_TLS = '';
// Never touch the developer's real insight cache: one throwaway dir per test process.
process.env.INSIGHT_CACHE_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'cpi-insight-cache-'));
