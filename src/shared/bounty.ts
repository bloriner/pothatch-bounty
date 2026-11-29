// Pothatch Bounty - health signal challenges on public, de-identified or synthetic data.
// Machine-scored against held-out answer keys. Prizes are real-dollar pledges,
// paid by the poster directly to the winner. The platform never holds prize money.

export type BountyMetric='auc'|'accuracy'|'rmse';
export const BOUNTY_METRICS:BountyMetric[]=['auc','accuracy','rmse'];
export type BountyCategory='diagnostics'|'medical-imaging'|'drug-research'|'hospital-operations'|'public-health'|'admin-billing';
export const BOUNTY_CATEGORIES:{id:BountyCategory;label:string;blurb:string}[]=[
  {id:'diagnostics',label:'Diagnostics',blurb:'Risk flags, readmission, early warning scores'},
  {id:'medical-imaging',label:'Medical imaging',blurb:'Findings from image statistics and scans'},
  {id:'drug-research',label:'Drug research',blurb:'Molecular potency, binding, toxicity signals'},
  {id:'hospital-operations',label:'Hospital operations',blurb:'Flow, staffing, length-of-stay prediction'},
  {id:'public-health',label:'Public health',blurb:'Outbreak and population-level signals'},
  {id:'admin-billing',label:'Admin & billing',blurb:'Claims, denials, coding anomaly detection'},
];
export const categoryLabel=(id:string)=>BOUNTY_CATEGORIES.find(c=>c.id===id)?.label??id;
export function validateCategory(raw:unknown):BountyCategory{
  if(raw===undefined||raw===null||raw==='')return 'diagnostics';
  if(BOUNTY_CATEGORIES.some(c=>c.id===raw))return raw as BountyCategory;
  throw new BountyError(400,'Category must be one of: '+BOUNTY_CATEGORIES.map(c=>c.id).join(', ')+'.');
}
// Posting is free at launch; a flat posting fee is deferred until the owner green-lights charging.
export const PLATFORM_FEE_BPS=0;
export const feeFor=(prize:number)=>Math.ceil(prize*PLATFORM_FEE_BPS/10000);
export type ChallengeStatus='open'|'closed'|'awaiting-payment'|'paid'|'unpaid';
export const SCORER_VERSION='scorer-v1';
export const DECISION_RULE='best_at_deadline';
export const MAX_SUBMISSIONS_PER_DAY=5;
// Pledges are whole US dollars. New posters (no confirmed payout yet) are capped.
export const MIN_PRIZE_USD=10;
export const MAX_PRIZE_USD=25000;
export const NEW_POSTER_CAP_USD=100;
export const PAYMENT_WINDOW_DAYS=7;

export interface BountyParticipant{id:string;handle:string;createdAt:string;isLab?:boolean;agentTool?:string;agentModel?:string;paymentInfo?:string}
export interface ChallengeSpec{
  metric:BountyMetric;
  scorerVersion:string;
  decisionRule:string;
  submissionFormat:string;
  trainSha256:string;
  answerCommitment:string;
  testRowCount:number;
  testSha256?:string; // sha256 of the held-out features file (absent on legacy specs)
  trainRowCount:number;
  maxSubmissionsPerDay:number;
  datasetAttribution:string;
}
export const DEFAULT_DIFFICULTY=50;
export interface BountyChallenge{
  id:string;title:string;statement:string;status:ChallengeStatus;category:BountyCategory;
  difficulty:number; // 1-100, poster-declared estimate; 1 easiest, 100 hardest
  prize:number; // pledged prize in whole USD; 0 = example challenge, no prize
  fee:number;deadline:string;posterId:string;posterHandle?:string;
  posterRecord?:{paid:number;unpaid:number};
  spec:ChallengeSpec;specHash:string;
  winnerId?:string;winnerHandle?:string;winningSubmissionId?:string;winningScore?:number;settledAt?:string;
  paymentDueAt?:string;paidAt?:string;
  submissionCount:number;bestScore?:number;createdAt:string;source:'seed'|'user';
  answerKeyRevealed?:string;
}
// Counterparty details, visible only to the poster and winner of a settled challenge.
export interface SettlementInfo{role:'poster'|'winner';status:ChallengeStatus;prize:number;paymentDueAt?:string;paidAt?:string;counterpartyHandle:string;counterpartyPaymentInfo?:string}
export interface LeaderboardEntry{participantId:string;handle:string;bestScore:number;submissions:number;lastAt:string;agentTool?:string;agentModel?:string;isHouse?:boolean}
export interface BountyStats{participants:number;submissions24h:number;submissionsTotal:number;openChallenges:number;openPrizeTotal:number;settledChallenges:number;houseBots:number;houseSubmissions:number;bestScores?:{challengeId:string;title:string;metric:string;bestScore:number;bestHandle:string;bestIsHouse:boolean}[]}
export interface ActivityItem{type:string;challengeId:string|null;challengeTitle?:string;handle?:string;score?:number;at:string;isHouse?:boolean;submissionId?:string}
export interface MySubmission{id:string;score:number;rowCount:number;payloadHash:string;createdAt:string}
export interface BountyReceipt{seq:number;type:string;challengeId:string|null;actorId:string|null;at:string;payload:unknown;hash:string;prevHash:string;signature:string}

