// MCP tool surface for the action gate. Pure functions, no network: a host
// runtime (any MCP client) wires these descriptors to its transport and calls
// handleToolCall before a consequential action. Tool descriptions here are
// fixed strings; descriptions arriving from other servers are untrusted and
// are checked by evaluateAction like any other source text.
import { evaluateAction, recordDecision, verifyReceipts, summariseReceipts } from "./action-receipts.js";
import { jsonDataSnapshot, unsafeDataReason } from "./safety-data.js";

export const TOOLS = [
  {
    name: "boundplan_check_action",
    description: "Check one proposed agent action against a capability grant before it runs. Returns allow, needs_approval or block with reasons. Instruction-like text from pages, tools or skills escalates; it never widens the grant.",
    inputSchema: {
      type: "object",
      required: ["action", "grant"],
      properties: {
        action: { type: "object", description: "kind, origin, recipient, amount, currency, payload, sourceText, approval" },
        grant: { type: "object", description: "actions, origins, recipients, maxAmount, currency, expiresAt" },
      },
    },
  },
  {
    name: "boundplan_verify_receipts",
    description: "Verify a hash-chained agent action receipt log offline and summarise allow, needs_approval, block and escalated counts.",
    inputSchema: {
      type: "object",
      required: ["chain"],
      properties: { chain: { type: "array", description: "Receipt entries from recordDecision" } },
    },
  },
];

export async function handleToolCall(name, args, chain = [], options = {}) {
  // One JSON capture for args and chain: evaluation and recording must
  // describe the same action, even if the host passed Proxy objects.
  // Hostile non-plain args keep the fail-closed paths in the gate.
  if (args && typeof args === "object" && !unsafeDataReason(args)) {
    try { args = jsonDataSnapshot(args); } catch { /* gate fails closed */ }
  }
  let safeChain = [];
  if (Array.isArray(chain) && !unsafeDataReason(chain)) {
    try { safeChain = jsonDataSnapshot(chain); } catch { safeChain = []; }
  }
  try {
    if (name === "boundplan_check_action") {
      const decision = await evaluateAction(args?.action, args?.grant, Date.now(), options);
      const nextChain = await recordDecision(safeChain, args?.action ?? {}, decision);
      return { decision, receipt: nextChain[nextChain.length - 1], chain: nextChain };
    }
    if (name === "boundplan_verify_receipts") {
      const verification = await verifyReceipts(args?.chain, args?.commitment === undefined ? {} : { commitment: args.commitment });
      return { verification, summary: summariseReceipts(args?.chain) };
    }
    return { error: `unknown tool: ${name}` };
  } catch {
    // Fail closed: hostile or unserialisable input (circular, BigInt)
    // blocks and records nothing new. An allow is never returned
    // without its receipt, and no internal error detail leaks.
    if (name === "boundplan_verify_receipts") {
      return {
        verification: { ok: false, entries: 0, complete: false, reason: "chain could not be verified safely" },
        summary: { allow: 0, needs_approval: 0, block: 0, escalated: 0 },
      };
    }
    return {
      decision: { verdict: "block", reasons: ["action could not be checked or recorded safely: failing closed"], escalated: false },
      receipt: null,
      chain: safeChain,
    };
  }
}
