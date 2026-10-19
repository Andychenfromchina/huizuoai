# 视频生成提示词模板

生成前读取工作区根目录 `config/contracts/video-generation-policy.v1.json`（`baishang-text-free-master`）。本模板只引用其 `master_video`、`final_video` 与 `prompt_contract`，不得复制或另定这些字段的规则。

## 运行身份

- Run：`<run_id>`
- 版本：`<V1|V2|V3>`
- 主题与事实边界：`<topic_and_verified_facts>`
- 时长：`<duration>`
- 画幅：`<ratio>`

## 素材绑定

图片1只锁定主角身份、五官、年龄和已批准服装；图片2只锁定配角外观；图片3只锁定原创环境的空间、材质和光线；音频1只锁定已授权音色。不得把图片3铺成静态背景板。正文不出现内部 asset ID。

## 镜头与动作

按时间段填写，每段只用一种明确运镜：

| 时间 | 运镜 | 主角位移与动作 | 配角互动 | 前景/环境运动 | 对白 |
| --- | --- | --- | --- | --- | --- |
| 0–3s | `<move>` | `<action>` | `<interaction>` | `<motion>` | `<exact line>` |
| 3–9s | `<move>` | `<action>` | `<interaction>` | `<motion>` | `<exact line>` |
| 9–结束 | `<move>` | `<action>` | `<interaction>` | `<motion>` | `<exact line>` |

每段必须有前中后景、前景擦镜或视差、脚与地面接触、随人物移动的阴影，以及至少两处环境运动。角色要触碰真实物件或彼此互动，不能站成立牌。景深由近到远连续变化，主光方向和环境反射色一致。

## 声音与结尾

对白逐字锁定；生成母版与后期成片的文字处理从绑定契约的 `master_video`、`final_video` 和 `prompt_contract` 字段展开，不在此模板另定规则。最后约 0.5 秒闭嘴、正脸、眼睛清楚、姿态稳定，供末帧与封面候选使用。

## 禁止项

禁止换脸、换装、增加未经批准人物、冻结场景、悬空无影、错误透视、漂浮物，以及把推断包装成事实；同时逐项应用绑定契约 `master_video` 的禁止项。
