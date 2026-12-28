import test from "node:test"; import assert from "node:assert";
import {buildSnapshot} from "../src/semantic.js";
import {recordPlan, replayPlan, semanticKey} from "../src/recorder.js";

const grant={actions:["read","extract","fill","click","navigate","wait"],
  origins:["https://example.com"]};
const els=[
  {tag:"h1",label:"Orders"},
  {tag:"input",type:"text",label:"Search orders"},
  {tag:"button",label:"Export CSV"},
];
function recorded(steps,from=els){
  return recordPlan(buildSnapshot(from),steps);
}
const clickExport=()=>recorded([{action:"click",targetId:"e3"}]);

test("label case and whitespace changes still resolve",()=>{
  const after=buildSnapshot(els.map(e=>e.label==="Export CSV"
    ?{...e,label:"  export   csv\n"}:e));
  const r=replayPlan(clickExport(),after,grant);
  assert.equal(r.ok,true);
  assert.equal(r.plan[0].targetId,"e3");
});

test("unicode composed and decomposed labels resolve the same",()=>{
  const rec=recorded([{action:"click",targetId:"e1"}],
    [{tag:"button",label:"Café menu"}]);            // composed é
  const after=buildSnapshot([{tag:"button",label:"Café menu"}]); // decomposed
  assert.equal(replayPlan(rec,after,grant).ok,true);
});

test("same label on a different tag or role does not resolve",()=>{
  const after=buildSnapshot([
    {tag:"h1",label:"Orders"},
    {tag:"input",type:"text",label:"Search orders"},
    {tag:"a",label:"Export CSV",href:"https://example.com/export"},
  ]);
  const r=replayPlan(clickExport(),after,grant);
  assert.equal(r.ok,false);
  assert.equal(r.failures[0].reason,"target-missing");
});

test("same label, different tag: each records and replays to itself",()=>{
  const page=[
    {tag:"button",label:"Export"},
    {tag:"a",label:"Export",href:"https://example.com/export"},
  ];
  const rec=recorded([{action:"click",targetId:"e2"}],page);
  const after=buildSnapshot(page.slice().reverse());
  const r=replayPlan(rec,after,grant);
  assert.equal(r.ok,true);
  assert.equal(r.plan[0].targetId,"e1"); // the link, now first
});

test("a label containing the key separator cannot collide",()=>{
  const a={role:"button",tag:"button",label:"a|b"};
  const b={role:"button",tag:"button|a",label:"b"};
  assert.notEqual(semanticKey(a),semanticKey(b));
});

test("recording an unlabelled target is refused",()=>{
  const page=[{tag:"button",label:""},{tag:"button",label:"Save"}];
  assert.throws(()=>recorded([{action:"click",targetId:"e1"}],page),
    /no label/);
  const spaces=[{tag:"button",label:"   "}];
  assert.throws(()=>recorded([{action:"click",targetId:"e1"}],spaces),
    /no label/);
});

test("replay never resolves to an unlabelled element",()=>{
  // Hand-made recording with an empty-label key: must fail, not match
  // whatever unlabelled button happens to be on the page now.
  const rec={version:1,steps:[{action:"click",
    key:semanticKey({role:"button",tag:"button",label:""})} ]};
  const after=buildSnapshot([{tag:"p",label:"Notice"},{tag:"button",label:""}]);
  const r=replayPlan(rec,after,grant);
  assert.equal(r.ok,false);
  assert.equal(r.failures[0].reason,"target-unlabelled");
  assert.equal(r.plan.length,0);
});

test("recording a target that is not unique on the page is refused",()=>{
  const page=[...els,{tag:"button",label:"Export CSV"}];
  assert.throws(()=>recorded([{action:"click",targetId:"e3"}],page),
    /not unique/);
});

test("hidden or truncated-away target replays as missing, not a guess",()=>{
  const hidden=buildSnapshot(els.map(e=>e.label==="Export CSV"
    ?{...e,visible:false}:e));
  let r=replayPlan(clickExport(),hidden,grant);
  assert.equal(r.ok,false);
  assert.equal(r.failures[0].reason,"target-missing");
  const truncated=buildSnapshot(els,{cap:2});
  assert.equal(truncated.truncated,true);
  r=replayPlan(clickExport(),truncated,grant);
  assert.equal(r.ok,false);
  assert.equal(r.failures[0].reason,"target-missing");
});

