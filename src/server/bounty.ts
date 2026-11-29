import {Pool,PoolClient} from '@neondatabase/serverless';
import {
  ActivityItem,BountyCategory,BountyChallenge,BountyError,BountyMetric,BountyParticipant,BountyReceipt,BountyStats,ChallengeSpec,
  DECISION_RULE,KeyRow,MAX_SUBMISSIONS_PER_DAY,NEW_POSTER_CAP_USD,PAYMENT_WINDOW_DAYS,SCORER_VERSION,SettlementInfo,
  HOUSE_PREFIX,SubmissionCard,isHouseHandle,validateTestFeatures,
  feeFor,parseKeyCsv,parseScoreCsv,rankValue,scoreSubmission,trainRowCount,validateAgentTag,validateCategory,validateDeadline,validateDifficulty,validateHandle,validateMetric,validatePaymentInfo,validatePrize,validateStatement,validateTitle,
} from '../shared/bounty.js';
import {GENESIS,ReceiptEntry,hashToken,newId,newToken,receiptHash,sha256,signReceipt,stableStringify} from './receipts.js';
import {SEED_V2} from './bounty-seed-v2.js';
import {HOUSE_BOTS,HouseKind,houseCsv,housePredictions} from './house-bots.js';

const LAB_ID='bpfx-lab';
const SEED_PRIZE=0; // platform-seeded examples carry no prize

export interface BountyChallengeInput{title:string;statement:string;metric:BountyMetric;trainCsv:string;answerKeyCsv:string;testCsv?:string;deadline:string;prize:number;attribution:string;category?:string;difficulty?:unknown;pledgeAccepted?:boolean}
interface StoredChallenge{
  id:string;title:string;statement:string;metric:BountyMetric;category:BountyCategory;difficulty:number;spec:ChallengeSpec;specHash:string;
  trainCsv:string;trainSha256:string;testCsv?:string;answerKey:string;answerCommitment:string;
  prize:number;fee:number;deadline:string;status:'open'|'closed'|'awaiting-payment'|'paid'|'unpaid';posterId:string;
  winnerId?:string;winningSubmissionId?:string;winningScore?:number;settledAt?:string;
  paymentDueAt?:string;paidAt?:string;
  createdAt:string;source:'seed'|'user';
}
interface StoredSubmission{id:string;challengeId:string;participantId:string;payloadHash:string;rowCount:number;score:number;createdAt:string}
interface StoredParticipant{id:string;handle:string;tokenHash:string;balance:number;createdAt:string;isLab:boolean;agentTool?:string;agentModel?:string;paymentInfo?:string}
const participantView=(p:StoredParticipant):BountyParticipant=>({id:p.id,handle:p.handle,createdAt:p.createdAt,isLab:p.isLab||undefined,agentTool:p.agentTool,agentModel:p.agentModel,paymentInfo:p.paymentInfo});
type PosterRecord={paid:number;unpaid:number};

function buildSpec(metric:BountyMetric,trainCsv:string,answerKeyCsv:string,attribution:string,testCsv?:string):ChallengeSpec{
  const key=parseKeyCsv(answerKeyCsv);
  return{
    metric,scorerVersion:SCORER_VERSION,decisionRule:DECISION_RULE,
    submissionFormat:'CSV with header "id,score", one row per held-out id (ids and features are in the held-out features file, test.csv); score is a probability/ranking value in [0,1] for auc and accuracy, a point prediction for rmse.',
    trainSha256:sha256(trainCsv),answerCommitment:sha256(answerKeyCsv),
    testRowCount:key.length,...(testCsv?{testSha256:sha256(testCsv)}:{}),trainRowCount:trainRowCount(trainCsv),
    maxSubmissionsPerDay:MAX_SUBMISSIONS_PER_DAY,datasetAttribution:attribution,
  };
}
function specHash(spec:ChallengeSpec):string{return sha256(stableStringify(spec));}

function toView(c:StoredChallenge,handles:Map<string,string>,subs:StoredSubmission[],revealKey:boolean,record?:PosterRecord):BountyChallenge{
  const mine=subs.filter(s=>s.challengeId===c.id);
  const best=mine.length?mine.reduce((a,b)=>rankValue(c.metric,a.score)>=rankValue(c.metric,b.score)?a:b):undefined;
  return{
    id:c.id,title:c.title,statement:c.statement,status:c.status,category:c.category,difficulty:c.difficulty,prize:c.prize,fee:c.fee,deadline:c.deadline,
    posterId:c.posterId,posterHandle:handles.get(c.posterId)??c.posterId,
    posterRecord:record,
    spec:c.spec,specHash:c.specHash,
    winnerId:c.winnerId,winnerHandle:c.winnerId?handles.get(c.winnerId)??c.winnerId:undefined,
    winningSubmissionId:c.winningSubmissionId,winningScore:c.winningScore,settledAt:c.settledAt,
    paymentDueAt:c.paymentDueAt,paidAt:c.paidAt,
    submissionCount:mine.length,bestScore:best?.score,createdAt:c.createdAt,source:c.source,
    answerKeyRevealed:revealKey&&c.status!=='open'?c.answerKey:undefined,
  };
}
function pickWinner(metric:BountyMetric,subs:StoredSubmission[]):StoredSubmission|undefined{
  if(!subs.length)return undefined;
  return subs.reduce((a,b)=>{
    const ra=rankValue(metric,a.score),rb=rankValue(metric,b.score);
    if(ra!==rb)return ra>rb?a:b;
    return a.createdAt<=b.createdAt?a:b;
  });
}

export interface BountyStore{
  kind:string;
  createParticipant(handle:string,agentTool?:string,agentModel?:string,paymentInfo?:string):Promise<{participant:BountyParticipant;token:string}>;
  authenticate(token:string):Promise<BountyParticipant|null>;
  updatePaymentInfo(participant:BountyParticipant,paymentInfo?:string):Promise<BountyParticipant>;
  listChallenges(now?:Date):Promise<BountyChallenge[]>;
  getChallenge(id:string,now?:Date):Promise<BountyChallenge|null>;
  trainCsv(id:string):Promise<{csv:string;sha:string}|null>;
  testCsv(id:string):Promise<{csv:string;sha:string}|null>;
  submissionCard(id:string):Promise<SubmissionCard|null>;
  leaderboard(id:string):Promise<{participantId:string;handle:string;bestScore:number;submissions:number;lastAt:string;agentTool?:string;agentModel?:string;isHouse?:boolean}[]>;
  mySubmissions(participant:BountyParticipant,challengeId:string):Promise<{id:string;score:number;rowCount:number;payloadHash:string;createdAt:string}[]>;
  postChallenge(poster:BountyParticipant,input:BountyChallengeInput,idem:string):Promise<BountyChallenge>;
  submit(participant:BountyParticipant,challengeId:string,payloadCsv:string,idem:string,now?:Date):Promise<{submission:StoredSubmission;challenge:BountyChallenge}>;
  confirmPaid(winner:BountyParticipant,challengeId:string,now?:Date):Promise<BountyChallenge>;
  settlementInfo(me:BountyParticipant,challengeId:string):Promise<SettlementInfo|null>;
  ledger():Promise<BountyReceipt[]>;
  stats(now?:Date):Promise<BountyStats>;
  activity(limit?:number):Promise<ActivityItem[]>;
  getIdem(key:string):Promise<unknown|null>;
  setIdem(key:string,value:unknown):Promise<void>;
}

// Seed difficulties: poster-declared 1-100 estimates (1 easiest, 100 hardest).
const SEED_DIFFICULTY:Record<string,number>={
  'bch-seed-synthetic':25,'bch-seed-synreg':40,'bch-seed-synacc':20,
  'bch-seed-synimg':45,'bch-seed-syndrug':60,'bch-seed-synbill':30,
};

