---
name: video-ip-diagnostic-dashboard
description: 将抖音、视频号和快手的可信运营证据归一为带账号、时间窗、来源哈希、完整度和成熟度的数据快照，生成自包含本地诊断看板与单变量实验建议。用于发布后复盘、比较三平台表现、判断钩子完播互动涨粉短板，或修复旧看板缺数仍下结论的问题。
metadata:
  executionReferences:
    - "references/dashboard-schema-v1.md"
    - "references/diagnostic-prompt-template.md"
    - "scripts/build_dashboard.py"
---

# 运营诊断看板

本 Skill 不登录平台、不抓取账号、不自动部署网页。它只消费已登记的只读证据，输出本地 HTML、验证报告和诊断草稿，最终状态停在 `PENDING_REVIEW`。

## 数据层级

1. `raw_observation`：平台导出、页面文本或接口响应的不可变证据。
2. `normalized_metric`：平台、账号引用、统计窗、单位、分母、采集时间和来源 SHA。
3. `derived_metric`：公式与兼容窗口清楚可审计。
4. `diagnostic_hypothesis`：绑定证据引用、样本量、置信度和替代解释。
5. `recommendation`：只提出下一轮单变量实验，默认待人审。

缺失数据必须显示“未知/不完整”，不能自动判红绿；不同账号、窗口、指标定义或成熟度不可直接排名。

## 生成看板

1. 按 [快照契约](references/dashboard-schema-v1.md) 写 `normalized-snapshot.json`。不要放平台账号 ID、Cookie、二维码、后台原始响应或可识别的个人画像。
2. 运行：

   `python3 scripts/build_dashboard.py normalized-snapshot.json --output-dir <new-output-dir> --trusted-root <output-root>`

3. 检查 `validation-report.json` 的完整度、过期数据、跨平台可比性、来源哈希和隐私扫描；失败时保留上一有效看板，不覆盖。
4. 打开 `dashboard/index.html` 做 320、360、390、412、844 和 1440 像素响应式 QA，并核对控制台错误、溢出、空值和 25% 缩略可读性。
5. 写入路径、SHA-256、`LOCAL_QA_PASSED` / `PENDING_REVIEW`。若用户要公开部署，另走外部写审批，核对目标仓库和线上哈希。

## 诊断规则

- 先回答数据是否新鲜、完整、同窗、可比，再谈表现。
- 播放量不是单一北极星；结合 2 秒跳出、5 秒留存、完播、平均时长、互动、主页访问和净增粉丝。
- 事实与推断分栏，至少列一个替代解释。
- 每轮只改变一个变量，写明假设、目标阈值、观察窗口和停止条件。
- 生成诊断草稿时使用 [三平台诊断提示词模板](references/diagnostic-prompt-template.md)，输出状态保持 `PENDING_REVIEW`。

## 当前预设受控交付入口

先调用 video_settings.readIdentity 获取当前 ownerEpoch；employee_artifact 必须携带该值，身份变化后重新读取。

当前预设通过 employee_artifact 的 job=dashboard 生成看板，首文件 input.json。sourceFiles 仅列当前工作区内的普通文件和真实 SHA；脚本以新产物目录为 trusted-root，JSON 内引用使用与 input.json 同目录的副本文件名。工具返回 dashboard-result 的实际文件和 SHA。失败不覆盖旧报告；HTML 中的命令只是文本。
