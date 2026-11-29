import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {StoredIdentity,api,loadIdentities,newIdemKey,saveIdentities} from './api';
import {CATEGORIES,Identity,Invite,PotInput,PotView,Receipt,Role,SandboxRun,STAGES,label} from './shared/types';
import {SELECTABLE_MODELS,modelById} from './shared/models';
import {MAX_CREDITS,MIN_CREDITS,completeness,reviewBlock} from './shared/gates';
import './style.css';

const EMPTY:PotInput={title:'',category:'',model:'',pathway:'',hypothesis:'',method:'',exclusions:'',credits:1000,rigor:{namedEffect:'',comparisonBaseline:'',numericThreshold:'',fixtureVersion:'',noPatientData:false,noWetLab:false,noMedicalClaims:false,wrongIf:''}};
const inputOf=(p:PotView):PotInput=>({title:p.title,category:p.category,model:p.model,pathway:p.pathway,hypothesis:p.hypothesis,method:p.method,exclusions:p.exclusions,credits:p.credits,rigor:p.rigor??EMPTY.rigor});
const roleLabel=(r:Role)=>r==='creator'?'Creator':r==='scientific-reviewer'?'Scientific reviewer':'Safety reviewer';
const roleClass=(r:Role)=>r==='creator'?'badge creator':r==='scientific-reviewer'?'badge sci':'badge safety';
const msg=(e:unknown)=>e instanceof Error?e.message:'Something went wrong.';

export default function App(){
  const[identities,setIdentities]=useState<StoredIdentity[]>(()=>loadIdentities());
  const[activeId,setActiveId]=useState<string|null>(()=>loadIdentities()[0]?.identity.id??null);
  const active=identities.find(x=>x.identity.id===activeId)??null;
  const[pots,setPots]=useState<PotView[]>([]);
  const[selectedId,setSelectedId]=useState<string|null>(null);
  const[route,setRoute]=useState(location.hash||'#workspace');
  const[notice,setNotice]=useState('');
  const[storeKind,setStoreKind]=useState('');
  const[serverIdentity,setServerIdentity]=useState<Identity|null>(null);
  const[switcherOpen,setSwitcherOpen]=useState(false);
  const say=(m:string)=>setNotice(m);

  useEffect(()=>{const h=()=>setRoute(location.hash||'#workspace');addEventListener('hashchange',h);return()=>removeEventListener('hashchange',h)},[]);
  useEffect(()=>{api.health().then(h=>setStoreKind(h.store)).catch(()=>setStoreKind(''))},[]);

  const refresh=useCallback(async(who:StoredIdentity)=>{
    try{
      const r=await api.listPots(who.token);
      setPots(r.pots);
    }catch(e){say(msg(e));}
  },[]);
  useEffect(()=>{if(active)refresh(active);else setPots([]);},[activeId]);// eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{if(!active){setServerIdentity(null);return}api.me(active.token).then(r=>{setServerIdentity(r.identity);if(JSON.stringify(r.identity)!==JSON.stringify(active.identity)){setIdentities(prev=>{const list=prev.map(x=>x.identity.id===r.identity.id?{...x,identity:r.identity}:x);saveIdentities(list);return list;});}}).catch(()=>{})},[activeId]);// eslint-disable-line react-hooks/exhaustive-deps

  const upsert=(pot:PotView)=>setPots(ps=>ps.some(p=>p.id===pot.id)?ps.map(p=>p.id===pot.id?pot:p):[pot,...ps]);

  async function createIdentity(handle:string,role:Role){
    try{
      const r=await api.createIdentity(handle,role);
      const list=[...identities,{identity:r.identity,token:r.token}];
      setIdentities(list);saveIdentities(list);setActiveId(r.identity.id);setSwitcherOpen(false);
      say(`Identity @${r.identity.handle} created as ${roleLabel(role)}. Its private token stays in this browser; the server only keeps a hash.`);
    }catch(e){say(msg(e));}
  }

  const shared=storeKind==='postgres';

  async function redeemInvite(code:string){try{const r=await api.redeemInvite(code);const list=[...identities,{identity:r.identity,token:r.token}];setIdentities(list);saveIdentities(list);setActiveId(r.identity.id);say(`Welcome @${r.identity.handle}. Your persistent member identity is active.`);}catch(e){say(msg(e));}}

  if(!active)return(<div className="app"><Header route={route} active={null} onSwitch={()=>{}}/><Onboarding onCreate={createIdentity} onRedeem={redeemInvite}/><Footer/>{notice&&<div className="notice" role="status">{notice}</div>}</div>);

  return(<div className="app">
    <Header route={route} active={serverIdentity?{...active,identity:serverIdentity}:active} onSwitch={()=>setSwitcherOpen(o=>!o)}/>
    {switcherOpen&&<IdentityPanel identities={identities} activeId={active.identity.id} onPick={id=>{setActiveId(id);setSwitcherOpen(false);}} onCreate={createIdentity}/>}
    <main>
      {route==='#community'
        ?<Community active={active} say={say}/>
        :route==='#queue'
        ?<Queue pots={pots} active={serverIdentity??active.identity} token={active.token} upsert={upsert} say={say}/>
        :route==='#replicate'
        ?<ReplicationLab pots={pots} active={active} upsert={upsert} say={say}/>
        :route==='#ledger'
          ?<Ledger token={active.token} pots={pots} identities={identities} storeKind={storeKind} say={say}/>
          :<Workspace pots={pots} active={active} selectedId={selectedId} setSelectedId={setSelectedId} upsert={upsert} say={say} shared={shared}/>}
    </main>
    <Footer/>
    {notice&&<div className="notice" role="status">{notice}</div>}
  </div>);
}

