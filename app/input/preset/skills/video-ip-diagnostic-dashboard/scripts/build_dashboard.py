#!/usr/bin/env python3
"""Validate normalized tri-platform metrics and render a self-contained local dashboard."""

from __future__ import annotations

import argparse
import hashlib
import html
import json
import os
import re
import shutil
import sys
import tempfile
from datetime import date, datetime
from pathlib import Path
from typing import Any


PLATFORMS = ("douyin", "wechat_channels", "kuaishou")
ROOT_KEYS = {"schema_version", "snapshot_id", "title", "generated_at", "platforms", "hypotheses", "experiment"}
PLATFORM_KEYS = {
    "display_name", "account_ref", "collection_state", "collected_at",
    "window", "maturity", "source_evidence", "metric_contract", "metrics",
}
WINDOW_KEYS = {"start", "end", "timezone"}
METRIC_CONTRACT_KEYS = {
    "scope", "denominator", "compatibility_group", "views_definition",
    "completion_definition", "skip_2s_definition", "retention_5s_definition",
    "avg_watch_definition", "profile_visits_definition",
}
METRIC_KEYS = {
    "views", "followers", "followers_delta", "likes", "comments", "shares",
    "completion_rate", "skip_2s_rate", "retention_5s_rate", "avg_watch_seconds",
    "profile_visits",
}
COMPARISON_METRICS = {
    "views", "followers_delta", "completion_rate", "skip_2s_rate",
    "retention_5s_rate", "avg_watch_seconds", "profile_visits",
}
HYPOTHESIS_KEYS = {"statement", "evidence_refs", "sample_size", "confidence", "alternative_explanation"}
EXPERIMENT_KEYS = {"variable", "hypothesis", "target", "observation_window", "stop_condition"}
EVIDENCE_KEYS = {"path", "sha256"}
SHA_RE = re.compile(r"^[0-9a-f]{64}$")
SAFE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$")
PII_OR_SECRET_PATTERNS = (
    re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/-]{12,}"),
    re.compile(r"\b(?:sk|ark)-[A-Za-z0-9_-]{16,}\b"),
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    re.compile(r"\b\d{11}\b"),
    re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"),
)


class DuplicateKeyError(ValueError):
    pass


class Check:
    def __init__(self) -> None:
        self.errors: list[dict[str, str]] = []
        self.warnings: list[dict[str, str]] = []

    def error(self, code: str, path: str, message: str) -> None:
        self.errors.append({"code": code, "path": path, "message": message})

    def warn(self, code: str, path: str, message: str) -> None:
        self.warnings.append({"code": code, "path": path, "message": message})


def reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise DuplicateKeyError(f"duplicate JSON key: {key}")
        result[key] = value
    return result


def exact(value: Any, keys: set[str], label: str, check: Check) -> bool:
    if not isinstance(value, dict):
        check.error("TYPE", label, "must be an object")
        return False
    for key in sorted(keys - set(value)):
        check.error("MISSING_FIELD", f"{label}.{key}", "required field is missing")
    for key in sorted(set(value) - keys):
        check.error("UNKNOWN_FIELD", f"{label}.{key}", "unknown field is not allowed")
    return set(value) == keys


