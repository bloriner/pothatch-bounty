import {AssignmentInput,Identity,Invite,LedgerVerification,Pot,PotInput,PotView,Receipt,ReviewDecision,Role,SandboxRun} from '../shared/types.js';
export interface Store{
  kind:string;
  createIdentity(handle:string,role:Role):Promise<{identity:Identity;token:string}>;
  listMembers(identity:Identity):Promise<Identity[]>;
  createInvite(owner:Identity,handle:string,role:Role):Promise<Invite>;
  listInvites(owner:Identity):Promise<Invite[]>;
  redeemInvite(code:string):Promise<{identity:Identity;token:string}>;
  authenticate(token:string):Promise<Identity|null>;
  listPots():Promise<PotView[]>;
  getPot(id:string):Promise<PotView|null>;
  createPot(creator:Identity,input:PotInput):Promise<PotView>;
  updateDraft(identity:Identity,id:string,input:PotInput):Promise<PotView>;
  submitPot(identity:Identity,id:string):Promise<PotView>;
  assignReviewers(identity:Identity,id:string,input:AssignmentInput):Promise<PotView>;
  updateProfile(identity:Identity,credentials:string,reviewStatement:string):Promise<Identity>;
  preregisterPot(identity:Identity,id:string):Promise<PotView>;
  reviewPot(identity:Identity,id:string,decision:ReviewDecision,rationale:string,conflictDeclaration:string):Promise<PotView>;
  ledger():Promise<Receipt[]>;
  verifyLedger():Promise<LedgerVerification>;
  listRuns(potId:string):Promise<SandboxRun[]>;
  launchRun(identity:Identity,potId:string,seed:string):Promise<SandboxRun>;
  listReplications(potId:string):Promise<SandboxRun[]>;
  launchReplication(identity:Identity,potId:string,seed:string):Promise<{run:SandboxRun;pot:PotView;originalRun:SandboxRun}>;
  getIdempotent(key:string):Promise<{status:number;body:unknown}|null>;
  setIdempotent(key:string,value:{status:number;body:unknown}):Promise<void>;
}
export function toView(pot:Pot,handles:Map<string,string>):PotView{
  return{...pot,creatorHandle:handles.get(pot.creatorId)??pot.creatorId,
    scientificAssigneeHandle:pot.scientificAssignee?handles.get(pot.scientificAssignee)??pot.scientificAssignee:undefined,
    safetyAssigneeHandle:pot.safetyAssignee?handles.get(pot.safetyAssignee)??pot.safetyAssignee:undefined,
    scientificReviewerHandle:pot.scientificReviewer?handles.get(pot.scientificReviewer)??pot.scientificReviewer:undefined,
    safetyReviewerHandle:pot.safetyReviewer?handles.get(pot.safetyReviewer)??pot.safetyReviewer:undefined};
}
