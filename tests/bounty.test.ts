import {describe,expect,it} from 'vitest';
import {MemoryBountyStore} from '../src/server/bounty.js';
import {accuracy,auc,parseKeyCsv,parseScoreCsv,rmse} from '../src/shared/bounty.js';
import {sha256} from '../src/server/receipts.js';

const TRAIN='id,f1,f2,label\n' + Array.from({length:12},(_,i)=>`r${i},${i*0.1},${i*0.2},${i%2}`).join('\n')+'\n';
const TEST='id,f1,f2\n'+Array.from({length:5},(_,i)=>`t${i+1},${i*0.3},${i*0.1}`).join('\n')+'\n';
const KEY='id,label\nt1,0\nt2,1\nt3,0\nt4,1\nt5,1\n';
const PERFECT='id,score\nt1,0.05\nt2,0.9\nt3,0.2\nt4,0.8\nt5,0.95\n';
const REVERSED='id,score\nt1,0.95\nt2,0.1\nt3,0.9\nt4,0.2\nt5,0.05\n';

async function makeStore(){return new MemoryBountyStore('test-secret');}
async function participant(store:MemoryBountyStore,handle:string){
  const r=await store.createParticipant(handle);
  return {...r.participant,token:r.token};
}
const input=(over:Record<string,unknown>={})=>({
  title:'Test challenge',statement:'Predict the held-out labels for this tiny public fixture.',
  metric:'auc' as const,trainCsv:TRAIN,testCsv:TEST,answerKeyCsv:KEY,
  deadline:new Date(Date.now()+2*3600_000).toISOString(),prize:80,attribution:'test fixture',pledgeAccepted:true,...over,
});

describe('scorer-v1',()=>{
  it('ranks a perfect submission at AUC 1 and a reversed one at 0',()=>{
    const key=parseKeyCsv(KEY);
    expect(auc(key,parseScoreCsv(PERFECT))).toBeCloseTo(1,9);
    expect(auc(key,parseScoreCsv(REVERSED))).toBeCloseTo(0,9);
  });
  it('handles ties with average ranks',()=>{
    const key=parseKeyCsv('id,label\na,1\nb,0\nc,1\nd,0\ne,1\n');
    const sub=parseScoreCsv('id,score\na,0.5\nb,0.5\nc,0.5\nd,0.5\ne,0.5\n');
    expect(auc(key,sub)).toBeCloseTo(0.5,9);
  });
  it('computes accuracy and rmse',()=>{
    const key=parseKeyCsv(KEY);
    expect(accuracy(key,parseScoreCsv(PERFECT))).toBeCloseTo(1,9);
    expect(accuracy(key,parseScoreCsv(REVERSED))).toBeCloseTo(0,9);
    const k2=parseKeyCsv('id,label\na,1\nb,4\nc,1\nd,1\ne,1\n');
    const s2=parseScoreCsv('id,score\na,1\nb,2\nc,1\nd,1\ne,1\n');
    expect(rmse(k2,s2)).toBeCloseTo(Math.sqrt(4/5),9);
  });
  it('rejects unknown ids and incomplete coverage',()=>{
    const key=parseKeyCsv(KEY);
    expect(()=>auc(key,parseScoreCsv('id,score\nt1,0.5\nt2,0.5\nt3,0.5\nt4,0.5\nt5,0.5\nzzz,0.1\n'))).toThrow(/not in the held-out set/);
    expect(()=>auc(key,parseScoreCsv('id,score\nt1,0.5\n'))).toThrow(/exactly 5/);
  });
  it('validates csv shape strictly',()=>{
    expect(()=>parseScoreCsv('id,label\na,1\n')).toThrow(/header/);
    expect(()=>parseScoreCsv('id,score\na,x\n')).toThrow(/non-numeric/);
    expect(()=>parseScoreCsv('id,score\na,1\na,2\n')).toThrow(/Duplicate/);
    expect(()=>parseKeyCsv('id,label\na,1\n')).toThrow(/5-5000/);
  });
});

