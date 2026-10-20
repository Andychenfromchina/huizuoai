import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { constants as fsConstants } from "node:fs";
import { access, chmod, lstat, mkdtemp, open, readFile, readdir, realpath, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import {
  PLATFORMS,
  PlatformBridgeError,
  canonicalDigest,
  fileDigest,
  isRecord,
  parseJsonNoDuplicates,
  readJsonFile,
  relativePosix,
  secureExistingPath,
  secureWorkspace,
  validateManifest,
  validatePublishTargetRecord
} from "./contracts.js";
import {
  LOCAL_EDIT_PLATFORMS,
  LOCAL_EDIT_PROFILE,
  assertLocalEditPublishManifest
} from "./local-edit-contracts.js";
import { LOCAL_EDIT_FIXED_MEDIA_PROVIDER_SHA256 } from "./local-edit-fixed-media-provider.js";
import { localEditManifestAssetClosureSha256 } from "./local-edit-media-replay.js";
import { localEditCanonicalSha256 } from "./local-edit-secure-json.js";

export const PUBLISH_TARGET_INDEX_PATH = "memory/video-ip/publish-targets/index.jsonl";
export const LOCAL_EDIT_READY_WIRE_REASON_PREFIX = "LOCAL_EDIT_HOST_READY_";
export const LOCAL_EDIT_READY_WIRE_PROOF_SCHEMA =
  "baishang-platform-local-edit-ready-proof.v1";
export const FRESH_READY_REPLAY_TIMEOUT_MS = 16_200_000;
export const FRESH_READY_AUTHORITY_CLOSURE = Object.freeze([
  Object.freeze({ path: ".dsh/skills/video-ip-continuity/scripts/validate_fresh_publish_target.py", sha256: "265fe67c12cd9f5d00854315bc6a876af8be6cf823c790a2478600838d6c7b43" }),
  Object.freeze({ path: ".dsh/skills/video-ip-continuity/scripts/register_publish_target.py", sha256: "feef0a578aa333fc65f8a01f0a1f65d57ef7f04a369d30343ea810429f74fa03" }),
  Object.freeze({ path: ".dsh/skills/video-ip-continuity/scripts/resolve_publish_target.py", sha256: "b5fc59b635e545101bdb8a0c9a1a4dcc92e67ff92704a6f103c50add31dd939d" }),
  Object.freeze({ path: ".dsh/skills/video-ip-continuity/scripts/inspect_publish_ledgers_readonly.mjs", sha256: "e4f5b3c31aeb2feb074a906c721f871fe14d294a285e5e3f3b66dd97b54ba0fe" }),
  Object.freeze({ path: ".dsh/skills/new-media-content-qc/scripts/validate_manifest.py", sha256: "289feaa7cfe77c992252d48e6d58feec1691f01a034d7d73018826cd163736f2" }),
  Object.freeze({ path: ".dsh/skills/new-media-visual-intelligence/scripts/validate_visual_evidence.py", sha256: "d8a86f7f49a3ce875a3138a74bc424fccb1e6d988770a09b660098bda1604346" }),
  Object.freeze({ path: ".dsh/skills/tri-platform-publish-gate/scripts/tri_platform_preflight.py", sha256: "86c81d1f882dd97a666344a41aeca19dea7ba4a50789f0431923e49b2ab2ff34" }),
  Object.freeze({ path: ".dsh/skills/video-ip-ai-generation/scripts/validate_source_master.py", sha256: "cb0eee4afdf90a8b008819df251ac85572f7b9c5dfc673ecaaefc365369c9130" }),
  Object.freeze({ path: ".dsh/skills/video-ip-ai-generation/scripts/validate_source_evidence_bundle.py", sha256: "4003d240f491d38423bcf1cc5212a45bb44704a409621a7dca1d7623bc2c053e" }),
  Object.freeze({ path: ".dsh/skills/video-ip-ai-generation/scripts/collect_source_qc_evidence.py", sha256: "5cd0b9a9a4e550d764f8a36f1ef76d2b4c6f2f615b3fb2881f4cd029cfcc1100" }),
  Object.freeze({ path: ".dsh/skills/video-ip-ai-generation/scripts/source_qc_evidence_contract.py", sha256: "4adf1662132fa55c62308e734b685cccf30cd0a3dbd95f67813f40ae72fea57b" }),
  Object.freeze({ path: ".dsh/skills/video-ip-ai-generation/scripts/apple_vision_ocr.swift", sha256: "00a1fb87e9986bf92b780383498121bd6d1bb94cf4f6add374171e6bab889496" }),
  Object.freeze({ path: ".dsh/skills/video-ip-ai-generation/scripts/compile_text_free_prompt.py", sha256: "5bb46e8b67f8ae2a6e4e8fe8086617926c0b1ad3450d9cb42270f00d17a7882f" }),
  Object.freeze({
    path: ".dsh/skills/video-ip-ai-generation/references/python-user-site-lock.v1.json",
    sha256: "0ebeafdf3462c36d8dce7a55a4d2c4e683bf816586b014a5696ebb3ec02802d9",
    schema_version: "python-user-site-lock.v1",
    // Exact logical root in the portable lock; Python verifies the expanded tree.
    root: "~/Library/Python/3.9/lib/python/site-packages",
    tree_sha256: "4216b2f18dc8fd25100a194d9e7a20bd0a6fab2ea1fae459a3f7062ce1770c72",
    file_count: 21738,
    total_size_bytes: 841668534
  })
]);
export const FRESH_READY_SYSTEM_AUTHORITY = Object.freeze([
  Object.freeze({ path: "/usr/bin/python3", sha256: "b8763cf250e607a778bb4603cecb5b90338814d0a3dfcba0d57b1de242f610e9" }),
  Object.freeze({ path: "/usr/bin/sandbox-exec", sha256: "abc5bb136d6b5cce8fa85d789f78e3326c51ca60cae637b2064adfb67a1dcd9a" })
]);
export const FRESH_READY_AUTHORITY_CLOSURE_SHA256 = canonicalDigest([
  ...FRESH_READY_AUTHORITY_CLOSURE,
  ...FRESH_READY_SYSTEM_AUTHORITY
]);

const MAX_INDEX_BYTES = 1024 * 1024;
const MAX_REPLAY_OUTPUT_BYTES = 1024 * 1024;
const MAX_AUTHORITY_FILE_BYTES = 8 * 1024 * 1024;
const PYTHON_PATH = FRESH_READY_SYSTEM_AUTHORITY[0].path;
const PYTHON_SHA256 = FRESH_READY_SYSTEM_AUTHORITY[0].sha256;
const SANDBOX_EXEC_PATH = FRESH_READY_SYSTEM_AUTHORITY[1].path;
const SANDBOX_EXEC_SHA256 = FRESH_READY_SYSTEM_AUTHORITY[1].sha256;
const REPLAY_TEMP_PREFIX = "baishang-platform-publish-replay-";
const REPLAY_TEMP_PARENT = "/private/tmp";
// Ledgers the read-only replay inspects. Set by the plugin at startup from Host
// config (configurePublishTargetPaths). Legacy tools are explicitly provided by
// the Host environment at module load, never a tool/request payload or PATH search.
const LEGACY_REPLAY_HOST_PATHS = Object.freeze({
  DSH_HOME: process.env.DSH_HOME ?? join(homedir(), ".dsh"),
  HUIZUO_LEGACY_FFMPEG: process.env.HUIZUO_LEGACY_FFMPEG,
  HUIZUO_LEGACY_FFPROBE: process.env.HUIZUO_LEGACY_FFPROBE,
  HUIZUO_LEGACY_NODE: process.env.HUIZUO_LEGACY_NODE
});
const DEFAULT_PUBLISH_HOST_STATE_ROOT = join(LEGACY_REPLAY_HOST_PATHS.DSH_HOME, "host-state", "baishang-platform-publish");
const LEDGER_FILE_NAME = ".baishang-platform-publish.sqlite";
let PUBLISH_LEDGER_PATH = join(DEFAULT_PUBLISH_HOST_STATE_ROOT, LEDGER_FILE_NAME);
let RIGHTS_AUTHORITY_LEDGER_PATH = join(LEGACY_REPLAY_HOST_PATHS.DSH_HOME, "host-state", "baishang-ark-generation", "rights-authority.sqlite");

/**
 * Bind the replay's ledger paths to this Host's configuration.
 * @param {{hostStateRoot?: string, rightsAuthorityLedgerPath?: string}} paths
 */
export function configurePublishTargetPaths({ hostStateRoot, rightsAuthorityLedgerPath } = {}) {
  for (const [label, value] of [["hostStateRoot", hostStateRoot], ["rightsAuthorityLedgerPath", rightsAuthorityLedgerPath]]) {
    if (value !== undefined && (typeof value !== "string" || !isAbsolute(value) || resolve(value) !== value)) {
      throw new PlatformBridgeError("PUBLISH_CONFIG_PATH_INVALID", `${label}必须是规范绝对路径`, 500);
    }
  }
  if (hostStateRoot !== undefined) PUBLISH_LEDGER_PATH = join(hostStateRoot, LEDGER_FILE_NAME);
  if (rightsAuthorityLedgerPath !== undefined) RIGHTS_AUTHORITY_LEDGER_PATH = rightsAuthorityLedgerPath;
  return Object.freeze({ publishLedgerPath: PUBLISH_LEDGER_PATH, rightsAuthorityLedgerPath: RIGHTS_AUTHORITY_LEDGER_PATH });
}
const FRESH_VERIFY_RESULT_KEYS = Object.freeze([
  "schema_version", "status", "operation", "index_path", "integrity_path",
  "integrity_sha256", "record", "record_sha256", "validation", "ledger_snapshot",
  "platform_calls", "host_tool_calls", "ledger_reads", "ledger_writes",
  "external_writes", "index_sha256", "write_performed"
]);
const PYTHON_SITE_RESULT_KEYS = Object.freeze([
  "path", "tree_sha256", "file_count", "total_size_bytes", "manifest_sha256"
]);
const PYTHON_SITE_LOCK_BINDING = FRESH_READY_AUTHORITY_CLOSURE.at(-1);
const PYTHON_SITE_CONTRACT_RELATIVE =
  ".dsh/skills/video-ip-ai-generation/scripts/source_qc_evidence_contract.py";
const IMMUTABLE_BINDING_KEYS = Object.freeze([
  "package_id", "manifest_path", "manifest_digest", "video_sha256",
  "source_run_id", "supersedes_target_id"
]);
const INVALID_MARKER = /(?:INVALID_DRAFT|SUPERSEDED)/iu;
const PINNED_PYTHON_SOURCE_BOOTSTRAP = [
  "import hashlib,os,sys",
  "script=sys.argv[1]",
  "fd=int(sys.argv[2])",
  "expected=sys.argv[3]",
  "limit=int(sys.argv[4])",
  "raw=bytearray()",
  "while True:",
  " chunk=os.read(fd,65536)",
  " if not chunk: break",
  " raw.extend(chunk)",
  " if len(raw)>limit: raise RuntimeError('pinned authority source exceeded cap')",
  "source=bytes(raw)",
  "if hashlib.sha256(source).hexdigest()!=expected: raise RuntimeError('pinned authority source digest drift')",
  "sys.argv=[script,*sys.argv[5:]]",
  "scope={'__name__':'__main__','__file__':script,'__package__':None,'__cached__':None}",
  "exec(compile(source,script,'exec'),scope,scope)"
].join("\n");

function inside(parent, child) {
  const part = relative(parent, child);
  return part === "" || (!part.startsWith(`..${sep}`) && part !== ".." && !isAbsolute(part));
}

function sha256Bytes(raw) {
  return createHash("sha256").update(raw).digest("hex");
}

function statSnapshot(info) {
  return Object.freeze({
    dev: info.dev,
    ino: info.ino,
    mode: info.mode,
    size: info.size,
    uid: info.uid,
    gid: info.gid,
    mtimeMs: info.mtimeMs,
    ctimeMs: info.ctimeMs
  });
}

function sameFileSnapshot(left, right) {
  return left.dev === right.dev && left.ino === right.ino && left.mode === right.mode &&
    left.size === right.size && left.uid === right.uid && left.gid === right.gid &&
    left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}

async function pathChain(path, label) {
  if (!isAbsolute(path) || resolve(path) !== path) {
    throw new PlatformBridgeError("FRESH_READY_AUTHORITY_DRIFT", `${label}必须是canonical绝对路径`, 500);
  }
  const segments = relative(sep, path).split(sep).filter(Boolean);
  let cursor = sep;
  const rootInfo = await lstat(sep).catch(() => null);
  if (!rootInfo || rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw new PlatformBridgeError("FRESH_READY_AUTHORITY_DRIFT", `${label}根目录身份异常`, 500);
  }
  const chain = [Object.freeze({ path: sep, snapshot: statSnapshot(rootInfo) })];
  for (let offset = 0; offset < segments.length - 1; offset += 1) {
    cursor = join(cursor, segments[offset]);
    const info = await lstat(cursor).catch(() => null);
    if (!info || info.isSymbolicLink() || !info.isDirectory()) {
      throw new PlatformBridgeError(
        "FRESH_READY_AUTHORITY_DRIFT",
        `${label}必须存在且完整父链不得含符号链接`,
        500
      );
    }
    chain.push(Object.freeze({ path: cursor, snapshot: statSnapshot(info) }));
  }
  return Object.freeze(chain);
}

async function readHeldBytes(handle, size, label) {
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_AUTHORITY_FILE_BYTES) {
    throw new PlatformBridgeError(
      "FRESH_READY_AUTHORITY_DRIFT",
      `${label}必须是非空受限大小常规文件`,
      500
    );
  }
  const raw = Buffer.allocUnsafe(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await handle.read(raw, offset, size - offset, offset);
    if (bytesRead < 1) {
      throw new PlatformBridgeError("FRESH_READY_AUTHORITY_DRIFT", `${label}持有文件被截断`, 500);
    }
    offset += bytesRead;
  }
  return raw;
}

