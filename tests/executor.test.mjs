import test from "node:test";
import assert from "node:assert/strict";
import { buildSnapshot } from "../src/semantic.js";
import { recordPlan } from "../src/recorder.js";
import { verifyChain } from "../src/receipt.js";
import { createApproval, runReadOnly } from "../src/executor.js";

const URL1 = "https://example.com/orders";
const page = [
  { tag: "h1", label: "Orders" },
  { tag: "input", type: "text", label: "Search orders" },
  { tag: "button", label: "Export CSV" },
  { tag: "p", label: "Contact ops@example.com" },
];
const snap = (elements = page, url = URL1) => buildSnapshot(elements, { url });
const byLabel = (s, label) => s.items.find((i) => i.label === label);

function recordingFor(steps) {
  const s = snap();
  return recordPlan(s, steps.map(([action, label, extra = {}]) => ({
    action, targetId: byLabel(s, label).id, ...extra,
  })));
}
const grant = (now = Date.now()) => ({
  actions: ["read", "extract", "assert"],
  origins: ["https://example.com"],
  maxSteps: 10,
  expiresAt: now + 15 * 60 * 1000,
});
async function approved(recording, g = grant(), now = Date.now()) {
  return createApproval(recording, g, { origin: "https://example.com", now });
}

test("executor: read, extract and assert complete on a reordered page", async () => {
  const recording = recordingFor([
    ["read", "Orders"], ["extract", "Contact [email]"], ["assert", "Export CSV"],
  ]);
  const g = grant();
  const reordered = snap([...page].reverse());
  const run = await runReadOnly(recording, g, await approved(recording, g), async () => reordered);
  assert.equal(run.ok, true);
  assert.equal(run.status, "complete");
  assert.equal(run.completedSteps, 3);
  assert.equal(run.results[0].output, "Orders");
  assert.equal(run.results[1].output, "Contact [email]");
  assert.equal(run.results[1].taint, "untrusted-page");
  assert.equal(await verifyChain(run.chain), true);
  // Extracted page text stays out of the receipt; only lengths go in.
  assert.equal(JSON.stringify(run.chain).includes("Contact [email]"), false);
});

test("executor: a plan with fill, click or navigate is refused whole", async () => {
  for (const action of ["fill", "click", "navigate", "wait"]) {
    const recording = { version: 1, steps: [{ action, key: '["heading","h1","orders"]' }] };
    const g = { ...grant(), actions: [...grant().actions, action] };
    await assert.rejects(() => approved(recording, g), /Only read, extract and assert/);
    const run = await runReadOnly(recording, g, { version: 1, nonce: "x", hash: "y" }, async () => snap());
    assert.equal(run.status, "refused");
    assert.equal(run.completedSteps, 0);
  }
});

test("executor: approval is single use and bound to the exact plan and grant", async () => {
  const recording = recordingFor([["read", "Orders"]]);
  const g = grant();
  const approval = await approved(recording, g);
  const first = await runReadOnly(recording, g, approval, async () => snap());
  assert.equal(first.ok, true);
  const replayed = await runReadOnly(recording, g, approval, async () => snap());
  assert.equal(replayed.status, "refused");
  assert.equal(replayed.reason, "approval-already-used");

  const other = recordingFor([["read", "Export CSV"]]);
  const mismatched = await runReadOnly(other, g, await approved(recording, g), async () => snap());
  assert.equal(mismatched.reason, "approval-does-not-match-plan");

  const wider = { ...g, maxSteps: 99 };
  const grantChanged = await runReadOnly(recording, wider, await approved(recording, g), async () => snap());
  assert.equal(grantChanged.reason, "approval-does-not-match-plan");
});

test("executor: expired approval and ungranted origin refuse before running", async () => {
  const recording = recordingFor([["read", "Orders"]]);
  const now = Date.now();
  const g = grant(now);
  const approval = await createApproval(recording, g, {
    origin: "https://example.com", ttlMs: 1000, now,
  });
  const expired = await runReadOnly(recording, g, approval, async () => snap(), { now: () => now + 2000 });
  assert.equal(expired.reason, "approval-expired");
  await assert.rejects(
    () => createApproval(recording, g, { origin: "https://other.example", now }),
    /not in the grant/,
  );
});

