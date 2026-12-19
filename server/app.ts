import { traceService } from './trace.js';
import { platformService } from './platform.js';
import { roleTransitionReport } from './role-transition.js';
import { outcomeService } from './outcomes.js';
import { verificationService,themeVerificationService } from './verification.js';
import { accountsFor, capabilitiesFor, membersFor, principalFor, requireCapability, type Principal } from './identity.js';
import { governanceService } from './governance.js';
import { categories } from '../shared/governance.js';
import { themeService } from './themes.js';
import { improvementService } from './improvements.js';
import { analysisService } from './analysis.js';
import Fastify from 'fastify';
import cookiePlugin from '@fastify/cookie';
import staticPlugin from '@fastify/static';
import rateLimit from '@fastify/rate-limit';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { z } from 'zod';
import { clearFeedbackInput, clearInput, errorResult, feedbackBasis, feedbackQuery, loginInput, okResult } from '../shared/contracts.js';
import { observationAction, observationRecheckInput, reviewAction, reviewRecheckInput } from '../shared/verification.js';
import { syntheticSource, type Source } from './source.js';
import { installationSource } from './database.js';
import type { AppConfig, StartupConfig } from './config.js';
import { feedbackService, OperationError } from './feedback.js';

export async function createApp(startup: StartupConfig, source: Source = syntheticSource) {
  accountsFor(startup);
  const app = Fastify({ logger: false, bodyLimit: 32768, trustProxy: false });
  const pool = new pg.Pool({ connectionString: startup.databaseUrl, max: 5, connectionTimeoutMillis: 5000 });
  // Log a fixed event only. An unhandled pg error can print the entire idle client.
  let closing = false;
  app.addHook('preClose', async () => { closing = true; });
  const connectionLost = () => {
    if (!closing) console.error(JSON.stringify({ event: 'database_connection_lost' }));
  };
  pool.on('error', connectionLost);
  const sourceId = await installationSource(pool).catch(async error => { await pool.end(); throw error; });
  const config: AppConfig = { ...startup, space: startup.space ?? sourceId };
  const authorizationPool=config.managedIdentity?new pg.Pool({connectionString:config.databaseUrl,max:5,connectionTimeoutMillis:5000}):undefined;
  // Background checks must not wait for connections held by incoming request locks.
  const analysisAuthorizationPool=config.managedIdentity?new pg.Pool({connectionString:config.databaseUrl,max:2,connectionTimeoutMillis:5000}):undefined;
  authorizationPool?.on('error', connectionLost);
  analysisAuthorizationPool?.on('error', connectionLost);
  const authorizationLocks=new Map<object,pg.PoolClient>();
  const platform=config.managedIdentity?platformService(pool,authorizationPool!):undefined;
  if(platform){try{await platform.initialize(config);}catch(error){await pool.end();await authorizationPool?.end();await analysisAuthorizationPool?.end();throw error;}}
  const db = drizzle(pool);
  const analyses=new Map<string,ReturnType<typeof analysisService>>();
  const feedbackServices=new Map<string,ReturnType<typeof feedbackService>>();
  function feedbackFor(space: string) {
    let service = feedbackServices.get(space);
    if (!service) {
      // Only the configured space inherits a snapshot's retention deadline.
      const scopedSource = space === config.space || source.mode === 'synthetic'
        ? source : { mode: source.mode, read: () => source.read() };
      service = feedbackService(db, space, scopedSource, sourceId);
      feedbackServices.set(space, service);
    }
    return service;
  }
  function analysisFor(request:object){const c=actorConfig(request);let value=analyses.get(c.space);if(!value){value=analysisService(db,{...config,space:c.space});analyses.set(c.space,value);}return value;}
  feedbackFor(config.space);
  if(platform)for(const space of await platform.allSpaces())feedbackFor(space.id);
  const retentionTimer = setInterval(() => { void Promise.all([...feedbackServices.values()].map(s=>s.enforceRetention())).catch(() => console.error(JSON.stringify({ event: 'retention_cleanup_failed' }))); }, 1000);
  retentionTimer.unref();
  const sessions = new Map<string, {expires:number;principal:Principal;username:string;token:string;version?:number}>();
  const requestIdentity=new WeakMap<object,{principal:Principal;username:string;token:string;version?:number}>();
  const requestConfig=new WeakMap<object,AppConfig>();
  function currentAccount(id:string) { return accountsFor(config).find(a=>a.id===id); }
  function assertIdentity(identity:{principal:Principal;token:string;username:string}) {
    const live=sessions.get(identity.token);
    const account=config.managedIdentity?undefined:currentAccount(identity.principal.id);
    if(!live || live.expires<=Date.now() || (!config.managedIdentity && (!account || account.role!==identity.principal.role || account.username!==identity.username))) {
      sessions.delete(identity.token);
      throw new OperationError(401,'登录已失效，请重新登录');
    }
  }
  function actorConfig(request:object):AppConfig {
    const identity=requestIdentity.get(request);if(!identity)throw new OperationError(401,'请先登录');
    assertIdentity(identity);
    return {...config,...requestConfig.get(request),assertSession:()=>assertIdentity(identity),username:identity.principal.id,actor:identity.principal,governanceEnabled:config.governanceEnabled!==false&&identity.principal.capabilities.includes('govern')};
  }
  function services(request:object){const c=actorConfig(request);return {governance:governanceService(db,c),theme:themeService(db,c),improvement:improvementService(db,c),verification:verificationService(db,c),themeVerification:themeVerificationService(db,c)};}
  const passwordHash = scryptSync(config.password, config.sessionSecret, 32);
  await app.register(cookiePlugin, { secret: config.sessionSecret });
  await app.register(rateLimit, {
    // Detail navigation fans out into five reads, with three panels polling.
    // Reserve separate budgets so browsing cannot block saves or other users.
    max: request => ['GET', 'HEAD'].includes(request.method) ? 600 : 120,
    timeWindow: '1 minute',
    keyGenerator: request => {
      // The authentication onRequest hook populates this before route hooks run.
      // Only a verified account may select a bucket; login remains IP limited.
      const identity = requestIdentity.get(request);
      return JSON.stringify([
        identity ? 'account' : 'ip', identity?.principal.id ?? request.ip,
        ['GET', 'HEAD'].includes(request.method) ? 'read' : 'write',
      ]);
    },
  });
  async function releaseAuthorization(request:object){const lock=authorizationLocks.get(request);if(lock){authorizationLocks.delete(request);try{await lock.query('SELECT pg_advisory_unlock_shared(71921001)');lock.release();}catch{lock.release(true);}}}
  app.addHook('onResponse',releaseAuthorization);
  app.addHook('onError',async request=>{await releaseAuthorization(request);});
  app.addHook('onRoute',route=>{if(!route.url.startsWith('/api/'))return;const handler=route.handler;route.handler=async function(request,reply){try{return await handler.call(this,request,reply);}finally{await releaseAuthorization(request);}};});
  app.addHook('onClose', async () => { if (retentionTimer) clearInterval(retentionTimer); sessions.clear(); await Promise.all([...analyses.values()].map(a=>a.close())); await Promise.all([...authorizationLocks.keys()].map(releaseAuthorization));await pool.end(); await authorizationPool?.end();await analysisAuthorizationPool?.end(); });
  app.setErrorHandler((error, request, reply) => {
    const status = error instanceof z.ZodError ? 400 : typeof error === 'object' && error && 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;
    if (status >= 500) console.error(JSON.stringify({ event: 'request_failed', status, requestId: request.id }));
    reply.code(status).send(errorResult.parse({ message: error instanceof OperationError ? error.message : status === 400 ? '请求字段不符合要求' : status === 429 ? '操作太频繁，请稍后重试' : '服务暂时不可用，请重试' }));
  });
  app.addHook('onRequest', async (request, reply) => {
    if (request.raw.aborted) { await releaseAuthorization(request);reply.hijack(); return; }
    reply.header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer')
      .header('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if (!request.url.startsWith('/api/')) return;
    reply.header('Cache-Control', 'no-store');
    if (!['GET', 'HEAD'].includes(request.method) && request.headers['x-tingjian-request'] !== '1') return reply.code(403).send({ message: '请求来源无效' });
    if (request.url.split('?')[0] === '/api/login') return;
    const signed = request.cookies.session;
    const token = signed ? request.unsignCookie(signed) : undefined;
    const session = token?.valid && token.value ? sessions.get(token.value) : undefined;
    if (!session || session.expires <= Date.now()) return reply.code(401).send({ message: '请先登录' });
    if(authorizationPool&&!request.url.startsWith('/api/admin/')){const lock=await authorizationPool.connect();try{await lock.query('SELECT pg_advisory_lock_shared(71921001)');authorizationLocks.set(request,lock);}catch(error){lock.release(true);throw error;}}
    if(platform){const current=await platform.account(session.principal.id);if(!current?.enabled||current.version!==session.version){sessions.delete(session.token);throw new OperationError(401,'登录已失效，请重新登录');}}
    assertIdentity(session);
    requestIdentity.set(request,{...session,token:token!.value!});
    reply.header('X-Tingjian-Actor',session.principal.id);
    if(request.headers['x-tingjian-actor']&&request.headers['x-tingjian-actor']!==session.principal.id)throw new OperationError(409,'登录身份已变化，请重新登录');
    if(platform){
      const spaces=await platform.spaces(session.principal.id);
      const requested=request.headers['x-tingjian-space'];
      if(requested!==undefined&&typeof requested!=='string')throw new OperationError(400,'空间参数无效');
      const space=spaces.find(s=>s.id===(requested??config.space))??(!requested?spaces[0]:undefined);
      const path=request.url.split('?')[0];
      const management=path.startsWith('/api/admin/')||['/api/session','/api/logout','/api/spaces','/api/health'].includes(path);
      if(!space&&!management)throw new OperationError(403,'无权访问此空间');
      const members=space?await platform.members(space.id):[];
      const member=members.find(a=>a.id===session.principal.id);
      const principal:Principal={...session.principal,role:session.principal.role==='super_admin'?'super_admin':member?.role??'product',capabilities:session.principal.role==='super_admin'?['admin']:member&&config.governanceEnabled!==false?capabilitiesFor(member):[]};
      requestIdentity.set(request,{...session,principal});
      requestConfig.set(request,{...config,space:space?.id??'',accounts:members,actor:principal});
      if(!management&&!['GET','HEAD'].includes(request.method)&&((!space?.enabled&&path!=='/api/source/reconcile')||principal.role==='super_admin'))throw new OperationError(403,'当前空间或身份仅允许查看业务');
    }
    if(!['GET','HEAD'].includes(request.method) && ((request.url.startsWith('/api/source/')&&request.url.split('?')[0]!=='/api/source/reconcile')||request.method==='DELETE'))requireCapability(actorConfig(request),'govern');
    const expired = actorConfig(request).space?await feedbackFor(actorConfig(request).space).enforceRetention():false;
    // Retention yields to I/O. A cancelled socket can lose its remote address;
    // stop before the route's rate limiter and handler inspect it.
    if (request.raw.aborted) { await releaseAuthorization(request);reply.hijack(); return; }
    if (expired && (request.url.startsWith('/api/feedback') || request.url.split('?')[0] === '/api/sync')) return reply.code(410).send({ message: '数据许可已到期，数据已清除' });
  });
  app.post('/api/login', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (request, reply) => {
    const input = loginInput.parse(request.body);
    const stored=platform?await platform.login(input.username,input.password):undefined;
    const availableSpaces=platform&&stored?await platform.spaces(stored.id):[];
    const loginSpace=platform?(availableSpaces.find(s=>s.id===config.space)??availableSpaces[0])?.id??'':config.space;
    const loginMember=platform&&stored?(await platform.members(loginSpace)).find(a=>a.id===stored.id):undefined;
    const account=platform?(stored?{...stored,password:input.password,role:stored.administrator?'super_admin' as const:loginMember?.role??'product' as const}:undefined):accountsFor(config).find(a=>a.username===input.username);
    const valid = timingSafeEqual(scryptSync(input.password, config.sessionSecret, 32), account?scryptSync(account.password,config.sessionSecret,32):passwordHash);
    if (!account || !valid) return reply.code(401).send({ message: '账号或密码错误' });
    for (const [key, value] of sessions) if (value.expires <= Date.now()) sessions.delete(key);
    const previous=request.unsignCookie(request.cookies.session??'');if(previous.value)sessions.delete(previous.value);
    const principal:Principal={id:account.id,name:account.name,role:account.role,capabilities:account.role==='super_admin'?['admin']:config.governanceEnabled===false||(platform&&!loginMember)?[]:capabilitiesFor(account),configured:true};
    const token = randomBytes(32).toString('hex');
    sessions.set(token, {expires:Date.now()+8*60*60*1000,principal,username:account.username,token,version:stored?.version});
    return reply.setCookie('session', token, { signed: true, httpOnly: true, sameSite: 'strict', secure: config.secureCookies, path: '/', maxAge: 8 * 60 * 60 })
      .send({ username: account.username, space: loginSpace,actor:principal });
  });
  app.get('/api/spaces',async request=>({spaces:platform?await platform.spaces(principalFor(actorConfig(request)).id):[{id:config.space,name:config.spaceName ?? '默认空间',enabled:true}]}));
  function admin(request:object){const actor=requireCapability(actorConfig(request),'admin');if(!platform)throw new OperationError(404,'未启用平台管理');return {actor,platform};}
  app.get('/api/admin/spaces',async request=>{const {actor,platform}=admin(request);return {spaces:await platform.spaces(actor.id)};});
  app.post('/api/admin/spaces',async request=>{const {actor,platform}=admin(request);return platform.createSpace(actor.id,request.body);});
  app.post('/api/admin/spaces/:id/disable',async request=>{const {actor,platform}=admin(request);return platform.disableSpace(actor.id,z.object({id:z.string()}).parse(request.params).id);});
  app.get('/api/admin/spaces/:id/members',async request=>{const {platform}=admin(request);return {members:await platform.memberships(z.object({id:z.string()}).parse(request.params).id)};});
  app.post('/api/admin/spaces/:id/members',async request=>{const {actor,platform}=admin(request);return platform.changeMembership(actor.id,z.object({id:z.string()}).parse(request.params).id,request.body);});
  app.get('/api/admin/responsibilities',async request=>{const {platform}=admin(request);return platform.pending(actorConfig(request).space);});
  app.post('/api/admin/transfers',async request=>{const {actor,platform}=admin(request);return platform.transfer(actor.id,actorConfig(request).space,request.body);});
  app.get('/api/admin/audit',async request=>{const {platform}=admin(request);return {items:await platform.auditLog()};});
  app.post('/api/admin/accounts',async request=>{const actor=requireCapability(actorConfig(request),'admin');if(!platform)throw new OperationError(404,'未启用平台管理');return platform.createAccount(actor.id,request.body);});
  app.post('/api/admin/accounts/:id',async request=>{const actor=requireCapability(actorConfig(request),'admin');if(!platform)throw new OperationError(404,'未启用平台管理');return platform.changeAccount(actor.id,z.object({id:z.string()}).parse(request.params).id,request.body);});
  app.get('/api/admin/accounts',async request=>{requireCapability(actorConfig(request),'admin');if(!platform)throw new OperationError(404,'未启用平台管理');return {accounts:await platform.listAccounts()};});
  app.get('/api/role-transition', async request => { const c=actorConfig(request); requireCapability(c,'govern'); return roleTransitionReport(db,c); });
  app.get('/api/session', async request => ({username:requestIdentity.get(request)!.username,space:actorConfig(request).space,actor:requestIdentity.get(request)!.principal}));
  app.post('/api/logout', async (request, reply) => {
    const token = request.unsignCookie(request.cookies.session ?? '');
    if (token.value) sessions.delete(token.value);
    return reply.clearCookie('session', { path: '/' }).send(okResult.parse({ ok: true }));
  });

  const traceParams = z.object({ id: z.string().uuid() });
  app.get('/api/traces/pending', async request => traceService(db, actorConfig(request)).pending());
  app.get('/api/feedback/:id/trace', async request =>
    traceService(db, actorConfig(request)).read(traceParams.parse(request.params).id));
  app.post('/api/feedback/:id/trace', async (request,reply) => {
    const service = traceService(db, actorConfig(request));
    const id = traceParams.parse(request.params).id;
    const body = request.body as { action?: string; engine?: string } | null;
    if (body?.action !== 'analyze' || body.engine !== 'model') return service.change(id, request.body);
    const assertAccess = assertAnalysisAccess(request);
    const controller = new AbortController();
    const cancel = () => { if (!reply.raw.writableEnded) controller.abort(); };
    request.raw.on('aborted', cancel);
    reply.raw.on('close', cancel);
    try {
      await releaseAuthorization(request);
      return await service.change(id, request.body, controller.signal, assertAccess);
    } finally {
      request.raw.off('aborted', cancel);
      reply.raw.off('close', cancel);
    }
  });

  app.post('/api/feedback/:id/analysis/confirm', async request => services(request).governance.confirm(z.object({ id: z.string().uuid() }).parse(request.params).id, request.body));
  app.get('/api/feedback/:id/analysis', async request => analysisFor(request).read(z.object({ id: z.string().uuid() }).parse(request.params).id));
  function assertAnalysisAccess(request:object){
    const actor=actorConfig(request);requireCapability(actor,'govern');
    const identity=requestIdentity.get(request)!;
    return async()=>{
      actor.assertSession?.();
      if(analysisAuthorizationPool){
        const current=await analysisAuthorizationPool.query('SELECT a.version FROM platform_accounts a JOIN platform_memberships m ON m.account_id=a.id JOIN platform_spaces s ON s.id=m.space WHERE a.id=$1 AND m.space=$2 AND a.enabled AND NOT a.administrator AND s.enabled AND m.role=$3',[identity.principal.id,actor.space,'product']);
        if(!current.rows[0]||current.rows[0].version!==identity.version)throw new OperationError(401,'登录或空间权限已变化');
      }
    };
  }
  app.post('/api/feedback/:id/analysis/start', async (request, reply) => {
    const assertAccess=assertAnalysisAccess(request);
    const result=await analysisFor(request).startBackground(z.object({id:z.string().uuid()}).parse(request.params).id,request.body,assertAccess);
    return reply.code(result.status==='running'?202:200).send(result);
  });
  app.post('/api/feedback/:id/analysis', async (request, reply) => {
    const assertAccess=assertAnalysisAccess(request);
    const controller = new AbortController();
    const cancel = () => { if (!reply.raw.writableEnded) controller.abort(); };
    request.raw.on('aborted', cancel); reply.raw.on('close', cancel);
    try { return await analysisFor(request).start(z.object({ id: z.string().uuid() }).parse(request.params).id, request.body, controller.signal,assertAccess); }
    finally { request.raw.off('aborted', cancel); reply.raw.off('close', cancel); }
  });


  app.get('/api/improvements', async request=>services(request).improvement.list());
  app.get('/api/improvements/:id', async request => services(request).improvement.read(z.object({ id: z.string().uuid() }).parse(request.params).id));
  app.post('/api/improvements', async request => services(request).improvement.create(request.body));
  app.post('/api/improvements/:id/transition', async request => services(request).improvement.change(z.object({ id: z.string().uuid() }).parse(request.params).id, request.body));
  app.get('/api/themes', async request=>services(request).theme.list());
  app.get('/api/themes/:id', async request => services(request).theme.read(z.object({ id: z.string().uuid() }).parse(request.params).id));
  app.post('/api/themes', async request => services(request).theme.create(request.body));
  app.post('/api/feedback/:id/attribution', async request => services(request).governance.attribute(z.object({ id: z.string().uuid() }).parse(request.params).id, request.body));
  app.get('/api/governance/config', async request => ({ enabled: actorConfig(request).governanceEnabled !== false, canManageThemes: principalFor(actorConfig(request)).capabilities.includes('manage-theme'), members: membersFor(actorConfig(request),'govern'), executors: membersFor(actorConfig(request),'execute'), categories, taxonomyVersion: 'general-v1' }));
  app.post('/api/themes/:id/recheck',async request=>services(request).themeVerification.change(z.object({id:z.string().uuid()}).parse(request.params).id,observationRecheckInput.parse(request.body)));
  app.post('/api/improvements/:id/recheck',async request=>services(request).verification.change(z.object({id:z.string().uuid()}).parse(request.params).id,reviewRecheckInput.parse(request.body)));
  app.post('/api/themes/:id/verification',async request=>services(request).themeVerification.change(z.object({id:z.string().uuid()}).parse(request.params).id,observationAction.parse(request.body)));
  app.get('/api/verification/config', async request=>services(request).verification.settings());
  app.post('/api/improvements/:id/verification',async request=>services(request).verification.change(z.object({id:z.string().uuid()}).parse(request.params).id,reviewAction.parse(request.body)));
  app.get('/api/feedback/:id/outcome',async request=>outcomeService(db,actorConfig(request)).read(z.object({id:z.string().uuid()}).parse(request.params).id));
  app.get('/api/feedback/:id/governance', async request => services(request).governance.read(z.object({ id: z.string().uuid() }).parse(request.params).id));
  app.post('/api/feedback/:id/governance', async request => services(request).governance.save(z.object({ id: z.string().uuid() }).parse(request.params).id, request.body));
  app.post('/api/sync', async request => {
    const c=actorConfig(request);
    requireCapability(c,principalFor(c).role==='technical'?'execute':'govern');
    if(source.mode!=='synthetic'&&c.space!==config.space)throw new OperationError(403,'此空间尚未配置获准的真实来源');
    return feedbackFor(c.space).sync();
  });
  app.post('/api/source/reconcile',async request=>{const c=actorConfig(request);requireCapability(c,principalFor(c).role==='technical'?'execute':'govern');if(source.mode!=='synthetic'&&c.space!==config.space)throw new OperationError(403,'此空间尚未配置获准的真实来源');return feedbackFor(c.space).sync(true);});
  app.get('/api/source', async request=>feedbackFor(actorConfig(request).space).state());
  app.post('/api/source/stop', async request => okResult.parse(await feedbackFor(actorConfig(request).space).stop(false)));
  app.post('/api/source/clear', async request => { clearInput.parse(request.body); return okResult.parse(await feedbackFor(actorConfig(request).space).stop(true)); });
  app.get('/api/feedback', async request => feedbackFor(actorConfig(request).space).list(feedbackQuery.parse(request.query)));
  app.get('/api/feedback/basis', async request => feedbackBasis.parse(await feedbackFor(actorConfig(request).space).basis()));
  app.get('/api/feedback/:id', async request => feedbackFor(actorConfig(request).space).read(z.object({ id: z.string().uuid() }).parse(request.params).id));
  app.delete('/api/feedback/:id', async request => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const input = clearFeedbackInput.parse(request.body);
    return okResult.parse(await feedbackFor(actorConfig(request).space).remove(id, input.revision));
  });
  app.get('/api/health', async () => { await pool.query('SELECT 1'); return { ok: true }; });
  if (existsSync(resolve('dist/web/index.html'))) await app.register(staticPlugin, { root: resolve('dist/web'), index: 'index.html', dotfiles: 'deny' });
  return app;
}
