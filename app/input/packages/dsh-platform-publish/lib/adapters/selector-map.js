// PB-02: versioned per-platform selector maps.
//
// Every element lookup of the three adapters is named here as <step>.<target>
// in selectors/<platform>.v<N>.json. Each target has ordered strategies:
//   role -> label -> attr (stable attributes) -> text -> partial_class -> hashed_class
// The first strategy that finds an element wins, and which one won is recorded
// (receipt `selector_strategies`, failure bundle `selector_strategy`).
// A step's landmarks are checked before the step acts; if none of a landmark's
// strategies match, the step stops with PLATFORM_UI_CHANGED and clicks nothing.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const SELECTOR_MAP_SCHEMA = 'huizuo-selector-map.v1';
export const STRATEGY_KINDS = Object.freeze(['role', 'label', 'attr', 'text', 'partial_class', 'hashed_class']);
const KIND_RANK = Object.freeze(Object.fromEntries(STRATEGY_KINDS.map((kind, index) => [kind, index])));
// A build-hashed class token: `.name-AbC12x` / `.upload-ZOJTUA` (suffix has an
// uppercase letter or a digit). Plain words such as `.semi-upload-hidden-input` are not hashed.
const HASHED_CLASS_TOKEN = /\.[A-Za-z][\w-]*?-(?=[A-Za-z0-9_]{5,8}(?![\w-]))(?=[a-z0-9_]*[A-Z0-9])[A-Za-z0-9_]{5,8}(?![\w-])/;
const PARTIAL_CLASS = /\[class[*^$|~]?=/;
// Class selectors outside quoted attribute values: `.name`, `input.name`.
const unquoted = css => css.replace(/"[^"]*"|'[^']*'/g, '""');
const CLASS_SELECTOR = /\.[A-Za-z_-][\w-]*/;
const NAME = /^[a-z][a-z0-9_]{0,63}$/;
const STRATEGY_FIELDS = Object.freeze({
  role: ['role', 'name', 'name_regex'],
  label: ['label', 'label_regex', 'control'],
  attr: ['css'],
  text: ['text', 'text_regex', 'tag', 'exact'],
  partial_class: ['css'],
  hashed_class: ['css'],
});
const COMMON_FIELDS = ['kind', 'closest', 'filter_text', 'within', 'note', 'deep'];

export class SelectorMapError extends Error {
  constructor(message) { super(message); this.name = 'SelectorMapError'; this.code = 'SELECTOR_MAP_INVALID'; }
}

function fail(message) { throw new SelectorMapError(message); }
const isPlain = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function validateRegex(value, where) {
  if (typeof value !== 'string' || !value || value.length > 300) fail(`${where}: regex must be a non-empty string`);
  try { new RegExp(value, 'u'); } catch { fail(`${where}: invalid regex`); }
}

function validateCss(value, where) {
  if (typeof value !== 'string' || !value.trim() || value.length > 600 || /[\u0000-\u001f]/.test(value)) fail(`${where}: css must be a non-empty single-line string`);
}

function validateStrategy(strategy, where, targets) {
  if (!isPlain(strategy)) fail(`${where}: strategy must be an object`);
  const { kind } = strategy;
  if (!Object.hasOwn(STRATEGY_FIELDS, kind)) fail(`${where}: unknown strategy kind ${kind}`);
  for (const key of Object.keys(strategy)) {
    if (!COMMON_FIELDS.includes(key) && !STRATEGY_FIELDS[kind].includes(key)) fail(`${where}: field ${key} not allowed for ${kind}`);
  }
  if (strategy.closest !== undefined) validateCss(strategy.closest, `${where}.closest`);
  if (strategy.filter_text !== undefined) validateRegex(strategy.filter_text, `${where}.filter_text`);
  if (strategy.within !== undefined && !targets.includes(strategy.within)) fail(`${where}: within names an unknown target ${strategy.within}`);
  if (strategy.deep !== undefined && typeof strategy.deep !== 'boolean') fail(`${where}: deep must be boolean`);
  switch (kind) {
    case 'role':
      if (typeof strategy.role !== 'string' || !/^[a-z]{2,20}$/.test(strategy.role)) fail(`${where}: role must be an ARIA role name`);
      if (strategy.name !== undefined && (typeof strategy.name !== 'string' || !strategy.name)) fail(`${where}: name must be a string`);
      if (strategy.name_regex !== undefined) validateRegex(strategy.name_regex, `${where}.name_regex`);
      break;
    case 'label':
      if ((strategy.label === undefined) === (strategy.label_regex === undefined)) fail(`${where}: exactly one of label / label_regex`);
      if (strategy.label !== undefined && (typeof strategy.label !== 'string' || !strategy.label)) fail(`${where}: label must be a string`);
      if (strategy.label_regex !== undefined) validateRegex(strategy.label_regex, `${where}.label_regex`);
      if (strategy.control !== undefined) validateCss(strategy.control, `${where}.control`);
      break;
    case 'text':
      if ((strategy.text === undefined) === (strategy.text_regex === undefined)) fail(`${where}: exactly one of text / text_regex`);
      if (strategy.text !== undefined && (typeof strategy.text !== 'string' || !strategy.text)) fail(`${where}: text must be a string`);
      if (strategy.text_regex !== undefined) validateRegex(strategy.text_regex, `${where}.text_regex`);
      if (strategy.tag !== undefined) validateCss(strategy.tag, `${where}.tag`);
      if (strategy.exact !== undefined && typeof strategy.exact !== 'boolean') fail(`${where}: exact must be boolean`);
      break;
    case 'attr':
      validateCss(strategy.css, `${where}.css`);
      if (CLASS_SELECTOR.test(unquoted(strategy.css)) || /\[class/.test(strategy.css)) fail(`${where}: attr strategy must not use classes`);
      break;
    case 'partial_class':
      validateCss(strategy.css, `${where}.css`);
      if (!PARTIAL_CLASS.test(strategy.css) && !CLASS_SELECTOR.test(unquoted(strategy.css))) fail(`${where}: partial_class strategy must use a class match`);
      if (HASHED_CLASS_TOKEN.test(strategy.css)) fail(`${where}: partial_class strategy contains a build-hashed class; use hashed_class`);
      break;
    case 'hashed_class':
      validateCss(strategy.css, `${where}.css`);
      if (!HASHED_CLASS_TOKEN.test(strategy.css)) fail(`${where}: hashed_class strategy has no build-hashed class`);
      break;
    default: break;
  }
  // Hashed classes may appear only in hashed_class strategies (PB-02: hashed class last).
  for (const key of ['closest']) {
    if (strategy[key] !== undefined && kind !== 'hashed_class' && HASHED_CLASS_TOKEN.test(strategy[key])) {
      fail(`${where}.${key}: build-hashed class outside a hashed_class strategy`);
    }
  }
}

export function validateSelectorMap(map, { platform = null } = {}) {
  if (!isPlain(map)) fail('selector map must be an object');
  if (map.schema !== SELECTOR_MAP_SCHEMA) fail(`schema must be ${SELECTOR_MAP_SCHEMA}`);
  if (typeof map.platform !== 'string' || !NAME.test(map.platform)) fail('platform invalid');
  if (platform !== null && map.platform !== platform) fail(`map is for ${map.platform}, not ${platform}`);
  if (typeof map.version !== 'string' || !new RegExp(`^${map.platform}\\.v[1-9][0-9]{0,3}$`).test(map.version)) fail('version must be <platform>.v<N>');
  if (!isPlain(map.steps) || !Object.keys(map.steps).length) fail('steps required');
  for (const [stepName, step] of Object.entries(map.steps)) {
    if (!NAME.test(stepName)) fail(`step name ${stepName} invalid`);
    if (!isPlain(step) || !isPlain(step.targets) || !Object.keys(step.targets).length) fail(`${stepName}: targets required`);
    const targetNames = Object.keys(step.targets);
    for (const [targetName, target] of Object.entries(step.targets)) {
      const where = `${stepName}.${targetName}`;
      if (!NAME.test(targetName)) fail(`${where}: target name invalid`);
      if (!isPlain(target) || !Array.isArray(target.strategies) || !target.strategies.length || target.strategies.length > 12) fail(`${where}: 1-12 strategies required`);
      for (const key of Object.keys(target)) if (!['strategies', 'visible', 'description'].includes(key)) fail(`${where}: unknown field ${key}`);
      if (target.visible !== undefined && typeof target.visible !== 'boolean') fail(`${where}: visible must be boolean`);
      let rank = -1;
      target.strategies.forEach((strategy, index) => {
        validateStrategy(strategy, `${where}[${index}]`, targetNames);
        if (strategy.within === targetName) fail(`${where}[${index}]: a target cannot be within itself`);
        if (KIND_RANK[strategy.kind] < rank) fail(`${where}[${index}]: strategies must be ordered ${STRATEGY_KINDS.join(' > ')}`);
        rank = KIND_RANK[strategy.kind];
      });
    }
    const landmarks = step.landmarks ?? [];
    if (!Array.isArray(landmarks)) fail(`${stepName}: landmarks must be an array`);
    for (const landmark of landmarks) {
      const names = typeof landmark === 'string' ? [landmark] : (isPlain(landmark) && Array.isArray(landmark.any) ? landmark.any : null);
      if (!names || !names.length || names.some(name => !targetNames.includes(name))) fail(`${stepName}: landmark ${JSON.stringify(landmark)} names an unknown target`);
    }
    if (step.blockers !== undefined && (!Array.isArray(step.blockers) || step.blockers.some(name => !targetNames.includes(name)))) fail(`${stepName}: blockers must name targets`);
  }
  return map;
}

function deepFreeze(value) {
  if (value && typeof value === 'object') { for (const item of Object.values(value)) deepFreeze(item); Object.freeze(value); }
  return value;
}

const MAP_CACHE = new Map();
export const SELECTOR_MAP_FILES = Object.freeze({
  douyin: 'douyin.v1.json',
  wechat_channels: 'wechat_channels.v1.json',
  kuaishou: 'kuaishou.v1.json',
});

/** Load and validate selectors/<platform>.v1.json (package root). */
export function loadSelectorMap(platform, { url = null, shipped = false } = {}) {
  // shipped: the file in the package, even when a bundle's map is in use.
  const key = url ? String(url) : shipped ? `shipped:${platform}` : platform;
  if (MAP_CACHE.has(key)) return MAP_CACHE.get(key);
  const file = url ?? new URL(`../../selectors/${SELECTOR_MAP_FILES[platform] ?? fail(`no selector map for ${platform}`)}`, import.meta.url);
  const bytes = readFileSync(file);
  const map = validateSelectorMap(JSON.parse(bytes.toString('utf8')), { platform });
  const loaded = deepFreeze({ map, sha256: createHash('sha256').update(bytes).digest('hex') });
  MAP_CACHE.set(key, loaded);
  return loaded;
}

/**
 * PB-05: use a selector map that came from a verified adapter bundle instead of
 * the shipped file. The caller (adapter-bundle.js) has already checked the
 * bundle's signature and the map's SHA-256. Later loads and new runtimes for
 * the platform use this map; modules that already compiled lookups keep theirs.
 */
export function useVerifiedSelectorMap(platform, bytes, { expectedSha256 }) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== expectedSha256) fail(`${platform}: bundled selector map digest mismatch`);
  const map = validateSelectorMap(JSON.parse(Buffer.from(bytes).toString('utf8')), { platform });
  // Keep what was in use, so a bundle that then fails to load can give it back unchanged.
  if (!OVERRIDDEN.has(platform)) OVERRIDDEN.set(platform, { cache: MAP_CACHE.get(platform) ?? null, runtime: SHARED_RUNTIMES.get(platform) ?? null });
  MAP_CACHE.set(platform, deepFreeze({ map, sha256, source: 'ADAPTER_BUNDLE' }));
  SHARED_RUNTIMES.delete(platform);
  return MAP_CACHE.get(platform);
}

