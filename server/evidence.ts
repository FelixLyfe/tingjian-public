import { and,eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { feedback,feedbackGovernance,improvements,themes } from './schema.js';
import type { Theme } from '../shared/themes.js';
import { improvementView } from '../shared/improvements.js';
import { themeRecord } from '../shared/themes.js';
import { OperationError } from './errors.js';

// Call inside the caller's transaction, after acquiring the product-space lock.
// The stored flag alone misses changes to an observation's source or action basis.
export async function requireCurrentThemes(
 tx:NodePgDatabase, space:string, references:readonly {id:string;version?:number}[],
) {
 const current:Theme[]=[];
 for(const ref of references){
  const [row]=await tx.select().from(themes).where(and(eq(themes.id,ref.id),eq(themes.space,space)));
  if(!row)throw new OperationError(404,'主题不存在或无权访问');
  const theme=themeRecord.parse(row.value);
  if((ref.version!==undefined&&theme.version!==ref.version)||!await observationCurrent(tx,space,theme))throw new OperationError(409,'主题版本或依据已变化，请重新核对');
  current.push(theme);
 }
 return current;
}
export async function sourceBasis(tx:NodePgDatabase,space:string,theme:Theme){
 const basis=[];for(const id of [...theme.provenance].sort()){const [f]=await tx.select().from(feedback).where(and(eq(feedback.id,id),eq(feedback.space,space)));if(!f)continue;const [g]=await tx.select().from(feedbackGovernance).where(and(eq(feedbackGovernance.feedbackId,id),eq(feedbackGovernance.space,space)));basis.push({id,revision:f.revision,governanceVersion:g?.value.version??0});}return basis;
}
export async function observationCurrent(tx:NodePgDatabase,space:string,theme:Theme){
 const observation=theme.observation;if(theme.evidenceInsufficient)return false;if(!observation)return true;if(!observation.valid)return false;
 if(JSON.stringify(await sourceBasis(tx,space,theme))!==JSON.stringify(observation.basis))return false;
 for(const ref of observation.improvements){const [row]=await tx.select().from(improvements).where(and(eq(improvements.id,ref.id),eq(improvements.space,space)));if(!row)return false;const item=improvementView.parse(row.value);if(item.version!==ref.version||item.evidenceInsufficient||item.status!=='已完成'||!item.review?.result?.pass||!item.themeIds.includes(theme.id))return false;}return true;
}
