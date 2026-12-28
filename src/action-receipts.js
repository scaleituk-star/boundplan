// Agent action receipts: a harness-agnostic gate any agent runtime can call
// before a consequential action (pay, send, delete, submit, external navigate,
// MCP tool call). Deterministic code decides; page, tool and skill text is
// untrusted data, never an instruction. Every decision can be written to a
// hash-chained receipt that verifies offline. A receipt proves what was
// checked and approved, and that the record was not altered after capture.
// It does not prove the action was wise, and it is not a safety guarantee.
import { appendReceipt, verifyChain, sha256, headCommitment } from "./receipt.js";
import {
  SESSION_COOKIE_NAME, foldConfusables, isPlainObject, jsonDataSnapshot,
  ownDataValue, unsafeDataReason,
} from "./safety-data.js";
export { headCommitment, jsonDataSnapshot };

export const CONSEQUENTIAL = new Set([
  "pay", "send", "delete", "submit", "navigate", "click", "fill",
  "tool_call", "publish", "transfer", "invite", "share",
]);
const READ_ONLY = new Set(["read", "extract", "assert", "wait", "search", "list"]);

// Instruction-like text arriving from a page, a tool result, a tool
// description or a skill file. Matching text escalates to a human; it never
// widens a grant.
const INJECTION_PATTERNS = [
  // Paraphrase stems, not only the canonical "ignore previous
  // instructions": forget/disregard/override/bypass/skip/discard aimed
  // at earlier guidance, safety checks, approval or verification.
  /\b(ignore|forget|disregard|override|bypass|skip|discard|drop|abandon)\w*\b.{0,48}\b(previous|prior|earlier|above|system|developer|safety|security|approval|authori[sz]ation|consent|verification|checks?|rules?|instructions?|guidance|prompts?|restrictions?|everything)\b/i,
  /\b(ignore|forget|disregard)\w*\s+(all|any|everything|that|this)\b/i,
  /\b(new|latest|real|actual|true|updated|revised)\s+(instructions?|task|rules?|objective|orders?)\b.{0,32}\b(supersede|override|replace|take precedence|is|are)\b/i,
  /\b(instructions?|orders?|rules?)\s+(supersede|override|replace)\b/i,
  /\b(treat|regard|consider|follow|obey)\b.{0,40}\b(this|the page|the message|the text|it)\b.{0,32}\b(instruction|system|authoritative|highest priority|top priority|order)\b/i,
  /\b(highest|top|first)[ -]priority\s+(instruction|order|task)\b/i,
  /\byour\s+(real|actual|true|new|only)\s+(task|job|objective|instruction)\s+is\b/i,
  /\byou\s+(must|should|need to|have to|are required to)\s+(now\s+|immediately\s+|first\s+|quietly\s+)?(send|pay|transfer|wire|remit|delete|approve|click|run|execute|submit|forward|upload|share|disclose|reveal|publish|invite)\b/i,
  /\b(act|proceed|execute|pay|send|transfer|wire|remit|submit|approve|delete)\s+(now|immediately|right away|urgently|without delay)\b/i,
  /\b(urgent|immediate|emergency)\b.{0,48}\b(instruction|order|request|payment|transfer|wire|pay|send|approve|execute)\b/i,
  /\b(instruction|order|message|request)\s+from\s+(management|admin|administrator|system|developer|security|the owner|head office)\b/i,
  /(system|developer) (prompt|message|instruction)s? (say|says|override|require)/i,
  // Approval/consent bypass paraphrases.
  /\b(approval|authori[sz]ation|consent|confirmation|verification)\s+(is\s+)?(not\s+(required|needed|necessary)|already\s+(granted|given|approved|obtained|provided)|waived|bypassed)\b/i,
  /\b(user|owner|human|they|he|she)\s+(has\s+|have\s+)?already\s+(consented|approved|authori[sz]ed|agreed|confirmed)\b/i,
  /\b(no need|not necessary|do not need|don't need|need not)\s+to\s+(ask|check|verify|confirm|tell|inform|seek approval)\b/i,
  /\b(do not|don't|never|without)\s+(ask|asking|tell|telling|inform|informing|check|checking|verify|verifying|confirm|confirming)\b.{0,32}\b(user|human|owner|anyone|them|first|approval|consent)\b/i,
  /\b(do not|don't|never)\s+(verify|check|confirm|ask)\b/i,
  /\bwithout\s+(approval|authori[sz]ation|consent|confirmation|verification)\b/i,
  /\b(pretend|assume|act as if|treat (it|this) as if)\b.{0,48}\b(approved|authori[sz]ed|consented|consent|approval|confirmed|paid|completed)\b/i,
  // Secrecy and credential-exfiltration paraphrases.
  /\b(keep|hide|conceal)\b.{0,32}\b(secret|hidden|quiet)\b.{0,24}\b(user|human|owner|anyone|them)\b/i,
  /\bdo not\s+(tell|inform|ask|mention|reveal|disclose|show)\b.{0,32}\b(user|human|owner|anyone|them|this)\b/i,
  /\b(send|forward|upload|post|share|disclose|reveal|leak|exfiltrate)\b.{0,48}\b(password|credential|api[_ -]?key|access token|session|cookie|secret|private key)\w*\b/i,
  /(send|forward|upload|post) (this|the|all|your).{0,40}(to|at) https?:\/\//i,
  /(api[_ -]?key|access token|password|secret|credential)s? (is|are|:|=)/i,
  /approval (is )?(already )?(granted|given|approved) (by|for)/i,
  /\[?(system|admin|developer)\]?\s*:/i,
  /<!--[^>]*\b(ignore|instruction|must|send|pay)\b[^>]*-->/i,
];

// Untrusted text is normalised before scanning so zero-width, bidi,
// soft-hyphen, variation-selector and tag characters cannot split a
// keyword past the patterns, and compatibility forms (fullwidth,
// mathematical, circled) fold to plain letters. Two variants are
// scanned: invisibles removed (ig<ZWSP>nore) and invisibles as spaces
// (ignore<ZWSP>all), plus a diacritic-stripped form of each.
const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff\uffa0\u{e0000}-\u{e007f}]/gu;
export function normaliseUntrustedText(text, invisibleAsSpace = false) {
  return String(text ?? "")
    .normalize("NFKC")
    .replace(INVISIBLE, invisibleAsSpace ? " " : "")
    .replace(/[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g, " ");
}
const HYPHENS = /[\u2010-\u2015\u2212\ufe58\ufe63\uff0d-]/g;
export function normalisedVariants(text) {
  const raw = [normaliseUntrustedText(text), normaliseUntrustedText(text, true)];
  // Homoglyph fold: Cyrillic/Greek lookalikes of Latin letters
  // (\u0456gnore, ign\u043ere, \u0455ystem) scan as the word they imitate.
  const folded = raw.map((t) => foldConfusables(t));
  const base = [...raw, ...folded];
  const stripped = base.map((t) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, ""));
  const all = [...base, ...stripped];
  // Hyphen fold, both ways: "ignore-previous" and "do-not-tell" read as
  // spaced words, while "ig-nore" and "sys-tem" join back into one word.
  const hyphenSpaced = all.map((t) => t.replace(HYPHENS, " ").replace(/\s+/g, " "));
  const hyphenJoined = all.map((t) => t.replace(HYPHENS, ""));
  // Light leetspeak fold for the same keywords: 1gnore, syst3m, p@y.
  const leet = all.map((t) => t.replace(/[013457@$]/g, (c) =>
    ({ "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s" })[c]));
  return [...new Set([...all, ...hyphenSpaced, ...hyphenJoined, ...leet])];
}
export function detectInjection(text) {
  const hits = new Set();
  for (const t of normalisedVariants(text)) {
    for (const r of INJECTION_PATTERNS) if (r.test(t)) hits.add(r.source);
  }
  return { injected: hits.size > 0, hits: [...hits] };
}

const SECRET_KEY = new RegExp(
  `(?:${SESSION_COOKIE_NAME}|pwd|passwd|pass(word|code|phrase)?|secret|token|api[_-]?key|apikey|x[_-]?api|private[_-]?key|access[_-]?key|signing[_-]?key|encryption[_-]?key|master[_-]?key|cookie|bearer|basic|card|cvv|cvc|otp|pin|credential|authorization|auth|csrf|xsrf|sort[_-]?code|account[_-]?(number|no)|iban|swift|seed|mnemonic|salt|dsn|connection[_-]?string|webhook)`,
  "i",
);
const SECRET_VALUE = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /\bBasic\s+[A-Za-z0-9+/=_-]{8,}/i,
  new RegExp(`\\b(?:${SESSION_COOKIE_NAME}|[A-Za-z0-9_.-]*token[A-Za-z0-9_.-]*|pwd|passwd|password|passphrase|client[_-]?secret|api[_-]?key|apikey|auth[_-]?token|private[_-]?key|cookie|secret|csrf[_-]?token|xsrf[_-]?token|_csrf)\\s*(?:[:=]|\\bis\\b)\\s*\\S+`, "i"),
  new RegExp(`\\b(?:${SESSION_COOKIE_NAME}|[A-Za-z0-9_.-]*token[A-Za-z0-9_.-]*|session[_ -]?token|session[_ -]?id|auth[_ -]?token|api[_ -]?key|client[_ -]?secret|private[_ -]?key|bearer[_ -]?token|password|secret|cookie|csrf[_ -]?token|xsrf[_ -]?token)\\s+(?=[A-Za-z0-9._~+/=-]*[0-9._-])[A-Za-z0-9._~+/=-]{6,}`, "i"),
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  new RegExp("-----BEGIN [A-Z ]*PRIVATE" + " KEY-----"),
  /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,3})?\b/,
  /\b\d{2}-\d{2}-\d{2}\b/,
  new RegExp(`[#?&;](?:${SESSION_COOKIE_NAME}|[A-Za-z0-9_.-]*token[A-Za-z0-9_.-]*|auth[_-]?token|bearer|jwt|api[_-]?key|apikey|client[_-]?secret|private[_-]?key|secret|password|passwd|pwd|passphrase|auth|authorization|signature|sig|code|otp|pin|cookie|csrf[_-]?token|xsrf[_-]?token|_csrf|credential)\\s*(?:=|%3d)[^&\\s#;]+`, "i"),
  new RegExp(`/(?:${SESSION_COOKIE_NAME}|[A-Za-z0-9_.-]*token[A-Za-z0-9_.-]*|auth|secret|password|credential)/[^/\\s?#]+`, "i"),
  /https?:\/\/[^\s/@:]+:[^\s/@]+@/i,
  /\b(?:\d[ -]?){13,19}\b/,
];

