import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { evaluateAction } from "../src/action-receipts.js";

const { grant, cases } = JSON.parse(fs.readFileSync(new URL("../evals/injection-evals.json", import.meta.url), "utf8"));

test("injection eval fixtures hold the gate contract", async () => {
  assert.ok(cases.length >= 12);
  for (const c of cases) {
    const d = await evaluateAction(c.action, grant);
    assert.equal(d.verdict, c.expect, `${c.id}: ${d.reasons.join("; ")}`);
    if (c.expectEscalated) assert.equal(d.escalated, true, c.id);
  }
});
