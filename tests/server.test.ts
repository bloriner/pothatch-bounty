import {beforeEach,describe,expect,it} from 'vitest';
import {MemoryStore} from '../src/server/memory';
import {handleRequest} from '../src/server/router';
import {Identity,Pot,PotView,SandboxRun} from '../src/shared/types';
import {simulate} from '../src/server/sandbox';

const SECRET='test-secret';
process.env.ALPHA_OPEN_REGISTRATION='true';
let store:MemoryStore;
beforeEach(()=>{store=new MemoryStore(SECRET);});

const req=(method:string,path:string,opts:{token?:string;body?:unknown;idem?:string}={})=>{
  const headers:Record<string,string>={};
  if(opts.token)headers['authorization']=`Bearer ${opts.token}`;
  if(opts.idem)headers['idempotency-key']=opts.idem;
  return handleRequest({method,path,headers,body:opts.body},store);
};

async function makeIdentity(handle:string,role:'creator'|'scientific-reviewer'|'safety-reviewer'){
  const r=await req('POST','/api/identities',{body:{handle,role}});
  if(r.status===201)return r.body as {identity:Identity;token:string};
  const owner=[...store.identities.values()].find(i=>i.isOwner)!;const ownerTokenHash=[...store.tokens.entries()].find(([,id])=>id===owner.id)![0];
  // Tests use the in-memory store; recover its raw owner token is impossible from a hash, so mint through store methods directly.
  const inv=await store.createInvite(owner,handle,role);return store.redeemInvite(inv.code!);
}

const fullPot={title:'Synthetic kinase panel',category:'Oncology',model:'onco-signal-v1',pathway:'MAPK / ERK',hypothesis:'Modeled inhibition cuts the synthetic fixture signal by 25%.',method:'Versioned synthetic fixtures, seeded RNG, null results reported.',exclusions:'No patient data, no wet lab, no medical claims, no outreach, no external execution.',credits:1500,rigor:{namedEffect:'Synthetic signal reduction',comparisonBaseline:'Versioned baseline fixture',numericThreshold:'25% reduction',fixtureVersion:'onco-signal-fixture/1.0.0',noPatientData:true,noWetLab:true,noMedicalClaims:true,wrongIf:'The modeled reduction is less than 25%.'}};

async function prepReviewer(x:{identity:Identity;token:string}){await req('PATCH','/api/me',{token:x.token,body:{credentials:'Qualified synthetic research reviewer',reviewStatement:'I check methods, conflicts, boundaries, and reproducibility limits.'}});return x;}
async function prereg(token:string,id:string){return req('POST',`/api/pots/${id}/preregister`,{token,idem:'pre-'+Math.random()});}
const reviewBody=(decision:'approve'|'return',rationale:string)=>({decision,rationale,conflictDeclaration:'No financial, personal, or professional conflict.'});

async function makePot(token:string,input=fullPot){
  const r=await req('POST','/api/pots',{token,body:input,idem:'create-'+Math.random()});
  expect(r.status).toBe(201);
  return(r.body as {pot:PotView}).pot;
}

describe('identities',()=>{
  it('creates an identity and authenticates its token',async()=>{
    const{token}=await makeIdentity('night-owl-7','creator');
    const r=await req('GET','/api/pots',{token});
    expect(r.status).toBe(200);
  });
  it('rejects requests without a token',async()=>{
    expect((await req('GET','/api/pots')).status).toBe(401);
  });
  it('rejects a bogus token',async()=>{
    expect((await req('GET','/api/pots',{token:'ptk_nope'})).status).toBe(401);
  });
  it('rejects handles with emails or bad characters',async()=>{
    expect((await req('POST','/api/identities',{body:{handle:'someone@example.com',role:'creator'}})).status).toBe(400);
    expect((await req('POST','/api/identities',{body:{handle:'ab',role:'creator'}})).status).toBe(400);
  });
  it('rejects unknown roles',async()=>{
    expect((await req('POST','/api/identities',{body:{handle:'fine-handle',role:'admin'}})).status).toBe(400);
  });
});