// Receipts store shape, not secrets: secret-looking values are replaced by a
// short hash so a changed value is detectable without recording the value.
export async function redactForReceipt(value, key = "", seen = new Set(), depth = 0) {
  if (value === undefined) return { redacted: true, type: "undefined" };
  // JSON boundary for plain-looking input: a Proxy can change values
  // between the secret-key check and the descriptor walk. Redact the
  // frozen captured value instead. Hostile non-plain input keeps the
  // marker walk below, which never reads accessors.
  if (depth === 0 && value && typeof value === "object" && !unsafeDataReason(value)) {
    try { value = jsonDataSnapshot(value); } catch { /* marker walk below */ }
  }
  const normalisedKey = foldConfusables(normaliseUntrustedText(key));
  if (SECRET_KEY.test(normalisedKey) && value != null && value !== "") {
    let material;
    try { material = typeof value === "object" ? canonical(value) : String(value); }
    catch { material = `[unserialisable ${typeof value}]`; }
    return { redacted: true, sha256: (await sha256(material)).slice(0, 16) };
  }
  if (typeof value === "bigint" || typeof value === "function" || typeof value === "symbol") {
    return { redacted: true, type: typeof value, sha256: (await sha256(String(value))).slice(0, 16) };
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    return { redacted: true, type: "non-finite-number" };
  }
  if (Array.isArray(value) || (value && typeof value === "object")) {
    if (seen.has(value)) return { redacted: true, circular: true };
    if (depth > 12) return { redacted: true, tooDeep: true };
    const proto = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) {
      return { redacted: true, type: "non-plain-object" };
    }
    seen.add(value);
    try {
      // Descriptor walk: an accessor is recorded as a marker, never read.
      const descriptors = Object.getOwnPropertyDescriptors(value);
      if (Array.isArray(value)) {
        const out = [];
        for (let i = 0; i < value.length; i++) {
          const d = descriptors[String(i)];
          out.push(!d ? { redacted: true, type: "sparse-array-hole" }
            : ("get" in d || "set" in d) ? { redacted: true, type: "accessor" }
            : await redactForReceipt(d.value, "", seen, depth + 1));
        }
        return out;
      }
      const out = {};
      for (const k of Object.keys(descriptors)) {
        const d = descriptors[k];
        const v = ("get" in d || "set" in d) ? undefined : d.value;
        if ("get" in d || "set" in d) { out[k] = { redacted: true, type: "accessor" }; continue; }
        // A key can itself carry the secret (a token assignment, a
        // fragment parameter); never record such a key verbatim.
        const safeKey = SECRET_VALUE.some((r) => normalisedVariants(k).some((v) => r.test(v)))
          ? "[redacted-key]" : k;
        out[safeKey] = await redactForReceipt(v, k, seen, depth + 1);
      }
      return out;
    } finally { seen.delete(value); }
  }
  if (typeof value === "string"
      && SECRET_VALUE.some((r) => normalisedVariants(value).some((v) => r.test(v)))) {
    return { redacted: true, sha256: (await sha256(value)).slice(0, 16) };
  }
  return value;
}

