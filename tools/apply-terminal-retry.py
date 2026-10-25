#!/usr/bin/env python3
"""Apply the historical terminal-retry delta after the pinned Session compiler.

The TypeScript remains the retained-writer base. These two exact JS insertions
are the later authoritative delta. No old App or historical output path is used.
"""
from pathlib import Path
import argparse
import hashlib
import json
import os
import runpy
import tempfile

VALIDATION = "\n    if (event.type === 'request/recovery' && Object.hasOwn(data, 'terminalRetry')) {\n        const r = data.terminalRetry;\n        if (!isRecord(r) || Object.keys(r).length !== 8 || Object.keys(r).some(k => ![\n            'version','intentId','failedEndSeq','userMessageId','userMessageSeq','nextTurn','oldAuthorizationStatus','oldFees'].includes(k))\n            || r.version !== 1 || !safeMembershipId(r.intentId) || !safeMembershipId(r.userMessageId)\n            || !isEventSeq(r.failedEndSeq) || !isEventSeq(r.userMessageSeq) || !isEventSeq(r.nextTurn)\n            || r.nextTurn !== data.turn + 1 || data.step !== 1 || r.oldFees !== 'UNKNOWN'\n            || !['authorized','unknown','expired','cancelled'].includes(r.oldAuthorizationStatus))\n            throw new Error('invalid terminal retry intent');\n    }\n"
REPLAY = "\n    if (event.type === 'request/recovery' && event.data.terminalRetry) {\n        const data = event.data, r = data.terminalRetry;\n        const end = events[r.failedEndSeq - baseSeq], user = events[r.userMessageSeq - baseSeq];\n        if (r.failedEndSeq >= event.seq || r.userMessageSeq >= r.failedEndSeq\n            || end?.type !== 'turn/end' || end.data.turn !== data.turn || end.data.reason?.kind !== 'error'\n            || end.data.reason.error?.code !== 'TRANSPORT' || user?.type !== 'user/message'\n            || user.data.id !== r.userMessageId || user.data.source?.kind !== 'user'\n            || !events.some(e => e.seq < r.failedEndSeq && e.type === 'request/phases' && e.data.sessionId === data.sessionId\n                && e.data.turn === data.turn && e.data.membershipPhases.some(p => p.requestId === data.requestId))\n            || events.some(e => e.seq < event.seq && e.type === 'request/recovery' && e.data.terminalRetry?.userMessageId === r.userMessageId)\n            || events.some(e => e.seq > r.failedEndSeq && e.seq < event.seq && !['request/recovery','session/end-seed'].includes(e.type)))\n            throw new Error('terminal retry must reserve its exact unconsumed failed chain');\n    }\n"

FILES = {
    "packages/core/session/lib/index.js": (
        "99b9f058589cfcb5fa50c2267d3654acb8049a599105b75dbe18632afc2696f2",
        "aee04b93ed89f39fa95db0eaebdb728d376bba295d67bde45e253367f4ca7b15"),
    "packages/core/session/lib/types/surface.js": (
        "297a71f75fbc0fa4f6577a93c9a393a39c9434616ab80c19ea81fb395fc8c491",
        "f91e8263d1b168d8580ec5b7b94bdb8c5ba480cb775114787d44e90900d69845"),
}

def sha(data):
    return hashlib.sha256(data).hexdigest()

def insertions(source, bundled):
    quote = '"' if bundled else "'"
    start = source.index("if (event.type === " + quote + "request/recovery" + quote)
    end = source.index("validateMembershipPhases", start)
    old = quote + "membershipPhases" + quote
    block = source[start:end]
    if block.count(old) != 1:
        raise ValueError("Unexpected recovery validation block")
    edits = [(start + block.index(old), quote + "terminalRetry" + quote + ", ")]
    at = source.index("\n", source.index("const data = event.data;", source.index("function validateSessionEventData")))
    edits.append((at + 1, VALIDATION))
    at = source.index("const projection = projections.find", source.index("function planSurfaceEvent"))
    edits.append((at, REPLAY))
    return edits

