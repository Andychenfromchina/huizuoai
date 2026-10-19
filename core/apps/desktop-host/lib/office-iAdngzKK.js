import { t as runtimeArchivePath } from "./index.js";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";
import * as officeSkills from "@deepseek-ai/dsh-skill-office";
import * as workspaceDependencies from "@deepseek-ai/dsh-tool-workspace-dependencies";
//#region ../../../../candidate/core/apps/desktop-host/lib/types/office.js
/** Desktop Office skills and bundled authoring dependencies. */
/** Loader identity for the application-owned Office composition. */
const name = "desktop-office";
/**
* Enable offline Office authoring and structural checks in the Desktop profile.
* @param ctx - Profile scope; child plugins declare their own service requirements.
* @param config - Bundled payload source and Harness-home installation root.
*/
async function apply(ctx, config) {
	await ctx.plugin(workspaceDependencies, config);
	const archive = runtimeArchivePath(config.runtimeDir) === void 0 ? void 0 : dirname(realpathSync(config.runtimeDir));
	const manifest = fileURLToPath(import.meta.resolve("@deepseek-ai/libreoffice-kit/package.json"));
	const packageRoot = dirname(archive === void 0 ? manifest : join(`${archive}.unpacked`, relative(archive, manifest)));
	await ctx.plugin(officeSkills, {
		assetRoot: join(dirname(config.source), "office-skills"),
		node: join(config.source, "dependencies", "node", "bin", process.platform === "win32" ? "node.exe" : "node"),
		cli: join(packageRoot, "lib", "cli.js")
	});
}
//#endregion
export { apply, name };
