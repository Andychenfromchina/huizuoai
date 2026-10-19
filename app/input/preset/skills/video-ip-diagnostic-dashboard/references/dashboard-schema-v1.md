# video-ip-dashboard.v1

The snapshot is normalized evidence, not raw platform output.

```json
{
  "schema_version": "video-ip-dashboard.v1",
  "snapshot_id": "20260817-evening",
  "title": "汇作AI · 运营诊断",
  "generated_at": "2026-08-17T21:00:00+08:00",
  "platforms": {
    "douyin": {
      "display_name": "抖音",
      "account_ref": "public-alias-only",
      "collection_state": "complete",
      "collected_at": "2026-08-17T20:30:00+08:00",
      "window": {"start": "2026-08-11", "end": "2026-08-17", "timezone": "Asia/Shanghai"},
      "maturity": "mature",
      "source_evidence": [{"path": "evidence/douyin.json", "sha256": "<64 lowercase hex>"}],
      "metric_contract": {
        "scope": "account_window",
        "denominator": "platform_valid_views",
        "compatibility_group": "tri-platform-v1",
        "views_definition": "platform valid views in window",
        "completion_definition": "completed plays / valid views",
        "skip_2s_definition": "exits before 2s / valid starts",
        "retention_5s_definition": "reached 5s / valid starts",
        "avg_watch_definition": "watch seconds / valid starts",
        "profile_visits_definition": "unique profile visits in window"
      },
      "metrics": {
        "views": 1000,
        "followers": 200,
        "followers_delta": 5,
        "likes": 40,
        "comments": 8,
        "shares": 3,
        "completion_rate": 0.22,
        "skip_2s_rate": 0.36,
        "retention_5s_rate": 0.48,
        "avg_watch_seconds": 8.5,
        "profile_visits": 31
      }
    },
    "wechat_channels": {
      "display_name": "视频号",
      "account_ref": "public-alias-only",
      "collection_state": "blocked",
      "collected_at": "2026-08-17T20:30:00+08:00",
      "window": {"start": "2026-08-11", "end": "2026-08-17", "timezone": "Asia/Shanghai"},
      "maturity": "unknown",
      "source_evidence": [],
      "metric_contract": {
        "scope": "unknown",
        "denominator": "unknown",
        "compatibility_group": "unavailable",
        "views_definition": "unknown",
        "completion_definition": "unknown",
        "skip_2s_definition": "unknown",
        "retention_5s_definition": "unknown",
        "avg_watch_definition": "unknown",
        "profile_visits_definition": "unknown"
      },
      "metrics": {
        "views": null,
        "followers": null,
        "followers_delta": null,
        "likes": null,
        "comments": null,
        "shares": null,
        "completion_rate": null,
        "skip_2s_rate": null,
        "retention_5s_rate": null,
        "avg_watch_seconds": null,
        "profile_visits": null
      }
    },
    "kuaishou": {
      "display_name": "快手",
      "account_ref": "public-alias-only",
      "collection_state": "blocked",
      "collected_at": "2026-08-17T20:30:00+08:00",
      "window": {"start": "2026-08-11", "end": "2026-08-17", "timezone": "Asia/Shanghai"},
      "maturity": "unknown",
      "source_evidence": [],
      "metric_contract": {
        "scope": "unknown",
        "denominator": "unknown",
        "compatibility_group": "unavailable",
        "views_definition": "unknown",
        "completion_definition": "unknown",
        "skip_2s_definition": "unknown",
        "retention_5s_definition": "unknown",
        "avg_watch_definition": "unknown",
        "profile_visits_definition": "unknown"
      },
      "metrics": {
        "views": null,
        "followers": null,
        "followers_delta": null,
        "likes": null,
        "comments": null,
        "shares": null,
        "completion_rate": null,
        "skip_2s_rate": null,
        "retention_5s_rate": null,
        "avg_watch_seconds": null,
        "profile_visits": null
      }
    }
  },
  "hypotheses": [
    {
      "statement": "首两秒可能是当前最弱环节",
      "evidence_refs": ["douyin.metrics.skip_2s_rate"],
      "sample_size": 12,
      "confidence": "medium",
      "alternative_explanation": "平台流量人群在本窗口发生变化"
    }
  ],
  "experiment": {
    "variable": "opening_line",
    "hypothesis": "把结论前置会降低2秒跳出",
    "target": "skip_2s_rate relative improvement >= 10%",
    "observation_window": "同账号发布后48小时",
    "stop_condition": "样本不足或其他变量发生变化"
  }
}
```

Exactly `douyin`, `wechat_channels` and `kuaishou` are required, and every platform must contain the complete object shape even when collection is blocked. `collection_state` is `complete`, `partial` or `blocked`; `maturity` is `early`, `mature` or `unknown`. Metrics may be null, but a null is rendered as “未知” and never receives a performance color.

Rates are decimals in 0..1, durations are seconds, counts are non-negative integers except follower delta may be negative. Every platform needs at least one verified source artifact for `complete`. Cross-platform comparison is allowed only when all platforms are complete and mature, windows/timezones match, the full `metric_contract` is identical, and every required comparison metric is present. A compatibility label alone is not enough; denominator and each metric definition must also match.
