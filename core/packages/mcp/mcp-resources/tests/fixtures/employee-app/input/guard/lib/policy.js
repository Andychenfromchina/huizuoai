import { realpathSync, statSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';

export const LOCAL_EXEC = 'baishang_local_exec';
export const MAINTENANCE_REQUIRED = 'EMPLOYEE_EXTERNAL_MAINTENANCE_REQUIRED';
import { activeOutputsFor, completedOutputs } from './host-runs.js';
export { FINISHED_RUN } from './host-runs.js';
// Closed capability list: new executable plugins require an explicit code review.
// This list grants no publishing/payment authority; those tools retain their own gates.
export const BUSINESS_TOOLS = new Set([
  LOCAL_EXEC, 'baishang_maintenance_handoff',
  'read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch',
  'skill', 'ask_user_question', 'todo_write', 'get_goal', 'create_goal', 'update_goal',
  'exit_plan_mode',
  'research_agent', 'fact_check_agent', 'platform_copy_agent',
  'reference_analysis_agent', 'prompt_director_agent', 'av_qc_agent',
  'local_materials_memory', 'delivery_result', 'architecture_audit',
  'baishang_media_prepare', 'baishang_media_export',
  'baishang_reference_media_wrapper', 'baishang_prompt_director_wrapper', 'baishang_av_qc_wrapper',
  'platform_publish_direct', 'platform_publish_resume_compose', 'platform_publish_status_read',
  'platform_publish_reconcile_deleted_draft', 'platform_creator_read',
  'platform_creator_login_checkpoint_resume', 'platform_account_identity_read',
  'ark_generation_prepare', 'ark_generation_character_status', 'ark_generation_rights_confirm',
  'ark_generation_paid_authorize', 'ark_generation_execute', 'ark_generation_complete',
]);

export function guardReason(exec, policy, mcpGranted = false) {
  if (BUSINESS_TOOLS.has(exec?.name) || mcpGranted === true) return undefined;
  return `${MAINTENANCE_REQUIRED}: 通用执行/写入/后台进程/未知工具在业务员工中不可用。` +
    '本地素材处理使用 baishang_local_exec；软件补丁、安装及 Host 重启交外部维护。' +
    '不换工具绕过、不重放结果未知的上传或提交。';
}

export function within(root, path) {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('../') && rel !== '..' && !isAbsolute(rel));
}

function canonicalDirectory(value) {
  if (typeof value !== 'string' || !isAbsolute(value) || /[\0\r\n]/u.test(value)) {
    throw Error('EMPLOYEE_GUARD_ABSOLUTE_DIRECTORY_REQUIRED');
  }
  const path = realpathSync(value);
  if (!statSync(path).isDirectory()) throw Error('EMPLOYEE_GUARD_DIRECTORY_REQUIRED');
  return path;
}

// The installed App keeps one generated read fixture under its version data root.
// This narrow mode grants that file only; it never prepares local execution.
export function readOnlyCheckPolicy(config, userHome = homedir()) {
  if (!config || Object.keys(config).sort().join(',') !== 'readOnlyExactFile,workspaceRoot') throw Error('EMPLOYEE_READ_CHECK_CONFIG_REQUIRED');
  const workspace = canonicalDirectory(config.workspaceRoot);
  const base = join(realpathSync(userHome), 'Library/Application Support/BaishangAI');
  const parts = relative(base, workspace).split('/');
  if (config.workspaceRoot !== workspace || parts.length !== 2 || parts[1] !== 'workspace' ||
      !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(parts[0])) throw Error('EMPLOYEE_READ_CHECK_WORKSPACE_REQUIRED');
  const path = join(workspace, 'internal-beta-check.txt');
  if (config.readOnlyExactFile !== path || realpathSync(path) !== path ||
      !lstatSync(path).isFile()) throw Error('EMPLOYEE_READ_CHECK_FILE_REQUIRED');
  assertNoHardlinks(path);
  return Object.freeze({ workspace, roots: Object.freeze([]), readPaths: Object.freeze([path]),
    outputRoot: null, activeOutputs: new Set(), protectedPaths: Object.freeze([]) });
}

