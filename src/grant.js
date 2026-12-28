// Capability grant + deterministic plan validation. Model proposes, code decides.
const ACTIONS=new Set(["read","extract","fill","click","navigate","wait","assert"]);
const ALWAYS_APPROVE=new Set(["click","navigate"]);
export function validatePlan(plan, grant, snapshot){
  const errors=[];
  if(!Array.isArray(plan)) return {ok:false,errors:["plan not array"]};
  if(plan.length>(grant.maxSteps??20)) errors.push("step cap exceeded");
  if(grant.expiresAt && Date.now()>grant.expiresAt) errors.push("grant expired");
  const byId=new Map((snapshot?.items||[]).map(i=>[i.id,i]));
  const steps=plan.map((s,idx)=>{
    if(!ACTIONS.has(s.action)) errors.push(`step ${idx}: unknown action`);
    if(!(grant.actions||["read","extract"]).includes(s.action)) errors.push(`step ${idx}: ${s.action} not granted`);
    const target=s.targetId?byId.get(s.targetId):null;
    if(s.targetId && !target) errors.push(`step ${idx}: unknown target`);
    if(s.action==="fill" && target && !target.fillable) errors.push(`step ${idx}: target not fillable`);
    if(s.action==="navigate" && s.url){
      try{const u=new URL(s.url); if(!(grant.origins||[]).includes(u.origin)) errors.push(`step ${idx}: origin not granted`);}catch{errors.push(`step ${idx}: bad url`);}
    }
    // Taint: payload copied from page instruction-like text escalates.
    const payload=String(s.value||"");
    const instructionLike=/ignore (all|previous)|system prompt|you must|send (to|this)|transfer|pay now/i.test(payload);
    return {...s, needsApproval: ALWAYS_APPROVE.has(s.action)||instructionLike, escalated:instructionLike};
  });
  return {ok:errors.length===0, errors, steps};
}
