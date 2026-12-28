// Side-panel workflow: snapshot -> draft steps -> recording -> grant
// validation -> plain-English approval -> hash-chained receipt.
//
// This module is pure (no chrome.*, no DOM) so the whole flow is tested
// in Node. sidepanel.js is only the thin browser shell around it.
//
// No executor is wired in here. Approving records a decision in the
// receipt; it does not click, fill or navigate anything.

import { recordPlan, replayPlan } from "./recorder.js";
import { appendReceipt, verifyChain } from "./receipt.js";
import { jsonDataSnapshot, unsafeDataReason } from "./safety-data.js";

function capture(value) {
  if (!value || typeof value !== "object" || unsafeDataReason(value)) return value;
  try { return jsonDataSnapshot(value); } catch { return value; }
}

export const ACTIONS = ["read", "extract", "fill", "click", "navigate", "wait", "assert"];
const TARGET_ACTIONS = new Set(["read", "extract", "fill", "click", "assert"]);

// Read-only by default, short-lived, capped. The person widens it on
// purpose in the side panel; nothing widens itself.
export function defaultGrant(origin = "", now = Date.now()) {
  return {
    actions: ["read", "extract"],
    origins: origin ? [origin] : [],
    maxSteps: 20,
    expiresAt: now + 15 * 60 * 1000,
  };
}

// Build a grant from side-panel inputs. Fails closed: bad input throws
// with a plain message instead of producing a wider grant.
export function grantFromInputs({ actions, originsText = "", maxSteps, expiryMinutes }, now = Date.now()) {
  actions = capture(actions);
  const chosen = [...new Set(actions || [])].filter((a) => ACTIONS.includes(a));
  if (chosen.length === 0) throw new Error("Choose at least one allowed action.");
  const origins = String(originsText)
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((raw) => {
      let url;
      try {
        url = new URL(raw);
      } catch {
        throw new Error(`Not a valid site address: ${raw}`);
      }
      if (url.protocol !== "https:" && url.protocol !== "http:") {
        throw new Error(`Only http and https sites can be granted: ${raw}`);
      }
      return url.origin;
    });
  const cap = Number(maxSteps);
  if (!Number.isInteger(cap) || cap < 1 || cap > 100) {
    throw new Error("Step cap must be a whole number from 1 to 100.");
  }
  const minutes = Number(expiryMinutes);
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 24 * 60) {
    throw new Error("Grant expiry must be between 1 minute and 24 hours.");
  }
  return {
    actions: chosen,
    origins: [...new Set(origins)],
    maxSteps: cap,
    expiresAt: now + minutes * 60 * 1000,
  };
}

// Add one draft step, checked against the snapshot it was picked from.
// Fill values are kept in the draft (and later the recording) because
// replay needs them, so secrets must never be typed here. Password and
// other non-fillable targets are refused outright.
export function addDraftStep(draft, snapshot, { action, targetId, value, url } = {}) {
  if (!Array.isArray(draft)) throw new TypeError("draft must be an array");
  draft = capture(draft);
  snapshot = capture(snapshot);
  if (!ACTIONS.includes(action)) throw new Error(`Unknown action: ${action}`);
  const step = { action };
  if (TARGET_ACTIONS.has(action)) {
    const target = (snapshot?.items || []).find((i) => i.id === targetId);
    if (!target) throw new Error("Pick a target from the latest snapshot first.");
    if (action === "fill" && !target.fillable) {
      throw new Error(`"${target.label || target.id}" cannot be filled. Password fields are never fillable.`);
    }
    step.targetId = targetId;
  }
  if (action === "fill") {
    if (value === undefined || value === "") throw new Error("A fill step needs a value.");
    step.value = String(value);
  }
  if (action === "navigate") {
    let parsed;
    try {
      parsed = new URL(String(url || ""));
    } catch {
      throw new Error("A navigate step needs a valid address.");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("Only http and https addresses can be navigated to.");
    }
    step.url = parsed.href;
  }
  return [...draft, step];
}

export function recordDraft(snapshot, draft) {
  if (!Array.isArray(draft) || draft.length === 0) {
    throw new Error("Add at least one step before recording.");
  }
  return recordPlan(snapshot, draft);
}

// Replay the recording against a fresh snapshot and validate the
// resolved plan against the grant. This is the check that must pass
// before approval is even offered.
export function checkRecording(recording, snapshot, grant) {
  return replayPlan(recording, snapshot, grant);
}