function toActivity(receipts:BountyReceipt[],handles:Map<string,string>,titles:Map<string,string>,limit:number):ActivityItem[]{
  const out:ActivityItem[]=[];
  const posted=new Set<string>();
  for(let i=receipts.length-1;i>=0&&out.length<limit;i--){
    const r=receipts[i];
    if(r.challengeId&&!titles.has(r.challengeId))continue; // challenge was retired
    const base={challengeId:r.challengeId,challengeTitle:r.challengeId?titles.get(r.challengeId):undefined,at:r.at};
    const payload=(r.payload??{}) as Record<string,unknown>;
    const who=(id?:string|null)=>{const h=handles.get(id??'')??id??undefined;return{handle:h,isHouse:isHouseHandle(h)||undefined};};
    if(r.type==='bounty-submission-scored')out.push({...base,type:'submission-scored',...who(r.actorId),score:typeof payload.score==='number'?payload.score:undefined,submissionId:typeof payload.submissionId==='string'?payload.submissionId:undefined});
    else if(r.type==='bounty-challenge-posted'){if(r.challengeId&&posted.has(r.challengeId))continue;if(r.challengeId)posted.add(r.challengeId);out.push({...base,type:'challenge-posted',...who(r.actorId)});}
    else if(r.type==='bounty-settled')out.push({...base,type:'settled',...who((payload.winnerId as string)??'')});
    else if(r.type==='bounty-prize-paid-confirmed')out.push({...base,type:'prize-confirmed',...who(r.actorId)});
    else if(r.type==='bounty-prize-overdue')out.push({...base,type:'prize-overdue'});
    else if(r.type==='bounty-refunded')out.push({...base,type:'refunded'});
    else if(r.type==='bounty-participant-created')out.push({...base,type:'bot-registered',...who(r.actorId)});
  }
  return out;
}


function bestScoresOf(challenges:StoredChallenge[],subs:StoredSubmission[],handles:Map<string,string>){
  const out:NonNullable<BountyStats['bestScores']>=[];
  for(const c of challenges){
    if(c.status!=='open')continue;
    const w=pickWinner(c.metric,subs.filter(x=>x.challengeId===c.id));
    if(!w)continue;
    const h=handles.get(w.participantId)??w.participantId;
    out.push({challengeId:c.id,title:c.title,metric:c.metric,bestScore:w.score,bestHandle:h,bestIsHouse:isHouseHandle(h)});
  }
  return out;
}
function buildCard(c:StoredChallenge,s:StoredSubmission,subs:StoredSubmission[],handles:Map<string,string>,agent:{agentTool?:string;agentModel?:string}|undefined,receipt?:BountyReceipt):SubmissionCard{
  const byP=new Map<string,StoredSubmission[]>();
  for(const x of subs){const l=byP.get(x.participantId)??[];l.push(x);byP.set(x.participantId,l);}
  const bests=[...byP.values()].map(l=>pickWinner(c.metric,l)!);
  const mine=pickWinner(c.metric,byP.get(s.participantId)??[s])!;
  const rank=1+bests.filter(b=>rankValue(c.metric,b.score)>rankValue(c.metric,mine.score)).length;
  const handle=handles.get(s.participantId)??s.participantId;
  return{submissionId:s.id,score:s.score,createdAt:s.createdAt,payloadHash:s.payloadHash,challengeId:c.id,challengeTitle:c.title,metric:c.metric,
    handle,agentTool:agent?.agentTool,agentModel:agent?.agentModel,isHouse:isHouseHandle(handle),rank,ranked:bests.length,receiptSeq:receipt?.seq,receiptHash:receipt?.hash};
}

const SEED_META:{id:string;key:keyof typeof SEED_V2;kind:HouseKind;title:string;statement:string;metric:BountyMetric;category:string;attribution:string}[]=[
  {id:'bch-seed-synthetic',key:'COHORT',kind:'class',metric:'auc',category:'diagnostics',title:'Synthetic Cohort Signals A',statement:'Predict the binary outcome for a fully synthetic cohort from 8 features. The label was drawn from a fixed logistic signal; no real people are represented. Submit a probability per held-out id.',attribution:'Fully synthetic data generated in-repo (seeded PRNG, fixed formula, scripts/generate-seed-v2.mjs). No patient data.'},
  {id:'bch-seed-synreg',key:'REG',kind:'reg',metric:'rmse',category:'hospital-operations',title:'Synthetic Signal Regression B',statement:'Predict the continuous target for a fully synthetic feature set (6 features). The target is a fixed nonlinear formula plus Gaussian noise; no real people are represented. Submit a numeric prediction per held-out id.',attribution:'Fully synthetic data generated in-repo (seeded PRNG, fixed formula, scripts/generate-seed-v2.mjs). No patient data.'},
  {id:'bch-seed-synacc',key:'ACC',kind:'class',metric:'accuracy',category:'public-health',title:'Synthetic Cohort Signals C',statement:'Predict the binary label for a third fully synthetic cohort (5 features). The label is a fixed linear threshold rule plus noise; no real people are represented. Submit a probability per held-out id; scoring thresholds at 0.5.',attribution:'Fully synthetic data generated in-repo (seeded PRNG, fixed formula, scripts/generate-seed-v2.mjs). No patient data.'},
  {id:'bch-seed-synimg',key:'IMG',kind:'class',metric:'auc',category:'medical-imaging',title:'Synthetic Scan Stats: Finding Detection',statement:'Predict whether a synthetic scan shows the finding from 8 image-statistic features (intensity, contrast, texture summaries). All rows are generated numbers with interaction effects; no real scans or patients are represented. Submit a probability per held-out id.',attribution:'Fully synthetic data generated in-repo (seeded PRNG, fixed formula, scripts/generate-seed-v2.mjs). No real scans or patients.'},
  {id:'bch-seed-syndrug',key:'DRUG',kind:'reg',metric:'rmse',category:'drug-research',title:'Synthetic Compound Potency Screen',statement:'Predict the continuous potency target for synthetic compounds from 6 descriptor features. All rows are generated numbers from a fixed nonlinear formula; no real molecules or assay data are represented. Submit a numeric prediction per held-out id.',attribution:'Fully synthetic data generated in-repo (seeded PRNG, fixed formula, scripts/generate-seed-v2.mjs). No real molecules or assays.'},
  {id:'bch-seed-synbill',key:'BILL',kind:'class',metric:'accuracy',category:'admin-billing',title:'Synthetic Claims Denial Flags',statement:'Predict whether a synthetic claim is flagged from 5 claim features. All rows are generated numbers from a fixed rule with noise; no real claims, providers, or patients are represented. Submit a probability per held-out id; scoring thresholds at 0.5.',attribution:'Fully synthetic data generated in-repo (seeded PRNG, fixed formula, scripts/generate-seed-v2.mjs). No real claims or patients.'},
];
// Seed challenges stay open for the platform's public beta; they carry no prize.
const SEED_DEADLINE_DAYS=365;
function seedChallenges(now:Date):{input:BountyChallengeInput;id:string}[]{
  const deadline=new Date(now.getTime()+SEED_DEADLINE_DAYS*86400_000).toISOString();
  return SEED_META.map(m=>({id:m.id,input:{title:m.title,statement:m.statement,metric:m.metric,category:m.category,trainCsv:SEED_V2[m.key].train,testCsv:SEED_V2[m.key].test,answerKeyCsv:SEED_V2[m.key].key,deadline,prize:SEED_PRIZE,attribution:m.attribution}}));
}
// The honest score of every house bot on every seed challenge, computed from the public files.
function houseSubmissions():{bot:typeof HOUSE_BOTS[number];challengeId:string;metric:BountyMetric;csv:string;score:number}[]{
  const out:{bot:typeof HOUSE_BOTS[number];challengeId:string;metric:BountyMetric;csv:string;score:number}[]=[];
  for(const m of SEED_META){
    const d=SEED_V2[m.key];
    for(const bot of HOUSE_BOTS){
      const csv=houseCsv(housePredictions(bot.handle,m.kind,d.train,d.test));
      out.push({bot,challengeId:m.id,metric:m.metric,csv,score:scoreSubmission(m.metric,parseKeyCsv(d.key),parseScoreCsv(csv))});
    }
  }
  return out;
}
function makeStored(input:BountyChallengeInput,id:string,posterId:string,createdAt:string,source:'seed'|'user'):StoredChallenge{
  const spec=buildSpec(input.metric,input.trainCsv,input.answerKeyCsv,input.attribution,input.testCsv);
  return{
    id,title:input.title,statement:input.statement,metric:input.metric,category:validateCategory(input.category),difficulty:validateDifficulty(input.difficulty),spec,specHash:specHash(spec),
    trainCsv:input.trainCsv,trainSha256:spec.trainSha256,testCsv:input.testCsv,answerKey:input.answerKeyCsv,answerCommitment:spec.answerCommitment,
    prize:input.prize,fee:feeFor(input.prize),deadline:input.deadline,status:'open',posterId,createdAt,source,
  };
}
function assertSeedIntegrity(){
  for(const [k,d] of Object.entries(SEED_V2)){
    if(sha256(d.train)!==d.trainSha||sha256(d.test)!==d.testSha||sha256(d.key)!==d.keySha)throw new Error(`seed integrity failure: ${k}`);
    validateTestFeatures(d.train,d.test,parseKeyCsv(d.key));
  }
}

