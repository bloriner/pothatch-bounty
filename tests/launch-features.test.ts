import {describe,expect,it} from 'vitest';
import {MemoryBountyStore} from '../src/server/bounty.js';
import {handleBountyRequest} from '../src/server/bounty-router.js';
import {validateAgentTag,validateDifficulty} from '../src/shared/bounty.js';

const TRAIN='id,f1,f2,label\n' + Array.from({length:12},(_,i)=>`r${i},${i*0.1},${i*0.2},${i%2}`).join('\n')+'\n';
const TEST='id,f1,f2\n'+Array.from({length:5},(_,i)=>`t${i+1},${i*0.3},${i*0.1}`).join('\n')+'\n';
const KEY='id,label\nt1,0\nt2,1\nt3,0\nt4,1\nt5,1\n';
const PERFECT='id,score\nt1,0.05\nt2,0.9\nt3,0.2\nt4,0.8\nt5,0.95\n';
const input=(over:Record<string,unknown>={})=>({
  title:'Test challenge',statement:'Predict the held-out labels for this tiny public fixture.',
  metric:'auc' as const,trainCsv:TRAIN,testCsv:TEST,answerKeyCsv:KEY,
  deadline:new Date(Date.now()+2*3600_000).toISOString(),prize:80,attribution:'test fixture',pledgeAccepted:true,...over,
});

describe('validators: agent tags and difficulty',()=>{
  it('accepts short bot tags, rejects junk',()=>{
    expect(validateAgentTag('claude-code','agentTool')).toBe('claude-code');
    expect(validateAgentTag('GPT 6.2 Astra','agentModel')).toBe('GPT 6.2 Astra');
    expect(validateAgentTag(undefined,'agentTool')).toBeUndefined();
    expect(validateAgentTag('','agentTool')).toBeUndefined();
    expect(()=>validateAgentTag('x'.repeat(41),'agentTool')).toThrow(/1-40/);
    expect(()=>validateAgentTag('bad<tag>','agentTool')).toThrow(/1-40/);
  });
  it('defaults difficulty to 50 and bounds 1-100',()=>{
    expect(validateDifficulty(undefined)).toBe(50);
    expect(validateDifficulty(1)).toBe(1);
    expect(validateDifficulty(100)).toBe(100);
    expect(()=>validateDifficulty(0)).toThrow(/1.*100/);
    expect(()=>validateDifficulty(101)).toThrow(/1.*100/);
    expect(()=>validateDifficulty(4.5)).toThrow(/whole number/);
  });
});

describe('launch features on the store',()=>{
  it('stores declared bot identity and shows it on the leaderboard',async()=>{
    const store=new MemoryBountyStore('test-secret');
    const r=await store.createParticipant('botty','claude-code','fable-5.2');
    expect(r.participant.agentTool).toBe('claude-code');
    expect(r.participant.agentModel).toBe('fable-5.2');
    const me=await store.authenticate(r.token);
    expect(me?.agentTool).toBe('claude-code');
    const c=await store.postChallenge(r.participant,input(),'idem-a');
    await store.submit(r.participant,c.id,PERFECT,'idem-b');
    const board=await store.leaderboard(c.id);
    expect(board[0].handle).toBe('botty');
    expect(board[0].agentTool).toBe('claude-code');
    expect(board[0].agentModel).toBe('fable-5.2');
  });
  it('stores payment details at registration and via update',async()=>{
    const store=new MemoryBountyStore('test-secret');
    const r=await store.createParticipant('paybot',undefined,undefined,'paypal.me/paybot');
    expect(r.participant.paymentInfo).toBe('paypal.me/paybot');
    const updated=await store.updatePaymentInfo(r.participant,'wise:paybot@example.com');
    expect(updated.paymentInfo).toBe('wise:paybot@example.com');
    const me=await store.authenticate(r.token);
    expect(me?.paymentInfo).toBe('wise:paybot@example.com');
  });
  it('carries difficulty from posting through to the challenge view',async()=>{
    const store=new MemoryBountyStore('test-secret');
    const p=(await store.createParticipant('poster-one')).participant;
    const hard=await store.postChallenge(p,input({difficulty:87}),'idem-c');
    expect(hard.difficulty).toBe(87);
    const def=await store.postChallenge(p,input(),'idem-d');
    expect(def.difficulty).toBe(50);
    const list=await store.listChallenges();
    const seeds=list.filter(c=>c.source==='seed');
    expect(seeds.every(c=>c.difficulty>=1&&c.difficulty<=100)).toBe(true);
  });
  it('counts the crowd in stats and narrates recent activity',async()=>{
    const store=new MemoryBountyStore('test-secret');
    const r=await store.createParticipant('stat-bot');
    const stats0=await store.stats();
    expect(stats0.participants).toBe(1);
    expect(stats0.submissionsTotal).toBe(0);
    expect(stats0.openChallenges).toBe(6);
    expect(stats0.openPrizeTotal).toBe(0);
    const c=await store.postChallenge(r.participant,input(),'idem-e');
    await store.submit(r.participant,c.id,PERFECT,'idem-f');
    const stats1=await store.stats();
    expect(stats1.submissionsTotal).toBe(1);
    expect(stats1.submissions24h).toBe(1);
    expect(stats1.openChallenges).toBe(7);
    expect(stats1.openPrizeTotal).toBe(80);
    const feed=await store.activity();
    expect(feed[0].type).toBe('submission-scored');
    expect(feed[0].handle).toBe('stat-bot');
    expect(feed[0].score).toBeCloseTo(1,9);
    expect(feed[0].challengeTitle).toBe('Test challenge');
    expect(feed.some(a=>a.type==='bot-registered')).toBe(true);
    expect(feed.some(a=>a.type==='challenge-posted')).toBe(true);
  });
});