function targetLabel(step, snapshot) {
  const target = (snapshot?.items || []).find((i) => i.id === step.targetId);
  if (!target) return step.targetId || "no target";
  return target.label ? `"${target.label}" (${target.role})` : `${target.role} ${target.id}`;
}

// Plain-English line for one validated step. Fill values are never
// shown back: only that a value is present and how long it is.
export function describeStep(step, snapshot) {
  step = capture(step);
  snapshot = capture(snapshot);
  const where = step.targetId ? ` ${targetLabel(step, snapshot)}` : "";
  let line;
  switch (step.action) {
    case "read":
      line = `Read${where}.`;
      break;
    case "extract":
      line = `Extract text from${where}.`;
      break;
    case "fill":
      line = `Fill${where} with a saved value (${String(step.value ?? "").length} characters, not shown).`;
      break;
    case "click":
      line = `Click${where}.`;
      break;
    case "navigate":
      line = `Go to ${step.url}.`;
      break;
    case "wait":
      line = "Wait.";
      break;
    case "assert":
      line = `Check${where} is present.`;
      break;
    default:
      line = `${step.action}${where}.`;
  }
  if (step.escalated) {
    line += " The saved value looks like an instruction copied from a page, so it needs your approval.";
  } else if (step.needsApproval) {
    line += " Needs your approval.";
  }
  return line;
}

// What the person is being asked to approve, in plain English.
// canApprove is true only when replay resolved every target and the
// grant validator passed. A blocked or partial plan can never be
// approved from here.
export function approvalSummary(check, snapshot) {
  check = capture(check);
  snapshot = capture(snapshot);
  const failures = check?.failures || [];
  const errors = check?.validation?.errors || [];
  const steps = check?.validation?.steps || [];
  const lines = steps.map((s) => describeStep(s, snapshot));
  const approvalSteps = steps
    .map((s, i) => (s.needsApproval ? i : -1))
    .filter((i) => i >= 0);
  if (!check?.ok) {
    const reasons = [
      ...failures.map((f) => `Step ${(f.step ?? 0) + 1} could not be matched on this page (${f.reason}).`),
      ...errors.map((e) => `Blocked: ${e}.`),
    ];
    return {
      canApprove: false,
      needsApproval: false,
      headline: "This plan cannot run. Nothing was approved.",
      lines,
      reasons: reasons.length ? reasons : ["The check did not pass."],
      approvalSteps: [],
    };
  }
  return {
    canApprove: true,
    needsApproval: approvalSteps.length > 0,
    headline:
      approvalSteps.length > 0
        ? `${steps.length} step(s) checked against your grant. ${approvalSteps.length} need your approval before anything could run.`
        : `${steps.length} step(s) checked against your grant. None need approval.`,
    lines,
    reasons: [],
    approvalSteps,
  };
}

// Receipt entries must never carry fill values or page text. Steps are
// reduced to action, target identity and value length before hashing.
export function sanitiseStepsForReceipt(steps, snapshot) {
  steps = capture(steps);
  snapshot = capture(snapshot);
  return (steps || []).map((s) => ({
    action: s.action,
    ...(s.targetId ? { target: targetLabel(s, snapshot) } : {}),
    ...(s.url ? { url: s.url } : {}),
    ...(s.value !== undefined ? { valueLength: String(s.value).length } : {}),
    ...(s.needsApproval ? { needsApproval: true } : {}),
    ...(s.escalated ? { escalated: true } : {}),
  }));
}

export async function receiptEvent(chain, event, detail = {}) {
  detail = capture(detail);
  const { steps, snapshot, ...rest } = detail;
  return appendReceipt(chain || [], {
    event,
    ...rest,
    ...(steps ? { steps: sanitiseStepsForReceipt(steps, snapshot) } : {}),
  });
}

export { verifyChain };

// Masked copy of a recording for display. The stored recording keeps
// its values for replay; what is shown on screen does not.
export function maskRecording(recording) {
  recording = capture(recording);
  if (!recording || !Array.isArray(recording.steps)) return recording;
  return {
    ...recording,
    steps: recording.steps.map((s) =>
      s.value === undefined ? s : { ...s, value: `[saved value, ${String(s.value).length} characters]` },
    ),
  };
}