def nonempty(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def parse_datetime(value: Any) -> datetime | None:
    if not nonempty(value):
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else None


def parse_date(value: Any) -> date | None:
    if not nonempty(value):
        return None
    try:
        return date.fromisoformat(str(value))
    except ValueError:
        return None


def is_count(value: Any, *, signed: bool = False) -> bool:
    if value is None:
        return True
    if isinstance(value, bool) or not isinstance(value, int):
        return False
    return signed or value >= 0


def is_rate(value: Any) -> bool:
    if value is None:
        return True
    return not isinstance(value, bool) and isinstance(value, (int, float)) and 0 <= value <= 1


def is_duration(value: Any) -> bool:
    if value is None:
        return True
    return not isinstance(value, bool) and isinstance(value, (int, float)) and value >= 0


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def under(path: Path, roots: list[Path]) -> bool:
    resolved = path.expanduser().resolve()
    return any(resolved == root or root in resolved.parents for root in roots)


def metric_value(value: Any, kind: str) -> str:
    if value is None:
        return "未知"
    if kind == "rate":
        return f"{float(value) * 100:.1f}%"
    if kind == "seconds":
        return f"{float(value):.1f}s"
    if isinstance(value, int):
        return f"{value:,}"
    return html.escape(str(value))


def esc(value: Any) -> str:
    return html.escape(str(value), quote=True)


def render_dashboard(data: dict[str, Any], comparable: bool, warnings: list[dict[str, str]]) -> str:
    title = esc(data["title"])
    generated = esc(data["generated_at"])
    metric_specs = [
        ("views", "播放", "count"),
        ("followers", "粉丝", "count"),
        ("followers_delta", "净增粉", "count"),
        ("completion_rate", "完播率", "rate"),
        ("skip_2s_rate", "2秒跳出", "rate"),
        ("retention_5s_rate", "5秒留存", "rate"),
        ("avg_watch_seconds", "平均观看", "seconds"),
        ("profile_visits", "主页访问", "count"),
        ("likes", "赞", "count"),
        ("comments", "评", "count"),
        ("shares", "分享", "count"),
    ]
    cards: list[str] = []
    for platform in PLATFORMS:
        item = data["platforms"][platform]
        state = item["collection_state"]
        tone = "ok" if state == "complete" else ("warn" if state == "partial" else "blocked")
        metrics = "".join(
            f'<div class="metric"><span>{esc(label)}</span><b class="num">{metric_value(item["metrics"][key], kind)}</b></div>'
            for key, label, kind in metric_specs
        )
        freshness = f'{esc(item["window"]["start"])} → {esc(item["window"]["end"])} · {esc(item["maturity"])}'
        evidence_text = f'证据 {len(item["source_evidence"])} 份 · 哈希已校验' if item["source_evidence"] else '证据缺失 · 未校验'
        cards.append(
            f'<article class="platform-card"><div class="card-head"><div><span class="eyebrow">{esc(platform)}</span>'
            f'<h2>{esc(item["display_name"])}</h2><p>{esc(item["account_ref"])}</p></div>'
            f'<span class="state {tone}">{esc(state)}</span></div>'
            f'<div class="window">{freshness}<br>采集 {esc(item["collected_at"])}</div>'
            f'<div class="metrics">{metrics}</div>'
            f'<div class="evidence">{evidence_text}</div></article>'
        )

    hypothesis_html = "".join(
        f'<article class="hypothesis"><div class="confidence">{esc(item["confidence"])}</div>'
        f'<h3>{esc(item["statement"])}</h3>'
        f'<p><b>证据</b> {esc(" · ".join(item["evidence_refs"]))}</p>'
        f'<p><b>替代解释</b> {esc(item["alternative_explanation"])}</p>'
        f'<span>样本 n={esc(item["sample_size"])}</span></article>'
        for item in data["hypotheses"]
    ) or '<p class="unknown">暂无达到证据门槛的诊断假设。</p>'

    experiment = data["experiment"]
    warning_html = "".join(
        f'<li><b>{esc(item["code"])}</b> · {esc(item["message"])}</li>' for item in warnings
    ) or "<li>无结构性警告。</li>"
    compare_text = "三平台窗口、成熟度与指标口径可比" if comparable else "三平台不可直接排名：窗口、完整度、成熟度、指标口径或关键数据不一致"

    return f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title}</title>