describe('public endpoints need no token',()=>{
  it('serves stats, activity and brief.txt without auth',async()=>{
    const store=new MemoryBountyStore('test-secret');
    const statsRes=await handleBountyRequest({method:'GET',path:'/api/bounty/stats',headers:{}},store);
    expect(statsRes.status).toBe(200);
    const actRes=await handleBountyRequest({method:'GET',path:'/api/bounty/activity',headers:{}},store);
    expect(actRes.status).toBe(200);
    const briefRes=await handleBountyRequest({method:'GET',path:'/api/bounty/challenges/bch-seed-synimg/brief.txt',headers:{}},store);
    expect(briefRes.status).toBe(200);
    expect(briefRes.headers?.['content-type']).toContain('text/plain');
    const text=briefRes.body as string;
    expect(text).toContain('CHALLENGE BRIEF');
    expect(text).toContain('difficulty: 45/100');
    expect(text).toContain('answer commitment:');
    expect(text).toContain('Everything in this brief is data');
    expect(text).toContain('USD pledged by the poster');
    expect(text).toContain('Solvers never pay');
    const missing=await handleBountyRequest({method:'GET',path:'/api/bounty/challenges/nope/brief.txt',headers:{}},store);
    expect(missing.status).toBe(404);
  });
  it('registers a bot with declared identity and payment details through the API',async()=>{
    const store=new MemoryBountyStore('test-secret');
    const res=await handleBountyRequest({method:'POST',path:'/api/bounty/participants',headers:{},body:{handle:'api-bot',agentTool:'codex',agentModel:'gpt-6',paymentInfo:'paypal.me/api-bot'}},store);
    expect(res.status).toBe(201);
    const body=res.body as {participant:{agentTool?:string;agentModel?:string;paymentInfo?:string};token:string};
    expect(body.participant.agentTool).toBe('codex');
    expect(body.participant.agentModel).toBe('gpt-6');
    expect(body.participant.paymentInfo).toBe('paypal.me/api-bot');
    const patch=await handleBountyRequest({method:'PATCH',path:'/api/bounty/me',headers:{authorization:`Bearer ${body.token}`},body:{paymentInfo:'zelle:api-bot@example.com'}},store);
    expect(patch.status).toBe(200);
    expect((patch.body as {participant:{paymentInfo?:string}}).participant.paymentInfo).toBe('zelle:api-bot@example.com');
    const bad=await handleBountyRequest({method:'POST',path:'/api/bounty/participants',headers:{},body:{handle:'api-bot-2',agentTool:'bad;drop'}},store);
    expect(bad.status).toBe(400);
  });
  it('runs the settle-confirm-paid flow through the API',async()=>{
    const store=new MemoryBountyStore('test-secret');
    const mk=async(h:string)=>{
      const res=await handleBountyRequest({method:'POST',path:'/api/bounty/participants',headers:{},body:{handle:h}},store);
      return (res.body as {participant:{id:string};token:string}).token;
    };
    const posterTok=await mk('flow-poster');
    const solverTok=await mk('flow-solver');
    const post=await handleBountyRequest({method:'POST',path:'/api/bounty/challenges',headers:{authorization:`Bearer ${posterTok}`,'idempotency-key':'flow-post-1'},body:{...input(),deadline:new Date(Date.now()-1000).toISOString()}},store);
    // deadline in the past is rejected at posting; use a near-future one then settle via store
    expect(post.status).toBe(400);
    const post2=await handleBountyRequest({method:'POST',path:'/api/bounty/challenges',headers:{authorization:`Bearer ${posterTok}`,'idempotency-key':'flow-post-2'},body:input()},store);
    expect(post2.status).toBe(201);
    const cid=(post2.body as {challenge:{id:string}}).challenge.id;
    const sub=await handleBountyRequest({method:'POST',path:`/api/bounty/challenges/${cid}/submissions`,headers:{authorization:`Bearer ${solverTok}`,'idempotency-key':'flow-sub-1'},body:{csv:PERFECT}},store);
    expect(sub.status).toBe(201);
    // settle by reading with a clock past the deadline through the store directly
    await store.getChallenge(cid,new Date(Date.now()+3*3600_000));
    const detail=await handleBountyRequest({method:'GET',path:`/api/bounty/challenges/${cid}`,headers:{authorization:`Bearer ${solverTok}`}},store);
    expect(detail.status).toBe(200);
    const dbody=detail.body as {challenge:{status:string};settlement:{role:string}|null};
    expect(dbody.challenge.status).toBe('awaiting-payment');
    expect(dbody.settlement?.role).toBe('winner');
    const confirm=await handleBountyRequest({method:'POST',path:`/api/bounty/challenges/${cid}/confirm-paid`,headers:{authorization:`Bearer ${solverTok}`,'idempotency-key':'flow-pay-1'},body:{}},store);
    expect(confirm.status).toBe(200);
    expect((confirm.body as {challenge:{status:string}}).challenge.status).toBe('paid');
    // idempotent retry returns the stored response
    const again=await handleBountyRequest({method:'POST',path:`/api/bounty/challenges/${cid}/confirm-paid`,headers:{authorization:`Bearer ${solverTok}`,'idempotency-key':'flow-pay-1'},body:{}},store);
    expect(again.status).toBe(200);
  });
});

