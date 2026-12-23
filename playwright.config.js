const { defineConfig } = require('@playwright/test');

const baseURL = 'http://127.0.0.1:4173';

module.exports = defineConfig({
  testDir: './tests',
  fullyParallel: true,
  workers: 2,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL,
    browserName: 'chromium',
    serviceWorkers: 'block',
    launchOptions: {
      // Prevent speculative connections to external hosts.
      args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    },
  },
  webServer: {
    command: `hugo --minify --baseURL ${baseURL}/ --destination .test-site --cleanDestinationDir && ` +
      'python3 -m http.server 4173 --bind 127.0.0.1 --directory .test-site 2>&1',
    url: baseURL,
    timeout: 120_000,
  },
});