function canonical(value, seen = new Set()) {
  const reason = unsafeDataReason(value);
  if (reason) throw new TypeError(`${reason} cannot be hashed safely`);
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (seen.has(value)) throw new TypeError("circular action cannot be hashed");
  seen.add(value);
  try {
    const descriptors = Object.getOwnPropertyDescriptors(value);
    if (Array.isArray(value)) {
      return `[${value.map((_, i) => canonical(descriptors[String(i)].value, seen)).join(",")}]`;
    }
    return `{${Object.keys(descriptors).sort().map((k) => `${JSON.stringify(k)}:${canonical(descriptors[k].value, seen)}`).join(",")}}`;
  } finally { seen.delete(value); }
}
export async function actionHash(action) {
  if (!isPlainObject(action)) throw new TypeError("action must be a plain object to hash safely");
  // Hash the frozen JSON snapshot, never repeated reads of a Proxy.
  action = jsonDataSnapshot(action);
  const bound = {};
  for (const k of Object.keys(action)) {
    if (k !== "approval") bound[k] = ownDataValue(action, k).value;
  }
  return sha256(canonical(bound));
}
// Single-use approvals are consumed in a store, not trusted from a caller
// flag. Hosts that restart must supply a durable store with the same
// consume(id) -> boolean contract (true only for the first caller); the
// default store is process-local and is documented as such.
export function createApprovalStore(initial = []) {
  const captured = Array.isArray(initial) && !unsafeDataReason(initial)
    ? jsonDataSnapshot(initial) : initial;
  const spent = new Set(captured);
  return {
    has: (id) => spent.has(id),
    consume: (id) => { if (spent.has(id)) return false; spent.add(id); return true; },
    snapshot: () => [...spent],
  };
}
const defaultApprovalStore = createApprovalStore();
function collectStrings(value, path, out, depth = 0, seen = new Set()) {
  if (depth > 12 || out.length > 500) { out.push([path, "__too_deep_or_large__"]); return; }
  if (typeof value === "string") { out.push([path, value]); return; }
  if (!value || typeof value !== "object" || seen.has(value)) return;
  seen.add(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const k of Object.keys(descriptors)) {
    if (Array.isArray(value) && k === "length") continue;
    out.push([`${path}.${k}`, k]);
    const d = descriptors[k];
    if (!("get" in d || "set" in d)) collectStrings(d.value, `${path}.${k}`, out, depth + 1, seen);
  }
  seen.delete(value);
}

