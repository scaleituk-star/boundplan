// Pure semantic snapshot builder. Input: array of element descriptors
// {tag, role, label, text, type, href, visible}. Output: compact typed snapshot.
// Page content is untrusted data: every text field is taint-labelled.
//
// Fail closed on structure: descriptors must be plain data (no class
// instances, getters, undefined fields or wrong types). A snapshot built
// from coerced or accessor-read values could hide a password field or
// invent a fillable target, so malformed input throws instead.
import {
  SESSION_COOKIE_NAME, foldConfusables, isPlainObject, jsonDataSnapshot,
  ownDataValue,
} from "./safety-data.js";

const FORBIDDEN_TYPES = new Set(["password"]);
const SECRET_PARAM =
  `(?:${SESSION_COOKIE_NAME}|[A-Za-z0-9_.-]*token[A-Za-z0-9_.-]*|access[_-]?token|id[_-]?token|refresh[_-]?token|auth[_-]?token|bearer|jwt|api[_-]?key|apikey|client[_-]?secret|private[_-]?key|secret|password|passwd|pwd|passphrase|auth|authorization|signature|sig|code|otp|pin|cookie|csrf[_-]?token|xsrf[_-]?token|_csrf|credential)`;
const SECRET_LABEL =
  `(?:${SESSION_COOKIE_NAME}|[A-Za-z0-9_.-]*token[A-Za-z0-9_.-]*|session[_ -]?token|session[_ -]?id|auth[_ -]?token|access[_ -]?token|refresh[_ -]?token|id[_ -]?token|api[_ -]?key|client[_ -]?secret|private[_ -]?key|bearer[_ -]?token|password|passphrase|passwd|pwd|secret|session|cookie|authorization|credential|csrf[_-]?token|xsrf[_-]?token|_csrf)`;

export function redact(value = "") {
  if (typeof value !== "string") return "[redacted]";
  // Fold lookalike letters for label matching only via a parallel scan:
  // homoglyph spellings of "token"/"password" must not carry a secret past.
  const folded = foldConfusables(value);
  if (folded !== value) {
    const foldedRedacted = redact(folded);
    if (foldedRedacted.includes("[redacted]")) return foldedRedacted;
  }
  return value
    .normalize("NFKC")
    .replace(/[\u00ad\u034f\u061c\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff]/g, "")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]")
    // URL query/fragment parameters, including percent-encoded "=".
    .replace(new RegExp(`([#?&;]${SECRET_PARAM}\\s*(?:=|%3d))[^&\\s#;]+`, "gi"), "$1[redacted]")
    // Secret in a URL path segment: /session/<value>, /token/<value>.
    .replace(new RegExp(`(/${SECRET_PARAM}/)[^/\\s?#]+`, "gi"), "$1[redacted]")
    // Free text with an explicit separator: "session token: abc", "token=abc".
    .replace(new RegExp(`\\b(${SECRET_LABEL})(\\s*(?:[:=]|\\bis\\b)\\s*)["']?\\S+`, "gi"), "$1$2[redacted]")
    // Free text without a separator: "session token abc123". The value
    // must look token-like (digit, hyphen, underscore or dot) so ordinary
    // prose such as "session summary" survives.
    .replace(new RegExp(`\\b(${SECRET_LABEL})\\s+(?=[A-Za-z0-9._~+/=-]*[0-9._-])[A-Za-z0-9._~+/=-]{6,}`, "gi"), "$1 [redacted]")
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[redacted]@")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "[redacted]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/\b(?:\d[ -]?){13,19}\b/g, "[card-like]")
    .replace(/\b\d{6}\b/g, "[code-like]");
}

function stringField(el, key, idx) {
  const { present, value } = ownDataValue(el, key);
  if (!present) return "";
  if (typeof value !== "string") throw new TypeError(`element ${idx}: ${key} must be a string`);
  return value;
}

export function buildSnapshot(elements, options = {}) {
  if (!Array.isArray(elements)) throw new TypeError("elements must be an array of plain descriptors");
  if (!isPlainObject(options)) throw new TypeError("snapshot options must be a plain object");
  // JSON boundary: a Proxy descriptor can change between validation and
  // field reads. Build only from the frozen captured values.
  try {
    elements = jsonDataSnapshot(elements);
    options = jsonDataSnapshot(options);
  } catch (error) {
    throw new TypeError(`snapshot input refused: ${error.message}`);
  }

  const url = ownDataValue(options, "url");
  const title = ownDataValue(options, "title");
  const capField = ownDataValue(options, "cap");
  if (url.present && typeof url.value !== "string") throw new TypeError("snapshot url must be a string");
  if (title.present && typeof title.value !== "string") throw new TypeError("snapshot title must be a string");
  const cap = capField.present ? capField.value : 200;
  if (!Number.isInteger(cap) || cap < 0 || cap > 10000) {
    throw new TypeError("snapshot cap must be a whole number from 0 to 10000");
  }

  const items = [];
  let visibleCount = 0;
  elements.forEach((el, idx) => {
    if (!isPlainObject(el)) throw new TypeError(`element ${idx}: descriptor must be a plain object`);
    const visible = ownDataValue(el, "visible");
    if (visible.present && typeof visible.value !== "boolean") {
      throw new TypeError(`element ${idx}: visible must be a boolean`);
    }
    const tag = stringField(el, "tag", idx).toLowerCase();
    const role = stringField(el, "role", idx);
    const label = stringField(el, "label", idx);
    const text = stringField(el, "text", idx);
    const type = stringField(el, "type", idx).toLowerCase();
    const href = stringField(el, "href", idx);
    if (visible.present && visible.value === false) return;
    visibleCount++;
    if (items.length >= cap) return;
    items.push({
      id: `e${items.length + 1}`,
      tag: redact(tag).slice(0, 40),
      role: redact(role || inferRole(tag)).trim().slice(0, 60) || "generic",
      label: type === "password" ? "[password field]" : redact(label || text).trim().slice(0, 120),
      ...(href ? { href: redact(href) } : {}),
      ...(type ? { inputType: redact(type).slice(0, 40) } : {}),
      fillable: ["input", "textarea", "select"].includes(tag) && !FORBIDDEN_TYPES.has(type),
      taint: "untrusted-page",
    });
  });
  return {
    version: 1,
    url: redact(url.present ? url.value : ""),
    title: redact(title.present ? title.value : ""),
    count: items.length,
    truncated: visibleCount > items.length,
    items,
  };
}

function inferRole(tag) {
  return { a: "link", button: "button", input: "textbox", textarea: "textbox", select: "combobox", h1: "heading", h2: "heading", h3: "heading", table: "table", form: "form" }[tag] || "generic";
}

export function snapshotText(snap) {
  try {
    return JSON.stringify(jsonDataSnapshot(snap));
  } catch (error) {
    throw new TypeError(`snapshot refused: ${error.message}`);
  }
}
