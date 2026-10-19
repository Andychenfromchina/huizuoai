from __future__ import annotations

import json
import os
import socket
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image, ImageDraw, ImageFont


SKILL = Path(__file__).resolve().parents[1]
FIXTURE = Path(__file__).resolve().parent / "fixtures" / "20260826-v1-asr-engine-output.json"

import sys
sys.path.insert(0, str(SKILL / "scripts"))

from collect_source_qc_evidence import (
    ProducerError,
    compile_and_run_vision,
    derive_actual_lines_from_anchor,
    extract_line_audio_clips,
    extract_frames,
    mkdir_no_clobber,
    normalize_spoken_text,
    parse_locked_dialogue,
    parse_probe,
    probe_all_frame_timestamps,
    project_asr,
    resolve_input,
    isolated_python_command,
    run_offline,
    secure_output_dir,
    validate_mechanical_receipt,
    validate_frame_census,
    validate_generation_job,
    validate_whisper_raw,
)
from source_qc_evidence_contract import (
    FFMPEG,
    ISOLATED_SITE_BOOTSTRAP,
    PYTHON,
    PYTHON_SITE_FILE_COUNT,
    PYTHON_SITE_LOCK_SHA256,
    PYTHON_SITE_ROOT,
    PYTHON_SITE_TOTAL_SIZE_BYTES,
    PYTHON_SITE_TREE_SHA256,
    SAMPLING_INTERVAL_MS,
    SAMPLING_STRATEGY,
    WHISPER_MODELS,
    WHISPER_TIMESTAMP_FLOAT_EPSILON_SECONDS,
    WHISPER_WORD_SEGMENT_END_MAX_SKEW_SECONDS,
    build_python_site_lock,
    relative_binding,
    sha256_file,
    verify_python_site_lock_value,
)
from validate_source_evidence_bundle import BundleErrors, replay_evidence, resolve_binding


def actual_lines(lines: list[dict], sample_id: str = "f000000") -> list[dict]:
    return [{
        "line_id": line["line_id"],
        "planned_start_ms": line["start_ms"],
        "planned_end_ms": line["end_ms"],
        "actual_start_ms": line["start_ms"],
        "actual_end_ms": line["end_ms"],
        "visual_sample_ids": [sample_id],
        "expected_text": line["expected_text"],
    } for line in lines]


def whisper_raw(words: list[dict], text: str | None = None, segment_end: float | None = None) -> dict:
    transcript = text if text is not None else "".join(word["word"] for word in words)
    end = segment_end if segment_end is not None else max(float(word["end"]) for word in words)
    return {
        "text": transcript,
        "segments": [{
            "id": 0,
            "seek": 0,
            "start": 0.0,
            "end": end,
            "text": transcript,
            "tokens": [1, 2, 3],
            "temperature": 0.0,
            "avg_logprob": -0.01,
            "compression_ratio": 1.0,
            "no_speech_prob": 0.01,
            "words": words,
        }],
        "language": "zh",
    }


