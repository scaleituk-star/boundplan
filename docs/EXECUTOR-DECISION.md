# Executor decision

Status: a read-only executor module exists (`src/executor.js`, option
B) and is tested locally, but it is not wired into the side panel.
Approving a plan in the panel still only records a decision in the
receipt. Nothing clicks, fills or navigates, and no executor of any
kind runs in the browser. Wiring option B in waits for the Chrome load
test. This note records the options and the conditions, so each step
is decided before it ships, not after.

## Options

**A. Record and check only.** Keep the current tool. It proves a plan
still matches a page and fits a grant, and it can never act on the wrong
element because it never acts. Limit: the person still does the work by
hand, so repeat use depends on the check alone being valuable.

**B. Read-only executor.** Execute only `read`, `extract` and `assert`
steps under a grant. No fill, click or navigate. This proves the running
machinery (fresh snapshot, re-validation, receipt per step, abort on
change) where a mistake costs nothing. Limit: it cannot finish a task.

**C. Bounded executor.** Add `fill`, `click` and `navigate`, each bound
to the exact approved plan. This is the useful product and the risky
one: a click can submit, buy, send or delete, and it cannot be undone
by a receipt.

## Recommendation

B first. The module is built and tested; wiring it into the panel
only after the extension has been load-tested in a clean Chrome
profile. C only after B has run without a wrong-target or
stale-page incident, and only with every condition below met. If those
conditions cannot be met, stay at A. A check that refuses is worth more
than an executor that guesses.

## Conditions before any executor (B or C)

1. Approval is bound to one exact plan: a hash of the validated steps,
   the grant, the page origin and an expiry. Any change to any of them
   voids the approval. Approval is single use.
2. Immediately before each step, take a fresh snapshot, resolve the
   target again by semantic identity, and re-validate against the
   grant. A target that moved, renamed, duplicated or vanished aborts
   the run. A partial run is reported as partial, never retried blindly.
3. Origin change, navigation by the page itself, or grant expiry aborts
   the run before the next step.
4. A receipt entry is written before and after each step, with fill
   values never included. If the receipt cannot be written, the step
   does not run.
5. A visible stop control cancels between steps. Each step has a
   timeout. Nothing runs in a background tab the person is not watching
   for the first release.
6. No new permissions beyond `activeTab` and `scripting` for the tab
   the person chose. No standing access to all sites.

## Extra conditions before C

7. `click` and `navigate` need approval per run, shown in plain English
   with the exact target label. Fill values are shown masked, by length.
8. Password, payment, one-time-code and file fields are never filled,
   and a plan containing them is refused, not trimmed.
9. Submit-like targets (labels such as pay, buy, send, delete, confirm)
   need a separate, explicit approval naming that consequence. When in
   doubt, treat the click as submit-like.
10. The first release runs one tab, one plan, watched, with a step cap
    from the grant. No cross-tab work, no scheduling, no cloud fallback.

## Tests that must pass before C ships

- Renamed, duplicated, hidden and removed targets abort before acting.
- A page that changes between approval and execution voids the run.
- An expired grant, a changed origin and a replayed approval all fail.
- A receipt write failure stops the step it belongs to.
- Instruction-like page text in a fill value still escalates, and the
  escalated step cannot run without its own approval.
- The deterministic recorder benchmark still passes unchanged, and any
  model proposal is validated by the same code path as a recording.

## What would change this decision

Evidence from real use that record-and-check alone is not used, or that
read-only execution is trusted and requested more of. Not a demo, not a
benchmark, and not pressure to look more capable. Until then, the honest
claim stays: bounded, checked, receipted, and not yet acting.