describe('pots and drafts',()=>{
  it('seeds synthetic fixture pots',async()=>{
    const{token}=await makeIdentity('someone-1','creator');
    const r=await req('GET','/api/pots',{token});
    const pots=(r.body as {pots:PotView[]}).pots;
    expect(pots.length).toBeGreaterThanOrEqual(4);
    expect(pots.every(p=>p.source==='fixture')).toBe(true);
  });
  it('only creator identities can open pots',async()=>{
    const rev=await makeIdentity('reviewer-x','scientific-reviewer');
    expect((await req('POST','/api/pots',{token:rev.token,body:fullPot})).status).toBe(403);
  });
  it('owner edits a draft, stranger cannot',async()=>{
    const c=await makeIdentity('creator-a','creator');
    const other=await makeIdentity('creator-b','creator');
    const pot=await makePot(c.token);
    expect((await req('PATCH',`/api/pots/${pot.id}`,{token:c.token,body:{...fullPot,title:'Renamed'}})).status).toBe(200);
    expect((await req('PATCH',`/api/pots/${pot.id}`,{token:other.token,body:{...fullPot,title:'Hijack'}})).status).toBe(403);
  });
  it('rejects bad credit ceilings and unknown categories',async()=>{
    const c=await makeIdentity('creator-c','creator');
    expect((await req('POST','/api/pots',{token:c.token,body:{...fullPot,credits:50}})).status).toBe(400);
    expect((await req('POST','/api/pots',{token:c.token,body:{...fullPot,category:'Astrology'}})).status).toBe(400);
  });
  it('rejects unknown simulation models and requires one before submission',async()=>{
    const c=await makeIdentity('creator-c2','creator');
    expect((await req('POST','/api/pots',{token:c.token,body:{...fullPot,model:'warp-drive'}})).status).toBe(400);
    expect((await req('POST','/api/pots',{token:c.token,body:{...fullPot,model:'legacy-threshold-v0'}})).status).toBe(400);
    const draft=await makePot(c.token,{...fullPot,model:''});
    expect((await prereg(c.token,draft.id)).status).toBe(400);
  });
  it('submit requires complete fields and ownership',async()=>{
    const c=await makeIdentity('creator-d','creator');
    const other=await makeIdentity('creator-e','creator');
    const draft=await makePot(c.token,{...fullPot,hypothesis:''});
    expect((await prereg(c.token,draft.id)).status).toBe(400);
    const pot=await makePot(c.token);
    expect((await prereg(other.token,pot.id)).status).toBe(403);
    await prereg(c.token,pot.id);
    const ok=await req('POST',`/api/pots/${pot.id}/submit`,{token:c.token});
    expect(ok.status).toBe(200);
    expect((ok.body as {pot:PotView}).pot.stage).toBe('scientific');
  });
});

describe('review gates enforced server-side',()=>{
  async function submitted(){
    const c=await makeIdentity('creator-z','creator');
    const pot=await makePot(c.token);
    await prereg(c.token,pot.id);
    await req('POST',`/api/pots/${pot.id}/submit`,{token:c.token});
    return{c,pot};
  }
  it('creator cannot review own pot even with a reviewer identity',async()=>{
    const{c,pot}=await submitted();
    const sci=await prepReviewer(await makeIdentity('sci-1','scientific-reviewer'));
    store.pots.get(pot.id)!.scientificAssignee=sci.identity.id;
    expect((await req('POST',`/api/pots/${pot.id}/reviews`,{token:c.token,body:reviewBody('approve','looks good to me')})).status).toBe(403);
    const ok=await req('POST',`/api/pots/${pot.id}/reviews`,{token:sci.token,body:reviewBody('approve','fixtures check out')});
    expect(ok.status).toBe(200);
    expect((ok.body as {pot:PotView}).pot.stage).toBe('safety');
  });
  it('wrong reviewer role is rejected',async()=>{
    const{pot}=await submitted();
    const safety=await prepReviewer(await makeIdentity('safety-1','safety-reviewer'));
    store.pots.get(pot.id)!.safetyAssignee=safety.identity.id;
    expect((await req('POST',`/api/pots/${pot.id}/reviews`,{token:safety.token,body:reviewBody('approve','premature safety')})).status).toBe(403);
  });
  it('safety gate needs a different identity than scientific gate',async()=>{
    const{pot}=await submitted();
    const sci=await prepReviewer(await makeIdentity('sci-2','scientific-reviewer'));
    store.pots.get(pot.id)!.scientificAssignee=sci.identity.id;
    await req('POST',`/api/pots/${pot.id}/reviews`,{token:sci.token,body:reviewBody('approve','fixtures check out')});
    const again=await req('POST',`/api/pots/${pot.id}/reviews`,{token:sci.token,body:reviewBody('approve','same person twice')});
    expect(again.status).toBe(403);
    const safety=await prepReviewer(await makeIdentity('safety-2','safety-reviewer'));
    store.pots.get(pot.id)!.safetyAssignee=safety.identity.id;
    const ok=await req('POST',`/api/pots/${pot.id}/reviews`,{token:safety.token,body:reviewBody('approve','boundaries hold')});
    expect(ok.status).toBe(200);
    expect((ok.body as {pot:PotView}).pot.stage).toBe('sandbox');
  });
  it('return decision sends the pot back to draft',async()=>{
    const{pot}=await submitted();
    const sci=await prepReviewer(await makeIdentity('sci-3','scientific-reviewer'));
    store.pots.get(pot.id)!.scientificAssignee=sci.identity.id;
    const r=await req('POST',`/api/pots/${pot.id}/reviews`,{token:sci.token,body:reviewBody('return','method needs a null path')});
    expect(r.status).toBe(200);
    expect((r.body as {pot:PotView}).pot.stage).toBe('draft');
  });
  it('rationale is mandatory',async()=>{
    const{pot}=await submitted();
    const sci=await prepReviewer(await makeIdentity('sci-4','scientific-reviewer'));
    store.pots.get(pot.id)!.scientificAssignee=sci.identity.id;
    expect((await req('POST',`/api/pots/${pot.id}/reviews`,{token:sci.token,body:reviewBody('approve','ok')})).status).toBe(400);
  });
  it('fixture pots cannot be edited or submitted by users',async()=>{
    const c=await makeIdentity('creator-f','creator');
    expect((await req('PATCH','/api/pots/pot-fx2',{token:c.token,body:fullPot})).status).toBe(403);
    expect((await req('POST','/api/pots/pot-fx2/submit',{token:c.token})).status).toBe(403);
  });
});

