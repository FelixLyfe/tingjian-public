import { z } from 'zod';
import { errorResult } from '../shared/contracts';
// No fallback to the network if the static demo fails to load.
export const demoAPI = import.meta.env.MODE === 'pages' ? import('./pages/requests') : undefined;
export const productDemo = !!demoAPI;
let activeActor:string|undefined;
export function selectSpace(space:string){sessionStorage.setItem('tingjian-space',space);window.location.reload();}
export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }
export async function api<T>(path: string, schema: z.ZodType<T>, options: RequestInit = {}): Promise<T> {
  if (demoAPI) return (await demoAPI).request(path, schema, options);
  const startedActor=activeActor;
  const startedSpace=sessionStorage.getItem('tingjian-space');
  const response = await fetch(`/api${path}`, { ...options, credentials: 'same-origin', headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), 'x-tingjian-request': '1', ...(startedSpace&&path!=='/login'?{'x-tingjian-space':startedSpace}:{}), ...(activeActor&&path!=='/login'?{'x-tingjian-actor':activeActor}:{}), ...options.headers } });
  if(path!=='/login'&&path!=='/session'&&startedActor!==activeActor)throw new ApiError(409,'登录身份已变化，旧请求已撤销');
  const actor=response.headers.get('x-tingjian-actor');
  if(path!=='/login'&&activeActor&&actor&&actor!==activeActor){activeActor=undefined;window.dispatchEvent(new Event('tingjian-session-changed'));throw new ApiError(409,'登录身份已变化，请重新登录');}
  if (!response.ok) {
    if(response.status===401&&path!=='/login'){activeActor=undefined;window.dispatchEvent(new Event('tingjian-session-changed'));}
    const error = errorResult.safeParse(await response.json().catch(() => null));
    throw new ApiError(response.status, error.success ? error.data.message : '请求失败，请重试');
  }
  const body=await response.json();
  if(startedSpace!==sessionStorage.getItem('tingjian-space')&&path!=='/login')throw new ApiError(409,'空间已变化，旧请求已撤销');
  if(path==='/login'||path==='/session')activeActor=body.actor?.id;
  if(path==='/login'){if(body.space)sessionStorage.setItem('tingjian-space',body.space);else sessionStorage.removeItem('tingjian-space');}
  if(path==='/logout'){activeActor=undefined;sessionStorage.removeItem('tingjian-space');}
  return schema.parse(body);
}
