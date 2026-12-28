// Read-only executor. Executes only read, extract and assert steps.
//
// This module is pure (no chrome.*, no DOM, no network): the caller
// supplies a snapshot provider, and "executing" a step means resolving
// its target in a fresh snapshot and returning the redacted label the
// snapshot already holds. It cannot click, fill or navigate, and a plan
// containing any other action is refused whole, never trimmed.
//
// It is deliberately not wired into the side panel yet. The decision
// record (docs/EXECUTOR-DECISION.md) gates wiring on a Chrome load
// test, which is still owed. Approving in the panel still runs nothing.
//
// Conditions enforced here, from that decision record:
// - Approval is bound to one exact plan: a hash of the recording, the
//   grant, the page origin and an expiry, plus a nonce. Single use.
// - Immediately before each step: fresh snapshot, target re-resolved by
//   semantic identity, plan re-validated against the grant. A renamed,
//   duplicated, hidden or vanished target aborts the run.
// - Origin change or grant expiry aborts before the next step.
// - A receipt entry is written before and after each step. If the
//   receipt cannot be written, the step does not run.
// - A stop signal cancels between steps. Each snapshot has a timeout.
// - Extracted text is returned to the caller taint-labelled and is
//   never written into the receipt (only its length).

import { replayPlan } from "./recorder.js";
import { appendReceipt, sha256 } from "./receipt.js";
import { jsonDataSnapshot, ownDataValue, unsafeDataReason } from "./safety-data.js";

function capture(value) {
  if (!value || typeof value !== "object" || unsafeDataReason(value)) return null;
  try { return jsonDataSnapshot(value); } catch { return null; }
}
function optionValue(options, key) {
  return options && typeof options === "object" ? ownDataValue(options, key).value : undefined;
}

export const READ_ONLY_ACTIONS = ["read", "extract", "assert"];
const READ_ONLY = new Set(READ_ONLY_ACTIONS);

// Nonces of approvals already spent. Default store is process-local;
// hosts that restart must pass options.approvalStore with a durable
// consume(id) -> boolean contract, or a replay after restart is possible.
const spentNonces = new Set();
const defaultStore = {
  has: (id) => spentNonces.has(id),
  consume: (id) => { if (spentNonces.has(id)) return false; spentNonces.add(id); return true; },
};

function canonicalGrant(grant) {
  return {
    actions: [...(grant?.actions || [])].sort(),
    origins: [...(grant?.origins || [])].sort(),
    maxSteps: grant?.maxSteps ?? null,
    expiresAt: grant?.expiresAt ?? null,
  };
}

async function approvalHash(recording, grant, origin, expiresAt, nonce) {
  return sha256(JSON.stringify({
    steps: recording?.steps || null,
    grant: canonicalGrant(grant),
    origin,
    expiresAt,
    nonce,
  }));
}

function originOf(url) {
  try {
    return new URL(String(url || "")).origin;
  } catch {
    return null;
  }
}

