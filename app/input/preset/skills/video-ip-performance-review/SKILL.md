---
name: video-ip-performance-review
description: 对视频 IP 内容进行跨平台、分账号、分时间窗口的数据复盘，综合播放、2 秒跳出、完播、互动、主页访问和涨粉判断最弱环节，并设计只改变一个变量的下一轮实验。用于查看作品表现、解释播放差异、制定次日选题或优化开头封面时长和 CTA 时。
metadata:
  executionReferences:
    - "../video-ip-diagnostic-dashboard/SKILL.md"
    - "references/performance-review-template.md"
---

# 视频 IP 数据复盘

## 数据边界

1. 按本 Skill 的分析步骤及 `references/performance-review-template.md` 整理复盘；本任务另有已确认且可读取的复盘框架时按其真实相对引用补充，不依赖旧开发机目录。
2. 记录平台、公开账号名称、作品、发布时间、抓取时间和数据成熟度。
3. 优先读取 `video-ip-dashboard.v1` 规范化快照；逐个平台核对来源 SHA、采集完整度、统计窗口、时区、指标单位和分母。
4. 不跨账号组混算，不把不同发布时间、成熟度或统计定义的作品直接排名，不把截图当持续更新的数据源。
5. 平台页面不可用时标记 `DATA_REFRESH_BLOCKED`，保留最后观察时间和 stale 原因，不伪造当前值。

## 分析步骤

1. 分平台汇总播放、2 秒跳出、5 秒留存、完播、平均时长、点赞、评论、分享、收藏、主页访问和净增粉丝。
2. 与同账号中位数、头部作品和一条相近对照作品比较。
3. 定位唯一最弱环节：曝光、前 2 秒、中段、完播、互动或涨粉。
4. 分离事实与推断，列出至少一个替代解释。
5. 下一轮只改变一个变量，写明假设、目标阈值、停止条件和观察时间。
6. 本任务所选比较集合缺必要平台证据或窗口不可比时只做分平台诊断，不生成“哪个平台是主场”等跨平台强结论。
7. 调用 `video-ip-diagnostic-dashboard` 生成本地证据看板，再按 `references/performance-review-template.md` 写入 `analytics/YYYYMMDD-<topic>-review.md`。

## 禁止事项

- 不因一条播放高就宣布选题胜出。
- 不只看播放量而忽略完播、跳出、互动和涨粉。
- 不同时修改开头、时长、封面、CTA 和主题，导致无法归因。
- 不把 `审核中` 或刚发布的早期数据当成熟表现。
