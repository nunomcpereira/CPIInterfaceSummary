// Boots the real Express app on an isolated test port, against a fake CPI
// tenant, for Playwright to drive with a real browser. No live network calls.
process.env.PORT = '3900';
require('../support/env');
const { start } = require('../../server/index');

start();
