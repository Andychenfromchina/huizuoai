#!/usr/bin/env python3
"""Offline ASR worker; runtime pins come only from the Host adapter.

Trust boundary: macOS, dyld/system libraries, the CPython bootstrap and the Host
which pins/starts this worker are already trusted. In-process checks cannot
attest code executed before this file or defeat concurrent same-user/OS writes.
The manifest fixes the regular framework/vendor files, not all of macOS.
"""
import argparse
import copy
from datetime import datetime
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import re
import runpy
import signal
import stat
import sys
import sysconfig
import time

MODEL_SHA256 = "9ecf779972d90ba49c06d968637d720dd632c55bbf19d441fb42bf17a411e794"
HEX = re.compile(r"[a-f0-9]{64}")
NORMALIZE_FAILURES = {"ASR_RESULT_INVALID", "ASR_RESULT_TEXT_INVALID", "ASR_WORD_TIMESTAMPS_MISSING",
    "ASR_TIMESTAMPS_INVALID", "ASR_WORD_TIMESTAMPS_INVALID", "ASR_WORD_PROBABILITY_INVALID",
    "ASR_TIMING_GROUPS_CONFLICT", "ASR_WINDOW_TIMESTAMP_OUT_OF_RANGE"}
NORMALIZATION_REVISION = "WHISPER_SHARED_BOUNDARY_V2"
DIAGNOSTIC_CONSTRAINTS = {"object required", "str required", "list required",
    "no control characters", "nonempty text requires timed words", "finite number required; boolean excluded",
    "start >= 0", "end >= start", "end > start", "segment start >= previous segment end minus 1e-8",
    "nonblank string, at most 4096 characters, no control characters",
    "word start >= previous word end minus 1e-8", "finite number in [0, 1]; boolean excluded",
    "zero-duration words require an adjacent positive interval with an exact shared boundary in the same segment",
    "grouped word at most 4096 characters", "existing timing_groups must not be overwritten"}


def safe_diagnostic(value, code):
    keys = {"schemaVersion", "reason", "stage", "segmentIndex", "wordIndex", "indexSpace", "field", "actual", "constraint"}
    if (not isinstance(value, dict) or set(value) != keys or type(value["schemaVersion"]) is not int
            or value["schemaVersion"] != 1 or value["reason"] != code or code not in NORMALIZE_FAILURES
            or value["stage"] not in ("TRANSCRIPT_VALIDATING", "TIMESTAMP_NORMALIZATION")
            or value["indexSpace"] != "ORIGINAL_ASR_SEGMENT_WORDS"
            or value["field"] not in ("result", "text", "segments", "segment", "words", "word", "start", "end", "probability", "timing_groups")
            or any(index is not None and (type(index) is not int or not 0 <= index <= 9007199254740991)
                   for index in (value["segmentIndex"], value["wordIndex"]))):
        return None
    actual = value["actual"]
    safe_actual = actual is None or type(actual) is bool
    if type(actual) in (int, float):
        safe_actual = abs(actual) <= 1e100 and math.isfinite(actual)
    elif isinstance(actual, dict):
        safe_actual = (set(actual) == {"type", "finite"} and actual["type"] == "number" and type(actual["finite"]) is bool
            or set(actual) == {"type", "length"} and actual["type"] in ("string", "array", "object")
               and type(actual["length"]) is int and 0 <= actual["length"] <= 9007199254740991
            or actual == {"type": "unsupported"})
    constraint = value["constraint"]
    if not safe_actual or not isinstance(constraint, str) or len(constraint) > 192:
        return None
    window = re.fullmatch(r"end <= sampled window duration ([0-9]+(?:\.[0-9]+)?(?:e[+-]?[0-9]+)?) seconds", constraint)
    if constraint not in DIAGNOSTIC_CONSTRAINTS and not (window and math.isfinite(float(window[1])) and float(window[1]) <= 1e100):
        return None
    return copy.deepcopy(value)


def reject(code):
    raise ValueError(code)