export function localPolicy(config, userHomeInput = homedir()) {
  if (!Array.isArray(config?.writableRoots) || config.writableRoots.length === 0) {
    throw Error('EMPLOYEE_GUARD_WRITABLE_ROOTS_REQUIRED');
  }
  const workspace = canonicalDirectory(config.workspaceRoot);
  const userHome = realpathSync(userHomeInput);
  // Only the version-owned desktop media subtree may live under Library.
  // The worker still reads an explicit allowlist and writes its fresh run directory.
  let appDataRoot = null;
  if (config.appDataRoot !== undefined) {
    const base = join(userHome, 'Library/Application Support/BaishangAI');
    appDataRoot = canonicalDirectory(config.appDataRoot);
    const version = relative(base, appDataRoot);
    // Electron selects this fixed userData before startup; accept only its product namespace.
    const electronRoot = join(userHome, 'Library/Application Support/BaishangAI/official-electron/profile-v1/baishang-electron-v1');
    if (config.appDataRoot !== appDataRoot || (appDataRoot !== electronRoot
      && version !== 'rc2-477b4f420553' && !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(version))
      || workspace !== join(appDataRoot, 'workspace')) throw Error('EMPLOYEE_APP_DATA_ROOT_REQUIRED');
  }
  const protectedPaths = [
    join(userHome, '.dsh'), join(userHome, '.local'), join(userHome, '.codex'),
    ...(!appDataRoot ? [join(userHome, 'Library')] : []), join(userHome, '.ssh'), join(userHome, '.config'),
    ...['.git', '.dsh', 'AGENTS.md', 'config', 'extensions', 'scripts', 'node_modules',
      'reports', 'workstreams', 'output', 'package.json', 'package-lock.json'].map(p => join(workspace, p)),
  ].flatMap(p => {
    try { return [p, realpathSync(p)]; } catch (error) {
      if (error.code === 'ENOENT') return [p];
      throw error;
    }
  });
  const roots = [...new Set(config.writableRoots.map(canonicalDirectory))];
  for (const root of roots) {
    if (appDataRoot && root !== join(workspace, 'materials')) throw Error('EMPLOYEE_APP_MATERIAL_ROOT_REQUIRED');
    // A material root must be an existing dedicated directory, not a machine/home/repo root.
    if (root === '/' || within(root, workspace) || within(root, userHome)
      || !within(userHome, root)
      || protectedPaths.some(p => within(root, p) || within(p, root))) {
      throw Error('EMPLOYEE_GUARD_UNSAFE_WRITABLE_ROOT');
    }
  }
  // Existing material roots are inputs only. The Host owns this private parent;
  // each execution receives a newly created child, never a scanned/reused output.
  const outputRoot = canonicalDirectory(config.outputRoot);
  if (appDataRoot && outputRoot !== join(workspace, 'media-output')) throw Error('EMPLOYEE_APP_OUTPUT_ROOT_REQUIRED');
  const outputInfo = statSync(outputRoot);
  if (outputInfo.uid !== process.getuid() || (outputInfo.mode & 0o077) !== 0 ||
      !within(userHome, outputRoot) || within(outputRoot, workspace) ||
      roots.some(root => within(root, outputRoot) || within(outputRoot, root)) ||
      protectedPaths.some(path => within(path, outputRoot) || within(outputRoot, path))) {
    throw Error('EMPLOYEE_GUARD_UNSAFE_OUTPUT_PARENT');
  }
  // Daily App reuse preserves earlier runs; mkdtemp still creates a fresh exclusive output per call.
  if (!appDataRoot && readdirSync(outputRoot).length !== 0) throw Error('EMPLOYEE_GUARD_OUTPUT_PARENT_NOT_FRESH');
  if (!Array.isArray(config.readOnlyPaths)) throw Error('EMPLOYEE_GUARD_READ_PATHS_REQUIRED');
  const forbiddenReads = ['.dsh', '.codex', '.ssh', '.config', '.aws', '.azure', '.gnupg', '.agents', 'Library'].map(p => join(userHome, p));
  const skillRoot = join(workspace, '.dsh', 'skills');
  const publicConfig = ['governance.yaml', 'trusted-artifact-roots.json'].map(p => join(workspace, 'config', p));
  const readPaths = [...new Set(config.readOnlyPaths.map(value => {
    if (typeof value !== 'string' || !isAbsolute(value) || /[\0\r\n]/u.test(value)) throw Error('EMPLOYEE_GUARD_UNSAFE_READ_PATH');
    const path = realpathSync(value);
    if (within(path, workspace) || within(path, userHome) || within(path, outputRoot) || within(outputRoot, path) ||
        forbiddenReads.some(root => within(root, path) || within(path, root)) ||
        (within(join(workspace, '.dsh'), path) && !within(skillRoot, path)) ||
        (within(join(workspace, 'config'), path) && !publicConfig.includes(path)) ||
        (within(join(userHome, '.local'), path) && !statSync(path).isFile())) {
      throw Error('EMPLOYEE_GUARD_UNSAFE_READ_PATH');
    }
    return path;
  }))];
  // Opt-in installed CPU ASR runtime: fixed package contents, not user Library access.
  if (config.localAsrRuntime !== undefined && config.localAsrRuntime !== true)
    throw Error('EMPLOYEE_ASR_RUNTIME_CONFIG_INVALID');
  const readDirectoryLiterals = [], asrReadPaths = [];
  if (config.localAsrRuntime === true) {
    if (!appDataRoot) throw Error('EMPLOYEE_ASR_APP_RUNTIME_REQUIRED');
    const site = join(userHome, 'Library/Python/3.9/lib/python/site-packages');
    const names = ['whisper', 'numpy', 'torch', 'torchgen', 'numba', 'llvmlite',
      'scipy', 'tiktoken', 'tiktoken_ext', 'tqdm', 'yaml', 'typing_extensions.py',
      'regex', 'more_itertools'];
    for (const path of [site, ...names.map(name => join(site, name)), join(userHome, '.cache/whisper/small.pt')]) {
      const info = lstatSync(path);
      if (realpathSync(path) !== path || info.isSymbolicLink() ||
          (!info.isFile() && !info.isDirectory())) throw Error('EMPLOYEE_ASR_RUNTIME_PATH_INVALID');
      if (path === site) readDirectoryLiterals.push(path);
      else asrReadPaths.push(path);
    }
    readPaths.push(...asrReadPaths);
  }
  // This role selects existing read grants; it grants no new filesystem access.
  const materialInput = config.materialReadPaths === undefined ? [] : config.materialReadPaths;
  if (!Array.isArray(materialInput) || new Set(materialInput).size !== materialInput.length)
    throw Error('EMPLOYEE_GUARD_MATERIAL_READ_PATHS_INVALID');
  const materialReadPaths = materialInput.map(value => {
    if (typeof value !== 'string' || !isAbsolute(value) || value !== resolve(value)
        || /[\0\r\n]/u.test(value) || realpathSync(value) !== value || !readPaths.includes(value) || asrReadPaths.includes(value))
      throw Error('EMPLOYEE_GUARD_MATERIAL_READ_PATHS_INVALID');
    const info = lstatSync(value);
    if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())
        || (info.isFile() && info.nlink !== 1)
        || within(value, outputRoot) || within(outputRoot, value)
        || protectedPaths.some(path => within(path, value) || within(value, path)))
      throw Error('EMPLOYEE_GUARD_MATERIAL_READ_PATHS_INVALID');
    return value;
  });
  for (const path of [...roots, ...readPaths]) assertNoHardlinks(path);
  return Object.freeze({ workspace, roots: Object.freeze(roots), readPaths: Object.freeze(readPaths), readDirectoryLiterals: Object.freeze(readDirectoryLiterals), materialReadPaths: Object.freeze(materialReadPaths), outputRoot, activeOutputs: activeOutputsFor(outputRoot), protectedPaths: Object.freeze(protectedPaths) });
}

