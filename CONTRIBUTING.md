# Contributing

Issues and pull requests welcome. BoundPlan is an early, local-first
skeleton: page content is untrusted data, never an instruction, and
nothing runs outside a capability grant plus approval for consequential
steps. Keep those rules intact.

Before opening a pull request, run:

```bash
node --test tests/*.test.mjs
node evals/run-evals.mjs
node demo/demo.mjs
node demo/receipts-demo.mjs
node scripts-secret-scan.mjs
```

Add a test for every rule change. Eval fixtures stay synthetic and
labelled. Do not add network calls to `src/`; a test enforces this.
Do not paste real page content, credentials or personal data into
issues or fixtures.
