"""§10/T21 offline check: the public keep entry reproduces the frozen three-span cut.

No media and no render: only the pure selection and plan functions run, at 24 fps.
"""
import json
import sys
from pathlib import Path

PACKAGE = Path(__file__).resolve().parents[2] / "app/input/packages/dsh-local-media-drawing"
sys.path.insert(0, str(PACKAGE))

import render_editing as editing_module

FPS, FRAMES = 24, 722
SPANS = [(151, 458), (462, 653), (661, 722)]
EXPECTED = [(0, 307), (307, 498), (498, 559)]


def keep_settings(spans):
    return {"pace": "natural", "pause": "preserve", "targetDuration": {"mode": "smart"},
            "color": {"mode": "original"},
            "audio": {"originalEnabled": True, "originalVolume": 1, "music": {"mode": "none"}},
            "selection": {"mode": "keep",
                          "ranges": [{"startSeconds": a / FPS, "endSeconds": b / FPS} for a, b in spans]}}


def check(name, condition, detail=""):
    print(("PASS " if condition else "FAIL ") + name + ((" :: " + detail) if detail else ""))
    return bool(condition)


results = []

settings = keep_settings(SPANS)
selected = editing_module.selected_ranges(settings["selection"], FPS, 0, FRAMES)
results.append(check("public keep reproduces the three source spans", selected == SPANS, repr(selected)))
cuts, segments = editing_module.plan_cuts(None, [], FPS, FRAMES, settings, candidate_cuts=[])
results.append(check("preserve cuts no pause again", cuts == [], repr(cuts)))
source = [(s["sourceStartFrame"], s["sourceEndFrame"]) for s in segments]
output = [(s["outputStartFrame"], s["outputEndFrame"]) for s in segments]
results.append(check("execution summary source spans equal the request", source == SPANS, repr(source)))
results.append(check("output spans are [0,307) [307,498) [498,559)", output == EXPECTED, repr(output)))
results.append(check("output is 559 frames", output[-1][1] == 559, str(output[-1][1])))

single = editing_module.selected_ranges(
    {"mode": "keep", "ranges": [{"startSeconds": 6.3, "endSeconds": FRAMES / FPS}]}, FPS, 0, FRAMES)
results.append(check("a single 6.3s span starts at frame 152 and is not the original cut",
                     single == [(152, 722)], repr(single)))

try:
    editing_module.refuse_unsupported_selection({"selection": {"mode": "keep", "ranges": []}, "editing": {}})
    results.append(check("a top-level selection is refused before any render", False, "no error"))
except ValueError as error:
    results.append(check("a top-level selection is refused before any render",
                         str(error).startswith("EDIT_SELECTION_WRONG_LAYER"), str(error)[:60]))

try:
    editing_module.refuse_unsupported_selection({"editing": {"selection": {"mode": "keep-words", "ranges": []}}})
    results.append(check("a public keep-words is refused", False, "no error"))
except ValueError as error:
    results.append(check("a public keep-words is refused",
                         str(error).startswith("EDIT_SELECTION_INTERNAL_MODE"), str(error)[:60]))

plan = {"ranges": [{"startSeconds": 1.0, "endSeconds": 2.0}]}
try:
    editing_module.refuse_unsupported_selection({"snapshot": {"dialoguePlan": plan},
                                                "editing": {"selection": {"mode": "keep-words", "ranges": plan["ranges"]}}})
    results.append(check("a plan-bound internal selection still passes", True))
except ValueError as error:
    results.append(check("a plan-bound internal selection still passes", False, str(error)[:60]))

print(json.dumps({"passed": sum(results), "total": len(results)}, ensure_ascii=False))
sys.exit(0 if all(results) else 1)
