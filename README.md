# BoundPlan (working title)

Bounded, local browser workflows for Chrome.

The idea is simple. A workflow is a short list of typed steps: read,
extract, fill, click, navigate, wait, assert. Before anything runs,
deterministic code checks every step against a capability grant set for
that run: which actions are allowed, on which sites, how many steps, and
when the grant expires. Steps that matter, such as clicks and navigation,
need approval. Page content is treated as untrusted data, never as an
instruction. Every run can leave a hash-chained receipt that can be
verified offline.

A model may one day propose the steps. It does not get to decide whether
they run. That decision stays with the validator and with the person who
set the grant.

## What works today

This is an early skeleton, not a finished product.

- **Semantic snapshot.** The side panel takes a compact, typed snapshot
  of the current tab: role, tag and label for each element, hidden
  elements dropped, email-like, card-like and code-like text redacted,
  password fields marked not fillable, and every item labelled as
  untrusted page content.
- **Capability grant validator.** Allowed actions, allowed origins, a
  step cap and an expiry. Fill steps aimed at non-fillable or password
  fields are blocked. A fill value that looks like an instruction copied
  from a page is escalated to approval instead of running quietly.
- **Deterministic recorder.** A recorded step stores the semantic
  identity of its target (role, tag and label), not its position on the
  page, so replay survives reordering and inserted elements. Replay
  never guesses: a target that has been renamed, removed, hidden or
  duplicated fails that step, and the replayed plan still has to pass
  the same grant validator before it could run.
- **Read-only executor (module only, not wired in).** `src/executor.js`
  runs only read, extract and assert steps, under a single-use approval
  bound by hash to the exact recording, grant, origin and expiry. It
  takes a fresh snapshot and re-validates before every step, writes a
  receipt entry before and after each step, and aborts on a renamed,
  duplicated or vanished target, an origin change, expiry or a stop
  signal. A plan containing fill, click or navigate is refused whole.
  It is tested locally but deliberately not connected to the side
  panel: that wiring waits for the Chrome load test below, so
  approving in the panel still runs nothing.
- **Hash-chained receipt.** Each entry links to the previous entry's
  hash, so edits, reordering and middle deletions are detectable
  offline. Tail truncation is not detectable from the chain alone: hold
  the head commitment separately and verify against it, or completeness
  is unverified. A receipt proves the record was not altered after
  capture. It does not prove the steps were correct.
- **Zero network calls in the source**, enforced by a test that fails if
  a fetch, XMLHttpRequest or WebSocket appears in `src/`.

The side panel wires them together: take a snapshot, pick steps, record
the plan, set a grant, check the recording against the current page, read
the approval wording in plain English, then approve or reject. Every
record, check and decision is written to a hash-chained receipt stored
locally, with fill values never written into it, and the receipt can be
verified and exported from the panel. The panel has no executor wired
in: approving records a decision, it does not click, fill or navigate.

## The recorder refuses rather than guesses

Identity is role, tag and label, with case, spacing and unicode form
normalised. That has sharp edges, and they are deliberate:

- Recording an element with no label is refused. An unlabelled button
  has no identity worth storing, because any other unlabelled button
  would match it later.
- Recording an element whose identity is not unique on the page is
  refused, rather than storing a step that could never replay safely.
- On replay, a missing, renamed, hidden or duplicated target fails the
  step. Every failed step is reported. A partial plan is returned for
  reporting only and must not be executed.
- Malformed or empty recordings fail closed. A missing grant is a
  validation failure, not a default grant.

## Benchmark: the no-model baseline

`benchmark/` holds 20 fixture tasks across 5 local fixture sites. Each
task records a plan, then replays it on a changed page: unchanged,
reordered with inserted elements, a renamed field, a duplicated button,
and one fill carrying instruction-like text copied from a page.

Latest local run: 20 of 20 expected outcomes. 10 replayed clean, 9 were
correct refusals, 1 escalated to approval. Replay by snapshot position
alone would have acted on the wrong element in 10 steps on the same
tasks; the semantic recorder acted on the wrong element in 0, because
it either resolved the recorded target or refused.

