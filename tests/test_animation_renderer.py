import importlib.util
import shutil
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "render_animation.py"
spec = importlib.util.spec_from_file_location("render_animation", SCRIPT)
renderer = importlib.util.module_from_spec(spec)
assert spec and spec.loader
spec.loader.exec_module(renderer)


def fixture_package():
    asset_ids = [
        "violin_open_g3_string",
        "piano_g3_key_action",
        "spectral_comparison_arcs",
        "studio_instrument_void",
    ]
    assets = [
        {"id": asset_id, "kind": "environment" if asset_id == "studio_instrument_void" else "prop",
         "name": asset_id, "transparent_background": asset_id != "studio_instrument_void"}
        for asset_id in asset_ids
    ]
    shots = []
    primary_by_scene = [asset_ids[0], asset_ids[1], asset_ids[2], asset_ids[1]]
    secondary_by_scene = [asset_ids[2], asset_ids[2], asset_ids[0], asset_ids[0]]
    for index in range(4):
        start = index * 125
        primary = primary_by_scene[index]
        secondary = secondary_by_scene[index]
        shots.append({
            "id": f"shot_{index+1:02d}",
            "scene_number": index + 1,
            "start_frame": start,
            "end_frame_exclusive": start + 125,
            "layers": [
                {"asset_id": "studio_instrument_void", "depth": 900, "position": {"x": 0.5, "y": 0.5}, "scale": 1.0},
                {"asset_id": primary, "depth": 520, "position": {"x": 0.5, "y": 0.53}, "scale": 1.0},
                {"asset_id": secondary, "depth": 390, "position": {"x": 0.5, "y": 0.52}, "scale": 0.8},
            ],
            "motion_beats": [
                {"start_frame": start, "end_frame": start + 120, "target_asset_id": primary,
                 "action": "Animate the focal instrument with continuous movement.", "easing": "ease_in_out"},
                {"start_frame": start + 8, "end_frame": start + 124, "target_asset_id": "studio_instrument_void",
                 "action": "Create opposite-direction layered parallax.", "easing": "linear"},
            ],
            "camera_move": {"from": {"x": 0, "y": 0, "z": 1000, "roll_deg": 0},
                            "to": {"x": 0, "y": 0, "z": 930, "roll_deg": 0}, "easing": "ease_in_out"},
        })
    return {
        "schema": renderer.SCHEMA,
        "project": {"width": 720, "height": 1280, "fps": 25, "total_frames": 500,
                    "narration": "A violin and piano play the same G3 pitch."},
        "assets": assets,
        "shots": shots,
        "approval": {"production_approval": False, "publishing_authorized": False},
    }


def current_ai_package():
    document = fixture_package()
    document["assets"] = [
        {"id": "violin_g_string", "kind": "prop", "name": "Violin G3 string", "transparent_background": True},
        {"id": "piano_g3_key", "kind": "prop", "name": "Piano G3 key", "transparent_background": True},
        {"id": "violin_environment", "kind": "environment", "name": "Violin macro studio", "transparent_background": False},
        {"id": "piano_environment", "kind": "environment", "name": "Piano action studio", "transparent_background": False},
        {"id": "violin_body", "kind": "prop", "name": "Full violin body", "transparent_background": True},
    ]
    primary_by_scene = ["violin_g_string", "piano_g3_key", "violin_g_string", "piano_g3_key"]
    environment_by_scene = ["violin_environment", "piano_environment", "violin_environment", "piano_environment"]
    for index, shot in enumerate(document["shots"]):
        start = index * 125
        primary = primary_by_scene[index]
        environment = environment_by_scene[index]
        shot["layers"] = [
            {"asset_id": environment, "depth": 900, "position": {"x": 0.5, "y": 0.5}, "scale": 1.0},
            {"asset_id": primary, "depth": 520, "position": {"x": 0.52, "y": 0.53}, "scale": 1.08},
        ]
        shot["motion_beats"] = [
            {"start_frame": start, "end_frame": start + 120, "target_asset_id": primary,
             "action": "Animate the focal instrument continuously with stable geometry.",
             "easing": "ease_in_out"},
            {"start_frame": start + 8, "end_frame": start + 124, "target_asset_id": environment,
             "action": "Create opposite-direction layered parallax.",
             "easing": "linear"},
        ]
    return document