<style>
:root{{--bg:#07111f;--panel:#0e1b2d;--panel2:#13233a;--line:#213653;--ink:#f4f8ff;--muted:#91a4bd;--cyan:#48d7ff;--violet:#8b7cff;--green:#3ddc97;--amber:#ffbd5b;--red:#ff6b7a}}
*{{box-sizing:border-box}}html{{background:var(--bg)}}body{{margin:0;color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;background:radial-gradient(circle at 80% 0,rgba(72,215,255,.12),transparent 33rem),radial-gradient(circle at 0 40%,rgba(139,124,255,.10),transparent 30rem),var(--bg)}}
.wrap{{width:min(1180px,calc(100% - 32px));margin:auto;padding:38px 0 72px}}header{{display:grid;grid-template-columns:1fr auto;gap:24px;align-items:end;margin-bottom:28px}}.eyebrow{{font:700 11px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.16em;text-transform:uppercase;color:var(--cyan)}}h1{{font-size:clamp(28px,5vw,54px);line-height:1.04;margin:10px 0 12px;letter-spacing:-.04em}}header p,.muted{{color:var(--muted);margin:0}}.stamp{{border:1px solid var(--line);border-radius:14px;padding:12px 14px;background:rgba(14,27,45,.7);font-size:12px;color:var(--muted)}}.compare{{display:flex;gap:10px;align-items:center;margin:0 0 18px;padding:12px 14px;border:1px solid var(--line);border-radius:14px;background:rgba(19,35,58,.72)}}.dot{{width:8px;height:8px;border-radius:50%;background:{'var(--green)' if comparable else 'var(--amber)'};box-shadow:0 0 18px currentColor}}.grid{{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}}.platform-card,.hypothesis,.experiment,.warnings{{border:1px solid var(--line);background:linear-gradient(150deg,rgba(19,35,58,.94),rgba(10,23,39,.96));border-radius:20px;padding:20px;box-shadow:0 18px 48px rgba(0,0,0,.18)}}.card-head{{display:flex;justify-content:space-between;gap:16px;align-items:start}}h2{{margin:5px 0 4px;font-size:24px}}.card-head p{{margin:0;color:var(--muted);font-size:13px}}.state{{font-size:11px;padding:6px 8px;border-radius:999px;border:1px solid currentColor}}.state.ok{{color:var(--green)}}.state.warn{{color:var(--amber)}}.state.blocked{{color:var(--red)}}.window{{font-size:12px;color:var(--muted);margin:18px 0 14px;padding-bottom:14px;border-bottom:1px solid var(--line)}}.metrics{{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}}.metric{{min-width:0;border-radius:12px;padding:10px;background:rgba(5,13,24,.45)}}.metric span{{display:block;color:var(--muted);font-size:11px;white-space:nowrap}}.metric b{{display:block;margin-top:4px;font-size:16px;overflow:hidden;text-overflow:ellipsis}}.evidence{{font:600 11px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--cyan);margin-top:14px}}section{{margin-top:34px}}.section-head{{display:flex;justify-content:space-between;align-items:end;gap:16px;margin-bottom:14px}}.section-head h2{{margin:0;font-size:22px}}.section-head p{{margin:0;color:var(--muted);font-size:12px}}.hypotheses{{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}}.hypothesis h3{{font-size:17px;margin:10px 0 12px}}.hypothesis p{{font-size:13px;line-height:1.6;color:var(--muted)}}.hypothesis b{{color:var(--ink)}}.hypothesis span{{font:600 11px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--cyan)}}.confidence{{display:inline-block;padding:5px 8px;border-radius:8px;background:rgba(139,124,255,.16);color:#b8afff;font-size:11px;text-transform:uppercase}}.experiment{{display:grid;grid-template-columns:1.2fr 1fr;gap:24px;background:linear-gradient(135deg,rgba(72,215,255,.12),rgba(139,124,255,.10))}}.experiment h3{{font-size:28px;margin:8px 0 10px}}.experiment p{{color:var(--muted);line-height:1.6}}.experiment dl{{margin:0;display:grid;gap:12px}}.experiment dt{{color:var(--muted);font-size:11px}}.experiment dd{{margin:2px 0 0;font-size:14px}}.warnings ul{{margin:8px 0 0;padding-left:18px;color:var(--muted);font-size:13px;line-height:1.7}}.unknown{{color:var(--muted)}}footer{{margin-top:36px;color:var(--muted);font-size:11px;text-align:center}}
@media(max-width:900px){{.grid{{grid-template-columns:1fr}}.metrics{{grid-template-columns:repeat(3,1fr)}}}}
@media(max-width:640px){{.wrap{{width:min(100% - 22px,1180px);padding-top:24px}}header{{grid-template-columns:1fr}}.stamp{{justify-self:start}}.metrics{{grid-template-columns:repeat(2,1fr)}}.hypotheses{{grid-template-columns:1fr}}.experiment{{grid-template-columns:1fr}}.section-head{{display:block}}}}
</style>
</head>
<body>
<main class="wrap">
<header><div><span class="eyebrow">BAISHANG AI · EVIDENCE DASHBOARD</span><h1>{title}</h1><p>三平台数据完整度、内容表现与下一轮单变量实验</p></div><div class="stamp">生成时间<br>{generated}</div></header>
<div class="compare"><span class="dot"></span><b>{esc(compare_text)}</b></div>
<div class="grid">{''.join(cards)}</div>
<section><div class="section-head"><h2>诊断假设</h2><p>事实与推断分离 · 每条保留替代解释</p></div><div class="hypotheses">{hypothesis_html}</div></section>
<section><div class="section-head"><h2>下一轮实验</h2><p>只改变一个变量</p></div><article class="experiment"><div><span class="eyebrow">{esc(experiment["variable"])}</span><h3>{esc(experiment["hypothesis"])}</h3><p>当前建议仍是待人审，不自动生成发布授权。</p></div><dl><div><dt>目标</dt><dd>{esc(experiment["target"])}</dd></div><div><dt>观察窗口</dt><dd>{esc(experiment["observation_window"])}</dd></div><div><dt>停止条件</dt><dd>{esc(experiment["stop_condition"])}</dd></div></dl></article></section>
<section class="warnings"><div class="section-head"><h2>证据警告</h2><p>缺数保持未知，不以颜色伪装确定性</p></div><ul>{warning_html}</ul></section>
<footer>LOCAL_RENDERED · PENDING_REVIEW · 本地生成不等于公开部署</footer>
</main>
</body>
</html>
"""


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("snapshot")
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--trusted-root", required=True)
    parser.add_argument("--trusted-read-root", action="append", default=[])
    parser.add_argument("--stale-hours", type=float, default=72.0)
    args = parser.parse_args()

    check = Check()
    source = Path(args.snapshot).expanduser().resolve()
    output = Path(args.output_dir).expanduser().resolve()
    output_root = Path(args.trusted_root).expanduser().resolve()
    read_roots = [source.parent] + [Path(p).expanduser().resolve() for p in args.trusted_read_root]

    if not output_root.is_dir():
        check.error("TRUSTED_ROOT", "--trusted-root", "must be an existing directory")
    elif not under(output, [output_root]):
        check.error("UNTRUSTED_OUTPUT_PATH", "--output-dir", "must be inside --trusted-root")
    if output.exists():
        check.error("OUTPUT_EXISTS", "--output-dir", "output directory must not already exist")

    try:
        raw = source.read_text(encoding="utf-8")
        data = json.loads(raw, object_pairs_hook=reject_duplicate_keys)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError, DuplicateKeyError) as exc:
        data = None
        check.error("INVALID_JSON", "$", str(exc))

    if not isinstance(data, dict):
        if data is not None:
            check.error("INVALID_ROOT", "$", "root must be an object")
        print(json.dumps({"valid": False, "decision": "DASHBOARD_BUILD_BLOCKED", "errors": check.errors}, ensure_ascii=False, indent=2))
        return 2

    for pattern in PII_OR_SECRET_PATTERNS:
        if pattern.search(raw):
            check.error("PII_OR_SECRET", "$", "snapshot contains a credential, private key, email or long account identifier")
            break

    exact(data, ROOT_KEYS, "$", check)
    if data.get("schema_version") != "video-ip-dashboard.v1":
        check.error("SCHEMA_VERSION", "$.schema_version", "expected video-ip-dashboard.v1")
    if not nonempty(data.get("snapshot_id")) or not SAFE_ID_RE.fullmatch(str(data.get("snapshot_id", ""))):
        check.error("SNAPSHOT_ID", "$.snapshot_id", "must be a safe 3-128 character identifier")
    if not nonempty(data.get("title")):
        check.error("TITLE", "$.title", "must be non-empty")
    generated = parse_datetime(data.get("generated_at"))
    if generated is None:
        check.error("GENERATED_AT", "$.generated_at", "must be a timezone-aware ISO timestamp")

    platforms = data.get("platforms")
    if not isinstance(platforms, dict) or set(platforms) != set(PLATFORMS):
        check.error("PLATFORM_SET", "$.platforms", "must contain exactly douyin, wechat_channels and kuaishou")
        platforms = platforms if isinstance(platforms, dict) else {}

    compare_signatures: list[tuple[Any, ...]] = []
    for platform in PLATFORMS:
        item = platforms.get(platform)
        prefix = f"$.platforms.{platform}"
        if not exact(item, PLATFORM_KEYS, prefix, check):
            continue
        if not nonempty(item.get("display_name")) or not nonempty(item.get("account_ref")):
            check.error("PLATFORM_IDENTITY", prefix, "display_name and public account_ref are required")
        state = item.get("collection_state")
        if not isinstance(state, str) or state not in {"complete", "partial", "blocked"}:
            check.error("COLLECTION_STATE", f"{prefix}.collection_state", "must be complete, partial or blocked")
        maturity = item.get("maturity")
        if not isinstance(maturity, str) or maturity not in {"early", "mature", "unknown"}:
            check.error("MATURITY", f"{prefix}.maturity", "must be early, mature or unknown")
        collected = parse_datetime(item.get("collected_at"))
        if collected is None:
            check.error("COLLECTED_AT", f"{prefix}.collected_at", "must be a timezone-aware ISO timestamp")
        elif generated is not None:
            age_hours = (generated.astimezone(collected.tzinfo) - collected).total_seconds() / 3600
            if age_hours < -0.1:
                check.error("FUTURE_COLLECTION", f"{prefix}.collected_at", "collection time is after generated_at")
            elif age_hours > args.stale_hours:
                check.warn("STALE_PLATFORM_DATA", prefix, f"collection is {age_hours:.1f} hours older than render time")

        window = item.get("window")
        start = end = None
        if exact(window, WINDOW_KEYS, f"{prefix}.window", check):
            start = parse_date(window.get("start"))
            end = parse_date(window.get("end"))
            if start is None or end is None or start > end:
                check.error("WINDOW", f"{prefix}.window", "start and end must be valid ISO dates with start <= end")
            if not nonempty(window.get("timezone")):
                check.error("TIMEZONE", f"{prefix}.window.timezone", "must be non-empty")

        evidence = item.get("source_evidence")
        if not isinstance(evidence, list):
            check.error("EVIDENCE", f"{prefix}.source_evidence", "must be an array")
            evidence = []
        if state == "complete" and not evidence:
            check.error("EVIDENCE", f"{prefix}.source_evidence", "complete collection requires evidence")
        for index, record in enumerate(evidence):
            label = f"{prefix}.source_evidence[{index}]"
            if not exact(record, EVIDENCE_KEYS, label, check):
                continue
            value = record.get("path")
            evidence_path = (source.parent / str(value)).resolve() if nonempty(value) and not Path(str(value)).is_absolute() else Path(str(value or "")).expanduser().resolve()
            if not nonempty(value) or not under(evidence_path, read_roots):
                check.error("UNTRUSTED_EVIDENCE_PATH", f"{label}.path", "must be inside a trusted read root")
            elif not evidence_path.is_file() or evidence_path.is_symlink():
                check.error("EVIDENCE_FILE", f"{label}.path", "must be an existing non-symlink file")
            digest = record.get("sha256")
            if not isinstance(digest, str) or not SHA_RE.fullmatch(digest):
                check.error("SHA256_FORMAT", f"{label}.sha256", "must be a SHA-256 digest")
            elif evidence_path.is_file():
                try:
                    actual = sha256_file(evidence_path)
                except OSError as exc:
                    check.error("EVIDENCE_READ", f"{label}.sha256", f"unable to read evidence bytes: {exc}")
                else:
                    if actual != digest:
                        check.error("SHA256_MISMATCH", f"{label}.sha256", "evidence bytes do not match the digest")

        metrics = item.get("metrics")
        if exact(metrics, METRIC_KEYS, f"{prefix}.metrics", check):
            for key in ("views", "followers", "likes", "comments", "shares", "profile_visits"):
                if not is_count(metrics.get(key)):
                    check.error("METRIC_TYPE", f"{prefix}.metrics.{key}", "must be a non-negative integer or null")
            if not is_count(metrics.get("followers_delta"), signed=True):
                check.error("METRIC_TYPE", f"{prefix}.metrics.followers_delta", "must be an integer or null")
            for key in ("completion_rate", "skip_2s_rate", "retention_5s_rate"):
                if not is_rate(metrics.get(key)):
                    check.error("METRIC_TYPE", f"{prefix}.metrics.{key}", "must be a decimal in 0..1 or null")
            if not is_duration(metrics.get("avg_watch_seconds")):
                check.error("METRIC_TYPE", f"{prefix}.metrics.avg_watch_seconds", "must be a non-negative number or null")

        contract = item.get("metric_contract")
        contract_valid = exact(contract, METRIC_CONTRACT_KEYS, f"{prefix}.metric_contract", check)
        unknown_contract_values = {"unknown", "unavailable", "n/a", "na", "none", "未知", "不可用"}
        contract_known = False
        if contract_valid:
            for key in METRIC_CONTRACT_KEYS:
                if not nonempty(contract.get(key)):
                    check.error("METRIC_CONTRACT", f"{prefix}.metric_contract.{key}", "must be non-empty")
            contract_known = all(str(contract.get(key, "")).strip().lower() not in unknown_contract_values for key in METRIC_CONTRACT_KEYS)
            if state == "complete" and not contract_known:
                check.error("METRIC_CONTRACT_UNKNOWN", f"{prefix}.metric_contract", "complete collection requires known metric scope, denominator and definitions")

        metrics_complete = isinstance(metrics, dict) and all(metrics.get(key) is not None for key in COMPARISON_METRICS)
        if isinstance(window, dict) and isinstance(contract, dict):
            signature_contract = tuple(
                contract.get(key) if isinstance(contract.get(key), str) else None
                for key in sorted(METRIC_CONTRACT_KEYS)
            )
            compare_signatures.append((
                state if isinstance(state, str) else None,
                maturity if isinstance(maturity, str) else None,
                window.get("start") if isinstance(window.get("start"), str) else None,
                window.get("end") if isinstance(window.get("end"), str) else None,
                window.get("timezone") if isinstance(window.get("timezone"), str) else None,
                *signature_contract,
                contract_known,
                metrics_complete,
            ))

    hypotheses = data.get("hypotheses")
    if not isinstance(hypotheses, list):
        check.error("HYPOTHESES", "$.hypotheses", "must be an array")
        hypotheses = []
    for index, item in enumerate(hypotheses):
        label = f"$.hypotheses[{index}]"
        if not exact(item, HYPOTHESIS_KEYS, label, check):
            continue
        for key in ("statement", "alternative_explanation"):
            if not nonempty(item.get(key)):
                check.error("HYPOTHESIS_TEXT", f"{label}.{key}", "must be non-empty")
        refs = item.get("evidence_refs")
        if not isinstance(refs, list) or not refs or not all(nonempty(ref) for ref in refs):
            check.error("EVIDENCE_REFS", f"{label}.evidence_refs", "must be a non-empty string array")
        size = item.get("sample_size")
        if isinstance(size, bool) or not isinstance(size, int) or size <= 0:
            check.error("SAMPLE_SIZE", f"{label}.sample_size", "must be a positive integer")
        if not isinstance(item.get("confidence"), str) or item.get("confidence") not in {"low", "medium", "high"}:
            check.error("CONFIDENCE", f"{label}.confidence", "must be low, medium or high")

    experiment = data.get("experiment")
    if exact(experiment, EXPERIMENT_KEYS, "$.experiment", check):
        for key in EXPERIMENT_KEYS:
            if not nonempty(experiment.get(key)):
                check.error("EXPERIMENT_FIELD", f"$.experiment.{key}", "must be non-empty")

    comparable = (
        len(compare_signatures) == len(PLATFORMS)
        and len(set(compare_signatures)) == 1
        and compare_signatures[0][0] == "complete"
        and compare_signatures[0][1] == "mature"
        and compare_signatures[0][-2] is True
        and compare_signatures[0][-1] is True
    )
    if not comparable:
        check.warn("CROSS_PLATFORM_NOT_COMPARABLE", "$.platforms", "window, maturity, completeness, metric contract or required comparison metrics differ; do not rank platforms")

    if check.errors:
        result = {
            "valid": False,
            "decision": "DASHBOARD_BUILD_BLOCKED",
            "performs_network_calls": False,
            "performs_public_deployment": False,
            "errors": check.errors,
            "warnings": check.warnings,
        }
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 2

    output.parent.mkdir(parents=True, exist_ok=True)
    temp = Path(tempfile.mkdtemp(prefix=f".{output.name}.tmp-", dir=output.parent))
    try:
        dashboard_dir = temp / "dashboard"
        dashboard_dir.mkdir()
        rendered = render_dashboard(data, comparable, check.warnings)
        html_path = dashboard_dir / "index.html"
        html_path.write_text(rendered, encoding="utf-8")

        review_lines = [
            f"# {data['title']}",
            "",
            f"- Snapshot: {data['snapshot_id']}",
            f"- Generated: {data['generated_at']}",
            f"- Cross-platform comparable: {'yes' if comparable else 'no'}",
            f"- Validation warnings: {len(check.warnings)}",
            "",
            "## Hypotheses",
            "",
        ]
        if hypotheses:
            for item in hypotheses:
                review_lines.extend([
                    f"- {item['statement']} (confidence={item['confidence']}, n={item['sample_size']})",
                    f"  - Alternative: {item['alternative_explanation']}",
                ])
        else:
            review_lines.append("- No evidence-backed hypothesis.")
        review_lines.extend([
            "",
            "## Next experiment",
            "",
            f"- Variable: {experiment['variable']}",
            f"- Hypothesis: {experiment['hypothesis']}",
            f"- Target: {experiment['target']}",
            f"- Observation window: {experiment['observation_window']}",
            f"- Stop condition: {experiment['stop_condition']}",
            "",
            "Status: PENDING_REVIEW",
        ])
        (temp / "diagnostic-review.md").write_text("\n".join(review_lines) + "\n", encoding="utf-8")

        report = {
            "valid": True,
            "decision": "LOCAL_DASHBOARD_RENDERED",
            "snapshot_id": data["snapshot_id"],
            "cross_platform_comparable": comparable,
            "html_sha256": sha256_file(html_path),
            "performs_network_calls": False,
            "performs_public_deployment": False,
            "errors": [],
            "warnings": check.warnings,
        }
        (temp / "validation-report.json").write_text(
            json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        (temp / "status.json").write_text(
            json.dumps({
                "snapshot_id": data["snapshot_id"],
                "state": "PENDING_REVIEW",
                "local_rendered": True,
                "local_qa_passed": False,
                "public_deployed": False,
            }, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        os.replace(temp, output)
    except Exception:
        shutil.rmtree(temp, ignore_errors=True)
        raise

    result = {
        "valid": True,
        "decision": "LOCAL_DASHBOARD_RENDERED",
        "output_dir": str(output),
        "html": str(output / "dashboard" / "index.html"),
        "status": "PENDING_REVIEW",
        "performs_network_calls": False,
        "performs_public_deployment": False,
        "warnings": check.warnings,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