async function assertPathChainStable(chain, label) {
  for (const entry of chain) {
    const current = await lstat(entry.path).catch(() => null);
    if (!current || current.isSymbolicLink() || !current.isDirectory() ||
        current.dev !== entry.snapshot.dev || current.ino !== entry.snapshot.ino ||
        current.mode !== entry.snapshot.mode || current.uid !== entry.snapshot.uid ||
        current.gid !== entry.snapshot.gid) {
      throw new PlatformBridgeError("FRESH_READY_AUTHORITY_DRIFT", `${label}父链在执行期间漂移`, 500);
    }
  }
}

async function pinnedRegularFile(path, expectedSha256, label) {
  const chain = await pathChain(path, label);
  if (!Number.isInteger(fsConstants.O_NOFOLLOW)) {
    throw new PlatformBridgeError("FRESH_READY_AUTHORITY_DRIFT", `${label}缺少O_NOFOLLOW能力`, 500);
  }
  const before = await lstat(path).catch(() => null);
  if (!before || before.isSymbolicLink() || !before.isFile()) {
    throw new PlatformBridgeError("FRESH_READY_AUTHORITY_DRIFT", `${label}必须是常规文件`, 500);
  }
  let handle;
  try {
    handle = await open(
      path,
      fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | (fsConstants.O_NONBLOCK ?? 0)
    );
    const opened = await handle.stat();
    const snapshot = statSnapshot(opened);
    if (!opened.isFile() || before.dev !== opened.dev || before.ino !== opened.ino ||
        await realpath(path) !== path) {
      throw new PlatformBridgeError("FRESH_READY_AUTHORITY_DRIFT", `${label}路径或描述符身份已漂移`, 500);
    }
    const bytes = await readHeldBytes(handle, opened.size, label);
    const after = await handle.stat();
    const pathname = await lstat(path);
    if (!sameFileSnapshot(snapshot, statSnapshot(after)) || pathname.dev !== after.dev ||
        pathname.ino !== after.ino || sha256Bytes(bytes) !== expectedSha256) {
      throw new PlatformBridgeError("FRESH_READY_AUTHORITY_DRIFT", `${label}路径、身份或SHA已漂移`, 500);
    }
    await assertPathChainStable(chain, label);
    return Object.freeze({ path, expectedSha256, label, handle, snapshot, chain, bytes });
  } catch (error) {
    await handle?.close().catch(() => {});
    throw error;
  }
}

