import { loadEnvFile } from 'node:process';
import pg from 'pg';
try { loadEnvFile('.env'); } catch { /* CI supplies environment directly. */ }
export const testDatabase = process.env.TEST_DATABASE_URL;
if (!testDatabase) throw new Error('TEST_DATABASE_URL is required');
const target = new URL(testDatabase);
const demo = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : undefined;
if (!target.pathname.endsWith('_test') || (demo && target.host === demo.host && target.pathname === demo.pathname)) {
  throw new Error('Refusing to run tests against a non-isolated database');
}
export const pool = new pg.Pool({ connectionString: testDatabase });
export const credentials = { username: 'test-operator', password: 'synthetic-test-password' };
export const config = { accounts: [
  {id:"demo-triage",...credentials,name:"演示产品负责人",role:"product" as const},
  {id:"demo-product",username:"other-product",password:"synthetic-other-password",name:"另一产品负责人",role:"product" as const},
  {id:"demo-executor",username:"technical",password:"synthetic-technical-password",name:"技术负责人",role:"technical" as const},
], databaseUrl: testDatabase, username: credentials.username, password: credentials.password,
  sessionSecret: 'synthetic-session-secret-at-least-32-characters', space: 'default', secureCookies: false };
export const writeHeaders = { 'x-tingjian-request': '1' };
