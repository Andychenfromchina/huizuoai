// Copy of eval/lib/schema.mjs (kept identical; a test diffs them). Host-side argument re-validation for AG-02.
// Small JSON Schema validator for the subset the app's tool schemas use
// (type, properties, required, additionalProperties, enum, const, oneOf, anyOf, items, pattern,
// minimum, maximum, minLength, maxLength, minItems, maxItems). Returns violations with a
// dotted field path, what was expected and the JSON type received — the facts AG-02 needs.

export function jsonType(v) {
  if (v === undefined) return 'missing';
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

function typeOk(t, v) {
  const jt = jsonType(v);
  if (Array.isArray(t)) return t.some(x => typeOk(x, v));
  if (t === 'number') return jt === 'number' || jt === 'integer';
  return jt === t;
}

const join = (base, key) => typeof key === 'number' ? `${base}[${key}]` : (base ? `${base}.${key}` : key);

export function validate(schema, value, path = '') {
  const out = [];
  walk(schema, value, path, out);
  return out;
}

function brief(schema) {
  if (!schema || typeof schema !== 'object') return 'any';
  if ('const' in schema) return JSON.stringify(schema.const);
  if (schema.enum) return 'one of ' + schema.enum.map(x => JSON.stringify(x)).join(', ');
  if (schema.oneOf || schema.anyOf) return (schema.oneOf || schema.anyOf).map(brief).join(' | ');
  if (!schema.type && schema.required) return 'fields ' + schema.required.join('+');
  if (schema.type === 'object' && schema.properties) {
    const req = schema.required ?? [];
    return 'object{' + Object.keys(schema.properties).map(k => k + (req.includes(k) ? '*' : '')).join(',') + '}';
  }
  if (schema.type === 'array') return 'array of ' + brief(schema.items);
  return schema.type ?? 'any';
}
export { brief as describeSchema };

function walk(s, v, path, out) {
  if (!s || typeof s !== 'object') return;
  if ((s.oneOf || s.anyOf) && (s.type || s.properties)) {
    const { oneOf, anyOf, ...own } = s;
    const before = out.length; walk(own, v, path, out);
    if (out.length !== before) return;
    const alts = oneOf || anyOf;
    const res = alts.map(a => { const o = []; walk(a, v, path, o); return o; });
    const okN = res.filter(r => r.length === 0).length;
    if (oneOf ? okN === 1 : okN >= 1) return;
    if (okN > 1) { out.push({ field: path || '(root)', expected: 'exactly one of: ' + alts.map(brief).join(' | '), received_type: jsonType(v), rule: 'oneOf-ambiguous' }); return; }
    // Closest alternative: most of its required keys already present, then fewest violations.
    const present = new Set(v && typeof v === 'object' ? Object.keys(v) : []);
    const overlap = a => (a.required ?? []).filter(k => present.has(k)).length;
    let best = 0; alts.forEach((a, i) => { if (overlap(a) > overlap(alts[best]) || (overlap(a) === overlap(alts[best]) && res[i].length < res[best].length)) best = i; });
    const props = s.properties ?? {};
    out.push(...res[best].map(x => x.rule === 'required' && x.expected === 'any' ? { ...x, expected: brief(props[String(x.field).split('.').pop()]) } : x));
    if (!res[best].length) out.push({ field: path || '(root)', expected: brief(alts[best]), received_type: jsonType(v), rule: 'oneOf' });
    return;
  }
  if (s.oneOf || s.anyOf) {
    const alts = s.oneOf || s.anyOf;
    const results = alts.map(a => { const o = []; walk(a, v, path, o); return o; });
    const ok = results.filter(r => r.length === 0).length;
    if (s.oneOf ? ok === 1 : ok >= 1) return;
    if (ok > 1) { out.push({ field: path || '(root)', expected: 'exactly one of: ' + brief(s), received_type: jsonType(v), rule: 'oneOf-ambiguous' }); return; }
    // Choose the alternative whose discriminator (const property) matches, else the one with fewest violations.
    let best = 0;
    const disc = alts.map(a => a.properties && Object.entries(a.properties).find(([, p]) => p && 'const' in p));
    const di = disc.findIndex((d, i) => d && v && typeof v === 'object' && v[d[0]] === d[1].const);
    if (di >= 0) best = di; else results.forEach((r, i) => { if (r.length < results[best].length) best = i; });
    if (di < 0 && disc.some(Boolean) && v && typeof v === 'object') {
      const key = disc.find(Boolean)[0];
      out.push({ field: join(path, key), expected: 'one of ' + disc.filter(Boolean).map(d => JSON.stringify(d[1].const)).join(', '), received_type: jsonType(v[key]), rule: 'discriminator' });
      return;
    }
    out.push(...results[best]);
    return;
  }
  if (s.not) { const o = []; walk(s.not, v, path, o); if (o.length === 0) { const keys = [s.not, ...(s.not.anyOf ?? [])].flatMap(x => x.required ?? []).filter(k => v && typeof v === 'object' && k in v); out.push({ field: keys.length ? join(path, keys[0]) : (path || '(root)'), expected: keys.length ? `remove ${keys.join(', ')} (not allowed together with the other fields)` : 'not ' + brief(s.not), received_type: keys.length ? jsonType(v[keys[0]]) : jsonType(v), rule: 'not' }); return; } }
  if ('const' in s && JSON.stringify(v) !== JSON.stringify(s.const)) { out.push({ field: path || '(root)', expected: JSON.stringify(s.const), received_type: jsonType(v), rule: 'const' }); return; }
  if (s.enum && !s.enum.some(e => JSON.stringify(e) === JSON.stringify(v))) { out.push({ field: path || '(root)', expected: brief(s), received_type: jsonType(v), rule: 'enum' }); return; }
  if (s.type && !typeOk(s.type, v)) { out.push({ field: path || '(root)', expected: brief(s), received_type: jsonType(v), rule: 'type' }); return; }
  const jt = jsonType(v);
  if (jt === 'object') {
    const props = s.properties ?? {};
    for (const r of s.required ?? []) if (!(r in v)) out.push({ field: join(path, r), expected: brief(props[r]), received_type: 'missing', rule: 'required' });
    for (const [k, x] of Object.entries(v)) {
      if (props[k]) walk(props[k], x, join(path, k), out);
      else if (s.additionalProperties === false) out.push({ field: join(path, k), expected: 'no such field; allowed: ' + Object.keys(props).join(', '), received_type: jsonType(x), rule: 'unknown-field' });
      else if (s.additionalProperties && typeof s.additionalProperties === 'object') walk(s.additionalProperties, x, join(path, k), out);
    }
  } else if (jt === 'array') {
    if (s.minItems !== undefined && v.length < s.minItems) out.push({ field: path, expected: `at least ${s.minItems} items`, received_type: 'array', rule: 'minItems' });
    if (s.maxItems !== undefined && v.length > s.maxItems) out.push({ field: path, expected: `at most ${s.maxItems} items`, received_type: 'array', rule: 'maxItems' });
    if (s.uniqueItems && new Set(v.map(x => JSON.stringify(x))).size !== v.length) out.push({ field: path, expected: 'unique items', received_type: 'array', rule: 'uniqueItems' });
    if (s.items) v.forEach((x, i) => walk(s.items, x, join(path, i), out));
  } else if (jt === 'string') {
    if (s.pattern && !new RegExp(s.pattern, 'u').test(v)) out.push({ field: path, expected: `string matching ${s.pattern}`, received_type: 'string', rule: 'pattern' });
    if (s.minLength !== undefined && v.length < s.minLength) out.push({ field: path, expected: `at least ${s.minLength} characters`, received_type: 'string', rule: 'minLength' });
    if (s.maxLength !== undefined && v.length > s.maxLength) out.push({ field: path, expected: `at most ${s.maxLength} characters`, received_type: 'string', rule: 'maxLength' });
  } else if (jt === 'number' || jt === 'integer') {
    if (s.minimum !== undefined && v < s.minimum) out.push({ field: path, expected: `>= ${s.minimum}`, received_type: jt, rule: 'minimum' });
    if (s.maximum !== undefined && v > s.maximum) out.push({ field: path, expected: `<= ${s.maximum}`, received_type: jt, rule: 'maximum' });
  }
}