async function assertPinnedRegularFileStable(binding) {
  const opened = await binding.handle.stat().catch(() => null);
  const pathname = await lstat(binding.path).catch(() => null);
  if (!opened || !pathname || !opened.isFile() || pathname.isSymbolicLink() ||
      !pathname.isFile() || pathname.dev !== opened.dev || pathname.ino !== opened.ino ||
      !sameFileSnapshot(binding.snapshot, statSnapshot(opened)) ||
      sha256Bytes(await readHeldBytes(binding.handle, opened.size, binding.label)) !== binding.expectedSha256 ||
      await realpath(binding.path).catch(() => null) !== binding.path) {
    throw new PlatformBridgeError("FRESH_READY_AUTHORITY_DRIFT", `${binding.label}在执行期间漂移`, 500);
  }
  await assertPathChainStable(binding.chain, binding.label);
}

async function assertSystemLaunchPathUnreplaceable(binding) {
  if (typeof process.getuid !== "function" || process.getuid() === 0) {
    throw new PlatformBridgeError(
      "FRESH_READY_AUTHORITY_DRIFT",
      `${binding.label}必须由非root Host在不可替换系统路径执行`,
      500
    );
  }
  for (const entry of [...binding.chain, { path: binding.path, snapshot: binding.snapshot }]) {
    const info = await lstat(entry.path).catch(() => null);
    if (!info || info.isSymbolicLink() || info.uid !== 0 || (info.mode & 0o022) !== 0) {
      throw new PlatformBridgeError(
        "FRESH_READY_AUTHORITY_DRIFT",
        `${binding.label}系统启动路径必须全链root持有且非组/其他可写`,
        500
      );
    }
    try {
      await access(entry.path, fsConstants.W_OK);
    } catch (error) {
      if (error?.code === "EACCES" || error?.code === "EPERM" || error?.code === "EROFS") continue;
      throw new PlatformBridgeError("FRESH_READY_AUTHORITY_DRIFT", `${binding.label}系统路径可写性无法证明`, 500);
    }
    throw new PlatformBridgeError(
      "FRESH_READY_AUTHORITY_DRIFT",
      `${binding.label}系统路径对当前UID可写`,
      500
    );
  }
}

async function pinnedSystemAuthority() {
  const bindings = [];
  try {
    const python = await pinnedRegularFile(PYTHON_PATH, PYTHON_SHA256, "fresh-ready Python");
    bindings.push(python);
    const sandbox = await pinnedRegularFile(
      SANDBOX_EXEC_PATH,
      SANDBOX_EXEC_SHA256,
      "fresh-ready sandbox-exec"
    );
    bindings.push(sandbox);
    await assertSystemLaunchPathUnreplaceable(python);
    await assertSystemLaunchPathUnreplaceable(sandbox);
    return { python, sandbox, bindings };
  } catch (error) {
    await Promise.all(bindings.map((binding) => binding.handle.close().catch(() => {})));
    throw error;
  }
}

async function pinnedFreshReadyAuthority(workspace) {
  const system = await pinnedSystemAuthority();
  const bindings = [...system.bindings];
  const files = new Map();
  try {
    for (const binding of FRESH_READY_AUTHORITY_CLOSURE) {
      const candidate = resolve(workspace, binding.path);
      if (!inside(workspace, candidate)) {
        throw new PlatformBridgeError("FRESH_READY_AUTHORITY_DRIFT", "fresh-ready authority closure逃离工作区", 500);
      }
      const pinned = await pinnedRegularFile(
        candidate,
        binding.sha256,
        `fresh-ready authority ${binding.path}`
      );
      files.set(binding.path, pinned);
      bindings.push(pinned);
    }
    return {
      sandbox: system.sandbox,
      python: system.python,
      validator: files.get(FRESH_READY_AUTHORITY_CLOSURE[0].path),
      pythonSiteContract: files.get(PYTHON_SITE_CONTRACT_RELATIVE),
      pythonSiteLock: files.get(PYTHON_SITE_LOCK_BINDING.path),
      bindings
    };
  } catch (error) {
    await Promise.all(bindings.map((binding) => binding.handle.close().catch(() => {})));
    throw error;
  }
}

async function assertPinnedAuthorityStable(authority) {
  for (const binding of authority.bindings) await assertPinnedRegularFileStable(binding);
  await assertSystemLaunchPathUnreplaceable(authority.python);
  await assertSystemLaunchPathUnreplaceable(authority.sandbox);
}

async function closePinnedAuthority(authority) {
  await Promise.all(authority.bindings.map((binding) => binding.handle.close().catch(() => {})));
}