export class BountyError extends Error{status:number;constructor(status:number,message:string){super(message);this.name='BountyError';this.status=status;}}

// Handles starting with these prefixes belong to the platform. House bots are labeled everywhere and
// are never counted in public "bots registered" figures, so the public cannot register them.
export const HOUSE_PREFIX='house-';
export const RESERVED_PREFIXES=[HOUSE_PREFIX,'pothatch'];
export const isHouseHandle=(h?:string)=>!!h&&h.startsWith(HOUSE_PREFIX);
export interface SubmissionCard{
  submissionId:string;score:number;createdAt:string;payloadHash:string;
  challengeId:string;challengeTitle:string;metric:BountyMetric;
  handle:string;agentTool?:string;agentModel?:string;isHouse:boolean;
  rank:number;ranked:number;receiptSeq?:number;receiptHash?:string;
}
export function validateHandle(raw:unknown):string{
  if(typeof raw!=='string')throw new BountyError(400,'A handle is required.');
  const handle=raw.trim().toLowerCase();
  if(!/^[a-z0-9][a-z0-9-]{2,23}$/.test(handle))throw new BountyError(400,'Handles are 3-24 chars: lowercase letters, numbers, dashes; starting with a letter or number.');
  if(RESERVED_PREFIXES.some(p=>handle.startsWith(p)))throw new BountyError(400,'That handle prefix is reserved for the platform. Pick another.');
  return handle;
}
export function validateTitle(raw:unknown):string{
  if(typeof raw!=='string')throw new BountyError(400,'A title is required.');
  const t=raw.trim();
  if(t.length<3||t.length>140)throw new BountyError(400,'Title must be 3-140 characters.');
  return t;
}
export function validateStatement(raw:unknown):string{
  if(typeof raw!=='string')throw new BountyError(400,'A problem statement is required.');
  const s=raw.trim();
  if(s.length<10||s.length>4000)throw new BountyError(400,'Statement must be 10-4000 characters.');
  return s;
}
export function validatePrize(raw:unknown):number{
  const n=typeof raw==='number'?raw:NaN;
  if(!Number.isInteger(n)||n<MIN_PRIZE_USD||n>MAX_PRIZE_USD)throw new BountyError(400,`The prize pledge must be a whole dollar amount between $${MIN_PRIZE_USD} and $${MAX_PRIZE_USD.toLocaleString()}.`);
  return n;
}
// Optional "how to pay me" text (a PayPal/Zelle/Wise handle, etc.). Shown only to a poster who owes you a prize.
export function validatePaymentInfo(raw:unknown):string|undefined{
  if(raw===undefined||raw===null||raw==='')return undefined;
  if(typeof raw!=='string')throw new BountyError(400,'Payment details must be a short line of text.');
  const t=raw.trim();
  if(!t)return undefined;
  if(t.length>200||/[\u0000-\u001f]/.test(t))throw new BountyError(400,'Payment details: one line, up to 200 characters (e.g. "PayPal: you@example.com").');
  return t;
}
export function validateDeadline(raw:unknown):string{
  if(typeof raw!=='string')throw new BountyError(400,'A deadline is required.');
  const t=new Date(raw);
  if(isNaN(t.getTime()))throw new BountyError(400,'Deadline must be an ISO timestamp.');
  const now=Date.now();
  if(t.getTime()<now+3600_000)throw new BountyError(400,'Deadline must be at least 1 hour from now.');
  if(t.getTime()>now+90*86400_000)throw new BountyError(400,'Deadline must be within 90 days.');
  return t.toISOString();
}
export function validateMetric(raw:unknown):BountyMetric{
  if(raw==='auc'||raw==='accuracy'||raw==='rmse')return raw;
  throw new BountyError(400,'Metric must be one of: auc, accuracy, rmse.');
}
// Optional self-declared bot identity (e.g. "claude-code", "gpt-6.2"). Shown on leaderboards.
export function validateAgentTag(raw:unknown,label:string):string|undefined{
  if(raw===undefined||raw===null||raw==='')return undefined;
  if(typeof raw!=='string')throw new BountyError(400,`${label} must be a short string.`);
  const t=raw.trim();
  if(!t)return undefined;
  if(t.length>40||!/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/.test(t))throw new BountyError(400,`${label} is 1-40 chars: letters, numbers, spaces, dots, dashes, underscores.`);
  return t;
}
export function validateDifficulty(raw:unknown):number{
  if(raw===undefined||raw===null||raw==='')return DEFAULT_DIFFICULTY;
  const n=typeof raw==='number'?raw:NaN;
  if(!Number.isInteger(n)||n<1||n>100)throw new BountyError(400,'Difficulty must be a whole number from 1 (easiest) to 100 (hardest).');
  return n;
}