test("every failed step is reported, partial plan is not ok",()=>{
  const rec=recorded([
    {action:"fill",targetId:"e2",value:"acme"},
    {action:"click",targetId:"e3"},
  ]);
  const after=buildSnapshot([{tag:"h1",label:"Orders"}]);
  const r=replayPlan(rec,after,grant);
  assert.equal(r.ok,false);
  assert.deepEqual(r.failures.map(f=>[f.step,f.reason]),
    [[0,"target-missing"],[1,"target-missing"]]);
  assert.equal(r.validation,null);
});

test("falsy fill values and targetless steps survive record and replay",()=>{
  const rec=recorded([
    {action:"fill",targetId:"e2",value:""},
    {action:"fill",targetId:"e2",value:0},
    {action:"wait",value:false},
    {action:"navigate",url:"https://example.com/orders"},
  ]);
  const r=replayPlan(rec,buildSnapshot(els),grant);
  assert.equal(r.ok,true);
  assert.deepEqual(r.plan.map(s=>s.value),["",0,false,undefined]);
  assert.equal(r.plan[3].url,"https://example.com/orders");
  assert.equal(r.validation.steps[3].needsApproval,true); // navigate approves
});

test("replay of a password fill is blocked by the grant validator",()=>{
  const page=[{tag:"input",type:"password",label:"Password"}];
  const rec=recorded([{action:"fill",targetId:"e1",value:"x"}],page);
  const r=replayPlan(rec,buildSnapshot(page),grant);
  assert.equal(r.ok,false);
  assert.match(r.validation.errors[0],/not fillable/);
});

test("expired grant and step cap still bind on replay",()=>{
  const after=buildSnapshot(els);
  let r=replayPlan(clickExport(),after,{...grant,expiresAt:Date.now()-1});
  assert.equal(r.ok,false);
  assert.match(r.validation.errors.join(" "),/expired/);
  r=replayPlan(clickExport(),after,{...grant,maxSteps:0});
  assert.equal(r.ok,false);
  assert.match(r.validation.errors.join(" "),/step cap/);
});

test("navigate to an ungranted origin is blocked on replay",()=>{
  const rec=recorded([{action:"navigate",url:"https://other.example/x"}]);
  const r=replayPlan(rec,buildSnapshot(els),grant);
  assert.equal(r.ok,false);
  assert.match(r.validation.errors.join(" "),/origin not granted/);
});

test("malformed and empty recordings fail closed, never ok",()=>{
  for(const bad of [null,undefined,{},{steps:"nope"}]){
    const r=replayPlan(bad,buildSnapshot(els),grant);
    assert.equal(r.ok,false);
    assert.equal(r.failures[0].reason,"recording-malformed");
  }
  const empty=replayPlan({version:1,steps:[]},buildSnapshot(els),grant);
  assert.equal(empty.ok,false);
  assert.equal(empty.failures[0].reason,"recording-empty");
});

test("missing grant is a validation failure, not a crash or a default",()=>{
  const r=replayPlan(clickExport(),buildSnapshot(els),undefined);
  assert.equal(r.ok,false);
  assert.deepEqual(r.validation.errors,["grant missing"]);
});

test("recordPlan rejects malformed steps",()=>{
  assert.throws(()=>recordPlan(buildSnapshot(els),"nope"),/array/);
  assert.throws(()=>recorded([{targetId:"e3"}]),/missing action/);
  assert.throws(()=>recorded([null]),/missing action/);
});

test("record and replay are deterministic and do not mutate inputs",()=>{
  const before=buildSnapshot(els);
  const steps=[{action:"fill",targetId:"e2",value:"acme"},
               {action:"click",targetId:"e3"}];
  const snapshotCopy=structuredClone(before);
  const stepsCopy=structuredClone(steps);
  const rec1=recordPlan(before,steps);
  const rec2=recordPlan(before,steps);
  assert.deepEqual(rec1,rec2);
  const after=buildSnapshot(els.slice().reverse());
  const r1=replayPlan(rec1,after,grant);
  const r2=replayPlan(rec1,after,grant);
  assert.deepEqual(r1,r2);
  assert.equal(r1.ok,true);
  assert.deepEqual(before,snapshotCopy);
  assert.deepEqual(steps,stepsCopy);
});
