"""Laptop model selection and offline launch behaviour."""

from contextlib import ExitStack
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import MagicMock, patch

import launch


class LaptopModelTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        directory = Path(self.stack.enter_context(tempfile.TemporaryDirectory()))
        self.marker = directory / "laptop-model.txt"
        self.stack.enter_context(patch.object(launch, "LAPTOP_MODEL_MARKER", self.marker))
        self.stack.enter_context(patch.dict(os.environ))

    def test_packaged_model_and_explicit_selection(self):
        self.assertEqual(launch.laptop_model_key(None), launch.DEFAULT_LAPTOP_MODEL)
        self.marker.write_text("4b-2507\n", encoding="utf-8")
        self.assertEqual(launch.laptop_model_key(None), "4b-2507")
        self.assertEqual(launch.laptop_model_key("1.5b"), "1.5b")
        self.marker.write_text("expired-entry", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "Invalid packaged model ID"):
            launch.laptop_model_key(None)

    def test_failed_explicit_or_packaged_model_does_not_start_rules_server(self):
        self.stack.enter_context(patch.object(launch, "launch_id", return_value="fingerprint"))
        self.stack.enter_context(patch.object(launch, "try_local", return_value=False))
        make_server = self.stack.enter_context(patch.object(launch, "make_server"))
        for key, arguments in [("2b", ["--laptop-model", "2b"]), ("4b", [])]:
            with self.subTest(key=key), patch("sys.argv", ["launch", *arguments]):
                if not arguments:
                    self.marker.write_text(key, encoding="utf-8")
                with self.assertRaisesRegex(SystemExit, launch.LAPTOP_MODELS[key].name):
                    launch.main()
        make_server.assert_not_called()

    def test_candidate_uses_matching_alias_and_separate_weights_and_port(self):
        cfg = launch.LAPTOP_MODELS["4b-2507"]
        legacy = launch.LAPTOP_MODELS["1.5b"]
        self.assertNotEqual(cfg.file, legacy.file)
        self.assertNotEqual(cfg.port, legacy.port)
        self.assertNotEqual(cfg.alias, legacy.alias)
        engine = self.stack.enter_context(patch.object(launch, "try_local", return_value=True))
        app = MagicMock(server_port=0)
        self.stack.enter_context(patch.object(launch, "make_server", return_value=app))
        self.stack.enter_context(patch("sys.argv", ["launch", "--laptop-model", "4b-2507"]))
        with patch("builtins.print"):
            launch.main()
        self.assertEqual(engine.call_args.args[1:], (cfg, cfg.port))
        self.assertEqual(os.environ["SKYNET_LOCAL_MODEL"], cfg.alias)
        self.assertEqual(os.environ["SKYNET_LOCAL_URL"], f"http://127.0.0.1:{cfg.port}/v1")
        self.assertEqual(os.environ["SKYNET_LANGUAGE"], "local")


if __name__ == "__main__":
    unittest.main()
