import {Pool,PoolClient} from '@neondatabase/serverless';
import {AssignmentInput,Identity,Invite,LedgerVerification,Pot,PotInput,PotView,Receipt,ReviewDecision,Role,Stage,SandboxRun} from '../shared/types.js';
import {Store,toView} from './store.js';
import {GateError,assertReview,canEditDraft,canSubmit,completeness,replicationBlock,replicationTally,replicationTierDecision} from '../shared/gates.js';
import {GENESIS,ReceiptEntry,hashToken,newId,newToken,receiptHash,signReceipt} from './receipts.js';
import {FIXTURE_IDENTITIES,FIXTURE_POTS} from './fixtures.js';
import {checkConfirmation,simulate,validateSeed} from './sandbox.js';

const DDL=`
create table if not exists identities(id text primary key,handle text not null,role text not null,token_hash text unique not null,created_at timestamptz not null default now(),is_owner boolean not null default false,invited_by text,credentials text,review_statement text);
create table if not exists pots(id text primary key,title text not null default '',category text not null default '',model text not null default '',pathway text not null default '',hypothesis text not null default '',method text not null default '',exclusions text not null default '',credits integer not null default 1000,stage text not null default 'draft',creator_id text not null references identities(id),scientific_reviewer text,safety_reviewer text,scientific_rationale text,safety_rationale text,source text not null default 'user',created_at timestamptz not null default now(),updated_at timestamptz not null default now());
create table if not exists receipts(seq bigserial primary key,type text not null,pot_id text,actor_id text,at timestamptz not null default now(),payload jsonb not null,hash text not null,prev_hash text not null,signature text not null);
create table if not exists invites(id text primary key,code_hash text unique not null,handle text not null,role text not null,status text not null default 'pending',created_by text not null,accepted_by text,created_at timestamptz not null,expires_at timestamptz not null);
create table if not exists idempotency(key text primary key,response jsonb not null,created_at timestamptz not null default now());
create table if not exists sandbox_runs(id text primary key,pot_id text not null references pots(id),seed text not null,engine_version text not null,fixture_version text not null,model_id text not null default '',model_version text not null default '',started_at timestamptz not null,completed_at timestamptz not null,metrics jsonb not null,artifact_hash text not null,summary text not null);
alter table identities add column if not exists is_owner boolean not null default false;
alter table identities add column if not exists invited_by text;
alter table identities add column if not exists credentials text;
alter table identities add column if not exists review_statement text;
alter table pots add column if not exists scientific_assignee text;
alter table pots add column if not exists safety_assignee text;
alter table pots add column if not exists model text not null default '';
alter table pots add column if not exists preregistration jsonb;
alter table pots add column if not exists evidence_tier text not null default 'simulation';
alter table pots add column if not exists rigor jsonb;
alter table sandbox_runs add column if not exists model_id text not null default '';
alter table sandbox_runs add column if not exists model_version text not null default '';
alter table sandbox_runs add column if not exists runner_id text;
alter table sandbox_runs add column if not exists kind text not null default 'original';
alter table sandbox_runs add column if not exists original_run_id text;
alter table sandbox_runs add column if not exists confirms boolean;
update identities set is_owner=true where id=(select id from identities where id not like 'idfx-%' order by created_at asc limit 1) and not exists(select 1 from identities where is_owner=true);
`;

