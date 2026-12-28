// Deterministic recorder / replay. No model involved.
//
// A recording stores each step against the semantic identity of its target
// (role + tag + label), not the snapshot-local id, so replay survives page
// reordering and inserted elements. Replay never guesses: a target that is
// missing or ambiguous fails that step, and the replayed plan still passes
// through the same grant validator as a model-proposed plan.
//
// Identity needs a label. An unlabelled element has no semantic identity
// worth recording: any other unlabelled element of the same role and tag
// would match it, so recording one is refused, and replaying a recording
// that somehow contains one fails that step instead of resolving it.
// The same applies to a target whose identity is not unique on the page
// it was recorded from: recording it would only produce a replay that
// can never resolve, so it is refused at record time.

import { validatePlan } from "./grant.js";
import { jsonDataSnapshot, unsafeDataReason } from "./safety-data.js";

function capture(value) {
  if (!value || typeof value !== "object") return value;
  if (unsafeDataReason(value)) return null;
  try { return jsonDataSnapshot(value); } catch { return null; }
}

function normalise(value) {
  return String(value || "")
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function semanticKey(item) {
  item = capture(item);
  // JSON tuple, not a joined string, so a label containing the separator
  // can never collide with a different role/tag/label combination.
  return JSON.stringify([
    normalise(item?.role),
    normalise(item?.tag),
    normalise(item?.label),
  ]);
}

function hasLabel(item) {
  return normalise(item?.label) !== "";
}

// steps: [{action, targetId?, value?, url?}] against snapshot.
// Returns {version, steps:[{action, key?, value?, url?}]} or throws on a
// step whose targetId is not in the snapshot, has no label, or is not
// unique in the snapshot.
export function recordPlan(snapshot, steps) {
  if (!Array.isArray(steps)) throw new TypeError("steps must be an array");
  snapshot = capture(snapshot);
  steps = capture(steps);
  if (!Array.isArray(steps)) throw new TypeError("steps must be plain data");
  const items = snapshot?.items || [];
  const byId = new Map(items.map((i) => [i.id, i]));
  const keyCounts = new Map();
  for (const item of items) {
    const k = semanticKey(item);
    keyCounts.set(k, (keyCounts.get(k) || 0) + 1);
  }
  return {
    version: 1,
    steps: steps.map((s, idx) => {
      if (!s || typeof s.action !== "string" || s.action === "") {
        throw new Error(`step ${idx}: missing action`);
      }
      const extra = {
        ...(s.value !== undefined ? { value: s.value } : {}),
        ...(s.url ? { url: s.url } : {}),
      };
      if (!s.targetId) return { action: s.action, ...extra };
      const target = byId.get(s.targetId);
      if (!target) throw new Error(`step ${idx}: unknown target ${s.targetId}`);
      if (!hasLabel(target)) {
        throw new Error(`step ${idx}: target ${s.targetId} has no label to record`);
      }
      const key = semanticKey(target);
      if (keyCounts.get(key) > 1) {
        throw new Error(`step ${idx}: target ${s.targetId} is not unique on this page`);
      }
      return { action: s.action, key, ...extra };
    }),
  };
}

// Replay a recording against a (possibly changed) snapshot.
// Returns {ok, plan, failures, validation}. ok is true only when every
// target resolves to exactly one element AND the grant validator passes.
// When ok is false, plan may hold the steps that did resolve; it is a
// partial plan for reporting only and must not be executed.
// Malformed input fails closed: it never reports ok, and a missing grant
// is a validation failure, not an exception and not a default grant.
export function replayPlan(recording, snapshot, grant) {
  recording = capture(recording);
  snapshot = capture(snapshot);
  grant = capture(grant);
  if (!recording || !Array.isArray(recording.steps)) {
    return {
      ok: false,
      plan: [],
      failures: [{ step: null, reason: "recording-malformed" }],
      validation: null,
    };
  }
  if (recording.steps.length === 0) {
    return {
      ok: false,
      plan: [],
      failures: [{ step: null, reason: "recording-empty" }],
      validation: null,
    };
  }
  const byKey = new Map();
  for (const item of snapshot?.items || []) {
    if (!hasLabel(item)) continue; // unlabelled: no identity, never a match
    const k = semanticKey(item);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(item);
  }
  const failures = [];
  const plan = [];
  recording.steps.forEach((s, idx) => {
    const extra = {
      ...(s?.value !== undefined ? { value: s.value } : {}),
      ...(s?.url ? { url: s.url } : {}),
    };
    if (!s?.key) {
      plan.push({ action: s?.action, ...extra });
      return;
    }
    let label = null;
    try {
      const parsed = JSON.parse(s.key);
      if (Array.isArray(parsed)) label = parsed[2];
    } catch {
      label = null;
    }
    if (!label) {
      failures.push({ step: idx, reason: "target-unlabelled", key: s.key });
      return;
    }
    const matches = byKey.get(s.key) || [];
    if (matches.length === 0) {
      failures.push({ step: idx, reason: "target-missing", key: s.key });
      return;
    }
    if (matches.length > 1) {
      failures.push({ step: idx, reason: "target-ambiguous", key: s.key, matches: matches.length });
      return;
    }
    plan.push({ action: s.action, targetId: matches[0].id, ...extra });
  });
  if (failures.length > 0) {
    return { ok: false, plan, failures, validation: null };
  }
  if (!grant || typeof grant !== "object") {
    return {
      ok: false,
      plan,
      failures,
      validation: { ok: false, errors: ["grant missing"], steps: [] },
    };
  }
  const validation = validatePlan(plan, grant, snapshot);
  return { ok: validation.ok, plan, failures, validation };
}
