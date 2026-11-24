import { realpathSync, statSync, lstatSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, dirname, parse } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LOCAL_EXEC = 'baishang_local_exec';
export const MAINTENANCE_REQUIRED = 'EMPLOYEE_EXTERNAL_MAINTENANCE_REQUIRED';
import { activeOutputsFor, isHostRunPath } from './host-runs.js';
export { FINISHED_RUN } from './host-runs.js';
// Closed capability list: new executable plugins require an explicit code review.
// This list grants no publishing/payment authority; those tools retain their own gates.
export const BUSINESS_TOOLS = new Set([
  LOCAL_EXEC, 'baishang_maintenance_handoff',
  'read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch',
  'skill', 'ask_user_question', 'todo_write', 'get_goal', 'create_goal', 'update_goal',
  'exit_plan_mode',
  'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit',
  'research_agent', 'fact_check_agent', 'platform_copy_agent',
  'reference_analysis_agent', 'prompt_director_agent', 'av_qc_agent',
  'local_materials_memory', 'delivery_result', 'architecture_audit',
  'video_settings', 'video_settings_render', 'video_cards',
  'baishang_media_prepare', 'baishang_media_export',
  'baishang_reference_media_wrapper', 'baishang_prompt_director_wrapper', 'baishang_av_qc_wrapper',
  'platform_publish_direct', 'platform_publish_resume_compose', 'platform_publish_status_read',
  'platform_publish_reconcile_deleted_draft', 'platform_creator_read',
  'platform_creator_login_checkpoint_resume', 'platform_account_identity_read',
  'ark_generation_prepare', 'ark_generation_character_status', 'ark_generation_status',
  'ark_generation_execute', 'ark_generation_complete',
  // AG-01 (chat C, phase 3): Host pipelines in agent-host; they call the step tools above as sub-calls.
  'produce_video', 'seedance_generate', 'publish', 'task_status', 'employee_artifact', 'media_evidence',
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
  const workspace = canonicalDirectory(config.workspaceRoot);
  const userHome = realpathSync(userHomeInput);
  // Trusted App configuration identifies private state; ordinary media paths are not confined to it.
  const protection = fileProtection(config, workspace, userHome);
  const protectedPaths = protection.writeProtectedPaths;
  const outputRoot = canonicalDirectory(config.outputRoot);
  assertUserPath({ workspace, ...protection }, outputRoot, { write: true, directory: true, recursive: false });
  // Legacy input-root/read-runtime fields remain compatible but grant no access
  // and cannot disable execution when a default collection directory moves.
  return Object.freeze({ workspace, outputRoot, activeOutputs: activeOutputsFor(outputRoot),
    ...protection, protectedPaths: Object.freeze(protectedPaths) });
}

// The separate legacy exact-file self-check keeps its original fixture validation.
function assertNoHardlinks(path) {
  const info = lstatSync(path);
  if (info.isSymbolicLink()) return;
  if (info.isFile() && info.nlink !== 1) throw Error('EMPLOYEE_GUARD_INPUT_HARDLINK');
  if (info.isDirectory()) for (const entry of readdirSync(path)) assertNoHardlinks(join(path, entry));
}
export function commandDirectory(policy, value) {
  if (typeof value !== 'string' || value.length === 0) throw Error('EMPLOYEE_GUARD_WORKDIR_REQUIRED');
  const path = canonicalDirectory(resolve(policy.workspace, value));
  assertUserPath(policy, path, { directory: true, recursive: false });
  if (realpathSync(policy.outputRoot) !== policy.outputRoot) throw Error('EMPLOYEE_GUARD_ROOT_DRIFT');
  return path;
}

// Native text-file mode: reuse the employee guard without creating a local executor.
export function workspaceFilePolicy(config) {
  if (Object.keys(config).some(key => !['workspaceFilesOnly', 'workspaceRoot', 'businessTools', 'localExecution', 'mcpTools'].includes(key)) || config.workspaceFilesOnly !== true) throw Error('EMPLOYEE_WORKSPACE_FILE_CONFIG_REQUIRED');
  const businessTools = config.businessTools ?? [];
  if (!Array.isArray(businessTools) || businessTools.some(name => !BUSINESS_TOOLS.has(name)) || new Set(businessTools).size !== businessTools.length) throw Error('EMPLOYEE_BUSINESS_TOOLS_REQUIRED');
  const workspace = canonicalDirectory(config.workspaceRoot);
  return Object.freeze({workspace, businessTools: new Set(businessTools), ...fileProtection(config.localExecution ?? {}, workspace)});
}
const WORKSPACE_BROWSER_TOOLS = new Set([
  'browser_snapshot', 'browser_click', 'browser_type', 'browser_press', 'browser_scroll',
  'browser_navigate', 'browser_open_tab', 'browser_list_tabs', 'browser_follow_tab',
  'browser_close_tab', 'browser_back', 'browser_forward', 'browser_reload', 'browser_get_text', 'browser_wait',
]);
// These are concrete Host/credential roots, never arbitrary matching directory names.
export function fileProtection(config, workspace, userHome = homedir()) {
  const configured = {};
  for (const key of ['readProtectedPaths', 'readOnlyPaths']) {
    const paths = config[key] === undefined ? [] : config[key];
    if (!Array.isArray(paths) || paths.some(value => typeof value !== 'string' || !isAbsolute(value) || value !== resolve(value) || /[\0\r\n]/u.test(value))) throw Error('EMPLOYEE_PROTECTED_PATH_INVALID');
    configured[key] = paths;
  }
  const internalDataRoot = join(userHome, 'Library/Application Support/BaishangAI');
  const readProtectedPaths = ['.dsh', '.codex', '.ssh', '.config', '.local', '.secrets',
    'Library/Keychains', 'Library/Cookies', 'Library/Application Support/Google/Chrome',
    'Library/Application Support/Microsoft Edge', 'Library/Safari',
    join(internalDataRoot, 'membership-os-store-v1'),
    join(internalDataRoot, 'official-electron/profile-v1/baishang-electron-v1/harness/profiles'),
    join(internalDataRoot, 'official-electron/profile-v1/baishang-electron-v1/harness/baishang-ai/members'),
    join(internalDataRoot, 'official-electron/profile-v1/baishang-electron-v1/harness/baishang-ai/horizon-membership'),
    join(internalDataRoot, 'official-electron/profile-v1/baishang-electron-v1/harness/baishang-ai/video-providers.json'),
  ].map(p => p.startsWith(userHome) ? p : join(userHome, p));
  readProtectedPaths.push(...configured.readProtectedPaths);
  const runtime = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
  const appDataRoot = config.appDataRoot;
  if (appDataRoot !== undefined && (typeof appDataRoot !== 'string' || !isAbsolute(appDataRoot) || appDataRoot !== resolve(appDataRoot))) throw Error('EMPLOYEE_PROTECTED_PATH_INVALID');
  const writeProtectedPaths = [...readProtectedPaths, runtime,
    ...['.git', '.dsh'].map(p => join(workspace, p)), ...configured.readOnlyPaths];
  return {appDataRoot, internalDataRoot, readProtectedPaths: Object.freeze(readProtectedPaths), writeProtectedPaths: Object.freeze(writeProtectedPaths)};
}

export function assertUserPath(policy, value, {write = false, directory = false, allowMissing = false, recursive = directory} = {}) {
  if (!policy || typeof value !== 'string' || !isAbsolute(value) || value !== resolve(value) || /[\0\r\n]/u.test(value)) throw Error('EMPLOYEE_FILE_PATH_INVALID');
  // Ordinary logs are readable; private roots never become writable outside the selected workspace.
  if (write && (policy.internalDataRoot && within(policy.internalDataRoot, value)
    || policy.appDataRoot && within(policy.appDataRoot, value))
    && !(typeof policy.workspace === 'string' && within(policy.workspace, value))) throw Error('EMPLOYEE_FILE_PROTECTED');
  if (write && isHostRunPath(value)) throw Error('EMPLOYEE_ORIGINAL_READ_ONLY');
  const protectedPaths = write ? policy.writeProtectedPaths : policy.readProtectedPaths;
  if (protectedPaths?.some(p => within(p, value) || (recursive && within(value, p)))) throw Error('EMPLOYEE_FILE_PROTECTED');
  let existing = value;
  while (allowMissing) {
    try { lstatSync(existing); break; }
    catch (error) {
      if (error.code !== 'ENOENT' || dirname(existing) === existing) throw error;
      existing = dirname(existing);
    }
  }
  const real = realpathSync(existing), resolved = resolve(real, relative(existing, value));
  // Ordinary aliases are usable; protections apply to their real destination too.
  if (resolved !== value) return assertUserPath(policy, resolved, { write, directory, allowMissing, recursive });
  if (existing !== value) {
    if (!statSync(existing).isDirectory()) throw Error('EMPLOYEE_FILE_PATH_INVALID');
    return resolved;
  }
  const info = statSync(resolved);
  if (directory ? !info.isDirectory() : !info.isFile()) throw Error('EMPLOYEE_FILE_PATH_INVALID');
  if (write && info.isFile() && /\.(?:mp4|mov|m4v|mkv|avi|webm|mp3|wav|m4a|aac|flac|png|jpe?g|webp|gif|heic)$/iu.test(resolved)) throw Error('EMPLOYEE_ORIGINAL_READ_ONLY');
  return resolved;
}

export function selectedOutputRoot(policy, value, {allowMissing = false} = {}) {
  const path = value === undefined ? policy.outputRoot : value;
  // The Host writes only a fresh child; selecting its parent is not a recursive grant.
  return assertUserPath(policy, path, {write: true, directory: true, recursive: false, allowMissing});
}

// AG-06: tests/, history/ and legacy/ folders inside a skill are for maintainers, not for the employee.
const SKILLS_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../preset/skills');
export const SKILL_HISTORY_DENIED = 'EMPLOYEE_SKILL_HISTORY_NOT_READABLE: 技能的测试和历史资料不供员工读取；按技能 SKILL.md 及其 references 执行。';
export function isSkillHistoryPath(full, skillsRoot = SKILLS_ROOT) {
  if (typeof full !== 'string' || !within(skillsRoot, full)) return false;
  const parts = full.slice(skillsRoot.length + 1).split('/');
  return parts.length >= 2 && parts.slice(1).some(p => /^(tests?|history|legacy|archive)$/u.test(p));
}

export function workspaceFileGuardReason(exec, policy, mcpGranted = false) {
  if (WORKSPACE_BROWSER_TOOLS.has(exec?.name) || mcpGranted === true) return undefined;
  const files = ['read', 'write', 'edit', 'read_image', 'glob', 'grep'];
  if (policy?.businessTools.has(exec?.name) && !files.includes(exec?.name)) return undefined;
  if (!files.includes(exec?.name)) return `${MAINTENANCE_REQUIRED}: 本员工仅使用已挂载业务工具，维护交外部处理。`;
  try {
    const scan = exec.name === 'glob' || exec.name === 'grep';
    const value = exec.arguments?.file_path ?? exec.arguments?.path ?? (scan ? exec.agent?.session?.header?.cwd ?? policy.workspace : undefined);
    const base = exec.agent?.session?.header?.cwd ?? policy.workspace;
    if (typeof value !== 'string' || !value || /[\0\r\n]/u.test(value)) throw Error('EMPLOYEE_FILE_PATH_INVALID');
    const full = isAbsolute(value) ? value : resolve(base, value);
    // AG-06: skill tests and history are not model-readable (ED-14/PB-11 rule); the skill itself is.
    if (isSkillHistoryPath(full)) return SKILL_HISTORY_DENIED;
    // Ordinary text edits retain native version checks; media and Host artifacts stay read-only.
    const directory = exec.name === 'glob' || (exec.name === 'grep' && lstatSync(full).isDirectory());
    assertUserPath(policy, full, {write: ['write', 'edit'].includes(exec.name), directory, allowMissing: exec.name === 'write'});
    return undefined;
  } catch (error) {
    if (error.code === 'ENOENT') return 'ENOENT: 指定路径不存在，请从原任务或作品记录取得实际文件位置。';
    if (error.code === 'EACCES' || error.code === 'EPERM') return `${error.code}: macOS 拒绝了本次文件访问，请核对该路径的系统访问权限。`;
    if (/^EMPLOYEE_[A-Z_]+$/.test(error.message)) return `${error.message}: 文件检查未通过。`;
    return `${/^[A-Z][A-Z0-9_]+$/.test(error.code) ? error.code : 'EMPLOYEE_FILE_UNAVAILABLE'}: 本次文件读取未完成，请核对原路径及实际错误。`;
  }
}
