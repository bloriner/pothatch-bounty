import {describe,it,expect} from 'vitest';
import {RateLimiter,clientKey,RULES} from '../src/server/ratelimit';

describe('RateLimiter',()=>{
  it('allows up to max within a window, then blocks with retry seconds',()=>{
    const l=new RateLimiter();
    const rule={windowMs:60_000,max:2};
    expect(l.check('a',rule,1000)).toBe(0);
    expect(l.check('a',rule,2000)).toBe(0);
    const wait=l.check('a',rule,3000);
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(60);
  });
  it('resets after the window',()=>{
    const l=new RateLimiter();
    const rule={windowMs:1000,max:1};
    expect(l.check('a',rule,0)).toBe(0);
    expect(l.check('a',rule,500)).toBeGreaterThan(0);
    expect(l.check('a',rule,1001)).toBe(0);
  });
  it('tracks keys independently',()=>{
    const l=new RateLimiter();
    const rule={windowMs:1000,max:1};
    expect(l.check('a',rule,0)).toBe(0);
    expect(l.check('b',rule,0)).toBe(0);
  });
  it('prunes when oversized instead of growing forever',()=>{
    const l=new RateLimiter(5);
    const rule={windowMs:60_000,max:1};
    for(let i=0;i<20;i++)l.check('k'+i,rule,1000);
    expect(l.check('new',rule,1000)).toBe(0);
  });
});

describe('clientKey',()=>{
  it('prefers a truncated bearer token',()=>{
    expect(clientKey({authorization:'Bearer ptk_abcdefghijklmnopqrstuvwxyz'})).toBe('tok:ptk_abcdefghijkl');
  });
  it('falls back to the first forwarded IP',()=>{
    expect(clientKey({'x-forwarded-for':'1.2.3.4, 5.6.7.8'})).toBe('ip:1.2.3.4');
  });
  it('handles missing headers',()=>{
    expect(clientKey({})).toBe('ip:unknown');
  });
});

describe('rules',()=>{
  it('register is the strictest bucket',()=>{
    expect(RULES.register.max).toBeLessThan(RULES.write.max);
    expect(RULES.write.max).toBeLessThan(RULES.read.max);
  });
});
