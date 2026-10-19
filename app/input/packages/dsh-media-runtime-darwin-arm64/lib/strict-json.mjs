export class DiagnosticError extends Error {
  constructor(code) { super(code); this.code = code; }
}
export const fail = code => { throw new DiagnosticError(code); };
export const need = (ok, code) => { if (!ok) fail(code); };

// Parse without revivers, eval, property accessors or last-key-wins ambiguity.
// Errors contain fixed codes only, never the rejected key or source text.
export function parseStrict(bytes, maxBytes = 8 * 1024 * 1024) {
  need(Buffer.isBuffer(bytes) && bytes.length <= maxBytes, 'JSON_SIZE_LIMIT');
  let s; try { s = new TextDecoder('utf-8', {fatal:true}).decode(bytes); } catch { fail('JSON_UTF8_INVALID'); }
  let i = 0, nodes = 0;
  const ws = () => { while (/[\x20\t\r\n]/.test(s[i] ?? 'x')) i++; };
  function string() {
    const start = i++; let escaped = false;
    while (i < s.length) {
      const c = s[i++];
      if (c === '"' && !escaped) { try { return JSON.parse(s.slice(start, i)); } catch { fail('JSON_INVALID'); } }
      if (c === '\\' && !escaped) escaped = true; else escaped = false;
    }
    fail('JSON_INVALID');
  }
  function value(depth) {
    need(depth <= 32 && ++nodes <= 400000, 'JSON_COMPLEXITY_LIMIT'); ws();
    if (s[i] === '"') return string();
    if (s[i] === '{') {
      i++; ws(); const out = Object.create(null), seen = new Set();
      if (s[i] === '}') { i++; return out; }
      for (;;) {
        need(s[i] === '"', 'JSON_INVALID'); const key = string();
        need(!seen.has(key), 'JSON_DUPLICATE_KEY'); seen.add(key);
        need(!['__proto__','prototype','constructor'].includes(key), 'JSON_UNSAFE_KEY');
        ws(); need(s[i++] === ':', 'JSON_INVALID'); out[key] = value(depth + 1); ws();
        if (s[i] === '}') { i++; return out; }
        need(s[i++] === ',', 'JSON_INVALID'); ws();
      }
    }
    if (s[i] === '[') {
      i++; ws(); const out = []; if (s[i] === ']') { i++; return out; }
      for (;;) { out.push(value(depth + 1)); ws(); if (s[i] === ']') { i++; return out; } need(s[i++] === ',', 'JSON_INVALID'); }
    }
    const m = /^(true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(s.slice(i));
    need(m, 'JSON_INVALID'); i += m[0].length; const v = JSON.parse(m[0]);
    need(typeof v !== 'number' || Number.isFinite(v), 'JSON_NUMBER_INVALID'); return v;
  }
  const result = value(0); ws(); need(i === s.length, 'JSON_INVALID'); return result;
}
export function keys(o, required, optional = []) {
  need(o !== null && typeof o === 'object' && !Array.isArray(o), 'FIELDS_INVALID');
  need(required.every(k => Object.hasOwn(o,k)) && Object.keys(o).every(k => [...required,...optional].includes(k)), 'FIELDS_INVALID');
}
export function enumeration(v, values) { need(values.includes(v), 'ENUM_INVALID'); }
export function strings(a) {
  need(Array.isArray(a) && a.length <= 128 && a.every(x => typeof x === 'string' && /^[a-z0-9_.-]{1,64}$/.test(x)), 'CAPABILITY_LIST_INVALID');
  need(new Set(a).size === a.length, 'DUPLICATE_CAPABILITY');
}