def digest_file(path):
    path = Path(path)
    if not path.is_absolute() or path.resolve(strict=True) != path or not stat.S_ISREG(path.lstat().st_mode):
        reject("ASR_RESOURCE_NOT_CANONICAL_REGULAR")
    h = hashlib.sha256()
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as stream:
        before = os.fstat(stream.fileno())
        if not stat.S_ISREG(before.st_mode):
            reject("ASR_RESOURCE_NOT_CANONICAL_REGULAR")
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(chunk)
        after = os.fstat(stream.fileno())
    current = path.stat()
    identity = lambda s: (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
    if identity(before) != identity(after) or identity(after) != identity(current):
        reject("ASR_RESOURCE_CHANGED")
    return {"path": str(path), "sha256": h.hexdigest(), "bytes": before.st_size}


def verify(ref):
    if (not isinstance(ref, dict) or not isinstance(ref.get("path"), str)
            or not isinstance(ref.get("sha256"), str) or not HEX.fullmatch(ref["sha256"])
            or "bytes" in ref and (type(ref["bytes"]) is not int or ref["bytes"] < 0)):
        reject("ASR_INVALID_PIN")
    actual = digest_file(ref["path"])
    if actual["sha256"] != ref["sha256"] or "bytes" in ref and actual["bytes"] != ref["bytes"]:
        reject("ASR_RESOURCE_CHANGED")
    return actual


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            reject("ASR_DUPLICATE_JSON_KEY")
        result[key] = value
    return result


def read_json(ref, limit):
    actual = verify(ref)
    if actual["bytes"] > limit:
        reject("ASR_JSON_LIMIT")
    data = Path(ref["path"]).read_bytes()
    if hashlib.sha256(data).hexdigest() != actual["sha256"]:
        reject("ASR_RESOURCE_CHANGED")
    return json.loads(data, object_pairs_hook=unique_object,
                      parse_constant=lambda _: reject("ASR_INVALID_JSON_NUMBER"))


def relative_path(value):
    if (not isinstance(value, str) or not value or value.startswith("/")
            or any(p in ("", ".", "..") for p in value.split("/"))
            or "\\" in value or "\x00" in value):
        reject("ASR_RUNTIME_FILE_INVALID")
    return value


def verify_tree(root, files, *, exact=False, aliases=()):
    root = Path(root)
    if not root.is_absolute() or root.resolve(strict=True) != root or not root.is_dir():
        reject("ASR_RUNTIME_ROOT_INVALID")
    if not isinstance(files, list) or not files:
        reject("INSTALLED_ASR_DEPENDENCY_UNBOUND")
    seen = set()
    for item in files:
        if not isinstance(item, dict) or type(item.get("bytes")) is not int:
            reject("ASR_RUNTIME_FILE_INVALID")
        relative = relative_path(item.get("path"))
        if relative in seen:
            reject("ASR_RUNTIME_FILE_INVALID")
        seen.add(relative)
        verify({**item, "path": str(root / relative)})
    if exact:
        if not isinstance(aliases, (list, tuple)):
            reject("ASR_RUNTIME_ALIAS_INVALID")
        declared_aliases = {}
        for alias in aliases:
            if not isinstance(alias, dict):
                reject("ASR_RUNTIME_ALIAS_INVALID")
            relative = relative_path(alias.get("path"))
            target = alias.get("target")
            if (relative in declared_aliases or relative in seen
                    or not isinstance(target, str) or not target or target.startswith("/")
                    or "\\" in target or "\x00" in target):
                reject("ASR_RUNTIME_ALIAS_INVALID")
            declared_aliases[relative] = target
        actual = set()
        actual_aliases = set()
        for directory, dirs, names in os.walk(root, followlinks=False):
            for name in dirs[:] + names:
                path = Path(directory) / name
                relative = path.relative_to(root).as_posix()
                mode = path.lstat().st_mode
                if stat.S_ISLNK(mode):
                    target = os.readlink(path)
                    if declared_aliases.get(relative) != target:
                        reject("ASR_RUNTIME_SYMLINK")
                    terminal = Path(os.path.abspath(path.parent / target))
                    if (not terminal.is_relative_to(root) or terminal.resolve(strict=True) != terminal
                            or not (terminal.is_file() or terminal.is_dir())):
                        reject("ASR_RUNTIME_ALIAS_INVALID")
                    actual_aliases.add(relative)
                    if name in dirs:
                        dirs.remove(name)
                elif stat.S_ISREG(mode):
                    actual.add(relative)
                elif not stat.S_ISDIR(mode):
                    reject("ASR_RUNTIME_SPECIAL_FILE")
        if seen != actual or set(declared_aliases) != actual_aliases:
            reject("ASR_RUNTIME_TREE_CHANGED")


def restrict_import_path(prefix):
    """Permit only the verified stdlib/dynload roots; never a startup zip."""
    prefix = Path(prefix)
    stdlib = prefix / "lib" / ("python%d.%d" % sys.version_info[:2])
    archive = prefix / "lib" / ("python%d%d.zip" % sys.version_info[:2])
    allowed = [str(stdlib), str(stdlib / "lib-dynload")]
    # CPython adds its zip path even when absent. No frozen archive was selected.
    if os.path.lexists(archive) or list(sys.path) not in ([str(archive)] + allowed, allowed):
        reject("ASR_IMPORT_PATH_UNBOUND")
    sys.path[:] = allowed
    sys.path_importer_cache.clear()


def load_runtime(path, sha):
    runtime = read_json({"path": path, "sha256": sha}, 16 * 1024 * 1024)
    if (not isinstance(runtime, dict) or runtime.get("schema") not in ("huizuo-asr-runtime.v1", "huizuo-asr-runtime.v2")
            or runtime.get("platform") != sys.platform or runtime.get("machine") != platform.machine()):
        reject("ASR_RUNTIME_PLATFORM_MISMATCH")
    if runtime["schema"] == "huizuo-asr-runtime.v2":
        # Only the pinned manifest's canonical parent supplies the runtime root.
        root = Path(path).parent
        runtime = dict(runtime)
        for section, fields in (("python", ("path", "prefix")), ("vendor", ("path",)), ("model", ("path",))):
            if not isinstance(runtime.get(section), dict):
                reject("INSTALLED_ASR_DEPENDENCY_UNBOUND")
            runtime[section] = dict(runtime[section])
            for field in fields:
                resolved = root / relative_path(runtime[section].get(field))
                if not resolved.is_relative_to(root) or resolved.resolve(strict=True) != resolved:
                    reject("ASR_RUNTIME_ROOT_INVALID")
                runtime[section][field] = str(resolved)
    py = runtime["python"]
    if (platform.python_version() != py["version"] or sysconfig.get_config_var("SOABI") != py["soabi"]
            or sys.executable != py["path"]
            or any(p != py["prefix"] for p in (sys.prefix, sys.base_prefix, sys.exec_prefix, sys.base_exec_prefix))):
        reject("ASR_RUNTIME_ABI_MISMATCH")
    verify(py)
    if not sys.flags.isolated or not sys.flags.no_site or not sys.dont_write_bytecode:
        reject("ASR_ISOLATED_INTERPRETER_REQUIRED")
    vendor = runtime["vendor"]
    # -B alone permits old unpinned pyc reads. An absent cache prefix forces
    # source loading for both the system stdlib and the private vendor.
    if sys.pycache_prefix != str(Path(vendor["path"]) / ".no-bytecode") or os.path.lexists(sys.pycache_prefix):
        reject("ASR_BYTECODE_CACHE_NOT_ISOLATED")
    verify_tree(py["prefix"], py["files"], exact=True, aliases=py.get("excludedSystemAliases", ()))
    verify_tree(vendor["path"], vendor["files"], exact=True)
    for item in vendor["files"]:
        if Path(item["path"]).suffix in (".pyc", ".pth") or "__pycache__" in Path(item["path"]).parts:
            reject("ASR_VENDOR_CODE_UNBOUND")
    restrict_import_path(py["prefix"])
    if runtime["model"].get("sha256") != MODEL_SHA256:
        reject("ASR_MODEL_UNSUPPORTED")
    verify(runtime["model"])
    return runtime


def verify_request(request, root, runtime_sha, entry_sha):
    if (not isinstance(request, dict) or type(request.get("schemaVersion")) is not int
            or request["schemaVersion"] != 1 or request.get("kind") not in ("local-asr-preparation", "local-asr-reprocess")):
        reject("ASR_REQUEST_INVALID")
    binding = request.get("binding")
    if not isinstance(binding, dict) or any(not isinstance(binding.get(k), str) or not binding[k].strip()
            or len(binding[k]) > 512 or any(ord(c) < 32 for c in binding[k])
            for k in ("ownerKey", "sessionId", "taskId", "operationId")):
        reject("ASR_TASK_BINDING_REQUIRED")
    if request.get("outputRoot") != str(root) or not root.is_dir() or root.resolve() != root:
        reject("ASR_OUTPUT_ROOT_INVALID")
    if request.get("runtimeSha256") != runtime_sha:
        reject("ASR_RUNTIME_BINDING_MISMATCH")
    if request.get("entrySha256") != entry_sha:
        reject("ASR_ENTRY_BINDING_MISMATCH")
    if not isinstance(request.get("language"), str) or not re.fullmatch(r"(auto|[a-z]{2,3})", request["language"]):
        reject("ASR_LANGUAGE_UNSUPPORTED")
    for key in ("startSeconds", "endSeconds"):
        value = request.get(key)
        if value is not None and (isinstance(value, bool) or not isinstance(value, (float, int)) or not math.isfinite(value)):
            reject("ASR_WINDOW_INVALID")
    start, end = request.get("startSeconds", 0), request.get("endSeconds")
    if start is None or start < 0 or end is not None and end <= start:
        reject("ASR_WINDOW_INVALID")
    source = request.get("input")
    if not isinstance(source, dict) or type(source.get("bytes")) is not int or source["bytes"] <= 0:
        reject("ASR_INPUT_BINDING_INVALID")
    # The Host may pin audio from any permitted local directory, not just root.
    verify(source)


def reprocess_parent(request, root, runtime):
    parent = request.get("parent")
    keys = {"attemptId", "request", "process", "failure", "rawResult", "runtimeManifest", "worker", "producer", "model"}
    if (not isinstance(parent, dict) or set(parent) != keys
            or not isinstance(parent.get("attemptId"), str)
            or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}", parent["attemptId"])
            or parent["attemptId"] == root.name):
        reject("ASR_REPROCESS_PARENT_INVALID")
    parent_root = root.parent / parent["attemptId"]
    if parent_root.resolve(strict=True) != parent_root or not parent_root.is_dir():
        reject("ASR_REPROCESS_PARENT_PATH_MISMATCH")
    for key, name in (("request", "request.json"), ("process", "process.json"),
                      ("failure", "asr-failure.json"), ("rawResult", "raw-asr.json")):
        if not isinstance(parent[key], dict) or parent[key].get("path") != str(parent_root / name):
            reject("ASR_REPROCESS_PARENT_PATH_MISMATCH")
    # Historical pins record which executables the earlier process used. They do not authorize
    # running those executables or attest to past execution from current file bytes.
    for key in ("runtimeManifest", "worker", "producer", "model"):
        ref = parent[key]
        if (not isinstance(ref, dict) or not isinstance(ref.get("path"), str)
                or not Path(ref["path"]).is_absolute() or os.path.normpath(ref["path"]) != ref["path"]
                or not isinstance(ref.get("sha256"), str) or not HEX.fullmatch(ref["sha256"])
                or "bytes" in ref and (type(ref["bytes"]) is not int or ref["bytes"] < 0)):
            reject("ASR_REPROCESS_PARENT_INVALID")
    if (Path(parent["worker"]["path"]).parent != Path(parent["producer"]["path"]).parent
            or Path(parent["producer"]["path"]).name != "transcribe_local_wav.py"):
        reject("ASR_PRODUCER_PATH_INVALID")
    original = read_json(parent["request"], 65536)
    if (original.get("schemaVersion") != 1 or original.get("kind") != "local-asr-preparation"
            or original.get("outputRoot") != str(parent_root)
            or original.get("runtimeSha256") != parent["runtimeManifest"]["sha256"]
            or original.get("entrySha256") != parent["producer"]["sha256"]
            or any(original.get(key) != request.get(key) for key in
                   ("binding", "input", "language", "startSeconds", "endSeconds"))):
        reject("ASR_REPROCESS_PARENT_BINDING_MISMATCH")
    historical = read_json(parent["runtimeManifest"], 16 * 1024 * 1024)
    if (historical.get("schema") not in ("huizuo-asr-runtime.v1", "huizuo-asr-runtime.v2")
            or historical.get("platform") != "darwin" or historical.get("machine") != runtime["machine"]):
        reject("ASR_RUNTIME_PLATFORM_MISMATCH")
    if historical["schema"] == "huizuo-asr-runtime.v2":
        manifest_root = Path(parent["runtimeManifest"]["path"]).parent
        for section, fields in (("python", ("path", "prefix")), ("vendor", ("path",)), ("model", ("path",))):
            for field in fields:
                historical[section][field] = str(manifest_root / relative_path(historical[section][field]))
    if historical.get("model") != parent["model"] or parent["model"]["sha256"] != runtime["model"]["sha256"]:
        reject("ASR_REPROCESS_MODEL_MISMATCH")
    receipt = read_json(parent["process"], 16 * 1024 * 1024)
    sandbox = ('(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath '
               + json.dumps(str(parent_root), ensure_ascii=False) + '))(allow file-write* (literal "/dev/null"))')
    argv = ["-I", "-S", "-B", "-X",
            "pycache_prefix=" + str(Path(historical["vendor"]["path"]) / ".no-bytecode"), parent["worker"]["path"],
            "--runtime-manifest", parent["runtimeManifest"]["path"], "--runtime-manifest-sha256", parent["runtimeManifest"]["sha256"],
            "--entry-sha256", parent["producer"]["sha256"], "--request", parent["request"]["path"],
            "--request-sha256", parent["request"]["sha256"]]
    origin = ((receipt.get("executable") == historical["python"]["path"] and receipt.get("args") == argv)
              or (receipt.get("executable") == "/usr/bin/sandbox-exec"
                  and receipt.get("args") == ["-p", sandbox, historical["python"]["path"], *argv]))
    try:
        started = datetime.fromisoformat(receipt["startedAt"].replace("Z", "+00:00"))
        finished = datetime.fromisoformat(receipt["finishedAt"].replace("Z", "+00:00"))
        dates_valid = finished >= started
    except (KeyError, TypeError, ValueError, AttributeError):
        dates_valid = False
    if (receipt.get("schemaVersion") != 1 or receipt.get("kind") != "local-asr-process"
            or receipt.get("binding") != request["binding"] or receipt.get("attemptId") != parent["attemptId"]
            or receipt.get("requestSha256") != parent["request"]["sha256"] or receipt.get("spawned") is not True
            or receipt.get("code") is not None or receipt.get("exitSignal") is not None
            or type(receipt.get("exitCode")) is not int or not 1 <= receipt["exitCode"] <= 255
            or not dates_valid or receipt.get("cwd") != str(parent_root)
            or not origin):
        reject("ASR_REPROCESS_PROCESS_UNCONFIRMED")
    failure = read_json(parent["failure"], 65536)
    if (failure.get("schemaVersion") != 1 or failure.get("status") != "FAILED"
            or failure.get("requestSha256") != parent["request"]["sha256"]
            or failure.get("automaticRetry") is not False or failure.get("code") not in NORMALIZE_FAILURES):
        reject("ASR_REPROCESS_FAILURE_INELIGIBLE")
    raw = read_json(parent["rawResult"], 16 * 1024 * 1024)
    if (not isinstance(raw, dict) or raw.get("status") == "NON_JSON_ASR_RESULT"
            or not isinstance(raw.get("text"), str) or not isinstance(raw.get("segments"), list)):
        reject("ASR_REPROCESS_RAW_INVALID")
    verify(original["input"])
    return raw


