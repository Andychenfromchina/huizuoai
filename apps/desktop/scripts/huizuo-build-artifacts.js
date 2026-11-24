/** Verify the complete membership compiler outputs before the product adapter consumes them. */
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
const PROJECTS = ['packages/harness-membership', 'packages/dsh-horizon-membership-rc2'];
function record(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function pins(value, label) {
    if (!Array.isArray(value) || value.length === 0)
        throw new Error(`huizuo adapter: empty artifact inputs: ${label}`);
    const seen = new Set();
    return value.map(item => {
        if (!record(item) || typeof item.path !== 'string' || typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(item.sha256)
            || typeof item.bytes !== 'number' || !Number.isSafeInteger(item.bytes) || item.bytes < 0 || seen.has(item.path)) {
            throw new Error(`huizuo adapter: invalid artifact pin: ${label}`);
        }
        seen.add(item.path);
        return { path: item.path, bytes: item.bytes, sha256: item.sha256 };
    });
}
function hash(path) {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
}
function actualFiles(root, sourceRoot) {
    const result = [];
    const visit = (directory) => {
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
            const path = join(directory, entry.name);
            if (entry.isSymbolicLink())
                throw new Error(`huizuo adapter: membership dist contains a link: ${path}`);
            if (entry.isDirectory())
                visit(path);
            else if (entry.isFile()) {
                const stat = lstatSync(path);
                result.push({ path: relative(sourceRoot, path).split('/').join('/'), bytes: stat.size, sha256: hash(path) });
            }
        }
    };
    visit(root);
    return result.sort((left, right) => left.path.localeCompare(right.path));
}
/** Check the normal-build log, every TypeScript input, and exact dist files for both membership workspaces. */
export function verifyHuizuoBuildArtifacts(manifestPath, sourceRoot) {
    if (!isAbsolute(manifestPath) || resolve(manifestPath) !== manifestPath)
        throw new Error('huizuo adapter: artifact manifest path must be absolute');
    const bytes = readFileSync(manifestPath);
    const value = JSON.parse(bytes.toString('utf8'));
    if (!record(value) || value.schema !== 'huizuo-build-artifact-manifest.v2' || !record(value.build)
        || value.build.command !== 'pnpm run build' || typeof value.build.log !== 'string'
        || typeof value.build.logSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(value.build.logSha256)
        || !record(value.membershipProjects) || !Array.isArray(value.entries)) {
        throw new Error('huizuo adapter: invalid build artifact manifest');
    }
    const logPath = isAbsolute(value.build.log) ? value.build.log : resolve(sourceRoot, '../..', value.build.log);
    const log = readFileSync(logPath);
    if (hash(logPath) !== value.build.logSha256 || !log.toString('utf8').includes('PASS membership-dist')
        || !log.toString('utf8').includes('passed, 0 failed'))
        throw new Error('huizuo adapter: membership normal-build evidence differs');
    if (JSON.stringify(Object.keys(value.membershipProjects).sort()) !== JSON.stringify([...PROJECTS].sort())) {
        throw new Error('huizuo adapter: membership project set differs');
    }
    const entries = value.entries.map(entry => {
        if (!record(entry) || typeof entry.path !== 'string')
            throw new Error('huizuo adapter: invalid artifact entry');
        return entry.path;
    });
    for (const project of PROJECTS) {
        const entry = value.membershipProjects[project];
        if (!record(entry))
            throw new Error(`huizuo adapter: membership project missing: ${project}`);
        const inputs = pins(entry.sourceInputs, `${project}/src`);
        const outputs = pins(entry.outputs, `${project}/dist`);
        for (const input of inputs) {
            if (!input.path.startsWith(`${project}/src/`) || !input.path.endsWith('.ts')) {
                if (![`${project}/tsconfig.json`, `${project}/package.json`].includes(input.path))
                    throw new Error(`huizuo adapter: unexpected compiler input: ${input.path}`);
            }
            const path = join(sourceRoot, input.path);
            if (!lstatSync(path).isFile() || lstatSync(path).size !== input.bytes || hash(path) !== input.sha256) {
                throw new Error(`huizuo adapter: membership TypeScript input differs: ${input.path}`);
            }
        }
        if (!inputs.some(input => input.path.endsWith('/index.ts')))
            throw new Error(`huizuo adapter: membership compiler entry missing: ${project}`);
        const expected = JSON.stringify(outputs);
        const actual = JSON.stringify(actualFiles(join(sourceRoot, project, 'dist'), sourceRoot));
        if (expected !== actual)
            throw new Error(`huizuo adapter: membership dist set or bytes differ: ${project}`);
        const listed = entries.filter(path => path.startsWith(`${project}/dist/`));
        if (JSON.stringify(listed) !== JSON.stringify(outputs.map(output => output.path))) {
            throw new Error(`huizuo adapter: membership artifact manifest collection differs: ${project}`);
        }
    }
    return { path: manifestPath, sha256: createHash('sha256').update(bytes).digest('hex'), fileSet: new Set(entries) };
}
//# sourceMappingURL=huizuo-build-artifacts.js.map