// Host-selected inputs must be stable while the worker runs. Metadata-only checks
// reject pre-existing inode aliases; they do not protect against an unsandboxed
// same-UID actor racing the Host or intentionally placing secrets in approved input.
function assertNoHardlinks(path) {
  const info = lstatSync(path);
  if (info.isSymbolicLink()) return; // Canonical Seatbelt checks deny targets outside the allowed roots.
  if (info.isFile() && info.nlink !== 1) throw Error('EMPLOYEE_GUARD_INPUT_HARDLINK');
  if (info.isDirectory()) for (const entry of readdirSync(path)) assertNoHardlinks(join(path, entry));
}
const sbpl = value => JSON.stringify(value);
export function seatbeltProfile(policy, tempRoot) {
  // Reuse completed local stages as read-only inputs, never active worker trees.
  const previousOutputs = completedOutputs(policy).filter(path => path !== tempRoot);
  for (const path of previousOutputs) {
    if (!lstatSync(path).isDirectory() || realpathSync(path) !== path) throw Error('EMPLOYEE_GUARD_OUTPUT_ROOT_DRIFT');
    assertNoHardlinks(path);
  }
  return [
    '(version 1)', '(allow default)', '(deny file-read*)', '(deny file-write*)',
    // OS executables/libraries only; no /etc, /private/var or user-wide grant.
    ...['/bin', '/usr/bin', '/usr/lib', '/System/Library'].map(p => `(allow file-read* (subpath ${sbpl(p)}))`),
    ...['/', '/dev/null', '/dev/random', '/dev/urandom'].map(p => `(allow file-read* (literal ${sbpl(p)}))`),
    ...[...policy.roots, ...policy.readPaths].map(p => `(allow file-read* (${statSync(p).isDirectory() ? 'subpath' : 'literal'} ${sbpl(p)}))`),
    // Python's standard FileFinder lists only the search directory. Descendant
    // content remains denied unless it belongs to a package explicitly above.
    ...(policy.readDirectoryLiterals ?? []).map(p => `(allow file-read* (literal ${sbpl(p)}))`),
    ...previousOutputs.map(p => `(allow file-read* (subpath ${sbpl(p)}))`),
    `(allow file-read* (subpath ${sbpl(tempRoot)}))`,
    // getcwd requires reading the workspace directory itself; descendants are not granted.
    `(allow file-read* (literal ${sbpl(policy.workspace)}))`,
    '(allow file-write* (literal "/dev/null"))',
    `(allow file-write* (subpath ${sbpl(tempRoot)}))`,
    ...policy.protectedPaths.map(p => `(deny file-write* (subpath ${sbpl(p)}))`),
    // No process control outside this execution tree, including indirect Node/Python signals.
    '(deny signal)', '(allow signal (target self))', '(allow signal (target children))',
    // Local media execution is not a second browser/API/service-manager capability.
    '(deny network*)', '(deny mach-lookup)', '(deny ipc-posix*)',
    // posix_spawn attributes can detach without invoking setsid/setpgid.
    '(deny syscall-unix (syscall-number SYS_setsid SYS_setpgid SYS_posix_spawn SYS_link SYS_linkat))',
  ].join('\n');
}