export function freshReadySandboxProfile(tempRoot) {
  if (!isAbsolute(tempRoot) || resolve(tempRoot) !== tempRoot || /["\\\n\r]/u.test(tempRoot)) {
    throw new PlatformBridgeError(
      "FRESH_READY_SANDBOX_INVALID",
      "fresh-ready sandbox临时目录必须是安全canonical绝对路径",
      500
    );
  }
  return [
    "(version 1)",
    "(deny default)",
    "(deny network*)",
    "(allow process*)",
    "(allow file-read*)",
    `(allow file-write* (subpath "${tempRoot}"))`,
    "(allow file-write* (literal \"/dev/null\"))",
    "(allow sysctl-read)",
    "(allow mach-lookup)",
    "(allow ipc-posix*)",
    "(allow signal)"
  ].join("\n");
}

export function freshReadyReplayEnvironment(tempRoot) {
  // Never inherit Host/user Python, dynamic-loader or proxy state. `-I -S -B`
  // independently ignores PYTHON* variables; this exact allowlist removes
  // them before Python, Swift, ffmpeg, Whisper or a nested validator starts.
  freshReadySandboxProfile(tempRoot);
  for (const [name, value] of Object.entries(LEGACY_REPLAY_HOST_PATHS)) {
    if (typeof value !== "string" || value.includes("\0") || !isAbsolute(value) || resolve(value) !== value) {
      throw new PlatformBridgeError("FRESH_READY_LEGACY_CONFIG_INVALID", `${name}必须显式绑定规范绝对路径`, 500);
    }
  }
  const legacyState = join(LEGACY_REPLAY_HOST_PATHS.DSH_HOME, "host-state");
  if (PUBLISH_LEDGER_PATH !== join(legacyState, "baishang-platform-publish", LEDGER_FILE_NAME) ||
      RIGHTS_AUTHORITY_LEDGER_PATH !== join(legacyState, "baishang-ark-generation", "rights-authority.sqlite")) {
    throw new PlatformBridgeError(
      "FRESH_READY_LEGACY_STATE_LAYOUT_UNSUPPORTED",
      "legacy fresh-ready账本布局与当前Host绑定不一致；拒绝读取另一组账本",
      500
    );
  }
  return Object.freeze({
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    TMPDIR: tempRoot,
    ...LEGACY_REPLAY_HOST_PATHS
  });
}

async function createPrivateReplayTempRoot() {
  const parent = await realpath(REPLAY_TEMP_PARENT);
  if (parent !== REPLAY_TEMP_PARENT) {
    throw new PlatformBridgeError("FRESH_READY_SANDBOX_INVALID", "fresh-ready固定临时目录父级已漂移", 500);
  }
  const created = await mkdtemp(join(parent, REPLAY_TEMP_PREFIX));
  try {
    const canonical = await realpath(created);
    await chmod(canonical, 0o700);
    const info = await lstat(canonical);
    const owned = typeof process.getuid !== "function" || info.uid === process.getuid();
    if (canonical !== created || !inside(parent, canonical) ||
        basename(canonical).startsWith(REPLAY_TEMP_PREFIX) !== true ||
        !info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o777) !== 0o700 || !owned) {
      throw new PlatformBridgeError(
        "FRESH_READY_SANDBOX_INVALID",
        "fresh-ready sandbox临时目录必须是Host新建的0700常规目录",
        500
      );
    }
    return { parent, root: canonical };
  } catch (error) {
    await rm(created, { recursive: true, force: true });
    throw error;
  }
}

async function removePrivateReplayTempRoot(temp) {
  if (!isRecord(temp) || typeof temp.parent !== "string" || typeof temp.root !== "string" ||
      !inside(temp.parent, temp.root) || basename(temp.root).startsWith(REPLAY_TEMP_PREFIX) !== true) {
    throw new PlatformBridgeError(
      "FRESH_READY_SANDBOX_INVALID",
      "拒绝清理未验证的fresh-ready临时目录",
      500
    );
  }
  await rm(temp.root, { recursive: true, force: true });
}

function replayProcessError(message, { code = null, killed = false, signal = null } = {}) {
  const error = new Error(message);
  error.code = code;
  error.killed = killed;
  error.signal = signal;
  return error;
}

function runReplayProcess(authority, script, args, workspace, tempRoot) {
  return new Promise((resolveResult) => {
    const child = spawn(authority.sandbox.path, [
      "-p", freshReadySandboxProfile(tempRoot), authority.python.path,
      "-I", "-S", "-B", "-c", PINNED_PYTHON_SOURCE_BOOTSTRAP,
      script.path, "3", script.expectedSha256, String(MAX_AUTHORITY_FILE_BYTES), ...args
    ], {
      cwd: workspace,
      windowsHide: true,
      env: freshReadyReplayEnvironment(tempRoot),
      stdio: ["ignore", "pipe", "pipe", "pipe"]
    });
    const stdout = [];
    const stderr = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let executionError = null;
    let settled = false;
    const stop = (error) => {
      if (executionError === null) executionError = error;
      child.kill("SIGTERM");
    };
    const timer = setTimeout(() => stop(replayProcessError(
      "fresh-ready replay timed out",
      { killed: true, signal: "SIGTERM" }
    )), FRESH_READY_REPLAY_TIMEOUT_MS);
    const collect = (chunks, field) => (chunk) => {
      const raw = Buffer.from(chunk);
      if (field === "stdout") stdoutBytes += raw.length;
      else stderrBytes += raw.length;
      if ((field === "stdout" ? stdoutBytes : stderrBytes) > MAX_REPLAY_OUTPUT_BYTES) {
        stop(replayProcessError(
          `fresh-ready replay ${field} exceeded maxBuffer`,
          { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }
        ));
        return;
      }
      chunks.push(raw);
    };
    child.stdout.on("data", collect(stdout, "stdout"));
    child.stderr.on("data", collect(stderr, "stderr"));
    child.on("error", (error) => {
      if (executionError === null) executionError = error;
    });
    child.stdio[3].on("error", (error) => {
      if (executionError === null) executionError = error;
    });
    child.stdio[3].end(script.bytes);
    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (executionError === null && (code !== 0 || signal !== null)) {
        executionError = replayProcessError(
          `fresh-ready replay exited with ${signal ?? code}`,
          { code, signal }
        );
      }
      resolveResult({
        error: executionError,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr)
      });
    });
  });
}

async function verifyPinnedPythonSiteTree(authority, workspace, tempRoot) {
  const execution = await runReplayProcess(
    authority,
    authority.pythonSiteContract,
    ["--verify-python-site-lock", authority.pythonSiteLock.path],
    workspace,
    tempRoot
  );
  await assertPinnedAuthorityStable(authority);
  if (execution.error !== null) {
    throw new PlatformBridgeError(
      "FRESH_READY_PYTHON_RUNTIME_DRIFT",
      "fresh-ready Python user-site完整运行树验证失败",
      409
    );
  }
  let result;
  try {
    result = parseJsonNoDuplicates(String(execution.stdout).trim(), "Python user-site runtime proof");
  } catch {
    throw new PlatformBridgeError(
      "FRESH_READY_PYTHON_RUNTIME_DRIFT",
      "fresh-ready Python user-site验证未返回唯一JSON对象",
      409
    );
  }
  if (!isRecord(result) || Object.keys(result).length !== PYTHON_SITE_RESULT_KEYS.length ||
      PYTHON_SITE_RESULT_KEYS.some((key) => !Object.hasOwn(result, key)) ||
      result.path !== join(homedir(), "Library", "Python", "3.9", "lib", "python", "site-packages") ||
      result.tree_sha256 !== PYTHON_SITE_LOCK_BINDING.tree_sha256 ||
      result.file_count !== PYTHON_SITE_LOCK_BINDING.file_count ||
      result.total_size_bytes !== PYTHON_SITE_LOCK_BINDING.total_size_bytes ||
      result.manifest_sha256 !== PYTHON_SITE_LOCK_BINDING.sha256) {
    throw new PlatformBridgeError(
      "FRESH_READY_PYTHON_RUNTIME_DRIFT",
      "fresh-ready Python user-site验证结果与Host frozen lock不一致",
      409
    );
  }
  return result;
}

export async function verifyFreshReadyRuntimeBeforeRead({ workspace }) {
  const authority = await pinnedFreshReadyAuthority(workspace);
  try {
    const temp = await createPrivateReplayTempRoot();
    try {
      const result = await verifyPinnedPythonSiteTree(authority, workspace, temp.root);
      await assertPinnedAuthorityStable(authority);
      return result;
    } finally {
      await removePrivateReplayTempRoot(temp);
    }
  } finally {
    await closePinnedAuthority(authority);
  }
}