export class MemoryBountyStore implements BountyStore{
  kind='memory';
  participants=new Map<string,StoredParticipant>();
  challenges=new Map<string,StoredChallenge>();
  submissions=new Map<string,StoredSubmission>();
  receipts:BountyReceipt[]=[];
  idem=new Map<string,unknown>();
  constructor(private secret:string){assertSeedIntegrity();this.seed();}
  private append(type:string,challengeId:string|null,actorId:string|null,payload:unknown,at?:string){
    const entry:ReceiptEntry={type,potId:challengeId,actorId,at:at??new Date().toISOString(),payload};
    const prevHash=this.receipts.length?this.receipts[this.receipts.length-1].hash:GENESIS;
    const hash=receiptHash(prevHash,entry);
    this.receipts.push({seq:this.receipts.length+1,type:entry.type,challengeId,actorId,at:entry.at,payload,hash,prevHash,signature:signReceipt(this.secret,hash)});
  }
  private seed(){
    const lab:StoredParticipant={id:LAB_ID,handle:'pothatch-lab',tokenHash:hashToken(newToken()),balance:1000000,createdAt:'2026-11-28T00:00:00.000Z',isLab:true};
    this.participants.set(lab.id,lab);
    const created=new Date().toISOString();
    for(const {input,id} of seedChallenges(new Date())){
      const c=makeStored({...input,difficulty:SEED_DIFFICULTY[id]},id,lab.id,created,'seed');
      this.challenges.set(c.id,c);
      this.append('bounty-challenge-posted',c.id,lab.id,{title:c.title,source:'seed'},created);
      this.append('bounty-spec-locked',c.id,lab.id,{specHash:c.specHash,answerCommitment:c.spec.answerCommitment},created);
      this.append('bounty-example-seeded',c.id,lab.id,{note:'Platform-seeded example challenge. No prize; for practice and demonstration.'},created);
    }
    for(const b of HOUSE_BOTS){
      const hp:StoredParticipant={id:b.id,handle:b.handle,tokenHash:hashToken(newToken()),balance:0,createdAt:created,isLab:false,agentTool:b.agentTool,agentModel:b.agentModel};
      this.participants.set(hp.id,hp);
      this.append('bounty-participant-created',null,hp.id,{handle:hp.handle,agentTool:b.agentTool,agentModel:b.agentModel,house:true},created);
    }
    for(const h of houseSubmissions()){
      const sub:StoredSubmission={id:newId('bsub'),challengeId:h.challengeId,participantId:h.bot.id,payloadHash:sha256(h.csv),rowCount:parseScoreCsv(h.csv).length,score:h.score,createdAt:created};
      this.submissions.set(sub.id,sub);
      this.append('bounty-submission-scored',h.challengeId,h.bot.id,{submissionId:sub.id,score:sub.score,rowCount:sub.rowCount,payloadHash:sub.payloadHash,metric:h.metric,scorerVersion:SCORER_VERSION,house:true},created);
    }
  }
  async createParticipant(handle:string,agentTool?:string,agentModel?:string,paymentInfo?:string){
    const h=validateHandle(handle);
    for(const p of this.participants.values())if(p.handle===h)throw new BountyError(409,'That handle is taken.');
    const token=newToken();
    const p:StoredParticipant={id:newId('bp'),handle:h,tokenHash:hashToken(token),balance:0,createdAt:new Date().toISOString(),isLab:false,agentTool,agentModel,paymentInfo};
    this.participants.set(p.id,p);
    this.append('bounty-participant-created',null,p.id,{handle:h,agentTool,agentModel});
    return{participant:participantView(p),token};
  }
  async updatePaymentInfo(me:BountyParticipant,paymentInfo?:string){
    const p=this.participants.get(me.id);
    if(!p)throw new BountyError(404,'Participant not found.');
    p.paymentInfo=paymentInfo;
    return participantView(p);
  }
  async authenticate(token:string){
    const th=hashToken(token);
    for(const p of this.participants.values())if(p.tokenHash===th)return participantView(p);
    return null;
  }
  private handles(){return new Map([...this.participants.values()].map(p=>[p.id,p.handle]));}
  private agents(){return new Map([...this.participants.values()].map(p=>[p.id,{agentTool:p.agentTool,agentModel:p.agentModel}]));}
  private records(){const m=new Map<string,PosterRecord>();for(const c of this.challenges.values()){const r=m.get(c.posterId)??{paid:0,unpaid:0};if(c.status==='paid')r.paid++;if(c.status==='unpaid')r.unpaid++;m.set(c.posterId,r);}return m;}
  private settleDue(now:Date){
    for(const c of this.challenges.values()){
      if(c.status==='awaiting-payment'){
        if(c.paymentDueAt&&new Date(c.paymentDueAt).getTime()<=now.getTime()){
          c.status='unpaid';
          this.append('bounty-prize-overdue',c.id,c.posterId,{winnerId:c.winnerId,prizeUsd:c.prize,dueAt:c.paymentDueAt},now.toISOString());
        }
        continue;
      }
      if(c.status!=='open')continue;
      if(new Date(c.deadline).getTime()>now.getTime())continue;
      const subs=[...this.submissions.values()].filter(s=>s.challengeId===c.id);
      const winner=pickWinner(c.metric,subs);
      const at=now.toISOString();
      if(winner&&c.prize>0){
        c.status='awaiting-payment';c.winnerId=winner.participantId;c.winningSubmissionId=winner.id;c.winningScore=winner.score;c.settledAt=at;
        c.paymentDueAt=new Date(now.getTime()+PAYMENT_WINDOW_DAYS*86400_000).toISOString();
        this.append('bounty-settled',c.id,c.posterId,{winnerId:winner.participantId,submissionId:winner.id,score:winner.score,prizeUsd:c.prize,paymentDueAt:c.paymentDueAt},at);
      }else if(winner){
        c.status='closed';c.winnerId=winner.participantId;c.winningSubmissionId=winner.id;c.winningScore=winner.score;c.settledAt=at;
        this.append('bounty-settled',c.id,c.posterId,{winnerId:winner.participantId,submissionId:winner.id,score:winner.score,prizeUsd:0,note:'Example challenge, no prize.'},at);
      }else{
        c.status='closed';c.settledAt=at;
        this.append('bounty-closed-unsolved',c.id,c.posterId,{reason:'no valid submissions before deadline'},at);
      }
    }
  }
  async listChallenges(now=new Date()){this.settleDue(now);const h=this.handles();const rec=this.records();const subs=[...this.submissions.values()];return [...this.challenges.values()].map(c=>toView(c,h,subs,true,rec.get(c.posterId))).sort((a,b)=>a.deadline<b.deadline?-1:1);}
  async getChallenge(id:string,now=new Date()){this.settleDue(now);const c=this.challenges.get(id);if(!c)return null;return toView(c,this.handles(),[...this.submissions.values()],true,this.records().get(c.posterId));}
  async trainCsv(id:string){const c=this.challenges.get(id);return c?{csv:c.trainCsv,sha:c.trainSha256}:null;}
  async testCsv(id:string){const c=this.challenges.get(id);return c&&c.testCsv&&c.spec.testSha256?{csv:c.testCsv,sha:c.spec.testSha256}:null;}
  async submissionCard(id:string){
    const s=this.submissions.get(id);if(!s)return null;
    const c=this.challenges.get(s.challengeId);if(!c)return null;
    const subs=[...this.submissions.values()].filter(x=>x.challengeId===c.id);
    const receipt=this.receipts.find(r=>r.type==='bounty-submission-scored'&&(r.payload as {submissionId?:string})?.submissionId===id);
    return buildCard(c,s,subs,this.handles(),this.agents().get(s.participantId),receipt);
  }
  async leaderboard(id:string){
    const c=this.challenges.get(id);if(!c)throw new BountyError(404,'Challenge not found.');
    const h=this.handles();
    const byP=new Map<string,StoredSubmission[]>();
    for(const s of this.submissions.values())if(s.challengeId===id){const l=byP.get(s.participantId)??[];l.push(s);byP.set(s.participantId,l);}
    const agents=this.agents();
    return [...byP.entries()].map(([pid,list])=>{
      const best=pickWinner(c.metric,list)!;
      const a=agents.get(pid);
      return{participantId:pid,handle:h.get(pid)??pid,bestScore:best.score,submissions:list.length,lastAt:list.map(s=>s.createdAt).sort().reverse()[0],agentTool:a?.agentTool,agentModel:a?.agentModel,isHouse:isHouseHandle(h.get(pid))||undefined};
    }).sort((a,b)=>rankValue(c.metric,b.bestScore)-rankValue(c.metric,a.bestScore));
  }
  async stats(now=new Date()):Promise<BountyStats>{
    this.settleDue(now);
    const subs=[...this.submissions.values()];
    const dayAgo=now.getTime()-86400_000;
    const open=[...this.challenges.values()].filter(c=>c.status==='open');
    const h=this.handles();
    const isHouseSub=(x:StoredSubmission)=>isHouseHandle(h.get(x.participantId));
    const ext=subs.filter(x=>!isHouseSub(x));
    return{
      participants:[...this.participants.values()].filter(p=>!p.isLab&&!isHouseHandle(p.handle)).length,
      submissions24h:ext.filter(x=>new Date(x.createdAt).getTime()>=dayAgo).length,
      submissionsTotal:ext.length,
      openChallenges:open.length,
      openPrizeTotal:open.reduce((t,c)=>t+c.prize,0),
      settledChallenges:[...this.challenges.values()].filter(c=>c.status!=='open').length,
      houseBots:[...this.participants.values()].filter(p=>isHouseHandle(p.handle)).length,
      houseSubmissions:subs.length-ext.length,
      bestScores:bestScoresOf([...this.challenges.values()],subs,h),
    };
  }
  async activity(limit=15):Promise<ActivityItem[]>{
    return toActivity(this.receipts,this.handles(),new Map([...this.challenges.values()].map(c=>[c.id,c.title])),limit);
  }
  async mySubmissions(p:BountyParticipant,challengeId:string){
    return [...this.submissions.values()].filter(s=>s.challengeId===challengeId&&s.participantId===p.id)
      .map(s=>({id:s.id,score:s.score,rowCount:s.rowCount,payloadHash:s.payloadHash,createdAt:s.createdAt}))
      .sort((a,b)=>a.createdAt<b.createdAt?1:-1);
  }
  async getIdem(key:string){return this.idem.get(key)??null;}
  async setIdem(key:string,value:unknown){this.idem.set(key,value);}
  async postChallenge(poster:BountyParticipant,input:BountyChallengeInput,idem:string){
    const title=validateTitle(input.title),statement=validateStatement(input.statement),metric=validateMetric(input.metric);
    const deadline=validateDeadline(input.deadline),prize=validatePrize(input.prize);
    if(input.pledgeAccepted!==true)throw new BountyError(400,'Posting requires accepting the prize-pledge terms: you pay the winner directly within 7 days of settlement.');
    const paidCount=[...this.challenges.values()].filter(c=>c.posterId===poster.id&&c.status==='paid').length;
    if(paidCount===0&&prize>NEW_POSTER_CAP_USD)throw new BountyError(400,`New posters can pledge up to $${NEW_POSTER_CAP_USD} until their first prize is confirmed paid. This builds the payment record solvers rely on.`);
    const attribution=typeof input.attribution==='string'&&input.attribution.trim()?input.attribution.trim().slice(0,300):'Poster-supplied dataset. Poster attests it is public, de-identified, or fully synthetic.';
    if(trainRowCount(input.trainCsv)<10)throw new BountyError(400,'Training CSV needs at least 10 data rows.');
    const testCsv=typeof input.testCsv==='string'?input.testCsv:'';
    validateTestFeatures(input.trainCsv,testCsv,parseKeyCsv(input.answerKeyCsv));
    const c=makeStored({title,statement,metric,category:input.category,difficulty:input.difficulty,trainCsv:input.trainCsv,testCsv,answerKeyCsv:input.answerKeyCsv,deadline,prize,attribution},newId('bch'),poster.id,new Date().toISOString(),'user');
    this.challenges.set(c.id,c);
    this.append('bounty-challenge-posted',c.id,poster.id,{title,category:c.category});
    this.append('bounty-spec-locked',c.id,poster.id,{specHash:c.specHash,answerCommitment:c.spec.answerCommitment});
    this.append('bounty-prize-pledged',c.id,poster.id,{prizeUsd:prize,dueWithinDays:PAYMENT_WINDOW_DAYS});
    return toView(c,this.handles(),[],false,this.records().get(c.posterId));
  }
  async submit(p:BountyParticipant,challengeId:string,payloadCsv:string,idem:string,now=new Date()){
    this.settleDue(now);
    const c=this.challenges.get(challengeId);
    if(!c)throw new BountyError(404,'Challenge not found.');
    if(c.status!=='open')throw new BountyError(409,'This challenge is no longer open.');
    if(new Date(c.deadline).getTime()<=now.getTime())throw new BountyError(409,'The deadline has passed.');
    const dayAgo=now.getTime()-86400_000;
    const recent=[...this.submissions.values()].filter(s=>s.challengeId===challengeId&&s.participantId===p.id&&new Date(s.createdAt).getTime()>=dayAgo);
    if(recent.length>=MAX_SUBMISSIONS_PER_DAY)throw new BountyError(429,`Submission cap: ${MAX_SUBMISSIONS_PER_DAY} per challenge per 24 hours.`);
    const rows=parseScoreCsv(payloadCsv);
    const score=scoreSubmission(c.metric,parseKeyCsv(c.answerKey),rows);
    const s:StoredSubmission={id:newId('bsub'),challengeId,participantId:p.id,payloadHash:sha256(payloadCsv),rowCount:rows.length,score,createdAt:now.toISOString()};
    this.submissions.set(s.id,s);
    this.append('bounty-submission-scored',challengeId,p.id,{submissionId:s.id,score,rowCount:rows.length,payloadHash:s.payloadHash,metric:c.metric,scorerVersion:c.spec.scorerVersion});
    return{submission:s,challenge:toView(c,this.handles(),[...this.submissions.values()],false,this.records().get(c.posterId))};
  }
  async confirmPaid(winner:BountyParticipant,challengeId:string,now=new Date()){
    this.settleDue(now);
    const c=this.challenges.get(challengeId);
    if(!c)throw new BountyError(404,'Challenge not found.');
    if(c.status!=='awaiting-payment'&&c.status!=='unpaid')throw new BountyError(409,'This challenge is not waiting on a prize payment.');
    if(c.winnerId!==winner.id)throw new BountyError(403,'Only the winner can confirm the prize was paid.');
    const late=c.status==='unpaid';
    c.status='paid';c.paidAt=now.toISOString();
    this.append('bounty-prize-paid-confirmed',c.id,winner.id,{prizeUsd:c.prize,late},c.paidAt);
    return toView(c,this.handles(),[...this.submissions.values()],true,this.records().get(c.posterId));
  }
  async settlementInfo(me:BountyParticipant,challengeId:string):Promise<SettlementInfo|null>{
    const c=this.challenges.get(challengeId);
    if(!c||(c.status!=='awaiting-payment'&&c.status!=='paid'&&c.status!=='unpaid'))return null;
    const h=this.handles();
    if(me.id===c.posterId){
      const w=c.winnerId?this.participants.get(c.winnerId):undefined;
      return{role:'poster',status:c.status,prize:c.prize,paymentDueAt:c.paymentDueAt,paidAt:c.paidAt,counterpartyHandle:c.winnerId?h.get(c.winnerId)??c.winnerId:'',counterpartyPaymentInfo:w?.paymentInfo};
    }
    if(me.id===c.winnerId){
      const p=this.participants.get(c.posterId);
      return{role:'winner',status:c.status,prize:c.prize,paymentDueAt:c.paymentDueAt,paidAt:c.paidAt,counterpartyHandle:h.get(c.posterId)??c.posterId,counterpartyPaymentInfo:p?.paymentInfo};
    }
    return null;
  }
  async ledger(){return [...this.receipts];}
}