function Header({route,active,onSwitch}:{route:string;active:StoredIdentity|null;onSwitch:()=>void}){
  return(<header>
    <a className="brand" href="#workspace" aria-label="Pothatch home"><span className="mark">P</span><span>POTHATCH</span><small>PRIVATE ALPHA · SYNTHETIC ONLY</small></a>
    <nav aria-label="Primary">
      <a className={route==='#workspace'?'active':''} href="#workspace">Workspace</a>
      <a className={route==='#queue'?'active':''} href="#queue">Review queue</a>
      <a className={route==='#replicate'?'active':''} href="#replicate">Replication</a>
      <a className={route==='#ledger'?'active':''} href="#ledger">Integrity</a>
      {active?.identity.isOwner&&<a className={route==='#community'?'active':''} href="#community">Community</a>}
    </nav>
    {active&&<button className="idchip" onClick={onSwitch} aria-label="Switch identity"><b>@{active.identity.handle}</b><span className={roleClass(active.identity.role)}>{roleLabel(active.identity.role)}</span></button>}
  </header>);
}

function CreateIdentity({onCreate,compact}:{onCreate:(h:string,r:Role)=>void;compact?:boolean}){
  const[handle,setHandle]=useState('');
  const[role,setRole]=useState<Role>('creator');
  return(<div>
    <label>Synthetic handle<input value={handle} onChange={e=>setHandle(e.target.value)} placeholder="e.g. night-owl-7"/><small>Lowercase letters, numbers, dashes. No real names, no emails. Synthetic identities only.</small></label>
    <div className="rolegrid" role="group" aria-label="Identity role">
      {(['creator','scientific-reviewer','safety-reviewer'] as Role[]).map(r=><button key={r} className={role===r?'sel':''} onClick={()=>setRole(r)}>{roleLabel(r)}</button>)}
    </div>
    <button className="primary" disabled={handle.trim().length<3} onClick={()=>onCreate(handle,role)}>{compact?'Add identity':'Create identity and enter'}</button>
  </div>);
}

function Onboarding({onCreate,onRedeem}:{onCreate:(h:string,r:Role)=>void;onRedeem:(c:string)=>void}){
  const[code,setCode]=useState('');
  return(<main>
    <section className="hero">
      <div>
        <p className="eyebrow">POTHATCH / SHARED LEDGER</p>
        <h1>Every pot, review, and receipt now lives on one shared record.</h1>
        <p>Creators propose bounded research pots. Independent reviewer identities hold the scientific and safety gates. A hash-chained, server-signed ledger remembers every move.</p>
      </div>
      <div className="statuscard"><span>SIMULATION ENVELOPE</span><strong>Credits are not money</strong><small>No purchase, payout, ownership, or investment rights. Synthetic and public fixtures only.</small></div>
    </section>
    <div className="grid">
      <section className="panel">
        <p className="eyebrow">STEP ONE</p>
        <h2>Create a synthetic identity</h2>
        <p className="dim">Identities separate creators from approvers. Make a creator identity to open pots; add reviewer identities to see the gates from the other side. The server refuses self-approval no matter who asks.</p>
        <CreateIdentity onCreate={onCreate}/><div className="joinbox"><p className="eyebrow">HAVE AN OWNER INVITE?</p><label>Invite code<input value={code} onChange={e=>setCode(e.target.value)} placeholder="invite_…"/></label><button disabled={!code.trim()} onClick={()=>onRedeem(code)}>Join this private community</button></div>
      </section>
      <aside><Boundary/></aside>
    </div>
  </main>);
}

function IdentityPanel({identities,activeId,onPick,onCreate}:{identities:StoredIdentity[];activeId:string;onPick:(id:string)=>void;onCreate:(h:string,r:Role)=>void}){
  return(<div className="idpanel">
    <p className="eyebrow">IDENTITIES IN THIS BROWSER</p>
    {identities.map(x=><div key={x.identity.id} className={'idrow'+(x.identity.id===activeId?' active':'')} onClick={()=>onPick(x.identity.id)}>
      <b>@{x.identity.handle}</b><span className={roleClass(x.identity.role)}>{roleLabel(x.identity.role)}</span>
    </div>)}
    <p className="eyebrow" style={{marginTop:18}}>ADD ANOTHER</p>
    <CreateIdentity compact onCreate={onCreate}/>
  </div>);
}

