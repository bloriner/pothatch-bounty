import {randomBytes} from 'node:crypto';
import {Store} from './store.js';
import {MemoryStore} from './memory.js';
import {PostgresStore} from './postgres.js';
let cached:Store|null=null;
export function getDefaultStore():Store{
  if(cached)return cached;
  const url=process.env.POSTGRES_URL;
  const secret=process.env.RECEIPT_HMAC_SECRET||randomBytes(32).toString('hex');
  cached=url?new PostgresStore(url,secret):new MemoryStore(secret);
  return cached;
}