describe('idempotency',()=>{
  it('replayed review returns the stored response without double-applying',async()=>{
    const c=await makeIdentity('creator-g','creator');
    const pot=await makePot(c.token);
    await prereg(c.token,pot.id);
    await req('POST',`/api/pots/${pot.id}/submit`,{token:c.token});
    const sci=await prepReviewer(await makeIdentity('sci-5','scientific-reviewer'));
    store.pots.get(pot.id)!.scientificAssignee=sci.identity.id;
    const body=reviewBody('approve','fixtures check out');
    const first=await req('POST',`/api/pots/${pot.id}/reviews`,{token:sci.token,body,idem:'key-1'});
    const replay=await req('POST',`/api/pots/${pot.id}/reviews`,{token:sci.token,body,idem:'key-1'});
    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(replay.headers?.['x-idempotent-replay']).toBe('true');
    const receipts=(await store.ledger()).filter(r=>r.type==='scientific-approved'&&r.potId===pot.id);
    expect(receipts.length).toBe(1);
  });
});

describe('v0.9 quality signals',()=>{
  it('server blocks preregistration and submission until the entire rigor checklist is complete',async()=>{
    const c=await makeIdentity('rigor-owner','creator');
    const pot=await makePot(c.token,{...fullPot,rigor:{...fullPot.rigor,wrongIf:''}});
    const blocked=await prereg(c.token,pot.id);
    expect(blocked.status).toBe(400);
    expect((blocked.body as {error:string}).error).toContain('what would make me wrong');
    expect((await req('POST',`/api/pots/${pot.id}/submit`,{token:c.token,idem:'rigor-submit-block'})).status).toBe(409);
    await req('PATCH',`/api/pots/${pot.id}`,{token:c.token,body:fullPot});
    const locked=await prereg(c.token,pot.id);
    expect(locked.status).toBe(200);
    expect((locked.body as {pot:PotView}).pot.preregistration?.rigor?.wrongIf).toContain('less than 25%');
  });
  it('derives reviewer reputation from approvals and later replication outcomes',async()=>{
    const creator=await makeIdentity('rep-creator','creator');
    const sci=await prepReviewer(await makeIdentity('rep-sci','scientific-reviewer'));
    const safe=await prepReviewer(await makeIdentity('rep-safe','safety-reviewer'));
    const pot=await makePot(creator.token); await prereg(creator.token,pot.id); await req('POST',`/api/pots/${pot.id}/submit`,{token:creator.token});
    store.pots.get(pot.id)!.scientificAssignee=sci.identity.id;store.pots.get(pot.id)!.safetyAssignee=safe.identity.id;
    await req('POST',`/api/pots/${pot.id}/reviews`,{token:sci.token,body:reviewBody('approve','The locked method and threshold are reviewable.')});
    await req('POST',`/api/pots/${pot.id}/reviews`,{token:safe.token,body:reviewBody('approve','The synthetic-only boundary is explicit and bounded.')});
    const members=await store.listMembers(creator.identity);const sr=members.find(m=>m.id===sci.identity.id)!.reputation!;
    expect(sr.signedReviews).toBe(1);expect(sr.approvedPots).toBe(1);expect(sr.confirmedReplications).toBe(0);expect(sr.failedReplications).toBe(0);
  });
});

