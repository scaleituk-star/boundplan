# Agent action receipts

A safety and receipt layer for browser and computer-use agents. Any harness
can call the gate before a consequential action: pay, send, delete, submit,
publish, or an MCP tool call. Deterministic code checks the action against a
capability grant, instruction-like text from pages, tools or skills escalates
to a person, approval binds by hash to the exact action and is consumed once in an approval store (durable store required across restarts; the default is process-local),
and every decision lands in a hash-chained receipt that verifies offline
with secrets redacted.

Surfaces, all local and dependency-free:

- `src/action-receipts.js` — `evaluateAction`, `recordDecision`,
  `verifyReceipts`, `detectInjection`
- `src/mcp-tools.js` — MCP tool descriptors and a pure `handleToolCall`
  (`boundplan_check_action`, `boundplan_verify_receipts`); the host runtime
  wires its own transport
- `skill/boundplan-action-gate/SKILL.md` — agent skill wrapping the same gate
- `evals/` — synthetic injection fixtures (page injection, tool-description
  poisoning, skill-text injection, recipient swap, amount escalation) and a
  runner: `node evals/run-evals.mjs`
- `demo/receipts-demo.mjs` — two-minute fictional demo, no network

## Present-day benchmark, checked 28 December 2026

| Current frontier | What it does well | Gap this fills |
| --- | --- | --- |
| Browser and computer-use agents (the viral category of Dec 2026; browser-use about 124.5k stars on 27 Dec 2026) | They click, fill and navigate for real | Oversight is bolted on per harness; a cross-harness grant, approval and receipt layer is not shipped with them |
| NVIDIA SkillSpector (about 26k stars in late Dec 2026 checks; its study reported 26.1% of 31,132 skills vulnerable, 5.2% likely malicious) | Scans skills before install | Scan-time only. It does not gate the action at run time or receipt what a person approved |
| Langfuse (39,078 stars, v4.105.0 on 24 Dec 2026) and Arize Phoenix (12,817 stars, v23.3.0 on 23 Dec 2026), checked 26 Dec 2026 | Mature tracing and eval platforms | Observability after the fact, hosted or self-hosted platform weight. This gate is a local pre-action check with an offline-verifiable receipt, not another tracing platform |
| Native harness approvals and draft-then-approve platform patterns | Approval inside one product | Locked to that product. The same grant and receipt format across harnesses, MCP tools and skills is the wedge |
| Agent oversight failures reported through Dec 2026 | Names the pain publicly | Monitoring alone can miss attempts; a deterministic pre-action gate refuses by construction rather than watching |

Honest position: platforms may ship native cross-harness receipts. The
defence is local-first, auditable, eval-covered and harness-agnostic today.
Bounded and auditable is the claim. This does not make an agent safe, the
eval fixtures are synthetic and are not a detection rate, and the receipt
proves what was checked and approved, not that the action was wise.

Re-judge date: 11 January 2027, or sooner if a platform ships an equivalent
cross-harness receipt standard.

## Sources, checked 28 December 2026

Star counts move daily and are context, not proof of quality. Primary
repositories: [browser-use](https://github.com/browser-use/browser-use),
[NVIDIA SkillSpector](https://github.com/NVIDIA/SkillSpector),
[Langfuse](https://github.com/langfuse/langfuse),
[Arize Phoenix](https://github.com/Arize-ai/phoenix). SkillSpector figures
are its own reported study results. No competitor was benchmarked head to
head; the table compares product shape, not measured performance.

## JSON snapshot boundary and the Proxy residual

JavaScript cannot reliably distinguish a Proxy from the plain object it
imitates, and Proxy traps can return different values on later reads.
The gate therefore captures the action, grant, plan, snapshot and
receipt chain once as frozen JSON data (`jsonDataSnapshot`) and checks,
scans, hashes and records only that captured value. A Proxy that
changes amount, recipient or grant fields after capture cannot widen
the verdict for the captured action.

The residual is at the host boundary: an `allow` binds the captured
snapshot, not whatever the original object later returns. Hosts must
snapshot the action first, check that snapshot, and execute that same
snapshot. Re-reading or executing the original object after an allow
is outside what an in-process check can bind. Capturing a Proxy also
necessarily runs its traps, so untrusted objects should cross a real
JSON transport or `JSON.parse` boundary before they reach the gate.

## Receipt completeness

The hash chain detects edits, reordering and middle deletions. Tail
truncation is undetectable from the chain alone. Hold the head commitment
from `headCommitment(chain)` separately and pass it to
`verifyReceipts(chain, { commitment })`; without it, verification reports
completeness as unverified.