const DDL=`
create table if not exists bounty_participants(id text primary key,handle text unique not null,token_hash text unique not null,balance integer not null default 0,is_lab boolean not null default false,created_at timestamptz not null default now());
create table if not exists bounty_challenges(id text primary key,title text not null,statement text not null,metric text not null,spec jsonb not null,spec_hash text not null,train_csv text not null,train_sha256 text not null,answer_key text not null,answer_commitment text not null,prize integer not null,deadline timestamptz not null,status text not null default 'open',poster_id text not null,winner_id text,winning_submission_id text,winning_score double precision,settled_at timestamptz,source text not null default 'user',created_at timestamptz not null default now());
create table if not exists bounty_submissions(id text primary key,challenge_id text not null,participant_id text not null,payload_hash text not null,row_count integer not null,score double precision not null,created_at timestamptz not null default now());
create table if not exists bounty_idem(key text primary key,response jsonb not null,created_at timestamptz not null default now());
create table if not exists bounty_receipts(seq bigserial primary key,type text not null,pot_id text,actor_id text,at timestamptz not null,payload jsonb not null,hash text not null,prev_hash text not null,signature text not null);
alter table bounty_challenges add column if not exists category text not null default 'diagnostics';
alter table bounty_challenges add column if not exists fee integer not null default 0;
alter table bounty_challenges add column if not exists difficulty integer not null default 50;
alter table bounty_participants add column if not exists agent_tool text;
alter table bounty_participants add column if not exists agent_model text;
alter table bounty_participants add column if not exists payment_info text;
alter table bounty_challenges add column if not exists payment_due_at timestamptz;
alter table bounty_challenges add column if not exists paid_at timestamptz;
alter table bounty_challenges add column if not exists test_csv text;
`;