// Narrow security-test seam for proving that a pathname swap after pinning
// cannot become executed Python. Production replay uses the same byte-pipe
// primitive above; this helper deliberately has no workspace, ledger or Host
// access and returns only the bounded child-process result.
export async function __testExecutePinnedPythonAuthority({
  scriptPath,
  expectedSha256,
  afterPin = async () => {}
}) {
  if (process.env.NODE_TEST_CONTEXT !== "child-v8" ||
      typeof scriptPath !== "string" || !isAbsolute(scriptPath) || resolve(scriptPath) !== scriptPath ||
      !/^[0-9a-f]{64}$/u.test(expectedSha256 ?? "") || typeof afterPin !== "function") {
    throw new PlatformBridgeError("FRESH_READY_AUTHORITY_DRIFT", "test authority input无效", 500);
  }
  const authority = await pinnedSystemAuthority();
  try {
    const script = await pinnedRegularFile(scriptPath, expectedSha256, "test Python authority");
    authority.bindings.push(script);
    await afterPin();
    const temp = await createPrivateReplayTempRoot();
    try {
      const result = await runReplayProcess(authority, script, [], dirname(scriptPath), temp.root);
      try {
        await assertPinnedAuthorityStable(authority);
      } catch (error) {
        Object.defineProperty(error, "testExecutionResult", {
          value: result,
          enumerable: false,
          configurable: false,
          writable: false
        });
        throw error;
      }
      return result;
    } finally {
      await removePrivateReplayTempRoot(temp);
    }
  } finally {
    await closePinnedAuthority(authority);
  }
}

export function validateFreshReadyReplayProof(proof, { target, indexSha256 }) {
  if (!isRecord(proof) || Object.keys(proof).length !== FRESH_VERIFY_RESULT_KEYS.length ||
      FRESH_VERIFY_RESULT_KEYS.some((key) => !Object.hasOwn(proof, key))) {
    throw new PlatformBridgeError("FRESH_READY_REPLAY_PROOF_INVALID", "fresh-ready replay回包字段不精确", 409);
  }
  const integritySha256 = typeof proof.integrity_sha256 === "string" ? proof.integrity_sha256 : "";
  const expectedIntegrityPath = `packages/${target.package_id}/fresh-ready-integrity.json`;
  if (proof.schema_version !== "fresh-publish-target-validation.v1" ||
      proof.status !== "VERIFIED_EXISTING_READY" || proof.operation !== "VERIFY_EXISTING_READY" ||
      proof.index_path !== PUBLISH_TARGET_INDEX_PATH || proof.index_sha256 !== indexSha256 ||
      proof.integrity_path !== expectedIntegrityPath || !/^[0-9a-f]{64}$/u.test(integritySha256) ||
      target.reason_code !== `FRESH_SOURCE_MASTER_QC_READY_${integritySha256.toUpperCase()}` ||
      canonicalDigest(proof.record) !== canonicalDigest(target) ||
      proof.record_sha256 !== canonicalDigest(target) || proof.write_performed !== false ||
      proof.platform_calls !== 0 || proof.host_tool_calls !== 0 || proof.ledger_reads !== 3 ||
      proof.ledger_writes !== 0 || proof.external_writes !== 0) {
    throw new PlatformBridgeError("FRESH_READY_REPLAY_PROOF_INVALID", "fresh-ready replay未精确绑定target/index/integrity或报告了写入", 409);
  }
  const validation = proof.validation;
  const lineage = isRecord(validation?.generated_to_final_lineage)
    ? validation.generated_to_final_lineage
    : null;
  const audioLineage = isRecord(validation?.final_audio_lineage)
    ? validation.final_audio_lineage
    : null;
  const exactStreams = (value) => isRecord(value) && Object.keys(value).length === 4 &&
    value.video === 1 && value.audio === 1 && value.other === 0 && value.total === 2;
  const audioKeys = [
    "method", "source_pcm_sha256", "final_pcm_sha256", "source_streams", "final_streams", "result"
  ];
  if (!isRecord(validation) || validation.content_manifest !== "PASS" ||
      validation.tri_platform_gate !== "PACKAGE_VALID" || validation.fresh_qc !== "PASS" ||
      validation.artifact_integrity !== "PASS" ||
      validation.source_master_validation !== "TEXT_FREE_AND_AUDIO_PASS" ||
      validation.full_decode !== "PASS" || validation.historical_sha_and_perceptual_dedup !== "PASS" ||
      validation.publish_ledger !== "FRESH" || validation.generation_ledger !== "SUCCEEDED_BOUND" ||
      validation.rights_authority_ledger !== "HOST_CURRENT_TURN_BOUND" || lineage === null ||
      lineage.method !== "BIDIRECTIONAL_TIME_NORMALIZED_DHASH_V1" ||
      typeof lineage.source_to_final !== "number" || lineage.source_to_final < 0.55 ||
      typeof lineage.final_to_source !== "number" || lineage.final_to_source < 0.55 ||
      audioLineage === null || Object.keys(audioLineage).length !== audioKeys.length ||
      audioKeys.some((key) => !Object.hasOwn(audioLineage, key)) ||
      audioLineage.method !== "PCM_S16LE_MONO_16000_SHA256_V1" ||
      !/^[0-9a-f]{64}$/u.test(audioLineage.source_pcm_sha256 ?? "") ||
      audioLineage.final_pcm_sha256 !== audioLineage.source_pcm_sha256 ||
      !exactStreams(audioLineage.source_streams) || !exactStreams(audioLineage.final_streams) ||
      audioLineage.result !== "PASS" ||
      !isRecord(proof.ledger_snapshot) || proof.ledger_snapshot.valid !== true ||
      proof.ledger_snapshot.ledger_writes !== 0) {
    throw new PlatformBridgeError("FRESH_READY_REPLAY_PROOF_INVALID", "fresh-ready replay未证明完整fresh/content/source/ledger PASS", 409);
  }
  return Object.freeze({
    schema_version: "baishang-platform-fresh-ready-proof.v1",
    status: "VERIFIED_EXISTING_READY",
    record_sha256: proof.record_sha256,
    index_sha256: proof.index_sha256,
    integrity_sha256: proof.integrity_sha256,
    audio_lineage_sha256: canonicalDigest(audioLineage),
    authority_closure_sha256: FRESH_READY_AUTHORITY_CLOSURE_SHA256
  });
}

export async function verifyExistingReadyTarget({ workspace, target, indexSha256 }) {
  const authority = await pinnedFreshReadyAuthority(workspace);
  try {
    const temp = await createPrivateReplayTempRoot();
    const args = [
      "--workspace-root", workspace,
      "--manifest", target.manifest_path,
      "--content-manifest", `packages/${target.package_id}/content-package.json`,
      "--integrity-report", `packages/${target.package_id}/fresh-ready-integrity.json`,
      "--publish-ledger", PUBLISH_LEDGER_PATH,
      "--generation-ledger", join(workspace, "approved", ".ark-generation-consumption.sqlite"),
      "--rights-authority-ledger", RIGHTS_AUTHORITY_LEDGER_PATH,
      "--recorded-at", target.recorded_at,
      "--verify-existing-ready",
      "--expected-target-id", target.target_id
    ];
    try {
      const runtimeBefore = await verifyPinnedPythonSiteTree(authority, workspace, temp.root);
      const execution = await runReplayProcess(
        authority,
        authority.validator,
        args,
        workspace,
        temp.root
      );
      await assertPinnedAuthorityStable(authority);
      if (execution.error !== null) {
        const timedOut = execution.error?.killed === true || execution.error?.signal === "SIGTERM";
        throw new PlatformBridgeError(
          timedOut ? "FRESH_READY_REPLAY_TIMEOUT" : "FRESH_READY_REPLAY_REFUSED",
          timedOut ? "fresh-ready replay超过16200秒上限" : "fresh-ready replay进程拒绝候选",
          409
        );
      }
      let proof;
      try {
        proof = parseJsonNoDuplicates(String(execution.stdout).trim(), "fresh-ready replay proof");
      } catch {
        throw new PlatformBridgeError("FRESH_READY_REPLAY_PROOF_INVALID", "fresh-ready replay未返回唯一JSON对象", 409);
      }
      const runtimeAfter = await verifyPinnedPythonSiteTree(authority, workspace, temp.root);
      if (canonicalDigest(runtimeAfter) !== canonicalDigest(runtimeBefore)) {
        throw new PlatformBridgeError(
          "FRESH_READY_PYTHON_RUNTIME_DRIFT",
          "fresh-ready Python user-site运行树在重放期间发生变化",
          409
        );
      }
      await assertPinnedAuthorityStable(authority);
      return validateFreshReadyReplayProof(proof, { target, indexSha256 });
    } finally {
      await removePrivateReplayTempRoot(temp);
    }
  } finally {
    await closePinnedAuthority(authority);
  }
}