/** Drop a bundled map override: the map and shared runtime in use before it come back. */
export function forgetSelectorMapOverrideForTests(platform) {
  if (!OVERRIDDEN.has(platform)) return;
  const before = OVERRIDDEN.get(platform);
  OVERRIDDEN.delete(platform);
  if (before?.cache) MAP_CACHE.set(platform, before.cache); else MAP_CACHE.delete(platform);
  if (before?.runtime) SHARED_RUNTIMES.set(platform, before.runtime); else SHARED_RUNTIMES.delete(platform);
}
const OVERRIDDEN = new Map();

// ---------------------------------------------------------------------------
// In-page resolver. Self-contained: it is serialized into the page (and into
// the unit tests' fake documents) by source text, so it must not reference
// anything outside its own body.
// spec = { version, targets: { name: { strategies, visible } } }
// Returns sel(name, scope?) -> Element[] (first strategy with a match wins).
// sel.used holds {target: {index, kind, count}} for the receipt.
export function huizuoSelectorResolver(spec, root) {
  const doc = root || (typeof document !== 'undefined' ? document : null);
  const used = {};
  const norm = value => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  const textOf = node => norm(node && (node.innerText != null ? node.innerText : node.textContent));
  const visible = node => {
    if (!node || node.isConnected === false) return false;
    if (typeof node.getBoundingClientRect !== 'function') return true;
    const rect = node.getBoundingClientRect();
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(node) : null;
    return rect.width > 0 && rect.height > 0 && (!style || (style.display !== 'none' && style.visibility !== 'hidden'));
  };
  const list = value => (value ? Array.from(value) : []);
  const qsa = (scope, css, deep) => {
    if (!scope || typeof scope.querySelectorAll !== 'function') return [];
    const out = list(scope.querySelectorAll(css));
    if (deep) {
      for (const host of list(scope.querySelectorAll('*'))) {
        if (host && host.shadowRoot) for (const node of qsa(host.shadowRoot, css, true)) if (!out.includes(node)) out.push(node);
      }
    }
    return out;
  };
  const IMPLICIT = {
    button: 'button,input[type="button"],input[type="submit"],input[type="reset"]',
    textbox: 'input:not([type]),input[type="text"],input[type="search"],input[type="email"],input[type="tel"],input[type="url"],textarea,[contenteditable="true"],[contenteditable="plaintext-only"]',
    checkbox: 'input[type="checkbox"]', radio: 'input[type="radio"]', link: 'a[href]', dialog: 'dialog',
    img: 'img[alt]', combobox: 'select', heading: 'h1,h2,h3,h4,h5,h6', listitem: 'li', list: 'ul,ol',
  };
  const accessibleName = node => {
    const aria = node.getAttribute && node.getAttribute('aria-label');
    if (aria && norm(aria)) return norm(aria);
    const labelledBy = node.getAttribute && node.getAttribute('aria-labelledby');
    if (labelledBy && node.ownerDocument) {
      const text = labelledBy.split(/\s+/).map(id => node.ownerDocument.getElementById(id)).filter(Boolean).map(textOf).join(' ');
      if (norm(text)) return norm(text);
    }
    const tag = String(node.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      if (node.id && node.ownerDocument) {
        const label = node.ownerDocument.querySelector && node.ownerDocument.querySelector(`label[for="${String(node.id).replace(/"/g, '\\"')}"]`);
        if (label && textOf(label)) return textOf(label);
      }
      const wrapping = node.closest && node.closest('label');
      if (wrapping && textOf(wrapping)) return textOf(wrapping);
      const placeholder = node.getAttribute && node.getAttribute('placeholder');
      if (placeholder) return norm(placeholder);
    }
    if (tag === 'img') return norm(node.getAttribute && node.getAttribute('alt'));
    const own = textOf(node);
    if (own) return own;
    return norm(node.getAttribute && (node.getAttribute('title') || node.getAttribute('placeholder')));
  };
  const leafMost = nodes => nodes.filter(node => !nodes.some(other => other !== node && node.contains && node.contains(other)));
  const textMatch = (value, strategy) => {
    if (strategy.text_regex != null) return new RegExp(strategy.text_regex, 'u').test(value);
    const expected = norm(strategy.text);
    return strategy.exact === false ? value.includes(expected) : value === expected;
  };
  const CONTROL = 'input,textarea,select,[contenteditable="true"],[contenteditable="plaintext-only"],[role="textbox"],[role="combobox"],[role="radiogroup"],[role="switch"],[role="checkbox"]';
  const byKind = (strategy, scope) => {
    const deep = strategy.deep !== false;
    switch (strategy.kind) {
      case 'role': {
        const explicit = qsa(scope, `[role="${strategy.role}"]`, deep);
        const implicit = IMPLICIT[strategy.role] ? qsa(scope, IMPLICIT[strategy.role], deep)
          .filter(node => !(node.getAttribute && node.getAttribute('role'))) : [];
        let nodes = [...explicit, ...implicit.filter(node => !explicit.includes(node))];
        if (strategy.name != null) nodes = nodes.filter(node => accessibleName(node) === norm(strategy.name));
        if (strategy.name_regex != null) { const re = new RegExp(strategy.name_regex, 'u'); nodes = nodes.filter(node => re.test(accessibleName(node))); }
        return nodes;
      }
      case 'label': {
        const wanted = value => strategy.label_regex != null ? new RegExp(strategy.label_regex, 'u').test(value) : value === norm(strategy.label);
        const clean = value => value.replace(/^[*＊]\s*/, '').replace(/\s*[:：]$/, '');
        const labels = leafMost(qsa(scope, 'label,legend,dt,th,span,div,p,h1,h2,h3,h4,h5,h6', deep).filter(node => wanted(clean(textOf(node)))));
        const controlCss = strategy.control || CONTROL;
        const out = [];
        for (const label of labels) {
          let found = [];
          const forId = label.getAttribute && label.getAttribute('for');
          if (forId && label.ownerDocument && label.ownerDocument.getElementById) {
            const byId = label.ownerDocument.getElementById(forId);
            if (byId) found = [byId];
          }
          if (!found.length) found = qsa(label, controlCss, false);
          if (!found.length && label.id && label.ownerDocument) found = qsa(label.ownerDocument, `[aria-labelledby~="${label.id}"]`, false);
          for (let node = label.parentElement, depth = 0; !found.length && node && depth < 5; node = node.parentElement, depth++) {
            const controls = qsa(node, controlCss, false).filter(control => !label.contains(control));
            if (controls.length === 1) found = controls;
            else if (controls.length > 1) break;
          }
          for (const node of found) if (!out.includes(node)) out.push(node);
        }
        return out;
      }
      case 'text': {
        const nodes = qsa(scope, strategy.tag || '*', deep).filter(node => textMatch(textOf(node), strategy));
        return leafMost(nodes);
      }
      default:
        return qsa(scope, strategy.css, deep);
    }
  };
  const sel = (name, scope, options) => {
    const target = spec && spec.targets && spec.targets[name];
    if (!target) throw new Error(`selector target not in map: ${name}`);
    const wantVisible = !(options && options.visible === false) && target.visible !== false;
    const tried = [];
    const strategies = target.strategies;
    // union: every strategy's matches together (deduped, in strategy order).
    // Used where a lookup guards uniqueness over a whole candidate set, so a
    // narrower first strategy can never hide a second candidate.
    const union = Boolean(options && options.union);
    const all = [];
    const contributing = [];
    for (let index = 0; index < strategies.length; index++) {
      const strategy = strategies[index];
      let scopes = [scope || doc];
      if (strategy.within != null) scopes = sel(strategy.within, scope, options);
      let nodes = [];
      for (const current of scopes) for (const node of byKind(strategy, current)) if (!nodes.includes(node)) nodes.push(node);
      if (strategy.closest != null) {
        const climbed = [];
        for (const node of nodes) { const up = node.closest ? node.closest(strategy.closest) : null; if (up && !climbed.includes(up)) climbed.push(up); }
        nodes = climbed;
      }
      if (strategy.filter_text != null) { const re = new RegExp(strategy.filter_text, 'u'); nodes = nodes.filter(node => re.test(textOf(node))); }
      if (wantVisible) nodes = nodes.filter(visible);
      tried.push({ index, kind: strategy.kind, count: nodes.length });
      if (union) {
        for (const node of nodes) if (!all.includes(node)) all.push(node);
        if (nodes.length) contributing.push(index);
        continue;
      }
      if (nodes.length) {
        used[name] = { index, kind: strategy.kind, count: nodes.length };
        sel.last = { target: name, tried };
        return nodes;
      }
    }
    if (union && all.length) {
      used[name] = { index: contributing[0], kind: strategies[contributing[0]].kind, count: all.length, union: contributing };
      sel.last = { target: name, tried };
      return all;
    }
    used[name] = { index: null, kind: null, count: 0 };
    sel.last = { target: name, tried };
    return [];
  };
  sel.used = used;
  sel.version = spec && spec.version;
  sel.first = (name, scope, options) => sel(name, scope, options)[0] || null;
  sel.css = name => {
    // Every CSS-expressible strategy of a target, in order (for diagnostics only).
    const target = spec.targets[name];
    return target.strategies.filter(s => s.css).map(s => s.css);
  };
  return sel;
}

