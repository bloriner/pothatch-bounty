import {AssignmentInput,Identity,Invite,LedgerVerification,Pot,PotInput,PotView,Receipt,ReviewDecision,Role,SandboxRun} from '../shared/types.js';
import {Store,toView} from './store.js';
import {GateError,assertReview,canEditDraft,canSubmit,completeness,replicationBlock,replicationTally,replicationTierDecision} from '../shared/gates.js';
import {GENESIS,ReceiptEntry,hashToken,newId,newToken,receiptHash,signReceipt} from './receipts.js';
import {FIXTURE_IDENTITIES,FIXTURE_POTS} from './fixtures.js';
import {checkConfirmation,simulate,validateSeed} from './sandbox.js';

export class MemoryStore implements Store{
  kind='memory';
  identities=new Map<string,Identity>();
  tokens=new Map<string,string>();
  pots=new Map<string,Pot>();
  receipts:Receipt[]=[];
  idem=new Map<string,{status:number;body:unknown}>();
  runs=new Map<string,SandboxRun[]>();
  invites=new Map<string,Invite>();
  constructor(private secret:string){this.seed();}
  private append(type:string,potId:string|null,actorId:string|null,payload:unknown,at?:string){
    const entry:ReceiptEntry={type,potId,actorId,at:at??new Date().toISOString(),payload};
    const prevHash=this.receipts.length?this.receipts[this.receipts.length-1].hash:GENESIS;
    const hash=receiptHash(prevHash,entry);
    this.receipts.push({seq:this.receipts.length+1,...entry,hash,prevHash,signature:signReceipt(this.secret,hash)});
  }
  private seed(){
    const ids=new Map<string,string>();
    for(const f of FIXTURE_IDENTITIES){const id='idfx-'+f.handle;ids.set(f.handle,id);this.identities.set(id,{id,handle:f.handle,role:f.role,createdAt:'2026-09-22T13:00:00.000Z',isOwner:false});}
    let n=0;
    for(const f of FIXTURE_POTS){
      n++;
      const created=`2026-09-22T1${n}:10:00.000Z`;
      const pot:Pot={id:`pot-fx${n}`,...f.input,stage:f.stage,evidenceTier:'simulation',creatorId:ids.get(f.by.creator)!,
        scientificReviewer:f.by.scientific?ids.get(f.by.scientific):undefined,
        scientificRationale:f.by.sciRationale,
        safetyReviewer:f.by.safety?ids.get(f.by.safety):undefined,
        safetyRationale:f.by.safetyRationale,
        source:'fixture',createdAt:created,updatedAt:created};
      this.pots.set(pot.id,pot);
      this.append('fixture-seeded',pot.id,pot.creatorId,{title:pot.title,stage:pot.stage},created);
      if(pot.stage==='sandbox'){const run=simulate(pot,'fixture-seed-01','run-fx1',created);run.kind='original';run.runnerId=pot.creatorId;this.runs.set(pot.id,[run]);this.append('sandbox-run-completed',pot.id,pot.creatorId,{runId:run.id,seed:run.seed,modelId:run.modelId,artifactHash:run.artifactHash,nullResult:run.metrics.nullResult},created);}
    }
  }
  async createIdentity(handle:string,role:Role){
    const hasReal=[...this.identities.values()].some(i=>!i.id.startsWith('idfx-'));
    if(hasReal)throw new GateError(403,'This community is invite-only. Ask the owner for an invite code.');
    const identity:Identity={id:newId('id'),handle,role,createdAt:new Date().toISOString(),isOwner:true};
    const token=newToken();
    this.identities.set(identity.id,identity);
    this.tokens.set(hashToken(token),identity.id);
    this.append('identity-created',null,identity.id,{handle,role});
    return{identity,token};
  }
  async listMembers(_identity:Identity){return[...this.identities.values()].filter(i=>!i.id.startsWith('idfx-')).sort((a,b)=>a.createdAt.localeCompare(b.createdAt)).map(i=>{const approved=[...this.pots.values()].filter(p=>p.scientificReviewer===i.id||p.safetyReviewer===i.id);const reps=approved.flatMap(p=>(this.runs.get(p.id)??[]).filter(r=>r.kind==='replication'));return{...i,reviewsCompleted:approved.length,reputation:{signedReviews:approved.length,approvedPots:new Set(approved.map(p=>p.id)).size,confirmedReplications:reps.filter(r=>r.confirmsOriginal===true).length,failedReplications:reps.filter(r=>r.confirmsOriginal===false).length}}});}
  async createInvite(owner:Identity,handle:string,role:Role){
    if(!owner.isOwner)throw new GateError(403,'Only the community owner can create invites.');
    if([...this.identities.values()].some(i=>i.handle===handle))throw new GateError(409,'That handle already belongs to a member.');
    const now=new Date(),code=newToken().replace('ptk_','invite_').slice(0,28);
    const invite:Invite={id:newId('inv'),handle,role,status:'pending',createdAt:now.toISOString(),expiresAt:new Date(now.getTime()+7*86400000).toISOString(),createdBy:owner.id,code};
    this.invites.set(code,invite);this.append('invite-created',null,owner.id,{inviteId:invite.id,handle,role});return invite;
  }
  async listInvites(owner:Identity){if(!owner.isOwner)throw new GateError(403,'Only the community owner can view invites.');return[...this.invites.values()];}
  async redeemInvite(code:string){
    const inv=this.invites.get(code);if(!inv||inv.status!=='pending'||Date.parse(inv.expiresAt)<Date.now())throw new GateError(400,'Invite code is invalid, expired, or already used.');
    const identity:Identity={id:newId('id'),handle:inv.handle,role:inv.role,createdAt:new Date().toISOString(),isOwner:false,invitedBy:inv.createdBy};const token=newToken();
    this.identities.set(identity.id,identity);this.tokens.set(hashToken(token),identity.id);Object.assign(inv,{status:'accepted' as const,acceptedBy:identity.id});this.append('invite-accepted',null,identity.id,{inviteId:inv.id,handle:inv.handle,role:inv.role});return{identity,token};
  }
  async authenticate(token:string){
    const id=this.tokens.get(hashToken(token));
    return id?this.identities.get(id)!:null;
  }
  private handles(){return new Map([...this.identities.values()].map(i=>[i.id,i.handle]));}
  async listPots(){const h=this.handles();return[...this.pots.values()].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).map(p=>toView(p,h));}
  async getPot(id:string){const p=this.pots.get(id);return p?toView(p,this.handles()):null;}
  async createPot(creator:Identity,input:PotInput){
    if(creator.role!=='creator')throw new GateError(403,'Only creator identities can open research pots. Create a creator identity to start one.');
    const now=new Date().toISOString();
    const pot:Pot={id:newId('pot'),...input,stage:'draft',evidenceTier:'simulation',creatorId:creator.id,source:'user',createdAt:now,updatedAt:now};
    this.pots.set(pot.id,pot);
    this.append('pot-created',pot.id,creator.id,{title:pot.title||'(untitled draft)'});
    return toView(pot,this.handles());
  }
  async updateDraft(identity:Identity,id:string,input:PotInput){
    const pot=this.mustGet(id);
    if(!canEditDraft(identity,pot))throw new GateError(403,'Only the owning creator can edit a draft, and only before submission.');
    Object.assign(pot,input,{updatedAt:new Date().toISOString()});
    this.append('draft-updated',pot.id,identity.id,{title:pot.title||'(untitled draft)'});
    return toView(pot,this.handles());
  }
  async updateProfile(identity:Identity,credentials:string,reviewStatement:string){
    const current=this.identities.get(identity.id)!;
    const cleanCredentials=credentials.trim().slice(0,500),cleanStatement=reviewStatement.trim().slice(0,1000);
    if(cleanCredentials.length<8||cleanStatement.length<12)throw new GateError(400,'Add reviewer credentials and a review statement before reviewing.');
    Object.assign(current,{credentials:cleanCredentials,reviewStatement:cleanStatement});
    this.append('reviewer-profile-updated',null,identity.id,{credentials:cleanCredentials,reviewStatement:cleanStatement});return current;
  }
  async preregisterPot(identity:Identity,id:string){
    const pot=this.mustGet(id);if(!canEditDraft(identity,pot))throw new GateError(403,'Only the owning creator can preregister a draft.');if(pot.preregistration)throw new GateError(409,'This preregistration is already locked.');
    if(!canSubmit(identity,pot))throw new GateError(400,`Complete every bounded field first: ${completeness(pot).join(', ')}.`);
    const model=pot.model;const thresholdPct=({ 'onco-signal-v1':-25,'rare-fibrosis-v1':-20,'cardio-adherence-v1':-15,'neuro-aggregation-v1':-18,'id-resistance-v1':-30} as Record<string,number>)[model]??-20;
    const lockedAt=new Date().toISOString();pot.preregistration={hypothesis:pot.hypothesis,method:pot.method,thresholdPct,model,rigor:{...pot.rigor},lockedAt};pot.evidenceTier='preregistered';pot.updatedAt=lockedAt;
    this.append('preregistration-locked',id,identity.id,pot.preregistration,lockedAt);return toView(pot,this.handles());
  }
  async submitPot(identity:Identity,id:string){
    const pot=this.mustGet(id);
    if(pot.creatorId!==identity.id||pot.source!=='user')throw new GateError(403,'Only the owning creator can submit this pot.');
    if(pot.stage!=='draft')throw new GateError(409,'This pot already left draft stage.');
    if(!pot.preregistration)throw new GateError(409,'Lock the preregistration before submission.');
    if(!canSubmit(identity,pot))throw new GateError(400,`Complete every bounded field first: ${completeness(pot).join(', ')}.`);
    Object.assign(pot,{stage:'scientific' as const,updatedAt:new Date().toISOString()});
    this.append('submitted-for-review',pot.id,identity.id,{title:pot.title});
    return toView(pot,this.handles());
  }
  async assignReviewers(identity:Identity,id:string,input:AssignmentInput){
    if(!identity.isOwner)throw new GateError(403,'Only the community owner can assign reviewers.');
    const pot=this.mustGet(id);if(pot.stage!=='scientific')throw new GateError(409,'Reviewers can only be assigned after submission.');
    const sci=this.identities.get(input.scientificReviewerId),safe=this.identities.get(input.safetyReviewerId);
    if(!sci||sci.role!=='scientific-reviewer'||!safe||safe.role!=='safety-reviewer')throw new GateError(400,'Choose one scientific reviewer and one safety reviewer.');
    if(sci.id===pot.creatorId||safe.id===pot.creatorId||sci.id===safe.id)throw new GateError(400,'Creator, scientific reviewer, and safety reviewer must be three different people.');
    Object.assign(pot,{scientificAssignee:sci.id,safetyAssignee:safe.id,updatedAt:new Date().toISOString()});this.append('reviewers-assigned',id,identity.id,{scientificReviewerId:sci.id,safetyReviewerId:safe.id});return toView(pot,this.handles());
  }
  async reviewPot(identity:Identity,id:string,decision:ReviewDecision,rationale:string,conflictDeclaration:string){
    const pot=this.mustGet(id);
    assertReview(identity,pot,decision,rationale);
    if(!identity.credentials||!identity.reviewStatement)throw new GateError(403,'Complete your reviewer profile before reviewing.');
    const coi=conflictDeclaration.trim().slice(0,500);if(coi.length<8)throw new GateError(400,'A conflict-of-interest declaration is required for every review.');
    const clean=rationale.trim().slice(0,1000);
    if(decision==='return'){
      const from=pot.stage;
      Object.assign(pot,{stage:'draft' as const,scientificReviewer:undefined,scientificRationale:undefined,safetyReviewer:undefined,safetyRationale:undefined,updatedAt:new Date().toISOString()});
      this.append('review-returned',pot.id,identity.id,{from,role:identity.role,rationale:clean,conflictDeclaration:coi});
    }else if(pot.stage==='scientific'){
      Object.assign(pot,{stage:'safety' as const,scientificReviewer:identity.id,scientificRationale:clean,updatedAt:new Date().toISOString()});
      this.append('scientific-approved',pot.id,identity.id,{rationale:clean,conflictDeclaration:coi});
    }else{
      Object.assign(pot,{stage:'sandbox' as const,safetyReviewer:identity.id,safetyRationale:clean,updatedAt:new Date().toISOString()});
      this.append('safety-approved',pot.id,identity.id,{rationale:clean,conflictDeclaration:coi});
    }
    return toView(pot,this.handles());
  }
  private mustGet(id:string){const p=this.pots.get(id);if(!p)throw new GateError(404,'Pot not found.');return p;}
  async ledger(){return[...this.receipts];}
  async verifyLedger():Promise<LedgerVerification>{
    let prev=GENESIS;
    for(const r of this.receipts){
      const entry:ReceiptEntry={type:r.type,potId:r.potId,actorId:r.actorId,at:r.at,payload:r.payload};
      if(r.prevHash!==prev||receiptHash(prev,entry)!==r.hash||signReceipt(this.secret,r.hash)!==r.signature)return{valid:false,count:this.receipts.length,brokenAt:r.seq};
      prev=r.hash;
    }
    return{valid:true,count:this.receipts.length};
  }
  private withRunnerHandles(list:SandboxRun[]){const h=this.handles();return list.map(r=>({...r,runnerHandle:r.runnerId?h.get(r.runnerId):undefined}));}
  async listRuns(potId:string){this.mustGet(potId);return this.withRunnerHandles([...(this.runs.get(potId)??[])].sort((a,b)=>b.startedAt.localeCompare(a.startedAt)));}
  async listReplications(potId:string){return(await this.listRuns(potId)).filter(r=>r.kind==='replication');}
  async launchReplication(identity:Identity,potId:string,rawSeed:string){
    const pot=this.mustGet(potId);
    const existing=[...(this.runs.get(potId)??[])].sort((a,b)=>a.startedAt.localeCompare(b.startedAt));
    const originalRun=existing.find(r=>r.kind!=='replication');
    const blocked=replicationBlock(identity,pot,!!originalRun);
    if(blocked)throw new GateError(blocked.includes('not cleared')?409:blocked.includes('nothing to replicate')?409:blocked.includes('no locked preregistration')?409:403,blocked);
    let seed:string;try{seed=validateSeed(rawSeed);}catch(e){throw new GateError(400,(e as Error).message);}
    if(existing.some(r=>r.seed===seed))throw new GateError(409,'That seed was already used on this pot. Replication needs a fresh seed - re-running the creator\'s seed only re-checks determinism, not independence.');
    const run=simulate(pot,seed,newId('run'));
    run.kind='replication';run.runnerId=identity.id;run.runnerHandle=identity.handle;run.originalRunId=originalRun!.id;
    const check=checkConfirmation(originalRun!,run);
    run.confirmsOriginal=check.confirms;
    this.runs.set(potId,[...(this.runs.get(potId)??[]),run]);
    this.append('replication-completed',potId,identity.id,{runId:run.id,originalRunId:originalRun!.id,seed,modelId:run.modelId,artifactHash:run.artifactHash,nullResult:run.metrics.nullResult,confirmsOriginal:check.confirms,basis:check.basis});
    const tally=replicationTally(this.runs.get(potId)??[]);
    const decision=replicationTierDecision(pot,tally);
    if(decision==='upgrade'){
      pot.evidenceTier='independently-replicated';pot.updatedAt=new Date().toISOString();
      this.append('evidence-tier-upgraded',potId,identity.id,{tier:'independently-replicated',basisRunId:run.id,tally,note:'Confirming independent replications lead the record, so the badge holds. Still synthetic evidence, not lab proof.'});
    }else if(decision==='withdraw'){
      pot.evidenceTier='preregistered';pot.updatedAt=new Date().toISOString();
      this.append('evidence-tier-withdrawn',potId,identity.id,{from:'independently-replicated',to:'preregistered',triggerRunId:run.id,tally,note:'Failed replications now tie or outnumber confirming ones, so the Independently replicated badge is withdrawn. Every replication stays visible on the ledger - nothing is hidden.'});
    }
    return{run,pot:toView(pot,this.handles()),originalRun:originalRun!};
  }
  async launchRun(identity:Identity,potId:string,rawSeed:string){
    const pot=this.mustGet(potId);
    if(pot.stage!=='sandbox')throw new GateError(409,'This pot has not cleared both review gates.');
    if(pot.source!=='user'||pot.creatorId!==identity.id)throw new GateError(403,'Only the owning creator can launch this pot in the sandbox.');
    let seed:string;try{seed=validateSeed(rawSeed);}catch(e){throw new GateError(400,(e as Error).message);}
    const run=simulate(pot,seed,newId('run'));
    this.runs.set(potId,[...(this.runs.get(potId)??[]),run]);
    this.append('sandbox-run-completed',potId,identity.id,{runId:run.id,seed,modelId:run.modelId,artifactHash:run.artifactHash,nullResult:run.metrics.nullResult});
    return run;
  }
  async getIdempotent(key:string){return this.idem.get(key)??null;}
  async setIdempotent(key:string,value:{status:number;body:unknown}){if(!this.idem.has(key))this.idem.set(key,value);}
}
