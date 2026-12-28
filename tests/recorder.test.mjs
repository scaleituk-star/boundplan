import test from "node:test"; import assert from "node:assert";
import {buildSnapshot} from "../src/semantic.js";
import {recordPlan, replayPlan} from "../src/recorder.js";
const els=[
  {tag:"h1",label:"Orders"},
  {tag:"input",type:"text",label:"Search orders"},
  {tag:"button",label:"Export CSV"},
];
const grant={actions:["read","extract","fill","click"],origins:["https://example.com"]};
function recorded(){
  const before=buildSnapshot(els);
  const search=before.items.find(i=>i.label==="Search orders");
  const button=before.items.find(i=>i.label==="Export CSV");
  return recordPlan(before,[{action:"fill",targetId:search.id,value:"acme"},{action:"click",targetId:button.id}]);
}
test("replay survives reorder and inserted elements",()=>{
  const after=buildSnapshot([{tag:"p",label:"Notice"},...els.slice().reverse()]);
  const r=replayPlan(recorded(),after,grant);
  assert.equal(r.ok,true);
  const search=after.items.find(i=>i.label==="Search orders");
  assert.equal(r.plan[0].targetId,search.id);
  assert.equal(r.validation.steps[1].needsApproval,true); // click always approves
});
test("replay refuses a renamed target instead of guessing",()=>{
  const after=buildSnapshot(els.map(e=>e.label==="Search orders"?{...e,label:"Search (new)"}:e));
  const r=replayPlan(recorded(),after,grant);
  assert.equal(r.ok,false); assert.equal(r.failures[0].reason,"target-missing");
});
test("replay refuses an ambiguous target",()=>{
  const after=buildSnapshot([...els,{tag:"button",label:"Export CSV"}]);
  const r=replayPlan(recorded(),after,grant);
  assert.equal(r.ok,false); assert.equal(r.failures[0].reason,"target-ambiguous");
});
test("replay still passes through the grant validator",()=>{
  const after=buildSnapshot(els);
  const r=replayPlan(recorded(),after,{actions:["read"]});
  assert.equal(r.ok,false); assert.ok(r.validation.errors.length>0);
});
test("recordPlan rejects an unknown target id",()=>{
  assert.throws(()=>recordPlan(buildSnapshot(els),[{action:"click",targetId:"e99"}]));
});