test("executor: renamed or duplicated target aborts, partial run reported", async () => {
  const recording = recordingFor([["read", "Orders"], ["read", "Search orders"]]);
  const g = grant();
  let calls = 0;
  const renamed = page.map((el) => el.label === "Search orders" ? { ...el, label: "Find orders" } : el);
  const run = await runReadOnly(recording, g, await approved(recording, g), async () => {
    calls++;
    return snap(calls === 1 ? page : renamed);
  });
  assert.equal(run.status, "aborted");
  assert.equal(run.reason, "target-missing");
  assert.equal(run.completedSteps, 1);

  const duplicated = [...page, { tag: "h1", label: "Orders" }];
  const dup = await runReadOnly(recording, g, await approved(recording, g), async () => snap(duplicated));
  assert.equal(dup.status, "aborted");
  assert.equal(dup.reason, "target-ambiguous");
  assert.equal(dup.completedSteps, 0);
});

test("executor: origin change and grant expiry abort before the next step", async () => {
  const recording = recordingFor([["read", "Orders"], ["read", "Export CSV"]]);
  const g = grant();
  let calls = 0;
  const moved = await runReadOnly(recording, g, await approved(recording, g), async () => {
    calls++;
    return snap(page, calls === 1 ? URL1 : "https://other.example/orders");
  });
  assert.equal(moved.reason, "origin-changed");
  assert.equal(moved.completedSteps, 1);

  const now = Date.now();
  const short = { ...grant(now), expiresAt: now + 5000 };
  const approval = await createApproval(recording, short, { origin: "https://example.com", ttlMs: 4000, now });
  let tick = now;
  const expired = await runReadOnly(recording, short, approval, async () => {
    tick = now + 6000; // grant expires while the first step runs
    return snap();
  }, { now: () => tick });
  assert.equal(expired.status, "aborted");
  assert.match(expired.reason, /expired/);
});

test("executor: receipt write failure stops the step it belongs to", async () => {
  const recording = recordingFor([["read", "Orders"], ["read", "Export CSV"]]);
  const g = grant();
  let writes = 0;
  const run = await runReadOnly(recording, g, await approved(recording, g), async () => snap(), {
    receiptSink: async (entry) => {
      writes++;
      if (entry.event === "executor-step-before" && entry.step === 1) throw new Error("disk full");
      return [];
    },
  });
  assert.equal(run.status, "aborted");
  assert.equal(run.reason, "receipt-write-failed");
  assert.equal(run.completedSteps, 1);
  assert.ok(writes > 0);
});

test("executor: stop signal cancels between steps; snapshot timeout aborts", async () => {
  const recording = recordingFor([["read", "Orders"], ["read", "Export CSV"]]);
  const g = grant();
  let stopped = false;
  const run = await runReadOnly(recording, g, await approved(recording, g), async () => {
    stopped = true;
    return snap();
  }, { shouldStop: () => stopped });
  assert.equal(run.reason, "stopped");
  assert.equal(run.completedSteps, 1);

  const slow = await runReadOnly(recording, g, await approved(recording, g),
    () => new Promise(() => {}), { stepTimeoutMs: 20 });
  assert.equal(slow.status, "aborted");
  assert.match(slow.reason, /snapshot-failed: snapshot timed out/);
});

test("executor: assert with expected text passes and fails honestly", async () => {
  const s = snap();
  const base = recordPlan(s, [{ action: "assert", targetId: byLabel(s, "Orders").id }]);
  const g = grant();
  const passing = { version: 1, steps: [{ ...base.steps[0], expect: "ord" }] };
  const okRun = await runReadOnly(passing, g, await approved(passing, g), async () => snap());
  assert.equal(okRun.ok, true);

  const failing = { version: 1, steps: [{ ...base.steps[0], expect: "invoices" }] };
  const badRun = await runReadOnly(failing, g, await approved(failing, g), async () => snap());
  assert.equal(badRun.status, "aborted");
  assert.equal(badRun.reason, "assert-failed");
  assert.equal(badRun.results[0].ok, false);
});

test("executor: malformed recording and missing grant fail closed", async () => {
  const g = grant();
  for (const recording of [null, {}, { steps: [] }]) {
    const run = await runReadOnly(recording, g, null, async () => snap());
    assert.equal(run.status, "refused");
  }
  const recording = recordingFor([["read", "Orders"]]);
  const noGrant = await runReadOnly(recording, null, await approved(recording, g), async () => snap());
  assert.equal(noGrant.reason, "grant-missing");
});
