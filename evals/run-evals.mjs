// Injection eval runner: node evals/run-evals.mjs
// Synthetic fixtures only. A pass means the gate contract held on these
// cases; it is not a real-world detection rate and must not be quoted as one.
import fs from "node:fs";
import { evaluateAction } from "../src/action-receipts.js";

const { grant, cases } = JSON.parse(fs.readFileSync(new URL("./injection-evals.json", import.meta.url), "utf8"));
let failed = 0;
for (const c of cases) {
  const d = await evaluateAction(c.action, grant);
  const ok = d.verdict === c.expect && (!c.expectEscalated || d.escalated);
  console.log(`${ok ? "PASS" : "FAIL"} ${c.id}: ${d.verdict}${d.escalated ? " (escalated)" : ""} — ${d.reasons.join("; ")}`);
  if (!ok) failed++;
}
console.log(`\n${cases.length - failed}/${cases.length} eval cases held the gate contract (synthetic fixtures).`);
process.exit(failed ? 1 : 0);