function Workspace({pots,active,selectedId,setSelectedId,upsert,say,shared}:{pots:PotView[];active:StoredIdentity;selectedId:string|null;setSelectedId:(id:string)=>void;upsert:(p:PotView)=>void;say:(m:string)=>void;shared:boolean}){
  const mine=pots.filter(p=>p.creatorId===active.identity.id);
  const selected=pots.find(p=>p.id===selectedId)??mine[0]??null;
  const editable=!!selected&&selected.source==='user'&&selected.creatorId===active.identity.id&&selected.stage==='draft';
  const[draft,setDraft]=useState<PotInput>(EMPTY);
  const[saveState,setSaveState]=useState<'idle'|'saving'|'saved'|'error'>('idle');
  const timer=useRef<number|undefined>(undefined);

  useEffect(()=>{if(editable&&selected)setDraft(inputOf(selected));setSaveState('idle');},[selected?.id,selected?.updatedAt,editable]);// eslint-disable-line react-hooks/exhaustive-deps

  async function newPot(){
    try{
      const r=await api.createPot(active.token,EMPTY,newIdemKey());
      upsert(r.pot);setSelectedId(r.pot.id);setDraft(EMPTY);
      say('New draft opened on the shared ledger. Nothing is final until you submit.');
    }catch(e){say(msg(e));}
  }

  function scheduleSave(next:PotInput){
    if(!selected)return;
    window.clearTimeout(timer.current);
    setSaveState('saving');
    timer.current=window.setTimeout(async()=>{
      try{
        const r=await api.updateDraft(active.token,selected.id,next);
        upsert(r.pot);setSaveState('saved');
      }catch(e){setSaveState('error');say(msg(e));}
    },700);
  }
  function patch(k:keyof PotInput,v:string|number){setDraft(d=>{const next={...d,[k]:v};scheduleSave(next);return next;});}
  function patchRigor(k:keyof PotInput['rigor'],v:string|boolean){setDraft(d=>{const next={...d,rigor:{...d.rigor,[k]:v}};scheduleSave(next);return next;});}

  async function preregister(){
    if(!selected)return;
    try{const r=await api.preregisterPot(active.token,selected.id,newIdemKey());upsert(r.pot);say('Preregistration locked and timestamped on the signed ledger. The hypothesis, method, model, and threshold cannot change after this point.');}catch(e){say(msg(e));}
  }
  async function submit(){
    if(!selected)return;
    try{
      const r=await api.submitPot(active.token,selected.id,newIdemKey());
      upsert(r.pot);
      say('Sent to scientific review. Approval gates now belong to independent reviewer identities.');
    }catch(e){say(msg(e));}
  }

  const missing=editable?completeness(draft):[];

  return(<>
    <section className="hero">
      <div>
        <p className="eyebrow">CREATOR LAB · {shared?'SHARED SERVER LEDGER':'LOCAL LEDGER MODE'}</p>
        <h1>Turn a testable question into a safely gated research pot.</h1>
        <p>Structure a synthetic or public-data simulation on one of the library's versioned models. Reviewer identities, not creators, control the scientific and safety gates - and the server enforces it.</p>
      </div>
      <div className="statuscard"><span>SIMULATION ENVELOPE</span><strong>{(editable?draft.credits:selected?.credits??0).toLocaleString()} credits</strong><small>Credits are not money. No purchase, payout, ownership, or investment rights.</small></div>
    </section>
    {selected&&<StageBar stage={selected.stage}/>}
    <div className="grid">
      <section className="panel form">
        <div className="panelhead">
          <div><p className="eyebrow">{editable?'PROPOSAL RECORD':'MY POTS'}</p><h2>Creator workspace</h2></div>
          {editable&&<span className="autosave">{saveState==='saving'?'● Saving to server…':saveState==='saved'?'● Saved to server':saveState==='error'?'● Save failed':'● Server draft'}</span>}
        </div>
        {mine.length>0&&<div className="potlist">
          {mine.map(p=><button key={p.id} className={'potrow'+(selected?.id===p.id?' active':'')} onClick={()=>setSelectedId(p.id)}>
            <b>{p.title||'(untitled draft)'} <span className="stagepill">{label(p.stage)}</span></b>
            <small>{p.id} · updated {new Date(p.updatedAt).toLocaleString()}</small>
          </button>)}
        </div>}
        <div className="actions"><button onClick={newPot}>New research pot</button></div>
        {selected&&editable&&(<>
          <Field name="Pot title" value={draft.title} onChange={v=>patch('title',v)}/>
          <div className="split">
            <label>Category<select value={draft.category} onChange={e=>patch('category',e.target.value)}><option value="">Select a category</option>{CATEGORIES.map(x=><option key={x}>{x}</option>)}</select></label>
            <Field name="Pathway" value={draft.pathway} onChange={v=>patch('pathway',v)}/>
          </div>
          <label>Simulation model<select value={draft.model} onChange={e=>patch('model',e.target.value)}><option value="">Select a simulation model</option>{SELECTABLE_MODELS.map(m=><option key={m.id} value={m.id}>{m.title} · {m.category} · v{m.version}</option>)}</select><small>From the simulation library: versioned synthetic fixtures, seeded RNG, null results preserved. The model locks into the pot record and every run cites it.</small></label>
          <Area name="Testable hypothesis" value={draft.hypothesis} onChange={v=>patch('hypothesis',v)} hint="Name the modeled effect, comparison, and threshold."/>
          <Area name="Synthetic / public method" value={draft.method} onChange={v=>patch('method',v)} hint="Versioned fixtures and public sources only."/>
          <Area name="Explicit exclusions" value={draft.exclusions} onChange={v=>patch('exclusions',v)} hint="No patient data, wet lab, medical claims, outreach, or external execution."/>
          <section className="rigorbox"><p className="eyebrow">CREATOR RIGOR CHECKLIST · LOCKS WITH PREREGISTRATION</p><h3>Make the claim fail-able before reviewers see it.</h3>
            <Field name="Named effect" value={draft.rigor.namedEffect} onChange={v=>patchRigor('namedEffect',v)}/>
            <Field name="Defined comparison / baseline" value={draft.rigor.comparisonBaseline} onChange={v=>patchRigor('comparisonBaseline',v)}/>
            <div className="split"><Field name="Numeric threshold" value={draft.rigor.numericThreshold} onChange={v=>patchRigor('numericThreshold',v)}/><Field name="Model fixture version" value={draft.rigor.fixtureVersion} onChange={v=>patchRigor('fixtureVersion',v)}/></div>
            <Area name="What would make me wrong?" value={draft.rigor.wrongIf} onChange={v=>patchRigor('wrongIf',v)} hint="Name the result that would falsify the claim."/>
            <label className="check"><input type="checkbox" checked={draft.rigor.noPatientData} onChange={e=>patchRigor('noPatientData',e.target.checked)}/> No patient data</label>
            <label className="check"><input type="checkbox" checked={draft.rigor.noWetLab} onChange={e=>patchRigor('noWetLab',e.target.checked)}/> No wet-lab work</label>
            <label className="check"><input type="checkbox" checked={draft.rigor.noMedicalClaims} onChange={e=>patchRigor('noMedicalClaims',e.target.checked)}/> No medical claims</label>
          </section>
          <label>Simulation-credit ceiling<input type="number" min={MIN_CREDITS} max={MAX_CREDITS} step="100" value={draft.credits} onChange={e=>patch('credits',Number(e.target.value))}/><small>Hard ceiling for this sandbox. Credits have no cash value.</small></label>
          <div className="actions">
            {!selected.preregistration?<button className="primary" disabled={missing.length>0||saveState==='saving'} onClick={preregister}>Lock preregistration</button>:<button className="primary" onClick={submit}>Send to scientific review</button>}
          </div>
          {missing.length>0&&<p className="dim">Missing before submission: {missing.join(', ')}.</p>}
        </>)}
        {selected&&!editable&&<ReadOnlyPot pot={selected}/>}
        {!selected&&<div className="empty">No pots yet. Open your first research pot to start a server-side draft.</div>}
      </section>
      <aside>
        <section className="panel gate">
          <p className="eyebrow">ROLE-SEPARATED GATE</p>
          <h2>Who holds the keys</h2>
          <p>You are acting as <b>@{active.identity.handle}</b> ({roleLabel(active.identity.role)}). Creators prepare and submit. Scientific and safety reviewer identities approve. The server rejects self-approval, stage skips, and repeat reviews - even from this same browser.</p>
          <p>Fixture pots from the synthetic lab are in the review queue so the gates can be exercised end to end.</p>
        </section>
        <ModelLibrary/>
        <Boundary/>
      </aside>
    </div>
  </>);
}


