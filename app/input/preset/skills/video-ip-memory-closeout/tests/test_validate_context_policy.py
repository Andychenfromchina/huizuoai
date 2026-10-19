#!/usr/bin/env python3

import copy
import importlib.util
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "validate_memory.py"
SPEC = importlib.util.spec_from_file_location("validate_memory", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


VALID_POLICY = {
    "schema_version": 2,
    "context_pressure_metric": {"not_a_model_capacity_limit": True},
    "context_pressure_tiers": {
        "closeout_reminder_percent": 80,
        "paid_generation_restriction_percent": 90,
        "mandatory_handoff_percent": 95,
    },
    "native_compaction": {
        "enabled": True,
        "trigger_source": "DSH_NATIVE_DEFAULT",
        "default_trigger_percent": 80,
        "independent_from_governance_tiers": True,
        "configuration_changed_by_this_policy": False,
    },
    "context_pressure_actions": {
        "levels": [
            {
                "status": "CONTINUE",
                "closeout_recommended": False,
                "paid_generation_start_allowed": True,
                "paid_generation_authorization_allowed": True,
                "new_phase_start_allowed": True,
                "handoff_required": False,
                "recommend_compaction_or_new_session": False,
            },
            {
                "status": "CLOSEOUT_RECOMMENDED",
                "closeout_recommended": True,
                "paid_generation_start_allowed": True,
                "paid_generation_authorization_allowed": True,
                "new_phase_start_allowed": True,
                "handoff_required": False,
                "recommend_compaction_or_new_session": False,
            },
            {
                "status": "PAID_GENERATION_START_RESTRICTED",
                "closeout_recommended": True,
                "paid_generation_start_allowed": False,
                "paid_generation_authorization_allowed": False,
                "new_phase_start_allowed": True,
                "handoff_required": False,
                "recommend_compaction_or_new_session": False,
            },
            {
                "status": "SESSION_HANDOFF_REQUIRED",
                "closeout_recommended": True,
                "paid_generation_start_allowed": False,
                "paid_generation_authorization_allowed": False,
                "new_phase_start_allowed": False,
                "handoff_required": True,
                "recommend_compaction_or_new_session": True,
            },
        ]
    },
}


class ValidateContextPolicyTests(unittest.TestCase):
    def validate(self, policy):
        errors = []
        tiers = MODULE.validate_context_policy(policy, errors)
        return tiers, errors

    def test_exact_policy_is_valid(self):
        tiers, errors = self.validate(copy.deepcopy(VALID_POLICY))
        self.assertEqual(errors, [])
        self.assertEqual(tiers["closeout_reminder_percent"], 80)
        self.assertEqual(tiers["paid_generation_restriction_percent"], 90)
        self.assertEqual(tiers["mandatory_handoff_percent"], 95)

    def test_threshold_drift_is_rejected(self):
        policy = copy.deepcopy(VALID_POLICY)
        policy["context_pressure_tiers"]["closeout_reminder_percent"] = 79
        _, errors = self.validate(policy)
        self.assertIn("context pressure tiers must be exactly 80/90/95", errors)

    def test_native_compaction_override_is_rejected(self):
        policy = copy.deepcopy(VALID_POLICY)
        policy["native_compaction"]["configuration_changed_by_this_policy"] = True
        _, errors = self.validate(policy)
        self.assertTrue(any("configuration_changed_by_this_policy" in item for item in errors))

    def test_ninety_percent_may_only_restrict_paid_generation(self):
        policy = copy.deepcopy(VALID_POLICY)
        level = policy["context_pressure_actions"]["levels"][2]
        level["new_phase_start_allowed"] = False
        _, errors = self.validate(policy)
        self.assertTrue(any("new_phase_start_allowed must be True" in item for item in errors))

    def test_paid_generation_authorization_must_track_start_permission(self):
        policy = copy.deepcopy(VALID_POLICY)
        level = policy["context_pressure_actions"]["levels"][2]
        level["paid_generation_authorization_allowed"] = True
        _, errors = self.validate(policy)
        self.assertTrue(
            any(
                "paid_generation_authorization_allowed must be False" in item
                for item in errors
            )
        )


if __name__ == "__main__":
    unittest.main()
