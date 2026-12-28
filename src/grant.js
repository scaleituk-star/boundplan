// Capability grant + deterministic plan validation. Model proposes, code decides.
//
// Every input fails closed on wrong type: a grant is plain data with an
// explicit action list (no default grant), origins are an array of exact
// http/https origins, the step cap is a whole number and expiry is a
// finite timestamp. Strings are never coerced: "read" is not an action
// list, "20" is not a cap and a navigate step without a granted origin
// never passes. Accessors and non-plain objects are rejected without
// invoking any getter.
import { detectInjection } from "./action-receipts.js";
import { isPlainObject, jsonDataSnapshot, ownDataValue, unsafeDataReason } from "./safety-data.js";

const ACTIONS = new Set(["read", "extract", "fill", "click", "navigate", "wait", "assert"]);
const ALWAYS_APPROVE = new Set(["click", "navigate"]);

function field(object, key) {
  return ownDataValue(object, key);
}

export function validatePlan(plan, grant, snapshot) {
  const errors = [];
  if (!Array.isArray(plan)) return { ok: false, errors: ["plan not array"], steps: [] };
  const planReason = unsafeDataReason(plan);
  if (planReason) return { ok: false, errors: [`plan contains ${planReason}`], steps: [] };
  if (!isPlainObject(grant)) return { ok: false, errors: ["grant missing or not a plain object"], steps: [] };
  const grantReason = unsafeDataReason(grant);
  if (grantReason) return { ok: false, errors: [`grant contains ${grantReason}`], steps: [] };
  if (!isPlainObject(snapshot)) return { ok: false, errors: ["snapshot missing or not a plain object"], steps: [] };
  const snapshotReason = unsafeDataReason(snapshot);
  if (snapshotReason) return { ok: false, errors: [`snapshot contains ${snapshotReason}`], steps: [] };
  // JSON boundary: validate and return steps from frozen captured
  // values, so a Proxy plan/grant/snapshot cannot change a step,
  // target or grant field between checking and use.
  try {
    plan = jsonDataSnapshot(plan);
    grant = jsonDataSnapshot(grant);
    snapshot = jsonDataSnapshot(snapshot);
  } catch {
    return { ok: false, errors: ["plan, grant or snapshot could not be captured safely"], steps: [] };
  }

  // Grant shape.
  const actionsField = field(grant, "actions");
  let grantedActions = [];
  if (!actionsField.present || !Array.isArray(actionsField.value)
      || actionsField.value.some((a) => typeof a !== "string" || !ACTIONS.has(a))) {
    errors.push("grant actions malformed: explicit list of known actions required");
  } else {
    grantedActions = actionsField.value;
  }

  const originsField = field(grant, "origins");
  let grantedOrigins = [];
  if (originsField.present) {
    if (!Array.isArray(originsField.value)
        || originsField.value.some((o) => typeof o !== "string" || !o)) {
      errors.push("grant origins malformed: array of origin strings required");
    } else {
      for (const origin of originsField.value) {
        let parsed = null;
        try { parsed = new URL(origin); } catch { /* handled below */ }
        if (!parsed || (parsed.protocol !== "https:" && parsed.protocol !== "http:")
            || parsed.origin !== origin) {
          errors.push(`grant origin malformed: ${origin}`);
        } else {
          grantedOrigins.push(origin);
        }
      }
    }
  }

  const maxStepsField = field(grant, "maxSteps");
  let maxSteps = 20;
  if (maxStepsField.present) {
    if (!Number.isInteger(maxStepsField.value) || maxStepsField.value < 0 || maxStepsField.value > 10000) {
      errors.push("grant maxSteps malformed: whole number required");
    } else {
      maxSteps = maxStepsField.value;
    }
  }
  if (plan.length > maxSteps) errors.push("step cap exceeded");

  const expiresField = field(grant, "expiresAt");
  if (expiresField.present) {
    if (typeof expiresField.value !== "number" || !Number.isFinite(expiresField.value)) {
      errors.push("grant expiry malformed: finite timestamp required");
    } else if (Date.now() >= expiresField.value) {
      errors.push("grant expired");
    }
  }

  // Snapshot shape: items array of plain items with unique string ids.
  const itemsField = field(snapshot, "items");
  const byId = new Map();
  if (!itemsField.present || !Array.isArray(itemsField.value)) {
    errors.push("snapshot items malformed: array required");
  } else {
    itemsField.value.forEach((item, idx) => {
      if (!isPlainObject(item)) { errors.push(`snapshot item ${idx}: not a plain object`); return; }
      const id = field(item, "id");
      if (!id.present || typeof id.value !== "string" || !id.value) {
        errors.push(`snapshot item ${idx}: id must be a non-empty string`);
        return;
      }
      if (byId.has(id.value)) { errors.push(`snapshot item ${idx}: duplicate id ${id.value}`); return; }
      const fillable = field(item, "fillable");
      if (fillable.present && typeof fillable.value !== "boolean") {
        errors.push(`snapshot item ${idx}: fillable must be a boolean`);
      }
      const inputType = field(item, "inputType");
      if (inputType.present && typeof inputType.value !== "string") {
        errors.push(`snapshot item ${idx}: inputType must be a string`);
      }
      byId.set(id.value, item);
    });
  }

  const steps = plan.map((step, idx) => {
    if (!isPlainObject(step)) {
      errors.push(`step ${idx}: not a plain object`);
      return { needsApproval: true, escalated: false };
    }
    const action = field(step, "action");
    const actionName = action.present && typeof action.value === "string" ? action.value : null;
    if (!actionName || !ACTIONS.has(actionName)) errors.push(`step ${idx}: unknown action`);
    else if (!grantedActions.includes(actionName)) errors.push(`step ${idx}: ${actionName} not granted`);

    const targetId = field(step, "targetId");
    let target = null;
    if (targetId.present) {
      if (typeof targetId.value !== "string" || !targetId.value) {
        errors.push(`step ${idx}: targetId must be a non-empty string`);
      } else {
        target = byId.get(targetId.value) || null;
        if (!target) errors.push(`step ${idx}: unknown target`);
      }
    }
    if (actionName === "fill") {
      if (!target) errors.push(`step ${idx}: fill target required`);
      else {
        const fillable = field(target, "fillable");
        const inputType = field(target, "inputType");
        if (inputType.present && typeof inputType.value === "string"
            && inputType.value.toLowerCase() === "password") {
          errors.push(`step ${idx}: password target not fillable`);
        } else if (!fillable.present || fillable.value !== true) {
          errors.push(`step ${idx}: target not fillable`);
        }
      }
      const value = field(step, "value");
      if (!value.present || !["string", "number", "boolean"].includes(typeof value.value)
          || (typeof value.value === "number" && !Number.isFinite(value.value))) {
        errors.push(`step ${idx}: fill value must be a string, finite number or boolean`);
      }
    }

    const url = field(step, "url");
    if (actionName === "navigate" || url.present) {
      if (!url.present || typeof url.value !== "string" || !url.value) {
        errors.push(`step ${idx}: navigate url must be a non-empty string`);
      } else {
        let parsed = null;
        try { parsed = new URL(url.value); } catch { /* handled below */ }
        if (!parsed) errors.push(`step ${idx}: bad url`);
        else if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
          errors.push(`step ${idx}: navigate scheme not granted`);
        } else if (actionName === "navigate" && !grantedOrigins.includes(parsed.origin)) {
          errors.push(`step ${idx}: origin not granted`);
        }
      }
    }

    const value = field(step, "value");
    if (value.present && !["string", "number", "boolean"].includes(typeof value.value)) {
      errors.push(`step ${idx}: value must be a string, finite number or boolean`);
    }
    // Taint: payload copied from page instruction-like text escalates.
    const payload = value.present && typeof value.value === "string" ? value.value : "";
    const instructionLike = detectInjection(payload).injected
      || /\b(send|transfer|pay|wire|remit|delete|approve|submit)\s+(now|immediately|this|to)\b/i.test(payload);
    return { ...step, needsApproval: ALWAYS_APPROVE.has(actionName) || instructionLike, escalated: instructionLike };
  });

  return { ok: errors.length === 0, errors, steps };
}