const tierCopy={
  simulation:['Simulation only','A deterministic synthetic run. It is not biological evidence and does not support a medical claim.'],
  preregistered:['Preregistered simulation','Hypothesis, method, model, and threshold were locked before the run. This reduces hindsight bias; it is still not lab evidence.'],
  'independently-replicated':['Independently replicated','A separate qualified team reproduced the result. Replication strengthens reliability but does not prove clinical benefit.'],
  'lab-verified':['Lab verified','A qualified independent lab confirmed the specified result. This is not clinical validation or treatment approval.'],
} as const;
function EvidenceBadge({pot}:{pot:PotView}){const t=pot.evidenceTier??(pot.preregistration?'preregistered':'simulation'),c=tierCopy[t];return <div className={'evidence '+t}><span>EVIDENCE MATURITY</span><b>{c[0]}</b><p>{c[1]}</p>{pot.preregistration&&<small>Locked {new Date(pot.preregistration.lockedAt).toLocaleString()} · threshold {pot.preregistration.thresholdPct}%</small>}</div>}

function ModelTag({pot}:{pot:PotView}){
  const m=pot.model?modelById(pot.model):undefined;
  if(!m)return <div className="kv"><span>SIMULATION MODEL</span><p>Legacy generic threshold run (v0.4 engine, preserved for reproducibility).</p></div>;
  return <div className="kv"><span>SIMULATION MODEL</span><p>{m.title} · v{m.version} · fixture {m.fixtureVersion}</p></div>;
}

function ModelLibrary(){
  return(<section className="panel modlib">
    <p className="eyebrow">SIMULATION LIBRARY</p>
    <h2>{SELECTABLE_MODELS.length} versioned models</h2>
    <p className="dim">Every pot picks one deterministic engine. Same pot, same seed, same model version - same artifact hash, every time. Null results are preserved, never hidden.</p>
    {SELECTABLE_MODELS.map(m=><div className="modelcard" key={m.id}>
      <div className="modeltop"><b>{m.title}</b><span className="badge sci">{m.category}</span></div>
      <p>{m.blurb}</p>
      <small>{m.id} · v{m.version} · fixture {m.fixtureVersion} · threshold {m.thresholdPct}%</small>
    </div>)}
  </section>);
}

function ReadOnlyPot({pot}:{pot:PotView}){
  return(<div className="readonly">
    <div className="kv"><span>TITLE</span><p>{pot.title}</p></div>
    <div className="kv"><span>CATEGORY · PATHWAY</span><p>{pot.category} · {pot.pathway}</p></div>
    <ModelTag pot={pot}/>
    <EvidenceBadge pot={pot}/><div className="kv"><span>HYPOTHESIS</span><p>{pot.hypothesis}</p></div>
    <div className="kv"><span>METHOD</span><p>{pot.method}</p></div>
    <div className="kv"><span>EXCLUSIONS</span><p>{pot.exclusions}</p></div>
    {pot.preregistration?.rigor&&<div className="rigorread"><span>LOCKED RIGOR CHECKLIST</span><p><b>Effect:</b> {pot.preregistration.rigor.namedEffect}</p><p><b>Baseline:</b> {pot.preregistration.rigor.comparisonBaseline}</p><p><b>Threshold:</b> {pot.preregistration.rigor.numericThreshold} · <b>Fixture:</b> {pot.preregistration.rigor.fixtureVersion}</p><p><b>Wrong if:</b> {pot.preregistration.rigor.wrongIf}</p><small>Confirmed: no patient data · no wet lab · no medical claims</small></div>}
    <div className="kv"><span>CREDIT CEILING · CREATOR</span><p>{pot.credits.toLocaleString()} credits (not money) · @{pot.creatorHandle}</p></div>
    {pot.scientificReviewerHandle&&<div className="kv"><span>SCIENTIFIC APPROVAL</span><p>@{pot.scientificReviewerHandle} - {pot.scientificRationale}</p></div>}
    {pot.safetyReviewerHandle&&<div className="kv"><span>SAFETY APPROVAL</span><p>@{pot.safetyReviewerHandle} - {pot.safetyRationale}</p></div>}
    {pot.stage==='sandbox'&&<SandboxLab pot={pot}/>}
  </div>);
}


const modelTitle=(r:SandboxRun)=>modelById(r.modelId)?.title??r.modelId;

