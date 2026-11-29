import {ActivityItem,BountyChallenge,BountyParticipant,BountyReceipt,BountyStats,LeaderboardEntry,MySubmission,SettlementInfo,SubmissionCard} from './shared/bounty';

export interface StoredParticipant{participant:BountyParticipant;token:string}
const LS_KEY='pothatch:bounty:v1';
export function loadParticipants():StoredParticipant[]{
  try{const raw=localStorage.getItem(LS_KEY);if(!raw)return[];const list=JSON.parse(raw) as StoredParticipant[];return Array.isArray(list)?list.filter(x=>x?.participant?.id&&x?.token):[];}catch{return[];}
}
export function saveParticipants(list:StoredParticipant[]){localStorage.setItem(LS_KEY,JSON.stringify(list));}

export class BountyApiError extends Error{status:number;constructor(status:number,message:string){super(message);this.name='BountyApiError';this.status=status;}}

async function call<T>(path:string,opts:{method?:string;token?:string;body?:unknown;idem?:string}={}):Promise<T>{
  const headers:Record<string,string>={'content-type':'application/json'};
  if(opts.token)headers['authorization']=`Bearer ${opts.token}`;
  if(opts.idem)headers['idempotency-key']=opts.idem;
  let res:Response;
  try{
    res=await fetch(path,{method:opts.method??'GET',headers,body:opts.body===undefined?undefined:JSON.stringify(opts.body)});
  }catch{
    throw new BountyApiError(0,'The bounty server is unreachable right now. Check your connection and retry.');
  }
  let data:unknown=null;
  try{data=await res.json();}catch{/* empty body */}
  if(!res.ok)throw new BountyApiError(res.status,(data as{error?:string})?.error??`Request failed (${res.status}).`);
  return data as T;
}

export const newIdemKey=()=>crypto.randomUUID();
export const bountyApi={
  health:()=>call<{ok:boolean;store:string}>('/api/bounty/health'),
  createParticipant:(handle:string,paymentInfo?:string)=>call<{participant:BountyParticipant;token:string}>('/api/bounty/participants',{method:'POST',body:{handle,paymentInfo}}),
  stats:()=>call<{stats:BountyStats}>('/api/bounty/stats'),
  activity:()=>call<{activity:ActivityItem[]}>('/api/bounty/activity'),
  me:(token:string)=>call<{participant:BountyParticipant}>('/api/bounty/me',{token}),
  updateMe:(token:string,paymentInfo?:string)=>call<{participant:BountyParticipant}>('/api/bounty/me',{method:'PATCH',token,body:{paymentInfo}}),
  listChallenges:(token?:string)=>call<{challenges:BountyChallenge[]}>('/api/bounty/challenges',{token}),
  postChallenge:(token:string,input:Record<string,unknown>,idem:string)=>call<{challenge:BountyChallenge}>('/api/bounty/challenges',{method:'POST',token,body:input,idem}),
  getChallenge:(token:string|undefined,id:string)=>call<{challenge:BountyChallenge;leaderboard:LeaderboardEntry[];settlement:SettlementInfo|null}>(`/api/bounty/challenges/${encodeURIComponent(id)}`,{token}),
  confirmPaid:(token:string,id:string,idem:string)=>call<{challenge:BountyChallenge}>(`/api/bounty/challenges/${encodeURIComponent(id)}/confirm-paid`,{method:'POST',token,body:{},idem}),
  trainCsv:(token:string|undefined,id:string)=>call<{csv:string;sha256:string}>(`/api/bounty/challenges/${encodeURIComponent(id)}/train`,{token}),
  testCsv:(token:string|undefined,id:string)=>call<{csv:string;sha256:string}>(`/api/bounty/challenges/${encodeURIComponent(id)}/test`,{token}),
  card:(id:string)=>call<{card:SubmissionCard}>(`/api/bounty/submissions/${encodeURIComponent(id)}/card`),
  mySubmissions:(token:string,id:string)=>call<{submissions:MySubmission[]}>(`/api/bounty/challenges/${encodeURIComponent(id)}/submissions`,{token}),
  submit:(token:string,id:string,csv:string,idem:string)=>call<{submission:MySubmission;challenge:BountyChallenge}>(`/api/bounty/challenges/${encodeURIComponent(id)}/submissions`,{method:'POST',token,body:{csv},idem}),
  ledger:(token?:string)=>call<{receipts:BountyReceipt[]}>('/api/bounty/ledger',{token}),
  briefUrl:(id:string)=>`/api/bounty/challenges/${encodeURIComponent(id)}/brief.txt`,
};