def normalize_saved_raw(entry, request, root, runtime, raw):
    # Reuse the producer's strict parser and atomic writer. No model-loading or
    # transcribe function is called; the sampled raw timestamps stay unchanged.
    waveform, source = entry["read_wav"](request["input"]["path"])
    start = request["startSeconds"]
    end = source["duration_seconds"] if request["endSeconds"] is None else request["endSeconds"]
    if not 0 <= start < end <= source["duration_seconds"]:
        reject("ASR_WINDOW_INVALID")
    first, last = round(start * 16000), round(end * 16000)
    if last <= first:
        reject("ASR_WINDOW_EMPTY")
    if not waveform[first:last].any():
        reject("ASR_INPUT_DIGITAL_SILENCE")
    fields = entry["transcript_fields"](raw, group_whisper_words=True)
    offset, window_duration = first / 16000, (last - first) / 16000
    warnings = []
    for segment_index, segment in enumerate(fields["segments"]):
        if "timing_groups" in segment:
            segment["timing_groups"].update(source_wav=copy.deepcopy(source),
                window_start_sample=first, window_end_sample=last)
            warnings.append("ZERO_DURATION_WORDS_GROUPED")
        original_word_index = 0
        raw_words = raw["segments"][segment_index]["words"]
        groups = ({group["normalized_word_index"]: group for group in segment["timing_groups"]["groups"]}
                  if any(word["start"] == word["end"] for word in raw_words) else {})
        for position, item in enumerate([segment, *segment["words"]]):
            if item["end"] > window_duration:
                if "AsrValidationError" in entry:
                    group = groups.get(position - 1) if position else None
                    word_index = (group["anchor_source_word_index"] if group else original_word_index) if position else None
                    raise entry["AsrValidationError"]("ASR_WINDOW_TIMESTAMP_OUT_OF_RANGE",
                        segment_index=segment_index, word_index=word_index, field="end", actual=item["end"],
                        constraint=f"end <= sampled window duration {window_duration} seconds")
                reject("ASR_WINDOW_TIMESTAMP_OUT_OF_RANGE")
            item["start"] += offset
            item["end"] += offset
            if position:
                group = groups.get(position - 1)
                original_word_index += len(group["source_words"]) if group else 1
        for word in segment["words"]:
            if word.get("probability", 0) < 0.5:
                warnings.append("LOW_OR_MISSING_WORD_CONFIDENCE")
            if (first and word["start"] < offset + 0.1) or (last < len(waveform) and word["end"] > last / 16000 - 0.1):
                warnings.append("WINDOW_EDGE_WORD_REQUIRES_REVIEW")
    value = {"schema_version": "baishang-local-wav-transcript.v1", "status": "TRANSCRIBED_NOT_QC",
        "source": source, "engine": {"backend": "whisper", "version": None, "model_path": request["parent"]["model"]["path"]},
        "parameters": {"language": request["language"], "word_timestamps": True, "condition_on_previous_text": False},
        **fields, "asr_result": {"status": "WORDS_PRESENT" if fields["words"] else "EMPTY_RESULT", "word_count": len(fields["words"])},
        "timeline": {"coordinate_system": "SOURCE_WAV_ABSOLUTE_SECONDS", "start_sample": first,
            "end_sample": last, "sample_rate": 16000, "warnings": sorted(set(warnings)),
            "accuracy": "ASR_ESTIMATE_NOT_HUMAN_VERIFIED"}}
    revision = entry.get("NORMALIZATION_REVISION")
    if revision is not None:
        if revision != NORMALIZATION_REVISION:
            reject("ASR_NORMALIZATION_REVISION_UNSUPPORTED")
        value["normalizationRevision"] = revision
    if source["sha256"] != request["input"]["sha256"]:
        reject("ASR_INPUT_BINDING_MISMATCH")
    verify(request["input"])
    reprocess_parent(request, root, runtime)
    entry["write_new_json"](root / "transcript.json", value)
    return value


