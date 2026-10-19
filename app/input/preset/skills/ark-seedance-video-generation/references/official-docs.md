# 已核验的官方接口

2026-10-15 核验 [创建视频任务](https://docs.volcengine.com/docs/ark/create-video-generation-task-api?lang=zh)。
模型能力决定参数范围；2.5 支持 mp4/mov、参考/编辑/延长，编辑使用 adaptive 比例和 -1 时长。不同模型的参考数量、分辨率和时长分别验证。

视频参考接受公网 URL 或素材 ID；未文档化的视频 Base64 不发送。图片和音频支持文档列明的内联格式，仍受实际 API 体积限制。本地视频上传与逐镜头编排当前未接入。

[Base URL 与鉴权](https://docs.volcengine.com/docs/ark/base-url-and-authentication?lang=en)列出北京数据面地址；代码保留所选 HTTPS Ark 地址，但不据此声称其他区域已通过调用。

官方文档核验、本地 payload 测试与真实生成成功不同。本轮没有真实模型、付费、声纹听感或发布验收。报价不可得则为 UNKNOWN。