function SandboxLab({pot}:{pot:PotView}){
  const identities=loadIdentities();
  const active=identities.find(x=>x.identity.id===pot.creatorId)??null;
  const[runs,setRuns]=useState<SandboxRun[]>([]);
  const[seed,setSeed]=useState('repro-seed-01');
  const[busy,setBusy]=useState(false);
  const[error,setError]=useState('');
  const load=useCallback(async()=>{if(!active)return;try{setRuns((await api.listRuns(active.token,pot.id)).runs)}catch(e){setError(msg(e))}},[pot.id,active?.token]);// eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{load()},[load]);
  async function run(){if(!active)return;setBusy(true);setError('');try{const r=await api.launchRun(active.token,pot.id,seed,newIdemKey());setRuns(x=>[r.run,...x])}catch(e){setError(msg(e))}finally{setBusy(false)}}
  const latest=runs[0];
  return <section className="sandboxlab">
    <div className="sandboxhead"><div><p className="eyebrow">ISOLATED SYNTHETIC SANDBOX</p><h2>Reproducible evidence run</h2></div><span className="runstatus">{latest?'RUN COMPLETE':'READY'}</span></div>
    <p className="dim">Runs a deterministic, local simulation against a versioned synthetic fixture. No patient data, external tools, wet lab, diagnosis, or treatment claim. A null result is kept, not hidden.</p>
    {active?<><label>Reproducibility seed<input value={seed} onChange={e=>setSeed(e.target.value.toLowerCase())}/><small>Same pot + same seed + same engine produces the same artifact hash.</small></label><div className="actions"><button className="primary" disabled={busy||seed.length<3} onClick={run}>{busy?'Running…':'Run synthetic experiment'}</button><button onClick={load}>Reload runs</button></div></>:<p className="deny"><b>Creator identity required</b><span>Switch back to the identity that opened this pot to launch a run.</span></p>}
    {error&&<p className="verify-bad">{error}</p>}
    {latest&&<div className="runresult">
      <div className="resulttop"><div><span>MODELED DELTA</span><strong>{latest.metrics.deltaPct}%</strong></div><div><span>THRESHOLD</span><strong>{latest.metrics.thresholdPct}%</strong></div><div><span>OUTCOME</span><strong className={latest.metrics.passed?'pass':'null'}>{latest.metrics.passed?'THRESHOLD MET':'NULL RESULT'}</strong></div></div>
      <p>{latest.summary}</p>
      <div className="range"><span>Sensitivity range</span><b>{latest.metrics.sensitivityLow}% to {latest.metrics.sensitivityHigh}%</b></div>
      <dl><dt>Model</dt><dd>{modelTitle(latest)} · v{latest.modelVersion}</dd><dt>Fixture</dt><dd>{latest.fixtureVersion}</dd><dt>Engine</dt><dd>{latest.engineVersion}</dd><dt>Seed</dt><dd>{latest.seed}</dd><dt>Artifact SHA-256</dt><dd><code>{latest.artifactHash}</code></dd></dl>
    </div>}
    {runs.length>1&&<details><summary>{runs.length} preserved runs</summary>{runs.slice(1).map(r=><p className="runline" key={r.id}><code>{r.seed}</code> · {r.metrics.deltaPct}% · {r.metrics.nullResult?'null':'met'} · {r.artifactHash.slice(0,12)}…</p>)}</details>}
  </section>
}

function Queue({pots,active,token,upsert,say}:{pots:PotView[];active:Identity;token:string;upsert:(p:PotView)=>void;say:(m:string)=>void}){
  const reviewable=pots.filter(p=>p.stage==='scientific'||p.stage==='safety');
  const[qid,setQid]=useState<string|null>(null);
  const qpot=reviewable.find(p=>p.id===qid)??reviewable[0]??null;
  const[rationale,setRationale]=useState('');
  const[coi,setCoi]=useState('No financial, personal, or professional conflict with the creator or this pot.');
  const[credentials,setCredentials]=useState(active.credentials??'');const[reviewStatement,setReviewStatement]=useState(active.reviewStatement??'');
  const[busy,setBusy]=useState(false);
  const[members,setMembers]=useState<Identity[]>([]);const[sci,setSci]=useState('');const[safe,setSafe]=useState('');
  useEffect(()=>{api.members(token).then(r=>setMembers(r.members)).catch(()=>{})},[token]);
  const isOwner=active.isOwner||active.id==='id-4895d9cc'||members.some(m=>m.id===active.id&&m.isOwner);
  const blocked=qpot?reviewBlock(active,qpot):null;
  async function assign(){if(!qpot)return;setBusy(true);try{const r=await api.assignReviewers(token,qpot.id,sci,safe);upsert(r.pot);say('Two different people now hold the scientific and safety gates.');}catch(e){say(msg(e))}finally{setBusy(false)}}

  async function decide(decision:'approve'|'return'){
    if(!qpot)return;
    setBusy(true);
    try{
      const r=await api.reviewPot(token,qpot.id,decision,rationale,coi,newIdemKey());
      upsert(r.pot);setRationale('');
      say(decision==='approve'
        ?(qpot.stage==='scientific'?'Scientific approval recorded on the shared ledger. Safety review is next.':'Safety approval recorded. The pot is cleared for isolated sandbox simulation.')
        :'Returned to draft with your rationale attached to the ledger.');
    }catch(e){say(msg(e));}finally{setBusy(false);}
  }

  async function saveProfile(){try{const r=await api.updateProfile(token,credentials,reviewStatement);say(`Reviewer profile saved. ${r.identity.reviewsCompleted??0} completed reviews are visible on your track record.`);}catch(e){say(msg(e))}}
  return(<section className="page">
    <p className="eyebrow">INDEPENDENT REVIEW</p>
    <h1>Reviewer queue</h1>
    <p>Acting as <b>@{active.handle}</b> ({roleLabel(active.role)}). Every decision lands on the shared ledger with your identity, rationale, and a server-signed receipt.</p>
    {active.role!=='creator'&&<section className="panel reviewerprofile"><p className="eyebrow">REVIEWER ACCOUNTABILITY</p><h2>Your public review record</h2><div className="track"><b>{active.reviewsCompleted??0}</b><span>completed signed reviews</span></div><Field name="Credentials / relevant experience" value={credentials} onChange={setCredentials}/><Area name="Review statement" value={reviewStatement} onChange={setReviewStatement} hint="Describe your review standard and the limits of your expertise."/><button onClick={saveProfile}>Save reviewer profile</button></section>}
    {reviewable.map(p=><div className="queueitem" key={p.id}>
      <span className="pulse">{label(p.stage)}</span>
      <div>
        <h2>{p.title} {p.source==='fixture'&&<span className="badge fixture">SYNTHETIC FIXTURE</span>}</h2>
        <p>{p.category} · {p.pathway} · by @{p.creatorHandle}</p>
        <small>{p.id} · updated {new Date(p.updatedAt).toLocaleString()}</small>
      </div>
      <a href="#queue" onClick={e=>{e.preventDefault();setQid(p.id);}}>{qpot?.id===p.id?'Open below ↓':'Open review →'}</a>
    </div>)}
    {reviewable.length===0&&<div className="empty">Nothing waiting at a gate. Submitted pots appear here for independent review.</div>}
    {qpot&&<section className="panel" style={{marginTop:22}}>
      <p className="eyebrow">{label(qpot.stage)} GATE · {qpot.id.toUpperCase()}</p>
      <h2>{qpot.title}</h2>
      <ReadOnlyPot pot={qpot}/>
      {isOwner&&qpot.stage==='scientific'&&<div className="assignment"><p className="eyebrow">OWNER ASSIGNMENT</p><div className="split"><label>Scientific reviewer<select value={sci} onChange={e=>setSci(e.target.value)}><option value="">Choose member</option>{members.filter(m=>m.role==='scientific-reviewer').map(m=><option key={m.id} value={m.id}>@{m.handle} · {m.reputation?.signedReviews??0} signed</option>)}</select></label><label>Safety reviewer<select value={safe} onChange={e=>setSafe(e.target.value)}><option value="">Choose member</option>{members.filter(m=>m.role==='safety-reviewer').map(m=><option key={m.id} value={m.id}>@{m.handle} · {m.reputation?.signedReviews??0} signed</option>)}</select></label></div><button className="primary" disabled={!sci||!safe||busy} onClick={assign}>Assign independent reviewers</button></div>}
      {(qpot.scientificAssigneeHandle||qpot.safetyAssigneeHandle)&&<p className="assignees">Assigned: science @{qpot.scientificAssigneeHandle??'pending'} · safety @{qpot.safetyAssigneeHandle??'pending'}</p>}
      <div className={blocked?'deny':'allow'}>
        <b>{blocked?'Approval locked for this identity':'Gate available for this identity'}</b>
        <span>{blocked??'Role, identity, and stage are separated. Your decision will be signed into the ledger.'}</span>
      </div>
      {!blocked&&<>
        <Area name="Conflict-of-interest declaration" value={coi} onChange={setCoi} hint="Required on every review. Name any conflict, or state that none exists."/>
        <Area name="Written rationale (goes on the permanent record)" value={rationale} onChange={setRationale} hint="At least 12 characters. State what you checked."/>
        <div className="actions">
          <button className="primary" disabled={busy||rationale.trim().length<12||coi.trim().length<8||!credentials||!reviewStatement} onClick={()=>decide('approve')}>Approve this gate</button>
          <button disabled={busy||rationale.trim().length<12||coi.trim().length<8||!credentials||!reviewStatement} onClick={()=>decide('return')}>Return to creator</button>
        </div>
      </>}
    </section>}
  </section>);
}

