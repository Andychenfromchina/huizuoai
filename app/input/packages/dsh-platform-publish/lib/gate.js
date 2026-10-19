import { execFile } from "node:child_process";
import { chmod, lstat, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { PlatformBridgeError, fileDigest, isRecord, parseJsonNoDuplicates } from "./contracts.js";
import {
  FRESH_READY_SYSTEM_AUTHORITY,
  freshReadyReplayEnvironment,
  freshReadySandboxProfile
} from "./publish-targets.js";

const execFileAsync = promisify(execFile);
const HEX64 = /^[0-9a-f]{64}$/;
const GATE_TEMP_PREFIX = "baishang-platform-gate-";
const GATE_TEMP_PARENT = "/private/tmp";
const SANDBOX_AUTHORITY = FRESH_READY_SYSTEM_AUTHORITY.find(({ path }) => path === "/usr/bin/sandbox-exec");

async function privateGateTempRoot() {
  const parent = await realpath(GATE_TEMP_PARENT);
  if (parent !== GATE_TEMP_PARENT) {
    throw new PlatformBridgeError("GATE_RUNTIME", "权威gate固定临时目录父级已漂移", 500);
  }
  const created = await mkdtemp(join(parent, GATE_TEMP_PREFIX));
  try {
    const canonical = await realpath(created);
    await chmod(canonical, 0o700);
    const info = await lstat(canonical);
    const owned = typeof process.getuid !== "function" || info.uid === process.getuid();
    if (canonical !== created || basename(canonical).startsWith(GATE_TEMP_PREFIX) !== true ||
        !info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o777) !== 0o700 || !owned) {
      throw new PlatformBridgeError("GATE_RUNTIME", "权威gate临时目录必须是Host新建的canonical 0700目录", 500);
    }
    return canonical;
  } catch (error) {
    await rm(created, { recursive: true, force: true });
    throw error;
  }
}

async function pinnedExecutable(path, digest, label) {
  if (typeof path !== "string" || !isAbsolute(path) || typeof digest !== "string" || !HEX64.test(digest)) throw new PlatformBridgeError("GATE_CONFIG", `${label}路径和SHA-256必须固定`, 500);
  const info = await lstat(path).catch(() => null);
  if (!info || !info.isFile() || info.isSymbolicLink() || (info.mode & 0o111) === 0) throw new PlatformBridgeError("GATE_CONFIG", `${label}必须是可执行的非链接常规文件`, 500);
  const actual = await realpath(path);
  if (await fileDigest(actual) !== digest) throw new PlatformBridgeError("GATE_DIGEST_MISMATCH", `${label}摘要不匹配`, 500);
  return actual;
}

async function pinnedFile(path, digest, label) {
  if (typeof path !== "string" || !isAbsolute(path) || typeof digest !== "string" || !HEX64.test(digest)) throw new PlatformBridgeError("GATE_CONFIG", `${label}路径和SHA-256必须固定`, 500);
  const info = await lstat(path).catch(() => null);
  if (!info || !info.isFile() || info.isSymbolicLink()) throw new PlatformBridgeError("GATE_CONFIG", `${label}必须是非链接常规文件`, 500);
  const actual = await realpath(path);
  if (await fileDigest(actual) !== digest) throw new PlatformBridgeError("GATE_DIGEST_MISMATCH", `${label}摘要不匹配`, 500);
  return actual;
}