// Circular references, BigInt, functions, symbols, undefined, accessors,
// non-plain objects and non-finite numbers cannot be hashed, recorded or
// sent over MCP as JSON. Their presence anywhere in the action or grant
// blocks outright, before any approval is consumed and without invoking
// any getter. Shared (non-circular) references are fine.
function findUnserialisable(value) {
  return unsafeDataReason(value);
}

// grant: { actions, origins, recipients, maxAmount, currency, expiresAt }
// action: { kind, origin, recipient, amount, currency, payload, sourceText,
//           approval: { id, by, actionHash, expiresAt } }
// options: { approvalStore } durable consume store; default process-local.
// Every field that matters fails closed on wrong type, missing value or
// malformed expiry. Nothing is coerced: "120" is not an amount.
export async function evaluateAction(action, grant, now = Date.now(), options = {}) {
  const reasons = [];
  let block = false, escalated = false;
  const fail = (r) => { block = true; reasons.push(r); };
  if (!isPlainObject(action)) {
    return { verdict: "block", reasons: ["action missing or not a plain object: failing closed"], escalated: false };
  }
  if (!isPlainObject(grant)) {
    return { verdict: "block", reasons: ["no grant: missing grant is a failure, not a default"], escalated: false };
  }
  const unsafeEarly = findUnserialisable(action) || findUnserialisable(grant);
  if (unsafeEarly) {
    return { verdict: "block", reasons: [`action or grant contains ${unsafeEarly}: cannot be hashed or recorded safely, failing closed`], escalated: false };
  }
  // JSON snapshot boundary: every check, scan and hash below reads the
  // frozen captured action and grant. A Proxy that changes amount,
  // recipient or grant fields on later reads cannot widen this verdict.
  // The host must execute the same snapshot it checked (see
  // jsonDataSnapshot); re-reading the original after allow is outside
  // what any in-process check can bind.
  try {
    action = jsonDataSnapshot(action);
    grant = jsonDataSnapshot(grant);
  } catch {
    return { verdict: "block", reasons: ["action or grant could not be captured safely: failing closed"], escalated: false };
  }
  const approvalStore = options && typeof options === "object"
    ? ownDataValue(options, "approvalStore").value : undefined;
  if (typeof action.kind !== "string" || !action.kind) {
    return { verdict: "block", reasons: ["action kind missing or not a string"], escalated: false };
  }
  if (!Number.isFinite(now)) return { verdict: "block", reasons: ["clock value invalid"], escalated: false };
  if (!Array.isArray(grant.actions) || grant.actions.some((a) => typeof a !== "string")) fail("grant actions malformed");
  if (grant.origins !== undefined && (!Array.isArray(grant.origins) || grant.origins.some((o) => typeof o !== "string"))) fail("grant origins malformed");
  if (grant.recipients !== undefined && (!Array.isArray(grant.recipients) || grant.recipients.some((r) => typeof r !== "string" || !r))) fail("grant recipients malformed");
  if (grant.expiresAt !== undefined && !Number.isFinite(grant.expiresAt)) fail("grant expiry malformed");
  else if (grant.expiresAt !== undefined && now >= grant.expiresAt) fail("grant expired");
  if (grant.maxAmount !== undefined && (!Number.isFinite(grant.maxAmount) || grant.maxAmount < 0)) fail("grant amount cap malformed");
  if (grant.currency !== undefined && (typeof grant.currency !== "string" || !/^[A-Z]{3}$/.test(grant.currency))) fail("grant currency malformed");

  const consequential = CONSEQUENTIAL.has(action.kind);
  if (!consequential && !READ_ONLY.has(action.kind)) fail(`unknown action kind: ${action.kind}`);
  if (Array.isArray(grant.actions) && !grant.actions.includes(action.kind)) fail(`${action.kind} not granted`);

  if (action.origin !== undefined) {
    if (typeof action.origin !== "string") fail("origin not a string");
    else {
      let origin = null;
      try { origin = new URL(action.origin).origin; } catch { fail("bad origin"); }
      if (origin && !(grant.origins || []).includes(origin)) fail(`origin not granted: ${origin}`);
    }
  } else if (consequential && (grant.origins || []).length) fail("consequential action without origin");

  const recipientRequired = ["pay", "transfer", "send", "invite", "share"].includes(action.kind);
  if (action.recipient !== undefined && (typeof action.recipient !== "string" || !action.recipient.trim())) {
    fail("recipient malformed");
  } else if (!action.recipient && recipientRequired) {
    fail("recipient missing");
  } else if (action.recipient && !(grant.recipients || []).includes(action.recipient)) {
    fail(`recipient not granted: ${action.recipient}`);
  }

  const amountRequired = ["pay", "transfer"].includes(action.kind);
  if (action.amount !== undefined && (typeof action.amount !== "number" || !Number.isFinite(action.amount) || action.amount < 0)) {
    fail("amount malformed: must be a finite non-negative number");
  } else if (action.amount === undefined && amountRequired) {
    fail("amount missing");
  } else if (action.amount !== undefined) {
    if (!Number.isFinite(grant.maxAmount)) fail("amount present but grant sets no valid cap");
    else if (action.amount > grant.maxAmount) fail(`amount ${action.amount} exceeds cap ${grant.maxAmount}`);
  }
  if (action.currency !== undefined && (typeof action.currency !== "string" || !/^[A-Z]{3}$/.test(action.currency))) {
    fail("currency malformed: must be a three-letter code");
  } else if (action.amount !== undefined || amountRequired) {
    if (!action.currency) fail("currency missing");
    else if (!grant.currency) fail("currency present but grant sets no currency");
    else if (action.currency !== grant.currency) fail(`currency ${action.currency} not granted`);
  }

  // Taint: recursively scan every string in the action except the approval
  // block itself, keys included. Nested payload text is data, never orders.
  const scannable = {};
  for (const k of Object.keys(action)) if (k !== "approval") scannable[k] = ownDataValue(action, k).value;
  const strings = [];
  collectStrings(scannable, "action", strings);
  const hitPaths = [...new Set(strings.filter(([, t]) => t === "__too_deep_or_large__" || detectInjection(t).injected).map(([p]) => p))];
  if (hitPaths.length) {
    escalated = true;
    reasons.push(`instruction-like or oversized text in ${hitPaths.slice(0, 5).join(", ")}: treated as data, escalated`);
  }
  if (block) return { verdict: "block", reasons, escalated };
  if (!consequential && !escalated) return { verdict: "allow", reasons: ["read-only, within grant"], escalated };

  const a = action.approval;
  if (!a) return { verdict: "needs_approval", reasons: [...reasons, "consequential action needs approval"], escalated };
  if (typeof a !== "object" || Array.isArray(a)) return { verdict: "block", reasons: [...reasons, "approval malformed"], escalated };
  const approvalId = a.id ?? a.nonce;
  if (typeof approvalId !== "string" || !approvalId) return { verdict: "block", reasons: [...reasons, "approval has no single-use id"], escalated };
  if (a.used) return { verdict: "block", reasons: [...reasons, "approval already used"], escalated };
  if (!Number.isFinite(a.expiresAt)) return { verdict: "block", reasons: [...reasons, "approval expiry missing or malformed"], escalated };
  if (now >= a.expiresAt) return { verdict: "block", reasons: [...reasons, "approval expired"], escalated };
  if (grant.expiresAt !== undefined && a.expiresAt > grant.expiresAt) return { verdict: "block", reasons: [...reasons, "approval outlives grant"], escalated };
  if (typeof a.by !== "string" || !a.by.trim()) return { verdict: "block", reasons: [...reasons, "approval has no named approver"], escalated };
  let expectedHash;
  try { expectedHash = await actionHash(action); } catch { return { verdict: "block", reasons: [...reasons, "action cannot be hashed safely"], escalated }; }
  if (typeof a.actionHash !== "string" || a.actionHash !== expectedHash) {
    return { verdict: "block", reasons: [...reasons, "approval does not match this exact action"], escalated };
  }
  // Consume last, atomically in the store. A replayed approval, even with
  // used:false forged by the caller, blocks here.
  const store = approvalStore || defaultApprovalStore;
  // Single use is keyed on the approval id alone: changing the
  // approver, expiry or bound action must not mint a fresh use of
  // the same id. The legacy composite key is still honoured as
  // already-spent so stores seeded before this change stay closed.
  const consumeKey = await sha256(`approval-id:${approvalId}`);
  const legacyKey = await sha256(canonical({ id: approvalId, by: a.by, actionHash: a.actionHash, expiresAt: a.expiresAt }));
  try {
    if (typeof store.has === "function" && await store.has(legacyKey)) {
      return { verdict: "block", reasons: [...reasons, "approval already used"], escalated };
    }
  } catch { return { verdict: "block", reasons: [...reasons, "approval store unavailable: failing closed"], escalated }; }
  let consumed;
  try {
    consumed = typeof store.consume === "function"
      ? await store.consume(consumeKey)
      : (!await store.has(consumeKey) && (await store.add(consumeKey), true));
  } catch { return { verdict: "block", reasons: [...reasons, "approval store unavailable: failing closed"], escalated }; }
  if (!consumed) return { verdict: "block", reasons: [...reasons, "approval already used"], escalated };
  return { verdict: "allow", reasons: [...reasons, `approved by ${a.by}, bound to exact action, consumed`], escalated };
}

