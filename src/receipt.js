// Hash-chained receipt. SHA-256 via WebCrypto (browser) / node crypto fallback in tests.
//
// Honesty limit: a hash chain detects edits, reordering and middle
// deletions. It cannot detect tail truncation on its own: a shortened
// chain is still internally valid. Completeness needs a head commitment
// (entry count + head hash) held separately from the chain, checked with
// verifyReceipts(chain, { commitment }). Without one, verification must
// report completeness as unverified, never as proven.
import { isPlainObject, jsonDataSnapshot, ownDataValue, unsafeDataReason } from "./safety-data.js";
export async function sha256(text){
  const buf=await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,"0")).join("");
}
export async function appendReceipt(chain, entry){
  if(!Array.isArray(chain)||unsafeDataReason(chain)) throw new TypeError("receipt chain must be plain data");
  if(!isPlainObject(entry)||unsafeDataReason(entry)) throw new TypeError("receipt entry must be plain data");
  // Capture once: a Proxy chain/entry cannot change prev, seq or body
  // between validation, hashing and the returned chain.
  chain=jsonDataSnapshot(chain); entry=jsonDataSnapshot(entry);
  const prev=chain.length?ownDataValue(chain[chain.length-1],"hash").value:"GENESIS";
  if(typeof prev!=="string"||!prev) throw new TypeError("receipt chain head malformed");
  const at=ownDataValue(entry,"at");
  const body={};
  for(const k of Object.keys(entry)) body[k]=ownDataValue(entry,k).value;
  body.seq=chain.length; body.prev=prev;
  body.at=at.present&&typeof at.value==="string"&&at.value?at.value:new Date().toISOString();
  return [...chain, {...body, hash:await sha256(JSON.stringify(body))}];
}
export async function verifyChain(chain){
  if(!Array.isArray(chain)||unsafeDataReason(chain)) return false;
  try{ chain=jsonDataSnapshot(chain); }catch{ return false; }
  let prev="GENESIS";
  for(let i=0;i<chain.length;i++){
    const e=chain[i];
    if(!isPlainObject(e)||ownDataValue(e,"prev").value!==prev) return false;
    const seq=ownDataValue(e,"seq");
    if(seq.present&&seq.value!==i) return false;
    const hash=ownDataValue(e,"hash").value;
    const body={};
    for(const k of Object.keys(e)) if(k!=="hash") body[k]=ownDataValue(e,k).value;
    let serialised;
    try{ serialised=JSON.stringify(body); }catch{ return false; }
    if(typeof hash!=="string"||serialised===undefined||await sha256(serialised)!==hash) return false;
    prev=hash;
  }
  return true;
}
// Commitment to hold outside the chain (another device, a signed note, a
// second log). Comparing it later is what makes truncation detectable.
export async function headCommitment(chain){
  if(Array.isArray(chain)&&!unsafeDataReason(chain)){
    try{ chain=jsonDataSnapshot(chain); }catch{ chain=[]; }
  }
  const entries=Array.isArray(chain)&&!unsafeDataReason(chain)?chain.length:0;
  const rawHead=entries?ownDataValue(chain[entries-1],"hash").value:"GENESIS";
  const head=typeof rawHead==="string"?rawHead:"GENESIS";
  return { entries, head, commitment: await sha256(JSON.stringify({entries,head})) };
}
