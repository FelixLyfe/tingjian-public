import { defineConfig } from '@playwright/test';
import { loadEnvFile } from 'node:process';
try { loadEnvFile('.env'); } catch { /* CI supplies environment. */ }
export default defineConfig({ testDir: 'tests/browser', workers: 1, timeout: 20000,
  use: { baseURL: 'http://127.0.0.1:4174', browserName: 'chromium', channel: 'chrome', viewport: { width: 1280, height: 720 }, trace: 'off' },
});