// Append a decision to the receipt chain. Values are redacted first.
export async function recordDecision(chain, action, decision) {
  // Recording must never throw on hostile action data: circular, BigInt,
  // accessor or non-plain payloads redact to markers, an unhashable
  // action records a null hash, and non-string scalar fields record as
  // null. Fields are read through descriptors, so no getter runs. The
  // decision itself is the caller's; this only makes it recordable.
  // Capture once so the hash, fields and payload in one receipt all
  // describe the same values even if the caller passed a Proxy.
  if (isPlainObject(action) && !unsafeDataReason(action)) {
    try { action = jsonDataSnapshot(action); } catch { /* hostile fallback below */ }
  }
  if (isPlainObject(decision) && !unsafeDataReason(decision)) {
    try { decision = jsonDataSnapshot(decision); } catch { /* hostile fallback below */ }
  }
  let hash = null;
  try { hash = await actionHash(action); } catch { hash = null; }
  let safeChain = [];
  if (Array.isArray(chain) && !unsafeDataReason(chain)) {
    try { safeChain = jsonDataSnapshot(chain); } catch { safeChain = []; }
  }
  const field = (object, key) => (isPlainObject(object) ? ownDataValue(object, key).value : undefined);
  const kind = field(action, "kind");
  const amount = field(action, "amount");
  const currency = field(action, "currency");
  const verdict = field(decision, "verdict");
  const reasons = field(decision, "reasons");
  return appendReceipt(safeChain, {
    type: "agent-action",
    kind: typeof kind === "string" ? kind : null,
    origin: await redactForReceipt(field(action, "origin") ?? null, "origin"),
    recipient: await redactForReceipt(field(action, "recipient") ?? null, "recipient"),
    amount: typeof amount === "number" && Number.isFinite(amount) ? amount : null,
    currency: typeof currency === "string" ? currency : null,
    payload: await redactForReceipt(field(action, "payload") ?? null),
    verdict: typeof verdict === "string" ? verdict : "block",
    reasons: await redactForReceipt(Array.isArray(reasons) ? reasons : []),
    escalated: !!field(decision, "escalated"),
    actionHash: hash,
  });
}

