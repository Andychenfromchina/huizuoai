#!/usr/bin/env python3

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "check_context_budget.py"


class CheckContextBudgetTests(unittest.TestCase):
    def setUp(self):
        self.tempdir = tempfile.TemporaryDirectory()
        self.workspace = Path(self.tempdir.name) / "workspace"
        policy_dir = self.workspace / "memory" / "video-ip"
        policy_dir.mkdir(parents=True)
        self.policy_path = policy_dir / "context-policy.json"
        self.write_policy()
        self.cache_path = Path(self.tempdir.name) / "session_projcache.json"

    def tearDown(self):
        self.tempdir.cleanup()

    def write_policy(self, tiers=None):
        if tiers is None:
            tiers = {
                "closeout_reminder_percent": 80,
                "paid_generation_restriction_percent": 90,
                "mandatory_handoff_percent": 95,
            }
        self.policy_path.write_text(
            json.dumps({"schema_version": 2, "context_pressure_tiers": tiers}),
            encoding="utf-8",
        )

    def session(self, pressure, *, cwd=None, steps=0, last_prompt_at=1, blank=False):
        return {
            "identity": {"cwd": str(cwd or self.workspace), "createdAt": 1},
            "rows": {
                "sessionListMetadata": {
                    "val": {"blank": blank, "lastPromptAt": last_prompt_at}
                },
                "contextPressure": {"val": pressure},
                "sessionStats": {"val": {"steps": steps}},
            },
        }

    def run_checker(self, sessions, *, session_id=""):
        self.cache_path.write_text(
            json.dumps({"tables": {"sessions": sessions}}),
            encoding="utf-8",
        )
        command = [
            sys.executable,
            str(SCRIPT),
            "--workspace",
            str(self.workspace),
            "--cache",
            str(self.cache_path),
        ]
        if session_id:
            command.extend(["--session-id", session_id])
        completed = subprocess.run(command, capture_output=True, text=True, check=False)
        return completed, json.loads(completed.stdout)

    def test_exact_tier_boundaries_and_actions(self):
        cases = [
            (799_900, "CONTINUE", False, True, True, False),
            (800_000, "CLOSEOUT_RECOMMENDED", True, True, True, False),
            (899_900, "CLOSEOUT_RECOMMENDED", True, True, True, False),
            (900_000, "PAID_GENERATION_START_RESTRICTED", True, False, True, False),
            (949_900, "PAID_GENERATION_START_RESTRICTED", True, False, True, False),
            (950_000, "SESSION_HANDOFF_REQUIRED", True, False, False, True),
            (1_000_000, "SESSION_HANDOFF_REQUIRED", True, False, False, True),
        ]
        for projected_tokens, status, closeout, paid_allowed, phase_allowed, compact in cases:
            with self.subTest(projected_tokens=projected_tokens):
                completed, result = self.run_checker(
                    {
                        "target": self.session(
                            {
                                "projectedTokens": projected_tokens,
                                "contextWindow": 1_000_000,
                            }
                        )
                    }
                )
                self.assertEqual(completed.returncode, 0, completed.stderr)
                self.assertEqual(result["status"], status)
                self.assertEqual(result["closeout_recommended"], closeout)
                self.assertEqual(result["paid_generation_start_allowed"], paid_allowed)
                self.assertEqual(
                    result["paid_generation_authorization_allowed"], paid_allowed
                )
                self.assertEqual(result["new_phase_start_allowed"], phase_allowed)
                self.assertEqual(result["handoff_required"], not phase_allowed)
                self.assertEqual(result["recommend_compaction_or_new_session"], compact)

    def test_projected_tokens_take_priority(self):
        completed, result = self.run_checker(
            {
                "target": self.session(
                    {
                        "projectedTokens": 700_000,
                        "pressureTokens": 960_000,
                        "surfaceTokens": 960_000,
                        "sampledSurfaceTokens": 960_000,
                        "contextWindow": 1_000_000,
                    }
                )
            }
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(result["status"], "CONTINUE")
        self.assertEqual(result["token_source"], "projectedTokens")
        self.assertEqual(result["projected_tokens"], 700_000)

    def test_projection_is_derived_from_surface_delta_when_available(self):
        completed, result = self.run_checker(
            {
                "target": self.session(
                    {
                        "pressureTokens": 880_000,
                        "surfaceTokens": 40_000,
                        "sampledSurfaceTokens": 20_000,
                        "contextWindow": 1_000_000,
                    }
                )
            }
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(result["status"], "PAID_GENERATION_START_RESTRICTED")
        self.assertEqual(result["token_source"], "derived_projectedTokens")
        self.assertEqual(result["projected_tokens"], 900_000)

    def test_pressure_tokens_are_the_last_supported_fallback(self):
        completed, result = self.run_checker(
            {
                "target": self.session(
                    {"pressureTokens": 950_000, "contextWindow": 1_000_000}
                )
            }
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(result["status"], "SESSION_HANDOFF_REQUIRED")
        self.assertEqual(result["token_source"], "pressureTokens")

    def test_missing_token_measurement_fails_closed(self):
        completed, result = self.run_checker(
            {"target": self.session({"surfaceTokens": 10, "contextWindow": 1_000_000})}
        )
        self.assertEqual(completed.returncode, 2)
        self.assertEqual(result["status"], "BUDGET_UNKNOWN")

    def test_missing_or_invalid_context_window_fails_closed(self):
        for pressure in (
            {"projectedTokens": 500_000},
            {"projectedTokens": 500_000, "contextWindow": 0},
        ):
            with self.subTest(pressure=pressure):
                completed, result = self.run_checker({"target": self.session(pressure)})
                self.assertEqual(completed.returncode, 2)
                self.assertEqual(result["status"], "BUDGET_UNKNOWN")

    def test_invalid_projected_tokens_do_not_fall_back_to_pressure_tokens(self):
        completed, result = self.run_checker(
            {
                "target": self.session(
                    {
                        "projectedTokens": True,
                        "pressureTokens": 100_000,
                        "contextWindow": 1_000_000,
                    }
                )
            }
        )
        self.assertEqual(completed.returncode, 2)
        self.assertEqual(result["status"], "BUDGET_UNKNOWN")

    def test_derived_projection_is_clamped_at_zero(self):
        completed, result = self.run_checker(
            {
                "target": self.session(
                    {
                        "pressureTokens": 100,
                        "surfaceTokens": 100,
                        "sampledSurfaceTokens": 500,
                        "contextWindow": 1_000_000,
                    }
                )
            }
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(result["status"], "CONTINUE")
        self.assertEqual(result["projected_tokens"], 0)
        self.assertEqual(result["token_source"], "derived_projectedTokens")

    def test_blank_latest_session_is_ignored(self):
        completed, result = self.run_checker(
            {
                "usable": self.session(
                    {"projectedTokens": 100_000, "contextWindow": 1_000_000},
                    last_prompt_at=1,
                ),
                "blank-latest": self.session(
                    {"projectedTokens": 950_000, "contextWindow": 1_000_000},
                    last_prompt_at=2,
                    blank=True,
                ),
            }
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(result["session_id"], "usable")
        self.assertEqual(result["status"], "CONTINUE")

    def test_missing_explicit_session_returns_budget_unknown(self):
        completed, result = self.run_checker(
            {
                "target": self.session(
                    {"projectedTokens": 100_000, "contextWindow": 1_000_000}
                )
            },
            session_id="missing",
        )
        self.assertEqual(completed.returncode, 1)
        self.assertEqual(result["status"], "BUDGET_UNKNOWN")

    def test_step_count_is_telemetry_only(self):
        completed, result = self.run_checker(
            {
                "target": self.session(
                    {"projectedTokens": 700_000, "contextWindow": 1_000_000},
                    steps=100_000,
                )
            }
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(result["status"], "CONTINUE")
        self.assertEqual(result["steps"], 100_000)
        self.assertTrue(result["steps_telemetry_available"])
        self.assertTrue(result["steps_are_telemetry_only"])

    def test_malformed_steps_are_unavailable_telemetry_not_a_budget_error(self):
        malformed_steps = ("147", True, None, float("nan"), float("inf"), -1, 1.5)
        for steps in malformed_steps:
            with self.subTest(steps=steps):
                completed, result = self.run_checker(
                    {
                        "target": self.session(
                            {"projectedTokens": 900_000, "contextWindow": 1_000_000},
                            steps=steps,
                        )
                    }
                )
                self.assertEqual(completed.returncode, 0, completed.stderr)
                self.assertEqual(result["status"], "PAID_GENERATION_START_RESTRICTED")
                self.assertIsNone(result["steps"])
                self.assertFalse(result["steps_telemetry_available"])
                self.assertFalse(result["paid_generation_start_allowed"])
                self.assertFalse(result["paid_generation_authorization_allowed"])
                self.assertTrue(result["new_phase_start_allowed"])

    def test_recheck_after_compaction_uses_fresh_pressure_without_sticky_status(self):
        before, before_result = self.run_checker(
            {
                "target": self.session(
                    {"projectedTokens": 950_000, "contextWindow": 1_000_000}
                )
            }
        )
        after, after_result = self.run_checker(
            {
                "target": self.session(
                    {"projectedTokens": 200_000, "contextWindow": 1_000_000}
                )
            }
        )
        self.assertEqual(before.returncode, 0, before.stderr)
        self.assertEqual(before_result["status"], "SESSION_HANDOFF_REQUIRED")
        self.assertTrue(before_result["handoff_required"])
        self.assertEqual(after.returncode, 0, after.stderr)
        self.assertEqual(after_result["status"], "CONTINUE")
        self.assertFalse(after_result["handoff_required"])
        self.assertTrue(after_result["new_phase_start_allowed"])

    def test_explicit_session_id_remains_supported(self):
        foreign_workspace = Path(self.tempdir.name) / "foreign"
        sessions = {
            "local": self.session(
                {"projectedTokens": 100_000, "contextWindow": 1_000_000},
                last_prompt_at=20,
            ),
            "foreign": self.session(
                {"projectedTokens": 950_000, "contextWindow": 1_000_000},
                cwd=foreign_workspace,
                last_prompt_at=10,
            ),
        }
        implicit, implicit_result = self.run_checker(sessions)
        explicit, explicit_result = self.run_checker(sessions, session_id="foreign")
        self.assertEqual(implicit.returncode, 0, implicit.stderr)
        self.assertEqual(implicit_result["session_id"], "local")
        self.assertEqual(explicit.returncode, 0, explicit.stderr)
        self.assertEqual(explicit_result["session_id"], "foreign")
        self.assertEqual(explicit_result["status"], "SESSION_HANDOFF_REQUIRED")

    def test_missing_policy_tier_fails_closed(self):
        self.write_policy(
            {
                "closeout_reminder_percent": 80,
                "mandatory_handoff_percent": 95,
            }
        )
        completed, result = self.run_checker(
            {
                "target": self.session(
                    {"projectedTokens": 100_000, "contextWindow": 1_000_000}
                )
            }
        )
        self.assertEqual(completed.returncode, 2)
        self.assertEqual(result["status"], "BUDGET_UNKNOWN")

    def test_invalid_policy_tiers_fail_closed(self):
        invalid_tiers = (
            {
                "closeout_reminder_percent": True,
                "paid_generation_restriction_percent": 90,
                "mandatory_handoff_percent": 95,
            },
            {
                "closeout_reminder_percent": float("nan"),
                "paid_generation_restriction_percent": 90,
                "mandatory_handoff_percent": 95,
            },
            {
                "closeout_reminder_percent": 80,
                "paid_generation_restriction_percent": float("inf"),
                "mandatory_handoff_percent": 95,
            },
            {
                "closeout_reminder_percent": 90,
                "paid_generation_restriction_percent": 80,
                "mandatory_handoff_percent": 95,
            },
        )
        for tiers in invalid_tiers:
            with self.subTest(tiers=tiers):
                self.write_policy(tiers)
                completed, result = self.run_checker(
                    {
                        "target": self.session(
                            {"projectedTokens": 100_000, "contextWindow": 1_000_000}
                        )
                    }
                )
                self.assertEqual(completed.returncode, 2)
                self.assertEqual(result["status"], "BUDGET_UNKNOWN")


if __name__ == "__main__":
    unittest.main()
