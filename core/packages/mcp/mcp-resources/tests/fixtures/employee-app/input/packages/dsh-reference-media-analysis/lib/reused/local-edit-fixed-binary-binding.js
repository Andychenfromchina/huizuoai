import { createHash, randomBytes } from "node:crypto";
import { runOwnedProcess, assertNotCancelled } from "./local-edit-process-lifecycle.js";
import { constants as fsConstants, lstatSync, realpathSync } from "node:fs";
import { mkdtemp, open, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, resolve } from "node:path";
import { resolveMediaRuntime } from "../runtime-service.js";

const SHA256 = /^[0-9a-f]{64}$/u;
const READ_SIZE = 1024 * 1024;
const NATIVE_HELPER_BOOTSTRAP = Symbol("native helper bootstrap");
const privateHelperExecutions = new WeakMap();

export const LOCAL_EDIT_FIXED_BINARY_CLEANUP_DEPENDENCY = Object.freeze({
  executable: "@baishang-ai/dsh-media-runtime-darwin-arm64/bin/baishang-media-helper",
  target: "darwin-arm64",
  operation: "quarantine-root",
  primitive: "renameatx_np(HELD_BASE_FD,RENAME_EXCL|RENAME_NOFOLLOW_ANY|RENAME_RESOLVE_BENEATH)",
  helper_sha256_source: "RESOLVED_RUNTIME_MANIFEST_VERIFIED_BEFORE_EACH_INVOCATION",
  timeout_ms: 5_000,
  status: "EMBEDDED_NATIVE_HELPER_CANDIDATE_NOT_PRODUCTION_ACCEPTED",
});

export class LocalEditFixedBinaryBindingError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LocalEditFixedBinaryBindingError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new LocalEditFixedBinaryBindingError(code, message);
}

function noFollowFlags(flags) {
  if (!Number.isInteger(fsConstants.O_NOFOLLOW)) {
    fail("LOCAL_EDIT_FIXED_BINARY_UNSUPPORTED", "O_NOFOLLOW is required");
  }
  return flags | fsConstants.O_NOFOLLOW | (fsConstants.O_CLOEXEC ?? 0);
}

function directoryFlags() {
  if (!Number.isInteger(fsConstants.O_DIRECTORY)) {
    fail("LOCAL_EDIT_FIXED_BINARY_UNSUPPORTED", "O_DIRECTORY is required");
  }
  return noFollowFlags(fsConstants.O_RDONLY | fsConstants.O_DIRECTORY);
}

function directoryIdentity(info) {
  return {
    dev: info.dev,
    ino: info.ino,
    mode: info.mode,
    uid: info.uid,
    gid: info.gid,
  };
}

function fileIdentity(info) {
  return {
    dev: info.dev,
    ino: info.ino,
    mode: info.mode,
    nlink: info.nlink,
    uid: info.uid,
    gid: info.gid,
    size: info.size,
    mtimeMs: info.mtimeMs,
    ctimeMs: info.ctimeMs,
  };
}

function sameIdentity(left, right) {
  return Object.keys(left).every((key) => left[key] === right[key]);
}

function sameFileObject(left, right) {
  return ["dev", "ino", "uid", "gid"].every((key) => left[key] === right[key]);
}

async function digestHandle(handle, size, label) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(Math.min(READ_SIZE, Math.max(size, 1)));
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
    if (bytesRead < 1) fail("LOCAL_EDIT_FIXED_BINARY_DRIFT", `${label} truncated while held`);
    hash.update(buffer.subarray(0, bytesRead));
    offset += bytesRead;
  }
  return hash.digest("hex");
}

async function assertDirectoryBinding(directory, label) {
  const pathname = lstatSync(directory.path);
  const held = await directory.handle.stat();
  if (
    !pathname.isDirectory()
    || pathname.isSymbolicLink()
    || realpathSync(directory.path) !== directory.path
    || !sameIdentity(directory.identity, directoryIdentity(pathname))
    || !sameIdentity(directory.identity, directoryIdentity(held))
  ) {
    fail("LOCAL_EDIT_FIXED_BINARY_DRIFT", `${label} directory identity changed`);
  }
}