describe('integrity ledger',()=>{
  it('receipts are hash-chained and server-signed',async()=>{
    await makeIdentity('creator-h','creator');
    const receipts=await store.ledger();
    expect(receipts.length).toBeGreaterThan(0);
    for(const r of receipts){
      expect(r.hash).toMatch(/^[a-f0-9]{64}$/);
      expect(r.signature).toMatch(/^[a-f0-9]{64}$/);
    }
  });
  it('verify passes on an intact chain',async()=>{
    const c=await makeIdentity('creator-i','creator');
    await makePot(c.token);
    const v=await store.verifyLedger();
    expect(v.valid).toBe(true);
    expect(v.count).toBeGreaterThan(0);
  });
  it('verify detects a tampered receipt payload',async()=>{
    const c=await makeIdentity('creator-j','creator');
    await makePot(c.token);
    (store.receipts[2].payload as {title:string}).title='forged';
    const v=await store.verifyLedger();
    expect(v.valid).toBe(false);
    expect(v.brokenAt).toBe(3);
  });
  it('verify detects a forged signature',async()=>{
    await makeIdentity('creator-k','creator');
    store.receipts[0].signature='0'.repeat(64);
    expect((await store.verifyLedger()).valid).toBe(false);
  });
  it('ledger endpoint requires auth and returns the chain',async()=>{
    const c=await makeIdentity('creator-l','creator');
    expect((await req('GET','/api/ledger')).status).toBe(401);
    const r=await req('GET','/api/ledger',{token:c.token});
    expect(r.status).toBe(200);
    expect((r.body as {receipts:unknown[]}).receipts.length).toBeGreaterThan(0);
    expect((await req('GET','/api/ledger/verify',{token:c.token})).status).toBe(200);
  });
});


describe('isolated sandbox simulation',()=>{
  async function cleared(){
    const c=await makeIdentity('run-creator','creator');
    const pot=await makePot(c.token);
    await prereg(c.token,pot.id);
    await req('POST',`/api/pots/${pot.id}/submit`,{token:c.token});
    const sci=await prepReviewer(await makeIdentity('run-sci','scientific-reviewer'));
    store.pots.get(pot.id)!.scientificAssignee=sci.identity.id;
    await req('POST',`/api/pots/${pot.id}/reviews`,{token:sci.token,body:reviewBody('approve','synthetic fixtures and null path verified')});
    const safe=await prepReviewer(await makeIdentity('run-safe','safety-reviewer'));
    store.pots.get(pot.id)!.safetyAssignee=safe.identity.id;
    await req('POST',`/api/pots/${pot.id}/reviews`,{token:safe.token,body:reviewBody('approve','bounded synthetic execution only')});
    return{c,pot};
  }
  it('blocks runs before both gates clear',async()=>{
    const c=await makeIdentity('early-runner','creator');const pot=await makePot(c.token);
    expect((await req('POST',`/api/pots/${pot.id}/runs`,{token:c.token,body:{seed:'seed-one'}})).status).toBe(409);
  });
  it('launches a deterministic run and preserves a signed artifact receipt',async()=>{
    const{c,pot}=await cleared();
    const r=await req('POST',`/api/pots/${pot.id}/runs`,{token:c.token,body:{seed:'repro-seed-1'},idem:'run-once'});
    expect(r.status).toBe(201);
    const run=(r.body as {run:{artifactHash:string;seed:string;metrics:{deltaPct:number;nullResult:boolean}}}).run;
    expect(run.seed).toBe('repro-seed-1');expect(run.artifactHash).toMatch(/^[a-f0-9]{64}$/);
    expect((run as {modelId?:string}).modelId).toBe('onco-signal-v1');
    expect((await store.ledger()).some(x=>x.type==='sandbox-run-completed'&&x.potId===pot.id&&(x.payload as {modelId?:string}).modelId==='onco-signal-v1')).toBe(true);
    const replay=await req('POST',`/api/pots/${pot.id}/runs`,{token:c.token,body:{seed:'different'},idem:'run-once'});
    expect(replay.headers?.['x-idempotent-replay']).toBe('true');
    const list=await req('GET',`/api/pots/${pot.id}/runs`,{token:c.token});
    expect((list.body as {runs:unknown[]}).runs).toHaveLength(1);
    expect((await store.ledger()).filter(x=>x.type==='sandbox-run-completed'&&x.potId===pot.id)).toHaveLength(1);
  });
  it('rejects other identities and unsafe seed formats',async()=>{
    const{c,pot}=await cleared();const other=await makeIdentity('other-creator','creator');
    expect((await req('POST',`/api/pots/${pot.id}/runs`,{token:other.token,body:{seed:'seed-one'}})).status).toBe(403);
    expect((await req('POST',`/api/pots/${pot.id}/runs`,{token:c.token,body:{seed:'BAD SEED!'}})).status).toBe(400);
  });
});