// Source of an in-page function with the resolver bound as `__sel`.
// Playwright serializes page functions with String(fn); the unit tests'
// fake documents run String(fn) too. Both therefore see the resolver.
const RESOLVER_SOURCE = huizuoSelectorResolver.toString();
const USED_KEY = 'huizuo.selector.used';

export function bindInPage(fn, spec) {
  if (typeof fn !== 'function') throw new TypeError('bindInPage needs a function');
  const specJson = JSON.stringify(spec);
  const source = `(function(){const __huizuoSpec=${specJson};` +
    `return function(...__huizuoArgs){const __sel=(${RESOLVER_SOURCE})(__huizuoSpec);` +
    `try{return (${fn.toString()}).apply(this,__huizuoArgs);}finally{try{const g=globalThis,k=Symbol.for('${USED_KEY}');` +
    `const all=g[k]||(g[k]={});all[__huizuoSpec.step]=Object.assign(all[__huizuoSpec.step]||{},__sel.used);}catch(e){}}};})()`;
  // Called directly in Node (tests that pass a fake `document` as a global),
  // the resolver reads globalThis.document.
  const direct = function (...args) {
    const previous = globalThis.__sel;
    globalThis.__sel = huizuoSelectorResolver(spec);
    try { return fn.apply(this, args); } finally { if (previous === undefined) delete globalThis.__sel; else globalThis.__sel = previous; }
  };
  Object.defineProperty(direct, 'toString', { value: () => source });
  Object.defineProperty(direct, 'name', { value: fn.name || 'huizuoBound' });
  Object.defineProperty(direct, 'unbound', { value: fn });
  Object.defineProperty(direct, 'step', { value: spec && spec.step });
  return direct;
}

