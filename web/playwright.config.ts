import {defineConfig} from '@playwright/test';

export default defineConfig({
  testDir:'./e2e',fullyParallel:false,workers:1,
  use:{baseURL:'http://127.0.0.1:4179',channel:process.env.PLAYWRIGHT_CHANNEL,trace:'retain-on-failure',screenshot:'only-on-failure'},
  webServer:{command:'npm run preview -- --host 127.0.0.1 --port 4179 --strictPort',url:'http://127.0.0.1:4179/',reuseExistingServer:!process.env.CI},
});
