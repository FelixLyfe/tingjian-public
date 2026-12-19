import { isAbsolute } from 'node:path';
import { repositoryInfo } from '../shared/trace.js';
import { accountsFor, type DemoAccount, type Principal } from './identity.js';
import { probeSettings, type ProbeSettings } from './model.js';
import { newSpace } from '../shared/platform.js';
import { z } from 'zod';

const traceRepositories = z.array(repositoryInfo.omit({ sample: true, engine: true }).extend({
  space: newSpace.shape.id, allowModel: z.boolean().optional(), root: z.string().refine(isAbsolute),
}).strict()).max(64).refine(repos => new Set(repos.map(r => JSON.stringify([r.space, r.id]))).size === repos.length);

function configuredRepositories() {
  try { return traceRepositories.parse(JSON.parse(process.env.TRACE_REPOSITORIES || '[]')); }
  catch { throw new Error('Invalid TRACE_REPOSITORIES; check .env.example'); }
}

export interface AppConfig {
  traceRepositories?: z.infer<typeof traceRepositories>;
  demoTraceSpace?: string;
  managedIdentity?: boolean; bootstrapAdmin?: Omit<DemoAccount,'role'>;
  assertSession?:()=>void; accounts?: DemoAccount[]; actor?: Principal; databaseUrl: string; username: string; password: string; sessionSecret: string;
  space: string; spaceName?: string; secureCookies: boolean; governanceEnabled?: boolean; modelSettings?: ProbeSettings;
}
export type StartupConfig = Omit<AppConfig, 'space'> & { space?: string };
export function readConfig(): StartupConfig {
  const env = z.object({ DATABASE_URL: z.string().url(), DEMO_USERNAME: z.string().min(1),
    DEFAULT_SPACE_ID: newSpace.shape.id.optional(), DEFAULT_SPACE_NAME: newSpace.shape.name.default('默认空间'),
    DEMO_PASSWORD: z.string().min(16), SESSION_SECRET: z.string().min(32), SECURE_COOKIES: z.enum(['true', 'false']).default('false') }).safeParse(process.env);
  if (!env.success) throw new Error('Missing or invalid server configuration; check .env.example');
  const model = probeSettings.safeParse(process.env);
  if (!model.success && ['MODEL_BASE_URL', 'MODEL_API_KEY', 'MODEL_ID'].some(key => process.env[key]?.trim())) {
    throw new Error('Missing or invalid model configuration; check MODEL_* in .env.example');
  }
  const accounts = accountsFor({accounts: process.env.DEMO_ACCOUNTS ? JSON.parse(process.env.DEMO_ACCOUNTS) : undefined});
  return { traceRepositories:configuredRepositories(), managedIdentity:true, bootstrapAdmin:process.env.BOOTSTRAP_ADMIN ? JSON.parse(process.env.BOOTSTRAP_ADMIN) : undefined, accounts, databaseUrl: env.data.DATABASE_URL, username: env.data.DEMO_USERNAME, password: env.data.DEMO_PASSWORD,
    sessionSecret: env.data.SESSION_SECRET, modelSettings: model.data, space: env.data.DEFAULT_SPACE_ID, spaceName: env.data.DEFAULT_SPACE_NAME, secureCookies: env.data.SECURE_COOKIES === 'true' };
}
