// Browser tests for oxView. Run from the repository root with `npm test`.
// The app is served as static files, exactly as GitHub Pages serves it, so build with `npx tsc` first.
const { defineConfig, devices } = require('@playwright/test');
const path = require('path');

const PORT = 8123;

module.exports = defineConfig({
    testDir: '.',
    testMatch: '*.spec.js',
    timeout: 60_000,
    // Every test opens its own page, but the WebGL work is CPU-rendered, so don't oversubscribe CI runners
    workers: process.env.CI ? 2 : undefined,
    retries: process.env.CI ? 1 : 0,
    reporter: process.env.CI ? [['github'], ['list']] : 'list',
    use: {
        baseURL: `http://localhost:${PORT}/`,
        ...devices['Desktop Chrome'],
        viewport: { width: 1400, height: 900 },
        launchOptions: {
            // Software WebGL, so the tests don't need a GPU
            args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
        },
        trace: 'retain-on-failure',
    },
    webServer: {
        command: `python3 -m http.server ${PORT}`,
        cwd: path.join(__dirname, '..'),
        url: `http://localhost:${PORT}/index.html`,
        reuseExistingServer: !process.env.CI,
        stdout: 'ignore',
        stderr: 'ignore',
    },
});
