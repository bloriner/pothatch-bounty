import {Identity,Pot,PotInput,ReviewDecision,SandboxRun,CATEGORIES} from '../shared/types.js';
import {modelById} from './models.js';
export const MIN_CREDITS=100;
export const MAX_CREDITS=10000;
export class GateError extends Error{status:number;constructor(status:number,message:string){super(message);this.name='GateError';this.status=status}}
export function validateHandle(raw:unknown):string{
  if(typeof raw!=='string') throw new GateError(400,'Handle is required.');
  const handle=raw.trim().toLowerCase();
  if(handle.length<3||handle.length>24) throw new GateError(400,'Handle must be 3-24 characters.');
  if(!/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(handle)) throw new GateError(400,'Handle may use lowercase letters, numbers, and dashes only. No emails or real names.');
  return handle;
}
export function validateRole(raw:unknown):'creator'|'scientific-reviewer'|'safety-reviewer'{
  if(raw==='creator'||raw==='scientific-reviewer'||raw==='safety-reviewer') return raw;
  throw new GateError(400,'Role must be creator, scientific-reviewer, or safety-reviewer.');
}
export function cleanPotInput(raw:Partial<PotInput>):PotInput{
  const s=(v:unknown)=>typeof v==='string'?v.trim():'';
  const credits=Number(raw.credits);
  if(!Number.isInteger(credits)||credits<MIN_CREDITS||credits>MAX_CREDITS) throw new GateError(400,`Credits must be a whole number between ${MIN_CREDITS} and ${MAX_CREDITS}.`);
  const category=s(raw.category);
  if(category&&!CATEGORIES.includes(category)) throw new GateError(400,'Unknown research category.');
  const model=s(raw.model);
  if(model&&!modelById(model)?.selectable) throw new GateError(400,'Unknown simulation model. Pick one from the simulation library.');
  const rr=(raw as PotInput).rigor??({} as PotInput['rigor']);
  const rigor={namedEffect:s(rr.namedEffect).slice(0,300),comparisonBaseline:s(rr.comparisonBaseline).slice(0,300),numericThreshold:s(rr.numericThreshold).slice(0,120),fixtureVersion:s(rr.fixtureVersion).slice(0,120),noPatientData:rr.noPatientData===true,noWetLab:rr.noWetLab===true,noMedicalClaims:rr.noMedicalClaims===true,wrongIf:s(rr.wrongIf).slice(0,1000)};
  return{title:s(raw.title).slice(0,120),category,model,pathway:s(raw.pathway).slice(0,120),hypothesis:s(raw.hypothesis).slice(0,2000),method:s(raw.method).slice(0,2000),exclusions:s(raw.exclusions).slice(0,2000),credits,rigor};
}
export function completeness(p:PotInput):string[]{
  const missing:string[]=[];
  if(!p.title)missing.push('title');
  if(!p.category)missing.push('category');
  if(!p.model)missing.push('simulation model');
  if(!p.pathway)missing.push('pathway');
  if(!p.hypothesis)missing.push('hypothesis');
  if(!p.method)missing.push('method');
  if(!p.exclusions)missing.push('exclusions');
  if(!p.rigor?.namedEffect)missing.push('named effect');
  if(!p.rigor?.comparisonBaseline)missing.push('comparison / baseline');
  if(!p.rigor?.numericThreshold)missing.push('numeric threshold');
  if(!p.rigor?.fixtureVersion)missing.push('model fixture version');
  if(!p.rigor?.noPatientData||!p.rigor?.noWetLab||!p.rigor?.noMedicalClaims)missing.push('all three safety exclusions');
  if(!p.rigor?.wrongIf)missing.push('what would make me wrong');
  return missing;
}
export function canEditDraft(identity:Identity,pot:Pot):boolean{return pot.stage==='draft'&&!pot.preregistration&&pot.creatorId===identity.id&&pot.source==='user'}
export function canSubmit(identity:Identity,pot:Pot):boolean{return pot.stage==='draft'&&pot.creatorId===identity.id&&pot.source==='user'&&completeness(pot).length===0}
export function reviewBlock(identity:Identity,pot:Pot):string|null{
  if(pot.stage==='draft')return'This pot is still a draft. Only its creator can submit it.';
  if(pot.stage==='sandbox')return'This pot already cleared both gates.';
  if(identity.id===pot.creatorId)return'Creators cannot review their own pots. Identity separation is enforced server-side.';
  if(pot.stage==='scientific'){
    if(identity.role!=='scientific-reviewer')return'The scientific gate needs an independent scientific-reviewer identity.';
    if(!pot.scientificAssignee)return'An owner must assign the scientific reviewer before this gate can move.';
    if(identity.id!==pot.scientificAssignee)return`This gate is assigned to a different scientific reviewer.`;
    return null;
  }
  if(identity.role!=='safety-reviewer')return'The safety gate needs an independent safety-reviewer identity.';
  if(!pot.safetyAssignee)return'An owner must assign the safety reviewer before this gate can move.';
  if(identity.id!==pot.safetyAssignee)return`This gate is assigned to a different safety reviewer.`;
  if(pot.scientificReviewer===identity.id)return'Safety review must come from a different identity than the scientific review.';
  return null;
}
export function assertReview(identity:Identity,pot:Pot,decision:ReviewDecision,rationale:string):void{
  const blocked=reviewBlock(identity,pot);
  if(blocked)throw new GateError(403,blocked);
  if(decision!=='approve'&&decision!=='return')throw new GateError(400,'Decision must be approve or return.');
  if(!rationale||rationale.trim().length<12)throw new GateError(400,'A written rationale of at least 12 characters is required for the record.');
}

export function replicationBlock(identity:Identity,pot:Pot,hasOriginal:boolean):string|null{
  if(pot.stage!=='sandbox')return'This pot has not cleared both review gates.';
  if(!pot.preregistration)return'This pot has no locked preregistration. Independent replication requires a hypothesis, method, model, and threshold locked before any run.';
  if(!hasOriginal)return'The creator has not completed an original run yet. There is nothing to replicate.';
  if(identity.id===pot.creatorId)return'Creators cannot replicate their own pots. Independence is enforced server-side.';
  return null;
}

export interface ReplicationTally{total:number;confirming:number;failed:number}
export function replicationTally(runs:SandboxRun[]):ReplicationTally{
  const reps=runs.filter(r=>r.kind==='replication');
  const confirming=reps.filter(r=>r.confirmsOriginal===true).length;
  return{total:reps.length,confirming,failed:reps.length-confirming};
}
// The Independently replicated badge follows the weight of evidence: confirming
// replications ahead of failed ones earns and keeps the badge; failures tied
// with or ahead of confirmations withdraw it automatically. Every replication,
// upgrade, and withdrawal is written to the ledger - nothing is ever hidden.
export function replicationTierDecision(pot:Pot,tally:ReplicationTally):'upgrade'|'withdraw'|null{
  if(pot.evidenceTier==='lab-verified')return null;
  const held=pot.evidenceTier==='independently-replicated';
  if(!held&&tally.confirming>0&&tally.confirming>tally.failed)return 'upgrade';
  if(held&&tally.failed>=tally.confirming)return 'withdraw';
  return null;
}