def network_forbidden(event, args):
    if event in ("socket.connect", "socket.connect_ex", "socket.getaddrinfo"):
        reject("ASR_NETWORK_FORBIDDEN")


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--check", action="store_true")
    for name in ("runtime-manifest", "runtime-manifest-sha256", "entry-sha256", "request", "request-sha256",
                 "runtime-home", "input", "output"):
        parser.add_argument("--" + name)
    parser.add_argument("--start-seconds", type=float, default=0)
    parser.add_argument("--end-seconds", type=float)
    args = parser.parse_args()
    if not (args.runtime_manifest and args.runtime_manifest_sha256 and args.entry_sha256):
        print(json.dumps({"status": "NOT_READY", "code": "INSTALLED_ASR_DEPENDENCY_UNBOUND", "inference": False}), file=sys.stderr)
        return 2
    root, started, entry, request = Path.cwd().resolve(), time.time(), None, None
    try:
        if args.runtime_home or args.input or args.output or args.start_seconds != 0 or args.end_seconds is not None:
            reject("ASR_HOST_REQUEST_REQUIRED")
        runtime = load_runtime(args.runtime_manifest, args.runtime_manifest_sha256)
        entry_path = Path(__file__).resolve().with_name("transcribe_local_wav.py")
        verify({"path": str(entry_path), "sha256": args.entry_sha256})
        if args.check:
            if args.request or args.request_sha256:
                reject("ASR_CHECK_CANNOT_TRANSCRIBE")
            print(json.dumps({"status": "READY_FOR_LOCAL_INFERENCE", "inference": False,
                              "runtimeSha256": args.runtime_manifest_sha256}))
            return 0
        if args.request != str(root / "request.json"):
            reject("ASR_REQUEST_ROOT_BINDING_MISMATCH")
        request = read_json({"path": args.request, "sha256": args.request_sha256}, 65536)
        verify_request(request, root, args.runtime_manifest_sha256, args.entry_sha256)
        reprocessing = request["kind"] == "local-asr-reprocess"
        if reprocessing:
            if (request.get("processingRevision") != args.entry_sha256
                    or request.get("workerSha256") != digest_file(Path(__file__).resolve())["sha256"]):
                reject("ASR_REPROCESS_REVISION_MISMATCH")
            raw = reprocess_parent(request, root, runtime)
        for name in ("transcript.json", "raw-asr.json", "asr-result.json", "asr-failure.json", "numba-cache"):
            if os.path.lexists(root / name):
                reject("ASR_OUTPUT_EXISTS_RECOVERY_REQUIRED")
        # Never consume compiled Numba cache left by a failed/prior operation.
        (root / "numba-cache").mkdir(mode=0o700)
        # Exact private closure, never caller-selected user-site or .pth.
        sys.path.insert(0, runtime["vendor"]["path"])
        os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
                          NUMBA_CACHE_DIR=str(root / "numba-cache"),
                          OMP_NUM_THREADS="2", MKL_NUM_THREADS="2", NUMBA_NUM_THREADS="2")
        sys.addaudithook(network_forbidden)
        entry = runpy.run_path(str(entry_path))
        def cancel(*_):
            raise InterruptedError("ASR_CANCELLED")
        for sig in (signal.SIGTERM, signal.SIGINT):
            signal.signal(sig, cancel)
        def progress(stage):
            print(json.dumps({"type": "ASR_STAGE", "stage": stage,
                              "requestSha256": args.request_sha256}), flush=True)
        if reprocessing:
            progress("TRANSCRIPT_VALIDATING")
            value = normalize_saved_raw(entry, request, root, runtime, raw)
        else:
            value = entry["transcribe"](request["input"]["path"], root / "transcript.json",
                "whisper", runtime["model"]["path"], request["language"],
                request.get("startSeconds", 0), request.get("endSeconds"),
                raw_result_path=root / "raw-asr.json", on_stage=progress)
        if value["source"]["sha256"] != request["input"]["sha256"]:
            reject("ASR_INPUT_BINDING_MISMATCH")
        verify(request["input"])
        verify(runtime["model"])
        if reprocessing:
            reprocess_parent(request, root, runtime)
        result = {"schemaVersion": 1, "status": "TRANSCRIBED_NOT_QC", "inference": not reprocessing,
            "requestSha256": args.request_sha256, "runtimeSha256": args.runtime_manifest_sha256,
            "entrySha256": args.entry_sha256,
            "binding": request["binding"], "model": request["parent"]["model"] if reprocessing else runtime["model"], "input": request["input"],
            "transcript": digest_file(root / "transcript.json"),
            "rawResult": request["parent"]["rawResult"] if reprocessing else digest_file(root / "raw-asr.json"),
            "startedAt": started, "finishedAt": time.time(), "words": len(value["words"]),
            "recognition": value.get("asr_result"), "semanticQC": "UNVERIFIED"}
        if reprocessing:
            result.update(reusedInference=True, parentAttemptId=request["parent"]["attemptId"],
                parentRequestSha256=request["parent"]["request"]["sha256"], processingRevision=request["processingRevision"])
            if "normalizationRevision" in value:
                result["normalizationRevision"] = value["normalizationRevision"]
        entry["write_new_json"](root / "asr-result.json", result)
        print(json.dumps({"status": result["status"], "inference": result["inference"], "words": result["words"],
                          "result": str(root / "asr-result.json")}))
        return 0
    except (Exception, KeyboardInterrupt) as exc:
        code = str(exc).split(":")[0]
        if not re.fullmatch(r"[A-Z][A-Z0-9_]{1,100}", code):
            code = "ASR_EXECUTION_FAILED"
        failure = {"schemaVersion": 1, "status": "FAILED", "code": code,
                   "requestSha256": args.request_sha256, "startedAt": started,
                   "finishedAt": time.time(), "automaticRetry": False}
        # Only the exact runpy producer instance can recognize its typed error.
        # A malformed detail never replaces the compatible failure code.
        if entry is not None and callable(entry.get("validation_diagnostic")):
            try:
                diagnostic = safe_diagnostic(entry["validation_diagnostic"](exc), code)
                if diagnostic is not None:
                    failure["diagnostic"] = diagnostic
            except Exception:
                pass
        if entry is not None and request is not None:
            try:
                entry["write_new_json"](root / "asr-failure.json", failure)
            except OSError:
                pass
        print(json.dumps(failure), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
