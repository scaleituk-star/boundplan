# Deterministic recorder benchmark: results

Run locally on 28 Dec 2026. Reproduce with:

    node benchmark/recorder-benchmark.mjs

Raw output: `results.json` in this folder.

## What was measured

20 fixture tasks across 5 local fixture sites (orders, CRM, invoices,
support, inventory). Each task records a plan on the original page, then
replays it on a changed page: unchanged, reordered with inserted elements,
a renamed field, a duplicated button, and one fill carrying
instruction-like text copied from a page. A task passes when the outcome
matches the expected outcome, including correct refusals. A missing,
duplicated or renamed target must fail, never guess.

This is the no-model baseline. Any model added later must beat this
recorder on changed-layout repair or task setup time, on these same
fixtures, or it does not ship.

## Results

- Tasks passed: 20 of 20.
- Replayed clean: 10 (unchanged pages, and reordered pages with inserted
  elements, resolved by semantic identity rather than position).
- Correct refusals: 9 (renamed fields and duplicated buttons).
- Escalated to approval: 1 (instruction-like page text in a fill value).
- Naive id-based replay, measured on the same tasks, would have acted on
  the wrong element in 10 steps after layout changes, silently. The
  semantic recorder acted on the wrong element in 0 steps: it either
  resolved the recorded target or refused.
- Mean snapshot size: 863 bytes.
- Timing, 2026-12-28 run: mean 0.0346 ms per task,
  median full 20-task iteration 0.5146 ms, p95 1.913 ms,
  min 0.4617 ms, max 4.3975 ms, over
  200 timed iterations after 20 untimed warmup
  iterations. Method: `performance.now()` around each full iteration.
  Environment: Node v24.22.1, linux x64,
  AMD EPYC 9D25 126-Core Processor (4 CPUs visible).
  Single machine, single run: these timings are a local sanity check, not a
  cross-machine or cross-tool comparison, and they move between runs.
- Fixture source: synthetic fixtures authored in `recorder-benchmark.mjs`
  itself. No external dataset, no network, no real pages.
  Fixture SHA-256: `86bb1a0fcdb93825f54439cd440fc353e20958093f996ddeb2b5bcff3a76e1de`.
- Two full runs produced identical task outcomes (timings excluded).

## Honest limits

- Fixtures are small, local and synthetic. These numbers are not
  real-world accuracy and must not be quoted as such.
- No model arm was run. No model is bundled in this skeleton, so nothing
  here shows a model helps or does not help. That comparison is still owed
  before any model ships.
- Replay does not repair a renamed target. It refuses and leaves the
  repair to a person, or to a future model that first beats this baseline.
- Not yet loaded in a real Chrome profile. That check is still owed.
