/** Profile-owned configuration edits, serialized with Loader hot reload. */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Service, resolveConfig } from '@deepseek-ai/cordis';
import { composeEntries, loadProfileDirectory, parsePatchList, readProfilePatches, reconcileProfilePatches } from '@deepseek-ai/dsh-app-boot';
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import { isMap, isSeq, parseDocument, Scalar, visit } from 'yaml';
function flatten(rows) {
    return rows.flatMap(row => [row, ...row.group && Array.isArray(row.config) ? flatten(row.config) : []]);
}
/** Persist complete raw configs and apply them through the normal Loader path. */
export class ConfigEditor extends Service {
    ownerContext;
    static inject = ['loader', 'profileContext'];
    constructor(ownerContext) {
        super(ownerContext, 'configEditor');
        this.ownerContext = ownerContext;
    }
    /** The profile patch edited by this service. */
    get documentPath() { return this.ownerContext.profileContext.patchPath; }
    /** Addressable profile rows; nested Includes have independent configuration ownership.
     * @returns Active entries with unique profile patch ids.
     */
    entries() {
        const candidates = [...this.ownerContext.loader.entries()].filter(entry => entry.parent.tree.ctx.fiber.entry?.id === 'include');
        const counts = new Map();
        for (const entry of candidates)
            counts.set(entry.options.id, (counts.get(entry.options.id) ?? 0) + 1);
        return candidates.filter(entry => counts.get(entry.options.id) === 1);
    }
    /** Read inherited and explicit profile values for the active entries.
     * @returns Detached layer values alongside their Loader entries.
     */
    configuration() {
        const profile = this.ownerContext.profileContext;
        const loaded = loadProfileDirectory('dsh', profile.dir, profile.installAnchor);
        return this.entries().map(entry => ({
            entry, inherited: this.inherited(entry, loaded),
            override: structuredClone((loaded.patches.findLast(row => row.id === entry.options.id && row.config !== undefined)?.config ?? {})),
        }));
    }
    inherited(entry, loaded) {
        const patches = loaded.patches.map((patch) => {
            if (patch.id !== entry.options.id || patch.insert !== undefined)
                return patch;
            const rest = { ...patch };
            Reflect.deleteProperty(rest, 'config');
            return rest;
        });
        const row = flatten(composeEntries([...loaded.layers.map(layer => layer.patches), patches])).find(row => row.id === entry.options.id);
        return structuredClone((row?.config ?? {}));
    }
    /** Validate, persist, and reconcile a plugin's next config; ordinary fields keep normal lifecycle rules.
     * @param entry Current Loader entry, also used to detect replacement during the write.
     * @param change Derive a raw config from the current entry and its inherited layer.
     * @param assertCurrent Optional trusted operation guard; a late refusal rolls back this edit under the same lock.
     * @param commitReceipt Trusted operation receipt committed after reconciliation; failure rolls back the profile before releasing its lock.
     * @returns Fulfillment after Loader reconciliation completes.
     */
    async edit(entry, change, assertCurrent, commitReceipt) {
        return this.editConfig(entry, change, assertCurrent, false, commitReceipt);
    }
    /** Validate a prospective edit using the same lock, reload and schema checks, without writing profile bytes. */
    async validate(entry, change, assertCurrent) {
        return this.editConfig(entry, change, assertCurrent, true);
    }
    async editConfig(entry, change, assertCurrent, validateOnly, commitReceipt) {
        assertCurrent?.();
        const run = async () => {
            assertCurrent?.();
            const path = this.documentPath;
            await withFileLock(join(this.ownerContext.profileContext.dir, 'package.json'), async () => {
                assertCurrent?.();
                if (!this.entries().includes(entry) || entry.fiber === undefined)
                    throw new Error('Configuration entry is no longer available');
                const beforePatches = readProfilePatches('dsh', this.ownerContext.profileContext);
                await reconcileProfilePatches(this.ownerContext.root, beforePatches, 'dsh');
                assertCurrent?.();
                if (!this.entries().includes(entry))
                    throw new Error('Configuration entry changed during reload');
                const current = structuredClone((entry.options.config ?? {}));
                const inherited = this.inherited(entry, loadProfileDirectory('dsh', this.ownerContext.profileContext.dir, this.ownerContext.profileContext.installAnchor));
                const next = change(current, inherited);
                const fiber = entry.fiber;
                if (fiber.state !== 2 /* FiberState.ACTIVE */)
                    throw new Error('Configuration plugin is no longer active');
                const resolved = fiber.ctx.waterfall(fiber, 'internal/config', next, () => next);
                resolveConfig(fiber.runtime, resolved);
                if (validateOnly) {
                    assertCurrent?.();
                    return;
                }
                let before;
                try {
                    before = await readFile(path, 'utf8');
                }
                catch (error) {
                    if (error.code !== 'ENOENT')
                        throw error;
                    before = '[]\n';
                }
                const document = parseDocument(before, {
                    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value) => value }],
                });
                if (document.errors[0] !== undefined)
                    throw document.errors[0];
                if (!isSeq(document.contents))
                    throw new Error('Profile patch must be a YAML sequence');
                document.contents.flow = false;
                const index = document.contents.items.findLastIndex((item, index) => isMap(item)
                    && document.getIn([index, 'id']) === entry.options.id && !item.has('insert')
                    && (!item.has('name') || document.getIn([index, 'name']) === entry.options.name));
                if (isDeepStrictEqual(next, inherited)) {
                    for (let index = document.contents.items.length - 1; index >= 0; index--) {
                        const row = document.contents.items[index];
                        if (!isMap(row) || document.getIn([index, 'id']) !== entry.options.id || row.has('insert'))
                            continue;
                        row.delete('config');
                        if (row.items.length === Number(row.has('id')) + Number(row.has('name')))
                            document.delete(index);
                    }
                }
                else if (index < 0)
                    document.add(document.createNode({ id: entry.options.id, name: entry.options.name, config: next }));
                else
                    document.setIn([index, 'config'], document.createNode(next));
                visit(document, { Map(_key, node) {
                        if (node.items.length !== 1 || typeof node.get('__jsExpr') !== 'string')
                            return;
                        const expression = new Scalar(node.get('__jsExpr'));
                        expression.tag = 'tag:yaml.org,2002:js';
                        return expression;
                    } });
                const profile = this.ownerContext.profileContext;
                const loaded = loadProfileDirectory('dsh', profile.dir, profile.installAnchor);
                const patches = readProfilePatches('dsh', profile, { ...loaded, patches: parsePatchList('dsh', path, String(document), 'patches') });
                const effective = flatten(composeEntries([patches])).find(row => row.id === entry.options.id);
                if (!isDeepStrictEqual(effective?.config ?? {}, next)) {
                    throw new Error(`Configuration for "${entry.options.id}" is overridden by a home patch or command-line overlay`);
                }
                assertCurrent?.();
                await writeFileAtomic(path, String(document), { mode: 0o600, ...(assertCurrent ? { assertCurrent } : {}) });
                try {
                    assertCurrent?.();
                    await reconcileProfilePatches(this.ownerContext.root, patches, 'dsh', [entry.options.id]);
                    assertCurrent?.();
                    await commitReceipt?.();
                }
                catch (error) {
                    await writeFileAtomic(path, before, { mode: 0o600 });
                    await reconcileProfilePatches(this.ownerContext.root, beforePatches, 'dsh');
                    throw error;
                }
            });
        };
        const hmr = this.ownerContext.get('hmr');
        await (hmr === undefined ? run() : hmr.runExclusive(run));
        assertCurrent?.();
    }
}
export default ConfigEditor;
//# sourceMappingURL=index.js.map