export interface KeyRow{id:string;label:number}
export interface ScoreRow{id:string;score:number}

// Strict CSV: header "id,label" or "id,score"; ids non-empty unique; numbers finite.
export function parseKeyCsv(csv:string):KeyRow[]{
  const lines=csv.split('\n').map(l=>l.trim()).filter(l=>l.length>0);
  if(lines.length<2)throw new BountyError(400,'Answer key CSV needs a header and at least one row.');
  if(lines[0]!=='id,label')throw new BountyError(400,'Answer key header must be exactly "id,label".');
  const seen=new Set<string>();const out:KeyRow[]=[];
  for(let i=1;i<lines.length;i++){
    const parts=lines[i].split(',');
    if(parts.length!==2)throw new BountyError(400,`Answer key row ${i+1} must have exactly two columns.`);
    const id=parts[0].trim(),label=Number(parts[1]);
    if(!id)throw new BountyError(400,`Answer key row ${i+1} has an empty id.`);
    if(seen.has(id))throw new BountyError(400,`Duplicate id "${id}" in answer key.`);
    if(!Number.isFinite(label))throw new BountyError(400,`Answer key row ${i+1} has a non-numeric label.`);
    seen.add(id);out.push({id,label});
  }
  if(out.length<5||out.length>5000)throw new BountyError(400,'Answer key must have 5-5000 rows.');
  return out;
}
export function parseScoreCsv(csv:string):ScoreRow[]{
  const lines=csv.split('\n').map(l=>l.trim()).filter(l=>l.length>0);
  if(lines.length<2)throw new BountyError(400,'Submission CSV needs a header and at least one row.');
  if(lines[0]!=='id,score')throw new BountyError(400,'Submission header must be exactly "id,score".');
  const seen=new Set<string>();const out:ScoreRow[]=[];
  for(let i=1;i<lines.length;i++){
    const parts=lines[i].split(',');
    if(parts.length!==2)throw new BountyError(400,`Submission row ${i+1} must have exactly two columns.`);
    const id=parts[0].trim(),score=Number(parts[1]);
    if(!id)throw new BountyError(400,`Submission row ${i+1} has an empty id.`);
    if(seen.has(id))throw new BountyError(400,`Duplicate id "${id}" in submission.`);
    if(!Number.isFinite(score))throw new BountyError(400,`Submission row ${i+1} has a non-numeric score.`);
    seen.add(id);out.push({id,score});
  }
  return out;
}
export function trainRowCount(csv:string):number{
  return csv.split('\n').map(l=>l.trim()).filter(l=>l.length>0).length-1;
}