function assertAbsent(path, label) {
  try {
    lstatSync(path);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  fail("LOCAL_EDIT_FIXED_BINARY_TEMP_INVALID", `${label} unexpectedly exists`);
}

async function renameNoReplace(source, destination, baseBinding, rootBinding, label, privateHelper) {
  if (process.platform !== "darwin") {
    fail("LOCAL_EDIT_FIXED_BINARY_UNSUPPORTED", `${label} requires Darwin renameatx_np no-replace flags`);
  }
  const sourceName = basename(source);
  const destinationName = basename(destination);
  if (
    dirname(source) !== baseBinding.path
    || dirname(destination) !== baseBinding.path
    || !/^[A-Za-z0-9._-]{1,255}$/u.test(sourceName)
    || !/^[A-Za-z0-9._-]{1,255}$/u.test(destinationName)
    || sourceName === "."
    || sourceName === ".."
    || destinationName === "."
    || destinationName === ".."
  ) {
    fail("LOCAL_EDIT_FIXED_BINARY_TEMP_INVALID", `${label} quarantine names must be direct safe basenames`);
  }
  const invocation = {
    operation: "quarantine-root",
    names: [sourceName, destinationName],
    fds: [baseBinding.handle.fd, rootBinding.handle.fd],
  };
  const result = privateHelper === undefined
    ? await invokePinnedMediaHelper(invocation)
    : await privateHelper(invocation);
  if (result.error !== undefined || result.status !== 0) {
    fail(
      "LOCAL_EDIT_FIXED_BINARY_TEMP_INVALID",
      `${label} no-replace quarantine failed: ${result.error?.message ?? result.stderr?.trim() ?? result.status}`,
    );
  }
}

async function quarantinePrivateRoot({ baseBinding, rootBinding, label, checkpoint, privateHelper }) {
  await assertDirectoryBinding(baseBinding, `${label} temp base pre-quarantine CAS`);
  await assertDirectoryBinding(rootBinding, `${label} private root pre-quarantine CAS`);
  const quarantinePath = `${rootBinding.path}.cleanup-${randomBytes(16).toString("hex")}`;
  assertAbsent(quarantinePath, `${label} cleanup quarantine`);
  if (checkpoint !== undefined) checkpoint({ phase: "before-quarantine-rename", quarantinePath });
  await renameNoReplace(rootBinding.path, quarantinePath, baseBinding, rootBinding, label, privateHelper);
  await baseBinding.handle.sync();
  assertAbsent(rootBinding.path, `${label} original private root after quarantine`);
  const quarantined = lstatSync(quarantinePath);
  const held = await rootBinding.handle.stat();
  if (
    !quarantined.isDirectory()
    || quarantined.isSymbolicLink()
    || !sameIdentity(rootBinding.identity, directoryIdentity(quarantined))
    || !sameIdentity(rootBinding.identity, directoryIdentity(held))
  ) {
    fail("LOCAL_EDIT_FIXED_BINARY_DRIFT", `${label} quarantine did not preserve the held private root`);
  }
  rootBinding.path = quarantinePath;
  await assertDirectoryBinding(rootBinding, `${label} quarantined private root CAS`);
  return quarantinePath;
}

async function removeQuarantinedPrivateRoot({ baseBinding, rootBinding, label }) {
  await assertDirectoryBinding(baseBinding, `${label} temp base pre-remove CAS`);
  await assertDirectoryBinding(rootBinding, `${label} quarantined private root pre-remove CAS`);
  const quarantinePath = rootBinding.path;
  const beforeRemove = lstatSync(quarantinePath);
  const heldBeforeRemove = await rootBinding.handle.stat();
  if (
    !sameIdentity(rootBinding.identity, directoryIdentity(beforeRemove))
    || !sameIdentity(rootBinding.identity, directoryIdentity(heldBeforeRemove))
  ) {
    fail("LOCAL_EDIT_FIXED_BINARY_DRIFT", `${label} quarantine changed before removal`);
  }
  await rmdir(quarantinePath);
  await baseBinding.handle.sync();
  assertAbsent(quarantinePath, `${label} quarantine after removal`);
  const heldAfterRemove = await rootBinding.handle.stat();
  if (!sameIdentity(rootBinding.identity, directoryIdentity(heldAfterRemove))) {
    fail("LOCAL_EDIT_FIXED_BINARY_DRIFT", `${label} removed private root handle changed`);
  }
  await rootBinding.handle.close();
  await assertDirectoryBinding(baseBinding, `${label} temp base post-cleanup CAS`);
  await baseBinding.handle.close();
}

function parentPaths(path) {
  const root = parse(path).root;
  const paths = [root];
  let current = root;
  for (const part of dirname(path).slice(root.length).split("/").filter(Boolean)) {
    current = resolve(current, part);
    paths.push(current);
  }
  return paths;
}

/**
 * Bind one executable and every parent directory by held file descriptors.
 * This internal helper is read-only and is intentionally not a package export.
 */
export async function openPinnedExecutableBinding({ path, sha256, label, [NATIVE_HELPER_BOOTSTRAP]: helperBootstrap = false }) {
  if (
    typeof path !== "string"
    || !isAbsolute(path)
    || resolve(path) !== path
    || path.includes("\0")
    || typeof label !== "string"
    || !/^[a-z][a-z0-9_-]{1,31}$/u.test(label)
    || typeof sha256 !== "string"
    || !SHA256.test(sha256)
  ) {
    fail("LOCAL_EDIT_FIXED_BINARY_SPEC_INVALID", "pinned executable spec is invalid");
  }

  const directories = [];
  let binaryHandle;
  try {
    for (const directoryPath of parentPaths(path)) {
      const before = lstatSync(directoryPath);
      const canonical = realpathSync(directoryPath);
      if (!before.isDirectory() || before.isSymbolicLink() || canonical !== directoryPath) {
        fail("LOCAL_EDIT_FIXED_BINARY_PATH_INVALID", `${label} parent chain is not canonical`);
      }
      const handle = await open(directoryPath, directoryFlags());
      const held = await handle.stat();
      if (!held.isDirectory() || !sameIdentity(directoryIdentity(before), directoryIdentity(held))) {
        await handle.close();
        fail("LOCAL_EDIT_FIXED_BINARY_DRIFT", `${label} parent changed while opened`);
      }
      directories.push({ path: directoryPath, handle, identity: directoryIdentity(held) });
    }

    const before = lstatSync(path);
    if (
      !before.isFile()
      || before.isSymbolicLink()
      || before.nlink !== 1
      || (before.mode & 0o111) === 0
    ) {
      fail("LOCAL_EDIT_FIXED_BINARY_PATH_INVALID", `${label} must be one executable non-hardlinked regular file`);
    }
    binaryHandle = await open(path, noFollowFlags(fsConstants.O_RDONLY));
    const opened = await binaryHandle.stat();
    const openedIdentity = fileIdentity(opened);
    if (!opened.isFile() || !sameIdentity(fileIdentity(before), openedIdentity)) {
      fail("LOCAL_EDIT_FIXED_BINARY_DRIFT", `${label} changed while opened`);
    }
    if (await digestHandle(binaryHandle, opened.size, label) !== sha256) {
      fail("LOCAL_EDIT_FIXED_BINARY_SHA_MISMATCH", `${label} SHA-256 does not match the fixed pin`);
    }

    let closed = false;
    return Object.freeze({
      path,
      sha256,
      size: opened.size,
      identity: Object.freeze({ ...openedIdentity }),
      async assertDarwinArm64() {
        const header = Buffer.alloc(16);
        const { bytesRead } = await binaryHandle.read(header, 0, header.length, 0);
        if (process.platform !== "darwin" || process.arch !== "arm64" || bytesRead !== header.length
          || header.readUInt32LE(0) !== 0xfeedfacf || header.readUInt32LE(4) !== 0x0100000c
          || header.readUInt32LE(12) !== 2) {
          fail("LOCAL_EDIT_FIXED_BINARY_UNSUPPORTED", `${label} requires a thin darwin-arm64 Mach-O executable`);
        }
      },
      async createPrivateExecutionCopy({ tempRoot } = {}) {
        if (closed) fail("LOCAL_EDIT_FIXED_BINARY_CLOSED", `${label} binding is closed`);
        let baseHandle;
        let baseBinding;
        let rootHandle;
        let rootBinding;
        let copyPath;
        let writeHandle;
        let copyHandle;
        let createdFileIdentity;
        try {
          // Optional root is Host-only. Keep existing callers on their current tmpdir.
          if (tempRoot !== undefined && (typeof tempRoot !== "string" || !isAbsolute(tempRoot)
              || resolve(tempRoot) !== tempRoot || realpathSync(tempRoot) !== tempRoot))
            fail("LOCAL_EDIT_FIXED_BINARY_TEMP_INVALID", "Host temp root must be canonical");
          const canonicalTemp = realpathSync(tempRoot ?? tmpdir());
          const baseBefore = lstatSync(canonicalTemp);
          if (!baseBefore.isDirectory() || baseBefore.isSymbolicLink()
              || (tempRoot !== undefined && (baseBefore.uid !== process.getuid() || (baseBefore.mode & 0o777) !== 0o700))) {
            fail("LOCAL_EDIT_FIXED_BINARY_TEMP_INVALID", `${label} temp base is invalid`);
          }
          baseHandle = await open(canonicalTemp, directoryFlags());
          const baseHeld = await baseHandle.stat();
          if (!baseHeld.isDirectory() || !sameIdentity(directoryIdentity(baseBefore), directoryIdentity(baseHeld))) {
            fail("LOCAL_EDIT_FIXED_BINARY_DRIFT", `${label} temp base changed while opened`);
          }
          baseBinding = {
            path: canonicalTemp,
            handle: baseHandle,
            identity: directoryIdentity(baseHeld),
          };
          await assertDirectoryBinding(baseBinding, `${label} temp base START CAS`);

          const rootNonce = randomBytes(32).toString("hex");
          const rootPath = await mkdtemp(join(canonicalTemp, `baishang-${label}-exec-${rootNonce}-`));
          await assertDirectoryBinding(baseBinding, `${label} temp base POST_MKDTEMP CAS`);
          const rootBefore = lstatSync(rootPath);
          rootHandle = await open(rootPath, directoryFlags());
          const rootHeld = await rootHandle.stat();
          const rootAfter = lstatSync(rootPath);
          const rootIdentity = directoryIdentity(rootHeld);
          if (
            !rootBefore.isDirectory()
            || rootBefore.isSymbolicLink()
            || !rootHeld.isDirectory()
            || !rootAfter.isDirectory()
            || rootAfter.isSymbolicLink()
            || realpathSync(rootPath) !== rootPath
            || (rootHeld.mode & 0o777) !== 0o700
            || (typeof process.geteuid === "function" && rootHeld.uid !== process.geteuid())
            || !sameIdentity(directoryIdentity(rootBefore), rootIdentity)
            || !sameIdentity(rootIdentity, directoryIdentity(rootAfter))
          ) {
            fail("LOCAL_EDIT_FIXED_BINARY_TEMP_INVALID", `${label} private temp root identity or mode is invalid`);
          }
          rootBinding = { path: rootPath, handle: rootHandle, identity: rootIdentity };
          await assertDirectoryBinding(rootBinding, `${label} private temp root START CAS`);
          copyPath = join(rootPath, label);

          writeHandle = await open(
            copyPath,
            noFollowFlags(fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL),
            0o500,
          );
          const createdFile = await writeHandle.stat();
          createdFileIdentity = fileIdentity(createdFile);
          if (!createdFile.isFile() || createdFile.nlink !== 1) {
            fail("LOCAL_EDIT_FIXED_BINARY_TEMP_INVALID", `${label} private copy creation did not bind one file`);
          }
          const buffer = Buffer.allocUnsafe(READ_SIZE);
          let offset = 0;
          while (offset < opened.size) {
            const { bytesRead } = await binaryHandle.read(
              buffer,
              0,
              Math.min(buffer.length, opened.size - offset),
              offset,
            );
            if (bytesRead < 1) fail("LOCAL_EDIT_FIXED_BINARY_DRIFT", `${label} source copy truncated`);
            const { bytesWritten } = await writeHandle.write(buffer, 0, bytesRead, offset);
            if (bytesWritten !== bytesRead) {
              fail("LOCAL_EDIT_FIXED_BINARY_TEMP_INVALID", `${label} private copy write was partial`);
            }
            offset += bytesRead;
          }
          await writeHandle.sync();
          await writeHandle.chmod(0o500);
          await writeHandle.sync();
          await rootHandle.sync();
          await writeHandle.close();
          writeHandle = undefined;

          const beforeCopy = lstatSync(copyPath);
          if (
            !beforeCopy.isFile()
            || beforeCopy.isSymbolicLink()
            || beforeCopy.nlink !== 1
            || (beforeCopy.mode & 0o777) !== 0o500
          ) {
            fail("LOCAL_EDIT_FIXED_BINARY_TEMP_INVALID", `${label} private copy mode or identity is invalid`);
          }
          copyHandle = await open(copyPath, noFollowFlags(fsConstants.O_RDONLY));
          const openedCopy = await copyHandle.stat();
          const copyIdentity = fileIdentity(openedCopy);
          if (
            !openedCopy.isFile()
            || openedCopy.nlink !== 1
            || !sameFileObject(createdFileIdentity, copyIdentity)
            || !sameIdentity(fileIdentity(beforeCopy), copyIdentity)
            || await digestHandle(copyHandle, openedCopy.size, `${label}-execution-copy`) !== sha256
          ) {
            fail("LOCAL_EDIT_FIXED_BINARY_TEMP_INVALID", `${label} private copy bytes drifted`);
          }
          await assertDirectoryBinding(rootBinding, `${label} private execution copy START CAS`);
          let copyClosed = false;
          const disposePreservingResidue = async () => {
            if (copyClosed) return [];
            copyClosed = true;
            const closeErrors = [];
            for (const handleName of ["copyHandle", "rootHandle", "baseHandle"]) {
              const handle = { copyHandle, rootHandle, baseHandle }[handleName];
              if (handle === undefined) continue;
              try {
                await handle.close();
              } catch (closeError) {
                closeErrors.push(closeError);
              }
              if (handleName === "copyHandle") copyHandle = undefined;
              if (handleName === "rootHandle") rootHandle = undefined;
              if (handleName === "baseHandle") baseHandle = undefined;
            }
            return closeErrors;
          };
          return Object.freeze({
            path: copyPath,
            sha256,
            scope: "TEMP_EXECUTION_COPY_ONLY_NOT_DISTRIBUTED_NOT_EMBEDDED_NOT_PRODUCTION_ELIGIBLE",
            async assertEndCas() {
              if (copyClosed) fail("LOCAL_EDIT_FIXED_BINARY_CLOSED", `${label} private copy is closed`);
              await assertDirectoryBinding(baseBinding, `${label} private temp base END CAS`);
              await assertDirectoryBinding(rootBinding, `${label} private execution copy END CAS`);
              const pathname = lstatSync(copyPath);
              const held = await copyHandle.stat();
              if (
                !pathname.isFile()
                || pathname.isSymbolicLink()
                || !sameIdentity(copyIdentity, fileIdentity(pathname))
                || !sameIdentity(copyIdentity, fileIdentity(held))
                || await digestHandle(copyHandle, openedCopy.size, `${label}-execution-copy`) !== sha256
              ) {
                fail("LOCAL_EDIT_FIXED_BINARY_DRIFT", `${label} private execution copy changed`);
              }
              return true;
            },
            async cleanup(checkpoint) {
              if (copyClosed) return;
              try {
                if (checkpoint !== undefined && typeof checkpoint !== "function") {
                  fail("LOCAL_EDIT_FIXED_BINARY_TEMP_INVALID", `${label} cleanup checkpoint must be a function`);
                }
                await this.assertEndCas();
                const quarantinePath = await quarantinePrivateRoot({
                  baseBinding,
                  rootBinding,
                  label,
                  checkpoint,
                  privateHelper: privateHelperExecutions.get(this),
                });
                const quarantinedCopyPath = join(quarantinePath, label);
                const pathname = lstatSync(quarantinedCopyPath);
                const held = await copyHandle.stat();
                if (
                  !pathname.isFile()
                  || pathname.isSymbolicLink()
                  || pathname.nlink !== 1
                  || held.nlink !== 1
                  || !sameIdentity(copyIdentity, fileIdentity(pathname))
                  || !sameIdentity(copyIdentity, fileIdentity(held))
                ) {
                  fail("LOCAL_EDIT_FIXED_BINARY_DRIFT", `${label} quarantined private copy changed before unlink`);
                }
                await unlink(quarantinedCopyPath);
                await rootHandle.sync();
                assertAbsent(quarantinedCopyPath, `${label} quarantined private copy after unlink`);
                await copyHandle.close();
                copyHandle = undefined;
                await removeQuarantinedPrivateRoot({ baseBinding, rootBinding, label });
                rootHandle = undefined;
                baseHandle = undefined;
                copyClosed = true;
              } catch (error) {
                const closeErrors = await disposePreservingResidue();
                if (closeErrors.length > 0) {
                  Object.defineProperty(error, "closeErrors", {
                    value: Object.freeze(closeErrors),
                    enumerable: false,
                  });
                }
                throw error;
              }
            },
            async abandonAfterDrift() {
              const closeErrors = await disposePreservingResidue();
              if (closeErrors.length > 0) throw closeErrors[0];
            },
          });
        } catch (error) {
          const cleanupErrors = [];
          try {
            // A partial helper copy cannot safely clean itself. Preserve the owned residue
            // and close its handles; never recursively bootstrap another failing helper.
            if (!helperBootstrap && rootBinding !== undefined && baseBinding !== undefined) {
              const quarantinePath = await quarantinePrivateRoot({ baseBinding, rootBinding, label });
              copyPath = join(quarantinePath, label);
              const heldFileHandle = copyHandle ?? writeHandle;
              if (heldFileHandle !== undefined && createdFileIdentity !== undefined) {
                const residue = lstatSync(copyPath);
                const heldResidue = await heldFileHandle.stat();
                if (
                  !residue.isFile()
                  || residue.isSymbolicLink()
                  || residue.nlink !== 1
                  || heldResidue.nlink !== 1
                  || !sameFileObject(createdFileIdentity, fileIdentity(residue))
                  || !sameFileObject(createdFileIdentity, fileIdentity(heldResidue))
                ) {
                  fail("LOCAL_EDIT_FIXED_BINARY_DRIFT", `${label} failed-copy residue is unsafe to unlink`);
                }
                await unlink(copyPath);
                await rootHandle.sync();
                assertAbsent(copyPath, `${label} failed-copy residue after unlink`);
              } else {
                assertAbsent(copyPath, `${label} failed-copy residue without a held file`);
              }
              if (writeHandle !== undefined) {
                await writeHandle.close();
                writeHandle = undefined;
              }
              if (copyHandle !== undefined) {
                await copyHandle.close();
                copyHandle = undefined;
              }
              await removeQuarantinedPrivateRoot({ baseBinding, rootBinding, label });
              rootHandle = undefined;
              baseHandle = undefined;
            }
          } catch (cleanupError) {
            cleanupErrors.push(cleanupError);
          }
          for (const handle of [writeHandle, copyHandle, rootHandle, baseHandle]) {
            if (handle === undefined) continue;
            try {
              await handle.close();
            } catch (closeError) {
              cleanupErrors.push(closeError);
            }
          }
          if (cleanupErrors.length > 0) {
            Object.defineProperty(error, "cleanupErrors", {
              value: Object.freeze(cleanupErrors),
              enumerable: false,
            });
          }
          throw error;
        }
      },
      async assertEndCas() {
        if (closed) fail("LOCAL_EDIT_FIXED_BINARY_CLOSED", `${label} binding is closed`);
        for (const directory of directories) await assertDirectoryBinding(directory, `${label} parent END CAS`);
        const pathname = lstatSync(path);
        const held = await binaryHandle.stat();
        if (
          !pathname.isFile()
          || pathname.isSymbolicLink()
          || !sameIdentity(openedIdentity, fileIdentity(pathname))
          || !sameIdentity(openedIdentity, fileIdentity(held))
          || await digestHandle(binaryHandle, opened.size, label) !== sha256
        ) {
          fail("LOCAL_EDIT_FIXED_BINARY_DRIFT", `${label} identity or bytes changed at END CAS`);
        }
        return true;
      },
      async close() {
        if (closed) return;
        closed = true;
        try {
          await binaryHandle.close();
        } finally {
          for (const directory of [...directories].reverse()) await directory.handle.close();
        }
      },
    });
  } catch (error) {
    if (binaryHandle !== undefined) await binaryHandle.close();
    for (const directory of [...directories].reverse()) await directory.handle.close();
    throw error;
  }
}

/** Package-private fixed primitives. Runtime resolution is the only helper source. */
export async function invokePinnedMediaHelper({ operation, names = [], fds, signal }) {
  if ((operation !== "rewind-fd3" && operation !== "quarantine-root")
    || !Array.isArray(names) || !Array.isArray(fds)
    || names.some((name) => typeof name !== "string" || !/^[A-Za-z0-9._-]{1,255}$/u.test(name))
    || fds.some((fd) => !Number.isSafeInteger(fd) || fd < 0)
    || (operation === "rewind-fd3" && (names.length !== 0 || fds.length !== 1))
    || (operation === "quarantine-root" && (names.length !== 2 || fds.length !== 2))) {
    fail("LOCAL_EDIT_FIXED_MEDIA_HELPER_INVALID", "native helper invocation is not an allowed fixed primitive");
  }
  assertNotCancelled(signal);
  const runtime = await resolveMediaRuntime();
  assertNotCancelled(signal);
  const binding = await openPinnedExecutableBinding({
    path: runtime.helper.path, sha256: runtime.helper.sha256, label: "media-helper",
    [NATIVE_HELPER_BOOTSTRAP]: true,
  });
  let copy;
  let primaryError;
  try {
    await binding.assertDarwinArm64();
    copy = await binding.createPrivateExecutionCopy();
    const execute = async (invocation, executionSignal) => {
      const result = await runOwnedProcess({ executable: copy.path,
        args: [invocation.operation, ...invocation.names], fds: invocation.fds,
        timeoutMs: 5_000, stdoutLimit: 64 * 1024, stderrLimit: 64 * 1024, label: "media-helper", signal: executionSignal });
      return { status: 0, stdout: result.stdout.toString("utf8"), stderr: result.stderr.toString("utf8") };
    };
    // The helper quarantines its own private copy using the already-validated image.
    // This module-private binding avoids a recursive helper bootstrap during cleanup.
    privateHelperExecutions.set(copy, execute);
    await binding.assertEndCas();
    await copy.assertEndCas();
    const result = await execute({ operation, names, fds }, signal);
    await copy.assertEndCas();
    await binding.assertEndCas();
    assertNotCancelled(signal);
    return result;
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    let cleanupError;
    try {
      if (primaryError?.code === "LOCAL_EDIT_FIXED_MEDIA_PROCESS_KILL_FAILED") await copy?.abandonAfterDrift();
      else await copy?.cleanup();
    } catch (error) { cleanupError = error; }
    try { await binding.close(); } catch (error) { cleanupError ??= error; }
    if (copy !== undefined) privateHelperExecutions.delete(copy);
    if (cleanupError !== undefined) {
      if (primaryError !== undefined) {
        Object.defineProperty(primaryError, "helperCleanupError", { value: cleanupError, enumerable: false });
      } else throw cleanupError;
    }
    if (primaryError === undefined) assertNotCancelled(signal);
  }
}
