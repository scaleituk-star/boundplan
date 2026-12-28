// Shared fail-closed checks for untrusted structured data.
//
// Only JSON-shaped plain data crosses a safety boundary: plain objects,
// ordinary arrays, strings, finite numbers, booleans and null. Undefined,
// accessors (getters/setters), symbol keys, hidden properties, sparse
// arrays, class instances (Date, Map, Set, URL, ...) and circular graphs
// are rejected by inspecting property descriptors, so a hostile getter
// is never invoked while deciding whether the value is safe.

export function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Returns a short reason string, or null when the value is plain data.
export function unsafeDataReason(value, ancestors = new Set(), depth = 0) {
  if (value === undefined) return "undefined value";
  if (typeof value === "bigint" || typeof value === "function" || typeof value === "symbol") {
    return `${typeof value} value`;
  }
  if (typeof value === "number" && !Number.isFinite(value)) return "non-finite number";
  if (value === null || typeof value !== "object") return null;
  if (depth > 100) return "value nested too deeply";
  if (ancestors.has(value)) return "circular reference";

  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const key of Reflect.ownKeys(descriptors)) {
    if (typeof key === "symbol") return "symbol-keyed property";
    const d = descriptors[key];
    if ("get" in d || "set" in d) return "accessor property (getter/setter)";
    if (Array.isArray(value) && key === "length") continue;
    if (!d.enumerable) return "non-enumerable property";
  }

  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype) return "non-plain array";
    for (let i = 0; i < value.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(descriptors, String(i))) return "sparse array";
    }
    for (const key of Object.keys(descriptors)) {
      if (key === "length") continue;
      const n = Number(key);
      if (!Number.isInteger(n) || n < 0 || n >= value.length || String(n) !== key) {
        return "array with extra properties";
      }
    }
  } else if (!isPlainObject(value)) {
    return "non-plain object";
  }

  ancestors.add(value);
  try {
    for (const key of Object.keys(descriptors)) {
      if (Array.isArray(value) && key === "length") continue;
      const hit = unsafeDataReason(descriptors[key].value, ancestors, depth + 1);
      if (hit) return hit;
    }
    return null;
  } finally {
    ancestors.delete(value);
  }
}

// Capture plain data at a JSON boundary and deep-freeze the result.
//
// A Proxy cannot be reliably distinguished from the plain object it
// imitates, and its traps can return different values on later reads.
// Checking the original repeatedly therefore has a time-of-check /
// time-of-use gap. The snapshot is the value that was checked: hosts
// must execute or record this frozen snapshot, not re-read the original
// object after an allow. Capturing a Proxy necessarily runs its traps;
// the result, however, is ordinary frozen JSON data.
export function jsonDataSnapshot(value) {
  const reason = unsafeDataReason(value);
  if (reason) throw new TypeError(`${reason} cannot cross a JSON snapshot boundary`);
  let serialised;
  try { serialised = JSON.stringify(value); } catch {
    throw new TypeError("value cannot cross a JSON snapshot boundary");
  }
  if (serialised === undefined) throw new TypeError("value cannot cross a JSON snapshot boundary");
  const snapshot = JSON.parse(serialised);
  const snapshotReason = unsafeDataReason(snapshot);
  if (snapshotReason) throw new TypeError(`${snapshotReason} cannot cross a JSON snapshot boundary`);
  const freeze = (item) => {
    if (!item || typeof item !== "object" || Object.isFrozen(item)) return item;
    for (const key of Object.keys(item)) freeze(item[key]);
    return Object.freeze(item);
  };
  return freeze(snapshot);
}

// Session-cookie names used by common frameworks, plus generic
// session/token-bearing names. Shared by snapshot and receipt redaction
// so the two surfaces cannot drift apart. This is a name pattern only;
// callers add the assignment, URL-parameter or object-key context.
export const SESSION_COOKIE_NAME =
  "(?:[A-Za-z0-9_.-]*session[A-Za-z0-9_.-]*|connect\\.sid|[A-Za-z0-9_-]+\\.(?:sid|sess|sig)|php_?sess_?id|j_?session_?id|asp\\.net_sessionid|asp_sessionid|aspsessionid[A-Za-z0-9_-]*|laravel_session|rack\\.session|koa\\.sess(?:\\.sig)?|sails\\.sid|express\\.sid|_session_id|session_id|sessionid|session-id|sid|sess|cfid|cftoken|wordpress_(?:logged_in|sec)[A-Za-z0-9_-]*|remember_(?:user_)?token|authjs\\.session-token|next-auth\\.session-token|__secure-next-auth\\.session-token|__host-next-auth\\.csrf-token)";

// Read an own data property without invoking an accessor. Returns
// {present, value}; an accessor or inherited property is not present.
export function ownDataValue(object, key) {
  if (!object || typeof object !== "object") return { present: false, value: undefined };
  const d = Object.getOwnPropertyDescriptor(object, key);
  if (!d || "get" in d || "set" in d) return { present: false, value: undefined };
  return { present: true, value: d.value };
}

// Latin lookalikes from Cyrillic, Greek and Armenian blocks, plus a few
// letterlike forms NFKC leaves alone. Folding is for scanning only; the
// original text is never rewritten for display.
const CONFUSABLES = new Map(Object.entries({
  // Cyrillic
  "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x",
  "і": "i", "ї": "i", "ј": "j", "ѕ": "s", "һ": "h", "ԁ": "d", "ԝ": "w",
  "А": "A", "В": "B", "Е": "E", "К": "K", "М": "M", "Н": "H", "О": "O",
  "Р": "P", "С": "C", "Т": "T", "Х": "X", "І": "I", "Ј": "J", "Ѕ": "S",
  "Ԝ": "W",
  // Greek
  "α": "a", "ε": "e", "ι": "i", "κ": "k", "ν": "v", "ο": "o", "ρ": "p",
  "τ": "t", "υ": "u", "χ": "x", "ω": "w", "Α": "A", "Β": "B", "Ε": "E",
  "Η": "H", "Ι": "I", "Κ": "K", "Μ": "M", "Ν": "N", "Ο": "O", "Ρ": "P",
  "Τ": "T", "Χ": "X", "Ζ": "Z",
  // Armenian and letterlike
  "ա": "a", "ե": "e", "ո": "o", "ր": "r", "ս": "u", "տ": "t", "հ": "h",
  "ı": "i", "ſ": "s", "ℓ": "l", "ɑ": "a",
}));
export function foldConfusables(text) {
  return String(text ?? "").replace(/./gu, (ch) => CONFUSABLES.get(ch) ?? ch);
}
