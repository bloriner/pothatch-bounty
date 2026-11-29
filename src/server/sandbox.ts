import {createHash} from 'node:crypto';
import {Pot,SandboxMetrics,SandboxRun} from '../shared/types.js';
import {LEGACY_MODEL,SimModel,modelById} from '../shared/models.js';

export const ENGINE_VERSION='pothatch-sim/0.5';
const LEGACY_ENGINE='pothatch-sim/0.4';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const unit=(h:string,offset:number)=>parseInt(h.slice(offset,offset+8),16)/0xffffffff;

export function validateSeed(raw:unknown):string{
  if(typeof raw!=='string')throw new Error('A reproducibility seed is required.');
  const seed=raw.trim().toLowerCase();
  if(!/^[a-z0-9][a-z0-9-]{2,39}$/.test(seed))throw new Error('Seed must be 3-40 lowercase letters, numbers, or dashes.');
  return seed;
}

export function resolveModel(pot:Pot):SimModel{
  if(!pot.model)return LEGACY_MODEL;
  return modelById(pot.model)??LEGACY_MODEL;
}

// Per-model synthetic parameter envelopes. Every value is fixture math, not
// clinical data: baseline range, modeled-delta range, and sensitivity spread.
interface ModelParams{baseLow:number;baseSpan:number;deltaStart:number;deltaSpan:number;sensBase:number;sensSpan:number}
const PARAMS:Record<string,ModelParams>={
  'onco-signal-v1':{baseLow:58,baseSpan:30,deltaStart:-12,deltaSpan:26,sensBase:2.4,sensSpan:4.6},
  'rare-fibrosis-v1':{baseLow:34,baseSpan:22,deltaStart:-8,deltaSpan:24,sensBase:1.8,sensSpan:4.2},
  'cardio-adherence-v1':{baseLow:47,baseSpan:26,deltaStart:-6,deltaSpan:20,sensBase:1.5,sensSpan:3.8},
  'neuro-aggregation-v1':{baseLow:29,baseSpan:24,deltaStart:-7,deltaSpan:23,sensBase:2.1,sensSpan:4.4},
  'id-resistance-v1':{baseLow:52,baseSpan:28,deltaStart:-14,deltaSpan:32,sensBase:2.8,sensSpan:5.2},
};

export function simulate(pot:Pot,seed:string,id:string,startedAt=new Date().toISOString()):SandboxRun{
  const model=resolveModel(pot);
  if(model.id===LEGACY_MODEL.id)return legacySimulate(pot,seed,id,startedAt,model);
  const p=PARAMS[model.id]??PARAMS['rare-fibrosis-v1'];
  const input=JSON.stringify({potId:pot.id,title:pot.title,hypothesis:pot.hypothesis,method:pot.method,seed,engine:ENGINE_VERSION,modelId:model.id,modelVersion:model.version,fixture:model.fixtureVersion});
  const digest=hash(input);
  const baseline=Number((p.baseLow+unit(digest,0)*p.baseSpan).toFixed(2));
  const deltaPct=Number((p.deltaStart-unit(digest,8)*p.deltaSpan).toFixed(2));
  const modeled=Number((baseline*(1+deltaPct/100)).toFixed(2));
  const sensitivityLow=Number((deltaPct-(p.sensBase+unit(digest,16)*p.sensSpan)).toFixed(2));
  const sensitivityHigh=Number((deltaPct+(p.sensBase+unit(digest,24)*p.sensSpan)).toFixed(2));
  const passed=deltaPct<=model.thresholdPct;
  const metrics:SandboxMetrics={baseline,modeled,deltaPct,thresholdPct:model.thresholdPct,sensitivityLow,sensitivityHigh,passed,nullResult:!passed};
  const artifactHash=hash(JSON.stringify({input,result:metrics}));
  return{id,potId:pot.id,status:'complete',seed,engineVersion:ENGINE_VERSION,fixtureVersion:model.fixtureVersion,modelId:model.id,modelVersion:model.version,startedAt,completedAt:startedAt,metrics,artifactHash,summary:passed?model.metSummary:model.nullSummary};
}

// Exact reproduction of the v0.4 engine so pots created before the simulation
// library keep producing their original artifacts: same input shape, same
// fixture version, same threshold, same rounding.
function legacySimulate(pot:Pot,seed:string,id:string,startedAt:string,model:SimModel):SandboxRun{
  const input=JSON.stringify({potId:pot.id,title:pot.title,hypothesis:pot.hypothesis,method:pot.method,seed,engine:LEGACY_ENGINE,fixture:model.fixtureVersion});
  const digest=hash(input);
  const baseline=Number((42+unit(digest,0)*36).toFixed(2));
  const deltaPct=Number((-8-unit(digest,8)*22).toFixed(2));
  const modeled=Number((baseline*(1+deltaPct/100)).toFixed(2));
  const thresholdPct=model.thresholdPct;
  const sensitivityLow=Number((deltaPct-(2+unit(digest,16)*5)).toFixed(2));
  const sensitivityHigh=Number((deltaPct+(2+unit(digest,24)*5)).toFixed(2));
  const passed=deltaPct<=thresholdPct;
  const metrics:SandboxMetrics={baseline,modeled,deltaPct,thresholdPct,sensitivityLow,sensitivityHigh,passed,nullResult:!passed};
  const artifactHash=hash(JSON.stringify({input,result:metrics}));
  return{id,potId:pot.id,status:'complete',seed,engineVersion:LEGACY_ENGINE,fixtureVersion:model.fixtureVersion,modelId:model.id,modelVersion:model.version,startedAt,completedAt:startedAt,metrics,artifactHash,summary:passed?model.metSummary:model.nullSummary};
}

export interface ConfirmationCheck{confirms:boolean;classificationMatch:boolean;withinSensitivity:boolean;basis:string}
// A replication confirms the original when it lands on the same threshold
// classification (threshold met vs null result) AND its modeled delta falls
// inside the original run's declared sensitivity range. Both checks and their
// outcome are written to the ledger either way - failed replications are
// preserved, never hidden.
export function checkConfirmation(original:SandboxRun,replication:SandboxRun):ConfirmationCheck{
  const classificationMatch=original.metrics.passed===replication.metrics.passed;
  const withinSensitivity=replication.metrics.deltaPct>=original.metrics.sensitivityLow&&replication.metrics.deltaPct<=original.metrics.sensitivityHigh;
  const confirms=classificationMatch&&withinSensitivity;
  const basis=`Original: ${original.metrics.passed?'threshold met':'null result'} at ${original.metrics.deltaPct}% (sensitivity ${original.metrics.sensitivityLow}% to ${original.metrics.sensitivityHigh}%). Replication: ${replication.metrics.passed?'threshold met':'null result'} at ${replication.metrics.deltaPct}%. Classification ${classificationMatch?'matches':'differs'}; replication delta is ${withinSensitivity?'inside':'outside'} the original sensitivity range.`;
  return{confirms,classificationMatch,withinSensitivity,basis};
}
