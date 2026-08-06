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