function Community({active,say}:{active:StoredIdentity;say:(m:string)=>void}){
  const[members,setMembers]=useState<Identity[]>([]),[invites,setInvites]=useState<Invite[]>([]),[handle,setHandle]=useState(''),[role,setRole]=useState<Role>('creator'),[newCode,setNewCode]=useState('');
  const load=useCallback(()=>{api.members(active.token).then(r=>setMembers(r.members));api.invites(active.token).then(r=>setInvites(r.invites));},[active.token]);useEffect(load,[load]);
  async function create(){try{const r=await api.createInvite(active.token,handle,role);setNewCode(r.invite.code??'');setHandle('');load();say('Invite created in sandbox mode. No email or outside message was sent.');}catch(e){say(msg(e))}}
  return <section className="page"><p className="eyebrow">OWNER-CONTROLLED MEMBERSHIP</p><h1>Private research community</h1><p>Persistent identities are issued through one-time invite codes. Invites never send themselves. Share a code only after Boruch explicitly approves the real person.</p><div className="grid"><section className="panel"><h2>Create a sandboxed invite</h2><label>Reserved handle<input value={handle} onChange={e=>setHandle(e.target.value)} placeholder="reviewer-handle"/></label><div className="rolegrid">{(['creator','scientific-reviewer','safety-reviewer'] as Role[]).map(r=><button key={r} className={role===r?'sel':''} onClick={()=>setRole(r)}>{roleLabel(r)}</button>)}</div><button className="primary" disabled={handle.length<3} onClick={create}>Create invite code</button>{newCode&&<div className="invitecode"><span>ONE-TIME CODE · NO MESSAGE SENT</span><code>{newCode}</code></div>}</section><section className="panel"><h2>{members.length} members</h2>{members.map(m=><div className="membercard" key={m.id}><div className="idrow"><b>@{m.handle}{m.isOwner?' · owner':''}</b><span className={roleClass(m.role)}>{roleLabel(m.role)}</span></div>{m.role!=='creator'&&<div className="repscore"><b>{m.reputation?.signedReviews??0}</b><span>signed reviews</span><b>{m.reputation?.approvedPots??0}</b><span>approved pots</span><b className="good">{m.reputation?.confirmedReplications??0}</b><span>confirmed</span><b className="bad">{m.reputation?.failedReplications??0}</b><span>failed</span></div>}{m.reviewStatement&&<p className="dim">{m.reviewStatement}</p>}</div>)}<h3>Invite register</h3>{invites.map(i=><p className="runline" key={i.id}>@{i.handle} · {roleLabel(i.role)} · {i.status}</p>)}</section></div></section>;
}

