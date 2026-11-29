import {Store} from './store.js';
import {GateError,cleanPotInput,validateHandle,validateRole} from '../shared/gates.js';
import {Identity} from '../shared/types.js';

export interface ApiRequest{method:string;path:string;headers:Record<string,string|string[]|undefined>;body?:unknown}
export interface ApiResponse{status:number;body:unknown;headers?:Record<string,string>}
const json=(status:number,body:unknown,headers?:Record<string,string>):ApiResponse=>({status,body,headers});
const err=(status:number,message:string):ApiResponse=>json(status,{error:message});

async function authed(req:ApiRequest,store:Store):Promise<Identity>{
  const raw=req.headers['authorization'];
  const header=Array.isArray(raw)?raw[0]:raw;
  const token=header?.startsWith('Bearer ')?header.slice(7):'';
  const identity=token?await store.authenticate(token):null;
  if(!identity)throw new GateError(401,'A valid identity token is required. Create or select an identity first.');
  return identity;
}

export async function handleRequest(req:ApiRequest,store:Store):Promise<ApiResponse>{
  const seg=req.path.split('/').filter(Boolean);
  if(seg[0]!=='api')return err(404,'Not found.');
  const m=req.method;
  try{
    if(m==='GET'&&seg.length===2&&seg[1]==='health')return json(200,{ok:true,store:store.kind});
    if(m==='POST'&&seg.length===2&&seg[1]==='identities'){
      // Alpha self-registration stays closed on the public launch domain unless explicitly opened.
      if(process.env.ALPHA_OPEN_REGISTRATION!=='true')return err(403,'Identity registration is closed.');
      const body=(req.body??{}) as Record<string,unknown>;
      const handle=validateHandle(body.handle);
      const role=validateRole(body.role);
      const{identity,token}=await store.createIdentity(handle,role);
      return json(201,{identity,token});
    }
    if(m==='POST'&&seg.length===3&&seg[1]==='invites'&&seg[2]==='redeem'){
      const body=(req.body??{}) as Record<string,unknown>;return json(201,await store.redeemInvite(typeof body.code==='string'?body.code.trim():''));
    }
    const identity=await authed(req,store);
    if(m==='GET'&&seg.length===2&&seg[1]==='me')return json(200,{identity});
    if(m==='PATCH'&&seg.length===2&&seg[1]==='me'){const body=(req.body??{}) as Record<string,unknown>;return json(200,{identity:await store.updateProfile(identity,typeof body.credentials==='string'?body.credentials:'',typeof body.reviewStatement==='string'?body.reviewStatement:'')});}
    if(m==='GET'&&seg.length===2&&seg[1]==='members')return json(200,{members:await store.listMembers(identity)});
    if(m==='GET'&&seg.length===2&&seg[1]==='invites')return json(200,{invites:await store.listInvites(identity)});
    if(m==='POST'&&seg.length===2&&seg[1]==='invites'){const body=(req.body??{}) as Record<string,unknown>;const handle=validateHandle(body.handle);const role=validateRole(body.role);return json(201,{invite:await store.createInvite(identity,handle,role)});}
    if(m==='GET'&&seg.length===2&&seg[1]==='pots')return json(200,{pots:await store.listPots()});
    if(m==='POST'&&seg.length===2&&seg[1]==='pots'){
      return await withIdempotency(req,store,async()=>{
        const input=cleanPotInput((req.body??{}) as Record<string,never>);
        const pot=await store.createPot(identity,input);
        return json(201,{pot});
      });
    }
    if(seg.length>=3&&seg[1]==='pots'){
      const id=decodeURIComponent(seg[2]);
      if(m==='GET'&&seg.length===3){
        const pot=await store.getPot(id);
        return pot?json(200,{pot}):err(404,'Pot not found.');
      }
      if(m==='PATCH'&&seg.length===3){
        const input=cleanPotInput((req.body??{}) as Record<string,never>);
        return json(200,{pot:await store.updateDraft(identity,id,input)});
      }
      if(m==='POST'&&seg.length===4&&seg[3]==='preregister'){return await withIdempotency(req,store,async()=>json(200,{pot:await store.preregisterPot(identity,id)}));}
      if(m==='POST'&&seg.length===4&&seg[3]==='submit'){
        return await withIdempotency(req,store,async()=>json(200,{pot:await store.submitPot(identity,id)}));
      }
      if(m==='GET'&&seg.length===4&&seg[3]==='runs')return json(200,{runs:await store.listRuns(id)});
      if(m==='GET'&&seg.length===4&&seg[3]==='replications')return json(200,{runs:await store.listReplications(id)});
      if(m==='POST'&&seg.length===4&&seg[3]==='replications'){
        return await withIdempotency(req,store,async()=>{
          const body=(req.body??{}) as Record<string,unknown>;
          return json(201,await store.launchReplication(identity,id,typeof body.seed==='string'?body.seed:''));
        });
      }
      if(m==='POST'&&seg.length===4&&seg[3]==='runs'){
        return await withIdempotency(req,store,async()=>{
          const body=(req.body??{}) as Record<string,unknown>;
          return json(201,{run:await store.launchRun(identity,id,typeof body.seed==='string'?body.seed:'')});
        });
      }
      if(m==='POST'&&seg.length===4&&seg[3]==='assignments'){
        const body=(req.body??{}) as Record<string,unknown>;return json(200,{pot:await store.assignReviewers(identity,id,{scientificReviewerId:typeof body.scientificReviewerId==='string'?body.scientificReviewerId:'',safetyReviewerId:typeof body.safetyReviewerId==='string'?body.safetyReviewerId:''})});
      }
      if(m==='POST'&&seg.length===4&&seg[3]==='reviews'){
        return await withIdempotency(req,store,async()=>{
          const body=(req.body??{}) as Record<string,unknown>;
          const decision=body.decision==='approve'||body.decision==='return'?body.decision:undefined;
          const rationale=typeof body.rationale==='string'?body.rationale:'';
          const conflictDeclaration=typeof body.conflictDeclaration==='string'?body.conflictDeclaration:'';
          if(!decision)throw new GateError(400,'Decision must be approve or return.');
          return json(200,{pot:await store.reviewPot(identity,id,decision,rationale,conflictDeclaration)});
        });
      }
    }
    if(m==='GET'&&seg.length===2&&seg[1]==='ledger')return json(200,{receipts:await store.ledger()});
    if(m==='GET'&&seg.length===3&&seg[1]==='ledger'&&seg[2]==='verify')return json(200,await store.verifyLedger());
    return err(404,'Not found.');
  }catch(e){
    if(e instanceof GateError)return err(e.status,e.message);
    throw e;
  }
}

async function withIdempotency(req:ApiRequest,store:Store,run:()=>Promise<ApiResponse>):Promise<ApiResponse>{
  const raw=req.headers['idempotency-key'];
  const key=(Array.isArray(raw)?raw[0]:raw)?.slice(0,80);
  if(!key)return run();
  const hit=await store.getIdempotent(key);
  if(hit)return{status:hit.status,body:hit.body,headers:{'x-idempotent-replay':'true'}};
  const res=await run();
  if(res.status<500)await store.setIdempotent(key,{status:res.status,body:res.body});
  return res;
}
