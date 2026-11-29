// Pothatch simulation library - shared, client-safe registry metadata.
// The deterministic engines live in src/server/sandbox.ts; this module only
// describes each model so the UI and the gates can reference it.
export interface SimModel{
  id:string;
  version:string;
  title:string;
  category:string;
  thresholdPct:number;
  fixtureVersion:string;
  blurb:string;
  metSummary:string;
  nullSummary:string;
  selectable:boolean;
}
const BOUNDARY=' Synthetic fixture only - this is not medical evidence, and it makes no diagnosis, treatment, or efficacy claim.';
export const SIM_MODELS:SimModel[]=[
  {
    id:'onco-signal-v1',version:'1.0.0',title:'Oncology pathway-response panel',category:'Oncology',thresholdPct:-25,fixtureVersion:'onco-signal-fixture-v1',selectable:true,
    blurb:'Models a synthetic pathway-inhibition signal against a versioned oncology fixture. Reports modeled signal reduction, threshold, and sensitivity bounds.',
    metSummary:'Modeled synthetic signal reduction met the panel threshold in this run.'+BOUNDARY,
    nullSummary:'Threshold not met. Null result preserved; the modeled synthetic signal reduction did not reach the panel threshold.'+BOUNDARY,
  },
  {
    id:'rare-fibrosis-v1',version:'1.0.0',title:'Rare-disease fibrosis-signature screen',category:'Rare disease',thresholdPct:-20,fixtureVersion:'rare-fibrosis-fixture-v1',selectable:true,
    blurb:'Models a synthetic fibrosis-signature score against a versioned rare-disease fixture. Built for small-signal questions where null results matter most.',
    metSummary:'Modeled synthetic fibrosis signature met the screen threshold in this run.'+BOUNDARY,
    nullSummary:'Threshold not met. Null result preserved; the modeled synthetic signature did not move far enough.'+BOUNDARY,
  },
  {
    id:'cardio-adherence-v1',version:'1.0.0',title:'Cardiometabolic adherence-variance model',category:'Cardiometabolic',thresholdPct:-15,fixtureVersion:'cardio-adherence-fixture-v1',selectable:true,
    blurb:'Models synthetic dosing-interval variance against an aggregate-only cardiometabolic fixture. Differential-privacy style noise; no real records anywhere.',
    metSummary:'Modeled synthetic variance met the adherence threshold in this run.'+BOUNDARY,
    nullSummary:'Threshold not met. Null result preserved; the modeled synthetic variance stayed inside the adherence bound.'+BOUNDARY,
  },
  {
    id:'neuro-aggregation-v1',version:'1.0.0',title:'Neurology aggregation-score model',category:'Neurology',thresholdPct:-18,fixtureVersion:'neuro-aggregation-fixture-v1',selectable:true,
    blurb:'Models a synthetic protein-aggregation score against a versioned neurology fixture with seeded chaperone-response parameters.',
    metSummary:'Modeled synthetic aggregation score met the model threshold in this run.'+BOUNDARY,
    nullSummary:'Threshold not met. Null result preserved; the modeled synthetic aggregation score did not fall enough.'+BOUNDARY,
  },
  {
    id:'id-resistance-v1',version:'1.0.0',title:'Infectious-disease resistance-drift model',category:'Infectious disease',thresholdPct:-30,fixtureVersion:'id-resistance-fixture-v1',selectable:true,
    blurb:'Models synthetic resistance drift across seeded fixture generations. No pathogen data, no wet-lab content anywhere in the envelope.',
    metSummary:'Modeled synthetic drift met the resistance threshold in this run.'+BOUNDARY,
    nullSummary:'Threshold not met. Null result preserved; modeled synthetic drift stayed below the resistance bound.'+BOUNDARY,
  },
  {
    id:'legacy-threshold-v0',version:'0.4.0',title:'Legacy generic threshold run',category:'General',thresholdPct:-20,fixtureVersion:'synthetic-evidence-v1',selectable:false,
    blurb:'The original v0.4 generic engine, kept so pots created before the simulation library reproduce their original artifacts bit-for-bit.',
    metSummary:'Modeled threshold met in this synthetic run. This is not medical evidence.',
    nullSummary:'Threshold not met. Null result preserved; the hypothesis is not supported by this synthetic run.',
  },
];
export const SELECTABLE_MODELS=SIM_MODELS.filter(m=>m.selectable);
export const LEGACY_MODEL=SIM_MODELS.find(m=>m.id==='legacy-threshold-v0')!;
export const modelById=(id:string)=>SIM_MODELS.find(m=>m.id===id);