interface PotRow{id:string;title:string;category:string;model:string;pathway:string;hypothesis:string;method:string;exclusions:string;credits:number;rigor:import('../shared/types.js').RigorChecklist|null;stage:Stage;creator_id:string;scientific_assignee:string|null;safety_assignee:string|null;scientific_reviewer:string|null;safety_reviewer:string|null;scientific_rationale:string|null;safety_rationale:string|null;source:'fixture'|'user';created_at:string;updated_at:string;preregistration:import('../shared/types.js').Preregistration|null;evidence_tier:import('../shared/types.js').EvidenceTier}
const rowToPot=(r:PotRow):Pot=>({id:r.id,title:r.title,category:r.category,model:r.model,pathway:r.pathway,hypothesis:r.hypothesis,method:r.method,exclusions:r.exclusions,credits:r.credits,rigor:r.rigor??{namedEffect:'',comparisonBaseline:'',numericThreshold:'',fixtureVersion:'',noPatientData:false,noWetLab:false,noMedicalClaims:false,wrongIf:''},stage:r.stage,creatorId:r.creator_id,preregistration:r.preregistration??undefined,evidenceTier:r.evidence_tier??'simulation',scientificAssignee:r.scientific_assignee??undefined,safetyAssignee:r.safety_assignee??undefined,scientificReviewer:r.scientific_reviewer??undefined,safetyReviewer:r.safety_reviewer??undefined,scientificRationale:r.scientific_rationale??undefined,safetyRationale:r.safety_rationale??undefined,source:r.source,createdAt:new Date(r.created_at).toISOString(),updatedAt:new Date(r.updated_at).toISOString()});