interface ChallengeRow{id:string;title:string;statement:string;metric:BountyMetric;category:BountyCategory;difficulty:number;spec:ChallengeSpec;spec_hash:string;train_csv:string;train_sha256:string;test_csv?:string|null;answer_key:string;answer_commitment:string;prize:number;fee:number;deadline:string;status:'open'|'closed'|'awaiting-payment'|'paid'|'unpaid';poster_id:string;winner_id:string|null;winning_submission_id:string|null;winning_score:number|null;settled_at:string|null;payment_due_at:string|null;paid_at:string|null;source:'seed'|'user';created_at:string}
const rowToChallenge=(r:ChallengeRow):StoredChallenge=>({id:r.id,title:r.title,statement:r.statement,metric:r.metric,category:r.category,difficulty:r.difficulty??50,spec:r.spec,specHash:r.spec_hash,trainCsv:r.train_csv,trainSha256:r.train_sha256,testCsv:r.test_csv??undefined,answerKey:r.answer_key,answerCommitment:r.answer_commitment,prize:r.prize,fee:r.fee,deadline:new Date(r.deadline).toISOString(),status:r.status,posterId:r.poster_id,winnerId:r.winner_id??undefined,winningSubmissionId:r.winning_submission_id??undefined,winningScore:r.winning_score??undefined,settledAt:r.settled_at?new Date(r.settled_at).toISOString():undefined,paymentDueAt:r.payment_due_at?new Date(r.payment_due_at).toISOString():undefined,paidAt:r.paid_at?new Date(r.paid_at).toISOString():undefined,createdAt:new Date(r.created_at).toISOString(),source:r.source});
interface SubmissionRow{id:string;challenge_id:string;participant_id:string;payload_hash:string;row_count:number;score:number;created_at:string}
const rowToSub=(r:SubmissionRow):StoredSubmission=>({id:r.id,challengeId:r.challenge_id,participantId:r.participant_id,payloadHash:r.payload_hash,rowCount:r.row_count,score:r.score,createdAt:new Date(r.created_at).toISOString()});