export async function createGateRunner(options) {
  if (!SANDBOX_AUTHORITY) throw new PlatformBridgeError("GATE_RUNTIME", "缺少固定sandbox-exec authority", 500);
  const sandbox = await pinnedExecutable(SANDBOX_AUTHORITY.path, SANDBOX_AUTHORITY.sha256, "sandbox-exec");
  const python = await pinnedExecutable(options.pythonPath, options.pythonSha256, "pythonPath");
  const validator = await pinnedFile(options.validatorPath, options.validatorSha256, "validatorPath");
  const policy = await pinnedFile(options.policyPath, options.policySha256, "policyPath");
  const policyValue = parseJsonNoDuplicates(new TextDecoder("utf-8", { fatal: true }).decode(await readFile(policy)), "platform_policy");
  const publication = policyValue?.publication;
  if (!isRecord(publication) || publication.require_explicit_current_session_human_approval !== true || publication.require_one_time_authorization !== true || publication.allow_unattended_publish !== false || publication.enabled_by_default !== false) {
    throw new PlatformBridgeError("POLICY_UNSAFE", "platform-policy未保持人工当前会话、SINGLE_USE、禁止无人值守和默认关闭", 409);
  }
  if (typeof publication.governance_file !== "string" || !isAbsolute(publication.governance_file)) throw new PlatformBridgeError("POLICY_UNSAFE", "platform-policy必须使用绝对governance_file", 409);
  const policyGovernance = await realpath(publication.governance_file).catch(() => null);
  return async function runGate({ stage, manifestPath, approvalPath = null, governancePath }) {
    const currentPython = await pinnedExecutable(options.pythonPath, options.pythonSha256, "pythonPath");
    const currentSandbox = await pinnedExecutable(SANDBOX_AUTHORITY.path, SANDBOX_AUTHORITY.sha256, "sandbox-exec");
    const currentValidator = await pinnedFile(options.validatorPath, options.validatorSha256, "validatorPath");
    const currentPolicy = await pinnedFile(options.policyPath, options.policySha256, "policyPath");
    if (currentSandbox !== sandbox || currentPython !== python || currentValidator !== validator || currentPolicy !== policy) throw new PlatformBridgeError("GATE_PATH_DRIFT", "权威gate/runtime/policy realpath在运行期发生变化", 409);
    if (!['package', 'publish'].includes(stage) || typeof manifestPath !== "string" || typeof governancePath !== "string") throw new PlatformBridgeError("GATE_INPUT", "权威gate输入无效", 500);
    if (policyGovernance !== governancePath) throw new PlatformBridgeError("POLICY_GOVERNANCE_DRIFT", "platform-policy绑定的governance路径与Host配置不一致", 409);
    const args = ["-I", "-S", "-B", currentValidator, "--stage", stage, "--manifest", manifestPath, "--policy", currentPolicy, "--governance", governancePath];
    if (stage === "publish") {
      if (typeof approvalPath !== "string") throw new PlatformBridgeError("GATE_INPUT", "publish gate缺少approval", 500);
      args.push("--approval", approvalPath);
    }
    let stdout;
    const tempRoot = await privateGateTempRoot();
    try {
      ({ stdout } = await execFileAsync(currentSandbox, [
        "-p", freshReadySandboxProfile(tempRoot), currentPython, ...args
      ], {
        encoding: "utf8",
        maxBuffer: 2 * 1024 * 1024,
        timeout: 30_000,
        killSignal: "SIGKILL",
        env: freshReadyReplayEnvironment(tempRoot)
      }));
    } catch (error) {
      stdout = typeof error?.stdout === "string" ? error.stdout : "";
      if (!stdout.trim()) throw new PlatformBridgeError("AUTHORITATIVE_GATE_FAILED", "权威tri-platform gate未返回可审计JSON", 409);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
    const postSandbox = await pinnedExecutable(SANDBOX_AUTHORITY.path, SANDBOX_AUTHORITY.sha256, "sandbox-exec");
    const postPython = await pinnedExecutable(options.pythonPath, options.pythonSha256, "pythonPath");
    const postValidator = await pinnedFile(options.validatorPath, options.validatorSha256, "validatorPath");
    const postPolicy = await pinnedFile(options.policyPath, options.policySha256, "policyPath");
    if (postSandbox !== sandbox || postPython !== python || postValidator !== validator || postPolicy !== policy) {
      throw new PlatformBridgeError("GATE_PATH_DRIFT", "权威gate/runtime/policy在执行期间发生变化", 409);
    }
    const result = parseJsonNoDuplicates(stdout.trim(), "authoritative_gate_output");
    if (!isRecord(result) || result.stage !== stage || result.performs_external_writes !== false || result.publish_performed !== false) throw new PlatformBridgeError("AUTHORITATIVE_GATE_INVALID", "权威gate回包契约无效", 500);
    if (stage === "package") {
      const publishState = result.content_gate?.publish_state;
      const eligibleForReadOnlyAccountPreflight = result.publish_content_ready === true || publishState === "EXCEPTION_APPROVAL_REQUIRED";
      if (result.valid !== true || result.package_valid !== true || !eligibleForReadOnlyAccountPreflight) throw new PlatformBridgeError(result.decision || "PACKAGE_GATE_BLOCKED", "权威gate未确认内容可进入只读账号预检", 409);
    } else if (result.valid !== true || result.package_valid !== true || result.approval_valid !== true || result.governance_config_valid !== true || result.governance_allows_publish !== true || result.ready_for_external_write !== true || result.decision !== "READY_FOR_APPROVED_EXTERNAL_ADAPTER") {
      throw new PlatformBridgeError(result.decision || "PUBLISH_GATE_BLOCKED", "权威gate未授权外部发布执行", 409);
    }
    return result;
  };
}
