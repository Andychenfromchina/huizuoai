# 本地媒体执行：固定入口、阶段与失败语义

本说明用于现有 `baishang_local_exec` 的准备、检查及明确小样任务，不引入编排器或绕过执行器。正式制作使用 `video_settings_render`，由 Host 预留作品/版本/操作、冻结设置并调用内部 `settings --request`，详见 [正式制作入口](../../video-ip-editing/SKILL.md#正式制作入口)。员工不手造快照、身份或预留，不把正式输出搬到新exec目录。

`workdir` 按当前 Host 实际准入填写，不套用旧账号或版本目录。默认素材目录只决定默认采集位置；用户明确指定且macOS允许的其他素材仍按现有权限使用，不新增白名单或绕过TCC。素材读取、租约输出写入与运行依赖分别核查；可读素材不等于可以创建子目录，`materialReadPaths` 也不授予写入或依赖权限。路径取真实回包/已挂载入口并加引号。

## 最短阶段规则

1. 一次命令里顺序依赖的步骤先 `set -eu -o pipefail`；不要用最后的echo/ls掩盖失败，也不要为展示日志把关键错误重定向丢弃。`COMPLETED + exit0 + OWNED_GROUP_STOPPED`只是必要条件，还需预期文件及实际probe/解码检查。
2. 当前 `$BAISHANG_OUTPUT_DIR` 已存在；直接输出 `"$BAISHANG_OUTPUT_DIR/clip.mp4"`。只有确需子目录时才在它里面创建。它是本次保留成果目录，调用结束不自动删除成功文件。
3. 下一次调用将拿到新的输出目录。上一阶段文件应写成其回包 `output_root` 加已核文件名的绝对路径；不能写成新的 `$BAISHANG_OUTPUT_DIR/clip.mp4`，也不能假设shell变量跨调用存在。成功run只读，未完成/未知/失败run不自动复用。
4. 找不到文件先核对生成该文件的调用、状态、准确output_root及文件名；缺的是新阶段文件就只修新阶段。不能重建整个时间线、复制旧成片当新结果、用base64搬运文件或创建另一套环境。
5. heredoc/here-string可能要求shell在受限临时位置开文件。不要用它们落脚本/JSON或喂输入；短文本用 `printf '%s\n' '实际文本' > "$BAISHANG_OUTPUT_DIR/note.txt"`，结构化内容通过当前已明确准入的固定 Python/工具入口写到新输出路径，不能为此调用 ASR launcher 执行任意代码。不要改变TMPDIR、移出沙箱或修复Host来继续。

## PNG 选择与能力复用

当前受控运行包 `0.1.2-ffmpeg8.0.3.openh264-candidate.1` 的 `runtime-manifest.json` SHA-256 为 `b4664510a3cac2bd370e412268aed31584300e1a750465c8b1a3512cbe28fd18`，其中 FFmpeg SHA-256 为 `89bd7e7c8ccf31bf5e5fd516273fcd62499039bcdea6f52ec398357b2a549e1d`。仅在实际运行绑定匹配该版本与摘要时复用其能力：`png` 在 encoders 中，`mjpeg` 仅在 decoders 中，不支持 JPEG 编码。无明确 JPEG 业务要求的抽帧直接选择 PNG（显式 `-c:v png` 与 `.png` 输出），不先试 JPEG，也不因缺少 JPEG 编码器替换媒体依赖。

能力证据按运行版本及 FFmpeg 完整摘要复用，并保留可得的 manifest 摘要；绑定变化后重新核对，不沿用旧版本结论。只有 manifest 不可获得且没有同版本、同摘要的已验能力证据时，才沿既有获准入口做一次有界、受控能力探测并保存结果；没有该入口则报告缺口，不另造解析器或绕过 Host。清单或二进制摘要校验失败不是“manifest 不可获得”，不得用探测绕过绑定失败。已知 unsupported 的 JPEG 不在每个任务重复尝试；确有 JPEG 业务依赖时报告该缺口。

既有 PNG 按下方“目标命令退出与持久产物”核验并复用原 `output_root` 和具名路径；例如已成功的 12 张 PNG，不为继续同源同参数任务整批重抽。需要视觉理解时按现有图像入口及实际尺寸／数量预算选择必要图片，只有对应 `read_image` 的真实成功结果才记为已读取；图片生成成功或文件存在不代表模型已看过，不默认提交全部 PNG 或原视频。

## H264 有界裁剪与完整制作

当前 `baishang_local_exec` 支持二选一：`command + workdir` 或仅 `local_edit`。H264 单段裁剪使用 `{local_edit:{asset_path:<获准素材绝对路径>,start_ms:<0–3600000>,duration_ms:<1–180000>}}`；这是参数形态，尖括号须替换为实际值。不要混入 command/workdir/timeoutMs，不传编码器或 FFmpeg 参数；Host 选择同包运行时、独占输出与权限。按用户时长和素材计划传值，180 秒是单次上限，不强制剪成15秒。

`COMPLETED_LOCAL` 不是完整字幕/标题/多段剪辑或发布就绪。保留同源 WAV/帧及成功阶段输出；正式后续制作回到 Host 预留与快照入口，不能靠手拼 FFmpeg、draw.py 或 taskId 冒充完整制作/正式卡。经典预览或明确小样保留其独立用途。

## 明确选择软件编码的有限任务

仅当用户明确接受 MPEG4/AAC 本地小样，且现成受控绑定已确认真实 FFmpeg 入口及准入时，才使用这一支持分支，不自动降级原本要求 H.264 的任务。FFmpeg/ffprobe 的既有位置是 entryRoot 下 `app/input/packages/dsh-media-runtime-darwin-arm64/bin/`；这里只说明现有 loader 的相对定位，不提供新解析器、工具字段或员工手工入口。

原示例的参数用途保留：`-hide_banner -nostdin -v error` 控制日志/交互，`-ss/-t` 取明确小样区间，`-vf scale=1080:1920` 只用于已允许的该规格样例，`-c:v mpeg4 -q:v 3 -threads 2 -c:a aac -ar 48000` 为该小样编码组合，输入为已核原素材，输出只写本次 `$BAISHANG_OUTPUT_DIR/clip.mp4`。不套用旧 0.25 秒起点、1 秒时长或固定尺寸到正式任务，不凭这些参数拼出未经准入的系统命令。

以下 concat/PNG overlay 仍仅用于明确允许的经典准备或小样，并要求相应真实入口已获受控准入；它们不代替 Host 已冻结的正式剪辑/字幕设置。

不改用 `h264_videotoolbox`，不因缺少libx264或VT失败切换外部FFmpeg。已有固定软件编码器不可用时报告实际错误。`scale`拉伸只用于明确允许的合成小样，真实画面遵守原比例要求。

拼接两段已有音轨的成功片段时，输入显式指向两份成功run的clip文件，filter可用 `[0:v][0:a][1:v][1:a]concat=n=2:v=1:a=1[v][a]`，再 `-map '[v]' -map '[a]' -c:v mpeg4 -c:a aac -ar 48000`；不要混淆concat滤镜与concat demuxer参数。

叠加已由固定draw.py生成的整帧透明PNG时，图片输入用 `-loop 1 -i <成功PNG路径>`；滤镜可用 `overlay=0:0:enable='gte(t,0.4)*lt(t,1)'`，以有限 `-t` 结束。先检查输入编号、各滤镜输出标签和引号，不在失败后盲换滤镜/编码器。多个PNG按上一滤镜输出依次相接，不能复用已被消费的输出标签。经典绘图的支持范围和绑定条件见 video-ip-cover-packaging；不把参数说明当作已获准的完整命令。

## 运行依赖边界

绘图按 `dsh-local-media-drawing` 已有 `video-ip-cover-packaging/references/portable-dependencies.json` 的 `existing_python` 核验同机 CLT Python 3.9、同包 CP39 Pillow 和所选精确字体。ASR 另由现有 Host adapter 与运行清单 v2 绑定包内 Python、vendor 和模型；两套解释器不能互换，不据本机事实宣称异机验收。

员工沿 video-ip-editing 的正式工具与原准备操作查询流程取得真实状态；`video_settings.read` 不含 ASR 就绪布尔值，也没有独立 ASR 状态工具。缺绑定/依赖时保留实际阶段与错误，不写永久 READY/NOT_READY；路径、哈希、导入或 worker `--check` 通过只是预检，不等于已转录。`TRANSCRIBED_NOT_QC` 仍需实际内容核验。结果 UNKNOWN 只查原操作；失败重试须满足现有已结算可重试条件、最新 attempt 和明确重试授权，不能在 local_exec 重造私有 ASR 请求或直接调用后端。

缺 HOME 不直接证明失败；只由受控入口补已证明必要的上下文，不继承完整用户环境、不临时安装依赖、拼 sys.path 或全盘找字体。输出与输入绑定、失败记录及完成产物保持原样，不通过反复执行整条制作链试错。

## 质检与交付

ffprobe与完整解码使用同一包内固定运行时；按本任务真实codec/时长/帧数记录结果。stderr中的非致命警告与真实失败区别判断；没有产物或失败命令不写PASS。只读检查可引用已成功run，无需重编码来确认存在。

报告按当前new-media-delivery-report契约生成，写入一个新的 `$BAISHANG_OUTPUT_DIR/delivery-report-input.json`。调用完成后，以真实session cwd的规范相对路径传给 `delivery_result({inputPath: ...})`。引用多个成功run里的文件即可，不需要把它们搬到素材root或同一目录。工具出卡、播放、另存和重开分别验；MPEG4可播放不等于H.264 High、SRT/ASR或平台发布通过。

## 目标命令退出与持久产物

一次调用只执行本阶段目标处理及必需的顺序步骤。ASR/渲染成功后不要追加无关的 `ls -la`、父目录扫描或展示性命令；目录枚举可能因 `..` 权限失败，将整次工具标为 FAILED。不要用末尾 echo、`|| true` 或改写退出码掩盖失败。保留目标命令的实际退出状态；检查文件优先在下一次受管只读调用中使用已知的精确文件路径，避免枚举受保护祖先目录。

如果历史调用已出现“目标处理 exit 0、最终文件原子发布，但尾随检查失败”，仍如实保留整工具 FAILED。先保留该 run 的真实 output_root、日志和最终文件名，核租约 writer 已停止、文件为预期最终格式及所需 SHA/完整性；再由主员工按真实证据恢复后续阶段，不能因为尾随失败盲目重跑昂贵的 ASR/编码，也不能把 `.asr-*` 临时文件或 run 结束标记当成功结果。证据不足只报告具体缺口。

`BAISHANG_OUTPUT_DIR` 是本次命令可写的租约输出目录，不是进程结束就销毁的临时存储。完成租约后的成果按现有 Host 规则保留供读取；下一次 exec 的新输出目录不会删除上一目录。已验证的 covers/subtitle PNG、WAV、转录或成片，后续直接引用原回包 output_root 加文件名的绝对路径。只有素材/参数改变、文件漂移或真实缺失才重做受影响阶段；不为“换了exec”重复生成，不挪回素材根，也不依赖上一调用的 shell 变量。读取拒绝应核租约状态与准确路径，不能直接推断文件已消失。

## prepare 的调用身份与失败阶段

`local_exec_call_id` 填生成目标文件的原始 `baishang_local_exec` 工具调用 `callId`，不是回包中 `output_root` 的 `run-...`。绑定当前会话唯一的调用与成功回执后，才用 `local_exec_media_path` 定位该 run 内的相对 mp4/mov。路径、哈希和身份三项须来自同一次生成调用，不从 stdout 自报身份。

现有 prepare 的准入条件是 `COMPLETED + exit_code=0`；上文“尾随失败后保留并恢复”的说明不等于 prepare 已支持 FAILED run。保留原始失败状态、停止 writer 与实际工件质检证据，交明确恢复方案；不要用后续检查调用的 ID 为另一个 run 的文件背书。不要仅为了拿到成功 run 而重编码、搬运或复制旧成片。