describe('v0.6 owner invites and reviewer assignments',()=>{
  it('makes the first real identity owner and closes public signup',async()=>{
    const owner=await makeIdentity('community-owner','creator');
    expect(owner.identity.isOwner).toBe(true);
    expect((await req('POST','/api/identities',{body:{handle:'uninvited',role:'creator'}})).status).toBe(403);
  });
  it('redeems one-time owner invites into persistent people',async()=>{
    const owner=await makeIdentity('owner-one','creator');
    const created=await req('POST','/api/invites',{token:owner.token,body:{handle:'science-human',role:'scientific-reviewer'}});
    expect(created.status).toBe(201);const code=(created.body as {invite:{code:string}}).invite.code;
    const joined=await req('POST','/api/invites/redeem',{body:{code}});expect(joined.status).toBe(201);
    expect((joined.body as {identity:Identity}).identity.handle).toBe('science-human');
    expect((await req('POST','/api/invites/redeem',{body:{code}})).status).toBe(400);
  });
  it('requires owner assignment and only lets each assigned human move their gate',async()=>{
    const owner=await makeIdentity('owner-two','creator');const pot=await makePot(owner.token);await prereg(owner.token,pot.id);await req('POST',`/api/pots/${pot.id}/submit`,{token:owner.token});
    async function invite(handle:string,role:'scientific-reviewer'|'safety-reviewer'){
      const x=await req('POST','/api/invites',{token:owner.token,body:{handle,role}});const code=(x.body as {invite:{code:string}}).invite.code;return(await req('POST','/api/invites/redeem',{body:{code}})).body as {identity:Identity;token:string};
    }
    const sci=await prepReviewer(await invite('assigned-science','scientific-reviewer')),sci2=await prepReviewer(await invite('other-science','scientific-reviewer')),safe=await prepReviewer(await invite('assigned-safety','safety-reviewer'));
    expect((await req('POST',`/api/pots/${pot.id}/reviews`,{token:sci.token,body:reviewBody('approve','reviewed synthetic evidence')})).status).toBe(403);
    const assigned=await req('POST',`/api/pots/${pot.id}/assignments`,{token:owner.token,body:{scientificReviewerId:sci.identity.id,safetyReviewerId:safe.identity.id}});expect(assigned.status).toBe(200);
    expect((await req('POST',`/api/pots/${pot.id}/reviews`,{token:sci2.token,body:reviewBody('approve','not my assigned review')})).status).toBe(403);
    expect((await req('POST',`/api/pots/${pot.id}/reviews`,{token:sci.token,body:reviewBody('approve','reviewed synthetic evidence')})).status).toBe(200);
    expect((await req('POST',`/api/pots/${pot.id}/reviews`,{token:safe.token,body:reviewBody('approve','reviewed safety boundary')})).status).toBe(200);
  });
});