// Create a single-use approval for one exact read-only recording.
// Throws on anything that could not run, so approval is never offered
// for a plan the executor would refuse.
export async function createApproval(recording, grant, { origin, ttlMs = 5 * 60 * 1000, now = Date.now() } = {}) {
  recording = capture(recording);
  grant = capture(grant);
  if (!recording || !Array.isArray(recording.steps) || recording.steps.length === 0) {
    throw new Error("Nothing to approve: the recording is empty or malformed.");
  }
  const bad = recording.steps.find((s) => !READ_ONLY.has(s?.action));
  if (bad) {
    throw new Error(`Only read, extract and assert can run. This plan contains "${bad.action}".`);
  }
  if (!grant || typeof grant !== "object") throw new Error("A grant is required.");
  if (!origin || originOf(origin) !== origin) throw new Error("Approval needs one exact site origin.");
  if (!(grant.origins || []).includes(origin)) {
    throw new Error("That origin is not in the grant.");
  }
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error("Approval expiry must be in the future.");
  const expiresAt = now + ttlMs;
  if (grant.expiresAt && expiresAt > grant.expiresAt) {
    throw new Error("Approval cannot outlive the grant.");
  }
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  return {
    version: 1,
    origin,
    expiresAt,
    nonce,
    stepCount: recording.steps.length,
    hash: await approvalHash(recording, grant, origin, expiresAt, nonce),
  };
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

// Run a read-only recording.
//   snapshotProvider: async () => fresh snapshot of the watched tab
//   receiptSink: async (entry) => new chain; defaults to appendReceipt
//     over options.chain. A sink that throws stops the run.
//   options: { chain, now: () => ms, shouldStop: () => bool,
//              signal: AbortSignal, stepTimeoutMs }
// Returns { ok, status: "complete"|"aborted"|"refused", reason?,
//           results, completedSteps, chain }.
// A partial run is reported as partial, never retried.
export async function runReadOnly(recording, grant, approval, snapshotProvider, options = {}) {
  // JSON boundary for data inputs; function/store/signal options are
  // captured by reference once. The run binds the frozen recording,
  // grant and approval, not later Proxy reads of the originals.
  recording = capture(recording);
  grant = capture(grant);
  approval = capture(approval);
  const now = optionValue(options, "now") || Date.now;
  const stepTimeoutMs = optionValue(options, "stepTimeoutMs") ?? 10000;
  const shouldStop = optionValue(options, "shouldStop");
  const signal = optionValue(options, "signal");
  const approvalStore = optionValue(options, "approvalStore");
  const receiptSink = optionValue(options, "receiptSink");
  let chain = capture(optionValue(options, "chain") || []) || [];
  const sink = receiptSink || (async (entry) => appendReceipt(chain, entry));
  const results = [];
  const refuse = (reason) => ({ ok: false, status: "refused", reason, results, completedSteps: 0, chain });

  // Pre-flight: refuse whole, run nothing, spend nothing.
  if (!recording || !Array.isArray(recording.steps) || recording.steps.length === 0) {
    return refuse("recording-empty-or-malformed");
  }
  if (recording.steps.some((s) => !READ_ONLY.has(s?.action))) {
    return refuse("plan-not-read-only");
  }
  if (!grant || typeof grant !== "object") return refuse("grant-missing");
  if (typeof snapshotProvider !== "function") return refuse("snapshot-provider-missing");
  if (!approval || approval.version !== 1 || !approval.nonce || !approval.hash) {
    return refuse("approval-missing");
  }
  const store = approvalStore || defaultStore;
  let alreadySpent;
  try { alreadySpent = typeof store.has === "function" ? await store.has(approval.nonce) : false; }
  catch { return refuse("approval-store-unavailable"); }
  if (alreadySpent) return refuse("approval-already-used");
  if (!Number.isFinite(approval.expiresAt)) return refuse("approval-expiry-malformed");
  if (now() >= approval.expiresAt) return refuse("approval-expired");
  if (grant.expiresAt !== undefined && !Number.isFinite(grant.expiresAt)) return refuse("grant-expiry-malformed");
  if (grant.expiresAt !== undefined && now() >= grant.expiresAt) return refuse("grant-expired");
  if (!(grant.origins || []).includes(approval.origin)) return refuse("origin-not-granted");
  const expected = await approvalHash(recording, grant, approval.origin, approval.expiresAt, approval.nonce);
  if (expected !== approval.hash) return refuse("approval-does-not-match-plan");

  // From here the approval is spent, whatever happens. Consumption is
  // atomic in the store: a concurrent or replayed run loses here.
  let consumed;
  try {
    consumed = typeof store.consume === "function"
      ? await store.consume(approval.nonce)
      : (!await store.has(approval.nonce) && (await store.add(approval.nonce), true));
  } catch { return refuse("approval-store-unavailable"); }
  if (!consumed) return refuse("approval-already-used");

  const writeReceipt = async (entry) => {
    chain = await sink(entry);
    return chain;
  };
  const abort = async (reason, step) => {
    try {
      await writeReceipt({ event: "executor-aborted", reason, step, completedSteps: results.length });
    } catch { /* the abort stands even if its receipt entry cannot be written */ }
    return { ok: false, status: "aborted", reason, results, completedSteps: results.length, chain };
  };

  try {
    await writeReceipt({
      event: "executor-start", origin: approval.origin, stepCount: recording.steps.length,
    });
  } catch {
    return { ok: false, status: "aborted", reason: "receipt-write-failed", results, completedSteps: 0, chain };
  }

  for (let idx = 0; idx < recording.steps.length; idx++) {
    const step = recording.steps[idx];
    if (signal?.aborted || shouldStop?.()) return abort("stopped", idx);
    if (now() >= approval.expiresAt) return abort("approval-expired", idx);
    if (grant.expiresAt !== undefined && now() >= grant.expiresAt) return abort("grant-expired", idx);

    let snapshot;
    try {
      snapshot = await withTimeout(
        Promise.resolve().then(() => snapshotProvider()),
        stepTimeoutMs,
        "snapshot",
      );
    } catch (err) {
      return abort(`snapshot-failed: ${err.message}`, idx);
    }
    snapshot = capture(snapshot);
    if (!snapshot) return abort("snapshot-malformed", idx);
    if (originOf(snapshot?.url) !== approval.origin) return abort("origin-changed", idx);

    // Re-resolve every target and re-validate the whole plan against
    // the fresh page, not just this step: a page that changed since
    // approval voids the run before anything else happens.
    const check = replayPlan(recording, snapshot, grant);
    if (!check.ok) {
      const failure = check.failures?.[0];
      return abort(failure ? `target-${failure.reason.replace(/^target-/, "")}` : "validation-failed", idx);
    }
    const resolved = check.validation.steps[idx];
    const target = (snapshot.items || []).find((i) => i.id === resolved.targetId);
    if (!target) return abort("target-missing", idx);

    try {
      await writeReceipt({
        event: "executor-step-before", step: idx, action: step.action,
        // Identity hash, not the label: for read/extract the label is
        // the extracted page text, which stays out of the receipt.
        targetRole: target.role,
        targetHash: (await sha256(step.key || "")).slice(0, 16),
      });
    } catch {
      return abort("receipt-write-failed", idx);
    }

    // The step itself. Read and extract return the snapshot's redacted
    // label, taint-labelled as untrusted page content. Assert checks
    // presence, and the expected text when the step carries one.
    let result;
    if (step.action === "assert") {
      const expect = step.expect === undefined ? null : String(step.expect);
      const passed = expect === null
        || target.label.toLowerCase().includes(expect.toLowerCase());
      result = { step: idx, action: step.action, target: target.label, ok: passed };
      if (!passed) {
        results.push(result);
        try {
          await writeReceipt({ event: "executor-step-after", step: idx, action: step.action, ok: false });
        } catch { /* abort below still stands */ }
        return abort("assert-failed", idx);
      }
    } else {
      result = {
        step: idx, action: step.action, target: target.label, ok: true,
        output: target.label, taint: target.taint || "untrusted-page",
      };
    }
    results.push(result);

    try {
      await writeReceipt({
        event: "executor-step-after", step: idx, action: step.action, ok: true,
        ...(result.output !== undefined ? { outputLength: result.output.length } : {}),
      });
    } catch {
      return abort("receipt-write-failed", idx);
    }
  }

  try {
    await writeReceipt({ event: "executor-complete", completedSteps: results.length });
  } catch {
    return { ok: false, status: "aborted", reason: "receipt-write-failed", results, completedSteps: results.length, chain };
  }
  return { ok: true, status: "complete", results, completedSteps: results.length, chain };
}
