import {getDefaultStore} from '../src/server/default.js';
import {handleRequest} from '../src/server/router.js';
import {getBountyStore} from '../src/server/bounty.js';
import {handleBountyRequest} from '../src/server/bounty-router.js';
import {RateLimiter,clientKey,RULES} from '../src/server/ratelimit.js';

const limiter=new RateLimiter();

function robotsTxt():string{
  return process.env.PUBLIC_LAUNCH==='true'
    ?'User-agent: *\nAllow: /\nDisallow: /api/\n'
    :'User-agent: *\nDisallow: /\n';
}

export default async function handler(req:any,res:any){
  try{
    const url=new URL(req.url??'/','http://localhost');
    // vercel.json rewrites /api/:path* here with the original subpath in ?path=
    // (the platform's zero-config catch-all only routes single-segment paths).
    const sub=url.searchParams.get('path')??'';
    if(sub==='robots'){
      res.setHeader('content-type','text/plain; charset=utf-8');
      res.setHeader('cache-control','public, max-age=300');
      res.status(200).send(robotsTxt());
      return;
    }
    const path='/api/'+sub;
    const method=(req.method??'GET').toUpperCase();
    const headers=req.headers??{};
    // Best-effort throttle (per function instance); hard global caps live in the store.
    const rule=sub==='bounty/participants'&&method==='POST'
      ?RULES.register
      :method==='GET'?RULES.read:RULES.write;
    const retryAfter=limiter.check(clientKey(headers),rule);
    if(retryAfter>0){
      res.setHeader('retry-after',String(retryAfter));
      res.status(429).json({error:`Too many requests. Try again in ${retryAfter} seconds.`});
      return;
    }
    const apiReq={method,path,headers,body:req.body};
    // The earlier review-workflow prototype API stays closed on the public deployment.
    if(process.env.PUBLIC_LAUNCH==='true'&&!sub.startsWith('bounty')&&sub!=='health'){
      res.status(404).json({error:'Not found.'});
      return;
    }
    const result=sub.startsWith('bounty')
      ?await handleBountyRequest(apiReq,getBountyStore())
      :await handleRequest(apiReq,getDefaultStore());
    if(result.headers)for(const[k,v]of Object.entries(result.headers))res.setHeader(k,v);
    if(typeof result.body==='string'&&String(result.headers?.['content-type']??'').startsWith('text/'))res.status(result.status).send(result.body);
    else res.status(result.status).json(result.body);
  }catch(e){
    console.error('pothatch api failure',e);
    res.status(500).json({error:'The shared ledger hit an unexpected error. Nothing was written.'});
  }
}
