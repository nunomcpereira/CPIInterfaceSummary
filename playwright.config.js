const path = require('path');

const TEST_PORT = 3900;

module.exports = {
    testDir: './test/ui',
    timeout: 30000,
    fullyParallel: false,
    reporter: 'list',
    use: {
        baseURL: `http://localhost:${TEST_PORT}`
    },
    webServer: {
        command: 'node test/ui/start-test-server.js',
        port: TEST_PORT,
        reuseExistingServer: false,
        timeout: 20000,
        cwd: path.join(__dirname)
    }
};
