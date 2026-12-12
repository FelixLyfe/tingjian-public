import { transferResponsibility, responsibilities } from './transfer.js';
import { accountChange, accountView, auditList, newAccount, newSpace, membershipInput } from '../shared/platform.js';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import type pg from 'pg';
import { accountSchema, accountsFor, type DemoAccount } from './identity.js';
import type { AppConfig } from './config.js';
import { OperationError } from './errors.js';

type AccountRow = {id:string;username:string;name:string;password_hash:string;administrator:boolean;enabled:boolean;version:number};
export function hashPassword(password:string) {
 const salt=randomBytes(16).toString('hex');
 return `${salt}:${scryptSync(password,salt,32).toString('hex')}`;
}
export function verifyPassword(password:string,hash:string) {
 const [salt,digest]=hash.split(':');
 return timingSafeEqual(scryptSync(password,salt,32),Buffer.from(digest,'hex'));
}
export function platformService(pool:pg.Pool,authorizationPool:pg.Pool) {
 async function initialize(config:AppConfig) {
  const client=await pool.connect();
  try {
   await client.query('BEGIN');
   await client.query('SELECT pg_advisory_xact_lock(71921001)');
   if(!(await client.query('SELECT id FROM platform_initialization WHERE id=1')).rowCount){
    if(!config.bootstrapAdmin)throw new Error('BOOTSTRAP_ADMIN is required for first initialization');
    const bootstrap=accountSchema.parse({...config.bootstrapAdmin,role:'super_admin'});
    const accounts=accountsFor(config);
    if(accounts.some(a=>a.id===bootstrap.id||a.username===bootstrap.username))throw new Error('Bootstrap identity conflicts with existing account');
    await client.query('INSERT INTO platform_spaces(id,name) VALUES($1,$2)',[config.space,config.spaceName ?? '默认空间']);
    for(const a of [...accounts,bootstrap]){
     await client.query('INSERT INTO platform_accounts(id,username,name,password_hash,administrator) VALUES($1,$2,$3,$4,$5)',[a.id,a.username,a.name,hashPassword(a.password),a.role==='super_admin']);
     if(a.role!=='super_admin')await client.query('INSERT INTO platform_memberships(account_id,space,role) VALUES($1,$2,$3)',[a.id,config.space,a.role]);
    }
    await client.query('INSERT INTO platform_initialization(id) VALUES(1)');
   }
   await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
 }
 async function account(id:string){return (await pool.query<AccountRow>('SELECT * FROM platform_accounts WHERE id=$1',[id])).rows[0];}
 async function login(username:string,password:string){
  const row=(await pool.query<AccountRow>('SELECT * FROM platform_accounts WHERE username=$1',[username])).rows[0];
  const valid=verifyPassword(password,row?.password_hash??hashPassword('unavailable-account-password'));
  return row?.enabled&&valid?row:undefined;
 }
 async function members(space:string):Promise<DemoAccount[]>{
  const rows=(await pool.query<AccountRow & {role:'product'|'technical'}>('SELECT a.*,m.role FROM platform_accounts a JOIN platform_memberships m ON m.account_id=a.id WHERE m.space=$1 AND a.enabled AND NOT a.administrator',[space])).rows;
  return rows.map(a=>({id:a.id,username:a.username,name:a.name,role:a.role,password:'managed-password-not-used'}));
 }
 async function listAccounts(){return (await pool.query('SELECT id,username,name,administrator,enabled,version FROM platform_accounts ORDER BY username')).rows.map(row=>accountView.parse(row));}
 async function mutate<T>(actor:string,operation:(client:pg.PoolClient)=>Promise<T>) {
  const lock=await authorizationPool.connect();
  let client:pg.PoolClient|undefined;
  try{
   await lock.query('SELECT pg_advisory_lock(71921001)');
   client=await pool.connect();
   await client.query('BEGIN');
   const current=(await client.query<AccountRow>('SELECT * FROM platform_accounts WHERE id=$1',[actor])).rows[0];
   if(!current?.enabled||!current.administrator)throw new OperationError(403,'当前身份无管理权限');
   const result=await operation(client);await client.query('COMMIT');return result;
  }catch(error){await client?.query('ROLLBACK');if(error&&typeof error==='object'&&'code' in error&&error.code==='23505')throw new OperationError(409,'账号或空间标识已存在');throw error;}finally{client?.release();try{await lock.query('SELECT pg_advisory_unlock(71921001)');lock.release();}catch{lock.release(true);}}
 }
 async function audit(client:pg.PoolClient,actor:string,action:string,target:string,detail:unknown={},space:string|null=null,reason=''){
  await client.query('INSERT INTO platform_audit(actor,action,target,detail,space,reason,occurred_at) VALUES($1,$2,$3,$4,$5,$6,$7)',[actor,action,target,JSON.stringify(detail),space,reason,Date.now()]);
 }
 async function createAccount(actor:string,body:unknown){
  const input=newAccount.parse(body);
  return mutate(actor,async client=>{
   const id=randomUUID();
   const row=(await client.query('INSERT INTO platform_accounts(id,username,name,password_hash) VALUES($1,$2,$3,$4) RETURNING id,username,name,administrator,enabled,version',[id,input.username,input.name,hashPassword(input.password)])).rows[0];
   await audit(client,actor,'create-account',id,{username:input.username,name:input.name});return accountView.parse(row);
  });
 }
 async function changeAccount(actor:string,id:string,body:unknown){
  const input=accountChange.parse(body);
  return mutate(actor,async client=>{
   const row=(await client.query<AccountRow>('SELECT * FROM platform_accounts WHERE id=$1 FOR UPDATE',[id])).rows[0];
   if(!row)throw new OperationError(404,'账号不存在');
   if(row.administrator&&row.enabled&&(input.action==='disable'||input.action==='revoke-admin')){
    if(Number((await client.query('SELECT count(*) FROM platform_accounts WHERE administrator AND enabled')).rows[0].count)<=1)throw new OperationError(409,'不能停用或降权最后一个有效管理员');
   }
   if(input.action==='grant-admin'&&!row.enabled)throw new OperationError(409,'停用账号不能授予管理员');
   if(input.action==='revoke-admin'){
    if(!(await client.query('SELECT id FROM platform_spaces WHERE id=$1 AND enabled',[input.space])).rowCount)throw new OperationError(409,'目标空间无效');
    await client.query('INSERT INTO platform_memberships(account_id,space,role) VALUES($1,$2,$3) ON CONFLICT(account_id,space) DO UPDATE SET role=EXCLUDED.role',[id,input.space,input.role]);
   }
   const statement=input.action==='disable'?'enabled=false':input.action==='reset-password'?'password_hash=$2':input.action==='grant-admin'?'administrator=true':'administrator=false';
   await client.query(`UPDATE platform_accounts SET ${statement},version=version+1 WHERE id=$1`,input.action==='reset-password'?[id,hashPassword(input.password)]:[id]);
   if(input.action==='grant-admin')await client.query('DELETE FROM platform_memberships WHERE account_id=$1',[id]);
   await audit(client,actor,input.action,id,input.action==='revoke-admin'?{space:input.space,role:input.role}:{});
   return {ok:true};
  });
 }
 async function spaces(id:string){
  return (await pool.query<{id:string;name:string;enabled:boolean}>('SELECT s.* FROM platform_spaces s WHERE EXISTS(SELECT 1 FROM platform_accounts a WHERE a.id=$1 AND a.enabled AND (a.administrator OR EXISTS(SELECT 1 FROM platform_memberships m WHERE m.account_id=a.id AND m.space=s.id))) ORDER BY s.id',[id])).rows;
 }
 async function createSpace(actor:string,body:unknown){
  const input=newSpace.parse(body);return mutate(actor,async client=>{
   await client.query('INSERT INTO platform_spaces(id,name) VALUES($1,$2)',[input.id,input.name]);
   await audit(client,actor,'create-space',input.id,input,input.id);return {ok:true};
  });
 }
 async function disableSpace(actor:string,space:string){return mutate(actor,async client=>{
  if(!(await client.query('UPDATE platform_spaces SET enabled=false WHERE id=$1 RETURNING id',[space])).rowCount)throw new OperationError(404,'空间不存在');
  await audit(client,actor,'disable-space',space,{},space);return {ok:true};
 });}
 async function memberships(space:string){return (await pool.query('SELECT a.id AS "accountId",a.name,a.enabled,m.role FROM platform_memberships m JOIN platform_accounts a ON a.id=m.account_id WHERE m.space=$1 ORDER BY a.name',[space])).rows;}
 async function changeMembership(actor:string,space:string,body:unknown){
  const input=membershipInput.parse(body);return mutate(actor,async client=>{
   if(!(await client.query('SELECT id FROM platform_spaces WHERE id=$1',[space])).rowCount)throw new OperationError(404,'空间不存在');
   const target=(await client.query<AccountRow>('SELECT * FROM platform_accounts WHERE id=$1',[input.accountId])).rows[0];
   if(!target||target.administrator||(input.role&&!target.enabled))throw new OperationError(409,'请选择有效业务账号');
   const previous=(await client.query('SELECT role FROM platform_memberships WHERE account_id=$1 AND space=$2',[input.accountId,space])).rows[0]?.role??null;
   if(input.role)await client.query('INSERT INTO platform_memberships(account_id,space,role) VALUES($1,$2,$3) ON CONFLICT(account_id,space) DO UPDATE SET role=EXCLUDED.role',[input.accountId,space,input.role]);
   else await client.query('DELETE FROM platform_memberships WHERE account_id=$1 AND space=$2',[input.accountId,space]);
   await client.query('UPDATE platform_accounts SET version=version+1 WHERE id=$1',[input.accountId]);
   await audit(client,actor,'change-membership',input.accountId,{previous,role:input.role},space);return {ok:true};
  });
 }
 async function auditLog(){
  const rows=(await pool.query('SELECT id,actor,action,target,space,reason,detail,occurred_at FROM platform_audit ORDER BY occurred_at DESC,id DESC LIMIT 500')).rows;
  return auditList.parse({items:rows.map(row=>({id:row.id,actor:row.actor,action:row.action,target:row.target,space:row.space,reason:row.reason,detail:row.detail,occurredAt:Number(row.occurred_at)}))}).items;
 }
 async function transfer(actor:string,space:string,body:unknown){return mutate(actor,client=>transferResponsibility(client,actor,space,body));}
 async function pending(space:string){return responsibilities(pool,space);}
 async function allSpaces(){return (await pool.query<{id:string}>('SELECT id FROM platform_spaces')).rows;}
 return {allSpaces,transfer,pending,initialize,account,login,members,listAccounts,createAccount,changeAccount,spaces,createSpace,disableSpace,memberships,changeMembership,auditLog};
}