function resolution(status, reasonCodes, selectedTarget = null, freshReadyProof = null) {
  const result = {
    schema_version: "baishang-platform-publish-target-resolution.v1",
    status,
    reason_codes: [...new Set(reasonCodes)].sort(),
    index_path: PUBLISH_TARGET_INDEX_PATH,
    adapter_calls: 0,
    ledger_writes: 0,
    external_writes: 0
  };
  if (status === "UNIQUE_READY") {
    result.selected_target = selectedTarget;
    result.fresh_ready_proof = freshReadyProof;
  }
  return result;
}

function invalidIndexResult() {
  return resolution("NO_FRESH_PUBLISH_TARGET", ["PUBLISH_TARGET_INDEX_INVALID"]);
}

async function readPublishTargetIndex(workspace) {
  const file = await secureExistingPath(workspace, PUBLISH_TARGET_INDEX_PATH, "publish target index");
  if (!file.info.isFile() || file.info.size < 1 || file.info.size > MAX_INDEX_BYTES) {
    throw new PlatformBridgeError("PUBLISH_TARGET_INDEX_INVALID", "publish target index必须是非空受限大小常规文件", 409);
  }
  let text;
  let raw;
  try {
    raw = await readFile(file.actual);
    text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    throw new PlatformBridgeError("PUBLISH_TARGET_INDEX_INVALID", "publish target index必须是 UTF-8 JSONL", 409);
  }
  if (raw.at(-1) !== 0x0a || raw.includes(0x0d)) {
    throw new PlatformBridgeError(
      "PUBLISH_TARGET_INDEX_INVALID",
      "publish target index必须使用单尾 LF，不得包含 CR",
      409
    );
  }
  const lines = text.slice(0, -1).split("\n");
  if (lines.length === 0 || lines.some((line) => line.length === 0)) {
    throw new PlatformBridgeError("PUBLISH_TARGET_INDEX_INVALID", "publish target index不得包含空行或多个尾 LF", 409);
  }

  const records = [];
  const latest = new Map();
  const knownTargets = new Set();
  const predecessorTerminalAtIntroduction = new Map();
  for (let offset = 0; offset < lines.length; offset += 1) {
    const label = `publish_target[${offset + 1}]`;
    const record = validatePublishTargetRecord(parseJsonNoDuplicates(lines[offset], label), label);
    const previous = latest.get(record.target_id) ?? null;
    if (previous === null) {
      if (record.sequence !== 1) {
        throw new PlatformBridgeError("PUBLISH_TARGET_SEQUENCE_INVALID", `${label}首条sequence必须为1`, 409);
      }
      if (record.supersedes_target_id !== null && !knownTargets.has(record.supersedes_target_id)) {
        throw new PlatformBridgeError("PUBLISH_TARGET_SUPERSEDES_INVALID", `${label}只能取代索引中已出现的target`, 409);
      }
      if (record.supersedes_target_id !== null) {
        predecessorTerminalAtIntroduction.set(
          record.target_id,
          latest.get(record.supersedes_target_id)?.state === "TERMINAL"
        );
      }
    } else {
      if (record.sequence !== previous.sequence + 1) {
        throw new PlatformBridgeError("PUBLISH_TARGET_SEQUENCE_INVALID", `${label}.sequence必须逐一递增`, 409);
      }
      if (IMMUTABLE_BINDING_KEYS.some((key) => record[key] !== previous[key])) {
        throw new PlatformBridgeError("PUBLISH_TARGET_BINDING_MUTATION", `${label}改写了不可变target绑定`, 409);
      }
      if (Date.parse(record.recorded_at) <= Date.parse(previous.recorded_at)) {
        throw new PlatformBridgeError("PUBLISH_TARGET_TIME_INVALID", `${label}.recorded_at必须晚于前一条同target事实`, 409);
      }
      if (previous.state === "TERMINAL" || (previous.state === "RETIRED" && record.state === "READY")) {
        throw new PlatformBridgeError("PUBLISH_TARGET_STATE_REOPENED", `${label}不得重开已终止或已退役target`, 409);
      }
    }
    records.push(record);
    latest.set(record.target_id, record);
    knownTargets.add(record.target_id);
  }
  return { records, latest, predecessorTerminalAtIntroduction, sha256: sha256Bytes(raw) };
}

async function markerReason(manifestPath) {
  if (manifestPath.split(/[\\/]/u).some((segment) => INVALID_MARKER.test(segment))) {
    return INVALID_MARKER.test(manifestPath) && /INVALID_DRAFT/iu.test(manifestPath)
      ? "MANIFEST_MARKED_INVALID_DRAFT"
      : "MANIFEST_MARKED_SUPERSEDED";
  }
  const names = await readdir(dirname(manifestPath));
  const invalidDraft = names.some((name) => /INVALID_DRAFT/iu.test(name));
  if (invalidDraft) return "MANIFEST_MARKED_INVALID_DRAFT";
  if (names.some((name) => /SUPERSEDED/iu.test(name))) return "MANIFEST_MARKED_SUPERSEDED";
  return null;
}

function requireCompactFreshReadyProof(value, target, indexSha256) {
  const keys = [
    "schema_version", "status", "record_sha256", "index_sha256",
    "integrity_sha256", "audio_lineage_sha256", "authority_closure_sha256"
  ];
  if (!isRecord(value) || Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key)) ||
      value.schema_version !== "baishang-platform-fresh-ready-proof.v1" ||
      value.status !== "VERIFIED_EXISTING_READY" ||
      value.record_sha256 !== canonicalDigest(target) || value.index_sha256 !== indexSha256 ||
      !/^[0-9a-f]{64}$/u.test(value.integrity_sha256 ?? "") ||
      !/^[0-9a-f]{64}$/u.test(value.audio_lineage_sha256 ?? "") ||
      target.reason_code !== `FRESH_SOURCE_MASTER_QC_READY_${value.integrity_sha256.toUpperCase()}` ||
      value.authority_closure_sha256 !== FRESH_READY_AUTHORITY_CLOSURE_SHA256) {
    throw new PlatformBridgeError("FRESH_READY_REPLAY_PROOF_INVALID", "fresh-ready compact proof绑定漂移", 409);
  }
  return value;
}

const LOCAL_EDIT_READY_PROOF_KEYS = Object.freeze([
  "schema_version", "status", "profile", "requested_platforms",
  "record_sha256", "index_sha256", "manifest_semantic_sha256",
  "asset_closure_sha256", "fixed_media_provider_sha256",
  "authority_store_head_sha256", "preview_sha256",
  "ready_registration_performed", "upload_authorized", "publish_authorized",
  "platform_calls", "database_reads", "ledger_reads", "ledger_writes", "external_writes"
]);

