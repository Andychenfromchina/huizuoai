import { createHash } from "node:crypto";

export class LocalEditSecureJsonError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LocalEditSecureJsonError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new LocalEditSecureJsonError(code, message);
}

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Parse one bounded JSON document while retaining object-key identity long
 * enough to reject duplicate keys. JSON.parse cannot provide that guarantee.
 */
export function parseDuplicateSafeJson(text, options = {}) {
  if (typeof text !== "string") fail("LOCAL_EDIT_JSON_INPUT_INVALID", "JSON input must be text");
  if (!isRecord(options)) fail("LOCAL_EDIT_JSON_INPUT_INVALID", "JSON parser options must be an object");
  const optionKeys = Object.keys(options);
  if (optionKeys.some((key) => key !== "maxDepth" && key !== "maxNodes")) {
    fail("LOCAL_EDIT_JSON_INPUT_INVALID", "JSON parser options are unsupported");
  }
  const maxDepth = options.maxDepth ?? 64;
  const maxNodes = options.maxNodes ?? 20_000;
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 1 || maxDepth > 256) {
    fail("LOCAL_EDIT_JSON_INPUT_INVALID", "maxDepth is invalid");
  }
  if (!Number.isSafeInteger(maxNodes) || maxNodes < 1 || maxNodes > 1_000_000) {
    fail("LOCAL_EDIT_JSON_INPUT_INVALID", "maxNodes is invalid");
  }

  let offset = 0;
  let nodes = 0;

  const syntax = (detail) => fail(
    "LOCAL_EDIT_JSON_SYNTAX_INVALID",
    `invalid JSON at byte-character offset ${offset}: ${detail}`,
  );

  const whitespace = () => {
    while (offset < text.length && /[\t\n\r ]/u.test(text[offset])) offset += 1;
  };

  const countNode = (depth) => {
    if (depth > maxDepth) fail("LOCAL_EDIT_JSON_LIMIT_EXCEEDED", "JSON nesting is too deep");
    nodes += 1;
    if (nodes > maxNodes) fail("LOCAL_EDIT_JSON_LIMIT_EXCEEDED", "JSON node count is too large");
  };

  const parseString = () => {
    if (text[offset] !== "\"") syntax("string required");
    const start = offset;
    offset += 1;
    let escaped = false;
    while (offset < text.length) {
      const character = text[offset];
      if (!escaped && character === "\"") {
        offset += 1;
        const raw = text.slice(start, offset);
        try {
          return JSON.parse(raw);
        } catch {
          syntax("malformed string escape");
        }
      }
      if (!escaped && character.charCodeAt(0) < 0x20) syntax("unescaped control character");
      if (!escaped && character === "\\") {
        escaped = true;
      } else {
        escaped = false;
      }
      offset += 1;
    }
    syntax("unterminated string");
  };

  const parseNumber = () => {
    const remainder = text.slice(offset);
    const match = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/u.exec(remainder);
    if (!match) syntax("malformed number");
    offset += match[0].length;
    const value = Number(match[0]);
    if (!Number.isFinite(value) || Object.is(value, -0)) {
      fail("LOCAL_EDIT_JSON_NUMBER_INVALID", "JSON numbers must be finite canonical values");
    }
    return value;
  };

  const parseValue = (depth) => {
    whitespace();
    countNode(depth);
    const character = text[offset];
    if (character === "\"") return parseString();
    if (character === "{") {
      offset += 1;
      whitespace();
      const value = Object.create(null);
      const keys = new Set();
      if (text[offset] === "}") {
        offset += 1;
        return value;
      }
      while (offset < text.length) {
        whitespace();
        const key = parseString();
        if (keys.has(key)) {
          fail("LOCAL_EDIT_JSON_DUPLICATE_KEY", `duplicate JSON object key ${JSON.stringify(key)}`);
        }
        keys.add(key);
        whitespace();
        if (text[offset] !== ":") syntax("object key must be followed by colon");
        offset += 1;
        value[key] = parseValue(depth + 1);
        whitespace();
        if (text[offset] === "}") {
          offset += 1;
          return value;
        }
        if (text[offset] !== ",") syntax("object member must be followed by comma or close brace");
        offset += 1;
      }
      syntax("unterminated object");
    }
    if (character === "[") {
      offset += 1;
      whitespace();
      const value = [];
      if (text[offset] === "]") {
        offset += 1;
        return value;
      }
      while (offset < text.length) {
        value.push(parseValue(depth + 1));
        whitespace();
        if (text[offset] === "]") {
          offset += 1;
          return value;
        }
        if (text[offset] !== ",") syntax("array member must be followed by comma or close bracket");
        offset += 1;
      }
      syntax("unterminated array");
    }
    if (text.startsWith("true", offset)) {
      offset += 4;
      return true;
    }
    if (text.startsWith("false", offset)) {
      offset += 5;
      return false;
    }
    if (text.startsWith("null", offset)) {
      offset += 4;
      return null;
    }
    if (character === "-" || /[0-9]/u.test(character ?? "")) return parseNumber();
    syntax("value required");
  };

  whitespace();
  const value = parseValue(0);
  whitespace();
  if (offset !== text.length) syntax("trailing content");
  return value;
}

export function canonicalLocalEditJson(value, label = "value") {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0)) {
      fail("LOCAL_EDIT_JSON_NUMBER_INVALID", `${label} contains a non-canonical number`);
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item, index) => canonicalLocalEditJson(item, `${label}[${index}]`)).join(",")}]`;
  }
  if (!isRecord(value)) fail("LOCAL_EDIT_JSON_VALUE_INVALID", `${label} is not plain JSON data`);
  return `{${Object.keys(value).sort().map((key) => (
    `${JSON.stringify(key)}:${canonicalLocalEditJson(value[key], `${label}.${key}`)}`
  )).join(",")}}`;
}

export function localEditCanonicalSha256(value, label = "value") {
  return createHash("sha256").update(canonicalLocalEditJson(value, label), "utf8").digest("hex");
}
