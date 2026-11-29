import {describe,expect,it} from 'vitest';
import {createHash} from 'node:crypto';
import {resolveModel,simulate,validateSeed} from '../src/server/sandbox';
import {LEGACY_MODEL,SELECTABLE_MODELS,SIM_MODELS,modelById} from '../src/shared/models';
import {CATEGORIES,Pot} from '../src/shared/types';

const pot=(over:Partial<Pot>={}):Pot=>({
  id:'pot-test01',title:'Synthetic kinase panel',category:'Oncology',model:'onco-signal-v1',pathway:'MAPK / ERK',
  hypothesis:'Modeled inhibition cuts the synthetic fixture signal by 25%.',
  method:'Versioned synthetic fixtures, seeded RNG, null results reported.',
  exclusions:'No patient data, no wet lab, no medical claims, no outreach, no external execution.',
  credits:1500,rigor:{namedEffect:'Synthetic signal reduction',comparisonBaseline:'Versioned baseline fixture',numericThreshold:'25% reduction',fixtureVersion:'onco-signal-fixture/1.0.0',noPatientData:true,noWetLab:true,noMedicalClaims:true,wrongIf:'The modeled reduction is less than 25%.'},stage:'sandbox',creatorId:'id-test',source:'user',
  createdAt:'2026-09-22T15:00:00.000Z',updatedAt:'2026-09-22T15:00:00.000Z',...over,
});

// Reference copy of the v0.4 engine, frozen from commit 796c1b4, to prove the
// legacy fallback reproduces pre-library artifacts bit-for-bit.
const hash04=(s:string)=>createHash('sha256').update(s).digest('hex');
const unit04=(h:string,o:number)=>parseInt(h.slice(o,o+8),16)/0xffffffff;
function reference04(p:Pot,seed:string){
  const input=JSON.stringify({potId:p.id,title:p.title,hypothesis:p.hypothesis,method:p.method,seed,engine:'pothatch-sim/0.4',fixture:'synthetic-evidence-v1'});
  const digest=hash04(input);
  const baseline=Number((42+unit04(digest,0)*36).toFixed(2));
  const deltaPct=Number((-8-unit04(digest,8)*22).toFixed(2));
  const modeled=Number((baseline*(1+deltaPct/100)).toFixed(2));
  const thresholdPct=-20;
  const sensitivityLow=Number((deltaPct-(2+unit04(digest,16)*5)).toFixed(2));
  const sensitivityHigh=Number((deltaPct+(2+unit04(digest,24)*5)).toFixed(2));
  const passed=deltaPct<=thresholdPct;
  const result={baseline,modeled,deltaPct,thresholdPct,sensitivityLow,sensitivityHigh,passed,nullResult:!passed};
  return{result,artifactHash:hash04(JSON.stringify({input,result}))};
}

describe('simulation library registry',()=>{
  it('offers five selectable versioned models with unique ids',()=>{
    expect(SELECTABLE_MODELS.length).toBe(5);
    expect(new Set(SELECTABLE_MODELS.map(m=>m.id)).size).toBe(5);
    for(const m of SELECTABLE_MODELS){
      expect(CATEGORIES).toContain(m.category);
      expect(m.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(m.fixtureVersion).toContain(m.id.replace(/-v1$/,''));
      expect(m.thresholdPct).toBeLessThan(0);
    }
  });
  it('keeps the legacy model available but not selectable',()=>{
    expect(LEGACY_MODEL.selectable).toBe(false);
    expect(modelById('legacy-threshold-v0')).toBe(LEGACY_MODEL);
    expect(SIM_MODELS.length).toBe(6);
  });
});

describe('per-model deterministic engines',()=>{
  for(const m of SELECTABLE_MODELS){
    it(`${m.id} is deterministic and internally consistent`,()=>{
      const p=pot({model:m.id,category:m.category});
      const a=simulate(p,'repro-seed-7','run-a','2026-09-22T16:00:00.000Z');
      const b=simulate(p,'repro-seed-7','run-b','2026-09-22T16:00:00.000Z');
      expect(a.artifactHash).toBe(b.artifactHash);
      expect(a.metrics).toEqual(b.metrics);
      expect(a.artifactHash).toMatch(/^[a-f0-9]{64}$/);
      expect(a.engineVersion).toBe('pothatch-sim/0.5');
      expect(a.modelId).toBe(m.id);
      expect(a.modelVersion).toBe(m.version);
      expect(a.fixtureVersion).toBe(m.fixtureVersion);
      expect(a.metrics.thresholdPct).toBe(m.thresholdPct);
      expect(a.metrics.sensitivityLow).toBeLessThanOrEqual(a.metrics.deltaPct);
      expect(a.metrics.sensitivityHigh).toBeGreaterThanOrEqual(a.metrics.deltaPct);
      expect(a.metrics.nullResult).toBe(!a.metrics.passed);
      expect(a.summary).toContain('not medical evidence');
      const other=simulate(p,'repro-seed-8','run-c','2026-09-22T16:00:00.000Z');
      expect(other.artifactHash).not.toBe(a.artifactHash);
    });
  }
  it('different models produce different artifacts for the same pot and seed',()=>{
    const hashes=SELECTABLE_MODELS.map(m=>simulate(pot({model:m.id}),'same-seed','run-x').artifactHash);
    expect(new Set(hashes).size).toBe(SELECTABLE_MODELS.length);
  });
});

describe('legacy fallback',()=>{
  it('resolves pots without a model to the legacy engine',()=>{
    expect(resolveModel(pot({model:''})).id).toBe('legacy-threshold-v0');
    expect(resolveModel(pot({model:'deleted-model-x'})).id).toBe('legacy-threshold-v0');
  });
  it('reproduces the frozen v0.4 engine bit-for-bit',()=>{
    const p=pot({model:''});
    for(const seed of ['repro-seed-01','alpha-9','zz-top-4000']){
      const run=simulate(p,seed,'run-legacy','2026-09-22T16:00:00.000Z');
      const ref=reference04(p,seed);
      expect(run.metrics).toEqual(ref.result);
      expect(run.artifactHash).toBe(ref.artifactHash);
      expect(run.engineVersion).toBe('pothatch-sim/0.4');
      expect(run.fixtureVersion).toBe('synthetic-evidence-v1');
      expect(run.metrics.thresholdPct).toBe(-20);
      expect(run.modelId).toBe('legacy-threshold-v0');
    }
  });
});

describe('seed validation',()=>{
  it('accepts bounded lowercase seeds and rejects unsafe ones',()=>{
    expect(validateSeed('  Repro-Seed-01 ')).toBe('repro-seed-01');
    for(const bad of ['','ab','BAD SEED!','x'.repeat(41),'-nope',123,null])expect(()=>validateSeed(bad)).toThrow();
  });
});