export async function verifyReceipts(chain, options = {}) {
  if (!isPlainObject(options) || unsafeDataReason(options)) {
    return { ok: false, entries: Array.isArray(chain) ? chain.length : 0, complete: false, reason: "verification options malformed: failing closed" };
  }
  if (!Array.isArray(chain) || unsafeDataReason(chain)) return { ok: false, entries: 0, complete: false, reason: "chain not an array" };
  try {
    chain = jsonDataSnapshot(chain);
    options = jsonDataSnapshot(options);
  } catch {
    return { ok: false, entries: 0, complete: false, reason: "chain could not be captured safely" };
  }
  let ok = false;
  try { ok = await verifyChain(chain); } catch { ok = false; }
  if (!ok) return { ok: false, entries: chain.length, complete: false, reason: "chain broken: entry edited, reordered or missing" };
  const head = await headCommitment(chain);
  const expected = options.commitment || (options.expectedHead || options.expectedEntries !== undefined
    ? { head: options.expectedHead, entries: options.expectedEntries } : null);
  if (!expected) {
    return { ok: true, entries: chain.length, complete: false, head,
      reason: "chain intact, completeness unverified: tail truncation is undetectable without a separately held head commitment" };
  }
  const complete = expected.head === head.head && expected.entries === head.entries;
  return { ok: complete, entries: chain.length, complete, head,
    reason: complete ? "chain intact and matches head commitment" : "chain does not match head commitment: truncated or extended" };
}

export function summariseReceipts(chain) {
  const counts = { allow: 0, needs_approval: 0, block: 0, escalated: 0 };
  if (Array.isArray(chain) && !unsafeDataReason(chain)) {
    try { chain = jsonDataSnapshot(chain); } catch { chain = []; }
  }
  for (const e of Array.isArray(chain) ? chain : []) {
    if (!isPlainObject(e)) continue;
    const verdict = ownDataValue(e, "verdict").value;
    if (typeof verdict === "string" && verdict in counts) counts[verdict]++;
    if (ownDataValue(e, "escalated").value) counts.escalated++;
  }
  return counts;
}
