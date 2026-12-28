// Thin browser shell over src/workflow.js. All decisions (recording,
// grant validation, approval wording, receipt contents) live in the
// pure workflow module and are tested in Node. Page text is only ever
// rendered with textContent, never as markup. No network calls, and
// no executor wired in: approval records a decision, it runs nothing.

import { buildSnapshot } from "./semantic.js";
import {
  addDraftStep,
  approvalSummary,
  checkRecording,
  describeStep,
  grantFromInputs,
  maskRecording,
  receiptEvent,
  recordDraft,
  verifyChain,
} from "./workflow.js";

const el = (id) => document.getElementById(id);
const state = { snapshot: null, draft: [], recording: null, check: null, receipt: [] };

function show(id, text) {
  el(id).textContent = text;
}

async function persist() {
  await chrome.storage.local.set({ recording: state.recording, receipt: state.receipt });
}

async function restore() {
  const saved = await chrome.storage.local.get(["recording", "receipt"]);
  state.recording = saved.recording || null;
  state.receipt = Array.isArray(saved.receipt) ? saved.receipt : [];
  renderRecording();
  renderReceipt();
}

async function takeSnapshot() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error("No active tab found.");
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["src/content.js"] });
  const res = await chrome.tabs.sendMessage(tab.id, { type: "snapshot" });
  if (!res?.elements) throw new Error("The page did not return a snapshot.");
  state.snapshot = buildSnapshot(res.elements, { url: res.url, title: res.title });
  show("out", JSON.stringify(state.snapshot, null, 2));
  show("snap-status", `${state.snapshot.count} elements from ${state.snapshot.url}`);
  const target = el("target");
  target.replaceChildren();
  for (const item of state.snapshot.items) {
    const option = document.createElement("option");
    option.value = item.id;
    option.textContent = `${item.id} · ${item.role} · ${item.label || "(no label)"}${item.fillable ? "" : " · not fillable"}`;
    target.append(option);
  }
  try {
    const origin = new URL(state.snapshot.url).origin;
    if (!el("origins").value) el("origins").value = origin;
  } catch {
    // Non-web page: leave the grant origins for the person to set.
  }
  return state.snapshot;
}

function renderDraft() {
  const list = el("draft");
  list.replaceChildren();
  for (const step of state.draft) {
    const li = document.createElement("li");
    li.textContent = describeStep(step, state.snapshot);
    list.append(li);
  }
}

function renderRecording() {
  show("recording", state.recording ? JSON.stringify(maskRecording(state.recording), null, 2) : "");
}

function renderReceipt() {
  show("receipt", state.receipt.length ? JSON.stringify(state.receipt, null, 2) : "No receipt entries yet.");
}

function setApprovalEnabled(enabled) {
  el("approve").disabled = !enabled;
  el("reject").disabled = !enabled;
}

function renderApproval(summary) {
  const box = el("approval");
  box.replaceChildren();
  const wrap = document.createElement("div");
  wrap.className = summary.canApprove ? (summary.needsApproval ? "warn" : "ok") : "bad";
  const headline = document.createElement("p");
  headline.textContent = summary.headline;
  wrap.append(headline);
  const list = document.createElement("ol");
  for (const line of summary.lines) {
    const li = document.createElement("li");
    li.textContent = line;
    list.append(li);
  }
  wrap.append(list);
  for (const reason of summary.reasons) {
    const p = document.createElement("p");
    p.textContent = reason;
    wrap.append(p);
  }
  box.append(wrap);
  setApprovalEnabled(summary.canApprove);
}

el("snap").addEventListener("click", async () => {
  try {
    await takeSnapshot();
  } catch (err) {
    show("snap-status", `Snapshot failed: ${err.message}`);
  }
});

el("add-step").addEventListener("click", () => {
  try {
    if (!state.snapshot) throw new Error("Take a snapshot first.");
    state.draft = addDraftStep(state.draft, state.snapshot, {
      action: el("action").value,
      targetId: el("target").value,
      value: el("value").value,
      url: el("url").value,
    });
    el("value").value = "";
    renderDraft();
    show("record-status", `${state.draft.length} step(s) in the draft.`);
  } catch (err) {
    show("record-status", err.message);
  }
});

el("clear-draft").addEventListener("click", () => {
  state.draft = [];
  renderDraft();
  show("record-status", "Draft cleared.");
});

el("record").addEventListener("click", async () => {
  try {
    if (!state.snapshot) throw new Error("Take a snapshot first.");
    state.recording = recordDraft(state.snapshot, state.draft);
    state.check = null;
    setApprovalEnabled(false);
    state.receipt = await receiptEvent(state.receipt, "recorded", {
      url: state.snapshot.url,
      steps: state.draft,
      snapshot: state.snapshot,
    });
    await persist();
    renderRecording();
    renderReceipt();
    show("record-status", `Recorded ${state.recording.steps.length} step(s). Values are masked on screen and kept only in local storage.`);
  } catch (err) {
    show("record-status", `Recording refused: ${err.message}`);
  }
});

el("check").addEventListener("click", async () => {
  try {
    if (!state.recording) throw new Error("Record a plan first.");
    const grant = grantFromInputs({
      actions: [...document.querySelectorAll(".grant-action:checked")].map((c) => c.value),
      originsText: el("origins").value,
      maxSteps: el("max-steps").value,
      expiryMinutes: el("expiry").value,
    });
    const snapshot = await takeSnapshot();
    state.check = checkRecording(state.recording, snapshot, grant);
    const summary = approvalSummary(state.check, snapshot);
    renderApproval(summary);
    state.receipt = await receiptEvent(state.receipt, "checked", {
      url: snapshot.url,
      ok: state.check.ok,
      steps: state.check.validation?.steps || [],
      snapshot,
    });
    await persist();
    renderReceipt();
    show("approval-status", summary.canApprove ? "Check passed. Review the steps above, then approve or reject." : "Check failed. Approval is disabled.");
  } catch (err) {
    setApprovalEnabled(false);
    show("approval-status", `Check failed: ${err.message}`);
  }
});

async function decide(decision) {
  if (!state.check?.ok) return;
  state.receipt = await receiptEvent(state.receipt, decision, {
    url: state.snapshot?.url || "",
    steps: state.check.validation?.steps || [],
    snapshot: state.snapshot,
  });
  await persist();
  renderReceipt();
  setApprovalEnabled(false);
  show(
    "approval-status",
    decision === "approved"
      ? "Approved and written to the receipt. Nothing has run: the executor is not wired in yet."
      : "Rejected and written to the receipt. Nothing ran.",
  );
}

el("approve").addEventListener("click", () => decide("approved"));
el("reject").addEventListener("click", () => decide("rejected"));

el("verify-receipt").addEventListener("click", async () => {
  const ok = await verifyChain(state.receipt);
  show("receipt-status", ok ? `Receipt verified: ${state.receipt.length} entries, chain intact.` : "Receipt verification FAILED: the chain does not match.");
});

el("export-receipt").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(state.receipt, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "boundplan-receipt.json";
  link.click();
  URL.revokeObjectURL(link.href);
});

el("clear-receipt").addEventListener("click", async () => {
  state.receipt = [];
  await persist();
  renderReceipt();
  show("receipt-status", "Receipt cleared.");
});

restore().catch((err) => show("receipt-status", `Could not restore local state: ${err.message}`));