Full method and limits: [benchmark/RESULTS.md](benchmark/RESULTS.md).

These fixtures are small, local and synthetic. The numbers are not
real-world accuracy and must not be quoted as such. No model was run:
this is the baseline any future model has to beat on changed-layout
repair or task setup time, on these same fixtures, or it does not ship.

## Agent action receipts

The same gate, harness-agnostic. Any agent runtime can check a consequential
action (pay, send, delete, submit, MCP tool call) against a capability grant
before it runs: instruction-like text from a page, a tool description or a
skill escalates to a person, approval binds by hash to the exact action and
is consumed once in an approval store (supply a durable store across
restarts; the default is process-local), and every decision is written to a hash-chained receipt with
secrets redacted. Inputs are captured once as frozen JSON snapshots, so
a Proxy that changes fields on later reads cannot widen a verdict for
the captured action; hosts must execute the snapshot they checked, not
re-read the original object. Surfaces: `src/action-receipts.js`, MCP tools in
`src/mcp-tools.js`, an agent skill in `skill/boundplan-action-gate/`, and
synthetic injection evals in `evals/`.

    node demo/receipts-demo.mjs
    node evals/run-evals.mjs

Method, present-day benchmark and limits:
[docs/AGENT-ACTION-RECEIPTS.md](docs/AGENT-ACTION-RECEIPTS.md). The eval
fixtures are synthetic; they are not a real-world detection rate.

## Demo

    node demo/demo.mjs

A fictional orders page, no browser and no network. It snapshots the
page, records a fill and a click, shows a password fill being blocked,
replays the recording on a reordered page, prints the approval wording,
verifies the receipt, then shows replay refusing after a field is
renamed. Nothing is executed in the demo. The executor options and
conditions are recorded in
[docs/EXECUTOR-DECISION.md](docs/EXECUTOR-DECISION.md).

## Run the tests

Requires Node.js. No dependencies to install.

    node --test tests/*.test.mjs
    node benchmark/recorder-benchmark.mjs
    node scripts-secret-scan.mjs

## Load in Chrome

1. Open `chrome://extensions`.
2. Turn on Developer mode.
3. Choose **Load unpacked** and select this folder.
4. Open a page, click the extension icon, and take a semantic snapshot
   from the side panel, then record and check a plan.

Permissions requested: `activeTab`, `scripting`, `storage`, `sidePanel`
and `offscreen`. No standing access to all sites is requested.

Not yet verified in a real Chrome profile. That check is still owed, so
treat the load steps above as untested until it is done.

## Honest limits

- No model is bundled or downloaded. The offscreen document only
  detects whether Chrome's built-in Prompt API and WebGPU are present.
- Single tab. No cross-tab work, no cloud fallback, no account, no sync.
- Labels are the identity. Two elements that differ only in redacted
  text, or only beyond the first 120 characters of a long label, look
  identical to the recorder. Where that makes a target ambiguous, it
  refuses; where it does not, it can still match the wrong element.
- Replay does not repair a renamed target. It refuses and leaves the
  repair to a person.
- Password fields are never fillable. There is no payment, one-time
  code or file-upload handling, and none is planned for the first slice.
- Bounded and auditable is the claim. This is not a safety guarantee
  for sensitive sessions, and it should not be marketed as one.
- The name is a working title. Final name checks are still owed before
  any public release.

## Before any public release

- Load-test in a clean Chrome profile and fix what that finds.
- Final legal trademark clearance for the working title. A public web
  search on 23 December 2026 found no exact BoundPlan software product
  or mark; that search is not legal clearance.
- Wire the read-only executor into the panel only after the Chrome
  load test, per [docs/EXECUTOR-DECISION.md](docs/EXECUTOR-DECISION.md).
  Until then approval in the panel runs nothing.

## Licence

MIT. See `LICENSE`.