function requireCompactLocalEditReadyProof(value, target, indexSha256, manifest) {
  const reason = new RegExp(
    `^${LOCAL_EDIT_READY_WIRE_REASON_PREFIX}([0-9A-F]{64})$`,
    "u"
  ).exec(target.reason_code);
  const expectedPreviewSha256 = reason?.[1].toLowerCase() ?? null;
  if (
    !isRecord(value)
    || Object.keys(value).length !== LOCAL_EDIT_READY_PROOF_KEYS.length
    || LOCAL_EDIT_READY_PROOF_KEYS.some((key) => !Object.hasOwn(value, key))
    || value.schema_version !== LOCAL_EDIT_READY_WIRE_PROOF_SCHEMA
    || value.status !== "VERIFIED_EXISTING_LOCAL_EDIT_READY"
    || value.profile !== LOCAL_EDIT_PROFILE
    || !Array.isArray(value.requested_platforms)
    || value.requested_platforms.length !== LOCAL_EDIT_PLATFORMS.length
    || value.requested_platforms.some((platform, offset) => platform !== LOCAL_EDIT_PLATFORMS[offset])
    || value.record_sha256 !== canonicalDigest(target)
    || value.index_sha256 !== indexSha256
    || value.manifest_semantic_sha256 !== target.manifest_digest
    || value.asset_closure_sha256 !== localEditManifestAssetClosureSha256(manifest)
    || value.fixed_media_provider_sha256 !== LOCAL_EDIT_FIXED_MEDIA_PROVIDER_SHA256
    || !/^[0-9a-f]{64}$/u.test(value.authority_store_head_sha256 ?? "")
    || value.preview_sha256 !== expectedPreviewSha256
    || value.ready_registration_performed !== true
    || value.upload_authorized !== false
    || value.publish_authorized !== false
    || [
      "platform_calls", "database_reads", "ledger_reads", "ledger_writes", "external_writes"
    ].some((key) => value[key] !== 0)
  ) {
    throw new PlatformBridgeError(
      "LOCAL_EDIT_READY_REPLAY_PROOF_INVALID",
      "local-edit READY compact proof绑定或安全边界漂移",
      409
    );
  }
  return value;
}

async function inspectLocalEditReadyTarget(
  workspace,
  target,
  manifestFile,
  verifyExistingLocalEditReady,
  indexSha256
) {
  if (target.supersedes_target_id !== null) {
    return { target, invalid: true, blockers: ["LOCAL_EDIT_READY_SUCCESSOR_UNSUPPORTED"] };
  }
  const reasonPattern = new RegExp(
    `^${LOCAL_EDIT_READY_WIRE_REASON_PREFIX}[0-9A-F]{64}$`,
    "u"
  );
  if (!reasonPattern.test(target.reason_code)) {
    return { target, invalid: true, blockers: ["LOCAL_EDIT_READY_REASON_INVALID"] };
  }
  const manifest = manifestFile.value;
  try {
    assertLocalEditPublishManifest(manifest, {
      package_id: target.package_id,
      source_run_id: target.source_run_id,
      final_video_sha256: target.video_sha256
    });
  } catch {
    return { target, invalid: true, blockers: ["LOCAL_EDIT_MANIFEST_VALIDATION_FAILED"] };
  }
  if (localEditCanonicalSha256(manifest, "local-edit publish manifest") !== target.manifest_digest) {
    return { target, invalid: true, blockers: ["MANIFEST_DIGEST_DRIFT"] };
  }
  const finalAbsolute = resolve(dirname(manifestFile.actual), manifest.final_video.path);
  if (!inside(workspace, finalAbsolute)) {
    return { target, invalid: true, blockers: ["VIDEO_PATH_UNTRUSTED"] };
  }
  try {
    const finalFile = await secureExistingPath(
      workspace,
      relativePosix(workspace, finalAbsolute),
      "local-edit publish target final video"
    );
    if (!finalFile.info.isFile() || await fileDigest(finalFile.actual) !== target.video_sha256) {
      return { target, invalid: true, blockers: ["VIDEO_BYTES_DRIFT"] };
    }
  } catch {
    return { target, invalid: true, blockers: ["VIDEO_BYTES_DRIFT"] };
  }
  if (typeof verifyExistingLocalEditReady !== "function") {
    return { target, invalid: true, blockers: ["LOCAL_EDIT_READY_VERIFIER_UNAVAILABLE"] };
  }
  try {
    const freshReadyProof = requireCompactLocalEditReadyProof(
      await verifyExistingLocalEditReady({ workspace, target, indexSha256, manifest }),
      target,
      indexSha256,
      manifest
    );
    return { target, invalid: false, blockers: [], freshReadyProof };
  } catch (error) {
    const code = error instanceof PlatformBridgeError && [
      "LOCAL_EDIT_READY_REPLAY_REFUSED",
      "LOCAL_EDIT_READY_REPLAY_PROOF_INVALID",
      "LOCAL_EDIT_READY_AUTHORITY_DRIFT",
      "LOCAL_EDIT_READY_MEDIA_DRIFT"
    ].includes(error.code) ? error.code : "LOCAL_EDIT_READY_REPLAY_FAILED";
    return { target, invalid: true, blockers: [code] };
  }
}

async function inspectReadyTarget(
  workspace,
  target,
  inspectLedgerEligibility,
  verifyExistingReady,
  verifyExistingLocalEditReady,
  indexSha256
) {
  let manifestFile;
  try {
    manifestFile = await readJsonFile(workspace, target.manifest_path, "publish target manifest");
  } catch {
    return { target, invalid: true, blockers: ["MANIFEST_MISSING_OR_UNTRUSTED"] };
  }
  try {
    const marker = await markerReason(manifestFile.actual);
    if (marker !== null) return { target, invalid: true, blockers: [marker] };
  } catch {
    return { target, invalid: true, blockers: ["MANIFEST_MARKER_CHECK_FAILED"] };
  }

  const manifest = manifestFile.value;
  if (
    typeof target.reason_code === "string"
    && target.reason_code.startsWith(LOCAL_EDIT_READY_WIRE_REASON_PREFIX)
  ) {
    return inspectLocalEditReadyTarget(
      workspace,
      target,
      manifestFile,
      verifyExistingLocalEditReady,
      indexSha256
    );
  }
  if (!isRecord(manifest) || canonicalDigest(manifest) !== target.manifest_digest) {
    return { target, invalid: true, blockers: ["MANIFEST_DIGEST_DRIFT"] };
  }
  if (manifest.package_id !== target.package_id) {
    return { target, invalid: true, blockers: ["PACKAGE_BINDING_DRIFT"] };
  }
  if (!isRecord(manifest.video) || manifest.video.sha256 !== target.video_sha256 ||
      typeof manifest.video.path !== "string" || !manifest.video.path || isAbsolute(manifest.video.path)) {
    return { target, invalid: true, blockers: ["VIDEO_SHA256_DRIFT"] };
  }
  const videoAbsolute = resolve(dirname(manifestFile.actual), manifest.video.path);
  if (!inside(workspace, videoAbsolute)) {
    return { target, invalid: true, blockers: ["VIDEO_PATH_UNTRUSTED"] };
  }
  try {
    const videoFile = await secureExistingPath(
      workspace,
      relativePosix(workspace, videoAbsolute),
      "publish target video"
    );
    if (!videoFile.info.isFile() || await fileDigest(videoFile.actual) !== target.video_sha256) {
      return { target, invalid: true, blockers: ["VIDEO_BYTES_DRIFT"] };
    }
    if (await validateManifest(workspace, manifest, manifestFile.actual) !== target.manifest_digest) {
      return { target, invalid: true, blockers: ["MANIFEST_DIGEST_DRIFT"] };
    }
  } catch {
    return { target, invalid: true, blockers: ["MANIFEST_VALIDATION_FAILED"] };
  }

  let freshReadyProof;
  try {
    freshReadyProof = requireCompactFreshReadyProof(
      await verifyExistingReady({ workspace, target, indexSha256 }),
      target,
      indexSha256
    );
  } catch (error) {
    const code = error instanceof PlatformBridgeError && [
      "FRESH_READY_AUTHORITY_DRIFT", "FRESH_READY_REPLAY_TIMEOUT",
      "FRESH_READY_REPLAY_REFUSED", "FRESH_READY_REPLAY_PROOF_INVALID",
      "FRESH_READY_PYTHON_RUNTIME_DRIFT"
    ].includes(error.code) ? error.code : "FRESH_READY_REPLAY_FAILED";
    return { target, invalid: true, blockers: [code] };
  }

  let ledger;
  try {
    ledger = inspectLedgerEligibility({
      packageId: target.package_id,
      packageDigest: target.manifest_digest,
      assetSha256: target.video_sha256,
      platformAccounts: Object.fromEntries(PLATFORMS.map((platform) => [
        platform,
        manifest.platforms[platform].account
      ]))
    });
  } catch {
    return { target, invalid: true, blockers: ["HOST_LEDGER_READ_FAILED"] };
  }
  const blockers = [];
  if (ledger?.packageConsumed === true) blockers.push("PACKAGE_ALREADY_CONSUMED");
  if (Array.isArray(ledger?.assetClaimedPlatforms) && ledger.assetClaimedPlatforms.length > 0) {
    blockers.push("ASSET_ALREADY_CLAIMED");
  }
  if (!isRecord(ledger) || typeof ledger.packageConsumed !== "boolean" ||
      !Array.isArray(ledger.assetClaimedPlatforms) || ledger.assetClaimedPlatforms.some((platform) => !PLATFORMS.includes(platform))) {
    return { target, invalid: true, blockers: ["HOST_LEDGER_READ_FAILED"] };
  }
  return { target, invalid: false, blockers, freshReadyProof };
}

