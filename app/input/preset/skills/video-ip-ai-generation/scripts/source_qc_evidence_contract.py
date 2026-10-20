#!/usr/bin/env python3
"""Frozen local toolchain contract for source-master evidence collection."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import stat
import sys
from pathlib import Path
from typing import Any


HEX64 = re.compile(r"^[0-9a-f]{64}$")

def member_cost_policy_digest(value: Any) -> str:
    """Frozen preference metadata only; never live member authority or paid approval."""
    keys = {"schema_version", "settings_owner_sha256", "settings_owner_epoch_sha256", "revision",
            "mode", "currency", "amount_scale", "max_amount_units"}
    if not isinstance(value, dict) or set(value) != keys:
        raise ValueError("member cost policy has missing or unknown fields")
    if (value["schema_version"] != "ark-member-cost-policy-binding.v1"
        or any(not isinstance(value[k], str) or not HEX64.fullmatch(value[k])
               for k in ("settings_owner_sha256", "settings_owner_epoch_sha256", "revision"))
        or value["mode"] not in ("always", "threshold") or value["currency"] != "CNY"
        or type(value["amount_scale"]) is not int or value["amount_scale"] != 1000000
        or (value["max_amount_units"] is not None if value["mode"] == "always" else
            not isinstance(value["max_amount_units"], str) or not re.fullmatch(r"0|[1-9][0-9]{0,38}", value["max_amount_units"]))):
        raise ValueError("member cost policy binding is invalid")
    return sha256_bytes(canonical_bytes(value))

POLICY_RELATIVE_PATH = "config/contracts/video-generation-policy.v1.json"
POLICY_SHA256 = "6220cbbf4f901b573379e9e6a70758bee6a096830bab79da9fe02154d8b5f349"

SANDBOX_EXEC = Path("/usr/bin/sandbox-exec")
SANDBOX_EXEC_SHA256 = "abc5bb136d6b5cce8fa85d789f78e3326c51ca60cae637b2064adfb67a1dcd9a"
SANDBOX_PROFILE = "(version 1)(allow default)(deny network*)"

def configured_legacy_tool(name: str) -> Path | None:
    """Explicit Host/operator configuration, not PATH discovery; byte pins stay fixed."""
    value = os.environ.get(name)
    if value is None:
        return None
    if not value or "\0" in value or not Path(value).is_absolute():
        raise ValueError(f"{name} must be an explicit absolute path to the frozen legacy tool")
    return Path(value)


FFMPEG = configured_legacy_tool("HUIZUO_LEGACY_FFMPEG")
FFMPEG_SHA256 = "77d2c853f431318d55ec02676d9b2f185ebfdddb9f7677a251fbe453affe025a"
FFMPEG_VERSION = "8.0"
FFPROBE = configured_legacy_tool("HUIZUO_LEGACY_FFPROBE")
FFPROBE_SHA256 = "babf170e86bd6b0b2fefee5fa56f57721b0acb98ad2794b095d8030b02857dfe"
FFPROBE_VERSION = "8.0"

SWIFTC = Path("/usr/bin/swiftc")
SWIFTC_SHA256 = "b8763cf250e607a778bb4603cecb5b90338814d0a3dfcba0d57b1de242f610e9"

PYTHON = Path("/usr/bin/python3")
PYTHON_SHA256 = "b8763cf250e607a778bb4603cecb5b90338814d0a3dfcba0d57b1de242f610e9"
PYTHON_RUNTIME = Path("/Library/Developer/CommandLineTools/usr/bin/python3")
PYTHON_RUNTIME_SHA256 = "4b42b1a117605cafc8607b67b0892a609c2cd125012dd56288abeed8c89cdfb1"
PYTHON_SITE_ROOT = Path.home() / "Library/Python/3.9/lib/python/site-packages"
PYTHON_SITE_LOCK_FILENAME = "python-user-site-lock.v1.json"
PYTHON_SITE_LOCK_SHA256 = "0ebeafdf3462c36d8dce7a55a4d2c4e683bf816586b014a5696ebb3ec02802d9"
PYTHON_SITE_TREE_SHA256 = "4216b2f18dc8fd25100a194d9e7a20bd0a6fab2ea1fae459a3f7062ce1770c72"
PYTHON_SITE_FILE_COUNT = 21738
PYTHON_SITE_TOTAL_SIZE_BYTES = 841668534
PYTHON_ENV_ALLOWLIST = ("PATH", "TMPDIR", "LANG", "LC_ALL")
ISOLATED_SITE_BOOTSTRAP = (
    "import os,sys;"
    f"_allowed={PYTHON_ENV_ALLOWLIST!r};"
    "_kept={key:os.environ[key] for key in _allowed if key in os.environ};"
    "os.environ.clear();"
    "os.environ.update(_kept);"
    "sys.dont_write_bytecode=True;"
    "sys.pycache_prefix=sys.argv[1];"
    "sys.path.append(sys.argv[2]);"
)
WHISPER_BOOTSTRAP = (
    ISOLATED_SITE_BOOTSTRAP
    + "import runpy;"
    "cli=sys.argv[3];"
    "sys.argv=[cli,*sys.argv[4:]];"
    "runpy.run_path(cli,run_name='__main__')"
)
WHISPER_VERSION_BOOTSTRAP = ISOLATED_SITE_BOOTSTRAP + "import whisper;print(whisper.__version__)"
WHISPER_CLI = Path.home() / "Library/Python/3.9/bin/whisper"
WHISPER_CLI_SHA256 = "aa4a441af265d9669bcf2c0f182edc08644516cf8968a8c8f0040c9a68c7f584"
WHISPER_PACKAGE = PYTHON_SITE_ROOT / "whisper"
WHISPER_PACKAGE_TREE_SHA256 = "a5ee396a3c73fc544e62335b09f3d87c6fc8d5481064076a0ab51088be12b6eb"
WHISPER_VERSION = "20240930"
WHISPER_WORD_SEGMENT_END_MAX_SKEW_SECONDS = 0.01
WHISPER_TIMESTAMP_FLOAT_EPSILON_SECONDS = 1e-12
WHISPER_MODEL_DIR = Path.home() / ".cache/whisper"
WHISPER_MODELS = (
    {
        "engine_id": "openai-whisper-small@20240930",
        "model_name": "small",
        "path": WHISPER_MODEL_DIR / "small.pt",
        "sha256": "9ecf779972d90ba49c06d968637d720dd632c55bbf19d441fb42bf17a411e794",
        "size_bytes": 483617219,
    },
    {
        "engine_id": "openai-whisper-medium@20240930",
        "model_name": "medium",
        "path": WHISPER_MODEL_DIR / "medium.pt",
        "sha256": "345ae4da62f9b3d59415adc60127b97c714f32e89e936602e85993674d08dcb1",
        "size_bytes": 1528008539,
    },
)

SAMPLING_STRATEGY = "all_decoded_video_frames_v1"
SAMPLING_INTERVAL_MS = None
NORMALIZATION_ID = "NFC_REMOVE_WHITESPACE_PUNCT_SEPARATOR_V1"
ALIGNMENT_METHOD = "FULL_TRACK_WORD_TIMESTAMPS_MONOTONIC_V1"
PLAN_TIMING_AUTHORITY = "PROMPT_PLAN_ADVISORY_ONLY"
SECONDARY_SUBSTITUTION_MAX_CHARACTERS = 2
SECONDARY_SUBSTITUTION_MAX_RATIO = 0.05

BINDING_KEYS = {"path", "sha256"}
LOCKED_DIALOGUE_KEYS = {"schema_version", "job_id", "version", "lines"}
LOCKED_DIALOGUE_LINE_KEYS = {"line_id", "start_ms", "end_ms", "expected_text"}

BUNDLE_KEYS = {
    "schema_version",
    "task_id",
    "version",
    "source_video",
    "generation_job",
    "mechanical_receipt",
    "locked_dialogue",
    "toolchain",
    "probe",
    "sampling",
    "ocr",
    "asr",
    "side_effects",
}
TOOLCHAIN_KEYS = {
    "network_sandbox",
    "ffmpeg",
    "ffprobe",
    "swift",
    "vision_helper",
    "python",
    "python_runtime",
    "python_site_lock",
    "python_site_packages",
    "whisper_cli",
    "whisper_package",
    "whisper_models",
    "producer",
    "producer_contract",
}
EXECUTABLE_KEYS = {"path", "sha256", "version"}
PACKAGE_KEYS = {"path", "tree_sha256", "version"}
PYTHON_SITE_PACKAGE_KEYS = {
    "path",
    "tree_sha256",
    "file_count",
    "total_size_bytes",
    "manifest_sha256",
}
PYTHON_SITE_LOCK_KEYS = {
    "schema_version",
    "root",
    "file_count",
    "total_size_bytes",
    "tree_sha256",
    "files",
}
PYTHON_SITE_FILE_KEYS = {"path", "size_bytes", "sha256"}
MODEL_KEYS = {"engine_id", "path", "sha256", "size_bytes"}
PROBE_KEYS = {
    "duration_ms",
    "width",
    "height",
    "video_streams",
    "audio_streams",
    "total_streams",
    "stream_types",
    "avg_frame_rate",
}
SAMPLING_KEYS = {"strategy", "interval_ms", "timestamps_ms", "frames"}
FRAME_KEYS = {"sample_id", "timestamp_ms", "path", "sha256"}
OCR_BUNDLE_KEYS = {"engine_id", "status", "compiled_engine", "raw_output", "results"}
OCR_RESULT_KEYS = {"sample_id", "frame_sha256", "status", "detections", "error"}
OCR_DETECTION_KEYS = {"text", "confidence", "bbox"}
ASR_BUNDLE_KEYS = {
    "normalization",
    "alignment_method",
    "plan_timing_authority",
    "expected_lines_sha256",
    "full_track",
    "full_track_expected_text",
    "alignment_anchor_engine_id",
    "full_track_engine_results",
    "engines",
    "lines",
    "disagreements",
    "material_mismatches",
    "evidence_uncertainties",
}
ASR_ENGINE_BUNDLE_KEYS = {"engine_id", "model_sha256", "status", "raw_outputs"}
ASR_RAW_OUTPUT_KEYS = {"line_id", "path", "sha256"}
ASR_LINE_BUNDLE_KEYS = {
    "line_id",
    "planned_start_ms",
    "planned_end_ms",
    "actual_start_ms",
    "actual_end_ms",
    "visual_sample_ids",
    "expected_text",
    "audio_clip",
    "engine_results",
}
ASR_ENGINE_RESULT_KEYS = {"engine_id", "status", "transcript", "confidence"}
ASR_DISAGREEMENT_KEYS = {
    "scope",
    "line_id",
    "engine_id",
    "classification",
    "expected_text",
    "observed_text",
    "resolution",
}
ASR_ISSUE_KEYS = {"line_id", "expected_text", "observed_text", "reason"}
ASR_MATERIAL_MISMATCH_KEYS = ASR_ISSUE_KEYS
ASR_EVIDENCE_UNCERTAINTY_KEYS = ASR_ISSUE_KEYS
SIDE_EFFECT_KEYS = {
    "network_calls_performed",
    "renders_performed",
    "ready_registrations_performed",
    "platform_calls_performed",
}


def canonical_bytes(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sha256_python_tree(path: Path) -> str:
    digest = hashlib.sha256()
    for child in sorted(path.rglob("*.py")):
        digest.update(child.relative_to(path).as_posix().encode("utf-8"))
        digest.update(b"\0")
        digest.update(child.read_bytes())
        digest.update(b"\0")
    return digest.hexdigest()


def build_python_site_records(root: Path) -> tuple[list[dict[str, Any]], int]:
    """Hash every regular file below root in UTF-8 path byte order."""

    root = Path(os.path.abspath(str(root)))
    if path_chain_has_symlink(root, Path(root.anchor)):
        raise ValueError("Python site root parent chain must not contain symlinks")
    if root.is_symlink() or not root.is_dir():
        raise ValueError("Python site root must be a non-symlink directory")
    paths: list[Path] = []
    for directory, dirnames, filenames in os.walk(root, topdown=True, followlinks=False):
        current = Path(directory)
        dirnames.sort(key=lambda value: os.fsencode(value))
        filenames.sort(key=lambda value: os.fsencode(value))
        for name in dirnames:
            child = current / name
            mode = child.lstat().st_mode
            if stat.S_ISLNK(mode) or not stat.S_ISDIR(mode):
                raise ValueError(f"Python site tree contains a non-directory or symlink: {child}")
        for name in filenames:
            child = current / name
            mode = child.lstat().st_mode
            if stat.S_ISLNK(mode) or not stat.S_ISREG(mode):
                raise ValueError(f"Python site tree contains a non-regular file or symlink: {child}")
            paths.append(child)
    paths.sort(key=lambda path: path.relative_to(root).as_posix().encode("utf-8"))
    records: list[dict[str, Any]] = []
    total_size = 0
    for path in paths:
        before = path.lstat()
        digest = sha256_file(path)
        after = path.lstat()
        if (
            before.st_size != after.st_size
            or before.st_mtime_ns != after.st_mtime_ns
            or before.st_ino != after.st_ino
        ):
            raise ValueError(f"Python site file changed while hashing: {path}")
        relative = path.relative_to(root).as_posix()
        records.append({"path": relative, "size_bytes": after.st_size, "sha256": digest})
        total_size += after.st_size
    return records, total_size


def build_python_site_lock(root: Path) -> dict[str, Any]:
    records, total_size = build_python_site_records(root)
    return {
        "schema_version": "python-user-site-lock.v1",
        "root": str(root),
        "file_count": len(records),
        "total_size_bytes": total_size,
        "tree_sha256": sha256_bytes(canonical_bytes(records)),
        "files": records,
    }


def verify_python_site_lock_value(root: Path, lock: dict[str, Any]) -> dict[str, Any]:
    if set(lock) != PYTHON_SITE_LOCK_KEYS or lock.get("schema_version") != "python-user-site-lock.v1":
        raise ValueError("Python site lock schema drift")
    declared_root = lock.get("root")
    # Only this frozen logical home path is portable. Other paths keep exact binding.
    if declared_root == "~/Library/Python/3.9/lib/python/site-packages":
        declared_root = str(PYTHON_SITE_ROOT)
    if declared_root != str(root):
        raise ValueError("Python site lock root drift")
    locked_files = lock.get("files")
    if not isinstance(locked_files, list):
        raise ValueError("Python site lock files must be an array")
    previous: bytes | None = None
    for index, record in enumerate(locked_files):
        if not isinstance(record, dict) or set(record) != PYTHON_SITE_FILE_KEYS:
            raise ValueError(f"Python site lock file record {index} schema drift")
        path = record.get("path")
        if not isinstance(path, str) or not path or Path(path).is_absolute() or ".." in Path(path).parts:
            raise ValueError(f"Python site lock file record {index} path drift")
        encoded = path.encode("utf-8")
        if previous is not None and encoded <= previous:
            raise ValueError("Python site lock paths are not unique UTF-8 byte ordered")
        previous = encoded
        if not isinstance(record.get("size_bytes"), int) or isinstance(record.get("size_bytes"), bool):
            raise ValueError(f"Python site lock file record {index} size drift")
        if not is_hex64(record.get("sha256")):
            raise ValueError(f"Python site lock file record {index} SHA drift")
    locked_tree_sha = sha256_bytes(canonical_bytes(locked_files))
    if lock.get("tree_sha256") != locked_tree_sha:
        raise ValueError("Python site lock tree digest drift")
    actual_files, actual_size = build_python_site_records(root)
    if actual_files != locked_files:
        raise ValueError("Python site tree files differ from the frozen manifest")
    if lock.get("file_count") != len(actual_files) or lock.get("total_size_bytes") != actual_size:
        raise ValueError("Python site lock count/size drift")
    return {
        "path": str(root),
        "tree_sha256": locked_tree_sha,
        "file_count": len(actual_files),
        "total_size_bytes": actual_size,
    }


def verify_python_site_tree(lock_path: Path) -> dict[str, Any]:
    lock_path = Path(os.path.abspath(str(lock_path)))
    if path_chain_has_symlink(lock_path, Path(lock_path.anchor)):
        raise ValueError("Python site lock parent chain must not contain symlinks")
    if lock_path.is_symlink() or not lock_path.is_file():
        raise ValueError("Python site lock must be a non-symlink regular file")
    manifest_sha256 = sha256_file(lock_path)
    if manifest_sha256 != PYTHON_SITE_LOCK_SHA256:
        raise ValueError("Python site lock bytes differ from the frozen digest")
    try:
        lock = json.loads(lock_path.read_text(encoding="utf-8", errors="strict"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError(f"Python site lock is invalid JSON: {exc}") from exc
    if not isinstance(lock, dict):
        raise ValueError("Python site lock root must be an object")
    result = verify_python_site_lock_value(PYTHON_SITE_ROOT, lock)
    expected = {
        "tree_sha256": PYTHON_SITE_TREE_SHA256,
        "file_count": PYTHON_SITE_FILE_COUNT,
        "total_size_bytes": PYTHON_SITE_TOTAL_SIZE_BYTES,
    }
    for key, value in expected.items():
        if result[key] != value:
            raise ValueError(f"Python site {key} differs from the frozen contract")
    return {**result, "manifest_sha256": manifest_sha256}


def is_hex64(value: Any) -> bool:
    return isinstance(value, str) and bool(HEX64.fullmatch(value))


def exact_keys(value: Any, expected: set[str]) -> bool:
    return isinstance(value, dict) and set(value) == expected


def authoritative_runtime_active() -> bool:
    """Require the isolated CLT runtime selected by the frozen /usr/bin launcher."""

    flags = sys.flags
    return (
        sys.executable == str(PYTHON_RUNTIME)
        and flags.isolated == 1
        and flags.no_site == 1
        and flags.no_user_site == 1
        and flags.ignore_environment == 1
        and flags.dont_write_bytecode == 1
    )


def path_chain_has_symlink(path: Path, trusted_root: Path) -> bool:
    """Return true when any leaf/parent below trusted_root is a symlink.

    The check is lexical and uses lstat for every component before callers
    resolve the path. This prevents a parent-directory symlink from being
    erased by ``Path.resolve()`` and then accepted as an ordinary file.
    """

    root = Path(os.path.abspath(str(trusted_root)))
    candidate = Path(os.path.abspath(str(path)))
    relative = candidate.relative_to(root)
    current = root
    for component in relative.parts:
        current = current / component
        if stat.S_ISLNK(current.lstat().st_mode):
            return True
    return False


def relative_binding(path: Path, trusted_root: Path) -> dict[str, str]:
    resolved = path.resolve(strict=True)
    return {
        "path": resolved.relative_to(trusted_root.resolve(strict=True)).as_posix(),
        "sha256": sha256_file(resolved),
    }


def expected_lines_digest(lines: list[dict[str, Any]]) -> str:
    projection = [
        {
            "line_id": line["line_id"],
            "start_ms": line["start_ms"],
            "end_ms": line["end_ms"],
            "expected_text": line["expected_text"],
            **({"speaker_id": line["speaker_id"]} if "speaker_id" in line else {}),
        }
        for line in lines
    ]
    return sha256_bytes(canonical_bytes(projection))


def main(argv: list[str] | None = None) -> int:
    if not authoritative_runtime_active():
        print(
            "python site runtime verification requires /usr/bin/python3 -I -S -B and the frozen CLT runtime",
            file=sys.stderr,
        )
        return 2
    parser = argparse.ArgumentParser(
        description="Verify the frozen Python user-site runtime tree without importing site packages."
    )
    parser.add_argument("--verify-python-site-lock", metavar="ABSOLUTE_LOCK_PATH", required=True)
    args = parser.parse_args(argv)
    lock_path = Path(args.verify_python_site_lock)
    if not lock_path.is_absolute():
        print("python site lock path must be absolute", file=sys.stderr)
        return 2
    try:
        result = verify_python_site_tree(lock_path)
    except (OSError, ValueError) as exc:
        print(f"python site runtime verification failed: {exc}", file=sys.stderr)
        return 1
    sys.stdout.buffer.write(canonical_bytes(result) + b"\n")
    return 0



# Ordinary v7 source review consumes the original mechanical receipt. It does not
# manufacture OCR/ASR/lip-sync evidence or enforce historical text-free policy.
def ordinary_path(value: str, root: Path) -> Path:
    if not isinstance(value, str) or not value or "\x00" in value:
        raise ValueError("invalid local source path")
    value = value.removeprefix("workspace:")
    p = Path(value).expanduser()
    return (p if p.is_absolute() else root / p).resolve(strict=True)


def ordinary_presentation(value: dict[str, Any] | None) -> dict[str, bool]:
    value = {} if value is None else value
    if not isinstance(value, dict):
        raise ValueError("invalid presentation")
    defaults = {"modelSubtitles": False, "titleCards": False,
                "localSubtitles": not value.get("modelSubtitles", False), "localCover": True}
    if not isinstance(value, dict) or any(k not in defaults or type(v) is not bool for k, v in value.items()):
        raise ValueError("invalid presentation")
    return {**defaults, **value}


def ordinary_manifest(job_path: Path, receipt_path: Path, source_path: Path) -> dict[str, Any]:
    job = json.loads(job_path.read_text("utf-8"))
    if job.get("schema_version") != "ark-human-video-job.v7":
        raise ValueError("ordinary source requires original v7 job")
    return {
        "schema_version": "source-qc.v3", "task_id": job["job_id"], "version": job["version"],
        "generation_job": {"path": str(job_path), "sha256": sha256_file(job_path)},
        "mechanical_receipt": {"path": str(receipt_path), "sha256": sha256_file(receipt_path)},
        "source_video": {"path": str(source_path), "sha256": sha256_file(source_path)},
        "presentation": ordinary_presentation(job.get("presentation")),
    }


def validate_ordinary_source(data: dict[str, Any], root: Path) -> dict[str, Any]:
    errors: list[dict[str, str]] = []
    def error(code: str, message: str) -> None:
        errors.append({"code": code, "path": "$", "message": message})
    try:
        if data.get("schema_version") != "source-qc.v3":
            raise ValueError("unsupported ordinary source manifest")
        paths = {}
        for key in ("generation_job", "mechanical_receipt", "source_video"):
            binding = data[key]
            path = ordinary_path(binding["path"], root)
            if not path.is_file() or sha256_file(path) != binding["sha256"]:
                raise ValueError(key + " does not bind current artifact bytes")
            paths[key] = path
        job = json.loads(paths["generation_job"].read_text("utf-8"))
        receipt = json.loads(paths["mechanical_receipt"].read_text("utf-8"))
        if not isinstance(job, dict) or not isinstance(receipt, dict):
            raise ValueError("job and completion must be objects")
        if job.get("schema_version") != "ark-human-video-job.v7":
            raise ValueError("wrong generation job schema")
        if data.get("task_id") != job.get("job_id") or data.get("version") != job.get("version"):
            raise ValueError("source manifest belongs to a different original request")
        if receipt.get("schema_version") != "ark-generation-completion.v2" or receipt.get("job_id") != job["job_id"]:
            raise ValueError("completion belongs to a different original request")
        if receipt.get("job_digest") != sha256_bytes(canonical_bytes(job)):
            raise ValueError("completion does not bind original job")
        if receipt.get("state") != "SUCCEEDED" or not receipt.get("task_id") or not receipt.get("request_id"):
            raise ValueError("completion does not establish successful original task")
        video = receipt.get("video", {})
        if not isinstance(video, dict):
            raise ValueError("completion video must be an object")
        if video.get("sha256") != data["source_video"]["sha256"] or video.get("size_bytes") != paths["source_video"].stat().st_size:
            raise ValueError("completion does not bind video bytes and size")
        if ordinary_path(video.get("path"), root) != paths["source_video"]:
            raise ValueError("completion selects a different video")
        qc = receipt.get("qc", {})
        if not isinstance(qc, dict):
            raise ValueError("completion QC must be an object")
        if any(qc.get(k) is not True for k in ("passed", "probe_passed", "complete_decode_passed")):
            error("SOURCE_MECHANICAL_QC_INVALID", "original main-video probe/decode did not pass")
        if job.get("settings", {}).get("generate_audio") is True and qc.get("audio_track_present") is not True:
            error("REQUESTED_AUDIO_MISSING", "requested audio was not established in the original receipt")
        presentation = ordinary_presentation(job.get("presentation"))
        if data.get("presentation") != presentation:
            raise ValueError("presentation differs from original request")
    except (OSError, ValueError, KeyError, TypeError) as exc:
        error("SOURCE_BINDING_INVALID", str(exc))
        presentation = {}
    ready = not errors
    return {
        "schema_version": "source-master-validation-receipt.v3",
        "task_id": data.get("task_id"), "version": data.get("version"),
        "status": "PASS" if ready else "BLOCKED",
        "decision": "MAIN_VIDEO_RECEIPT_ACCEPTED" if ready else "SOURCE_REVIEW_BLOCKED",
        "scope": "ORIGINAL_MECHANICAL_RECEIPT_AND_ARTIFACT_BINDING",
        "presentation": presentation,
        "checks": {"mechanical_receipt": "PASS" if ready else "BLOCKED",
                   "ocr": "NOT_RUN", "asr": "NOT_RUN", "lip_sync": "NOT_RUN",
                   "visual_quality": "NOT_RUN", "audio_identity_and_listening": "NOT_RUN"},
        "downstream": {"render_allowed": ready, "ready_registration_allowed": False,
                       "platform_calls_allowed": False},
        "errors": errors,
        "side_effects": {"provider_calls": 0, "renders": 0, "network_calls": 0},
    }

if __name__ == "__main__":
    raise SystemExit(main())
