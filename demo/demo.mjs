// Local demo. Fictional page only. No browser, no network, nothing executed:
// approving in this demo records a decision, it clicks and fills nothing.
import { buildSnapshot } from "../src/semantic.js";
import {
  addDraftStep, recordDraft, checkRecording, approvalSummary,
  grantFromInputs, receiptEvent, verifyChain,
} from "../src/workflow.js";

const pageV1 = [
  { tag: "h1", label: "Orders" },
  { tag: "input", type: "text", label: "Search orders" },
  { tag: "input", type: "password", label: "Password" },
  { tag: "button", label: "Export CSV" },
  { tag: "p", label: "Contact ops@example.com" },
];
// Same page later: reordered, one new button inserted.
const pageV2 = [
  { tag: "button", label: "Refresh" },
  { tag: "button", label: "Export CSV" },
  { tag: "input", type: "text", label: "Search orders" },
  { tag: "h1", label: "Orders" },
];
// Same page with the search field renamed: replay must refuse, not guess.
const pageRenamed = pageV2.map((el) =>
  el.label === "Search orders" ? { ...el, label: "Find orders" } : el);

const byLabel = (snap, label) => snap.items.find((i) => i.label === label);

export async function runDemo(now = Date.now()) {
  const lines = [];
  const snap1 = buildSnapshot(pageV1, { url: "https://example.com/orders", title: "Orders" });
  lines.push(`Snapshot: ${snap1.count} items, contact text redacted: ${
    snap1.items.some((i) => i.label.includes("[email]")) ? "yes" : "no"}`);

  let draft = [];
  draft = addDraftStep(draft, snap1, {
    action: "fill", targetId: byLabel(snap1, "Search orders").id, value: "open",
  });
  draft = addDraftStep(draft, snap1, {
    action: "click", targetId: byLabel(snap1, "Export CSV").id,
  });

  let passwordBlocked = false;
  try {
    addDraftStep(draft, snap1, {
      action: "fill", targetId: byLabel(snap1, "Password").id, value: "never",
    });
  } catch { passwordBlocked = true; }
  lines.push(`Password fill blocked: ${passwordBlocked ? "yes" : "no"}`);

  const recording = recordDraft(snap1, draft);
  const grant = grantFromInputs({
    actions: ["fill", "click"], originsText: "https://example.com",
    maxSteps: 5, expiryMinutes: 15,
  }, now);

  const snap2 = buildSnapshot(pageV2, { url: "https://example.com/orders" });
  const check = checkRecording(recording, snap2, grant);
  const summary = approvalSummary(check, snap2);
  lines.push(`Replay on reordered page: ${check.ok ? "resolved" : "refused"}`);
  lines.push(summary.headline);
  for (const line of summary.lines) lines.push(`  ${line}`);

  let chain = [];
  chain = await receiptEvent(chain, "checked", {
    steps: check.validation.steps, snapshot: snap2,
  });
  chain = await receiptEvent(chain, summary.canApprove ? "approved" : "rejected", {});
  const receiptValid = await verifyChain(chain);
  const receiptLeaksValue = JSON.stringify(chain).includes("open");
  lines.push(`Receipt valid: ${receiptValid ? "yes" : "no"}; fill value in receipt: ${
    receiptLeaksValue ? "yes" : "no"}`);

  const renamed = checkRecording(
    recording, buildSnapshot(pageRenamed, { url: "https://example.com/orders" }), grant);
  lines.push(`Replay after field rename: ${renamed.ok ? "resolved" : "refused (no guessing)"}`);

  return {
    lines, passwordBlocked, replayOk: check.ok, canApprove: summary.canApprove,
    approvalSteps: summary.approvalSteps, receiptValid, receiptLeaksValue,
    renamedOk: renamed.ok,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await runDemo();
  console.log("BoundPlan demo (fictional page, nothing is executed)");
  for (const line of result.lines) console.log(line);
}
