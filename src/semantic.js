// Pure semantic snapshot builder. Input: array of element descriptors
// {tag, role, label, text, type, href, visible}. Output: compact typed snapshot.
// Page content is untrusted data: every text field is taint-labelled.
const FORBIDDEN_TYPES = new Set(["password"]);
export function redact(value=""){
  return String(value)
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,"[email]")
    .replace(/\b(?:\d[ -]?){13,19}\b/g,"[card-like]")
    .replace(/\b\d{6}\b/g,"[code-like]");
}
export function buildSnapshot(elements, {url="", title="", cap=200}={}){
  const items=[];
  for(const el of elements){
    if(el.visible===false) continue;
    if(items.length>=cap) break;
    const type=(el.type||"").toLowerCase();
    items.push({
      id:`e${items.length+1}`,
      tag:(el.tag||"").toLowerCase(),
      role:el.role||inferRole(el),
      label:type==="password"?"[password field]":redact(el.label||el.text||"").trim().slice(0,120),
      ...(el.href?{href:el.href}:{}),
      ...(type?{inputType:type}:{}),
      fillable:["input","textarea","select"].includes((el.tag||"").toLowerCase()) && !FORBIDDEN_TYPES.has(type),
      taint:"untrusted-page"
    });
  }
  return {version:1,url,title:redact(title),count:items.length,truncated:elements.length>items.length,items};
}
function inferRole(el){
  const t=(el.tag||"").toLowerCase();
  return {a:"link",button:"button",input:"textbox",textarea:"textbox",select:"combobox",h1:"heading",h2:"heading",h3:"heading",table:"table",form:"form"}[t]||"generic";
}
export function snapshotText(snap){return JSON.stringify(snap);}