function Ledger({token,pots,identities,storeKind,say}:{token:string;pots:PotView[];identities:StoredIdentity[];storeKind:string;say:(m:string)=>void}){
  const[receipts,setReceipts]=useState<Receipt[]>([]);
  const[verify,setVerify]=useState<{valid:boolean;count:number;brokenAt?:number}|null>(null);
  const[busy,setBusy]=useState(false);

  const handles=useMemo(()=>{
    const m=new Map<string,string>();
    for(const x of identities)m.set(x.identity.id,'@'+x.identity.handle);
    for(const p of pots){
      m.set(p.creatorId,'@'+p.creatorHandle);
      if(p.scientificReviewer&&p.scientificReviewerHandle)m.set(p.scientificReviewer,'@'+p.scientificReviewerHandle);
      if(p.safetyReviewer&&p.safetyReviewerHandle)m.set(p.safetyReviewer,'@'+p.safetyReviewerHandle);
    }
    return m;
  },[pots,identities]);

  const load=useCallback(async()=>{
    try{const r=await api.ledger(token);setReceipts(r.receipts);}catch(e){say(msg(e));}
  },[token]);// eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{load();},[load]);

  function downloadExport(){const body=JSON.stringify({format:'pothatch-ledger-export/v1',generatedAt:new Date().toISOString(),verificationNote:'Recompute each SHA-256 receipt hash over the canonical entry and previous hash; server signatures require the server verification endpoint.',receipts},null,2);const u=URL.createObjectURL(new Blob([body],{type:'application/json'}));const a=document.createElement('a');a.href=u;a.download=`pothatch-ledger-${Date.now()}.json`;a.click();URL.revokeObjectURL(u);}

  async function runVerify(){
    setBusy(true);
    try{
      const v=await api.verifyLedger(token);setVerify(v);
      say(v.valid?`Ledger verified: ${v.count} receipts, chain intact, signatures valid.`:`Ledger verification FAILED at receipt #${v.brokenAt}. The record has been altered.`);
    }catch(e){say(msg(e));}finally{setBusy(false);}
  }

  const titles=useMemo(()=>new Map(pots.map(p=>[p.id,p.title])),[pots]);

  return(<section className="page ledger">
    <p className="eyebrow">SERVER-SIGNED INTEGRITY CHAIN</p>
    <h1>Integrity ledger</h1>
    <p>Every identity creation, pot, edit, submission, and review appends a receipt. Each receipt hashes the one before it and is HMAC-signed by the server. Verification replays the whole chain; a single altered byte breaks it. Receipts detect tampering - they do not certify scientific truth.</p>
    <p className="dim">Ledger store: {storeKind==='postgres'?'shared server database (persists for everyone)':storeKind==='memory'?'in-process memory (local fallback)':'checking…'}</p>
    <div className="actions"><button className="primary" disabled={busy} onClick={runVerify}>{busy?'Verifying…':'Verify the full chain'}</button><button onClick={load}>Reload receipts</button><button onClick={downloadExport} disabled={!receipts.length}>Download chain export</button></div>
    {verify&&(verify.valid
      ?<div className="verify-ok">Chain intact. {verify.count} receipts verified, hashes linked, server signatures valid.</div>
      :<div className="verify-bad">Chain broken at receipt #{verify.brokenAt}. Do not trust this record.</div>)}
    <div className="verifyguide"><b>Verify outside Pothatch</b><ol><li>Download the JSON chain.</li><li>Check each receipt's <code>prevHash</code> equals the prior receipt's <code>hash</code>.</li><li>Recompute SHA-256 from the canonical entry. Any changed byte breaks the chain.</li><li>Server signatures prove this server signed a hash, not that the science is true. Independent third-party anchoring is not active yet.</li></ol></div><div className="hash" style={{marginTop:24}}><span>LATEST RECEIPT</span><code>{receipts.length?receipts[receipts.length-1].hash:'No receipts yet.'}</code></div>
    <table className="ledtable">
      <thead><tr><th>#</th><th>Event</th><th>Pot</th><th>Actor</th><th>Hash</th><th>Time</th></tr></thead>
      <tbody>{[...receipts].reverse().map(r=><tr key={r.seq}>
        <td>{r.seq}</td>
        <td>{r.type}</td>
        <td>{r.potId?`${titles.get(r.potId)??r.potId}`:'-'}</td>
        <td>{r.actorId?handles.get(r.actorId)??r.actorId.slice(0,12):'-'}</td>
        <td className="hash">{r.hash.slice(0,16)}…</td>
        <td>{new Date(r.at).toLocaleString()}</td>
      </tr>)}</tbody>
    </table>
    {receipts.length===0&&<div className="empty">The ledger is empty. Activity appears here as it happens.</div>}
  </section>);
}

function ReplicationLab({pots,active,upsert,say}:{pots:PotView[];active:StoredIdentity;upsert:(p:PotView)=>void;say:(m:string)=>void}){
  const eligible=pots.filter(p=>p.stage==='sandbox'&&p.preregistration);
  const[rid,setRid]=useState<string|null>(null);
  const pot=eligible.find(p=>p.id===rid)??eligible[0]??null;
  return(<section className="page">
    <p className="eyebrow">INDEPENDENT REPLICATION</p>
    <h1>Replication lab</h1>
    <p>A member other than the creator re-runs the locked preregistration: same pinned model, same locked parameters, fresh seed. A replication that lands on the original classification inside its declared sensitivity range confirms it; anything else is a failed replication. The Independently replicated badge follows the weight of evidence: confirmations ahead earns and keeps it, failures tied or ahead withdraws it automatically. Either way the full record stays visible - failed replications are never hidden. All of this is still synthetic evidence, not lab proof.</p>
    {eligible.length===0&&<div className="empty">No cleared, preregistered pots yet. A pot appears here after it locks a preregistration, clears both review gates, and the creator completes an original run.</div>}
    {eligible.map(p=><div className="queueitem" key={p.id}>
      <span className="pulse">{p.evidenceTier==='independently-replicated'?'Replicated':'Sandbox'}</span>
      <div>
        <h2>{p.title}</h2>
        <p>{p.category} · {p.pathway} · by @{p.creatorHandle}</p>
        <small>{p.id} · preregistered {p.preregistration?new Date(p.preregistration.lockedAt).toLocaleString():''}</small>
      </div>
      <a href="#replicate" onClick={e=>{e.preventDefault();setRid(p.id);}}>{pot?.id===p.id?'Open below ↓':'Open replication →'}</a>
    </div>)}
    {pot&&<ReplicationPanel key={pot.id} pot={pot} active={active} upsert={upsert} say={say}/>}
  </section>);
}

function ReplicationPanel({pot,active,upsert,say}:{pot:PotView;active:StoredIdentity;upsert:(p:PotView)=>void;say:(m:string)=>void}){
  const[runs,setRuns]=useState<SandboxRun[]>([]);
  const[seed,setSeed]=useState(()=>'rep-seed-'+Math.random().toString(36).slice(2,6));
  const[busy,setBusy]=useState(false);
  const[error,setError]=useState('');
  const isCreator=active.identity.id===pot.creatorId;
  const load=useCallback(async()=>{try{setRuns((await api.listRuns(active.token,pot.id)).runs)}catch(e){setError(msg(e))}},[pot.id,active.token]);// eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{load()},[load]);
  async function replicate(){
    setBusy(true);setError('');
    try{
      const r=await api.launchReplication(active.token,pot.id,seed,newIdemKey());
      setRuns(x=>[r.run,...x]);upsert(r.pot);
      setSeed('rep-seed-'+Math.random().toString(36).slice(2,6));
      const held=r.pot.evidenceTier==='independently-replicated';
      say(r.run.confirmsOriginal
        ?held
          ?`Replication CONFIRMS the original classification. ${pot.title} holds the Independently replicated badge - still synthetic evidence, not lab proof.`
          :'Replication confirms the original, but the badge stays withdrawn until confirming replications lead the record.'
        :held
          ?'Replication did NOT confirm the original - recorded as a failed replication, never hidden. Confirmations still lead, so the badge holds.'
          :'Replication did NOT confirm the original - recorded as a failed replication. Failures tie or lead the record, so the Independently replicated badge is withdrawn. Nothing is hidden.');
    }catch(e){setError(msg(e));}finally{setBusy(false);}
  }
  const originals=runs.filter(r=>r.kind!=='replication');
  const reps=runs.filter(r=>r.kind==='replication');
  const original=originals.length?originals[originals.length-1]:null;
  const confirms=reps.filter(r=>r.confirmsOriginal).length;
  const pre=pot.preregistration!;
  return(<section className="panel" style={{marginTop:22}}>
    <p className="eyebrow">REPLICATION TARGET · {pot.id.toUpperCase()}</p>
    <h2>{pot.title}</h2>
    <EvidenceBadge pot={pot}/>
    <div className="kv"><span>LOCKED PREREGISTRATION</span><p>Hypothesis, method, model, and threshold were locked {new Date(pre.lockedAt).toLocaleString()} - before any run. A replication cannot change them.</p></div>
    <div className="kv"><span>HYPOTHESIS</span><p>{pre.hypothesis}</p></div>
    <div className="kv"><span>METHOD</span><p>{pre.method}</p></div>
    <ModelTag pot={pot}/>
    <div className="kv"><span>LOCKED THRESHOLD</span><p>{pre.thresholdPct}% modeled delta</p></div>
    {original&&<div className="runresult">
      <div className="resulttop"><div><span>ORIGINAL DELTA</span><strong>{original.metrics.deltaPct}%</strong></div><div><span>THRESHOLD</span><strong>{original.metrics.thresholdPct}%</strong></div><div><span>ORIGINAL OUTCOME</span><strong className={original.metrics.passed?'pass':'null'}>{original.metrics.passed?'THRESHOLD MET':'NULL RESULT'}</strong></div></div>
      <div className="range"><span>Original sensitivity range</span><b>{original.metrics.sensitivityLow}% to {original.metrics.sensitivityHigh}%</b></div>
      <dl><dt>Original run</dt><dd>{original.id} by @{original.runnerHandle??pot.creatorHandle} · seed <code>{original.seed}</code></dd><dt>Artifact SHA-256</dt><dd><code>{original.artifactHash}</code></dd></dl>
    </div>}
    {!original&&<p className="dim">The creator has not completed an original run yet. There is nothing to replicate.</p>}
    {reps.length>0&&<div className="repcount"><div><b>{reps.length}</b><span> independent replication{reps.length===1?'':'s'}</span></div><div><b>{confirms}</b><span> confirming</span></div><div><b>{reps.length-confirms}</b><span> failed</span></div><small className="reprecord">{pot.evidenceTier==='independently-replicated'?`Replicated, ${confirms} of ${reps.length} - the badge follows the weight of evidence.`:`Badge not held - ${confirms} of ${reps.length} confirm. Failures tied or ahead withdraw the badge automatically.`}</small></div>}
    {reps.map(r=><div className="repline" key={r.id}>
      <span className={'repbadge '+(r.confirmsOriginal?'confirm':'fail')}>{r.confirmsOriginal?'CONFIRMS ORIGINAL':'FAILED REPLICATION'}</span>
      <span>@{r.runnerHandle??'member'} · seed <code>{r.seed}</code> · {r.metrics.deltaPct}% · {r.metrics.nullResult?'null':'threshold met'}</span>
      <small>{new Date(r.startedAt).toLocaleString()} · artifact <code>{r.artifactHash.slice(0,12)}…</code></small>
    </div>)}
    {isCreator
      ?<p className="deny"><b>Your own pot</b><span>Creators cannot replicate their own pots - the server enforces independence. Another member runs the locked preregistration with a fresh seed.</span></p>
      :original&&<>
        <label>Fresh replication seed<input value={seed} onChange={e=>setSeed(e.target.value.toLowerCase())}/><small>Must be new for this pot. Model, parameters, and threshold are pinned from the locked preregistration; you cannot change them.</small></label>
        <div className="actions"><button className="primary" disabled={busy||seed.length<3} onClick={replicate}>{busy?'Replicating…':'Launch independent replication'}</button><button onClick={load}>Reload history</button></div>
      </>}
    {error&&<p className="verify-bad">{error}</p>}
  </section>);
}

function StageBar({stage}:{stage:PotView['stage']}){
  const progress=STAGES.indexOf(stage);
  return(<section className="stagebar" aria-label="Approval chain">{STAGES.map((s,i)=><div className={i<progress?'done':i===progress?'current':''} key={s}><span>{i<progress?'✓':i+1}</span><b>{label(s)}</b><small>{s==='draft'?'Creator prepares':s==='scientific'?'Independent evidence check':s==='safety'?'Boundary and harm check':'Isolated simulation'}</small></div>)}</section>);
}

function Boundary(){
  return(<section className="panel boundary"><p className="eyebrow">NON-NEGOTIABLE BOUNDARY</p><h2>Simulation stops at the screen.</h2><ul><li>Synthetic and public fixtures only</li><li>No patient or private health data</li><li>No money, securities, or ownership</li><li>No diagnosis, treatment, or efficacy claims</li><li>No wet-lab work or outside contact</li></ul></section>);
}

function Field({name,value,onChange}:{name:string;value:string;onChange:(v:string)=>void}){return <label>{name}<input value={value} onChange={e=>onChange(e.target.value)}/></label>;}
function Area({name,value,onChange,hint}:{name:string;value:string;onChange:(v:string)=>void;hint:string}){return <label>{name}<textarea rows={4} value={value} onChange={e=>onChange(e.target.value)}/><small>{hint}</small></label>;}
function Footer(){return <footer><span>POTHATCH / NIGHT LAB 08 · INDEPENDENT REPLICATION</span><span>NOINDEX · PRIVATE PREVIEW · NO EXTERNAL EXECUTION</span></footer>;}