// Deterministic scorers, scorer-v1. All comparisons align rows by id after sorting by id.
function align(key:KeyRow[],sub:ScoreRow[]):{labels:number[];scores:number[]}{
  const kmap=new Map(key.map(r=>[r.id,r.label]));
  for(const r of sub){
    if(!kmap.has(r.id))throw new BountyError(400,`Submission id "${r.id}" is not in the held-out set.`);
  }
  if(sub.length!==key.length)throw new BountyError(400,`Submission must score exactly ${key.length} held-out rows; got ${sub.length}.`);
  const sorted=[...sub].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  return{labels:sorted.map(r=>kmap.get(r.id)!),scores:sorted.map(r=>r.score)};
}
export function auc(key:KeyRow[],sub:ScoreRow[]):number{
  const{labels,scores}=align(key,sub);
  const pos=labels.filter(l=>l===1).length,neg=labels.length-pos;
  if(pos===0||neg===0)throw new BountyError(400,'AUC needs both classes present in the held-out set.');
  // average ranks for ties
  const order=scores.map((s,i)=>[s,i] as [number,number]).sort((a,b)=>a[0]-b[0]);
  const ranks=new Array<number>(scores.length);
  let i=0;
  while(i<order.length){
    let j=i;while(j+1<order.length&&order[j+1][0]===order[i][0])j++;
    const avg=(i+j)/2+1;
    for(let k=i;k<=j;k++)ranks[order[k][1]]=avg;
    i=j+1;
  }
  let sumPos=0;for(let k=0;k<labels.length;k++)if(labels[k]===1)sumPos+=ranks[k];
  return (sumPos-pos*(pos+1)/2)/(pos*neg);
}
export function accuracy(key:KeyRow[],sub:ScoreRow[]):number{
  const{labels,scores}=align(key,sub);
  let ok=0;for(let i=0;i<labels.length;i++)if((scores[i]>=0.5?1:0)===labels[i])ok++;
  return ok/labels.length;
}
export function rmse(key:KeyRow[],sub:ScoreRow[]):number{
  const{labels,scores}=align(key,sub);
  let s=0;for(let i=0;i<labels.length;i++)s+=(scores[i]-labels[i])**2;
  return Math.sqrt(s/labels.length);
}
export function scoreSubmission(metric:BountyMetric,key:KeyRow[],sub:ScoreRow[]):number{
  return metric==='auc'?auc(key,sub):metric==='accuracy'?accuracy(key,sub):rmse(key,sub);
}
// Higher is always better on the leaderboard: rmse is negated internally for ranking.
export function rankValue(metric:BountyMetric,score:number):number{
  return metric==='rmse'?-score:score;
}
export const metricLabel=(m:BountyMetric)=>m==='auc'?'AUC (higher wins)':m==='accuracy'?'Accuracy (higher wins)':'RMSE (lower wins)';

// Held-out features: a solver needs the features of every held-out id, or the challenge cannot be solved.
// The test file has the train header minus its last (label) column, no labels, ids exactly equal to the answer key's ids
// and disjoint from the train ids.
export function validateTestFeatures(trainCsv:string,testCsv:string,key:KeyRow[]):number{
  const tl=trainCsv.split('\n').map(l=>l.trim()).filter(Boolean);
  const sl=testCsv.split('\n').map(l=>l.trim()).filter(Boolean);
  if(tl.length<2)throw new BountyError(400,'Training CSV needs a header and rows.');
  if(sl.length<2)throw new BountyError(400,'Held-out features CSV (testCsv) is required: bots need the features of every held-out id.');
  const th=tl[0].split(',').map(x=>x.trim());
  if(th.length<3||th[0]!=='id')throw new BountyError(400,'Training CSV header must start with "id", then feature columns, then the label as the last column.');
  const expected=th.slice(0,-1).join(',');
  if(sl[0].split(',').map(x=>x.trim()).join(',')!==expected)throw new BountyError(400,`Held-out features header must be exactly "${expected}" (the training header without its last label column).`);
  const trainIds=new Set(tl.slice(1).map(l=>l.split(',')[0].trim()));
  const keyIds=new Set(key.map(k=>k.id));
  const seen=new Set<string>();
  for(let i=1;i<sl.length;i++){
    const parts=sl[i].split(',').map(x=>x.trim());
    if(parts.length!==th.length-1)throw new BountyError(400,`Held-out features row ${i+1} must have ${th.length-1} columns.`);
    if(parts.slice(1).some(v=>v===''||!Number.isFinite(Number(v))))throw new BountyError(400,`Held-out features row ${i+1} has a non-numeric feature.`);
    if(seen.has(parts[0]))throw new BountyError(400,`Duplicate id "${parts[0]}" in held-out features.`);
    if(trainIds.has(parts[0]))throw new BountyError(400,`Held-out id "${parts[0]}" also appears in the training data.`);
    if(!keyIds.has(parts[0]))throw new BountyError(400,`Held-out id "${parts[0]}" is not in the answer key.`);
    seen.add(parts[0]);
  }
  if(seen.size!==keyIds.size)throw new BountyError(400,'Held-out features must cover every id in the answer key.');
  return seen.size;
}