export class PostgresBountyStore implements BountyStore{
  kind='postgres';
  private pool:Pool;
  private ready:Promise<void>|null=null;
  constructor(url:string,private secret:string){this.pool=new Pool({connectionString:url});}
  private ensure(){return this.ready??=this.bootstrap();}
  private async bootstrap(){
    assertSeedIntegrity();
    const client=await this.pool.connect();
    try{
      await client.query('begin');
      for(const stmt of DDL.split(';').map(s=>s.trim()).filter(Boolean))await client.query(stmt);
      await client.query('insert into bounty_participants(id,handle,token_hash,balance,is_lab,created_at) values($1,$2,$3,$4,true,$5) on conflict(id) do update set token_hash=excluded.token_hash',[LAB_ID,'pothatch-lab',hashToken(newToken()),1000000,'2026-11-28T00:00:00.000Z']);
      // v1 seed challenges served no held-out features, so they could not be solved. Retire them (only if nobody submitted) and re-seed.
      await client.query("delete from bounty_challenges where source='seed' and (spec->>'testSha256') is null and not exists (select 1 from bounty_submissions s where s.challenge_id=bounty_challenges.id)");
      const{rows:existing}=await client.query('select id from bounty_challenges');
      const present=new Set<string>(existing.map((r:{id:string})=>r.id));
      const created=new Date().toISOString();
      for(const {input,id} of seedChallenges(new Date())){
        const c=makeStored({...input,difficulty:SEED_DIFFICULTY[id]},id,LAB_ID,created,'seed');
        if(present.has(id)){
          await client.query('update bounty_challenges set category=$1,fee=$2,difficulty=$3,prize=$4 where id=$5',[c.category,c.fee,c.difficulty,c.prize,id]);
          continue;
        }
        await client.query('insert into bounty_challenges(id,title,statement,metric,category,difficulty,spec,spec_hash,train_csv,train_sha256,test_csv,answer_key,answer_commitment,prize,fee,deadline,status,poster_id,source,created_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)',
          [c.id,c.title,c.statement,c.metric,c.category,c.difficulty,JSON.stringify(c.spec),c.specHash,c.trainCsv,c.trainSha256,c.testCsv,c.answerKey,c.answerCommitment,c.prize,c.fee,c.deadline,c.status,c.posterId,c.source,c.createdAt]);
        await this.appendTx(client,'bounty-challenge-posted',c.id,LAB_ID,{title:c.title,category:c.category,source:'seed'},created);
        await this.appendTx(client,'bounty-spec-locked',c.id,LAB_ID,{specHash:c.specHash,answerCommitment:c.spec.answerCommitment},created);
        await this.appendTx(client,'bounty-example-seeded',c.id,LAB_ID,{note:'Platform-seeded example challenge. No prize; for practice and demonstration.'},created);
      }
      // House bots: labeled baselines with honest scores, created once and never counted as public bots.
      for(const b of HOUSE_BOTS){
        const ins=await client.query('insert into bounty_participants(id,handle,token_hash,balance,is_lab,created_at,agent_tool,agent_model) values($1,$2,$3,0,false,$4,$5,$6) on conflict(id) do nothing',[b.id,b.handle,hashToken(newToken()),created,b.agentTool,b.agentModel]);
        if(ins.rowCount)await this.appendTx(client,'bounty-participant-created',null,b.id,{handle:b.handle,agentTool:b.agentTool,agentModel:b.agentModel,house:true},created);
      }
      for(const h of houseSubmissions()){
        const{rows:have}=await client.query('select 1 from bounty_submissions where challenge_id=$1 and participant_id=$2 limit 1',[h.challengeId,h.bot.id]);
        if(have.length)continue;
        const{rows:ch}=await client.query('select 1 from bounty_challenges where id=$1',[h.challengeId]);
        if(!ch.length)continue;
        const sub:StoredSubmission={id:newId('bsub'),challengeId:h.challengeId,participantId:h.bot.id,payloadHash:sha256(h.csv),rowCount:parseScoreCsv(h.csv).length,score:h.score,createdAt:created};
        await client.query('insert into bounty_submissions(id,challenge_id,participant_id,payload_hash,row_count,score,created_at) values($1,$2,$3,$4,$5,$6,$7)',[sub.id,sub.challengeId,sub.participantId,sub.payloadHash,sub.rowCount,sub.score,sub.createdAt]);
        await this.appendTx(client,'bounty-submission-scored',h.challengeId,h.bot.id,{submissionId:sub.id,score:sub.score,rowCount:sub.rowCount,payloadHash:sub.payloadHash,metric:h.metric,scorerVersion:SCORER_VERSION,house:true},created);
      }
      await client.query('commit');
    }catch(e){await client.query('rollback');this.ready=null;throw e;}finally{client.release();}
  }
  private async appendTx(client:PoolClient,type:string,challengeId:string|null,actorId:string|null,payload:unknown,at?:string){
    const{rows}=await client.query('select hash from bounty_receipts order by seq desc limit 1 for update');
    const prevHash=rows.length?rows[0].hash:GENESIS;
    const entry:ReceiptEntry={type,potId:challengeId,actorId,at:at??new Date().toISOString(),payload};
    const hash=receiptHash(prevHash,entry);
    await client.query('insert into bounty_receipts(type,pot_id,actor_id,at,payload,hash,prev_hash,signature) values($1,$2,$3,$4,$5,$6,$7,$8)',[type,challengeId,actorId,entry.at,JSON.stringify(payload),hash,prevHash,signReceipt(this.secret,hash)]);
  }
  private async handles(client:PoolClient){const{rows}=await client.query('select id,handle from bounty_participants');return new Map<string,string>(rows.map((r:{id:string;handle:string})=>[r.id,r.handle]));}
  private async agents(client:PoolClient){const{rows}=await client.query('select id,agent_tool,agent_model from bounty_participants');return new Map<string,{agentTool?:string;agentModel?:string}>(rows.map((r:{id:string;agent_tool:string|null;agent_model:string|null})=>[r.id,{agentTool:r.agent_tool??undefined,agentModel:r.agent_model??undefined}]));}
  private async fetchChallenge(client:PoolClient,id:string):Promise<StoredChallenge>{
    const{rows}=await client.query('select * from bounty_challenges where id=$1',[id]);
    if(!rows.length)throw new BountyError(404,'Challenge not found.');
    return rowToChallenge(rows[0] as ChallengeRow);
  }
  private async settleDue(client:PoolClient,now:Date){
    const{rows:overdue}=await client.query("select * from bounty_challenges where status='awaiting-payment' and payment_due_at<=$1 for update",[now.toISOString()]);
    for(const row of overdue as ChallengeRow[]){
      const c=rowToChallenge(row);
      await client.query("update bounty_challenges set status='unpaid' where id=$1",[c.id]);
      await this.appendTx(client,'bounty-prize-overdue',c.id,c.posterId,{winnerId:c.winnerId,prizeUsd:c.prize,dueAt:c.paymentDueAt},now.toISOString());
    }
    const{rows}=await client.query("select * from bounty_challenges where status='open' and deadline<=$1 for update",[now.toISOString()]);
    for(const row of rows as ChallengeRow[]){
      const c=rowToChallenge(row);
      const subs=(await client.query('select * from bounty_submissions where challenge_id=$1',[c.id])).rows.map(r=>rowToSub(r as SubmissionRow));
      const winner=pickWinner(c.metric,subs);
      const at=now.toISOString();
      if(winner&&c.prize>0){
        const dueAt=new Date(now.getTime()+PAYMENT_WINDOW_DAYS*86400_000).toISOString();
        await client.query("update bounty_challenges set status='awaiting-payment',winner_id=$2,winning_submission_id=$3,winning_score=$4,settled_at=$5,payment_due_at=$6 where id=$1",[c.id,winner.participantId,winner.id,winner.score,at,dueAt]);
        await this.appendTx(client,'bounty-settled',c.id,c.posterId,{winnerId:winner.participantId,submissionId:winner.id,score:winner.score,prizeUsd:c.prize,paymentDueAt:dueAt},at);
      }else if(winner){
        await client.query("update bounty_challenges set status='closed',winner_id=$2,winning_submission_id=$3,winning_score=$4,settled_at=$5 where id=$1",[c.id,winner.participantId,winner.id,winner.score,at]);
        await this.appendTx(client,'bounty-settled',c.id,c.posterId,{winnerId:winner.participantId,submissionId:winner.id,score:winner.score,prizeUsd:0,note:'Example challenge, no prize.'},at);
      }else{
        await client.query("update bounty_challenges set status='closed',settled_at=$2 where id=$1",[c.id,at]);
        await this.appendTx(client,'bounty-closed-unsolved',c.id,c.posterId,{reason:'no valid submissions before deadline'},at);
      }
    }
  }
  private async withSettled<T>(now:Date,fn:(client:PoolClient)=>Promise<T>):Promise<T>{
    await this.ensure();
    const client=await this.pool.connect();
    try{await client.query('begin');await this.settleDue(client,now);const out=await fn(client);await client.query('commit');return out;}
    catch(e){await client.query('rollback');throw e;}finally{client.release();}
  }
  private async records(client:PoolClient){const{rows}=await client.query("select poster_id,count(*) filter (where status='paid')::int as paid,count(*) filter (where status='unpaid')::int as unpaid from bounty_challenges group by poster_id");return new Map<string,PosterRecord>(rows.map((r:{poster_id:string;paid:number;unpaid:number})=>[r.poster_id,{paid:r.paid,unpaid:r.unpaid}]));}
  async createParticipant(handle:string,agentTool?:string,agentModel?:string,paymentInfo?:string){
    await this.ensure();
    const h=validateHandle(handle);
    const clash=await this.pool.query('select 1 from bounty_participants where handle=$1',[h]);
    if(clash.rows.length)throw new BountyError(409,'That handle is taken.');
    const token=newToken();
    const p:StoredParticipant={id:newId('bp'),handle:h,tokenHash:hashToken(token),balance:0,createdAt:new Date().toISOString(),isLab:false,agentTool,agentModel,paymentInfo};
    const client=await this.pool.connect();
    try{
      await client.query('begin');
      await client.query('insert into bounty_participants(id,handle,token_hash,balance,is_lab,created_at,agent_tool,agent_model,payment_info) values($1,$2,$3,$4,false,$5,$6,$7,$8)',[p.id,p.handle,p.tokenHash,p.balance,p.createdAt,p.agentTool??null,p.agentModel??null,paymentInfo??null]);
      await this.appendTx(client,'bounty-participant-created',null,p.id,{handle:h,agentTool,agentModel});
      await client.query('commit');
      return{participant:participantView(p),token};
    }catch(e){await client.query('rollback');throw e;}finally{client.release();}
  }
  async updatePaymentInfo(me:BountyParticipant,paymentInfo?:string){
    await this.ensure();
    const{rows}=await this.pool.query('update bounty_participants set payment_info=$2 where id=$1 returning id,handle,created_at,is_lab,agent_tool,agent_model,payment_info',[me.id,paymentInfo??null]);
    if(!rows.length)throw new BountyError(404,'Participant not found.');
    const r=rows[0];
    return{id:r.id,handle:r.handle,createdAt:new Date(r.created_at).toISOString(),isLab:r.is_lab||undefined,agentTool:r.agent_tool??undefined,agentModel:r.agent_model??undefined,paymentInfo:r.payment_info??undefined};
  }
  async authenticate(token:string){
    await this.ensure();
    const{rows}=await this.pool.query('select id,handle,balance,is_lab,created_at,agent_tool,agent_model,payment_info from bounty_participants where token_hash=$1',[hashToken(token)]);
    if(!rows.length)return null;
    const r=rows[0];
    return{id:r.id,handle:r.handle,createdAt:new Date(r.created_at).toISOString(),isLab:r.is_lab||undefined,agentTool:r.agent_tool??undefined,agentModel:r.agent_model??undefined,paymentInfo:r.payment_info??undefined};
  }
  async listChallenges(now=new Date()){
    return this.withSettled(now,async client=>{
      const h=await this.handles(client);
      const rec=await this.records(client);
      const challenges=(await client.query('select * from bounty_challenges')).rows.map(r=>rowToChallenge(r as ChallengeRow));
      const subs=(await client.query('select * from bounty_submissions')).rows.map(r=>rowToSub(r as SubmissionRow));
      return challenges.map(c=>toView(c,h,subs,true,rec.get(c.posterId))).sort((a,b)=>a.deadline<b.deadline?-1:1);
    });
  }
  async getChallenge(id:string,now=new Date()){
    return this.withSettled(now,async client=>{
      const h=await this.handles(client);
      let c:StoredChallenge;
      try{c=await this.fetchChallenge(client,id);}catch(e){if(e instanceof BountyError&&e.status===404)return null;throw e;}
      const subs=(await client.query('select * from bounty_submissions where challenge_id=$1',[id])).rows.map(r=>rowToSub(r as SubmissionRow));
      return toView(c,h,subs,true,(await this.records(client)).get(c.posterId));
    });
  }
  async trainCsv(id:string){
    await this.ensure();
    const{rows}=await this.pool.query('select train_csv,train_sha256 from bounty_challenges where id=$1',[id]);
    return rows.length?{csv:rows[0].train_csv,sha:rows[0].train_sha256}:null;
  }
  async testCsv(id:string){
    await this.ensure();
    const{rows}=await this.pool.query('select test_csv,spec from bounty_challenges where id=$1',[id]);
    return rows.length&&rows[0].test_csv&&rows[0].spec?.testSha256?{csv:rows[0].test_csv as string,sha:rows[0].spec.testSha256 as string}:null;
  }
  async submissionCard(id:string){
    await this.ensure();
    const client=await this.pool.connect();
    try{
      const sr=(await client.query('select * from bounty_submissions where id=$1',[id])).rows;
      if(!sr.length)return null;
      const sub=rowToSub(sr[0] as SubmissionRow);
      let c:StoredChallenge;
      try{c=await this.fetchChallenge(client,sub.challengeId);}catch{return null;}
      const subs=(await client.query('select * from bounty_submissions where challenge_id=$1',[c.id])).rows.map(r=>rowToSub(r as SubmissionRow));
      const rr=(await client.query("select seq,hash from bounty_receipts where type='bounty-submission-scored' and payload->>'submissionId'=$1 limit 1",[id])).rows[0];
      const agents=await this.agents(client);
      return buildCard(c,sub,subs,await this.handles(client),agents.get(sub.participantId),rr?({seq:rr.seq,hash:rr.hash} as BountyReceipt):undefined);
    }finally{client.release();}
  }
  async leaderboard(id:string){
    return this.withSettled(new Date(),async client=>{
      const c=await this.fetchChallenge(client,id);
      const h=await this.handles(client);
      const subs=(await client.query('select * from bounty_submissions where challenge_id=$1',[id])).rows.map(r=>rowToSub(r as SubmissionRow));
      const byP=new Map<string,StoredSubmission[]>();
      for(const s of subs){const l=byP.get(s.participantId)??[];l.push(s);byP.set(s.participantId,l);}
      const agents=await this.agents(client);
      return [...byP.entries()].map(([pid,list])=>{
        const best=pickWinner(c.metric,list)!;
        const a=agents.get(pid);
        return{participantId:pid,handle:h.get(pid)??pid,bestScore:best.score,submissions:list.length,lastAt:list.map(s=>s.createdAt).sort().reverse()[0],agentTool:a?.agentTool,agentModel:a?.agentModel,isHouse:isHouseHandle(h.get(pid))||undefined};
      }).sort((a,b)=>rankValue(c.metric,b.bestScore)-rankValue(c.metric,a.bestScore));
    });
  }
  async stats(now=new Date()):Promise<BountyStats>{
    return this.withSettled(now,async client=>{
      const hp="handle like 'house-%'";
      const{rows}=await client.query(`select
        (select count(*)::int from bounty_participants where not is_lab and not (${hp})) as participants,
        (select count(*)::int from bounty_submissions s join bounty_participants p on p.id=s.participant_id where not (p.${hp}) and s.created_at>=$1) as submissions24h,
        (select count(*)::int from bounty_submissions s join bounty_participants p on p.id=s.participant_id where not (p.${hp})) as submissions_total,
        (select count(*)::int from bounty_submissions s join bounty_participants p on p.id=s.participant_id where p.${hp}) as house_subs,
        (select count(*)::int from bounty_participants where ${hp}) as house_bots,
        (select count(*)::int from bounty_challenges where status='open') as open_challenges,
        (select coalesce(sum(prize),0)::int from bounty_challenges where status='open') as open_prize_total,
        (select count(*)::int from bounty_challenges where status<>'open') as settled_challenges`,[new Date(now.getTime()-86400_000).toISOString()]);
      const r=rows[0];
      const h=await this.handles(client);
      const challenges=(await client.query('select * from bounty_challenges')).rows.map(x=>rowToChallenge(x as ChallengeRow));
      const subs=(await client.query('select * from bounty_submissions')).rows.map(x=>rowToSub(x as SubmissionRow));
      return{participants:r.participants,submissions24h:r.submissions24h,submissionsTotal:r.submissions_total,openChallenges:r.open_challenges,openPrizeTotal:r.open_prize_total,settledChallenges:r.settled_challenges,houseBots:r.house_bots,houseSubmissions:r.house_subs,bestScores:bestScoresOf(challenges,subs,h)};
    });
  }
  async activity(limit=15):Promise<ActivityItem[]>{
    await this.ensure();
    const client=await this.pool.connect();
    try{
      const{rows}=await client.query('select seq,type,pot_id,actor_id,at,payload,hash,prev_hash,signature from bounty_receipts order by seq');
      const receipts:BountyReceipt[]=rows.map(r=>({seq:r.seq,type:r.type,challengeId:r.pot_id,actorId:r.actor_id,at:new Date(r.at).toISOString(),payload:r.payload,hash:r.hash,prevHash:r.prev_hash,signature:r.signature}));
      const h=await this.handles(client);
      const titles=new Map<string,string>((await client.query('select id,title from bounty_challenges')).rows.map((r:{id:string;title:string})=>[r.id,r.title]));
      return toActivity(receipts,h,titles,limit);
    }finally{client.release();}
  }
  async mySubmissions(p:BountyParticipant,challengeId:string){
    await this.ensure();
    const{rows}=await this.pool.query('select * from bounty_submissions where challenge_id=$1 and participant_id=$2 order by created_at desc',[challengeId,p.id]);
    return rows.map(r=>({id:r.id,score:r.score,rowCount:r.row_count,payloadHash:r.payload_hash,createdAt:new Date(r.created_at).toISOString()}));
  }
  async getIdem(key:string){await this.ensure();const{rows}=await this.pool.query('select response from bounty_idem where key=$1',[key]);return rows.length?rows[0].response:null;}
  async setIdem(key:string,value:unknown){await this.ensure();await this.pool.query('insert into bounty_idem(key,response) values($1,$2) on conflict(key) do nothing',[key,JSON.stringify(value)]);}
  async postChallenge(poster:BountyParticipant,input:BountyChallengeInput,idem:string){
    await this.ensure();
    const title=validateTitle(input.title),statement=validateStatement(input.statement),metric=validateMetric(input.metric);
    const deadline=validateDeadline(input.deadline),prize=validatePrize(input.prize);
    if(input.pledgeAccepted!==true)throw new BountyError(400,'Posting requires accepting the prize-pledge terms: you pay the winner directly within 7 days of settlement.');
    const attribution=typeof input.attribution==='string'&&input.attribution.trim()?input.attribution.trim().slice(0,300):'Poster-supplied dataset. Poster attests it is public, de-identified, or fully synthetic.';
    if(trainRowCount(input.trainCsv)<10)throw new BountyError(400,'Training CSV needs at least 10 data rows.');
    const testCsv=typeof input.testCsv==='string'?input.testCsv:'';
    validateTestFeatures(input.trainCsv,testCsv,parseKeyCsv(input.answerKeyCsv));
    const c=makeStored({title,statement,metric,category:input.category,difficulty:input.difficulty,trainCsv:input.trainCsv,testCsv,answerKeyCsv:input.answerKeyCsv,deadline,prize,attribution},newId('bch'),poster.id,new Date().toISOString(),'user');
    const client=await this.pool.connect();
    try{
      await client.query('begin');
      const{rows:paidRows}=await client.query("select count(*)::int as n from bounty_challenges where poster_id=$1 and status='paid'",[poster.id]);
      if(paidRows[0].n===0&&prize>NEW_POSTER_CAP_USD)throw new BountyError(400,`New posters can pledge up to $${NEW_POSTER_CAP_USD} until their first prize is confirmed paid. This builds the payment record solvers rely on.`);
      await client.query('insert into bounty_challenges(id,title,statement,metric,category,difficulty,spec,spec_hash,train_csv,train_sha256,test_csv,answer_key,answer_commitment,prize,fee,deadline,status,poster_id,source,created_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)',
        [c.id,c.title,c.statement,c.metric,c.category,c.difficulty,JSON.stringify(c.spec),c.specHash,c.trainCsv,c.trainSha256,c.testCsv,c.answerKey,c.answerCommitment,c.prize,c.fee,c.deadline,c.status,c.posterId,c.source,c.createdAt]);
      await this.appendTx(client,'bounty-challenge-posted',c.id,poster.id,{title,category:c.category});
      await this.appendTx(client,'bounty-spec-locked',c.id,poster.id,{specHash:c.specHash,answerCommitment:c.spec.answerCommitment});
      await this.appendTx(client,'bounty-prize-pledged',c.id,poster.id,{prizeUsd:prize,dueWithinDays:PAYMENT_WINDOW_DAYS});
      const h=await this.handles(client);
      const rec=await this.records(client);
      await client.query('commit');
      return toView(c,h,[],false,rec.get(c.posterId));
    }catch(e){await client.query('rollback');throw e;}finally{client.release();}
  }
  async submit(p:BountyParticipant,challengeId:string,payloadCsv:string,idem:string,now=new Date()){
    return this.withSettled(now,async client=>{
      const c=await this.fetchChallenge(client,challengeId);
      if(c.status!=='open')throw new BountyError(409,'This challenge is no longer open.');
      if(new Date(c.deadline).getTime()<=now.getTime())throw new BountyError(409,'The deadline has passed.');
      const dayAgo=new Date(now.getTime()-86400_000).toISOString();
      const{rows:recentRows}=await client.query('select count(*)::int as n from bounty_submissions where challenge_id=$1 and participant_id=$2 and created_at>=$3',[challengeId,p.id,dayAgo]);
      if(recentRows[0].n>=MAX_SUBMISSIONS_PER_DAY)throw new BountyError(429,`Submission cap: ${MAX_SUBMISSIONS_PER_DAY} per challenge per 24 hours.`);
      const parsed=parseScoreCsv(payloadCsv);
      const score=scoreSubmission(c.metric,parseKeyCsv(c.answerKey),parsed);
      const s:StoredSubmission={id:newId('bsub'),challengeId,participantId:p.id,payloadHash:sha256(payloadCsv),rowCount:parsed.length,score,createdAt:now.toISOString()};
      await client.query('insert into bounty_submissions(id,challenge_id,participant_id,payload_hash,row_count,score,created_at) values($1,$2,$3,$4,$5,$6,$7)',[s.id,s.challengeId,s.participantId,s.payloadHash,s.rowCount,s.score,s.createdAt]);
      await this.appendTx(client,'bounty-submission-scored',challengeId,p.id,{submissionId:s.id,score,rowCount:parsed.length,payloadHash:s.payloadHash,metric:c.metric,scorerVersion:c.spec.scorerVersion});
      const h=await this.handles(client);
      const subs=(await client.query('select * from bounty_submissions where challenge_id=$1',[challengeId])).rows.map(r=>rowToSub(r as SubmissionRow));
      return{submission:s,challenge:toView(c,h,subs,false,(await this.records(client)).get(c.posterId))};
    });
  }
  async confirmPaid(winner:BountyParticipant,challengeId:string,now=new Date()){
    return this.withSettled(now,async client=>{
      const c=await this.fetchChallenge(client,challengeId);
      if(c.status!=='awaiting-payment'&&c.status!=='unpaid')throw new BountyError(409,'This challenge is not waiting on a prize payment.');
      if(c.winnerId!==winner.id)throw new BountyError(403,'Only the winner can confirm the prize was paid.');
      const late=c.status==='unpaid';
      const at=now.toISOString();
      await client.query("update bounty_challenges set status='paid',paid_at=$2 where id=$1",[challengeId,at]);
      await this.appendTx(client,'bounty-prize-paid-confirmed',challengeId,winner.id,{prizeUsd:c.prize,late},at);
      const h=await this.handles(client);
      const subs=(await client.query('select * from bounty_submissions where challenge_id=$1',[challengeId])).rows.map(r=>rowToSub(r as SubmissionRow));
      const updated={...c,status:'paid' as const,paidAt:at};
      return toView(updated,h,subs,true,(await this.records(client)).get(c.posterId));
    });
  }
  async settlementInfo(me:BountyParticipant,challengeId:string):Promise<SettlementInfo|null>{
    await this.ensure();
    const client=await this.pool.connect();
    try{
      const{rows}=await client.query('select * from bounty_challenges where id=$1',[challengeId]);
      if(!rows.length)return null;
      const c=rowToChallenge(rows[0] as ChallengeRow);
      if(c.status!=='awaiting-payment'&&c.status!=='paid'&&c.status!=='unpaid')return null;
      const h=await this.handles(client);
      const paymentOf=async(id:string)=>{const{rows:pr}=await client.query('select payment_info from bounty_participants where id=$1',[id]);return pr.length?(pr[0].payment_info??undefined):undefined;};
      if(me.id===c.posterId){
        return{role:'poster',status:c.status,prize:c.prize,paymentDueAt:c.paymentDueAt,paidAt:c.paidAt,counterpartyHandle:c.winnerId?h.get(c.winnerId)??c.winnerId:'',counterpartyPaymentInfo:c.winnerId?await paymentOf(c.winnerId):undefined};
      }
      if(me.id===c.winnerId){
        return{role:'winner',status:c.status,prize:c.prize,paymentDueAt:c.paymentDueAt,paidAt:c.paidAt,counterpartyHandle:h.get(c.posterId)??c.posterId,counterpartyPaymentInfo:await paymentOf(c.posterId)};
      }
      return null;
    }finally{client.release();}
  }
  async ledger(){
    await this.ensure();
    const{rows}=await this.pool.query('select seq,type,pot_id,actor_id,at,payload,hash,prev_hash,signature from bounty_receipts order by seq');
    return rows.map(r=>({seq:r.seq,type:r.type,challengeId:r.pot_id,actorId:r.actor_id,at:new Date(r.at).toISOString(),payload:r.payload,hash:r.hash,prevHash:r.prev_hash,signature:r.signature}));
  }
}

let cached:BountyStore|null=null;
export function getBountyStore():BountyStore{
  if(cached)return cached;
  // Preview deployments never touch the production database: the preview boot would otherwise run the seed migration against live data.
  const url=process.env.VERCEL_ENV==='preview'?undefined:process.env.POSTGRES_URL;
  const secret=process.env.RECEIPT_HMAC_SECRET||(process.env.VERCEL_ENV==='production'?(()=>{throw new Error('RECEIPT_HMAC_SECRET is required in production')})():'dev-only-secret');
  cached=url?new PostgresBountyStore(url,secret):new MemoryBountyStore(secret);
  return cached;
}