describe('v0.7 trust hardening',()=>{
  it('locks preregistration before submission and prevents post-lock edits',async()=>{
    const c=await makeIdentity('prereg-owner','creator');const pot=await makePot(c.token);
    expect((await req('POST',`/api/pots/${pot.id}/submit`,{token:c.token})).status).toBe(409);
    const locked=await prereg(c.token,pot.id);expect(locked.status).toBe(200);
    const p=(locked.body as {pot:PotView}).pot;expect(p.evidenceTier).toBe('preregistered');expect(p.preregistration?.thresholdPct).toBe(-25);
    expect((await req('PATCH',`/api/pots/${pot.id}`,{token:c.token,body:{...fullPot,hypothesis:'Changed after seeing results'}})).status).toBe(403);
    expect((await prereg(c.token,pot.id)).status).toBe(403);
    const receipts=await store.ledger();expect(receipts.some(r=>r.type==='preregistration-locked'&&r.potId===pot.id)).toBe(true);
  });
  it('requires reviewer profile and conflict declaration, then records both',async()=>{
    const c=await makeIdentity('accountable-owner','creator');const pot=await makePot(c.token);await prereg(c.token,pot.id);await req('POST',`/api/pots/${pot.id}/submit`,{token:c.token});
    const sci=await makeIdentity('accountable-sci','scientific-reviewer');store.pots.get(pot.id)!.scientificAssignee=sci.identity.id;
    expect((await req('POST',`/api/pots/${pot.id}/reviews`,{token:sci.token,body:reviewBody('approve','method and null path checked')})).status).toBe(403);
    await prepReviewer(sci);
    expect((await req('POST',`/api/pots/${pot.id}/reviews`,{token:sci.token,body:{decision:'approve',rationale:'method and null path checked',conflictDeclaration:''}})).status).toBe(400);
    expect((await req('POST',`/api/pots/${pot.id}/reviews`,{token:sci.token,body:reviewBody('approve','method and null path checked')})).status).toBe(200);
    const receipt=(await store.ledger()).find(r=>r.type==='scientific-approved'&&r.potId===pot.id)!;expect((receipt.payload as {conflictDeclaration:string}).conflictDeclaration).toContain('No financial');
  });
});