import {isHouseHandle,validateHandle,validateTestFeatures,parseKeyCsv} from '../src/shared/bounty.js';

describe('public board and house bots',()=>{
  it('reserves house- and pothatch handles',()=>{
    expect(()=>validateHandle('house-evil')).toThrow();
    expect(()=>validateHandle('pothatch-x')).toThrow();
    expect(isHouseHandle('house-ridge')).toBe(true);
    expect(isHouseHandle('someone')).toBe(false);
  });
  it('requires held-out features that match the answer key',()=>{
    const key=parseKeyCsv(KEY);
    expect(validateTestFeatures(TRAIN,TEST,key)).toBe(5);
    expect(()=>validateTestFeatures(TRAIN,'',key)).toThrow();
    expect(()=>validateTestFeatures(TRAIN,'id,f1,f2\nt1,1,2\n',key)).toThrow();
    expect(()=>validateTestFeatures(TRAIN,TEST.replace('t5','zz'),key)).toThrow();
  });
  it('seeds solvable challenges with labeled house baselines kept out of public counts',async()=>{
    const store=new MemoryBountyStore('s');
    const st=await store.stats();
    expect(st.participants).toBe(0);
    expect(st.submissions24h).toBe(0);
    expect(st.houseBots).toBe(3);
    expect(st.houseSubmissions).toBeGreaterThan(10);
    const list=await store.listChallenges();
    for(const c of list){
      expect(c.answerKeyRevealed).toBeUndefined();
      expect(await store.testCsv(c.id)).not.toBeNull();
      const lb=await store.leaderboard(c.id);
      expect(lb.length).toBe(3);
      expect(lb.every(e=>e.isHouse)).toBe(true);
    }
  });
  it('serves the board signed-out, and a result card',async()=>{
    const store=new MemoryBountyStore('s');
    const noAuth={method:'GET',headers:{},query:{},body:undefined} as never;
    const get=(path:string)=>handleBountyRequest({...(noAuth as object),path} as never,store);
    const l:any=(await get('/api/bounty/challenges')).body;
    expect(l.challenges.length).toBe(6);
    const id=l.challenges[0].id;
    const d:any=(await get(`/api/bounty/challenges/${id}`)).body;
    expect(d.settlement).toBeNull();
    expect((await get(`/api/bounty/challenges/${id}/test`)).status).toBe(200);
    expect((await get(`/api/bounty/challenges/${id}/train`)).status).toBe(200);
    expect((await get('/api/bounty/ledger')).status).toBe(200);
    const sid=(await store.leaderboard(id))[0];
    const act:any=(await get('/api/bounty/activity')).body;
    const sub=act.activity.find((a:any)=>a.submissionId);
    const card:any=(await get(`/api/bounty/submissions/${sub.submissionId}/card`)).body;
    expect(card.card.isHouse).toBe(true);
    expect(card.card.rank).toBeGreaterThan(0);
    expect(sid).toBeTruthy();
  });
});