export class PostgresStore implements Store{
  kind='postgres';
  private pool:Pool;
  private ready:Promise<void>|null=null;
  constructor(url:string,private secret:string){this.pool=new Pool({connectionString:url});}
  private ensure(){return this.ready??=this.bootstrap();}
  private async bootstrap(){
    const client=await this.pool.connect();
    try{
      await client.query('begin');
      for(const stmt of DDL.split(';').map(s=>s.trim()).filter(Boolean))await client.query(stmt);
      const{rows}=await client.query('select count(*)::int as n from pots');
      if(rows[0].n===0){
        const ids=new Map<string,string>();
        for(const f of FIXTURE_IDENTITIES){const id='idfx-'+f.handle;ids.set(f.handle,id);await client.query('insert into identities(id,handle,role,token_hash,is_owner) values($1,$2,$3,$4,false)',[id,f.handle,f.role,hashToken('fixture-'+id)]);}
        let n=0;
        for(const f of FIXTURE_POTS){
          n++;
          const created=`2026-09-22T1${n}:10:00.000Z`;
          const pid=`pot-fx${n}`;
          await client.query('insert into pots(id,title,category,model,pathway,hypothesis,method,exclusions,credits,stage,creator_id,scientific_reviewer,scientific_rationale,safety_reviewer,safety_rationale,source,created_at,updated_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$17)',
            [pid,f.input.title,f.input.category,f.input.model,f.input.pathway,f.input.hypothesis,f.input.method,f.input.exclusions,f.input.credits,f.stage,ids.get(f.by.creator)!,f.by.scientific?ids.get(f.by.scientific):null,f.by.sciRationale??null,f.by.safety?ids.get(f.by.safety):null,f.by.safetyRationale??null,'fixture',created]);
          await this.appendTx(client,'fixture-seeded',pid,ids.get(f.by.creator)!,{title:f.input.title,stage:f.stage},created);
        }
      }
      await client.query('commit');
    }catch(e){await client.query('rollback');this.ready=null;throw e;}finally{client.release();}
  }
  private async appendTx(client:PoolClient,type:string,potId:string|null,actorId:string|null,payload:unknown,at?:string){
    const{rows}=await client.query('select hash from receipts order by seq desc limit 1 for update');
    const prevHash=rows.length?rows[0].hash:GENESIS;
    const entry:ReceiptEntry={type,potId,actorId,at:at??new Date().toISOString(),payload};
    const hash=receiptHash(prevHash,entry);
    await client.query('insert into receipts(type,pot_id,actor_id,at,payload,hash,prev_hash,signature) values($1,$2,$3,$4,$5,$6,$7,$8)',[type,potId,actorId,entry.at,JSON.stringify(payload),hash,prevHash,signReceipt(this.secret,hash)]);
  }
  private async handles(client:PoolClient){const{rows}=await client.query('select id,handle from identities');return new Map<string,string>(rows.map((r:{id:string;handle:string})=>[r.id,r.handle]));}
  async createIdentity(handle:string,role:Role){
    await this.ensure();
    const count=await this.pool.query("select count(*)::int as n from identities where id not like 'idfx-%'");
    if(count.rows[0].n>0)throw new GateError(403,'This community is invite-only. Ask the owner for an invite code.');
    const client=await this.pool.connect();
    try{
      await client.query('begin');
      const identity:Identity={id:newId('id'),handle,role,createdAt:new Date().toISOString(),isOwner:true};
      const token=newToken();
      await client.query('insert into identities(id,handle,role,token_hash,created_at,is_owner) values($1,$2,$3,$4,$5,true)',[identity.id,handle,role,hashToken(token),identity.createdAt]);
      await this.appendTx(client,'identity-created',null,identity.id,{handle,role});
      await client.query('commit');
      return{identity,token};
    }catch(e){await client.query('rollback');throw e;}finally{client.release();}
  }
  async listMembers(_identity:Identity){await this.ensure();const{rows}=await this.pool.query(`select i.id,i.handle,i.role,i.created_at,i.is_owner,i.invited_by,i.credentials,i.review_statement,
    (select count(*)::int from receipts r where r.actor_id=i.id and r.type in ('scientific-approved','safety-approved')) reviews_completed,
    (select count(distinct p.id)::int from pots p where p.scientific_reviewer=i.id or p.safety_reviewer=i.id) approved_pots,
    (select count(*)::int from sandbox_runs sr join pots p on p.id=sr.pot_id where sr.kind='replication' and sr.confirms=true and (p.scientific_reviewer=i.id or p.safety_reviewer=i.id)) confirmed_replications,
    (select count(*)::int from sandbox_runs sr join pots p on p.id=sr.pot_id where sr.kind='replication' and sr.confirms=false and (p.scientific_reviewer=i.id or p.safety_reviewer=i.id)) failed_replications
    from identities i where i.id not like 'idfx-%' order by i.created_at`);return rows.map(r=>({id:r.id,handle:r.handle,role:r.role as Role,createdAt:new Date(r.created_at).toISOString(),isOwner:r.is_owner,invitedBy:r.invited_by??undefined,credentials:r.credentials??undefined,reviewStatement:r.review_statement??undefined,reviewsCompleted:r.reviews_completed??0,reputation:{signedReviews:r.reviews_completed??0,approvedPots:r.approved_pots??0,confirmedReplications:r.confirmed_replications??0,failedReplications:r.failed_replications??0}}));}
  async createInvite(owner:Identity,handle:string,role:Role){
    await this.ensure();if(!owner.isOwner)throw new GateError(403,'Only the community owner can create invites.');
    const exists=await this.pool.query('select 1 from identities where handle=$1',[handle]);if(exists.rows.length)throw new GateError(409,'That handle already belongs to a member.');
    const now=new Date(),code=newToken().replace('ptk_','invite_').slice(0,28),invite:Invite={id:newId('inv'),handle,role,status:'pending',createdAt:now.toISOString(),expiresAt:new Date(now.getTime()+7*86400000).toISOString(),createdBy:owner.id,code};
    const client=await this.pool.connect();try{await client.query('begin');await client.query('insert into invites(id,code_hash,handle,role,status,created_by,created_at,expires_at) values($1,$2,$3,$4,$5,$6,$7,$8)',[invite.id,hashToken(code),handle,role,'pending',owner.id,invite.createdAt,invite.expiresAt]);await this.appendTx(client,'invite-created',null,owner.id,{inviteId:invite.id,handle,role});await client.query('commit');return invite;}catch(e){await client.query('rollback');throw e;}finally{client.release();}
  }
  async listInvites(owner:Identity){await this.ensure();if(!owner.isOwner)throw new GateError(403,'Only the community owner can view invites.');const{rows}=await this.pool.query('select * from invites order by created_at desc');return rows.map(r=>({id:r.id,handle:r.handle,role:r.role as Role,status:r.status,createdAt:new Date(r.created_at).toISOString(),expiresAt:new Date(r.expires_at).toISOString(),createdBy:r.created_by,acceptedBy:r.accepted_by??undefined}));}
  async redeemInvite(code:string){
    await this.ensure();const client=await this.pool.connect();try{await client.query('begin');const{rows}=await client.query("select * from invites where code_hash=$1 and status='pending' and expires_at>now() for update",[hashToken(code)]);if(!rows.length)throw new GateError(400,'Invite code is invalid, expired, or already used.');const inv=rows[0],identity:Identity={id:newId('id'),handle:inv.handle,role:inv.role,createdAt:new Date().toISOString(),isOwner:false,invitedBy:inv.created_by},token=newToken();await client.query('insert into identities(id,handle,role,token_hash,created_at,is_owner,invited_by) values($1,$2,$3,$4,$5,false,$6)',[identity.id,identity.handle,identity.role,hashToken(token),identity.createdAt,identity.invitedBy]);await client.query("update invites set status='accepted',accepted_by=$2 where id=$1",[inv.id,identity.id]);await this.appendTx(client,'invite-accepted',null,identity.id,{inviteId:inv.id,handle:identity.handle,role:identity.role});await client.query('commit');return{identity,token};}catch(e){await client.query('rollback');throw e;}finally{client.release();}
  }
  async authenticate(token:string){
    await this.ensure();
    const{rows}=await this.pool.query("select id,handle,role,created_at,is_owner,invited_by,credentials,review_statement,(select count(*)::int from receipts where actor_id=identities.id and type in ('scientific-approved','safety-approved')) reviews_completed from identities where token_hash=$1",[hashToken(token)]);
    if(!rows.length)return null;
    const r=rows[0];
    return{id:r.id,handle:r.handle,role:r.role as Role,createdAt:new Date(r.created_at).toISOString(),isOwner:r.is_owner,invitedBy:r.invited_by??undefined,credentials:r.credentials??undefined,reviewStatement:r.review_statement??undefined,reviewsCompleted:r.reviews_completed??0,reputation:{signedReviews:r.reviews_completed??0,approvedPots:0,confirmedReplications:0,failedReplications:0}};
  }
  private async fetchPot(client:PoolClient,id:string):Promise<Pot>{
    const{rows}=await client.query('select * from pots where id=$1',[id]);
    if(!rows.length)throw new GateError(404,'Pot not found.');
    return rowToPot(rows[0] as PotRow);
  }
  async listPots(){
    await this.ensure();
    const client=await this.pool.connect();
    try{
      const{rows}=await client.query('select * from pots order by updated_at desc');
      const h=await this.handles(client);
      return(rows as PotRow[]).map(r=>toView(rowToPot(r),h));
    }finally{client.release();}
  }
  async getPot(id:string){
    await this.ensure();
    const client=await this.pool.connect();
    try{return toView(await this.fetchPot(client,id),await this.handles(client));}
    catch(e){if(e instanceof GateError&&e.status===404)return null;throw e;}
    finally{client.release();}
  }
  async createPot(creator:Identity,input:PotInput){
    await this.ensure();
    if(creator.role!=='creator')throw new GateError(403,'Only creator identities can open research pots. Create a creator identity to start one.');
    const now=new Date().toISOString();
    const id=newId('pot');
    const client=await this.pool.connect();
    try{
      await client.query('begin');
      await client.query('insert into pots(id,title,category,model,pathway,hypothesis,method,exclusions,credits,rigor,creator_id,created_at,updated_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12)',[id,input.title,input.category,input.model,input.pathway,input.hypothesis,input.method,input.exclusions,input.credits,JSON.stringify(input.rigor),creator.id,now]);
      await this.appendTx(client,'pot-created',id,creator.id,{title:input.title||'(untitled draft)'});
      const pot=await this.fetchPot(client,id);
      const h=await this.handles(client);
      await client.query('commit');
      return toView(pot,h);
    }catch(e){await client.query('rollback');throw e;}finally{client.release();}
  }
  async updateDraft(identity:Identity,id:string,input:PotInput){
    await this.ensure();
    const client=await this.pool.connect();
    try{
      await client.query('begin');
      const pot=await this.fetchPot(client,id);
      if(!canEditDraft(identity,pot))throw new GateError(403,'Only the owning creator can edit a draft, and only before submission.');
      const now=new Date().toISOString();
      await client.query('update pots set title=$2,category=$3,model=$4,pathway=$5,hypothesis=$6,method=$7,exclusions=$8,credits=$9,rigor=$10,updated_at=$11 where id=$1',[id,input.title,input.category,input.model,input.pathway,input.hypothesis,input.method,input.exclusions,input.credits,JSON.stringify(input.rigor),now]);
      await this.appendTx(client,'draft-updated',id,identity.id,{title:input.title||'(untitled draft)'});
      const next=await this.fetchPot(client,id);
      const h=await this.handles(client);
      await client.query('commit');
      return toView(next,h);
    }catch(e){await client.query('rollback');throw e;}finally{client.release();}
  }
  async updateProfile(identity:Identity,credentials:string,reviewStatement:string){
    await this.ensure();const c=credentials.trim().slice(0,500),s=reviewStatement.trim().slice(0,1000);if(c.length<8||s.length<12)throw new GateError(400,'Add reviewer credentials and a review statement before reviewing.');
    const client=await this.pool.connect();try{await client.query('begin');await client.query('update identities set credentials=$2,review_statement=$3 where id=$1',[identity.id,c,s]);await this.appendTx(client,'reviewer-profile-updated',null,identity.id,{credentials:c,reviewStatement:s});await client.query('commit');return{...identity,credentials:c,reviewStatement:s};}catch(e){await client.query('rollback');throw e;}finally{client.release();}
  }
  async preregisterPot(identity:Identity,id:string){
    await this.ensure();const client=await this.pool.connect();try{await client.query('begin');const pot=await this.fetchPot(client,id);if(!canEditDraft(identity,pot))throw new GateError(403,'Only the owning creator can preregister a draft.');if(pot.preregistration)throw new GateError(409,'This preregistration is already locked.');if(!canSubmit(identity,pot))throw new GateError(400,`Complete every bounded field first: ${completeness(pot).join(', ')}.`);const thresholdPct=({'onco-signal-v1':-25,'rare-fibrosis-v1':-20,'cardio-adherence-v1':-15,'neuro-aggregation-v1':-18,'id-resistance-v1':-30} as Record<string,number>)[pot.model]??-20;const preregistration={hypothesis:pot.hypothesis,method:pot.method,thresholdPct,model:pot.model,rigor:{...pot.rigor},lockedAt:new Date().toISOString()};await client.query("update pots set preregistration=$2,evidence_tier='preregistered',updated_at=$3 where id=$1",[id,JSON.stringify(preregistration),preregistration.lockedAt]);await this.appendTx(client,'preregistration-locked',id,identity.id,preregistration,preregistration.lockedAt);const next=await this.fetchPot(client,id),h=await this.handles(client);await client.query('commit');return toView(next,h);}catch(e){await client.query('rollback');throw e;}finally{client.release();}
  }
  async submitPot(identity:Identity,id:string){
    await this.ensure();
    const client=await this.pool.connect();
    try{
      await client.query('begin');
      const pot=await this.fetchPot(client,id);
      if(pot.creatorId!==identity.id||pot.source!=='user')throw new GateError(403,'Only the owning creator can submit this pot.');
      if(pot.stage!=='draft')throw new GateError(409,'This pot already left draft stage.');
      if(!pot.preregistration)throw new GateError(409,'Lock the preregistration before submission.');
      if(!canSubmit(identity,pot))throw new GateError(400,`Complete every bounded field first: ${completeness(pot).join(', ')}.`);
      await client.query("update pots set stage='scientific',updated_at=$2 where id=$1",[id,new Date().toISOString()]);
      await this.appendTx(client,'submitted-for-review',id,identity.id,{title:pot.title});
      const next=await this.fetchPot(client,id);
      const h=await this.handles(client);
      await client.query('commit');
      return toView(next,h);
    }catch(e){await client.query('rollback');throw e;}finally{client.release();}
  }
  async assignReviewers(identity:Identity,id:string,input:AssignmentInput){
    await this.ensure();if(!identity.isOwner)throw new GateError(403,'Only the community owner can assign reviewers.');const client=await this.pool.connect();try{await client.query('begin');const pot=await this.fetchPot(client,id);if(pot.stage!=='scientific')throw new GateError(409,'Reviewers can only be assigned after submission.');const{rows}=await client.query('select id,role from identities where id=any($1::text[])',[ [input.scientificReviewerId,input.safetyReviewerId] ]);const sci=rows.find(r=>r.id===input.scientificReviewerId&&r.role==='scientific-reviewer'),safe=rows.find(r=>r.id===input.safetyReviewerId&&r.role==='safety-reviewer');if(!sci||!safe)throw new GateError(400,'Choose one scientific reviewer and one safety reviewer.');if(sci.id===pot.creatorId||safe.id===pot.creatorId||sci.id===safe.id)throw new GateError(400,'Creator, scientific reviewer, and safety reviewer must be three different people.');await client.query('update pots set scientific_assignee=$2,safety_assignee=$3,updated_at=now() where id=$1',[id,sci.id,safe.id]);await this.appendTx(client,'reviewers-assigned',id,identity.id,{scientificReviewerId:sci.id,safetyReviewerId:safe.id});const next=await this.fetchPot(client,id),h=await this.handles(client);await client.query('commit');return toView(next,h);}catch(e){await client.query('rollback');throw e;}finally{client.release();}
  }
  async reviewPot(identity:Identity,id:string,decision:ReviewDecision,rationale:string,conflictDeclaration:string){
    await this.ensure();
    const client=await this.pool.connect();
    try{
      await client.query('begin');
      const pot=await this.fetchPot(client,id);
      assertReview(identity,pot,decision,rationale);
      if(!identity.credentials||!identity.reviewStatement)throw new GateError(403,'Complete your reviewer profile before reviewing.');
      const coi=conflictDeclaration.trim().slice(0,500);if(coi.length<8)throw new GateError(400,'A conflict-of-interest declaration is required for every review.');
      const clean=rationale.trim().slice(0,1000);
      const now=new Date().toISOString();
      if(decision==='return'){
        const from=pot.stage;
        await client.query("update pots set stage='draft',scientific_reviewer=null,scientific_rationale=null,safety_reviewer=null,safety_rationale=null,updated_at=$2 where id=$1",[id,now]);
        await this.appendTx(client,'review-returned',id,identity.id,{from,role:identity.role,rationale:clean,conflictDeclaration:coi});
      }else if(pot.stage==='scientific'){
        await client.query("update pots set stage='safety',scientific_reviewer=$2,scientific_rationale=$3,updated_at=$4 where id=$1",[id,identity.id,clean,now]);
        await this.appendTx(client,'scientific-approved',id,identity.id,{rationale:clean,conflictDeclaration:coi});
      }else{
        await client.query("update pots set stage='sandbox',safety_reviewer=$2,safety_rationale=$3,updated_at=$4 where id=$1",[id,identity.id,clean,now]);
        await this.appendTx(client,'safety-approved',id,identity.id,{rationale:clean,conflictDeclaration:coi});
      }
      const next=await this.fetchPot(client,id);
      const h=await this.handles(client);
      await client.query('commit');
      return toView(next,h);
    }catch(e){await client.query('rollback');throw e;}finally{client.release();}
  }
  async ledger(){
    await this.ensure();
    const{rows}=await this.pool.query('select seq,type,pot_id,actor_id,at,payload,hash,prev_hash,signature from receipts order by seq');
    return rows.map(r=>({seq:Number(r.seq),type:r.type,potId:r.pot_id,actorId:r.actor_id,at:new Date(r.at).toISOString(),payload:r.payload,hash:r.hash,prevHash:r.prev_hash,signature:r.signature}));
  }
  async verifyLedger():Promise<LedgerVerification>{
    const receipts=await this.ledger();
    let prev=GENESIS;
    for(const r of receipts){
      const entry:ReceiptEntry={type:r.type,potId:r.potId,actorId:r.actorId,at:r.at,payload:r.payload};
      if(r.prevHash!==prev||receiptHash(prev,entry)!==r.hash||signReceipt(this.secret,r.hash)!==r.signature)return{valid:false,count:receipts.length,brokenAt:r.seq};
      prev=r.hash;
    }
    return{valid:true,count:receipts.length};
  }
  async listRuns(potId:string){
    await this.ensure();
    const pot=await this.getPot(potId);if(!pot)throw new GateError(404,'Pot not found.');
    const{rows}=await this.pool.query('select r.*,i.handle as runner_handle from sandbox_runs r left join identities i on i.id=r.runner_id where r.pot_id=$1 order by r.started_at desc',[potId]);
    return rows.map((r):SandboxRun=>({id:r.id,potId:r.pot_id,status:'complete',seed:r.seed,engineVersion:r.engine_version,fixtureVersion:r.fixture_version,modelId:r.model_id??'',modelVersion:r.model_version??'',startedAt:new Date(r.started_at).toISOString(),completedAt:new Date(r.completed_at).toISOString(),metrics:r.metrics,artifactHash:r.artifact_hash,summary:r.summary,kind:r.kind??'original',runnerId:r.runner_id??undefined,runnerHandle:r.runner_handle??undefined,originalRunId:r.original_run_id??undefined,confirmsOriginal:r.confirms??undefined}));
  }
  async listReplications(potId:string){return(await this.listRuns(potId)).filter(r=>r.kind==='replication');}
  async launchReplication(identity:Identity,potId:string,rawSeed:string){
    await this.ensure();
    const client=await this.pool.connect();
    try{
      await client.query('begin');
      const pot=await this.fetchPot(client,potId);
      const{rows:runRows}=await client.query('select * from sandbox_runs where pot_id=$1 order by started_at asc for update',[potId]);
      const existing=runRows.map((r):SandboxRun=>({id:r.id,potId:r.pot_id,status:'complete',seed:r.seed,engineVersion:r.engine_version,fixtureVersion:r.fixture_version,modelId:r.model_id??'',modelVersion:r.model_version??'',startedAt:new Date(r.started_at).toISOString(),completedAt:new Date(r.completed_at).toISOString(),metrics:r.metrics,artifactHash:r.artifact_hash,summary:r.summary,kind:r.kind??'original',runnerId:r.runner_id??undefined,originalRunId:r.original_run_id??undefined,confirmsOriginal:r.confirms??undefined}));
      const originalRun=existing.find(r=>r.kind!=='replication');
      const blocked=replicationBlock(identity,pot,!!originalRun);
      if(blocked)throw new GateError(blocked.includes('not cleared')?409:blocked.includes('nothing to replicate')?409:blocked.includes('no locked preregistration')?409:403,blocked);
      let seed:string;try{seed=validateSeed(rawSeed);}catch(e){throw new GateError(400,(e as Error).message);}
      if(existing.some(r=>r.seed===seed))throw new GateError(409,"That seed was already used on this pot. Replication needs a fresh seed - re-running the creator's seed only re-checks determinism, not independence.");
      const run=simulate(pot,seed,newId('run'));
      run.kind='replication';run.runnerId=identity.id;run.runnerHandle=identity.handle;run.originalRunId=originalRun!.id;
      const check=checkConfirmation(originalRun!,run);
      run.confirmsOriginal=check.confirms;
      await client.query('insert into sandbox_runs(id,pot_id,seed,engine_version,fixture_version,model_id,model_version,started_at,completed_at,metrics,artifact_hash,summary,runner_id,kind,original_run_id,confirms) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)',[run.id,potId,run.seed,run.engineVersion,run.fixtureVersion,run.modelId,run.modelVersion,run.startedAt,run.completedAt,JSON.stringify(run.metrics),run.artifactHash,run.summary,identity.id,'replication',originalRun!.id,check.confirms]);
      await this.appendTx(client,'replication-completed',potId,identity.id,{runId:run.id,originalRunId:originalRun!.id,seed,modelId:run.modelId,artifactHash:run.artifactHash,nullResult:run.metrics.nullResult,confirmsOriginal:check.confirms,basis:check.basis});
      const tally=replicationTally([...existing,run]);
      const decision=replicationTierDecision(pot,tally);
      if(decision){
        const now=new Date().toISOString();
        if(decision==='upgrade'){
          await client.query("update pots set evidence_tier='independently-replicated',updated_at=$2 where id=$1",[potId,now]);
          await this.appendTx(client,'evidence-tier-upgraded',potId,identity.id,{tier:'independently-replicated',basisRunId:run.id,tally,note:'Confirming independent replications lead the record, so the badge holds. Still synthetic evidence, not lab proof.'});
        }else{
          await client.query("update pots set evidence_tier='preregistered',updated_at=$2 where id=$1",[potId,now]);
          await this.appendTx(client,'evidence-tier-withdrawn',potId,identity.id,{from:'independently-replicated',to:'preregistered',triggerRunId:run.id,tally,note:'Failed replications now tie or outnumber confirming ones, so the Independently replicated badge is withdrawn. Every replication stays visible on the ledger - nothing is hidden.'});
        }
      }
      const next=await this.fetchPot(client,potId);
      const h=await this.handles(client);
      await client.query('commit');
      return{run,pot:toView(next,h),originalRun:originalRun!};
    }catch(e){await client.query('rollback');throw e;}finally{client.release();}
  }
  async launchRun(identity:Identity,potId:string,rawSeed:string){
    await this.ensure();
    const client=await this.pool.connect();
    try{
      await client.query('begin');
      const pot=await this.fetchPot(client,potId);
      if(pot.stage!=='sandbox')throw new GateError(409,'This pot has not cleared both review gates.');
      if(pot.source!=='user'||pot.creatorId!==identity.id)throw new GateError(403,'Only the owning creator can launch this pot in the sandbox.');
      let seed:string;try{seed=validateSeed(rawSeed);}catch(e){throw new GateError(400,(e as Error).message);}
      const run=simulate(pot,seed,newId('run'));
      run.kind='original';run.runnerId=identity.id;
      await client.query('insert into sandbox_runs(id,pot_id,seed,engine_version,fixture_version,model_id,model_version,started_at,completed_at,metrics,artifact_hash,summary,runner_id,kind) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',[run.id,potId,run.seed,run.engineVersion,run.fixtureVersion,run.modelId,run.modelVersion,run.startedAt,run.completedAt,JSON.stringify(run.metrics),run.artifactHash,run.summary,identity.id,'original']);
      await this.appendTx(client,'sandbox-run-completed',potId,identity.id,{runId:run.id,seed,modelId:run.modelId,artifactHash:run.artifactHash,nullResult:run.metrics.nullResult});
      await client.query('commit');return run;
    }catch(e){await client.query('rollback');throw e;}finally{client.release();}
  }
  async getIdempotent(key:string){
    await this.ensure();
    const{rows}=await this.pool.query('select response from idempotency where key=$1',[key]);
    return rows.length?(rows[0].response as {status:number;body:unknown}):null;
  }
  async setIdempotent(key:string,value:{status:number;body:unknown}){
    await this.ensure();
    await this.pool.query('insert into idempotency(key,response) values($1,$2) on conflict(key) do nothing',[key,JSON.stringify(value)]);
  }
}
