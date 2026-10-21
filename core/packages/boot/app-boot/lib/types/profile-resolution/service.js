/** Package metadata resolved through one runtime interception. */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Service } from '@deepseek-ai/cordis';
import { barePackageName, installRuntimeInterception, registerWorkerResolution, } from "./resolver.js";
import { readPluginMeta } from "../package-meta.js";
function readPackage(dir, fallbackName) {
    const manifestPath = join(dir, 'package.json');
    if (!existsSync(manifestPath))
        return undefined;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const name = manifest.name;
    const version = manifest.version;
    return {
        name: typeof name === 'string' ? name : fallbackName,
        version: typeof version === 'string' ? version : undefined,
        dir,
        manifestPath,
        manifest,
    };
}
const resolutionObserver = Symbol('startup resolution observer');
/**
 * Observe actual ESM resolutions during one startup audit without performing additional resolution.
 * @param packages - the runtime package service prepared for this boot.
 * @param observe - diagnostic collector; module imports remain independent of its failures.
 * @returns a disposer ending observation without uninstalling runtime routing.
 */
export function observePluginResolutions(packages, observe) {
    const observer = packages[resolutionObserver];
    observer.current = observe;
    return () => {
        if (observer.current === observe)
            observer.current = undefined;
    };
}
/** Package lookup shared by metadata consumers in one profile process. */
export class PluginPackages extends Service {
    [resolutionObserver] = { current: undefined };
    packages = new Map();
    interception;
    disposeWorkerResolution;
    constructor(ctx, config = {}) {
        super(ctx, 'pluginPackages');
        if (config.resolution === undefined)
            return;
        const interception = installRuntimeInterception(config.resolution, (specifier, parentURL, url) => {
            this[resolutionObserver].current?.(specifier, parentURL, url);
        });
        this.disposeWorkerResolution = registerWorkerResolution(config.resolution);
        this.interception = interception;
        ctx.effect(() => () => {
            this.disposeWorkerResolution?.();
            interception.dispose();
        }, 'profile package resolution');
    }
    /**
     * Publish a complete successor generation for this process and subsequently created Workers.
     * Linked roots may be removed without unloading modules or clearing Node caches.
     * @param successor - fully constructed generation accepted by {@link RuntimeInterception.replace}.
     */
    replace(successor) {
        if (this.interception === undefined)
            throw new Error('plugin-packages: runtime resolution is not installed');
        this.interception.replace(successor);
        this.packages = new Map();
        this.disposeWorkerResolution?.();
        this.disposeWorkerResolution = registerWorkerResolution(successor);
    }
    /**
     * Locate the package named by a specifier without requiring a package export.
     * @param specifier - module specifier whose package owns the requested module.
     * @param parentURL - URL whose Node lookup order applies.
     * @returns the parsed package, or undefined when no package owns the request.
     */
    packageOf(specifier, parentURL) {
        const name = barePackageName(specifier);
        if (name === undefined)
            return undefined;
        const dir = this.interception === undefined
            ? packageDirFromParent(name, parentURL)
            : this.interception.packageDir(name, parentURL);
        if (dir === undefined)
            return undefined;
        const key = JSON.stringify({ dir, name });
        if (!this.packages.has(key))
            this.packages.set(key, readPackage(dir, name));
        return this.packages.get(key);
    }
    /**
     * Read display metadata without loading or activating the target plugin.
     * @param specifier - configured package module, including package subpaths.
     * @param parentURL - owning Loader tree's resolution base.
     * @returns local display metadata or its diagnostic; undefined for non-package requests or absent metadata.
     */
    metaOf(specifier, parentURL) {
        return readPluginMeta(specifier, parentURL);
    }
}
function packageDirFromParent(name, parentURL) {
    for (const searchPath of createRequire(parentURL).resolve.paths(name)) {
        const candidate = join(searchPath, name);
        if (existsSync(join(candidate, 'package.json')))
            return candidate;
    }
    return undefined;
}
//# sourceMappingURL=service.js.map