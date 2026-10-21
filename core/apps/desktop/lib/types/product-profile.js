var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
/** Materialize the adopted product layer with this application's own runtime paths. */
import { closeSync, constants, existsSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { dump, load } from 'js-yaml';
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write';
import { readDesktopRuntime } from "./runtime-tree.js";
function record(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function readTemplate(directory, name) {
    const path = join(directory, name);
    if (!lstatSync(path).isFile())
        throw new Error(`desktop product: template is not a regular file: ${name}`);
    return readFileSync(path, 'utf8');
}
function requirePrivateDirectory(path) {
    const stat = lstatSync(path);
    if (!stat.isDirectory() || (process.getuid !== undefined && stat.uid !== process.getuid())
        || (stat.mode & 0o777) !== 0o700) {
        throw new Error(`desktop product: workspace directory must be owned, unlinked and private: ${path}`);
    }
}
// Exactly the public policy pair and the one official index used by the existing preparer.
const WORKSPACE_RESOURCES = [
    { source: 'app/input/config/contracts/video-generation-policy.v1.json', target: 'config/contracts/video-generation-policy.v1.json', bytes: 3514, sha256: '6220cbbf4f901b573379e9e6a70758bee6a096830bab79da9fe02154d8b5f349' },
    { source: 'app/input/config/contracts/video-generation-policy.v1.lock.json', target: 'config/contracts/video-generation-policy.v1.lock.json', bytes: 362, sha256: 'c1a3782abcf8babad87e8a95be8e00aed756a79c98d03a069036d828aee51cf3' },
    { source: 'app/input/preset/skills/ark-seedance-video-generation/references/official-doc-index.json', target: '.dsh/skills/ark-seedance-video-generation/references/official-doc-index.json', bytes: 3509, sha256: '011ba1029a4291f03e5b5eef91be0ffe1b75d6a693e71184b5c1e367750ef323', retained: { bytes: 30299, sha256: 'cc568747fcc29d3bcb4c0cfd3742f264dab2259ea6b82c23592500aea586f956' } },
];
function sameDirectory(before, after) {
    return after.isDirectory() && !after.isSymbolicLink() && before.dev === after.dev
        && before.ino === after.ino && before.mode === after.mode && before.uid === after.uid;
}
/** Inspect each existing ancestor, without accepting a symlink or repairing modes. */
function directoryChain(path, privateRoot, allowMissing = false) {
    if (!isAbsolute(path) || resolve(path) !== path || path.includes('\0'))
        throw new Error('desktop product: invalid resource directory');
    const names = [path];
    while (dirname(names[0]) !== names[0])
        names.unshift(dirname(names[0]));
    const pins = [];
    for (const name of names) {
        let stat;
        try {
            stat = lstatSync(name);
        }
        catch (error) {
            if (allowMissing && error.code === 'ENOENT')
                return pins;
            throw error;
        }
        if (!stat.isDirectory() || stat.isSymbolicLink())
            throw new Error(`desktop product: linked or non-directory resource ancestor: ${name}`);
        if (privateRoot !== undefined && (name === privateRoot || name.startsWith(privateRoot + '/')))
            requirePrivateDirectory(name);
        pins.push({ path: name, stat });
    }
    if (realpathSync(path) !== path)
        throw new Error('desktop product: resource directory changed');
    return pins;
}
function unchangedDirectories(pins) {
    for (const pin of pins) {
        if (!sameDirectory(pin.stat, lstatSync(pin.path)) || realpathSync(pin.path) !== pin.path) {
            throw new Error(`desktop product: resource ancestor changed: ${pin.path}`);
        }
    }
}
function sameFile(before, after) {
    return after.isFile() && !after.isSymbolicLink() && before.dev === after.dev && before.ino === after.ino
        && before.mode === after.mode && before.uid === after.uid && before.nlink === after.nlink
        && before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;
}
function readResource(path, expected, owned, absent = false) {
    let before;
    try {
        before = lstatSync(path);
    }
    catch (error) {
        if (absent && error.code === 'ENOENT')
            return undefined;
        throw error;
    }
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size !== expected.bytes
        || (before.mode & 0o022) !== 0 || (owned && process.getuid !== undefined && before.uid !== process.getuid())) {
        throw new Error(`desktop product: unsafe workspace resource: ${path}`);
    }
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        if (!sameFile(before, fstatSync(fd)))
            throw new Error('desktop product: resource changed while opening');
        const bytes = Buffer.alloc(expected.bytes);
        let offset = 0;
        while (offset < bytes.length) {
            const count = readSync(fd, bytes, offset, bytes.length - offset, null);
            if (count === 0)
                throw new Error('desktop product: truncated workspace resource');
            offset += count;
        }
        if (readSync(fd, Buffer.alloc(1), 0, 1, null) !== 0 || !sameFile(before, fstatSync(fd))
            || !sameFile(before, lstatSync(path)) || createHash('sha256').update(bytes).digest('hex') !== expected.sha256) {
            throw new Error(`desktop product: workspace resource bytes changed: ${path}`);
        }
        return { bytes, stat: before };
    }
    finally {
        closeSync(fd);
    }
}
/** Only this fixed legacy mirror may remain for original v1 tasks. V6 reads signed bundle contracts. */
function readWorkspaceResource(path, resource, absent = false) {
    const retained = 'retained' in resource ? resource.retained : undefined;
    const size = lstatSync(path, { throwIfNoEntry: false })?.size;
    return readResource(path, retained !== undefined && size === retained.bytes ? retained : resource, true, absent);
}
/** Publish an absent file atomically; link never replaces a concurrently created destination. */
function publishResource(path, bytes, directories) {
    unchangedDirectories(directories);
    const temporary = join(dirname(path), `.${path.slice(path.lastIndexOf('/') + 1)}.${randomBytes(12).toString('hex')}.tmp`);
    let fd;
    let identity;
    const failures = [];
    try {
        fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        identity = fstatSync(fd);
        writeFileSync(fd, bytes);
        fsyncSync(fd);
        unchangedDirectories(directories);
        const current = lstatSync(temporary);
        if (!current.isFile() || current.dev !== identity.dev || current.ino !== identity.ino || current.nlink !== 1
            || current.size !== bytes.length || !sameFile(current, fstatSync(fd)))
            throw new Error('desktop product: temporary resource changed');
        linkSync(temporary, path);
    }
    catch (error) {
        failures.push(error);
    }
    if (fd !== undefined) {
        try {
            unchangedDirectories(directories);
            const current = lstatSync(temporary);
            if (identity === undefined || !current.isFile() || current.dev !== identity.dev || current.ino !== identity.ino) {
                throw new Error('desktop product: cannot safely remove temporary resource');
            }
            unlinkSync(temporary);
        }
        catch (error) {
            failures.push(error);
        }
        try {
            closeSync(fd);
        }
        catch (error) {
            failures.push(error);
        }
    }
    if (failures.length === 1)
        throw failures[0];
    if (failures.length > 1)
        throw new AggregateError(failures, 'desktop product: resource publication/cleanup failed; evidence retained');
}
/** Fixed resources only. The existing profile lock serializes cooperating launchers. */
function prepareWorkspaceResources(workspace, entryRoot) {
    const directories = directoryChain(workspace, workspace);
    const sources = WORKSPACE_RESOURCES.map(resource => {
        const path = join(entryRoot, resource.source);
        directories.push(...directoryChain(dirname(path)));
        return { resource, path, ...readResource(path, resource, false) };
    });
    // Preflight all targets, including every existing ancestor, before any target file is published.
    for (const { resource } of sources) {
        const path = join(workspace, resource.target);
        directories.push(...directoryChain(dirname(path), workspace, true));
        readWorkspaceResource(path, resource, true);
    }
    unchangedDirectories(directories);
    for (const { resource } of sources) {
        let current = workspace;
        for (const name of resource.target.split('/').slice(0, -1)) {
            current = join(current, name);
            unchangedDirectories(directories);
            try {
                mkdirSync(current, { mode: 0o700 });
            }
            catch (error) {
                if (error.code !== 'EEXIST')
                    throw error;
            }
            directories.push(...directoryChain(current, workspace));
        }
    }
    unchangedDirectories(directories);
    // Directory creation may race with a file appearing: preflight the complete set again.
    const existing = sources.map(({ resource }) => readWorkspaceResource(join(workspace, resource.target), resource, true));
    for (const [index, source] of sources.entries()) {
        unchangedDirectories(directories);
        for (const item of sources) {
            if (!sameFile(item.stat, lstatSync(item.path)))
                throw new Error('desktop product: packaged resource changed');
        }
        for (const [i, item] of existing.entries()) {
            if (item !== undefined && !sameFile(item.stat, lstatSync(join(workspace, sources[i].resource.target)))) {
                throw new Error('desktop product: existing workspace resource changed');
            }
        }
        const target = join(workspace, source.resource.target);
        if (existing[index] === undefined)
            publishResource(target, source.bytes, directories);
        const current = readWorkspaceResource(target, source.resource);
        if (existing[index] !== undefined && !sameFile(existing[index].stat, current.stat)) {
            throw new Error('desktop product: existing workspace resource changed');
        }
        unchangedDirectories(directories);
    }
    // ponytail: Node path APIs are not dirfd/openat. These checks detect ancestor changes;
    // owned 0700 directories and the profile lock constrain access, but a malicious same-UID
    // concurrent directory swap is not absolutely prevented. Native dirfd operations would
    // be required if that stronger threat model becomes a release requirement.
}
/** Host consumers require these roots and fixed public resources before mounting. */
function prepareWorkspace(workspace, entryRoot) {
    requirePrivateDirectory(workspace);
    const directories = directoryChain(workspace, workspace);
    prepareWorkspaceResources(workspace, entryRoot);
    unchangedDirectories(directories);
    for (const name of ['materials', 'media-output']) {
        const path = join(workspace, name);
        try {
            mkdirSync(path, { mode: 0o700 });
        }
        catch (error) {
            if (error.code !== 'EEXIST')
                throw error;
        }
        requirePrivateDirectory(path);
    }
}
/** Read packaged facts once during profile preparation, without granting capabilities or exposing private configuration. */
function productRuntimeContext(paths) {
    const facts = {
        productVersionSource: 'release-info.json.employee_version',
        runtimeSource: 'desktop-runtime.json',
    };
    try {
        const release = JSON.parse(readTemplate(paths.resourcesRoot, 'release-info.json'));
        facts.productVersion = record(release) && typeof release.employee_version === 'string'
            ? release.employee_version : 'NOT_RECORDED';
    }
    catch (_metadataError) {
        // Missing optional release metadata must not block unrelated capabilities.
        facts.productVersion = 'UNAVAILABLE';
    }
    try {
        const runtime = readDesktopRuntime(paths.entryRoot, true);
        facts.harnessVersion = runtime.release.version;
        if (runtime.execution === undefined)
            facts.execution = 'NOT_RECORDED';
        else {
            const execution = runtime.execution;
            facts.execution = {
                buildId: execution.buildId, sourceRevision: execution.sourceRevision,
                rulesRevision: execution.rulesRevision, skillSetSha256: execution.skillSetSha256,
                toolInterfaceVersions: execution.toolInterfaceVersions,
            };
        }
    }
    catch (_metadataError) {
        // Invalid optional metadata is reported; the owning tool still validates its own inputs.
        facts.execution = 'UNAVAILABLE';
    }
    return '当前桌面装配记录（产品版本来自 release-info.json；底座版本来自 desktop-runtime.json.release；规则和技能修订来自 execution）：\n'
        + JSON.stringify(facts) + '\n插件版本以对应插件 package.json 为来源，不能替代契约版本。toolInterfaceVersions 为空表示未记录，不表示工具不可用。'
        + '本次可调用能力和参数以实际请求附带的工具 schema 为准；ASR 等动作是否可用以当前受控检查或调用结果为准，装配记录不证明 READY、付费或发布授权。';
}
/** Rebind owned path declarations and the fixed persona's path instructions. */
function rebind(value, roots, runtimeManifest, runtimeContext) {
    if (typeof value === 'string') {
        for (const [from, to] of roots) {
            if (value === from || value.startsWith(`${from}/`))
                return to + value.slice(from.length);
        }
        return value;
    }
    if (Array.isArray(value))
        return value.map(item => rebind(item, roots, runtimeManifest, runtimeContext));
    if (record(value)) {
        const mapped = Object.fromEntries(Object.entries(value)
            .map(([key, item]) => [key, rebind(item, roots, runtimeManifest, runtimeContext)]));
        if (value.name === '@deepseek-ai/dsh-skill-filesystem') {
            if (mapped.config !== undefined && !record(mapped.config))
                throw new Error('desktop product: skill-filesystem config must be an object');
            mapped.config = { ...mapped.config, runtimeManifest };
        }
        // The adopted persona also names the skill, workspace and bundled media-tool
        // paths in prose. Rebind those exact source roots in that fixed template only.
        if (value.name === '@deepseek-ai/dsh-persona' && record(mapped.config) && typeof mapped.config.prefix === 'string') {
            for (const [from, to] of roots)
                mapped.config.prefix = mapped.config.prefix.replaceAll(from, to);
        }
        if (value.name === '@deepseek-ai/dsh-agent-preset' && record(mapped.config)
            && mapped.config.id === 'new-media' && Array.isArray(mapped.config.plugins)) {
            for (const plugin of mapped.config.plugins) {
                if (record(plugin) && plugin.name === '@deepseek-ai/dsh-persona' && record(plugin.config)) {
                    plugin.config.runtimeContext = runtimeContext;
                }
            }
        }
        return mapped;
    }
    return value;
}
/** Called under the existing profile lock before every Host start; never imports user state. */
export async function prepareDesktopProductProfile(profileDir, paths, localAcceptanceMode = 'normal') {
    if (localAcceptanceMode !== 'normal' && localAcceptanceMode !== 'strict-local')
        throw new Error('desktop product: invalid local acceptance mode');
    const dataRoot = dirname(paths.dshHome);
    for (const path of [profileDir, paths.resourcesRoot, paths.entryRoot, paths.dshHome, paths.workspaceRoot]) {
        if (!isAbsolute(path) || resolve(path) !== path || path.includes('\0'))
            throw new Error('desktop product: invalid runtime path');
    }
    if (profileDir !== join(paths.dshHome, 'profiles', 'desktop')
        || paths.workspaceRoot !== join(dataRoot, 'workspace')
        || paths.dshHome !== join(dataRoot, 'harness')
        || paths.entryRoot !== join(paths.resourcesRoot, 'baishang-entry')
        || !lstatSync(profileDir).isDirectory())
        throw new Error('desktop product: runtime roots do not match');
    const templates = join(paths.resourcesRoot, 'profile-templates');
    const source = JSON.parse(readTemplate(templates, 'profile-source-roots.json'));
    if (!record(source) || ['entryRoot', 'dataRoot', 'dshHome', 'workspaceRoot'].some(key => {
        const path = source[key];
        return typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path || path.includes('\0');
    }))
        throw new Error('desktop product: invalid template source roots');
    const roots = Object.entries({ entryRoot: paths.entryRoot, dataRoot, dshHome: paths.dshHome, workspaceRoot: paths.workspaceRoot })
        .map(([key, value]) => [source[key], value]).sort(([a], [b]) => b.length - a.length);
    const { fillProfilePlaceholders } = await import(__rewriteRelativeImportExtension(pathToFileURL(join(paths.entryRoot, 'app/agent-host/lib/profile-paths.mjs')).href));
    const product = fillProfilePlaceholders(load(readTemplate(templates, 'profile-cordis.patch.yml')), {
        appResources: paths.resourcesRoot, userData: dataRoot, workspace: paths.workspaceRoot,
        skillsRoot: join(paths.entryRoot, 'app/input/preset/skills'),
    }, { homeDir: homedir() });
    if (!Array.isArray(product))
        throw new Error('desktop product: product patch must be an array');
    if (localAcceptanceMode === 'strict-local') {
        // The adopted base has only agents: []. Loader replaces a config block, so
        // retain the last product override's other fields before clearing its agents.
        let agentLoopConfig = {};
        for (const patch of product) {
            if (!record(patch) || patch.id !== 'agent-loop' || patch.insert !== undefined
                || (patch.name !== undefined && patch.name !== '@deepseek-ai/dsh-agent-loop') || patch.config === undefined)
                continue;
            if (!record(patch.config))
                throw new Error('desktop product: agent-loop config must be an object');
            agentLoopConfig = patch.config;
        }
        product.push({ id: 'schedule', disabled: true }, { id: 'time-context', disabled: true }, { id: 'agent-loop', config: { ...agentLoopConfig, agents: [] } });
    }
    // Validate all inputs before creating any profile file. Existing plugin metadata and
    // user patches remain owned by the profile; the launcher overlay is product-owned.
    const manifest = readTemplate(templates, 'profile-package.json');
    const parsed = JSON.parse(manifest);
    if (!record(parsed) || !record(parsed.dsh) || !record(parsed.dsh.profile)
        || JSON.stringify(parsed.dsh.profile.bundles) !== JSON.stringify(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])) {
        throw new Error('desktop product: invalid product profile bundles');
    }
    const defaults = [
        ['package.json', manifest],
        ['cordis.yml', readTemplate(templates, 'profile-cordis.yml')],
        ['pnpm-workspace.yaml', readTemplate(templates, 'profile-pnpm-workspace.yaml')],
        ['cordis.patch.yml', '[]\n'],
    ];
    prepareWorkspace(paths.workspaceRoot, paths.entryRoot);
    for (const [name, contents] of defaults) {
        const path = join(profileDir, name);
        if (existsSync(path)) {
            if (!lstatSync(path).isFile())
                throw new Error(`desktop product: profile file is not regular: ${name}`);
        }
        else
            writeFileSync(path, contents, { mode: 0o600, flag: 'wx' });
    }
    await writeFileAtomic(join(profileDir, 'baishang-product.patch.yml'), dump(rebind(product, roots, join(paths.entryRoot, 'desktop-runtime.json'), productRuntimeContext(paths)), { noRefs: true, lineWidth: -1 }), { mode: 0o600, dirMode: 0o700 });
}
//# sourceMappingURL=product-profile.js.map