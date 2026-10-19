import hashlib
import importlib.util
import json
import os
from pathlib import Path
import struct
import sys
import tempfile
import types
import unittest
from unittest.mock import patch
import wave

import numpy as np

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/transcribe_local_wav.py"
SPEC = importlib.util.spec_from_file_location("transcribe_local_wav", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class LocalWavTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.wav = self.root / "input with spaces.wav"
        self.output = self.root / "transcript.json"
        self.checkpoint = self.root / "small.pt"
        self.checkpoint.write_bytes(b"test stub, not a production model")
        self.mlx = self.root / "local mlx"
        self.mlx.mkdir()
        (self.mlx / "config.json").write_text("{}")
        (self.mlx / "weights.safetensors").write_bytes(b"stub")
        self.pcm = struct.pack("<4h", -32768, -1, 0, 32767)
        self.make_wav()
        self.calls = []

    def make_wav(self, channels=1, rate=16000, width=2):
        with wave.open(str(self.wav), "wb") as stream:
            stream.setnchannels(channels)
            stream.setsampwidth(width)
            stream.setframerate(rate)
            stream.writeframes(self.pcm)

    def backend(self, audio, **kwargs):
        self.assertIsInstance(audio, np.ndarray)
        self.assertEqual(audio.dtype, np.float32)
        np.testing.assert_array_equal(audio, np.array([-1, -1 / 32768, 0, 32767 / 32768], dtype=np.float32))
        self.assertTrue(kwargs["word_timestamps"])
        self.assertEqual(os.environ["PATH"], "")
        self.assertEqual(os.environ["HF_HUB_OFFLINE"], "1")
        self.calls.append(kwargs)
        return {"text": "好", "language": "zh", "segments": [
            {"start": 0.0, "end": 0.00025, "text": "好", "words": [
                {"start": 0.0, "end": 0.00025, "word": "好", "probability": 0.9}]}]}

    def execute(self, backend="mlx"):
        forbidden = lambda *args, **kwargs: self.fail("load_audio must never be used")
        engine = types.SimpleNamespace(__version__="test", transcribe=self.backend, load_audio=forbidden)
        if backend == "whisper":
            def load_model(path, **kwargs):
                self.assertEqual(path, str(self.checkpoint.resolve()))
                return engine
            engine.load_model = load_model
        with patch.dict(os.environ, {"PATH": ""}), patch.dict(sys.modules, {
            "mlx_whisper" if backend == "mlx" else "whisper": engine,
            "mlx_whisper.audio": types.SimpleNamespace(load_audio=forbidden),
            "whisper.audio": types.SimpleNamespace(load_audio=forbidden),
        }):
            return MODULE.transcribe(self.wav, self.output, backend,
                                     str(self.mlx if backend == "mlx" else self.checkpoint))

    def test_mlx_array_empty_path_and_source_hashes(self):
        result = self.execute()
        self.assertEqual(self.calls[0]["path_or_hf_repo"], str(self.mlx.resolve()))
        self.assertEqual(result["source"]["sha256"], hashlib.sha256(self.wav.read_bytes()).hexdigest())
        self.assertEqual(result["source"]["pcm_sha256"], hashlib.sha256(self.pcm).hexdigest())
        self.assertEqual(result["source"]["duration_seconds"], 4 / 16000)
        self.assertEqual(result["words"][0]["word"], "好")
        self.assertEqual(json.loads(self.output.read_text()), result)
        self.assertEqual(result["status"], "TRANSCRIBED_NOT_QC")

    def test_whisper_array_empty_path(self):
        self.execute("whisper")
        self.assertFalse(self.calls[0]["fp16"])

    def test_rejects_model_name_before_import_or_output(self):
        with patch.object(MODULE.importlib, "import_module", side_effect=AssertionError("must not import backend")):
            with self.assertRaisesRegex(ValueError, "LOCAL_ABSOLUTE"):
                MODULE.transcribe(self.wav, self.output, "mlx", "mlx-community/model")
        self.assertFalse(self.output.exists())

    def test_missing_model_never_reaches_engine(self):
        with patch.object(MODULE, "transcribe_array", side_effect=AssertionError("must not run backend")):
            with self.assertRaises(FileNotFoundError):
                MODULE.transcribe(self.wav, self.output, "whisper", str(self.root / "missing.pt"))
        self.assertFalse(self.output.exists())

    def test_incomplete_mlx_model(self):
        (self.mlx / "weights.safetensors").unlink()
        with self.assertRaisesRegex(ValueError, "CONFIG_AND_WEIGHTS"):
            MODULE.local_model("mlx", str(self.mlx))

    def test_mlx_npz_local_model(self):
        (self.mlx / "weights.safetensors").rename(self.mlx / "weights.npz")
        self.assertEqual(MODULE.local_model("mlx", str(self.mlx)), self.mlx.resolve())

    def test_wrong_wav_format(self):
        for kwargs in ({"channels": 2}, {"rate": 44100}, {"width": 1}):
            with self.subTest(kwargs=kwargs):
                self.make_wav(**kwargs)
                with self.assertRaisesRegex(ValueError, "WAV_FORMAT"):
                    MODULE.read_wav(self.wav)

    def test_invalid_empty_and_truncated_wav(self):
        self.wav.write_bytes(b"not wav")
        with self.assertRaisesRegex(ValueError, "WAV_INVALID"):
            MODULE.read_wav(self.wav)
        self.pcm = b""
        self.make_wav()
        with self.assertRaisesRegex(ValueError, "EMPTY_OR_TRUNCATED"):
            MODULE.read_wav(self.wav)
        self.pcm = b"\x00\x00" * 4
        self.make_wav()
        self.wav.write_bytes(self.wav.read_bytes()[:-2])
        with self.assertRaisesRegex(ValueError, "EMPTY_OR_TRUNCATED"):
            MODULE.read_wav(self.wav)

    def test_existing_output_not_overwritten_or_transcribed(self):
        self.output.write_text("keep")
        with patch.object(MODULE, "transcribe_array", side_effect=AssertionError("must not transcribe")):
            with self.assertRaises(FileExistsError):
                self.execute()
        self.assertEqual(self.output.read_text(), "keep")

    def test_concurrent_output_not_overwritten(self):
        self.output.write_text("other writer")
        with self.assertRaises(FileExistsError):
            MODULE.write_new_json(self.output, {"new": True})
        self.assertEqual(self.output.read_text(), "other writer")
        self.assertEqual(list(self.root.glob(".asr-*")), [])

    def test_source_change_is_not_published(self):
        def changed(*args):
            self.wav.write_bytes(b"changed")
            return {"text": "", "segments": []}, "test"
        with patch.object(MODULE, "transcribe_array", side_effect=changed):
            with self.assertRaisesRegex(ValueError, "INPUT_CHANGED"):
                MODULE.transcribe(self.wav, self.output, "mlx", str(self.mlx))
        self.assertFalse(self.output.exists())

    def test_missing_word_timestamps_not_claimed_success(self):
        with self.assertRaisesRegex(ValueError, "WORD_TIMESTAMPS_MISSING"):
            MODULE.transcript_fields({"text": "好", "segments": [{"text": "好"}]})

    def test_nonempty_transcript_without_words_is_not_written(self):
        results = [
            {"text": "好", "segments": []},
            {"text": "好", "segments": [
                {"start": 0.0, "end": 0.00025, "text": "好", "words": []}]},
            {"text": "", "segments": [
                {"start": 0.0, "end": 0.00025, "text": "好", "words": []}]},
            {"text": "好", "segments": [
                {"start": 0.0, "end": 0.00025, "text": "", "words": []}]},
        ]
        for backend in ("mlx", "whisper"):
            for index, result in enumerate(results):
                with self.subTest(backend=backend, result=result):
                    self.output = self.root / f"invalid-{backend}-{index}.json"
                    with patch.object(self, "backend", return_value=result):
                        with self.assertRaisesRegex(ValueError, "WORD_TIMESTAMPS_MISSING"):
                            self.execute(backend)
                    self.assertFalse(self.output.exists())

    def test_silent_transcript_without_words_is_preserved(self):
        results = [
            {"text": "", "segments": []},
            {"text": " \n", "segments": [
                {"start": 0.0, "end": 0.00025, "text": " ", "words": []}]},
        ]
        for backend in ("mlx", "whisper"):
            for index, result in enumerate(results):
                with self.subTest(backend=backend, result=result):
                    self.output = self.root / f"silence-{backend}-{index}.json"
                    with patch.object(self, "backend", return_value=result):
                        payload = self.execute(backend)
                    self.assertEqual(payload["text"], result["text"])
                    self.assertEqual(payload["words"], [])
                    self.assertEqual(payload["status"], "TRANSCRIBED_NOT_QC")
                    self.assertEqual(json.loads(self.output.read_text()), payload)

    def test_offline_environment_restored_on_failure(self):
        with patch.dict(os.environ, {"HF_HUB_OFFLINE": "0"}), patch.object(MODULE.importlib, "import_module", side_effect=ImportError("missing")):
            with self.assertRaises(ImportError):
                MODULE.transcribe_array(np.zeros(1, np.float32), "mlx", self.mlx, "zh")
            self.assertEqual(os.environ["HF_HUB_OFFLINE"], "0")

    def test_cli_is_real_entry(self):
        with patch.object(sys, "argv", [str(SCRIPT), "--input", str(self.wav), "--output", str(self.output), "--backend", "mlx", "--model-path", str(self.mlx)]), patch.object(MODULE, "transcribe_array", return_value=({"text": "", "segments": []}, "test")):
            MODULE.main()
        self.assertTrue(self.output.exists())


if __name__ == "__main__":
    unittest.main()
