// Fixed-window in-memory rate limiter for the public API.
// Serverless note: the window is per function instance, so this is a
// best-effort throttle, not a hard global quota. Hard caps that must hold
// globally (e.g. submissions per challenge per day) live in the store layer.
export interface RateRule{windowMs:number;max:number}

interface Bucket{count:number;resetAt:number}

export class RateLimiter{
  private buckets=new Map<string,Bucket>();
  constructor(private readonly maxKeys=5000){}

  // Returns the number of seconds until the window resets when over limit, else 0.
  check(key:string,rule:RateRule,now=Date.now()):number{
    if(this.buckets.size>this.maxKeys)this.prune(now);
    const b=this.buckets.get(key);
    if(!b||b.resetAt<=now){
      this.buckets.set(key,{count:1,resetAt:now+rule.windowMs});
      return 0;
    }
    if(b.count>=rule.max)return Math.ceil((b.resetAt-now)/1000);
    b.count++;
    return 0;
  }

  private prune(now:number){
    for(const[k,b]of this.buckets)if(b.resetAt<=now)this.buckets.delete(k);
    // If still oversized (everything fresh), drop the oldest-reset entries.
    if(this.buckets.size>this.maxKeys){
      const ordered=[...this.buckets.entries()].sort((a,b)=>a[1].resetAt-b[1].resetAt);
      for(const[k]of ordered.slice(0,this.buckets.size-this.maxKeys))this.buckets.delete(k);
    }
  }
}

export function clientKey(headers:Record<string,string|string[]|undefined>):string{
  const raw=headers['authorization'];
  const auth=Array.isArray(raw)?raw[0]:raw;
  if(auth&&auth.startsWith('Bearer ')&&auth.length>15)return 'tok:'+auth.slice(7,23);
  const fwd=headers['x-forwarded-for'];
  const ip=(Array.isArray(fwd)?fwd[0]:fwd)?.split(',')[0]?.trim();
  return 'ip:'+(ip||'unknown');
}

export const RULES = {
  // Reads: generous, protects the database from scraping bursts.
  read:{windowMs:60_000,max:300} as RateRule,
  // Mutations (post challenge, submit): steady bot traffic fits comfortably.
  write:{windowMs:3_600_000,max:120} as RateRule,
  // Registration: one handle is plenty; farming handles is pointless (TEST
  // credits have no value) but we still throttle it.
  register:{windowMs:3_600_000,max:12} as RateRule,
};