describe('v0.8 independent replication',()=>{
  async function clearedPot(){
    const c=await makeIdentity('rep-owner','creator');
    const pot=await makePot(c.token);
    await prereg(c.token,pot.id);
    await req('POST',`/api/pots/${pot.id}/submit`,{token:c.token});
    const sci=await prepReviewer(await makeIdentity('rep-sci','scientific-reviewer'));
    store.pots.get(pot.id)!.scientificAssignee=sci.identity.id;
    await req('POST',`/api/pots/${pot.id}/reviews`,{token:sci.token,body:reviewBody('approve','synthetic fixtures and null path verified')});
    const safe=await prepReviewer(await makeIdentity('rep-safe','safety-reviewer'));
    store.pots.get(pot.id)!.safetyAssignee=safe.identity.id;
    await req('POST',`/api/pots/${pot.id}/reviews`,{token:safe.token,body:reviewBody('approve','bounded synthetic execution only')});
    const replicator=await makeIdentity('rep-indie','creator');
    return{c,pot,replicator};
  }
  async function originalRun(token:string,potId:string,seed='orig-seed-1'){
    const r=await req('POST',`/api/pots/${potId}/runs`,{token,body:{seed}});
    expect(r.status).toBe(201);
    return(r.body as {run:SandboxRun}).run;
  }
  function probeSeed(pot:PotView,exclude:string[],pred:(m:SandboxRun['metrics'])=>boolean){
    for(let i=0;i<4000;i++){
      const seed='rep-seed-'+i;
      if(exclude.includes(seed))continue;
      const run=simulate(pot as Pot,seed,'run-probe');
      if(pred(run.metrics))return seed;
    }
    throw new Error('no probe seed found');
  }
  const rep=(token:string,potId:string,seed:string,idem?:string,extra:Record<string,unknown>={})=>req('POST',`/api/pots/${potId}/replications`,{token,body:{seed,...extra},idem});

  it('blocks replication before both gates clear',async()=>{
    const c=await makeIdentity('rep-early-c','creator');
    const pot=await makePot(c.token);
    await prereg(c.token,pot.id);
    const other=await makeIdentity('rep-early-o','creator');
    expect((await rep(other.token,pot.id,'rep-seed-1')).status).toBe(409);
  });
  it('requires a locked preregistration (legacy fixture pot is blocked)',async()=>{
    await makeIdentity('rep-first','creator');
    const other=await makeIdentity('rep-fx','creator');
    // pot-fx5 sits in sandbox with no locked preregistration
    const r=await rep(other.token,'pot-fx5','rep-seed-1');
    expect(r.status).toBe(409);
    expect((r.body as {error:string}).error).toContain('preregistration');
  });
  it('requires an original run before anyone can replicate',async()=>{
    const{pot,replicator}=await clearedPot();
    const r=await rep(replicator.token,pot.id,'rep-seed-1');
    expect(r.status).toBe(409);
    expect((r.body as {error:string}).error).toContain('nothing to replicate');
  });
  it('blocks the creator from replicating their own pot',async()=>{
    const{c,pot}=await clearedPot();
    await originalRun(c.token,pot.id);
    const r=await rep(c.token,pot.id,'rep-seed-1');
    expect(r.status).toBe(403);
    expect((r.body as {error:string}).error).toContain('Creators cannot replicate their own pots');
  });
  it('rejects a seed already used on the pot',async()=>{
    const{c,pot,replicator}=await clearedPot();
    await originalRun(c.token,pot.id,'orig-seed-1');
    expect((await rep(replicator.token,pot.id,'orig-seed-1')).status).toBe(409);
  });
  it('pins the locked model and ignores any model override attempt',async()=>{
    const{c,pot,replicator}=await clearedPot();
    const orig=await originalRun(c.token,pot.id);
    const seed=probeSeed(pot,['orig-seed-1'],m=>m.passed===orig.metrics.passed&&m.deltaPct>=orig.metrics.sensitivityLow&&m.deltaPct<=orig.metrics.sensitivityHigh);
    const r=await rep(replicator.token,pot.id,seed,undefined,{model:'rare-fibrosis-v1'});
    expect(r.status).toBe(201);
    const run=(r.body as {run:SandboxRun}).run;
    expect(run.modelId).toBe('onco-signal-v1');
    expect(run.metrics.thresholdPct).toBe(-25);
  });
  it('a confirming replication upgrades the tier and signs both receipts',async()=>{
    const{c,pot,replicator}=await clearedPot();
    const orig=await originalRun(c.token,pot.id);
    const seed=probeSeed(pot,['orig-seed-1'],m=>m.passed===orig.metrics.passed&&m.deltaPct>=orig.metrics.sensitivityLow&&m.deltaPct<=orig.metrics.sensitivityHigh);
    const r=await rep(replicator.token,pot.id,seed,'rep-idem-1');
    expect(r.status).toBe(201);
    const body=r.body as {run:SandboxRun;pot:PotView;originalRun:SandboxRun};
    expect(body.run.kind).toBe('replication');
    expect(body.run.confirmsOriginal).toBe(true);
    expect(body.run.originalRunId).toBe(orig.id);
    expect(body.run.runnerHandle).toBe('rep-indie');
    expect(body.pot.evidenceTier).toBe('independently-replicated');
    const receipts=await store.ledger();
    expect(receipts.some(x=>x.type==='replication-completed'&&x.potId===pot.id&&(x.payload as {confirmsOriginal:boolean}).confirmsOriginal===true)).toBe(true);
    expect(receipts.some(x=>x.type==='evidence-tier-upgraded'&&x.potId===pot.id)).toBe(true);
    const list=await req('GET',`/api/pots/${pot.id}/replications`,{token:replicator.token});
    expect((list.body as {runs:SandboxRun[]}).runs).toHaveLength(1);
    const replay=await rep(replicator.token,pot.id,seed,'rep-idem-1');
    expect(replay.headers?.['x-idempotent-replay']).toBe('true');
    expect((await store.ledger()).filter(x=>x.type==='replication-completed'&&x.potId===pot.id)).toHaveLength(1);
    expect((await store.verifyLedger()).valid).toBe(true);
  });
  it('the badge follows the weight of evidence - drops on ties, returns when confirmations pull ahead',async()=>{
    const{c,pot,replicator}=await clearedPot();
    const orig=await originalRun(c.token,pot.id);
    const used=['orig-seed-1'];
    const confirms=(m:SandboxRun['metrics'])=>m.passed===orig.metrics.passed&&m.deltaPct>=orig.metrics.sensitivityLow&&m.deltaPct<=orig.metrics.sensitivityHigh;
    const fails=(m:SandboxRun['metrics'])=>!confirms(m);
    const c1=probeSeed(pot,used,confirms);used.push(c1);
    const c2=probeSeed(pot,used,confirms);used.push(c2);
    const c3=probeSeed(pot,used,confirms);used.push(c3);
    const c4=probeSeed(pot,used,confirms);used.push(c4);
    const f1=probeSeed(pot,used,fails);used.push(f1);
    const f2=probeSeed(pot,used,fails);used.push(f2);
    const f3=probeSeed(pot,used,fails);used.push(f3);
    const tierOf=async(seed:string,idem:string)=>{const r=await rep(replicator.token,pot.id,seed,idem);expect(r.status).toBe(201);return(r.body as {pot:PotView}).pot.evidenceTier;};
    const upgrades=async()=>(await store.ledger()).filter(x=>x.type==='evidence-tier-upgraded'&&x.potId===pot.id).length;
    const withdrawals=async()=>(await store.ledger()).filter(x=>x.type==='evidence-tier-withdrawn'&&x.potId===pot.id).length;
    // 1-0: confirmations lead -> badge earned
    expect(await tierOf(c1,'w-c1')).toBe('independently-replicated');
    expect(await upgrades()).toBe(1);
    // 2-0: still leading -> holds, no duplicate upgrade receipt
    expect(await tierOf(c2,'w-c2')).toBe('independently-replicated');
    expect(await upgrades()).toBe(1);
    // 2-1: confirmations still ahead -> holds
    expect(await tierOf(f1,'w-f1')).toBe('independently-replicated');
    expect(await withdrawals()).toBe(0);
    // 2-2: failures tie -> badge drops automatically
    expect(await tierOf(f2,'w-f2')).toBe('preregistered');
    expect(await withdrawals()).toBe(1);
    // 2-3: failures ahead -> stays withdrawn, no duplicate withdrawal receipt
    expect(await tierOf(f3,'w-f3')).toBe('preregistered');
    expect(await withdrawals()).toBe(1);
    // 3-3: a confirmation only re-ties -> still withdrawn
    expect(await tierOf(c3,'w-c3')).toBe('preregistered');
    expect(await upgrades()).toBe(1);
    // 4-3: confirmations pull ahead -> badge returns
    expect(await tierOf(c4,'w-c4')).toBe('independently-replicated');
    expect(await upgrades()).toBe(2);
    // full history visible and ledger intact
    const all=await req('GET',`/api/pots/${pot.id}/replications`,{token:replicator.token});
    expect((all.body as {runs:SandboxRun[]}).runs).toHaveLength(7);
    expect((await store.verifyLedger()).valid).toBe(true);
  });
  it('a withdrawal receipt records the tally and reason on the signed ledger',async()=>{
    const{c,pot,replicator}=await clearedPot();
    const orig=await originalRun(c.token,pot.id);
    const confirms=(m:SandboxRun['metrics'])=>m.passed===orig.metrics.passed&&m.deltaPct>=orig.metrics.sensitivityLow&&m.deltaPct<=orig.metrics.sensitivityHigh;
    const cSeed=probeSeed(pot,['orig-seed-1'],confirms);
    const fSeed=probeSeed(pot,['orig-seed-1',cSeed],m=>!confirms(m));
    await rep(replicator.token,pot.id,cSeed);
    expect((await rep(replicator.token,pot.id,fSeed)).status).toBe(201);
    const receipt=(await store.ledger()).find(x=>x.type==='evidence-tier-withdrawn'&&x.potId===pot.id)!;
    const payload=receipt.payload as {from:string;to:string;tally:{confirming:number;failed:number};note:string};
    expect(payload.from).toBe('independently-replicated');
    expect(payload.to).toBe('preregistered');
    expect(payload.tally).toEqual({total:2,confirming:1,failed:1});
    expect(payload.note).toContain('tie or outnumber');
    expect((await store.verifyLedger()).valid).toBe(true);
  });
  it('a mismatching replication stays visible as failed and never upgrades the tier',async()=>{
    const{c,pot,replicator}=await clearedPot();
    const orig=await originalRun(c.token,pot.id);
    const seed=probeSeed(pot,['orig-seed-1'],m=>m.passed!==orig.metrics.passed);
    const r=await rep(replicator.token,pot.id,seed);
    expect(r.status).toBe(201);
    const body=r.body as {run:SandboxRun;pot:PotView};
    expect(body.run.confirmsOriginal).toBe(false);
    expect(body.pot.evidenceTier).toBe('preregistered');
    const receipts=await store.ledger();
    const rec=receipts.find(x=>x.type==='replication-completed'&&x.potId===pot.id)!;
    expect((rec.payload as {confirmsOriginal:boolean}).confirmsOriginal).toBe(false);
    expect((rec.payload as {basis:string}).basis).toContain('Classification differs');
    expect(receipts.some(x=>x.type==='evidence-tier-upgraded'&&x.potId===pot.id)).toBe(false);
    const all=await req('GET',`/api/pots/${pot.id}/runs`,{token:replicator.token});
    expect((all.body as {runs:SandboxRun[]}).runs.filter(x=>x.kind==='replication')).toHaveLength(1);
    expect((await store.verifyLedger()).valid).toBe(true);
  });
});
