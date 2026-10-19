# 配音提示词模板

请以经过授权的参考音色朗读以下文本。保持自然口语，不模仿未授权公众人物，不加入原文没有的承诺、数字或观点。

- 场景：`<scene>`
- 语气：`<calm|direct|warm|other>`
- 语速：`<pace>`
- 情绪曲线：`<emotion_curve>`
- 专名读音：`<term=pronunciation>`
- 停顿：`<pause_instructions>`
- 目标时长：`<seconds>`

## 逐字文本

`<approved_script>`

输出需保留字级时间戳。若文本、参考音频授权或输出时长有冲突，返回阻断原因，不自行改词或自动重试。