export function commandDirectory(policy, value) {
  if (typeof value !== 'string' || value.length === 0) throw Error('EMPLOYEE_GUARD_WORKDIR_REQUIRED');
  const path = canonicalDirectory(resolve(policy.workspace, value));
  if (!within(policy.workspace, path) && !policy.roots.some(root => within(root, path))) throw Error('EMPLOYEE_GUARD_WORKDIR_OUTSIDE_MATERIALS');
  // Re-resolve roots every call; an operator changing them requires reconfiguration, not a silent grant.
  if (policy.roots.some(root => realpathSync(root) !== root)) throw Error('EMPLOYEE_GUARD_ROOT_DRIFT');
  if (realpathSync(policy.outputRoot) !== policy.outputRoot) throw Error('EMPLOYEE_GUARD_ROOT_DRIFT');
  for (const root of [...policy.roots, ...policy.readPaths]) {
    if (realpathSync(root) !== root) throw Error('EMPLOYEE_GUARD_ROOT_DRIFT');
    assertNoHardlinks(root);
  }
  return path;
}

// Native text-file mode: reuse the employee guard without creating a local executor.
export function workspaceFilePolicy(config) {
  if (Object.keys(config).some(key => !['workspaceFilesOnly', 'workspaceRoot', 'businessTools', 'localExecution', 'mcpTools'].includes(key)) || config.workspaceFilesOnly !== true) throw Error('EMPLOYEE_WORKSPACE_FILE_CONFIG_REQUIRED');
  const businessTools = config.businessTools ?? [];
  if (!Array.isArray(businessTools) || businessTools.some(name => !BUSINESS_TOOLS.has(name)) || new Set(businessTools).size !== businessTools.length) throw Error('EMPLOYEE_BUSINESS_TOOLS_REQUIRED');
  const workspace = canonicalDirectory(config.workspaceRoot);
  if (workspace !== config.workspaceRoot || workspace === '/' || workspace === realpathSync(homedir())) throw Error('EMPLOYEE_WORKSPACE_FILE_ROOT_REQUIRED');
  return Object.freeze({workspace, businessTools: new Set(businessTools), media: config.localExecution !== undefined});
}
const WORKSPACE_BROWSER_TOOLS = new Set([
  'browser_snapshot', 'browser_click', 'browser_type', 'browser_press', 'browser_scroll',
  'browser_navigate', 'browser_open_tab', 'browser_list_tabs', 'browser_follow_tab',
  'browser_close_tab', 'browser_back', 'browser_forward', 'browser_reload', 'browser_get_text', 'browser_wait',
]);
const WORKSPACE_PROTECTED_NAMES = new Set(['agents.md', 'config', 'extensions', 'scripts', 'node_modules', 'reports', 'workstreams', 'output', 'package.json', 'package-lock.json']);
// Employee write/edit paths remain confined; reads use native file tools.
function workspaceParts(policy, value) {
  if (!policy || typeof value !== 'string' || !isAbsolute(value) || value !== resolve(value) || /[\0\r\n]/u.test(value)) throw Error('EMPLOYEE_READ_PATH_INVALID');
  if (!within(policy.workspace, value) || value === policy.workspace) throw Error('EMPLOYEE_READ_UNAUTHORIZED');
  const parts = relative(policy.workspace, value).split('/');
  if (parts.some(part => part.startsWith('.') || WORKSPACE_PROTECTED_NAMES.has(part.toLowerCase()))) throw Error('EMPLOYEE_READ_UNAUTHORIZED');
  if (realpathSync(policy.workspace) !== policy.workspace) throw Error('EMPLOYEE_READ_ALIAS_REFUSED');
  return parts;
}