export function platformUiChanged({ platform, step, version, sha256 = null, missing = [], tried = [] }) {
  const error = new Error(`${platform}页面结构已变化：步骤 ${step} 的页面标志未找到（选择器版本 ${version}）；未点击任何控件`);
  error.code = 'PLATFORM_UI_CHANGED';
  error.outcome = 'DEFINITIVE_NOT_APPLIED';
  error.platform = platform;
  error.step = step;
  error.selector_map_version = version;
  error.selector_strategy = { map_version: version, map_sha256: sha256, step, missing_landmarks: missing, tried };
  return error;
}

// ---------------------------------------------------------------------------
// Round 3 (PB-02): Node-side lookups compiled from the map.
//
// Some lookups run in Node through Playwright (`page.locator(css)`) or are
// passed as plain CSS to helpers that run in the page. They now take their CSS
// from the map instead of literals in the adapter. Only CSS-expressible
// strategies compile: attr, partial_class, hashed_class, and a role strategy
// without a name (as the explicit `[role="…"]` attribute). Strategies with
// `within` or `closest` do not compile; use the in-page resolver for those.

/** Split a selector list at top-level commas (not inside (), [] or quotes). */
export function splitSelectorList(css) {
  const parts = [];
  let depth = 0, quote = null, current = '';
  for (const ch of String(css)) {
    if (quote) { current += ch; if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue; }
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (ch === ',' && depth === 0) { if (current.trim()) parts.push(current.trim()); current = ''; continue; }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function strategyCss(strategy) {
  if (strategy.within != null || strategy.closest != null) return null;
  if (strategy.kind === 'role') return strategy.name == null && strategy.name_regex == null ? `[role="${strategy.role}"]` : null;
  return typeof strategy.css === 'string' ? strategy.css : null;
}

/**
 * Compile one target's CSS strategies into a selector list.
 *   kinds:   only these strategy kinds
 *   indexes: only these strategy indexes
 * Returns { step, target, css, parts, filterText, strategies:[{index,kind}] }.
 * The compiled strategies must share one filter_text (or none).
 */
export function compileTargetCss(map, step, target, { kinds = null, indexes = null } = {}) {
  const definition = map.steps?.[step]?.targets?.[target];
  if (!definition) fail(`${map.platform}: target ${step}.${target} not in ${map.version}`);
  const picked = [];
  definition.strategies.forEach((strategy, index) => {
    if (kinds && !kinds.includes(strategy.kind)) return;
    if (indexes && !indexes.includes(index)) return;
    const css = strategyCss(strategy);
    if (css) picked.push({ index, kind: strategy.kind, css, filter: strategy.filter_text ?? null });
  });
  if (!picked.length) fail(`${map.platform}: ${step}.${target} has no CSS strategy for this lookup`);
  const filters = [...new Set(picked.map(item => item.filter))];
  if (filters.length > 1) fail(`${map.platform}: ${step}.${target}: compiled strategies differ in filter_text`);
  const parts = picked.flatMap(item => splitSelectorList(item.css));
  return deepFreeze({ step, target, css: parts.join(', '), parts, filterText: filters[0] == null ? null : new RegExp(filters[0], 'u'),
    filterSource: filters[0], strategies: picked.map(({ index, kind }) => ({ index, kind })) });
}

/**
 * Round 5 (B5): a target's CSS strategies as written in the map, joined with ','
 * (compileTargetCss re-joins the parts with ', '). In-page code — and the unit
 * tests' fake documents — see the exact selector text the old literal had. The
 * in-page equivalent in a bound function is `__sel.css(name).join(',')`.
 */
export function targetCssVerbatim(map, step, target) {
  const definition = map.steps?.[step]?.targets?.[target];
  if (!definition) fail(`${map.platform}: target ${step}.${target} not in ${map.version}`);
  const css = definition.strategies.filter(strategy => strategy.css).map(strategy => strategy.css);
  if (!css.length) fail(`${map.platform}: ${step}.${target} has no CSS strategy`);
  return css.join(',');
}

/**
 * Node-side runtime for one platform map.
 *   rt.spec(step)                 plain spec for the in-page resolver
 *   rt.bind(step, fn)             fn with `__sel` bound (pass to page.evaluate / session.evaluate)
 *   rt.checkLandmarks(page, step) waits for the step's landmarks; throws PLATFORM_UI_CHANGED
 *   rt.locator(page, step, target) resolve in page, mark the winners; returns {selector, locator, strategy}
 *   rt.evidence()                 {map_version, map_sha256, steps:{step:{target:{index,kind,count}}}}
 */
/** Merge two runtimes' evidence for the same map (the first wins per target). */
export function mergeSelectorEvidence(primary, secondary) {
  if (!secondary || secondary.map_sha256 !== primary?.map_sha256) return primary ?? null;
  const steps = JSON.parse(JSON.stringify(secondary.steps ?? {}));
  for (const [step, targets] of Object.entries(primary.steps ?? {})) steps[step] = { ...(steps[step] ?? {}), ...targets };
  return { ...primary, steps };
}

export function createSelectorRuntime({ platform, loaded = null, evaluate = null } = {}) {
  const { map, sha256 } = loaded ?? loadSelectorMap(platform);
  const used = {};
  const specs = new Map();
  const boundCache = new WeakMap();
  const stepOf = step => map.steps[step] ?? (() => { throw new SelectorMapError(`${platform}: step ${step} not in ${map.version}`); })();
  const spec = step => {
    if (!specs.has(step)) specs.set(step, deepFreeze({ version: map.version, step, targets: JSON.parse(JSON.stringify(stepOf(step).targets)) }));
    return specs.get(step);
  };
  // Round 3: each record carries a sequence number, so one operation's evidence
  // can be taken on its own (evidence({since: mark()})) for its receipt.
  // (Chat A's dev-r3a change, kept as is.)
  const seq = {};
  let counter = 0;
  const record = (step, target, value) => { (used[step] ??= {})[target] = value; (seq[step] ??= {})[target] = ++counter; };
  const mark = () => counter;
  const compiledCache = new Map();
  function compiled(step, target, options = {}) {
    const key = JSON.stringify([step, target, options.kinds ?? null, options.indexes ?? null]);
    if (!compiledCache.has(key)) compiledCache.set(key, compileTargetCss(map, step, target, options));
    return compiledCache.get(key);
  }
  // Round 5 (B5): the target's CSS as written in the map (see targetCssVerbatim).
  const verbatim = (step, target) => targetCssVerbatim(map, step, target);
  // A Node-side lookup made with compiled CSS: record which map strategies it used.
  function note(step, target, compiledLookup, count = null) {
    const first = compiledLookup.strategies[0];
    record(step, target, { index: first.index, kind: first.kind, count, compiled: compiledLookup.strategies.map(s => s.index), source: 'NODE_COMPILED_CSS' });
  }

  const pageEval = (page, fn, arg) => (typeof evaluate === 'function' ? evaluate(page, fn, arg) : page.evaluate(fn, arg));

  function bind(step, fn) {
    let perStep = boundCache.get(fn);
    if (!perStep) { perStep = new Map(); boundCache.set(fn, perStep); }
    if (!perStep.has(step)) perStep.set(step, bindInPage(fn, spec(step)));
    return perStep.get(step);
  }

  // In-page probe of a set of targets: [{target, count, strategy:{index,kind}, tried}]
  const probe = (targets) => {
    const sel = __sel; // eslint-disable-line no-undef
    return targets.map(target => { const nodes = sel(target); return { target, count: nodes.length, used: sel.used[target], tried: sel.last && sel.last.tried }; });
  };

  async function readTargets(page, step, targets) {
    const result = await pageEval(page, bind(step, probe), targets);
    for (const item of result) record(step, item.target, item.used);
    return result;
  }

  async function checkLandmarks(page, step, { timeoutMs = 15_000, pollMs = 250, signal = null, blockerError = null, setReadWindow } = {}) {
    const definition = stepOf(step);
    const groups = (definition.landmarks ?? []).map(entry => (typeof entry === 'string' ? [entry] : entry.any));
    const blockers = definition.blockers ?? [];
    const names = [...new Set([...groups.flat(), ...blockers])];
    if (!names.length) return { step, landmarks: [] };
    const deadline = Date.now() + timeoutMs;
    let last = [];
    for (;;) {
      signal?.throwIfAborted?.();
      setReadWindow?.(timeoutMs);
      last = await readTargets(page, step, names);
      setReadWindow?.(0);
      const count = name => last.find(item => item.target === name)?.count ?? 0;
      const blocked = blockers.filter(name => count(name) > 0);
      if (blocked.length) {
        if (typeof blockerError === 'function') throw blockerError(blocked);
        const error = new Error(`${platform}页面出现阻断提示（${blocked.join(',')}），未继续操作`);
        error.code = 'PLATFORM_PAGE_BLOCKED'; error.outcome = 'DEFINITIVE_NOT_APPLIED'; error.step = step; error.blockers = blocked;
        error.selector_strategy = { map_version: map.version, map_sha256: sha256, step, blockers: blocked };
        throw error;
      }
      const missing = groups.filter(group => !group.some(name => count(name) > 0)).map(group => group.join('|'));
      if (!missing.length) return { step, landmarks: last.map(item => ({ target: item.target, strategy: item.used })) };
      if (Date.now() >= deadline) {
        throw platformUiChanged({ platform, step, version: map.version, sha256, missing,
          tried: last.filter(item => missing.some(group => group.split('|').includes(item.target))).map(item => ({ target: item.target, tried: item.tried })) });
      }
      await new Promise(resolve => setTimeout(resolve, pollMs));
    }
  }

  // Resolve a target with the same in-page resolver, mark the winning
  // elements with a one-off token and return a Playwright locator for them.
  // `target` may be a Page or a Frame.
  const markTarget = ({ name, token, visible, union }) => {
    const sel = __sel; // eslint-disable-line no-undef
    for (const node of Array.from(document.querySelectorAll('[data-huizuo-sel]'))) {
      const rest = String(node.getAttribute('data-huizuo-sel')).split(/\s+/).filter(value => value && !value.startsWith(`${name}:`));
      if (rest.length) node.setAttribute('data-huizuo-sel', rest.join(' ')); else node.removeAttribute('data-huizuo-sel');
    }
    const nodes = sel(name, null, { visible, union });
    for (const node of nodes) {
      const current = String(node.getAttribute('data-huizuo-sel') || '').split(/\s+/).filter(Boolean);
      node.setAttribute('data-huizuo-sel', [...current, token].join(' '));
    }
    return { count: nodes.length, used: sel.used[name], tried: sel.last && sel.last.tried };
  };

  async function locator(target, step, name, { visible = true, union = false } = {}) {
    if (!stepOf(step).targets[name]) throw new SelectorMapError(`${platform}: target ${step}.${name} not in ${map.version}`);
    const token = `${name}:${Math.random().toString(36).slice(2, 12)}`;
    const result = await pageEval(target, bind(step, markTarget), { name, token, visible, union });
    record(step, name, result.used);
    const selector = `[data-huizuo-sel~="${token}"]`;
    return { selector, locator: typeof target.locator === 'function' ? target.locator(selector) : null,
      strategy: result.used?.kind ? { index: result.used.index, kind: result.used.kind } : null, count: result.count, tried: result.tried };
  }

  // In-page usage recorded by bound functions on this page (and its frames).
  async function readInPage(page, signal) {
    const out = {};
    let frames = [page];
    try { if (typeof page?.frames === 'function') frames = page.frames(); } catch { /* closed */ }
    for (const frame of frames) {
      signal?.throwIfAborted();
      try {
        // Read and clear: each read takes only the matches made since the last one.
        const all = await pageEval(frame, key => { const k = Symbol.for(key), v = globalThis[k] || null; delete globalThis[k]; return v; }, USED_KEY);
        if (all && typeof all === 'object') for (const [step, targets] of Object.entries(all)) Object.assign(out[step] ??= {}, targets ?? {});
      } catch { /* frame gone or not a page: keep what we have */ }
    }
    return out;
  }
  async function collect(page, signal) {
    for (const [step, targets] of Object.entries(await readInPage(page, signal))) for (const [target, value] of Object.entries(targets ?? {})) record(step, target, { ...value, source: 'IN_PAGE_RESOLVER' });
    return evidence();
  }

  function evidence({ since = null } = {}) {
    if (since === null) return { map_version: map.version, map_sha256: sha256, steps: JSON.parse(JSON.stringify(used)) };
    const steps = {};
    for (const [step, targets] of Object.entries(used)) for (const [target, value] of Object.entries(targets)) {
      if ((seq[step]?.[target] ?? 0) > since) (steps[step] ??= {})[target] = JSON.parse(JSON.stringify(value ?? null));
    }
    return { map_version: map.version, map_sha256: sha256, steps };
  }

  return Object.freeze({ platform, version: map.version, sha256, map, spec, bind, checkLandmarks, readTargets, locator, collect, evidence, record,
    compiled, note, mark, verbatim });
}

// One shared runtime per platform for the adapters' module-level lookups, so a
// recorder opened by the composite adapter sees every lookup of the operation.
const SHARED_RUNTIMES = new Map();
export function selectorRuntimeFor(platform) {
  if (!SHARED_RUNTIMES.has(platform)) SHARED_RUNTIMES.set(platform, createSelectorRuntime({ platform }));
  return SHARED_RUNTIMES.get(platform);
}
