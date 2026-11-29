import {Identity,Invite,LedgerVerification,PotInput,PotView,Receipt,ReviewDecision,Role,SandboxRun} from './shared/types';

export interface StoredIdentity{identity:Identity;token:string}
const LS_KEY='pothatch:identities:v1';
export function loadIdentities():StoredIdentity[]{
  try{const raw=localStorage.getItem(LS_KEY);if(!raw)return[];const list=JSON.parse(raw) as StoredIdentity[];return Array.isArray(list)?list.filter(x=>x?.identity?.id&&x?.token):[];}catch{return[];}
}
export function saveIdentities(list:StoredIdentity[]){localStorage.setItem(LS_KEY,JSON.stringify(list));}

export class ApiError extends Error{status:number;constructor(status:number,message:string){super(message);this.name='ApiError';this.status=status;}}

async function call<T>(path:string,opts:{method?:string;token?:string;body?:unknown;idem?:string}={}):Promise<T>{
  const headers:Record<string,string>={'content-type':'application/json'};
  if(opts.token)headers['authorization']=`Bearer ${opts.token}`;
  if(opts.idem)headers['idempotency-key']=opts.idem;
  let res:Response;
  try{
    res=await fetch(path,{method:opts.method??'GET',headers,body:opts.body===undefined?undefined:JSON.stringify(opts.body)});
  }catch{
    throw new ApiError(0,'The shared ledger is unreachable right now. Check your connection and retry.');
  }
  let data:unknown=null;
  try{data=await res.json();}catch{/* empty body */}
  if(!res.ok)throw new ApiError(res.status,(data as{error?:string})?.error??`Request failed (${res.status}).`);
  return data as T;
}

export const newIdemKey=()=>crypto.randomUUID();
export const api={
  health:()=>call<{ok:boolean;store:string}>('/api/health'),
  createIdentity:(handle:string,role:Role)=>call<{identity:Identity;token:string}>('/api/identities',{method:'POST',body:{handle,role}}),
  me:(token:string)=>call<{identity:Identity}>('/api/me',{token}),
  updateProfile:(token:string,credentials:string,reviewStatement:string)=>call<{identity:Identity}>('/api/me',{method:'PATCH',token,body:{credentials,reviewStatement}}),
  redeemInvite:(code:string)=>call<{identity:Identity;token:string}>('/api/invites/redeem',{method:'POST',body:{code}}),
  members:(token:string)=>call<{members:Identity[]}>('/api/members',{token}),
  invites:(token:string)=>call<{invites:Invite[]}>('/api/invites',{token}),
  createInvite:(token:string,handle:string,role:Role)=>call<{invite:Invite}>('/api/invites',{method:'POST',token,body:{handle,role}}),
  listPots:(token:string)=>call<{pots:PotView[]}>('/api/pots',{token}),
  getPot:(token:string,id:string)=>call<{pot:PotView}>(`/api/pots/${encodeURIComponent(id)}`,{token}),
  createPot:(token:string,input:PotInput,idem:string)=>call<{pot:PotView}>('/api/pots',{method:'POST',token,body:input,idem}),
  updateDraft:(token:string,id:string,input:PotInput)=>call<{pot:PotView}>(`/api/pots/${encodeURIComponent(id)}`,{method:'PATCH',token,body:input}),
  preregisterPot:(token:string,id:string,idem:string)=>call<{pot:PotView}>(`/api/pots/${encodeURIComponent(id)}/preregister`,{method:'POST',token,body:{},idem}),
  submitPot:(token:string,id:string,idem:string)=>call<{pot:PotView}>(`/api/pots/${encodeURIComponent(id)}/submit`,{method:'POST',token,body:{},idem}),
  assignReviewers:(token:string,id:string,scientificReviewerId:string,safetyReviewerId:string)=>call<{pot:PotView}>(`/api/pots/${encodeURIComponent(id)}/assignments`,{method:'POST',token,body:{scientificReviewerId,safetyReviewerId}}),
  reviewPot:(token:string,id:string,decision:ReviewDecision,rationale:string,conflictDeclaration:string,idem:string)=>call<{pot:PotView}>(`/api/pots/${encodeURIComponent(id)}/reviews`,{method:'POST',token,body:{decision,rationale,conflictDeclaration},idem}),
  listRuns:(token:string,id:string)=>call<{runs:SandboxRun[]}>(`/api/pots/${encodeURIComponent(id)}/runs`,{token}),
  launchRun:(token:string,id:string,seed:string,idem:string)=>call<{run:SandboxRun}>(`/api/pots/${encodeURIComponent(id)}/runs`,{method:'POST',token,body:{seed},idem}),
  listReplications:(token:string,id:string)=>call<{runs:SandboxRun[]}>(`/api/pots/${encodeURIComponent(id)}/replications`,{token}),
  launchReplication:(token:string,id:string,seed:string,idem:string)=>call<{run:SandboxRun;pot:PotView;originalRun:SandboxRun}>(`/api/pots/${encodeURIComponent(id)}/replications`,{method:'POST',token,body:{seed},idem}),
  ledger:(token:string)=>call<{receipts:Receipt[]}>('/api/ledger',{token}),
  verifyLedger:(token:string)=>call<LedgerVerification>('/api/ledger/verify',{token}),
};