def transform(source, bundled):
    for at, text in sorted(insertions(source, bundled), reverse=True):
        source = source[:at] + text + source[at:]
    return source

SURFACE_MAP_BASE = "8b9467673b127f97f000bffb8b3d6392d468f0b7ee4abf8da807e88e104fddf8"
SURFACE_MAP_FINAL = "609bc829988f33219a1b1a4d43c69acb25b89320627a862edf5624f75b4a7eac"

def apply(workspace):
    workspace = workspace.resolve()
    def checked(relative):
        path = workspace / relative
        if not path.resolve().is_relative_to(workspace):
            raise ValueError("Refusing output outside workspace: " + str(path))
        if path.is_symlink():
            raise ValueError("Refusing symlink output: " + str(path))
        return path

    def atomic_write(path, data):
        # Same-directory replacement avoids a truncated published leaf.
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
            temporary = Path(file.name)
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
        try:
            if path.exists():
                temporary.chmod(path.stat().st_mode)
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)

    pending, rows, surface_source = [], [], None
    marker = checked("session-terminal-producer.json")
    # Validate both inputs and both derived outputs before the first write.
    for relative, (base, expected) in FILES.items():
        path = checked(relative)
        data = path.read_bytes()
        before = sha(data)
        if before == expected:
            rows.append({"path": str(path), "status": "ALREADY_APPLIED", "sha256": before})
            continue
        if before != base:
            raise ValueError("Unexpected compiler input hash: " + relative + " " + before)
        if relative.endswith("/types/surface.js"):
            surface_source = data.decode()
        result = transform(data.decode(), relative.endswith("/lib/index.js")).encode()
        if sha(result) != expected:
            raise ValueError("Terminal producer output hash mismatch: " + relative)
        pending.append((path, result))
        rows.append({"path": str(path), "status": "APPLIED", "beforeSha256": before, "sha256": expected})
    if pending and len(pending) != len(FILES):
        raise ValueError("Mixed base/final inputs: recompile both Session outputs before retrying")
    map_path = checked("packages/core/session/lib/types/surface.js.map")
    map_data = map_path.read_bytes()
    if pending:
        if sha(map_data) != SURFACE_MAP_BASE:
            raise ValueError("Unexpected compiler surface source map")
        compose = runpy.run_path(str(Path(__file__).with_name("compose-insertion-sourcemap.py")))["compose"]
        edits = [{"at": len(surface_source[:at].encode("utf-16-le")) // 2, "text": text}
                 for at, text in insertions(surface_source, False)]
        composed = compose(surface_source, map_data.decode(), edits, "surface.js")
        map_data = (json.dumps(composed, ensure_ascii=False, separators=(",", ":")) + "\n").encode()
        if sha(map_data) != SURFACE_MAP_FINAL:
            raise ValueError("Composed surface source map mismatch")
        pending.append((map_path, map_data))
    elif sha(map_data) != SURFACE_MAP_FINAL:
        raise ValueError("ALREADY_APPLIED requires the corrected surface source map")
    atomic_write(marker, (json.dumps({"status": "NOT_READY",
        "recovery": "Any interrupted publication requires recompiling both Session outputs."}) + "\n").encode())
    for path, result in pending:
        atomic_write(path, result)
    for relative, (_, expected) in FILES.items():
        if sha(checked(relative).read_bytes()) != expected:
            raise ValueError("Published output changed: " + relative)
    if sha(map_path.read_bytes()) != SURFACE_MAP_FINAL:
        raise ValueError("Published surface source map changed")
    atomic_write(marker, (json.dumps({"status": "READY", "outputs": rows,
        "sourceMap": {"path": str(map_path), "sha256": SURFACE_MAP_FINAL}}, indent=2) + "\n").encode())
    return rows

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--workspace", required=True)
    args = parser.parse_args()
    print(json.dumps(apply(Path(args.workspace).resolve()), indent=2))
