import { afterAll, expect, test } from 'vitest';
import type { DemoAccount } from '../server/identity';
import { createApp } from '../server/app';
import { config, pool, writeHeaders } from './helpers';

afterAll(() => pool.end());
test('login exposes fixed roles and revokes a session when its role changes', async () => {
  const accounts: DemoAccount[] = [
    {id:'product',username:'product',password:'synthetic-product-password',name:'产品负责人',role:'product'},
    {id:'technical',username:'technical',password:'synthetic-technical-password',name:'技术负责人',role:'technical'},
  ];
  const app = await createApp({...config, accounts});
  try {
    const login = await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:'product',password:'synthetic-product-password'}});
    expect(login.statusCode).toBe(200);
    expect(login.json().actor).toMatchObject({id:'product',role:'product',capabilities:['govern','manage-theme','verify-improvement','verify-theme']});
    const headers = {...writeHeaders,cookie:login.cookies.map(c=>`${c.name}=${c.value}`).join('; ')};
    expect((await app.inject({url:'/api/session',headers})).statusCode).toBe(200);
    accounts[0].role = 'technical';
    expect((await app.inject({url:'/api/session',headers})).statusCode).toBe(401);
    const legacy = await app.inject({method:'POST',url:'/api/login',headers:writeHeaders,payload:{username:config.username,password:config.password}});
    expect(legacy.statusCode).toBe(401);
  } finally { await app.close(); }
});
test('missing or arbitrary role configurations are rejected before serving requests',async()=>{
 await expect(createApp({...config,accounts:undefined})).rejects.toThrow();
 const unknown=JSON.parse(JSON.stringify([{id:'unknown',username:'unknown',password:'synthetic-long-password',name:'未映射账号',role:'admin'}]));
 await expect(createApp({...config,accounts:unknown})).rejects.toThrow();
 const mixed=JSON.parse(JSON.stringify([{id:'mixed',username:'mixed',password:'synthetic-long-password',name:'混合账号',role:'product',capabilities:['execute']}]));
 await expect(createApp({...config,accounts:mixed})).rejects.toThrow();
});