/**
 * Resolve, but never create or publish, one explicit fresh target. All inputs
 * are Host-owned: callers cannot supply an index path, account or asset hash.
 */
export async function resolvePublishTarget({
  workspaceRoot,
  inspectLedgerEligibility,
  verifyExistingReady = verifyExistingReadyTarget,
  verifyExistingLocalEditReady = null,
  verifyRuntimeBeforeRead = verifyFreshReadyRuntimeBeforeRead
}) {
  if (typeof inspectLedgerEligibility !== "function" || typeof verifyExistingReady !== "function" ||
      typeof verifyRuntimeBeforeRead !== "function") {
    return resolution("NO_FRESH_PUBLISH_TARGET", ["HOST_LEDGER_READ_FAILED"]);
  }
  let workspace;
  let index;
  try {
    workspace = await secureWorkspace(workspaceRoot);
    index = await readPublishTargetIndex(workspace);
  } catch (error) {
    return invalidIndexResult();
  }

  const superseded = new Set(index.records
    .map((record) => record.supersedes_target_id)
    .filter((targetId) => targetId !== null));
  const ready = [...index.latest.values()].filter((target) => target.state === "READY" && !superseded.has(target.target_id));
  const latestTerminalByPackage = new Map(
    [...index.latest.values()]
      .filter((target) => target.state === "TERMINAL")
      .map((target) => [target.package_id, target])
  );
  const latestTerminalVideoDigests = new Set(
    [...index.latest.values()]
      .filter((target) => target.state === "TERMINAL")
      .map((target) => target.video_sha256)
  );
  if (ready.length === 0) {
    return resolution(
      "NO_FRESH_PUBLISH_TARGET",
      [latestTerminalByPackage.size > 0 ? "NEW_ASSET_VERSION_REQUIRED" : "NO_READY_TARGET"]
    );
  }
  if (ready.length > 1) {
    return resolution("PUBLISH_TARGET_AMBIGUOUS", ["MULTIPLE_READY_TARGETS"]);
  }
  const localEditRoute = typeof ready[0].reason_code === "string"
    && ready[0].reason_code.startsWith(LOCAL_EDIT_READY_WIRE_REASON_PREFIX);
  if (!localEditRoute) {
    try {
      await verifyRuntimeBeforeRead({ workspace });
    } catch (error) {
      if (error instanceof PlatformBridgeError && [
        "FRESH_READY_PYTHON_RUNTIME_DRIFT", "FRESH_READY_AUTHORITY_DRIFT",
        "FRESH_READY_SANDBOX_INVALID"
      ].includes(error.code)) {
        return resolution("NO_FRESH_PUBLISH_TARGET", [error.code]);
      }
      return invalidIndexResult();
    }
  }
  const inspected = [];
  for (const target of ready) {
    if (latestTerminalByPackage.has(target.package_id)) {
      inspected.push({ target, invalid: true, blockers: ["TERMINAL_PACKAGE_REUSE_BLOCKED"] });
      continue;
    }
    if (latestTerminalVideoDigests.has(target.video_sha256)) {
      inspected.push({
        target,
        invalid: true,
        blockers: ["NEW_ASSET_VERSION_REQUIRED", "TERMINAL_ASSET_REUSE_BLOCKED"]
      });
      continue;
    }
    if (target.supersedes_target_id !== null) {
      if (
        typeof target.reason_code === "string"
        && target.reason_code.startsWith(LOCAL_EDIT_READY_WIRE_REASON_PREFIX)
      ) {
        inspected.push({
          target,
          invalid: true,
          blockers: ["LOCAL_EDIT_READY_SUCCESSOR_UNSUPPORTED"]
        });
        continue;
      }
      const predecessor = index.latest.get(target.supersedes_target_id) ?? null;
      if (index.predecessorTerminalAtIntroduction.get(target.target_id) !== true ||
          predecessor === null || predecessor.state !== "TERMINAL" ||
          target.source_run_id !== predecessor.source_run_id ||
          target.package_id === predecessor.package_id ||
          target.video_sha256 === predecessor.video_sha256) {
        inspected.push({ target, invalid: true, blockers: ["TERMINAL_SUPERSESSION_LINEAGE_INVALID"] });
        continue;
      }
    }
    inspected.push(await inspectReadyTarget(
      workspace,
      target,
      inspectLedgerEligibility,
      verifyExistingReady,
      verifyExistingLocalEditReady,
      index.sha256
    ));
  }
  const invalid = inspected.filter((item) => item.invalid);
  if (invalid.length > 0) {
    return resolution("NO_FRESH_PUBLISH_TARGET", invalid.flatMap((item) => item.blockers));
  }
  const eligible = inspected.filter((item) => item.blockers.length === 0);
  if (eligible.length === 1) {
    let after;
    try {
      after = await readPublishTargetIndex(workspace);
    } catch {
      return invalidIndexResult();
    }
    if (after.sha256 !== index.sha256) {
      return resolution("NO_FRESH_PUBLISH_TARGET", ["PUBLISH_TARGET_INDEX_CHANGED_DURING_REPLAY"]);
    }
    return resolution(
      "UNIQUE_READY",
      ["UNIQUE_READY_TARGET"],
      eligible[0].target,
      eligible[0].freshReadyProof
    );
  }
  return resolution(
    "NO_FRESH_PUBLISH_TARGET",
    inspected.flatMap((item) => item.blockers.length > 0 ? item.blockers : ["NO_ELIGIBLE_TARGET"])
  );
}