class AnimationRendererTests(unittest.TestCase):
    def test_package_contract_accepts_four_instrument_shots(self):
        renderer.validate_package(fixture_package())


    def test_accepts_current_five_asset_animation_director_package(self):
        document = current_ai_package()
        renderer.validate_package(document)
        svg = renderer.frame_svg(document, 130)
        self.assertIn("PIANO / G3", svg)
        self.assertIn("piano_g3_key_action", svg)
        self.assertIn("studio_instrument_void", svg)
        normalized = renderer._renderer_compatible_package(document)
        self.assertEqual(
            {asset["id"] for asset in normalized["assets"]},
            {"violin_open_g3_string", "piano_g3_key_action", "studio_instrument_void", "spectral_comparison_arcs"},
        )
        # The unreferenced local violin-body asset is omitted; spectrum geometry is a built-in renderer companion.
        self.assertEqual(len(document["assets"]), 5)

    def test_current_package_render_exports_only_supported_referenced_assets(self):
        document = current_ai_package()
        with tempfile.TemporaryDirectory(prefix="vp-current-render-test-") as temp:
            root = Path(temp)
            output = root / "proof.mp4"
            assets_dir = root / "assets"
            keys_dir = root / "keyframes"
            receipt = renderer.render(document, output, 123, 6, assets_dir, keys_dir)
            self.assertTrue(output.exists())
            self.assertEqual(receipt["rendered_frames"], 6)
            self.assertEqual(receipt["codec"], "h264")
            self.assertEqual(len(list(assets_dir.glob("*.svg"))), 4)
            self.assertEqual(len(list(assets_dir.glob("*.png"))), 4)
            self.assertFalse(receipt["production_approval"])
            self.assertFalse(receipt["publishing_authorized"])
            self.assertFalse(receipt["audio_included"])

    def test_referenced_violin_body_gets_distinct_authored_geometry_and_asset_exports(self):
        document = current_ai_package()
        final_shot = document["shots"][3]
        final_shot["layers"][0]["asset_id"] = "violin_environment"
        final_shot["layers"][-1]["asset_id"] = "violin_body"
        final_shot["motion_beats"][0]["target_asset_id"] = "violin_body"
        final_shot["motion_beats"][1]["target_asset_id"] = "violin_environment"

        renderer.validate_package(document)
        svg = renderer.frame_svg(document, 450)
        self.assertIn('data-vector-asset="violin-body"', svg)
        self.assertIn('id="vp-full-violin-body"', svg)
        self.assertIn('visibility="hidden"', svg)
        self.assertIn('id="vp-bow-lift"', svg)

        with tempfile.TemporaryDirectory(prefix="vp-full-violin-render-test-") as temp:
            root = Path(temp)
            receipt = renderer.render(document, root / "body.mp4", 375, 6,
                                      root / "assets", root / "keyframes")
            self.assertEqual(receipt["asset_count"], 5)
            self.assertTrue((root / "assets" / "violin_body.svg").exists())
            self.assertTrue((root / "assets" / "violin_body.png").exists())
            self.assertEqual(len(list((root / "assets").glob("*.svg"))), 5)
            self.assertEqual(len(list((root / "assets").glob("*.png"))), 5)
            self.assertFalse(receipt["production_approval"])
            self.assertFalse(receipt["publishing_authorized"])
            self.assertFalse(receipt["audio_included"])

    def test_bow_lift_animation_uses_the_full_violin_shots_own_frame_range(self):
        document = current_ai_package()
        violin_shot = document["shots"][2]
        violin_shot["layers"][-1]["asset_id"] = "violin_body"
        violin_shot["motion_beats"][0]["target_asset_id"] = "violin_body"

        renderer.validate_package(document)
        early_svg = renderer.frame_svg(document, 251)
        late_svg = renderer.frame_svg(document, 374)
        import re
        pattern = r'id="vp-bow-lift" transform="translate\([0-9.]+ ([0-9.]+)\)"'
        early = re.search(pattern, early_svg)
        late = re.search(pattern, late_svg)
        self.assertIsNotNone(early)
        self.assertIsNotNone(late)
        self.assertGreater(float(early.group(1)), float(late.group(1)))
        self.assertIn('data-vector-asset="violin-body"', late_svg)

    def test_rejects_unknown_asset_instead_of_substituting_violin_geometry(self):
        document = current_ai_package()
        document["assets"].append({
            "id": "unapproved_presenter", "kind": "prop",
            "name": "Unapproved presenter", "transparent_background": True,
        })
        document["shots"][2]["layers"][-1]["asset_id"] = "unapproved_presenter"
        document["shots"][2]["motion_beats"][0]["target_asset_id"] = "unapproved_presenter"
        with self.assertRaisesRegex(ValueError, "no authored 2.5D asset geometry"):
            renderer.validate_package(document)

    def test_rejects_narration_that_omits_shared_g3(self):
        document = fixture_package()
        document["project"]["narration"] = "The violin and piano play the same pitch."
        with self.assertRaisesRegex(ValueError, "explicitly names the shared G3"):
            renderer.validate_package(document)

    def test_rejects_unknown_asset_instead_of_substituting_generic_art(self):
        document = fixture_package()
        document["assets"][0]["id"] = "unapproved_presenter"
        with self.assertRaisesRegex(ValueError, "no authored 2.5D asset geometry"):
            renderer.validate_package(document)

    def test_scene_two_svg_has_clean_pitch_heading_and_motion_geometry(self):
        document = fixture_package()
        svg = renderer.frame_svg(document, 130)
        self.assertIn("PIANO / G3", svg)
        self.assertIn("piano_g3_key_action", svg)
        self.assertNotIn("HAMMER ACTION", svg)  # No duplicate asset heading beneath the scene title.
        self.assertNotIn("VIOLIN  /  SUSTAINED", svg)  # Prevent a stale violin label over the piano shot.
        self.assertNotIn("SUSTAINED", svg)
        self.assertNotIn("PIANO  /  DECAY", svg)
        self.assertIn("L-28 250", svg)  # The hammer is a moving vector object.
        self.assertIn("<polyline", svg)  # The spectrum is rendered as drawn geometry.

    def test_cli_entrypoint_is_deferred_until_after_presentation_fixes(self):
        source = SCRIPT.read_text(encoding="utf-8")
        suppress_guard = source.index('__name__ = "_violin_prince_renderer_implementation"')
        execute_source = source.index('exec(compile(_source, str(Path(__file__)), "exec"), globals())')
        patch_function = source.index("def frame_svg(document, frame):")
        cli_guard = source.rindex('if __name__ == "__main__":')
        self.assertLess(suppress_guard, execute_source)
        self.assertLess(execute_source, patch_function)
        self.assertLess(patch_function, cli_guard)
    def test_final_comparison_scene_positions_violin_and_piano_side_by_side(self):
        document = fixture_package()
        svg = renderer.frame_svg(document, 437)
        self.assertIn('data-asset="violin_open_g3_string" transform="translate(194.40 704.00)', svg)
        self.assertIn('data-asset="piano_g3_key_action" transform="translate(525.60 704.00)', svg)
        self.assertIn("scale(0.6218)", svg)  # Larger final instruments remain visible side-by-side.
    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg is required for MP4 integration test")
    def test_renders_verified_h264_fragment_across_scene_boundary(self):
        document = fixture_package()
        with tempfile.TemporaryDirectory(prefix="vp-renderer-test-") as temp:
            root = Path(temp)
            output = root / "proof.mp4"
            assets_dir = root / "assets"
            keys_dir = root / "keyframes"
            receipt = renderer.render(document, output, 123, 6, assets_dir, keys_dir)
            self.assertTrue(output.exists())
            self.assertEqual(receipt["rendered_frames"], 6)
            self.assertEqual(receipt["duration_seconds"], 0.24)
            self.assertEqual(receipt["codec"], "h264")
            self.assertEqual(receipt["width"], 720)
            self.assertEqual(receipt["height"], 1280)
            self.assertEqual(receipt["fps"], 25)
            self.assertEqual(len(list(assets_dir.glob("*.svg"))), 4)
            self.assertEqual(len(list(assets_dir.glob("*.png"))), 4)
            self.assertEqual(len(list(keys_dir.glob("scene-*.png"))), 4)
            self.assertFalse(receipt["production_approval"])
            self.assertFalse(receipt["publishing_authorized"])
            self.assertFalse(receipt["audio_included"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
