import {createHash,createHmac,randomBytes} from 'node:crypto';
export const GENESIS='0'.repeat(64);
export const sha256=(s:string)=>createHash('sha256').update(s).digest('hex');
export function stableStringify(value:unknown):string{
  if(value===null||typeof value!=='object')return JSON.stringify(value);
  if(Array.isArray(value))return'['+value.map(stableStringify).join(',')+']';
  const o=value as Record<string,unknown>;
  return'{'+Object.keys(o).sort().map(k=>JSON.stringify(k)+':'+stableStringify(o[k])).join(',')+'}';
}
export interface ReceiptEntry{type:string;potId:string|null;actorId:string|null;at:string;payload:unknown}
export const receiptHash=(prevHash:string,entry:ReceiptEntry)=>sha256(prevHash+'.'+stableStringify(entry));
export const signReceipt=(secret:string,hash:string)=>createHmac('sha256',secret).update(hash).digest('hex');
export const hashToken=(token:string)=>sha256(token);
export const newToken=()=>'ptk_'+randomBytes(24).toString('hex');
export const newId=(prefix:string)=>prefix+'-'+randomBytes(4).toString('hex');
