// Hash-chained receipt. SHA-256 via WebCrypto (browser) / node crypto fallback in tests.
export async function sha256(text){
  const buf=await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,"0")).join("");
}
export async function appendReceipt(chain, entry){
  const prev=chain.length?chain[chain.length-1].hash:"GENESIS";
  const body={...entry, prev, at:entry.at||new Date().toISOString()};
  return [...chain, {...body, hash:await sha256(JSON.stringify(body))}];
}
export async function verifyChain(chain){
  let prev="GENESIS";
  for(const e of chain){ if(e.prev!==prev) return false; const {hash,...body}=e; if(await sha256(JSON.stringify(body))!==hash) return false; prev=hash; }
  return true;
}