class SourceEvidenceProducerTest(unittest.TestCase):
    def test_sampling_contract_requires_every_decoded_video_frame(self) -> None:
        self.assertEqual(SAMPLING_STRATEGY, "all_decoded_video_frames_v1")
        self.assertIsNone(SAMPLING_INTERVAL_MS)

    def test_network_sandbox_denies_even_local_socket_connection(self) -> None:
        server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            server.bind(("127.0.0.1", 0))
            server.listen(1)
            port = server.getsockname()[1]
            command = [
                str(PYTHON),
                "-c",
                f"import socket; s=socket.create_connection(('127.0.0.1',{port}),2); s.close()",
            ]
            with self.assertRaises(ProducerError) as caught:
                run_offline(command, timeout=5)
            self.assertEqual(caught.exception.code, "ENGINE_FAILED")
            self.assertIn("Operation not permitted", str(caught.exception))
        finally:
            server.close()

    def test_isolated_runtime_ignores_env_sitecustomize_and_shadow_dependencies(self) -> None:
        with tempfile.TemporaryDirectory(dir="/private/tmp") as directory:
            root = Path(directory).resolve()
            root.chmod(0o700)
            markers = {
                "sitecustomize": root / "sitecustomize-ran",
                "whisper": root / "shadow-whisper-ran",
                "yaml": root / "shadow-yaml-ran",
            }
            (root / "sitecustomize.py").write_text(
                f"from pathlib import Path; Path({str(markers['sitecustomize'])!r}).write_text('bad')\n",
                encoding="utf-8",
            )
            for name in ("whisper", "yaml"):
                (root / f"{name}.py").write_text(
                    f"from pathlib import Path; Path({str(markers[name])!r}).write_text('bad')\n",
                    encoding="utf-8",
                )
            pycache = root / "pycache"
            pycache.mkdir(mode=0o700)
            probe = (
                ISOLATED_SITE_BOOTSTRAP
                + "import json;"
                "import whisper,yaml;"
                "print(json.dumps({'whisper':whisper.__file__,'yaml':yaml.__file__,"
                "'path':sys.path,'env':dict(os.environ),'flags':[sys.flags.isolated,sys.flags.no_site]}))"
            )
            poisoned = {
                "PYTHONPATH": str(root),
                "PYTHONSTARTUP": str(root / "sitecustomize.py"),
                "PYTHONHOME": str(root),
                "DYLD_INSERT_LIBRARIES": str(root / "evil.dylib"),
                "LD_PRELOAD": str(root / "evil.so"),
            }
            with patch.dict(os.environ, poisoned, clear=False):
                result = run_offline(
                    [
                        str(PYTHON), "-I", "-S", "-B", "-c", probe,
                        str(pycache), str(PYTHON_SITE_ROOT),
                    ],
                    timeout=60,
                    cwd=root,
                    temp_root=root,
                )
            observed = json.loads(result.stdout)
            self.assertEqual(observed["flags"], [1, 1])
            self.assertTrue(observed["whisper"].startswith(str(PYTHON_SITE_ROOT)))
            self.assertTrue(observed["yaml"].startswith(str(PYTHON_SITE_ROOT)))
            self.assertNotIn(str(root), observed["path"])
            self.assertEqual(
                set(observed["env"]),
                {"PATH", "TMPDIR", "LANG", "LC_ALL"},
            )
            self.assertTrue(all(not marker.exists() for marker in markers.values()))

            help_result = run_offline(
                isolated_python_command(["--help"], pycache_prefix=pycache),
                timeout=60,
                cwd=root,
                temp_root=root,
            )
            self.assertIn("usage:", help_result.stdout.lower())
            self.assertTrue(all(not marker.exists() for marker in markers.values()))

    def test_python_site_tree_drift_is_fail_closed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            dependency = root / "dependency.py"
            dependency.write_text("VALUE = 1\n", encoding="utf-8")
            lock = build_python_site_lock(root)
            verified = verify_python_site_lock_value(root, lock)
            self.assertEqual(verified["file_count"], 1)
            dependency.write_text("VALUE = 2\n", encoding="utf-8")
            with self.assertRaises(ValueError):
                verify_python_site_lock_value(root, lock)

    def test_stdlib_only_runtime_lock_cli_is_exact_and_fail_closed(self) -> None:
        contract = SKILL / "scripts" / "source_qc_evidence_contract.py"
        lock = SKILL / "references" / "python-user-site-lock.v1.json"
        subprocess = __import__("subprocess")
        minimal_env = {
            "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
            "TMPDIR": "/private/tmp",
            "LANG": "en_US.UTF-8",
            "LC_ALL": "en_US.UTF-8",
            "PYTHONPATH": "/private/tmp/never-import-this",
        }
        success = subprocess.run(
            [
                str(PYTHON), "-I", "-S", "-B", str(contract),
                "--verify-python-site-lock", str(lock.resolve(strict=True)),
            ],
            env=minimal_env,
            text=True,
            capture_output=True,
            check=False,
            timeout=30,
        )
        self.assertEqual(success.returncode, 0, success.stderr)
        result = json.loads(success.stdout)
        self.assertEqual(
            result,
            {
                "path": str(PYTHON_SITE_ROOT),
                "tree_sha256": PYTHON_SITE_TREE_SHA256,
                "file_count": PYTHON_SITE_FILE_COUNT,
                "total_size_bytes": PYTHON_SITE_TOTAL_SIZE_BYTES,
                "manifest_sha256": PYTHON_SITE_LOCK_SHA256,
            },
        )
        self.assertEqual(
            success.stdout,
            json.dumps(result, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n",
        )
        ordinary = subprocess.run(
            [str(PYTHON), str(contract), "--verify-python-site-lock", str(lock.resolve(strict=True))],
            env=minimal_env,
            text=True,
            capture_output=True,
            check=False,
            timeout=10,
        )
        self.assertEqual(ordinary.returncode, 2)
        self.assertEqual(ordinary.stdout, "")
        self.assertIn("requires /usr/bin/python3 -I -S -B", ordinary.stderr)

        with tempfile.TemporaryDirectory(dir="/private/tmp") as directory:
            linked_parent = Path(directory) / "linked-lock-parent"
            linked_parent.symlink_to(lock.parent, target_is_directory=True)
            symlink_failure = subprocess.run(
                [
                    str(PYTHON), "-I", "-S", "-B", str(contract),
                    "--verify-python-site-lock", str(linked_parent / lock.name),
                ],
                env=minimal_env,
                text=True,
                capture_output=True,
                check=False,
                timeout=10,
            )
        self.assertNotEqual(symlink_failure.returncode, 0)
        self.assertEqual(symlink_failure.stdout, "")
        self.assertIn("parent chain", symlink_failure.stderr)

        with tempfile.TemporaryDirectory(dir="/private/tmp") as directory:
            drifted = Path(directory) / lock.name
            drifted.write_bytes(lock.read_bytes() + b"\n")
            failure = subprocess.run(
                [
                    str(PYTHON), "-I", "-S", "-B", str(contract),
                    "--verify-python-site-lock", str(drifted),
                ],
                env=minimal_env,
                text=True,
                capture_output=True,
                check=False,
                timeout=10,
            )
        self.assertNotEqual(failure.returncode, 0)
        self.assertEqual(failure.stdout, "")
        self.assertIn("verification failed", failure.stderr)

    def test_pinned_ffmpeg_census_and_apple_vision_execute_on_every_frame(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            source = root / "source.mp4"
            subprocess = __import__("subprocess")
            subprocess.run([
                str(FFMPEG), "-nostdin", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "color=c=black:s=32x32:r=4:d=0.5",
                "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono:d=0.5",
                "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
                str(source),
            ], check=True)
            timestamps = probe_all_frame_timestamps(source)
            output = root / "evidence"
            output.mkdir(mode=0o700)
            frames = extract_frames(source, output, timestamps, root)
            self.assertEqual(len(frames), len(timestamps))
            self.assertGreaterEqual(len(frames), 2)
            _, _, results, status = compile_and_run_vision(frames, output, root)
            self.assertEqual(len(results), len(frames))
            self.assertIn(status, {"PASS", "BLOCKED"})
            text_image = root / "known-text.png"
            image = Image.new("RGB", (1000, 400), "white")
            draw = ImageDraw.Draw(image)
            font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 120)
            draw.text((50, 120), "AI EMPLOYEE", font=font, fill="black")
            image.save(text_image)
            text_output = root / "vision-text"
            text_output.mkdir(mode=0o700)
            text_frames = [{
                "sample_id": "f000000",
                "timestamp_ms": 0,
                **relative_binding(text_image, root),
            }]
            _, _, text_results, text_status = compile_and_run_vision(text_frames, text_output, root)
            self.assertEqual(text_status, "BLOCKED")
            self.assertTrue(text_results[0]["detections"])

    def test_multiple_audio_streams_are_refused_before_frame_census(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            source = root / "two-audio-tracks.mp4"
            subprocess = __import__("subprocess")
            subprocess.run([
                str(FFMPEG), "-nostdin", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "color=c=black:s=32x32:r=4:d=0.5",
                "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono:d=0.5",
                "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono:d=0.5",
                "-map", "0:v:0", "-map", "1:a:0", "-map", "2:a:0",
                "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
                str(source),
            ], check=True)
            with self.assertRaises(ProducerError) as caught:
                parse_probe(source)
            self.assertEqual(caught.exception.code, "PROBE_FAILED")
            self.assertIn("exactly two total streams", str(caught.exception))

    def test_mov_text_subtitle_stream_is_refused_before_frame_census(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            subtitle = root / "hidden.srt"
            subtitle.write_text(
                "1\n00:00:00,000 --> 00:00:00,400\nHIDDEN MODEL TEXT\n",
                encoding="utf-8",
            )
            source = root / "one-video-one-audio-one-subtitle.mp4"
            subprocess = __import__("subprocess")
            subprocess.run([
                str(FFMPEG), "-nostdin", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "color=c=black:s=32x32:r=4:d=0.5",
                "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono:d=0.5",
                "-f", "srt", "-i", str(subtitle),
                "-map", "0:v:0", "-map", "1:a:0", "-map", "2:s:0",
                "-t", "0.5", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-c:s", "mov_text", str(source),
            ], check=True)
            with patch("collect_source_qc_evidence.probe_all_frame_timestamps") as heavy_census:
                with self.assertRaises(ProducerError) as caught:
                    parse_probe(source)
            self.assertEqual(caught.exception.code, "PROBE_FAILED")
            self.assertIn("subtitle", str(caught.exception))
            heavy_census.assert_not_called()

    def test_data_stream_is_refused_before_frame_census(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            payload = root / "opaque-data.bin"
            payload.write_bytes(b"P0-OPAQUE-DATA-STREAM")
            source = root / "one-video-one-audio-one-data.ts"
            subprocess = __import__("subprocess")
            subprocess.run([
                str(FFMPEG), "-nostdin", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "color=c=black:s=32x32:r=4:d=0.5",
                "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono:d=0.5",
                "-f", "data", "-i", str(payload),
                "-map", "0:v:0", "-map", "1:a:0", "-map", "2:0",
                "-t", "0.5", "-c:v", "mpeg2video", "-c:a", "mp2",
                "-c:d", "copy", "-f", "mpegts", str(source),
            ], check=True)
            with patch("collect_source_qc_evidence.probe_all_frame_timestamps") as heavy_census:
                with self.assertRaises(ProducerError) as caught:
                    parse_probe(source)
            self.assertEqual(caught.exception.code, "PROBE_FAILED")
            self.assertIn("data", str(caught.exception))
            heavy_census.assert_not_called()

    def test_actual_windows_come_from_full_track_words_not_prompt_plan(self) -> None:
        lines = [
            {"line_id": "L1", "start_ms": 0, "end_ms": 3000, "expected_text": "第一句"},
            {"line_id": "L2", "start_ms": 3000, "end_ms": 8000, "expected_text": "第二句"},
            {"line_id": "L3", "start_ms": 8000, "end_ms": 12000, "expected_text": "第三句"},
            {"line_id": "L4", "start_ms": 12000, "end_ms": 15000, "expected_text": "第四句"},
        ]
        words = [
            {"word": line["expected_text"], "start": start, "end": end, "probability": 0.99}
            for line, start, end in zip(lines, (0.0, 4.4, 7.18, 11.5), (4.4, 7.18, 11.5, 14.46))
        ]
        raw = whisper_raw(words, segment_end=14.46)
        validate_whisper_raw(raw, "plan-drift", 15.0)
        derived = derive_actual_lines_from_anchor(
            lines, raw, duration_ms=15000, timestamps_ms=list(range(0, 15001, 1000))
        )
        self.assertEqual(
            [(line["actual_start_ms"], line["actual_end_ms"]) for line in derived],
            [(0, 4400), (4400, 7180), (7180, 11500), (11500, 14460)],
        )
        full = [{
            "engine_id": model["engine_id"], "status": "PASS",
            "transcript": "".join(line["expected_text"] for line in lines), "confidence": 0.9,
        } for model in WHISPER_MODELS]
        per_line = [[{
            "engine_id": model["engine_id"], "status": "PASS",
            "transcript": line["expected_text"], "confidence": 0.9,
        } for model in WHISPER_MODELS] for line in lines]
        projected, _ = project_asr(
            lines, full, per_line, actual_lines=derived,
            alignment_anchor_engine_id=WHISPER_MODELS[1]["engine_id"],
        )
        self.assertEqual(projected["status"], "PASS")
        self.assertNotEqual(projected["lines"][0]["planned_end_ms"], projected["lines"][0]["actual_end_ms"])

    def test_secondary_two_character_full_track_noise_is_auditable_not_blocking(self) -> None:
        expected = "客户半夜来问价，你早上才回？慢一步，单子可能就丢了。小金按规矩先接住：回复、跟进、留痕。AI员工，先把活接住，才算数。"
        observed = expected.replace("留痕", "流衡")
        normalized_expected = normalize_spoken_text(expected)
        normalized_observed = normalize_spoken_text(observed)
        self.assertEqual(len(normalized_expected), 48)
        self.assertEqual(sum(a != b for a, b in zip(normalized_expected, normalized_observed)), 2)
        self.assertLessEqual(2 / len(normalized_expected), 0.05)
        lines = [{"line_id": "L1", "start_ms": 0, "end_ms": 15000, "expected_text": expected}]
        full = [
            {"engine_id": WHISPER_MODELS[0]["engine_id"], "status": "PASS", "transcript": observed, "confidence": 0.9},
            {"engine_id": WHISPER_MODELS[1]["engine_id"], "status": "PASS", "transcript": expected, "confidence": 0.9},
        ]
        projected, material_mismatches = project_asr(
            lines, full, [[item.copy() for item in full]],
            actual_lines=actual_lines(lines),
            alignment_anchor_engine_id=WHISPER_MODELS[1]["engine_id"],
        )
        self.assertEqual(projected["status"], "PASS")
        self.assertEqual(material_mismatches, [])
        self.assertTrue(any(
            item["classification"] == "SECONDARY_FULL_TRACK_SUBSTITUTION_NOISE"
            for item in projected["disagreements"]
        ))

    def test_successful_secondary_insert_delete_reorder_and_large_substitution_are_disagreements(self) -> None:
        expected = "甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥"
        lines = [{"line_id": "L1", "start_ms": 0, "end_ms": 5000, "expected_text": expected}]
        disagreement_cases = {
            "insertion": (expected + "多", "SECONDARY_FULL_TRACK_INSERTION_DELETION"),
            "deletion": (expected[:-1], "SECONDARY_FULL_TRACK_INSERTION_DELETION"),
            "reorder": (expected[1] + expected[0] + expected[2:], "SECONDARY_FULL_TRACK_REORDER"),
            "substitution_over_threshold": (
                "天地人" + expected[3:],
                "SECONDARY_FULL_TRACK_SUBSTITUTION_EXCEEDS_THRESHOLD",
            ),
        }
        per_line = [[{
            "engine_id": model["engine_id"], "status": "PASS", "transcript": expected, "confidence": 0.9,
        } for model in WHISPER_MODELS]]
        for case, (observed, classification) in disagreement_cases.items():
            full = [
                {"engine_id": WHISPER_MODELS[0]["engine_id"], "status": "PASS", "transcript": observed, "confidence": 0.9},
                {"engine_id": WHISPER_MODELS[1]["engine_id"], "status": "PASS", "transcript": expected, "confidence": 0.9},
            ]
            with self.subTest(case=case):
                projected, material_mismatches = project_asr(
                    lines, full, per_line,
                    actual_lines=actual_lines(lines),
                    alignment_anchor_engine_id=WHISPER_MODELS[1]["engine_id"],
                )
                self.assertEqual(projected["status"], "PASS")
                self.assertEqual(material_mismatches, [])
                self.assertEqual(projected["material_mismatches"], [])
                self.assertEqual(projected["evidence_uncertainties"], [])
                full_track_disagreements = [
                    item for item in projected["disagreements"] if item["scope"] == "FULL_TRACK"
                ]
                self.assertEqual(len(full_track_disagreements), 1)
                self.assertEqual(full_track_disagreements[0]["classification"], classification)
                self.assertEqual(full_track_disagreements[0]["resolution"], "EXACT_FULL_TRACK_ANCHOR_CONTROLS")

    def test_secondary_unavailable_and_no_exact_anchor_are_evidence_uncertain(self) -> None:
        expected = "甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥"
        lines = [{"line_id": "L1", "start_ms": 0, "end_ms": 5000, "expected_text": expected}]
        per_line = [[{
            "engine_id": model["engine_id"], "status": "PASS", "transcript": expected, "confidence": 0.9,
        } for model in WHISPER_MODELS]]
        unavailable = [
            {"engine_id": WHISPER_MODELS[0]["engine_id"], "status": "UNCERTAIN", "transcript": "", "confidence": 0.0},
            {"engine_id": WHISPER_MODELS[1]["engine_id"], "status": "PASS", "transcript": expected, "confidence": 0.9},
        ]
        projected, material_mismatches = project_asr(
            lines, unavailable, per_line,
            actual_lines=actual_lines(lines),
            alignment_anchor_engine_id=WHISPER_MODELS[1]["engine_id"],
        )
        self.assertEqual(projected["status"], "BLOCKED")
        self.assertEqual(material_mismatches, [])
        self.assertTrue(any(
            item["reason"].startswith("FULL_TRACK_ENGINE_UNAVAILABLE:")
            for item in projected["evidence_uncertainties"]
        ))

        wrong = [{
            "engine_id": model["engine_id"], "status": "PASS", "transcript": expected[:-1], "confidence": 0.9,
        } for model in WHISPER_MODELS]
        projected, material_mismatches = project_asr(
            lines, wrong, per_line,
            actual_lines=actual_lines(lines),
            alignment_anchor_engine_id=WHISPER_MODELS[1]["engine_id"],
        )
        self.assertEqual(projected["status"], "BLOCKED")
        self.assertEqual(material_mismatches, [])
        self.assertTrue(any(
            item["reason"] == "NO_EXACT_FULL_TRACK_ALIGNMENT_ANCHOR"
            for item in projected["evidence_uncertainties"]
        ))

    def test_word_timestamps_reject_nonfinite_reverse_and_out_of_bounds(self) -> None:
        base = whisper_raw([
            {"word": "第一", "start": 0.0, "end": 0.5, "probability": 0.9},
            {"word": "第二", "start": 0.5, "end": 1.0, "probability": 0.9},
        ])
        for mutate in ("nan", "inf", "reverse", "bounds"):
            raw = json.loads(json.dumps(base))
            if mutate == "nan":
                raw["segments"][0]["words"][0]["probability"] = float("nan")
            elif mutate == "inf":
                raw["segments"][0]["start"] = float("inf")
            elif mutate == "reverse":
                raw["segments"][0]["words"][1]["start"] = 0.4
            else:
                raw["segments"][0]["words"][1]["end"] = 1.1
            with self.subTest(mutate=mutate), self.assertRaises(ProducerError):
                validate_whisper_raw(raw, mutate, 1.0)

    def test_word_segment_end_allows_one_centisecond_plus_float_tail_only(self) -> None:
        self.assertEqual(WHISPER_WORD_SEGMENT_END_MAX_SKEW_SECONDS, 0.01)
        self.assertEqual(WHISPER_TIMESTAMP_FLOAT_EPSILON_SECONDS, 1e-12)
        observed = whisper_raw([
            {"word": "留", "start": 9.6, "end": 9.8, "probability": 0.9},
            {"word": "痕", "start": 9.8, "end": 10.010000000000002, "probability": 0.9},
        ], segment_end=10.0)
        observed["segments"][0]["start"] = 9.6
        self.assertEqual(validate_whisper_raw(observed, "observed-medium", 15.09)[0], "留痕")

        over_epsilon = json.loads(json.dumps(observed))
        over_epsilon["segments"][0]["words"][-1]["end"] = 10.010000000002
        with self.assertRaises(ProducerError):
            validate_whisper_raw(over_epsilon, "over-float-epsilon", 15.09)

        over_tick = json.loads(json.dumps(observed))
        over_tick["segments"][0]["words"][-1]["end"] = 10.011
        with self.assertRaises(ProducerError):
            validate_whisper_raw(over_tick, "over-centisecond", 15.09)

    def test_word_segment_end_tolerance_does_not_escape_audio_duration(self) -> None:
        raw = whisper_raw([
            {"word": "末", "start": 0.8, "end": 1.010000000000002, "probability": 0.9},
        ], segment_end=1.0)
        raw["segments"][0]["start"] = 0.8
        with self.assertRaises(ProducerError) as caught:
            validate_whisper_raw(raw, "audio-bound", 1.0)
        self.assertEqual(caught.exception.code, "WHISPER_OUTPUT_INVALID")

    def test_word_segment_end_tolerance_rejects_word_entirely_after_segment(self) -> None:
        raw = whisper_raw([
            {"word": "外", "start": 1.001, "end": 1.005, "probability": 0.9},
        ], segment_end=1.0)
        with self.assertRaises(ProducerError):
            validate_whisper_raw(raw, "outside-segment", 2.0)

    def test_word_segment_end_tolerance_is_terminal_word_only(self) -> None:
        raw = whisper_raw([
            {"word": "非", "start": 0.99, "end": 1.005, "probability": 0.9},
            {"word": "末", "start": 1.005, "end": 1.01, "probability": 0.9},
        ], segment_end=1.0)
        with self.assertRaises(ProducerError):
            validate_whisper_raw(raw, "non-terminal-overrun", 2.0)

    def test_only_segment_leading_zero_duration_word_is_allowed(self) -> None:
        real = whisper_raw([
            {"word": "客", "start": 0.0, "end": 0.0, "probability": 0.8},
            {"word": "户", "start": 0.0, "end": 0.5, "probability": 0.9},
        ], segment_end=0.5)
        self.assertEqual(validate_whisper_raw(real, "real-leading-zero", 0.5)[0], "客户")
        interior = whisper_raw([
            {"word": "客", "start": 0.0, "end": 0.2, "probability": 0.8},
            {"word": "户", "start": 0.2, "end": 0.2, "probability": 0.9},
        ], segment_end=0.5)
        with self.assertRaises(ProducerError):
            validate_whisper_raw(interior, "interior-zero", 0.5)

    def test_alignment_boundary_inside_word_and_missing_actual_window_fail_closed(self) -> None:
        lines = [
            {"line_id": "L1", "start_ms": 0, "end_ms": 1000, "expected_text": "第一句"},
            {"line_id": "L2", "start_ms": 1000, "end_ms": 2000, "expected_text": "第二句"},
        ]
        raw = whisper_raw([{
            "word": "第一句第二句", "start": 0.0, "end": 2.0, "probability": 0.9,
        }], segment_end=2.0)
        with self.assertRaises(ProducerError) as caught:
            derive_actual_lines_from_anchor(lines, raw, duration_ms=2000, timestamps_ms=[0, 1000, 2000])
        self.assertEqual(caught.exception.code, "ALIGNMENT_BOUNDARY_INSIDE_WORD")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "source.mp4"
            source.write_bytes(b"x")
            output = root / "out"
            output.mkdir()
            with self.assertRaises(ProducerError) as missing:
                extract_line_audio_clips(source, lines, output, root)
        self.assertEqual(missing.exception.code, "ASR_ALIGNMENT_INVALID")

    def test_output_ancestor_symlink_is_rejected_even_when_it_points_inside_root(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            real = root / "real"
            (real / "nested").mkdir(parents=True)
            alias = root / "alias"
            alias.symlink_to(real, target_is_directory=True)
            with self.assertRaises(ProducerError) as caught:
                secure_output_dir(str(alias / "nested" / "new-evidence"), root)
            self.assertEqual(caught.exception.code, "OUTPUT_SYMLINK")

    def test_v1_traditional_text_and_fuze_fuze_typo_are_blocked(self) -> None:
        fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
        per_line = []
        for index, line in enumerate(fixture["locked_lines"]):
            per_line.append([
                {
                    "engine_id": WHISPER_MODELS[0]["engine_id"],
                    "status": "PASS",
                    "transcript": fixture["small_transcripts"][index],
                    "confidence": 0.9,
                },
                {
                    "engine_id": WHISPER_MODELS[1]["engine_id"],
                    "status": "PASS",
                    "transcript": fixture["medium_transcripts"][index],
                    "confidence": 0.9,
                },
            ])
        full_results = [
            {
                "engine_id": WHISPER_MODELS[0]["engine_id"],
                "status": "PASS",
                "transcript": "".join(fixture["small_transcripts"]),
                "confidence": 0.9,
            },
            {
                "engine_id": WHISPER_MODELS[1]["engine_id"],
                "status": "PASS",
                "transcript": "".join(fixture["medium_transcripts"]),
                "confidence": 0.9,
            },
        ]
        projected, material_mismatches = project_asr(
            fixture["locked_lines"], full_results, per_line,
            actual_lines=actual_lines(fixture["locked_lines"]),
            alignment_anchor_engine_id=WHISPER_MODELS[1]["engine_id"],
        )
        self.assertEqual(projected["status"], "BLOCKED")
        self.assertEqual(material_mismatches, [])
        self.assertEqual({item["line_id"] for item in projected["evidence_uncertainties"]}, {"__FULL_TRACK__"})
        self.assertTrue(any(item["reason"] == "NO_EXACT_FULL_TRACK_ALIGNMENT_ANCHOR" for item in projected["evidence_uncertainties"]))

    def test_extra_gap_speech_blocks_even_when_every_line_clip_matches(self) -> None:
        lines = [
            {"line_id": "L1", "start_ms": 1000, "end_ms": 2000, "expected_text": "第一句"},
            {"line_id": "L2", "start_ms": 3000, "end_ms": 4000, "expected_text": "第二句"},
        ]
        per_line = [
            [
                {"engine_id": model["engine_id"], "status": "PASS", "transcript": line["expected_text"], "confidence": 0.9}
                for model in WHISPER_MODELS
            ]
            for line in lines
        ]
        full = [
            {
                "engine_id": model["engine_id"],
                "status": "PASS",
                "transcript": "第一句窗口外多余语音第二句",
                "confidence": 0.9,
            }
            for model in WHISPER_MODELS
        ]
        projected, material_mismatches = project_asr(
            lines, full, per_line,
            actual_lines=actual_lines(lines),
            alignment_anchor_engine_id=WHISPER_MODELS[1]["engine_id"],
        )
        self.assertEqual(projected["status"], "BLOCKED")
        self.assertEqual(material_mismatches, [])
        self.assertEqual({item["line_id"] for item in projected["evidence_uncertainties"]}, {"__FULL_TRACK__"})

    def test_replay_blocks_internally_rehashed_fake_frame_audio_and_raw_outputs(self) -> None:
        lines = [{"line_id": "L1", "start_ms": 0, "end_ms": 1000, "expected_text": "锁定台词"}]
        full_results = [
            {"engine_id": model["engine_id"], "status": "PASS", "transcript": "锁定台词", "confidence": 0.9}
            for model in WHISPER_MODELS
        ]
        per_line = [[item.copy() for item in full_results]]
        actual = actual_lines(lines)
        projection, material_mismatches = project_asr(
            lines, full_results, per_line,
            actual_lines=actual,
            alignment_anchor_engine_id=WHISPER_MODELS[1]["engine_id"],
        )
        base_bundle = {
            "probe": {"duration_ms": 1000},
            "sampling": {"timestamps_ms": [0], "frames": [{"sample_id": "f000000", "timestamp_ms": 0, "sha256": "a" * 64}]},
            "ocr": {
                "status": "PASS",
                "results": [{
                    "sample_id": "f000000", "frame_sha256": "a" * 64,
                    "status": "PASS", "detections": [], "error": None,
                }],
            },
            "asr": {
                "full_track": {"path": "fake-full.wav", "sha256": "c" * 64},
                "full_track_expected_text": "锁定台词",
                "full_track_engine_results": full_results,
                "engines": [
                    {
                        "status": "PASS",
                        "raw_outputs": [
                            {"line_id": "__FULL_TRACK__", "path": "raw-full.json", "sha256": "e" * 64},
                            {"line_id": "L1", "path": "raw-line.json", "sha256": "e" * 64},
                        ],
                    }
                    for _ in WHISPER_MODELS
                ],
                "lines": [{
                    **actual[0],
                    "audio_clip": {"path": "fake-line.wav", "sha256": "d" * 64},
                    "engine_results": per_line[0],
                }],
                "disagreements": [],
                "material_mismatches": material_mismatches,
                "evidence_uncertainties": projection["evidence_uncertainties"],
                "alignment_anchor_engine_id": WHISPER_MODELS[1]["engine_id"],
            },
        }
        replay_frames = [{"sample_id": "f000000", "timestamp_ms": 0, "path": "frame.png", "sha256": "b" * 64}]
        replay_vision = [{
            "sample_id": "f000000", "frame_sha256": "b" * 64,
            "status": "PASS", "detections": [], "error": None,
        }]
        replay_engines = [
            {
                "engine_id": model["engine_id"],
                "model_sha256": model["sha256"],
                "status": "PASS",
                "raw_outputs": [
                    {"line_id": "__FULL_TRACK__", "path": "r-full.json", "sha256": "f" * 64},
                    {"line_id": "L1", "path": "r-line.json", "sha256": "f" * 64},
                ],
            }
            for model in WHISPER_MODELS
        ]
        replay_full_metadata = [{**engine, "raw_outputs": [engine["raw_outputs"][0]]} for engine in replay_engines]
        replay_line_metadata = [{**engine, "raw_outputs": [engine["raw_outputs"][1]]} for engine in replay_engines]
        with tempfile.TemporaryDirectory() as directory, \
             patch("validate_source_evidence_bundle.probe_all_frame_timestamps", return_value=[0]), \
             patch("validate_source_evidence_bundle.extract_frames", return_value=replay_frames), \
             patch("validate_source_evidence_bundle.compile_and_run_vision", return_value=({}, {}, replay_vision, "PASS")), \
             patch("validate_source_evidence_bundle.extract_full_audio", return_value={"path": "replay/full.wav", "sha256": "9" * 64}), \
             patch("validate_source_evidence_bundle.select_alignment_anchor", return_value=(WHISPER_MODELS[1]["engine_id"], actual)), \
             patch("validate_source_evidence_bundle.extract_line_audio_clips", return_value=[{"path": "replay/line.wav", "sha256": "8" * 64}]), \
             patch("validate_source_evidence_bundle.run_whisper_items", side_effect=[
                 (replay_full_metadata, [full_results], [[None, None]]),
                 (replay_line_metadata, per_line, [[None, None]]),
             ]):
            errors = BundleErrors()
            source = Path(directory) / "source.mp4"
            source.write_bytes(b"source")
            replay_evidence(base_bundle, source, lines, errors)
        codes = {item["code"] for item in errors.items}
        self.assertIn("EVIDENCE_REPLAY_FRAME_MISMATCH", codes)
        self.assertIn("EVIDENCE_REPLAY_AUDIO_MISMATCH", codes)
        self.assertIn("EVIDENCE_REPLAY_ASR_RAW_MISMATCH", codes)

    def test_locked_dialogue_rejects_duplicate_text(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "locked.json"
            path.write_text(json.dumps({
                "schema_version": "locked-dialogue.v1",
                "job_id": "fixture-job",
                "version": "V1",
                "lines": [
                    {"line_id": "L1", "start_ms": 0, "end_ms": 1000, "expected_text": "重复"},
                    {"line_id": "L2", "start_ms": 1000, "end_ms": 2000, "expected_text": "重复"},
                ],
            }, ensure_ascii=False), encoding="utf-8")
            with self.assertRaises(ProducerError) as caught:
                parse_locked_dialogue(path, "fixture-job", "V1", 2000)
            self.assertEqual(caught.exception.code, "LOCKED_DIALOGUE_TEXT")

    def test_seedance_20_cannot_use_seedance_25_twenty_second_profile(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            policy = root / "config" / "contracts" / "video-generation-policy.v1.json"
            policy.parent.mkdir(parents=True)
            workspace = next(parent for parent in SKILL.parents if (parent / "config" / "contracts").is_dir())
            policy.write_bytes((workspace / "config" / "contracts" / "video-generation-policy.v1.json").read_bytes())
            dialogue = root / "locked-dialogue.v1.json"
            dialogue.write_text("{}", encoding="utf-8")
            job = root / "job.json"
            job.write_text(json.dumps({
                "schema_version": "ark-human-video-job.v2",
                "job_id": "fixture-job",
                "version": "V1",
                "locked_dialogue": relative_binding(dialogue, root),
                "policy_binding": {
                    **relative_binding(policy, root),
                    "schema_version": "baishang-video-production-policy.v1",
                    "version": "1.0.0",
                },
                "settings": {
                    "model": "doubao-seedance-2-0-260128",
                    "resolution": "720p",
                    "ratio": "9:16",
                    "duration_seconds": 20,
                    "fps_assumption": 24,
                    "generate_audio": True,
                },
            }), encoding="utf-8")
            with self.assertRaises(ProducerError) as caught:
                validate_generation_job(
                    job,
                    task_id="fixture-job",
                    version="V1",
                    locked_dialogue=dialogue,
                    policy=policy,
                    trusted_root=root,
                )
            self.assertEqual(caught.exception.code, "GENERATION_JOB_PROFILE")

    def test_frame_census_is_resource_bounded_before_extraction(self) -> None:
        with self.assertRaises(ProducerError) as caught:
            validate_frame_census(
                list(range(1201)),
                probe={"duration_ms": 15000, "avg_frame_rate": "24/1"},
                receipt={"qc": {}},
            )
        self.assertEqual(caught.exception.code, "FRAME_CENSUS_BOUNDS")

    def test_mechanical_receipt_must_bind_locked_dialogue_digest(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            source = root / "source.mp4"
            source.write_bytes(b"source")
            dialogue = root / "locked.json"
            dialogue.write_text("{}", encoding="utf-8")
            receipt = root / "completion.json"
            receipt.write_text(json.dumps({
                "schema_version": "ark-generation-completion.v1",
                "job_id": "fixture-job",
                "state": "SUCCEEDED",
                "outcome_code": "SOURCE_MECHANICAL_QC_PASSED",
                "paid_post_attempts": 1,
                "automatic_post_retries": 0,
                "locked_dialogue_sha256": "0" * 64,
                "video": {"path": "source.mp4", "sha256": sha256_file(source)},
                "qc": {
                    "scope": "SOURCE_MECHANICAL_QC",
                    "passed": True,
                    "probe_passed": True,
                    "complete_decode_passed": True,
                    "audio_track_present": True,
                    "errors": [],
                },
            }), encoding="utf-8")
            with self.assertRaises(ProducerError) as caught:
                validate_mechanical_receipt(
                    receipt,
                    task_id="fixture-job",
                    source=source,
                    source_sha256=sha256_file(source),
                    locked_dialogue_sha256=sha256_file(dialogue),
                    generation_job={},
                    profile={"duration_seconds": 15, "fps": 24},
                    probe={"duration_ms": 15000, "width": 720, "height": 1280, "avg_frame_rate": "24/1"},
                    trusted_root=root,
                )
            self.assertEqual(caught.exception.code, "MECHANICAL_RECEIPT_NOT_P0")

    def test_mechanical_receipt_declared_audio_stream_count_must_equal_one(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            source = root / "source.mp4"
            source.write_bytes(b"source")
            dialogue = root / "locked.json"
            dialogue.write_text("{}", encoding="utf-8")
            generation_job: dict[str, object] = {}
            receipt = root / "completion.json"
            receipt.write_text(json.dumps({
                "schema_version": "ark-generation-completion.v1",
                "job_id": "fixture-job",
                "state": "SUCCEEDED",
                "outcome_code": "SOURCE_MECHANICAL_QC_PASSED",
                "job_digest": __import__("hashlib").sha256(
                    json.dumps(generation_job, sort_keys=True, separators=(",", ":")).encode("utf-8")
                ).hexdigest(),
                "paid_post_attempts": 1,
                "automatic_post_retries": 0,
                "locked_dialogue_sha256": sha256_file(dialogue),
                "video": {"path": "source.mp4", "sha256": sha256_file(source)},
                "qc": {
                    "scope": "SOURCE_MECHANICAL_QC",
                    "passed": True,
                    "probe_passed": True,
                    "complete_decode_passed": True,
                    "audio_track_present": True,
                    "audio_streams": 2,
                    "duration_seconds": 15.0,
                    "width": 720,
                    "height": 1280,
                    "avg_frame_rate": "24/1",
                    "errors": [],
                },
            }), encoding="utf-8")
            with self.assertRaises(ProducerError) as caught:
                validate_mechanical_receipt(
                    receipt,
                    task_id="fixture-job",
                    source=source,
                    source_sha256=sha256_file(source),
                    locked_dialogue_sha256=sha256_file(dialogue),
                    generation_job=generation_job,
                    profile={"duration_seconds": 15, "fps": 24},
                    probe={
                        "duration_ms": 15000,
                        "width": 720,
                        "height": 1280,
                        "avg_frame_rate": "24/1",
                    },
                    trusted_root=root,
                )
            self.assertEqual(caught.exception.code, "MECHANICAL_RECEIPT_NOT_P0")
            self.assertIn("qc.audio_streams must equal 1", str(caught.exception))

    def test_mechanical_receipt_declared_total_streams_and_types_must_bind_probe(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            source = root / "source.mp4"
            source.write_bytes(b"source")
            dialogue = root / "locked.json"
            dialogue.write_text("{}", encoding="utf-8")
            generation_job: dict[str, object] = {}
            base_qc = {
                "scope": "SOURCE_MECHANICAL_QC",
                "passed": True,
                "probe_passed": True,
                "complete_decode_passed": True,
                "audio_track_present": True,
                "video_streams": 1,
                "audio_streams": 1,
                "total_streams": 2,
                "stream_types": ["audio", "video"],
                "duration_seconds": 15.0,
                "width": 720,
                "height": 1280,
                "avg_frame_rate": "24/1",
                "errors": [],
            }
            for drift, expected_message in (
                ({"total_streams": 3}, "qc.total_streams must equal 2"),
                ({"stream_types": ["audio", "subtitle", "video"]}, "qc.stream_types must equal canonical"),
            ):
                receipt = root / f"completion-{len(expected_message)}.json"
                receipt.write_text(json.dumps({
                    "schema_version": "ark-generation-completion.v1",
                    "job_id": "fixture-job",
                    "state": "SUCCEEDED",
                    "outcome_code": "SOURCE_MECHANICAL_QC_PASSED",
                    "job_digest": __import__("hashlib").sha256(
                        json.dumps(generation_job, sort_keys=True, separators=(",", ":")).encode("utf-8")
                    ).hexdigest(),
                    "paid_post_attempts": 1,
                    "automatic_post_retries": 0,
                    "locked_dialogue_sha256": sha256_file(dialogue),
                    "video": {"path": "source.mp4", "sha256": sha256_file(source)},
                    "qc": {**base_qc, **drift},
                }), encoding="utf-8")
                with self.assertRaises(ProducerError) as caught:
                    validate_mechanical_receipt(
                        receipt,
                        task_id="fixture-job",
                        source=source,
                        source_sha256=sha256_file(source),
                        locked_dialogue_sha256=sha256_file(dialogue),
                        generation_job=generation_job,
                        profile={"duration_seconds": 15, "fps": 24},
                        probe={
                            "duration_ms": 15000,
                            "width": 720,
                            "height": 1280,
                            "video_streams": 1,
                            "audio_streams": 1,
                            "total_streams": 2,
                            "stream_types": ["audio", "video"],
                            "avg_frame_rate": "24/1",
                        },
                        trusted_root=root,
                    )
                self.assertEqual(caught.exception.code, "MECHANICAL_RECEIPT_NOT_P0")
                self.assertIn(expected_message, str(caught.exception))

    def test_output_directory_is_no_clobber(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "evidence"
            mkdir_no_clobber(target)
            with self.assertRaises(ProducerError) as caught:
                mkdir_no_clobber(target)
            self.assertEqual(caught.exception.code, "NO_CLOBBER_REFUSED")

    def test_input_binding_rejects_parent_directory_symlink(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            real_parent = root / "real-parent"
            real_parent.mkdir()
            target = real_parent / "input.json"
            target.write_text("{}", encoding="utf-8")
            linked_parent = root / "linked-parent"
            linked_parent.symlink_to(real_parent, target_is_directory=True)
            with self.assertRaises(ProducerError) as caught:
                resolve_input(str(linked_parent / target.name), root, "fixture input")
            self.assertEqual(caught.exception.code, "INPUT_SYMLINK")

    def test_evidence_binding_rejects_parent_directory_symlink(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            real_parent = root / "real-parent"
            real_parent.mkdir()
            target = real_parent / "evidence.json"
            target.write_text("{}", encoding="utf-8")
            linked_parent = root / "linked-parent"
            linked_parent.symlink_to(real_parent, target_is_directory=True)
            errors = BundleErrors()
            resolved = resolve_binding(
                {
                    "path": f"{linked_parent.name}/{target.name}",
                    "sha256": sha256_file(target),
                },
                "$.fixture",
                root,
                errors,
            )
            self.assertIsNone(resolved)
            self.assertIn("EVIDENCE_BINDING_SYMLINK", {item["code"] for item in errors.items})


if __name__ == "__main__":
    unittest.main()