describe('bounty store lifecycle',()=>{
  it('requires the prize pledge and locks the spec with commitments',async()=>{
    const store=await makeStore();
    const p=await participant(store,'solver-one');
    await expect(store.postChallenge(p,input({pledgeAccepted:false}),'idem-no-pledge')).rejects.toThrow(/pledge/i);
    const c=await store.postChallenge(p,input(),'idem-1');
    expect(c.specHash).toHaveLength(64);
    expect(c.spec.answerCommitment).toBe(sha256(KEY));
    expect(c.spec.trainSha256).toBe(sha256(TRAIN));
    expect(c.fee).toBe(0);
    expect(c.category).toBe('diagnostics');
    const receipts=await store.ledger();
    expect(receipts.some(r=>r.type==='bounty-prize-pledged')).toBe(true);
  });
  it('validates the pledge as whole US dollars',async()=>{
    const store=await makeStore();
    const p=await participant(store,'poster-val');
    await expect(store.postChallenge(p,input({prize:5}),'idem-v1')).rejects.toThrow(/whole dollar/);
    await expect(store.postChallenge(p,input({prize:50.5}),'idem-v2')).rejects.toThrow(/whole dollar/);
    await expect(store.postChallenge(p,input({prize:100000}),'idem-v3')).rejects.toThrow(/whole dollar/);
  });
  it('caps new posters until their first prize is confirmed paid',async()=>{
    const store=await makeStore();
    const p=await participant(store,'poster-new');
    await expect(store.postChallenge(p,input({prize:500}),'idem-cap1')).rejects.toThrow(/\$100/);
    const c=await store.postChallenge(p,input({prize:80}),'idem-cap2');
    const solver=await participant(store,'solver-cap2');
    await store.submit(solver,c.id,PERFECT,'idem-cap3');
    const settled=await store.getChallenge(c.id,new Date(Date.now()+3*3600_000));
    expect(settled!.status).toBe('awaiting-payment');
    await store.confirmPaid(solver,c.id);
    // first paid prize lifts the cap
    const big=await store.postChallenge(p,input({prize:500}),'idem-cap4');
    expect(big.prize).toBe(500);
  });
  it('seeds six example challenges by pothatch-lab, one per category, no prize',async()=>{
    const store=await makeStore();
    const list=await store.listChallenges();
    expect(list).toHaveLength(6);
    expect(new Set(list.map(c=>c.category)).size).toBe(6);
    expect(list.every(c=>c.status==='open'&&c.posterHandle==='pothatch-lab'&&c.prize===0)).toBe(true);
  });
  it('settles to awaiting-payment, then the winner confirms paid',async()=>{
    const store=await makeStore();
    const poster=await participant(store,'poster-a');
    const solver=await participant(store,'solver-a');
    const c=await store.postChallenge(poster,input(),'idem-2');
    const r=await store.submit(solver,c.id,PERFECT,'idem-3');
    expect(r.submission.score).toBeCloseTo(1,9);
    const settled=await store.getChallenge(c.id,new Date(Date.now()+3*3600_000));
    expect(settled!.status).toBe('awaiting-payment');
    expect(settled!.winnerHandle).toBe('solver-a');
    expect(settled!.paymentDueAt).toBeTruthy();
    expect(settled!.answerKeyRevealed).toBe(KEY);
    const paid=await store.confirmPaid(solver,c.id);
    expect(paid.status).toBe('paid');
    expect(paid.paidAt).toBeTruthy();
    expect(paid.posterRecord?.paid).toBe(1);
    const receipts=await store.ledger();
    expect(receipts.some(r=>r.type==='bounty-prize-paid-confirmed')).toBe(true);
  });
  it('lets only the winner confirm payment',async()=>{
    const store=await makeStore();
    const poster=await participant(store,'poster-w');
    const solver=await participant(store,'solver-w');
    const other=await participant(store,'solver-other');
    const c=await store.postChallenge(poster,input(),'idem-w1');
    await store.submit(solver,c.id,PERFECT,'idem-w2');
    await store.getChallenge(c.id,new Date(Date.now()+3*3600_000));
    await expect(store.confirmPaid(poster,c.id)).rejects.toThrow(/winner/);
    await expect(store.confirmPaid(other,c.id)).rejects.toThrow(/winner/);
  });
  it('flags an unpaid prize after the payment window, and a late confirmation still counts',async()=>{
    const store=await makeStore();
    const poster=await participant(store,'poster-late');
    const solver=await participant(store,'solver-late2');
    const c=await store.postChallenge(poster,input(),'idem-l1');
    await store.submit(solver,c.id,PERFECT,'idem-l2');
    const settled=await store.getChallenge(c.id,new Date(Date.now()+3*3600_000));
    const due=new Date(settled!.paymentDueAt!).getTime();
    const overdue=await store.getChallenge(c.id,new Date(due+1000));
    expect(overdue!.status).toBe('unpaid');
    expect(overdue!.posterRecord?.unpaid).toBe(1);
    const receipts=await store.ledger();
    expect(receipts.some(r=>r.type==='bounty-prize-overdue')).toBe(true);
    const latePaid=await store.confirmPaid(solver,c.id);
    expect(latePaid.status).toBe('paid');
    const receipts2=await store.ledger();
    const conf2=receipts2.find(r=>r.type==='bounty-prize-paid-confirmed');
    expect((conf2!.payload as {late?:boolean}).late).toBe(true);
  });
  it('closes unsolved challenges with no payout due',async()=>{
    const store=await makeStore();
    const poster=await participant(store,'poster-b');
    const c=await store.postChallenge(poster,input(),'idem-4');
    const settled=await store.getChallenge(c.id,new Date(Date.now()+3*3600_000));
    expect(settled!.status).toBe('closed');
    expect(settled!.winnerHandle).toBeUndefined();
  });
  it('shows settlement details to poster and winner only',async()=>{
    const store=await makeStore();
    const poster=await participant(store,'poster-s');
    const solver=await participant(store,'solver-s');
    const stranger=await participant(store,'stranger-s');
    await store.updatePaymentInfo(solver,'paypal.me/solver-s');
    const c=await store.postChallenge(poster,input(),'idem-s1');
    await store.submit(solver,c.id,PERFECT,'idem-s2');
    // still open: nothing to settle yet
    expect(await store.settlementInfo(poster,c.id)).toBeNull();
    await store.getChallenge(c.id,new Date(Date.now()+3*3600_000));
    const pv=await store.settlementInfo(poster,c.id);
    expect(pv?.role).toBe('poster');
    expect(pv?.counterpartyHandle).toBe('solver-s');
    expect(pv?.counterpartyPaymentInfo).toBe('paypal.me/solver-s');
    expect(pv?.prize).toBe(80);
    const wv=await store.settlementInfo(solver,c.id);
    expect(wv?.role).toBe('winner');
    expect(wv?.counterpartyHandle).toBe('poster-s');
    expect(await store.settlementInfo(stranger,c.id)).toBeNull();
  });
  it('picks the earlier submission on tied scores',async()=>{
    const store=await makeStore();
    const poster=await participant(store,'poster-c');
    const s1=await participant(store,'solver-early');
    const s2=await participant(store,'solver-late');
    const c=await store.postChallenge(poster,input(),'idem-5');
    const t1=new Date();
    await store.submit(s1,c.id,PERFECT,'idem-6',t1);
    await store.submit(s2,c.id,PERFECT,'idem-7',new Date(t1.getTime()+1000));
    const settled=await store.getChallenge(c.id,new Date(Date.now()+3*3600_000));
    expect(settled!.winnerHandle).toBe('solver-early');
  });
  it('enforces the per-day submission cap',async()=>{
    const store=await makeStore();
    const poster=await participant(store,'poster-d');
    const solver=await participant(store,'solver-cap');
    const c=await store.postChallenge(poster,input(),'idem-8');
    for(let i=0;i<5;i++)await store.submit(solver,c.id,PERFECT,`idem-cap-${i}`);
    await expect(store.submit(solver,c.id,PERFECT,'idem-cap-6')).rejects.toThrow(/cap/i);
  });
  it('rejects late submissions',async()=>{
    const store=await makeStore();
    const poster=await participant(store,'poster-e');
    const solver=await participant(store,'solver-e');
    const c=await store.postChallenge(poster,input(),'idem-10');
    await expect(store.submit(solver,c.id,PERFECT,'idem-11',new Date(Date.now()+3*3600_000))).rejects.toThrow();
  });
  it('keeps an append-only signed receipt chain',async()=>{
    const store=await makeStore();
    const poster=await participant(store,'poster-f');
    const solver=await participant(store,'solver-f');
    const c=await store.postChallenge(poster,input(),'idem-12');
    await store.submit(solver,c.id,PERFECT,'idem-13');
    const receipts=await store.ledger();
    expect(receipts.length).toBeGreaterThanOrEqual(3+3+2+1+1);
    for(let i=1;i<receipts.length;i++)expect(receipts[i].prevHash).toBe(receipts[i-1].hash);
    expect(receipts.every(r=>r.hash.length===64&&r.signature.length===64)).toBe(true);
  });
  it('returns stored idempotent responses',async()=>{
    const store=await makeStore();
    await store.setIdem('k1',{ok:true});
    expect(await store.getIdem('k1')).toEqual({ok:true});
    expect(await store.getIdem('nope')).toBeNull();
  });
});
