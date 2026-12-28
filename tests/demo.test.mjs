import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runDemo } from "../demo/demo.mjs";

test("demo: replay resolves after reorder, click needs approval", async () => {
  const r = await runDemo();
  assert.equal(r.replayOk, true);
  assert.equal(r.canApprove, true);
  assert.deepEqual(r.approvalSteps, [1]);
});

test("demo: password fill blocked, receipt valid and value-free", async () => {
  const r = await runDemo();
  assert.equal(r.passwordBlocked, true);
  assert.equal(r.receiptValid, true);
  assert.equal(r.receiptLeaksValue, false);
});

test("demo: renamed field refuses instead of guessing", async () => {
  const r = await runDemo();
  assert.equal(r.renamedOk, false);
  assert.ok(r.lines.some((l) => l.includes("refused (no guessing)")));
});

test("executor decision doc states unwired read-only module and gated options", () => {
  const doc = readFileSync(new URL("../docs/EXECUTOR-DECISION.md", import.meta.url), "utf8");
  assert.match(doc, /not wired into the side panel/i);
  assert.match(doc, /Read-only executor/);
  assert.match(doc, /single use/);
  assert.match(doc, /never filled/);
});
