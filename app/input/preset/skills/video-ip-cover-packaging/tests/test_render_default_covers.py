"""Behavioral defaults: real Pillow pixels, exact font faces and no overwrite."""
import contextlib
import copy
import hashlib
import io
import json
from pathlib import Path
import tempfile
import types
import unittest
from unittest.mock import patch

from PIL import Image, ImageFont

SKILL = Path(__file__).resolve().parents[1]
SCRIPT = SKILL / "scripts/render_default_covers.py"
wrapper = types.ModuleType("default_cover_under_test")
wrapper.__file__ = str(SCRIPT)
exec(compile(SCRIPT.read_bytes(), str(SCRIPT), "exec"), wrapper.__dict__)


class DefaultCoverBehaviorTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="default-cover-behavior-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.frame = self.root / "source.png"
        Image.new("RGB", (1920, 1920), (180, 210, 240)).save(self.frame)
        self.profile = json.loads(wrapper.PROFILE_PATH.read_bytes())

    def render(self, name="output", title="认知升级", **kwargs):
        with contextlib.redirect_stdout(io.StringIO()):
            return wrapper.render_default_covers(self.frame, title, "大陈带你看懂加法营销",
                                                 self.root / name, **kwargs)

    def changed_profile(self, mutate):
        profile = copy.deepcopy(self.profile)
        mutate(profile)
        original = Path.read_bytes
        return patch.object(Path, "read_bytes", lambda p, *a, **kw:
            json.dumps(profile).encode() if p == wrapper.PROFILE_PATH else original(p, *a, **kw))

    def test_four_five_six_character_titles_use_real_locked_geometry_and_fonts(self):
        for title in ("认知升级", "别再拼低价", "让客户主动来"):
            with self.subTest(title=title):
                receipt = self.render(name=title, title=title)
                self.assertEqual(receipt["style_id"], "cover-default-reference-v2")
                self.assertEqual(receipt["controls"]["non_text_draw_calls"], 0)
                self.assertFalse(receipt["controls"]["rectangle_panel"])
                self.assertFalse(receipt["controls"]["pad"])
                for output, expected in zip(receipt["outputs"], ((1080, 1440), (1440, 1080), (810, 1440))):
                    self.assertEqual(tuple(output["size"]), expected)
                    image_path = self.root / title / output["path"]
                    self.assertEqual(hashlib.sha256(image_path.read_bytes()).hexdigest(), output["sha256"])
                    with Image.open(image_path) as image:
                        self.assertEqual(image.size, expected)
                        # Full-bleed source continues to both borders, with no black/gray panel.
                        for y in (0, image.height // 3, image.height - 1):
                            left = image.getpixel((0, y))
                            self.assertEqual(left, image.getpixel((image.width - 1, y)))
                            self.assertTrue(0 < left[0] < left[1] < left[2])
                    preview = output["preview"]
                    with Image.open(self.root / title / preview["path"]) as image:
                        self.assertEqual(image.size, (int(expected[0] * .25 + .5), int(expected[1] * .25 + .5)))
                    primary, secondary = output["text"]
                    self.assertEqual(primary["font_family_style"], ["Noto Sans CJK SC", "Black"])
                    self.assertEqual(primary["font_index"], 0)
                    self.assertEqual(primary["fill"], [255, 255, 255])
                    self.assertEqual(primary["outline"], [18, 18, 18])
                    self.assertEqual(secondary["font_family_style"], ["Noto Sans CJK SC", "Medium"])
                    self.assertEqual(secondary["font_index"], 0)
                    self.assertEqual(secondary["fill"], [242, 198, 80])
                    self.assertEqual(primary["draw_xy"][1], int(expected[1] * .44) - int(primary["font_size"] * .5))
                    # New Owner spacing is measured between outlined ink, not baselines.
                    pfont = ImageFont.truetype(str((wrapper.PROFILE_PATH.parent / self.profile["fonts"]["title"]["path"]).resolve()), primary["font_size"])
                    sfont = ImageFont.truetype(str((wrapper.PROFILE_PATH.parent / self.profile["fonts"]["subtitle"]["path"]).resolve()), secondary["font_size"])
                    renderer = wrapper.load_dependencies(self.profile)
                    pb = renderer._ink_bbox(primary["text"], pfont, primary["outline_radius"])
                    sb = renderer._ink_bbox(secondary["text"], sfont, secondary["outline_radius"])
                    self.assertGreaterEqual(secondary["draw_xy"][1] + sb[1] - primary["draw_xy"][1] - pb[3], __import__('math').ceil(primary["font_size"] * 1.25))
                    for measured in (primary, secondary):
                        box = measured["textbbox"]; radius = measured["outline_radius"]
                        self.assertGreater(measured["font_size"], 0)
                        self.assertGreater(measured["textlength"], 0)
                        self.assertLessEqual(measured["textlength"], expected[0] * .97 + 2)
                        self.assertGreaterEqual(box[0] - radius, 0)
                        self.assertGreaterEqual(box[1] - radius, 0)
                        self.assertLessEqual(box[2] + radius, expected[0])
                        self.assertLessEqual(box[3] + radius, expected[1])
                    box = primary["textbbox"]
                    self.assertEqual(primary["textbbox_center"], [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2])
                    self.assertEqual(primary["textbbox_width"], box[2] - box[0])

    def test_same_input_repeats_exact_pixels(self):
        left, right = self.render("first"), self.render("second")
        for a, b in zip(left["outputs"], right["outputs"]):
            self.assertEqual(a["sha256"], b["sha256"])
            self.assertEqual(a["rgb_pixels_sha256"], b["rgb_pixels_sha256"])
            self.assertEqual(a["text"], b["text"])
            self.assertEqual(a["preview"]["sha256"], b["preview"]["sha256"])

    def test_non_text_panel_drawing_is_rejected_before_pixels_change(self):
        image = Image.new("RGB", (100, 100), (180, 210, 240))
        before = image.tobytes()
        draw = wrapper.TextOnlyDraw(image)
        for operation in ("rectangle", "rounded_rectangle", "polygon", "line"):
            with self.subTest(operation=operation):
                with self.assertRaisesRegex(ValueError, "NON_TEXT_DRAW_OPERATION_REJECTED"):
                    getattr(draw, operation)((0, 20, 100, 60), fill="black")
                self.assertEqual(image.tobytes(), before)

    def test_missing_font_fails_without_final_output(self):
        with self.changed_profile(lambda p: p["fonts"]["title"].update(path="../assets/fonts/missing.otf")):
            with self.assertRaisesRegex(ValueError, "FONT_TITLE_MISSING"):
                self.render()
        self.assertFalse((self.root / "output").exists())
        self.assertFalse(list(self.root.glob(".default-covers-*")))

    def test_wrong_font_sha_fails_without_final_output(self):
        with self.changed_profile(lambda p: p["fonts"]["subtitle"].update(sha256="0" * 64)):
            with self.assertRaisesRegex(ValueError, "FONT_SUBTITLE_SHA_MISMATCH"):
                self.render()
        self.assertFalse((self.root / "output").exists())

    def test_wrong_renderer_sha_fails_without_final_output(self):
        with self.changed_profile(lambda p: p["renderer"].update(sha256="0" * 64)):
            with self.assertRaisesRegex(ValueError, "RENDERER_SHA_MISMATCH"):
                self.render()
        self.assertFalse((self.root / "output").exists())

    def test_index_one_is_rejected_for_single_face_otf(self):
        with self.changed_profile(lambda p: p["fonts"]["subtitle"].update(index=1)):
            with self.assertRaisesRegex(ValueError, "FONT_SUBTITLE_FACE_MISMATCH"):
                self.render()
        self.assertFalse((self.root / "output").exists())

    def test_wrong_loaded_font_face_is_not_accepted(self):
        wrong = ImageFont.truetype(str((wrapper.PROFILE_PATH.parent / self.profile["fonts"]["subtitle"]["path"]).resolve()), 48, index=0)
        with patch.object(wrapper.ImageFont, "truetype", return_value=wrong):
            with self.assertRaisesRegex(ValueError, "FONT_TITLE_FACE_MISMATCH"):
                self.render()
        self.assertFalse((self.root / "output").exists())

    def test_old_output_is_never_overwritten(self):
        old = self.root / "output"
        old.mkdir()
        (old / "sentinel").write_bytes(b"user-owned")
        with self.assertRaisesRegex(ValueError, "OUTPUT_ALREADY_EXISTS"):
            self.render()
        self.assertEqual(list(old.iterdir()), [old / "sentinel"])
        self.assertEqual((old / "sentinel").read_bytes(), b"user-owned")

    def test_background_crops_do_not_change_title_geometry(self):
        base = self.render("base")
        cropped = self.render("crop", v_crop="0,0,1080,1440", h_crop="0,0,1440,1080", p_crop="0,0,810,1440")
        for a, b in zip(base["outputs"], cropped["outputs"]):
            self.assertEqual(a["text"], b["text"])
            self.assertIsNotNone(b["crop"])

    def test_out_of_frame_crop_fails_without_final_output(self):
        with self.assertRaisesRegex(ValueError, "CROP_OUTSIDE_SOURCE"):
            self.render(v_crop="-1,0,1079,1440")
        self.assertFalse((self.root / "output").exists())

    def test_render_failure_leaves_no_final_output(self):
        real = wrapper.load_dependencies

        def fail_on_second(profile):
            renderer = real(profile)
            original = renderer.render
            calls = 0

            def render(*args, **kwargs):
                nonlocal calls
                calls += 1
                if calls == 2:
                    raise ValueError("INJECTED_RENDER_FAILURE")
                return original(*args, **kwargs)

            renderer.render = render
            return renderer

        with patch.object(wrapper, "load_dependencies", side_effect=fail_on_second):
            with self.assertRaisesRegex(ValueError, "INJECTED_RENDER_FAILURE"):
                self.render()
        self.assertFalse((self.root / "output").exists())
        self.assertFalse(list(self.root.glob(".default-covers-*")))

    def test_failed_receipt_publish_preserves_partial_files_without_success(self):
        output = self.root / "output"
        replaced = output / "cover-vertical-3x4.png"

        real_open = Path.open
        def fail_publish(path, *args, **kwargs):
            if path != output / "style-receipt.json" or not args or args[0] != "xb":
                return real_open(path, *args, **kwargs)
            # Simulate a concurrent replacement: failed cleanup must not delete it.
            replaced.write_bytes(b"concurrent-owner")
            raise OSError("INJECTED_RECEIPT_PUBLISH_FAILURE")

        with patch.object(Path, "open", fail_publish):
            with self.assertRaisesRegex(ValueError, "OUTPUT_COPY_FAILED_PARTIAL_DIRECTORY"):
                self.render()
        self.assertTrue(output.is_dir())
        self.assertEqual(replaced.read_bytes(), b"concurrent-owner")
        self.assertEqual(len(list(output.glob("*.png"))), 6)
        self.assertFalse((output / "style-receipt.json").exists())
        self.assertFalse(list(self.root.glob(".default-covers-*")))

    def test_skill_mirror_files_are_byte_identical(self):
        input_root = SKILL.parents[2]
        primary = input_root / "packages/dsh-local-media-drawing/video-ip-cover-packaging"
        mirror = input_root / "preset/skills/video-ip-cover-packaging"
        for name in ("assets/render_covers.py", "scripts/render_default_covers.py", "scripts/check_portable_dependencies.py",
                     "references/default-cover-style.json", "references/portable-dependencies.json", "tests/test_render_default_covers.py"):
            self.assertEqual((primary / name).read_bytes(), (mirror / name).read_bytes())



if __name__ == "__main__":
    unittest.main()