export function workspaceFileGuardReason(exec, policy, mcpGranted = false) {
  if (WORKSPACE_BROWSER_TOOLS.has(exec?.name)) return undefined;
  if (mcpGranted === true) return undefined;
  if (policy?.businessTools.has(exec?.name) && !['read', 'write', 'edit', 'read_image', 'glob', 'grep'].includes(exec?.name)) return undefined;
  if (!['read', 'write', 'edit'].includes(exec?.name)) return `${MAINTENANCE_REQUIRED}: 本员工仅开放文本文件工具和现有浏览器工具，不提供图片读取、Shell、进程或维护工具。`;
  try {
    const value = exec.arguments?.file_path;
    const parts = workspaceParts(policy, value);
    if (policy.media && ['write', 'edit'].includes(exec.name) && ['materials', 'media-output', 'approved'].includes(parts[0].toLowerCase())) throw Error();
    let current = policy.workspace;
    for (const [index, part] of parts.entries()) {
      current = join(current, part);
      let info;
      try { info = lstatSync(current); } catch (error) {
        if (error.code !== 'ENOENT' || exec.name !== 'write') throw error;
        // Every remaining component was already checked; native FS performs the atomic write.
        return undefined;
      }
      if (info.isSymbolicLink()) throw Error();
      if (index < parts.length - 1 ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) throw Error();
    }
    return undefined;
  } catch { return 'EMPLOYEE_WORKSPACE_FILE_SCOPE_REQUIRED: 使用内测工作目录内的规范绝对文本文件路径；不能读取凭据、修改运行文件或通过链接绕过。'; }
}
