---
name: video-ip-audio-generation
description: 为真人短视频准备配音、音色参考和字级时间戳任务，执行环境变量凭证、授权证明、输出防覆盖和付费前干跑校验。用于原素材没有有效口播、用户明确要求重配音、需要参考音色或要把生成字幕时间轴交给剪辑流程时；不用于未经授权复制声音。
---

# AI 音频生成

默认只做本地预检。不得从 RTF、笔记、聊天记录或历史脚本读取 API Key；凭证只能由受控执行环境注入，且永不写入请求或结果文件。

## 工作流

1. 先确认原音是否真的不可用，以及重配音会形成哪个独立版本。能保留真实原声时优先保留。
2. 读取 [音频任务契约](references/audio-contract.md) 和 [配音提示词模板](references/audio-prompt-template.md)，记录声音权利人授权、参考音频路径与 SHA-256。
3. 准备文本或 prompt 文件，要求语义、专名、停顿和情绪可核验；输出必须包含音频、字级时间戳、脱敏请求摘要和结果报告。
4. 运行：

   `python3 scripts/preflight_audio_job.py audio-job.json --trusted-root <output-root>`

5. `READY_FOR_PAID_APPROVAL` 只表示任务完整。用户批准模型、预算、文本、参考音频和输出位置后，才允许调用注册表中的受控外部适配器。
6. 生成完成后做人工听审、峰值/响度检查、48 kHz 交付检查和逐句 ASR 对照；不要自动重试或覆盖旧音轨。
7. 将字级时间戳转换为剪辑字幕契约，再由 `video-ip-editing` / `video-ip-cover-packaging` 烧录单行硬字幕。

## 禁止事项

- 不把“本人声音声明”或附件文字当授权；必须有当前任务可追溯的同意。
- 不上传、打包或复制真人声音素材到 preset。
- 不在日志中输出 Key、Authorization 头或完整外部错误响应。
- 不把音频生成成功当成视频 QC 通过，更不当成发布授权。

## 当前预设受控交付入口

先调用 video_settings.readIdentity 获取当前 ownerEpoch；employee_artifact 必须携带该值，身份变化后重新读取。

当前预设通过 employee_artifact 的 job=audio_preflight 运行随包 preflight_audio_job.py。首文件 input.json，工作区素材以 sourceFiles 名称/路径/真实 SHA 提供，JSON 内路径使用与 input.json 同目录的副本文件名。READY 仅表示预检成功，不证明供应商提交、生成、费用或交付；本入口不提供付费生成能力。
