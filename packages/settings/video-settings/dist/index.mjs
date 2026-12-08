import { createHash, randomUUID } from "node:crypto";
import { Remote, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { z } from "zod";
import { validateJsonSchemaValue } from "@deepseek-ai/dsh-tools";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { constants } from "node:os";
import { closeSync, constants as constants$1, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, realpath, unlink, writeFile } from "node:fs/promises";
import { withFileLock, writeFileAtomic } from "@deepseek-ai/dsh-atomic-write";
import { AsyncLocalStorage } from "node:async_hooks";
import { channel } from "node:diagnostics_channel";
//#region lib/types/disk-error-messages.js
/** Public disk preflight messages used by the Host and client. */
const mediaDiskPathMessages = {
	"storage.disk.ENOENT": "磁盘检查所需的目录不存在。",
	"storage.disk.ENOTDIR": "磁盘检查路径中有一项不是目录。",
	"storage.disk.EACCES": "没有权限读取磁盘检查所需的目录。",
	"storage.disk.EPERM": "没有权限读取磁盘检查所需的目录。"
};
//#endregion
//#region lib/types/types.js
/** Aspect ratios with a selectable subtitle layout. */
const SUBTITLE_RATIOS = [
	"21:9",
	"16:9",
	"4:3",
	"1:1",
	"3:4",
	"9:16"
];
//#endregion
//#region lib/types/tool-schema.js
/** Model-visible requests using the official tools JSON Schema subset. */
/** Closed objects retain the engine's unknown-field boundary. */
function object$3(properties, required = [], description) {
	return {
		type: "object",
		properties,
		required,
		additionalProperties: false,
		...description ? { description } : {}
	};
}
const text$3 = (description) => ({
	type: "string",
	description
});
const number$1 = (description) => ({
	type: "number",
	description
});
const integer = (description) => ({
	type: "integer",
	description
});
const choice$2 = (...values) => ({
	type: "string",
	enum: values
});
const boolean$1 = { type: "boolean" };
const fraction$1 = number$1("0～1 的归一化比例；由引擎校验范围。");
const ownerEpoch = text$3("read 返回的当前会员 ownerEpoch，原样传回；会员变化后重新 read。");
const draftRef = object$3({
	draftId: text$3("read/openDraft/修改结果返回的草稿 ID，不自行编造。"),
	version: integer("草稿当前版本；每次修改后使用新返回版本，旧版本会冲突。")
}, ["draftId", "version"]);
const task = object$3({
	sessionId: text$3("当前调用会话 ID，使用 read.currentTask 的真实值。"),
	taskId: text$3("当前会话拥有的任务 ID，不能跨会话应用或渲染。")
}, ["sessionId", "taskId"]);
const target = {
	oneOf: [
		object$3({
			kind: {
				type: "string",
				const: "subtitle"
			},
			ratio: choice$2(...SUBTITLE_RATIOS)
		}, ["kind"]),
		object$3({ kind: {
			type: "string",
			const: "editing"
		} }, ["kind"]),
		object$3({ kind: {
			type: "string",
			const: "generation"
		} }, ["kind"]),
		object$3({
			kind: {
				type: "string",
				const: "cover"
			},
			platform: text$3("平台 ID：以小写字母开头，1～64 位小写字母、数字或下划线。使用 read.platforms；不要求与原三平台集合一致。"),
			orientation: choice$2("vertical", "horizontal")
		}, [
			"kind",
			"platform",
			"orientation"
		])
	],
	description: "字幕、剪辑偏好、生成方案或一个明确平台及方向的封面。"
};
const sha256 = text$3("文件完整字节的 SHA-256：64 位小写十六进制；由实际文件读取获得，不猜测。");
const sourceFile = object$3({
	path: text$3("本机可读取的规范绝对文件路径，可在当前工作目录外；须提供实际哈希，拒绝符号链接和文件身份变化。"),
	sha256
}, ["path", "sha256"]);
const frameSeconds = number$1("封面选帧秒数：普通制作按原素材，拼接按组合源，纯封面修订按已有成片；有限且>=0。剪辑映射后被删或歧义帧拒绝；坐标有效不代表人物与画质验收。图片无需指定。");
const source = {
	oneOf: [
		object$3({
			...sourceFile.properties,
			frameSeconds
		}, ["path", "sha256"]),
		object$3({
			sampleId: text$3("read.samples 返回的内置样片 ID。"),
			frameSeconds
		}, ["sampleId"]),
		object$3({
			sourceId: text$3("UI 上传并绑定到当前会话后返回的 sourceId；模型不能调用 bindSource 自行绑定。"),
			frameSeconds
		}, ["sourceId"])
	],
	description: "三选一：当前会话文件及哈希、内置样片、已绑定 sourceId。图片支持 PNG/JPEG/WebP，视频支持 MP4/MOV/M4V/WebM/MKV；用户选择代理清晰度时可用 LRF。"
};
const platformCopyFields = (lead, titleMinimum = 1) => object$3({
	title: {
		...text$3("依据本片实际内容拟定的本平台标题；保留用户明确文案。"),
		minLength: titleMinimum,
		maxLength: 4096
	},
	description: {
		...text$3("本平台独立正文，可含换行和话题；不以作品名或占位文案代替。"),
		minLength: 1,
		maxLength: 16e3
	},
	...lead ? { lead: {
		...text$3("可选的抖音引导语。"),
		minLength: 1,
		maxLength: 4096
	} } : {}
}, ["title", "description"]);
const platformCopy = {
	...object$3({
		douyin: platformCopyFields(true),
		wechat_channels: platformCopyFields(false),
		kuaishou: platformCopyFields(false)
	}, [], "主模型按本次实际内容逐平台拟定；视频号短标题按本产品规则不含标点，可用空格分隔，正文可保留标点。由原渲染 worker 与成片一并写出并绑定哈希，无需提供文件路径。"),
	minProperties: 1
};
const renderPlatformCopy = {
	...platformCopy,
	properties: {
		...platformCopy.properties,
		wechat_channels: platformCopyFields(false, 0)
	}
};
const content = object$3({
	platformCopy,
	title: text$3("封面主标题，最多 4096 个 Unicode 字符，仅允许 LF 换行；不会从设置样式推断文案。最终可见字幕、主标题和副标题仅去掉句尾中英文句号、逗号、问号（。 . ， , ？ ?），保留句中标点、百分号、小数、单位和其他符号；只有原用户明确要求使用或保留标点才按其指定范围覆盖。素材转录或模型自带标点不算指示。保留原换行、3.5 等小数、百分号、单位和缩写，不改写原数字。"),
	subtitle: text$3("封面副标题，最多 10 个 Unicode 字符（含标点、空格和换行），仅允许 LF 换行。默认仅去掉句尾中英文句号、逗号、问号，保留句中标点、百分号、小数、单位和其他符号；只有原用户明确要求使用或保留才覆盖。"),
	subtitleText: text$3("字幕文本，最多 4096 个 Unicode 字符，仅允许 LF 换行。最终可见字幕、主标题和副标题仅去掉句尾中英文句号、逗号、问号（。 . ， , ？ ?），保留句中标点、百分号、小数、单位和其他符号；只有原用户明确要求使用或保留标点才按其指定范围覆盖。素材转录或模型自带标点不算指示。保留原换行、3.5 等小数、百分号、单位和缩写，不改写原数字。"),
	subtitleFile: {
		...sourceFile,
		description: "本机SRT/VTT字幕文件和实际哈希；保留原文件，解析原文与时间，不运行ASR。仅派生可见文本适用句尾中英文句号、逗号、问号去除规则，不改时间码、结构或哈希。"
	},
	subtitleCues: {
		type: "array",
		items: object$3({
			text: text$3("明确字幕原文；默认仅去掉句尾中英文句号、逗号、问号，保留句中标点及百分号、小数、单位和其他符号，原用户明确要求保留除外；保语义、换行和原证据。"),
			start: number$1("源视频起始秒数。"),
			end: number$1("源视频结束秒数。"),
			layers: {
				"type": "array",
				"minItems": 1,
				"maxItems": 8,
				"items": {
					"type": "object",
					"additionalProperties": false,
					"properties": {
						"trackId": {
							"type": "string",
							"minLength": 1,
							"maxLength": 64
						},
						"text": { "type": "string" },
						"layout": {
							"type": "object",
							"additionalProperties": false,
							"properties": {
								"x": {
									"type": "number",
									"minimum": 0,
									"maximum": 1
								},
								"y": {
									"type": "number",
									"minimum": 0,
									"maximum": 1
								},
								"fontSizePx": {
									"type": "number",
									"minimum": 1,
									"maximum": 4096
								},
								"color": {
									"type": "string",
									"pattern": "^#[0-9A-Fa-f]{6}$"
								},
								"maxLines": {
									"type": "integer",
									"minimum": 1,
									"maximum": 8
								},
								"maxCharsPerLine": {
									"type": "integer",
									"minimum": 1,
									"maximum": 120
								},
								"lineSpacingPx": {
									"type": "number",
									"minimum": 0,
									"maximum": 1024
								},
								"align": {
									"type": "string",
									"enum": [
										"left",
										"center",
										"right"
									]
								}
							},
							"required": []
						}
					},
					"required": [
						"trackId",
						"text",
						"layout"
					]
				}
			}
		}, [
			"text",
			"start",
			"end"
		]),
		description: "已有明确时序的字幕；每层可见文字同样适用句尾中英文句号、逗号、问号去除规则，保原时间、顺序和布局，不冒充语音识别。"
	},
	transcriptRefs: {
		type: "array",
		items: sourceFile,
		description: "本机可读取的字幕/转写源文件及实际哈希，可在当前工作目录外。"
	},
	wav: {
		...sourceFile,
		description: "原视频完整首音轨的分析 WAV 及实际哈希；字幕未提供转写与 WAV 时先执行真实本地识别。"
	}
});
const stroke = object$3({
	enabled: boolean$1,
	color: text$3("描边颜色，#RRGGBB。"),
	widthPx: number$1("描边宽度，0～128 像素。")
});
const canvas = object$3({
	width: integer("宽度 160～4096 像素；总像素数不超过 16777216。"),
	height: integer("高度 120～4096 像素。")
});
const fontId = text$3("read.fonts 返回的可用字体 ID；1～256 字符，不使用文件路径。");
const fontSizePx = number$1("字号，1～4096 像素，按该样式参考画布定义。");
const align = choice$2("left", "center", "right");
const lineSpacingPx = number$1("行距，0～1024 像素。");
const coverTextProperties = {
	fontId,
	sizeMode: choice$2("classic-fit", "manual"),
	fontSizePx,
	color: text$3("文字颜色，#RRGGBB。"),
	stroke,
	align,
	x: fraction$1,
	y: fraction$1,
	maxLines: integer("最多 1～8 行。"),
	lineSpacingPx
};
const patch = object$3({
	fontId,
	enabled: boolean$1,
	referenceCanvas: canvas,
	fontSizePx,
	color: { oneOf: [text$3("字幕颜色，#RRGGBB。"), object$3({ mode: choice$2("original") }, ["mode"], "本版本仅支持 original（原色）；auto/custom 会被拒绝（EDIT_COLOR_ORIGINAL_ONLY），须先告知用户")] },
	stroke,
	x: fraction$1,
	y: fraction$1,
	align,
	maxLines: {
		type: "integer",
		minimum: 1,
		maximum: 8,
		description: "字幕最多1～8行，仍按实际画布适配，不删除文字。"
	},
	maxCharsPerLine: integer("字幕每行最多 1～120 字符。"),
	lineSpacingPx,
	safeLeft: number$1("字幕左安全边距比例，0～1；与 safeRight 之和必须 < 1。"),
	safeRight: number$1("字幕右安全边距比例，0～1；与 safeLeft 之和必须 < 1。"),
	overflow: {
		...choice$2("warn", "wrap", "fit-font"),
		description: "在封面样式中选择平台和方向，进入高级 → 文字溢出 → 适配字号。该下拉选项在可读下限内调整字号。修改草稿用 patch.overflow，保存默认使用原保存操作。字幕也支持这三个选项。"
	},
	canvas,
	background: object$3({
		fit: choice$2("cover", "contain"),
		cropPolicy: choice$2("classic", "full-source"),
		zoom: number$1("缩放 0.01～8。"),
		focusX: fraction$1,
		focusY: fraction$1,
		autoBrightness: boolean$1,
		brightness: number$1("亮度 0～4。"),
		gradient: object$3({
			enabled: boolean$1,
			start: fraction$1,
			strength: number$1("渐变强度 0～255。")
		})
	}),
	title: object$3(coverTextProperties),
	subtitle: object$3({
		...coverTextProperties,
		enabled: boolean$1,
		positionMode: choice$2("after-title", "absolute"),
		gapEm: number$1("与主标题间距，0～10 em。")
	}),
	titleAnchor: choice$2("classic-reference", "visible-center"),
	textMaxWidth: number$1("封面文字最大宽度比例，0.01～1。"),
	safeInset: number$1("封面安全区内缩比例，0～0.49。"),
	speed: {
		type: "number",
		minimum: .25,
		maximum: 4,
		description: "整段保留内容播放速度，0.25到4，1为原速；原声保音高，背景音乐保持原速，选段和输入字幕仍使用原素材时间。"
	},
	outputEncoding: object$3({
		codec: choice$2("h264", "hevc", "source-copy"),
		bitDepth: {
			type: "integer",
			enum: [8, 10]
		},
		videoBitrateBps: {
			type: "integer",
			minimum: 1e5,
			maximum: 2e8
		},
		maxFileBytes: {
			type: "integer",
			minimum: 1,
			maximum: 9007199254740991
		},
		audioCodec: {
			type: "string",
			enum: ["aac", "source-pcm"],
			description: "默认AAC；source-pcm导出MOV，保留源解码音频采样率、声道和PCM精度，文件较大；预览另用AAC。音量、混音、响度、变速仍按设置生效；不是原压缩包复制或视频无损剪切。"
		}
	}, ["codec"]),
	selection: object$3({
		mode: choice$2("keep", "remove"),
		ranges: {
			type: "array",
			minItems: 1,
			maxItems: 1e4,
			items: object$3({
				startSeconds: number$1("原素材起点秒数"),
				endSeconds: number$1("原素材终点秒数")
			}, ["startSeconds", "endSeconds"])
		}
	}, ["mode", "ranges"]),
	crop: object$3({
		x: number$1("画面左侧比例0～1"),
		y: number$1("画面顶部比例0～1"),
		width: number$1("保留宽度比例，大于0且不超出画面"),
		height: number$1("保留高度比例，大于0且不超出画面")
	}, [
		"x",
		"y",
		"width",
		"height"
	]),
	outputSize: object$3({
		width: number$1("输出尺寸边界宽度，160～4096偶数像素"),
		height: number$1("输出尺寸边界高度，120～4096偶数像素；保持比例适配，不裁切。")
	}, ["width", "height"]),
	outputAspectRatio: {
		enum: [
			"4:3",
			"9:16",
			null
		],
		description: "成片画幅；传 null 恢复跟随素材。"
	},
	pace: choice$2("soothing", "natural", "tight"),
	pause: choice$2("preserve", "moderate", "tight"),
	targetDuration: object$3({
		mode: choice$2("smart", "range"),
		minSeconds: number$1("范围最短秒数"),
		maxSeconds: number$1("范围最长秒数")
	}, ["mode"]),
	audio: object$3({
		originalEnabled: boolean$1,
		originalVolume: number$1("原声音量 0～2"),
		loudness: object$3({
			enabled: boolean$1,
			integratedLufs: number$1("目标综合响度 -70～-5 LUFS；由引擎校验范围。"),
			truePeakDbtp: number$1("目标真峰值 -9～0 dBTP；由引擎校验范围。"),
			lra: number$1("响度范围 1～50 LU；由引擎校验范围。")
		}),
		music: { oneOf: [object$3({ mode: {
			type: "string",
			const: "none"
		} }, ["mode"]), object$3({
			mode: {
				type: "string",
				const: "selected"
			},
			sourceId: text$3("UI 已授权的音乐 sourceId"),
			volume: number$1("音乐音量 0～2")
		}, [
			"mode",
			"sourceId",
			"volume"
		])] }
	}),
	provider: { oneOf: [{ type: "null" }, object$3({
		configId: text$3("配置 ID"),
		revision: text$3("配置版本"),
		model: text$3("模型 ID"),
		endpointId: { oneOf: [text$3("端点 ID"), { type: "null" }] }
	}, [
		"configId",
		"revision",
		"model"
	])] },
	ratio: text$3("inspectPlan 返回的真实支持比例"),
	resolution: text$3("inspectPlan 返回的真实支持分辨率"),
	duration: { oneOf: [object$3({ mode: {
		type: "string",
		const: "auto"
	} }, ["mode"]), object$3({
		mode: {
			type: "string",
			const: "fixed"
		},
		seconds: number$1("时长秒数")
	}, ["mode", "seconds"])] },
	presentation: object$3({
		modelSubtitles: boolean$1,
		titleCards: boolean$1,
		localSubtitles: boolean$1,
		localCover: boolean$1
	}),
	taskType: choice$2("auto", "reference", "edit", "extend"),
	watermark: boolean$1,
	returnLastFrame: boolean$1,
	generateAudio: boolean$1,
	count: {
		type: "integer",
		minimum: 1,
		maximum: 8,
		description: "Flash 可选 1–8 条；其他模型 1 条。"
	},
	format: choice$2("mp4", "mov"),
	roles: {
		type: "array",
		items: object$3({
			roleId: text$3("真实角色 ID"),
			roleRevision: text$3("角色目录 revision")
		}, ["roleId", "roleRevision"])
	},
	references: {
		type: "array",
		items: object$3({
			sourceId: text$3("已授权素材 ID"),
			kind: choice$2("image", "video", "audio"),
			role: choice$2("first_frame", "last_frame", "reference_image", "reference_video", "reference_audio")
		}, ["sourceId", "kind"])
	},
	shots: {
		type: "array",
		items: object$3({
			id: text$3("稳定镜头 ID"),
			roleId: { oneOf: [text$3("角色 ID"), { type: "null" }] },
			voice: choice$2("video", "doubao", "none"),
			text: text$3("台词"),
			durationSeconds: { oneOf: [number$1("秒数"), { type: "null" }] },
			referenceSourceIds: {
				type: "array",
				items: text$3("已授权素材 ID")
			}
		}, [
			"id",
			"roleId",
			"voice",
			"text",
			"durationSeconds",
			"referenceSourceIds"
		])
	}
}, [], "只传要改的字段，嵌套字段也可局部更新。字幕草稿用 fontId/enabled/referenceCanvas/fontSizePx/color/stroke/x/y/align/maxLines/maxCharsPerLine/lineSpacingPx/safeLeft/safeRight/overflow；封面草稿用 canvas/background/title/subtitle/titleAnchor/textMaxWidth/safeInset/overflow。不能混用另一模块字段；引擎按草稿 target 严格校验字段、数值范围与布局。");
const previewId = text$3("当用户指“这个预览”时，传当前草稿、当前版本对应的 previewId；过期预览会被拒绝。");
/** One action branch, with its actual engine-required fields. */
function action(name, description, properties, required) {
	return object$3({
		action: {
			type: "string",
			const: name
		},
		...["read", "readIdentity"].includes(name) ? {} : { ownerEpoch },
		...["read", "readIdentity"].includes(name) ? { traceId: {
			type: "string",
			pattern: "^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$"
		} } : {},
		...properties
	}, [
		"action",
		...["read", "readIdentity"].includes(name) ? [] : ["ownerEpoch"],
		...required
	], description);
}
/** Non-render model actions; bindSource and bindContext remain UI-only RPCs. */
const videoSettingsParameters = object$3({ request: { oneOf: [
	action("readIdentity", "仅核验当前会员身份，不读取草稿、字体、媒体或供应商。", {}, []),
	action("read", "先读取当前会话草稿、版本、ownerEpoch、defaultsRevision、当前任务、字体、平台与样片。", {
		projection: choice$2("metadata", "fonts", "capabilities", "generation", "preparations"),
		draftId: text$3("可选：读取已知草稿；省略则读当前会话绑定草稿。"),
		includePersistenceBinding: {
			type: "boolean",
			const: true,
			description: "仅设置 UI 可读取；模型工具不可使用。"
		},
		sessionId: text$3("模型调用始终使用执行会话；省略此字段即可，不能用它切换会话。")
	}, []),
	action("bindAudioSource", "将本机音频及实际哈希绑定到当前执行会话，返回本次配乐所用 sourceId。source 与 UI 上传 receiptId 恰好一种；模型只用 source。", {
		sessionId: text$3("当前执行会话 ID"),
		source: sourceFile,
		receiptId: text$3("仅 UI 上传回执")
	}, ["sessionId"]),
	action("ensureTask", "正式本地制作前，若 read.currentTask 为空，创建并保存当前会话任务及创建时默认设置；已有任务则复用。使用返回的 currentTask，不自行填写任务 ID。此操作不识别、不渲染、不创建作品卡。", {}, []),
	action("openDraft", "打开所选字幕/封面草稿并绑定当前会话。scope 只表示编辑意图；持久应用仍须 applyTask 或 saveDefault。", {
		target,
		scope: choice$2("preview", "task", "defaults"),
		task,
		contextSessionId: text$3("模型调用始终绑定执行会话，省略此 UI 上下文字段即可。")
	}, ["target"]),
	action("patchDraft", "局部修改非封面草稿，返回递增版本及具体 changes；之后使用新 ref。封面字号、位置、间距、描边等样式只能在设置界面修改。", {
		ref: draftRef,
		patch
	}, ["ref", "patch"]),
	action("resetDraft", "只将所选非封面草稿目标恢复经典默认，返回新版本；封面样式重置仅设置界面可用。不会自动改已保存默认或成品。", { ref: draftRef }, ["ref"]),
	action("copyStyle", "将当前非封面草稿样式复制为 1～10 个同模块目标草稿，保留各目标画布并缩放像素参数；不会自动保存或应用。", {
		ref: draftRef,
		targets: {
			type: "array",
			items: target,
			description: "1～10 个目标；字幕不能复制到封面，封面不能复制到字幕。"
		}
	}, ["ref", "targets"]),
	action("preview", "用当前草稿真实预览，返回 previewId 和产物。无任务也能预览；省略 source 时使用对应内置样片。", {
		ref: draftRef,
		content,
		source,
		clip: object$3({
			startSeconds: number$1("开始秒数"),
			endSeconds: number$1("结束秒数")
		}, ["startSeconds", "endSeconds"])
	}, ["ref", "content"]),
	action("inspectPlan", "只读检查生成方案的填写、本地可执行性和已有验证证据；分镜说明预览不是生成视频，不发模型请求。", {
		ref: draftRef,
		sessionId: text$3("仅 UI 会话上下文")
	}, ["ref"]),
	action("saveDefault", "封面默认仅设置界面可保存。其他目标仅用户明确“以后默认/长期保存”时保存所选草稿到会员默认；不会回改本次任务覆盖或旧成品。无需重复确认用户已明确的保存意图。", {
		ref: draftRef,
		expectedRevision: text$3("原草稿 draft.baseRevision；六比例按目标保护。冲突后保留草稿，不用新 read 的摘要覆盖旧基线。"),
		previewId
	}, ["ref", "expectedRevision"]),
	action("applyTask", "封面样式仅设置界面可应用；其他目标仅应用到指定本次任务覆盖，不改以后默认，也不修改已经冻结的旧成品；之后用 render 生成新版本。", {
		ref: draftRef,
		task,
		previewId
	}, ["ref", "task"]),
	action("prepareSelectionFrames", "在原任务、原准备attempt的已核ingest上取得有限候选帧；不要求ASR成功或存在转写，不重转写、不编码作品。原readPreparation保持只读；未核来源/未结算写入/原提交UNKNOWN不允许绕过。", {
		task,
		operationId: text$3("原准备operationId"),
		expectedAttemptId: text$3("原准备当前attemptId；不以转写成功为前提"),
		timestamps: {
			"type": "array",
			"minItems": 1,
			"maxItems": 6,
			"items": {
				"type": "number",
				"minimum": 0
			},
			"description": "严格递增的当前准备工作源时钟秒数；Host按已核ingest.clock核对有限数与真实duration并返回实测帧。每attempt最多6个不同帧，重复查询复用；不能当原文件或成片秒数。"
		}
	}, [
		"task",
		"operationId",
		"expectedAttemptId",
		"timestamps"
	]),
	action("readPreparation", "只读查询原制作操作的识别状态；重启后先查询，不自动识别或渲染。", {
		task,
		operationId: text$3("原制作 operationId"),
		selectionOffset: {
			...integer("选段转写的分页起点；仅返回已完成识别，不重复识别。"),
			minimum: 0,
			maximum: 2e4
		}
	}, ["task", "operationId"]),
	action("retryPreparation", "仅用户明确要求且 readPreparation.canRetry=true 时继续原任务；recovery.action=reprocessRaw 仅重处理原 raw，不重复抽音或识别；retryInference 才重新识别。沿用原设置并关联新 attempt；UNKNOWN 不可重试。", {
		task,
		operationId: text$3("原制作 operationId"),
		expectedAttemptId: text$3("readPreparation 返回的原失败 attemptId")
	}, [
		"task",
		"operationId",
		"expectedAttemptId"
	]),
	action("cancelPreparation", "取消原制作识别，保留原始产物和记录。", {
		task,
		operationId: text$3("原制作 operationId"),
		expectedAttemptId: text$3("readPreparation 返回的当前 attemptId")
	}, [
		"task",
		"operationId",
		"expectedAttemptId"
	]),
	action("artifact", "读取既有预览中的指定产物，供当前预览展示；路径必须来自该 previewId 返回的产物。", {
		previewId: text$3("preview 返回的预览 ID。"),
		artifactPath: text$3("该预览返回的产物相对路径，原样传回。")
	}, ["previewId", "artifactPath"])
] } }, ["request"]);
/** Separate render tool keeps production intent explicit. */
const videoSettingsRenderParameters = object$3({ request: action("render", "按会员默认、任务覆盖和本次 draftRefs 冻结完整设置，执行本地渲染并交付新版本。纯封面仅表示本地图片产物；不发布、不调用付费生成。", {
	task,
	operationId: text$3("同一次明确制作的稳定操作 ID；重试必须沿用。省略时 Host 使用真实 tool call ID。"),
	recoveryOnly: {
		type: "boolean",
		const: true,
		description: "仅核验并恢复已有原操作的成品提交；无原预留即拒绝，不新建版本、不启动渲染。"
	},
	sourceCopy: {
		type: "boolean",
		const: true,
		description: "仅为现有视频写出发布文案，保留完整原画面和音频。只允许单一 editing 目标和 content.platformCopy，不混用草稿、选段、字幕、合成或重做。"
	},
	continuation: object$3({
		expectedRevision: {
			type: "integer",
			minimum: 2
		},
		originalInputDigest: {
			type: "string",
			pattern: "^[a-f0-9]{64}$"
		},
		inputRevision: {
			type: "string",
			pattern: "^[a-f0-9]{64}$"
		},
		successorInputDigest: {
			type: "string",
			pattern: "^[a-f0-9]{64}$"
		}
	}, [
		"expectedRevision",
		"originalInputDigest",
		"inputRevision",
		"successorInputDigest"
	]),
	writerContinuation: object$3({
		recordId: {
			type: "string",
			pattern: "^[a-f0-9]{64}$"
		},
		preparedSha256: {
			type: "string",
			pattern: "^[a-f0-9]{64}$"
		}
	}, ["recordId", "preparedSha256"]),
	draftRefs: {
		type: "array",
		items: draftRef,
		description: "可选：本次使用的当前版本草稿引用；不会因此保存为以后默认。"
	},
	targets: {
		type: "array",
		items: target,
		description: "1～10 个明确的字幕或平台/方向封面目标；不要求与原三平台集合一致。"
	},
	content: {
		...content,
		properties: {
			...content.properties,
			platformCopy: renderPlatformCopy
		}
	},
	source,
	clip: object$3({
		startSeconds: number$1("截取开始秒数"),
		endSeconds: number$1("截取结束秒数")
	}, ["startSeconds", "endSeconds"]),
	sourcePlan: object$3({
		mode: {
			type: "string",
			enum: ["concat", "broll"]
		},
		clips: {
			type: "array",
			minItems: 1,
			maxItems: 128,
			items: object$3({
				source: sourceFile,
				startSeconds: number$1("片段原素材起点秒数"),
				endSeconds: number$1("片段原素材终点秒数"),
				atSeconds: number$1("B-roll替换主素材画面的起点秒数"),
				sourceTracks: object$3({
					video: integer("视频轨序号"),
					audio: integer("音轨序号")
				}, [])
			}, [
				"source",
				"startSeconds",
				"endSeconds"
			])
		}
	}, ["mode", "clips"]),
	sourceTracks: {
		...object$3({
			video: {
				...integer("从1开始的主视频轨序号"),
				minimum: 1,
				maximum: 1024
			},
			audio: {
				...integer("从1开始的音轨序号"),
				minimum: 1,
				maximum: 1024
			}
		}, []),
		minProperties: 1
	},
	selectionGoal: {
		...text$3("按内容选段的用户目标；先返回带时间的转写，主模型选段后传selectionPlan续接原操作。"),
		minLength: 1,
		maxLength: 4096
	},
	dialogueReview: {
		type: "boolean",
		const: true,
		description: "首轮字幕先完成真实ASR、已确认纠错和语义分句；续接必须提供完整dialogue计划。"
	},
	selectionPlan: { "oneOf": [{
		"type": "object",
		"additionalProperties": false,
		"properties": {
			"attemptId": {
				"type": "string",
				"minLength": 1,
				"maxLength": 64
			},
			"transcriptSha256": {
				"type": "string",
				"pattern": "^[a-f0-9]{64}$"
			},
			"ranges": {
				"type": "array",
				"minItems": 1,
				"maxItems": 1e3,
				"items": {
					"type": "object",
					"additionalProperties": false,
					"properties": {
						"startSeconds": {
							"type": "number",
							"minimum": 0
						},
						"endSeconds": {
							"type": "number",
							"exclusiveMinimum": 0
						}
					},
					"required": ["startSeconds", "endSeconds"]
				}
			},
			"reason": {
				"type": "string",
				"minLength": 1,
				"maxLength": 4096
			},
			"dialogue": {
				"type": "object",
				"additionalProperties": false,
				"properties": {
					"task": {
						"type": "object",
						"additionalProperties": false,
						"properties": {
							"sessionId": {
								"type": "string",
								"minLength": 1,
								"maxLength": 512
							},
							"taskId": {
								"type": "string",
								"minLength": 1,
								"maxLength": 512
							}
						},
						"required": ["sessionId", "taskId"]
					},
					"operationId": {
						"type": "string",
						"minLength": 1,
						"maxLength": 512
					},
					"sourceSha256": {
						"type": "string",
						"pattern": "^[a-f0-9]{64}$"
					},
					"wavSha256": {
						"type": "string",
						"pattern": "^[a-f0-9]{64}$"
					},
					"coordinateSystem": {
						"type": "string",
						"const": "SOURCE_WAV_ABSOLUTE_SECONDS"
					},
					"coverage": {
						"type": "string",
						"enum": ["all-words", "selected-ranges"],
						"description": "缺省校对全文；selected-ranges仅覆盖本计划ranges内完整保留的词，不能穿词或校对被删除的词。"
					},
					"corrections": {
						"type": "array",
						"maxItems": 1e3,
						"items": {
							"type": "object",
							"additionalProperties": false,
							"properties": {
								"wordIndex": {
									"type": "integer",
									"minimum": 0,
									"maximum": 19999
								},
								"originalText": {
									"type": "string",
									"minLength": 1,
									"maxLength": 4096
								},
								"text": {
									"type": "string",
									"minLength": 1,
									"maxLength": 120
								},
								"evidence": {
									"type": "object",
									"additionalProperties": false,
									"properties": {
										"kind": {
											"type": "string",
											"enum": [
												"AUDIO_REVIEW",
												"USER_CONFIRMED",
												"CONTEXT_ONLY"
											]
										},
										"note": {
											"type": "string",
											"minLength": 1,
											"maxLength": 1024
										},
										"context": {
											"type": "string",
											"enum": [
												"COMMON_WORD",
												"PROTECTED_ENTITY",
												"AMOUNT",
												"UNCERTAIN"
											],
											"description": "CONTEXT_ONLY 必须标注语义类型；仅 COMMON_WORD 可在词长、改字数、否定词、数字和最多1000项守卫内应用。人名地名品牌专名标 PROTECTED_ENTITY，金额标 AMOUNT，不确定标 UNCERTAIN。不得宣称已听音或用户确认。"
										}
									},
									"required": ["kind", "note"]
								}
							},
							"required": [
								"wordIndex",
								"originalText",
								"text",
								"evidence"
							]
						}
					},
					"sentences": {
						"type": "array",
						"minItems": 1,
						"maxItems": 2e4,
						"items": {
							"type": "object",
							"additionalProperties": false,
							"properties": {
								"firstWordIndex": {
									"type": "integer",
									"minimum": 0,
									"maximum": 19999
								},
								"lastWordIndex": {
									"type": "integer",
									"minimum": 0,
									"maximum": 19999
								}
							},
							"required": ["firstWordIndex", "lastWordIndex"]
						}
					}
				},
				"required": [
					"task",
					"operationId",
					"sourceSha256",
					"wavSha256",
					"coordinateSystem",
					"corrections",
					"sentences"
				]
			},
			"cover": {
				"type": "object",
				"additionalProperties": false,
				"properties": {
					"title": {
						"type": "string",
						"minLength": 1,
						"maxLength": 4096,
						"description": "根据本次最终保留内容提炼的主标题；原明确文案含义优先；默认仅去掉句尾中英文句号、逗号、问号，保留句中标点及百分号、小数、单位和其他符号，原用户明确要求使用或保留除外。"
					},
					"subtitle": {
						"type": "string",
						"minLength": 1,
						"maxLength": 4096,
						"description": "根据本次保留内容提炼不超过10个字的副标题（含标点、空格和换行）；是否需要由原预设决定；默认仅去掉句尾中英文句号、逗号、问号，保留句中标点及百分号、小数、单位和其他符号，原用户明确要求使用或保留除外。"
					},
					"frame": {
						"type": "object",
						"additionalProperties": false,
						"properties": {
							"operationId": {
								"type": "string",
								"minLength": 1,
								"maxLength": 512
							},
							"attemptId": {
								"type": "string",
								"minLength": 1,
								"maxLength": 64
							},
							"frameId": {
								"type": "string",
								"pattern": "^[a-f0-9]{64}$"
							}
						},
						"required": [
							"operationId",
							"attemptId",
							"frameId"
						],
						"description": "引用原准备同源帧；Host核实际read_image、父结果和选择请求中仍保留的图片。路径、SHA、时间、附件ID或JSON不能自证呈现。"
					}
				},
				"description": "素材准备后才补入的封面内容；只允许文案与已呈现帧引用，不允许改样式、source、targets、时长或请求身份。"
			}
		},
		"required": [
			"attemptId",
			"transcriptSha256",
			"ranges",
			"reason"
		]
	}, {
		"type": "object",
		"additionalProperties": false,
		"properties": {
			"basis": {
				"type": "string",
				"const": "VISUAL_FRAMES"
			},
			"attemptId": {
				"type": "string",
				"minLength": 1,
				"maxLength": 64
			},
			"ranges": {
				"type": "array",
				"minItems": 1,
				"maxItems": 1e3,
				"items": {
					"type": "object",
					"additionalProperties": false,
					"properties": {
						"startSeconds": {
							"type": "number",
							"minimum": 0
						},
						"endSeconds": {
							"type": "number",
							"exclusiveMinimum": 0
						}
					},
					"required": ["startSeconds", "endSeconds"]
				}
			},
			"reason": {
				"type": "string",
				"minLength": 1,
				"maxLength": 4096
			},
			"cover": {
				"type": "object",
				"additionalProperties": false,
				"properties": {
					"title": {
						"type": "string",
						"minLength": 1,
						"maxLength": 4096,
						"description": "根据本次最终保留内容提炼的主标题；原明确文案含义优先；默认仅去掉句尾中英文句号、逗号、问号，保留句中标点及百分号、小数、单位和其他符号，原用户明确要求使用或保留除外。"
					},
					"subtitle": {
						"type": "string",
						"minLength": 1,
						"maxLength": 4096,
						"description": "根据本次保留内容提炼不超过10个字的副标题（含标点、空格和换行）；是否需要由原预设决定；默认仅去掉句尾中英文句号、逗号、问号，保留句中标点及百分号、小数、单位和其他符号，原用户明确要求使用或保留除外。"
					},
					"frame": {
						"type": "object",
						"additionalProperties": false,
						"properties": {
							"operationId": {
								"type": "string",
								"minLength": 1,
								"maxLength": 512
							},
							"attemptId": {
								"type": "string",
								"minLength": 1,
								"maxLength": 64
							},
							"frameId": {
								"type": "string",
								"pattern": "^[a-f0-9]{64}$"
							}
						},
						"required": [
							"operationId",
							"attemptId",
							"frameId"
						],
						"description": "引用原准备同源帧；Host核实际read_image、父结果和选择请求中仍保留的图片。路径、SHA、时间、附件ID或JSON不能自证呈现。"
					}
				},
				"description": "素材准备后才补入的封面内容；只允许文案与已呈现帧引用，不允许改样式、source、targets、时长或请求身份。"
			},
			"evidenceFrames": {
				"type": "array",
				"minItems": 1,
				"maxItems": 6,
				"uniqueItems": true,
				"items": {
					"type": "object",
					"additionalProperties": false,
					"properties": {
						"operationId": {
							"type": "string",
							"minLength": 1,
							"maxLength": 512
						},
						"attemptId": {
							"type": "string",
							"minLength": 1,
							"maxLength": 64
						},
						"frameId": {
							"type": "string",
							"pattern": "^[a-f0-9]{64}$"
						}
					},
					"required": [
						"operationId",
						"attemptId",
						"frameId"
					],
					"description": "引用原准备同源帧；Host核实际read_image、父结果和选择请求中仍保留的图片。路径、SHA、时间、附件ID或JSON不能自证呈现。"
				},
				"description": "原准备实际已呈现且属于保留范围的帧；Host核源、工作时钟、attempt和真实图片交付。不能凭模型字段自行声明已看图。"
			}
		},
		"required": [
			"basis",
			"attemptId",
			"ranges",
			"reason",
			"evidenceFrames"
		],
		"description": "无可用非空转写时的视觉证据计划；不宣称ASR成功，不豁免字幕、对白或原提交恢复要求。"
	}] },
	asrLanguage: {
		...text$3("本地识别语言：auto或zh/en/ja等语言代码；省略自动识别。"),
		pattern: "^(auto|[a-z]{2,3})$"
	},
	outputDirectory: text$3("用户明确指定的本机可写目录，使用规范绝对路径，可在工作目录外；Host 在其中创建新的 run 子目录，不覆盖原文件。省略时使用当前会话 media-output。"),
	redoOfVersion: integer("重做时填写同一任务已存在的版本号；输出递增的新版本并保留旧文件，不覆盖原成品。")
}, [
	"task",
	"targets",
	"content",
	"source"
]) }, ["request"]);
/** Card reads expose only session-granted works; UI owns grant mutations. */
for (const plan of videoSettingsRenderParameters.properties.request.properties.selectionPlan.oneOf) plan.properties.platformCopy = renderPlatformCopy;
const speechSelection = videoSettingsRenderParameters.properties.request.properties.selectionPlan.oneOf[0].properties;
speechSelection.dialogue.properties.contextProposalCount = {
	type: "integer",
	minimum: 0,
	maximum: 1e3,
	description: "原上下文建议数量；后继修订仅保留该计数，不减少计数来启用原未采用的建议。"
};
videoSettingsRenderParameters.properties.request.properties.selectionSources = {
	type: "array",
	minItems: 1,
	maxItems: 128,
	items: object$3({
		operationId: text$3("原素材准备 operationId"),
		attemptId: speechSelection.attemptId,
		transcriptSha256: speechSelection.transcriptSha256,
		ranges: speechSelection.ranges,
		dialogue: speechSelection.dialogue
	}, [
		"operationId",
		"attemptId",
		"transcriptSha256",
		"ranges"
	])
};
const videoCardsParameters = object$3({ request: { oneOf: [
	action("list", "分页列出当前会话已授权作品。", {
		sort: choice$2("newest", "oldest"),
		query: text$3("标题或显示编号"),
		status: text$3("真实状态"),
		from: text$3("起始时间"),
		to: text$3("截止时间"),
		cursor: text$3("上页 nextCursor，原样传回"),
		limit: integer("1～100，默认 30")
	}, []),
	action("detail", "读取同一作品的指定版本，省略 version 读取当前版本。", {
		projection: choice$2("basic", "readiness", "progress", "proofreading", "publishing"),
		proofreadOffset: {
			type: "integer",
			minimum: 0
		},
		proofreadLimit: {
			type: "integer",
			minimum: 1,
			maximum: 200
		},
		workId: text$3("真实 workId"),
		version: integer("版本号")
	}, ["workId"]),
	action("files", "为指定版本取得当前授权下的文件链接；退出或撤销后失效。", {
		workId: text$3("真实 workId"),
		version: integer("版本号")
	}, ["workId", "version"]),
	action("resumeGeneration", "仅查询原供应商任务并续接已有结果，不重建生成、不换配置、不再次提交。", {
		workId: text$3("已授权真实 workId"),
		version: integer("原任务版本")
	}, ["workId", "version"]),
	action("readPublication", "只读核验原发布意图及原平台账号结果，不上传不提交。", {
		workId: text$3("已授权真实 workId"),
		version: integer("原发布版本"),
		platform: text$3("该版本原平台"),
		account: text$3("该版本原账号")
	}, [
		"workId",
		"version",
		"platform",
		"account"
	]),
	action("reviseSubtitle", "按该版本干净母版和原转写只改指定字幕，产生新版本；不调用视频模型、不发布。", {
		workId: text$3("已授权真实 workId"),
		version: integer("待改版本"),
		operationId: text$3("同一次返修稳定 ID，省略用真实工具 callId"),
		outputDirectory: text$3("本次返修输出的规范绝对父目录；Host 新建 run，省略时使用会话 media-output。"),
		coverTitles: object$3({
			title: text$3("本次制作的封面主标题"),
			subtitle: text$3("本次制作的封面副标题，最多10个字，含标点、空格和换行")
		}, []),
		draftRefs: {
			type: "array",
			maxItems: 1,
			items: draftRef
		},
		replacements: {
			type: "array",
			items: object$3({
				wordIndex: integer("当前校对时间轴首词序号"),
				endWordIndex: integer("整句编辑的末词序号（含）；同一请求的各句按顺序且不重叠。逐词修正时省略。"),
				text: text$3("替换文字；整句编辑允许空字符串以删除该行字幕")
			}, ["wordIndex", "text"])
		}
	}, [
		"workId",
		"version",
		"replacements"
	]),
	action("repair", "用原版本已授权素材重新进行本地制作，保留旧版。可选择已授权草稿及本地制作目标。", {
		workId: text$3("已授权真实 workId"),
		version: integer("待重做版本"),
		operationId: text$3("同一次返修稳定 ID，省略用真实工具 callId"),
		outputDirectory: text$3("本次返修输出的规范绝对父目录；Host 新建 run，省略时使用会话 media-output。"),
		draftRefs: {
			type: "array",
			items: draftRef
		},
		targets: {
			type: "array",
			items: target
		},
		coverRevision: object$3({
			title: text$3("新的封面主标题；非空，最多4096个Unicode字符，仅允许LF换行；新提供的可见文案默认仅去掉句尾中英文句号、逗号、问号，保留句中标点及百分号、小数、单位和其他符号，原用户明确要求保留除外；省略保留原冻结文案"),
			subtitle: text$3("新的封面副标题；非空，最多10个Unicode字符（含标点、空格和换行），仅允许LF换行；新提供的可见文案默认仅去掉句尾中英文句号、逗号、问号，保留句中标点及百分号、小数、单位和其他符号，原用户明确要求保留除外；省略保留原冻结文案"),
			frameSeconds: {
				...number$1("已有成片中的选帧秒数；0有效；省略时沿用并映射原选帧，不把原素材秒数直接用于成片"),
				minimum: 0
			},
			platformCopy: {
				...platformCopy,
				description: "只替换原版本已有平台的完整文案项；未提供的平台、封面文案、选帧和样式保持原值。" + platformCopy.description
			}
		}, [])
	}, ["workId", "version"])
] } }, ["request"]);
/** Internal UI request variants share the same field schemas; these are not model tool grants. */
const videoSettingsUiParameters = [
	action("readGenerationConcurrency", "UI 读取当前会员生成并发设置", {}, []),
	action("saveGenerationConcurrency", "UI 保存生成并发偏好；按当前服务能力与实际资源调度", {
		expectedRevision: text$3("最近读取的并发设置 revision"),
		maxConcurrent: {
			type: "integer",
			minimum: 1,
			maximum: 32
		}
	}, ["expectedRevision", "maxConcurrent"]),
	action("bindSource", "UI 上传回执绑定", {
		sessionId: text$3("会话 ID"),
		receiptId: text$3("上传回执"),
		frameSeconds
	}, ["sessionId", "receiptId"]),
	action("bindContext", "UI 草稿上下文", {
		sessionId: text$3("会话 ID"),
		ref: { oneOf: [draftRef, { type: "null" }] }
	}, ["sessionId", "ref"])
];
const requestExamples = {
	readGenerationConcurrency: {
		action: "readGenerationConcurrency",
		ownerEpoch: "<read.ownerEpoch>"
	},
	saveGenerationConcurrency: {
		action: "saveGenerationConcurrency",
		ownerEpoch: "<read.ownerEpoch>",
		expectedRevision: "<generationConcurrency.revision>",
		maxConcurrent: 1
	},
	"read": { "action": "read" },
	"ensureTask": {
		"action": "ensureTask",
		"ownerEpoch": "<read.ownerEpoch>"
	},
	"openDraft": {
		"action": "openDraft",
		"ownerEpoch": "<read.ownerEpoch>",
		"target": {
			"kind": "subtitle",
			"ratio": "9:16"
		},
		"scope": "preview"
	},
	"patchDraft": {
		"action": "patchDraft",
		"ownerEpoch": "<read.ownerEpoch>",
		"ref": {
			"draftId": "<draft.draftId>",
			"version": 1
		},
		"patch": { "fontSizePx": 90 }
	},
	"resetDraft": {
		"action": "resetDraft",
		"ownerEpoch": "<read.ownerEpoch>",
		"ref": {
			"draftId": "<draft.draftId>",
			"version": 1
		}
	},
	"copyStyle": {
		"action": "copyStyle",
		"ownerEpoch": "<read.ownerEpoch>",
		"ref": {
			"draftId": "<draft.draftId>",
			"version": 1
		},
		"targets": [{
			"kind": "subtitle",
			"ratio": "16:9"
		}]
	},
	"preview": {
		"action": "preview",
		"ownerEpoch": "<read.ownerEpoch>",
		"ref": {
			"draftId": "<draft.draftId>",
			"version": 1
		},
		"content": { "subtitleText": "汇作字幕预览" }
	},
	"inspectPlan": {
		"action": "inspectPlan",
		"ownerEpoch": "<read.ownerEpoch>",
		"ref": {
			"draftId": "<draft.draftId>",
			"version": 1
		}
	},
	"saveDefault": {
		"action": "saveDefault",
		"ownerEpoch": "<read.ownerEpoch>",
		"ref": {
			"draftId": "<draft.draftId>",
			"version": 1
		},
		"expectedRevision": "<draft.baseRevision>"
	},
	"applyTask": {
		"action": "applyTask",
		"ownerEpoch": "<read.ownerEpoch>",
		"ref": {
			"draftId": "<draft.draftId>",
			"version": 1
		},
		"task": {
			"sessionId": "<read.currentTask.sessionId>",
			"taskId": "<read.currentTask.taskId>"
		}
	},
	"readPreparation": {
		"action": "readPreparation",
		"ownerEpoch": "<read.ownerEpoch>",
		"task": {
			"sessionId": "<read.currentTask.sessionId>",
			"taskId": "<read.currentTask.taskId>"
		},
		"operationId": "<original.operationId>"
	},
	"retryPreparation": {
		"action": "retryPreparation",
		"ownerEpoch": "<read.ownerEpoch>",
		"task": {
			"sessionId": "<read.currentTask.sessionId>",
			"taskId": "<read.currentTask.taskId>"
		},
		"operationId": "<original.operationId>",
		"expectedAttemptId": "<readPreparation.attemptId>"
	},
	"cancelPreparation": {
		"action": "cancelPreparation",
		"ownerEpoch": "<read.ownerEpoch>",
		"task": {
			"sessionId": "<read.currentTask.sessionId>",
			"taskId": "<read.currentTask.taskId>"
		},
		"operationId": "<original.operationId>",
		"expectedAttemptId": "<readPreparation.attemptId>"
	},
	"artifact": {
		"action": "artifact",
		"ownerEpoch": "<read.ownerEpoch>",
		"previewId": "<preview.previewId>",
		"artifactPath": "<preview.artifacts[0].path>"
	},
	"render": {
		"action": "render",
		"ownerEpoch": "<read.ownerEpoch>",
		"task": {
			"sessionId": "<read.currentTask.sessionId>",
			"taskId": "<read.currentTask.taskId>"
		},
		"operationId": "<stable.operationId>",
		"targets": [{
			"kind": "cover",
			"platform": "douyin",
			"orientation": "vertical"
		}],
		"content": { "title": "汇作封面" },
		"source": { "sourceId": "<bindSource.sourceId>" }
	},
	"bindSource": {
		"action": "bindSource",
		"ownerEpoch": "<read.ownerEpoch>",
		"sessionId": "<current.sessionId>",
		"receiptId": "<upload.receiptId>"
	},
	"bindAudioSource": {
		"action": "bindAudioSource",
		"ownerEpoch": "<read.ownerEpoch>",
		"sessionId": "<current.sessionId>",
		"receiptId": "<audioUpload.receiptId>"
	},
	"bindContext": {
		"action": "bindContext",
		"ownerEpoch": "<read.ownerEpoch>",
		"sessionId": "<current.sessionId>",
		"ref": null
	}
};
for (const branch of [
	...videoSettingsParameters.properties.request.oneOf,
	videoSettingsRenderParameters.properties.request,
	...videoSettingsUiParameters
]) {
	const name = branch.properties.action.const;
	branch.description = (branch.description ?? "") + " 示例（占位符必须替换为真实返回值，版本使用当前整数；示例不授予制作/重试/保存权限）：" + JSON.stringify(requestExamples[name]);
}
//#endregion
//#region lib/types/editing.js
function fail$3(field, expected = "符合所选编辑分支的字段") {
	throw Object.assign(new Error(field), {
		code: "INVALID_STYLE",
		field,
		expected
	});
}
function object$2(value, keys, field) {
	if (!value || typeof value !== "object" || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail$3(field);
	for (const key of Reflect.ownKeys(value)) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (typeof key !== "string" || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) fail$3(field);
		if (!keys.includes(key)) fail$3(/^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(key) && !/secret|token|password|credential|authorization|api_?key/iu.test(key) ? field + "." + key : field, "所选编辑分支不允许该字段");
	}
	for (const key of keys) if (!Object.hasOwn(value, key)) fail$3(field + "." + key, "所选编辑分支的必填字段");
	return value;
}
function numeric(value, min, max, field) {
	if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) fail$3(field, "有限数值，范围 " + min + ".." + max);
	return value;
}
function text$2(value, max, field, empty = false) {
	if (typeof value !== "string" || !empty && !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) fail$3(field);
	return value;
}
function choice$1(value, values, field) {
	if (typeof value !== "string" || !values.includes(value)) fail$3(field, values.join(" | "));
	return value;
}
function bool(value, field) {
	if (typeof value !== "boolean") fail$3(field, "布尔值");
	return value;
}
function list$1(value, field) {
	if (!Array.isArray(value) || value.length > 256 || Reflect.ownKeys(value).length !== value.length + 1) fail$3(field);
	for (let index = 0; index < value.length; index++) {
		const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
		if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) fail$3(field);
	}
	return value;
}
function mode(value) {
	if (!value || typeof value !== "object") return void 0;
	return Object.getOwnPropertyDescriptor(value, "mode")?.value;
}
function classicEditing() {
	return {
		pace: "natural",
		pause: "moderate",
		targetDuration: { mode: "smart" },
		color: { mode: "original" },
		audio: {
			originalEnabled: true,
			originalVolume: 1,
			music: { mode: "none" },
			loudness: {
				enabled: true,
				integratedLufs: -16,
				truePeakDbtp: -1.5,
				lra: 11
			}
		}
	};
}
function validateEditing(value) {
	const v = object$2(value, [
		"pace",
		"pause",
		"targetDuration",
		"color",
		"audio",
		...[
			"outputSize",
			"outputAspectRatio",
			"crop",
			"selection",
			"outputEncoding",
			"speed"
		].filter((key) => Object.hasOwn(value ?? {}, key))
	], "editing");
	if (Object.hasOwn(v, "outputAspectRatio")) choice$1(v.outputAspectRatio, ["4:3", "9:16"], "outputAspectRatio");
	if (v.speed !== void 0) numeric(v.speed, .25, 4, "speed");
	if (v.outputEncoding !== void 0) {
		const e = object$2(v.outputEncoding, [
			"codec",
			...Object.hasOwn(v.outputEncoding ?? {}, "bitDepth") ? ["bitDepth"] : [],
			...Object.hasOwn(v.outputEncoding ?? {}, "videoBitrateBps") ? ["videoBitrateBps"] : [],
			...Object.hasOwn(v.outputEncoding ?? {}, "maxFileBytes") ? ["maxFileBytes"] : [],
			...Object.hasOwn(v.outputEncoding ?? {}, "audioCodec") ? ["audioCodec"] : []
		], "outputEncoding");
		choice$1(e.codec, [
			"h264",
			"hevc",
			"source-copy"
		], "outputEncoding.codec");
		if (e.codec === "source-copy" && (e.bitDepth !== void 0 || e.videoBitrateBps !== void 0 || e.maxFileBytes !== void 0 || e.audioCodec !== void 0 && e.audioCodec !== "source-pcm")) fail$3("outputEncoding", "源视频复制保留原编码，不能更改位深、码率、文件上限或使用有损音频");
		if (e.audioCodec !== void 0) choice$1(e.audioCodec, ["aac", "source-pcm"], "outputEncoding.audioCodec");
		if (e.maxFileBytes !== void 0 && (!Number.isSafeInteger(e.maxFileBytes) || e.maxFileBytes < 1 || e.videoBitrateBps !== void 0)) fail$3("outputEncoding.maxFileBytes", "文件字节上限须为正整数，不能同时指定视频码率");
		if (e.bitDepth !== void 0 && (![8, 10].includes(e.bitDepth) || e.codec === "h264" && e.bitDepth !== 8)) fail$3("outputEncoding.bitDepth", "H264支持8位；HEVC支持8或10位");
		if (e.videoBitrateBps !== void 0) {
			numeric(e.videoBitrateBps, 1e5, 2e8, "outputEncoding.videoBitrateBps");
			if (!Number.isInteger(e.videoBitrateBps)) fail$3("outputEncoding.videoBitrateBps");
		}
	}
	if (v.selection !== void 0) {
		const selected = object$2(v.selection, [
			"mode",
			"ranges",
			...Object.hasOwn(v.selection ?? {}, "frameRanges") ? ["frameRanges"] : []
		], "selection");
		choice$1(selected.mode, [
			"keep",
			"remove",
			"keep-words"
		], "selection.mode");
		if (selected.frameRanges !== void 0) {
			if (!Array.isArray(selected.frameRanges) || !selected.frameRanges.length || selected.frameRanges.length > 1e4) fail$3("selection.frameRanges");
			let last = -1;
			for (const pair of selected.frameRanges) {
				if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isSafeInteger) || pair[0] < 0 || pair[1] <= pair[0] || pair[0] <= last) fail$3("selection.frameRanges");
				last = pair[1];
			}
		}
		if (!Array.isArray(selected.ranges) || !selected.ranges.length || selected.ranges.length > 1e4) fail$3("selection.ranges");
		let end = 0;
		for (const entry of selected.ranges) {
			const r = object$2(entry, ["startSeconds", "endSeconds"], "selection.range");
			numeric(r.startSeconds, end, Number.MAX_SAFE_INTEGER, "selection.startSeconds");
			numeric(r.endSeconds, r.startSeconds, Number.MAX_SAFE_INTEGER, "selection.endSeconds");
			if (r.endSeconds <= r.startSeconds) fail$3("selection.range");
			end = r.endSeconds;
		}
	}
	if (v.crop !== void 0) {
		const crop = object$2(v.crop, [
			"x",
			"y",
			"width",
			"height"
		], "crop");
		for (const key of [
			"x",
			"y",
			"width",
			"height"
		]) numeric(crop[key], 0, 1, "crop." + key);
		if (crop.width <= 0 || crop.height <= 0 || crop.x + crop.width > 1 || crop.y + crop.height > 1) fail$3("crop", "区域必须位于画面内，宽高大于0");
	}
	if (v.outputSize !== void 0) {
		const size = object$2(v.outputSize, ["width", "height"], "outputSize");
		for (const key of ["width", "height"]) {
			numeric(size[key], key === "width" ? 160 : 120, 4096, "outputSize." + key);
			if (!Number.isInteger(size[key]) || size[key] % 2) fail$3("outputSize." + key, "偶数像素尺寸");
		}
	}
	choice$1(v.pace, [
		"soothing",
		"natural",
		"tight"
	], "pace");
	choice$1(v.pause, [
		"preserve",
		"moderate",
		"tight"
	], "pause");
	const durationMode = mode(v.targetDuration);
	const duration = object$2(v.targetDuration, durationMode === "smart" ? ["mode"] : [
		"mode",
		"minSeconds",
		"maxSeconds"
	], "targetDuration");
	choice$1(duration.mode, ["smart", "range"], "targetDuration.mode");
	if (duration.mode === "range") {
		const min = numeric(duration.minSeconds, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER, "targetDuration.minSeconds");
		numeric(duration.maxSeconds, min, Number.MAX_SAFE_INTEGER, "targetDuration.maxSeconds");
	}
	const colorMode = mode(v.color);
	const color = object$2(v.color, colorMode === "custom" ? [
		"mode",
		"brightness",
		"contrast",
		"saturation"
	] : ["mode"], "color");
	choice$1(color.mode, [
		"auto",
		"original",
		"custom"
	], "color.mode");
	if (color.mode === "custom") for (const key of [
		"brightness",
		"contrast",
		"saturation"
	]) numeric(color[key], 0, 2, "color." + key);
	const hasLoudness = !!v.audio && typeof v.audio === "object" && Object.hasOwn(v.audio, "loudness");
	const audio = object$2(v.audio, [
		"originalEnabled",
		"originalVolume",
		"music",
		...hasLoudness ? ["loudness"] : []
	], "audio");
	if (hasLoudness) {
		const loudness = object$2(audio.loudness, [
			"enabled",
			"integratedLufs",
			"truePeakDbtp",
			"lra"
		], "audio.loudness");
		bool(loudness.enabled, "audio.loudness.enabled");
		numeric(loudness.integratedLufs, -70, -5, "audio.loudness.integratedLufs");
		numeric(loudness.truePeakDbtp, -9, 0, "audio.loudness.truePeakDbtp");
		numeric(loudness.lra, 1, 50, "audio.loudness.lra");
	}
	bool(audio.originalEnabled, "audio.originalEnabled");
	numeric(audio.originalVolume, 0, 2, "audio.originalVolume");
	const musicMode = mode(audio.music);
	const music = object$2(audio.music, musicMode === "none" ? ["mode"] : [
		"mode",
		"sourceId",
		"volume"
	], "audio.music");
	choice$1(music.mode, ["none", "selected"], "audio.music.mode");
	if (music.mode === "selected") {
		text$2(music.sourceId, 128, "audio.music.sourceId");
		numeric(music.volume, 0, 2, "audio.music.volume");
	}
	return structuredClone(value);
}
function classicGeneration() {
	return {
		provider: null,
		ratio: "9:16",
		resolution: "720p",
		duration: { mode: "auto" },
		generateAudio: true,
		count: 1,
		format: "mp4",
		presentation: {},
		roles: [],
		references: [],
		shots: []
	};
}
/** Field validity is independent from current capability/readiness inspection. */
function validateGeneration(value) {
	const v = object$2(value, [
		"provider",
		"ratio",
		"resolution",
		"duration",
		"generateAudio",
		"count",
		"format",
		"roles",
		"references",
		"shots",
		...[
			"presentation",
			"taskType",
			"watermark",
			"returnLastFrame"
		].filter((key) => Object.hasOwn(value ?? {}, key))
	], "generation");
	if (v.provider !== null) {
		const p = object$2(v.provider, [
			"configId",
			"revision",
			"model",
			...v.provider && typeof v.provider === "object" && Object.hasOwn(v.provider, "endpointId") ? ["endpointId"] : []
		], "provider");
		for (const field of [
			"configId",
			"revision",
			"model"
		]) text$2(p[field], 512, "provider." + field);
		if (Object.hasOwn(p, "endpointId") && p.endpointId !== null) text$2(p.endpointId, 512, "provider.endpointId");
	}
	if (v.presentation !== void 0) {
		const p = object$2(v.presentation, [
			"modelSubtitles",
			"titleCards",
			"localSubtitles",
			"localCover"
		].filter((key) => Object.hasOwn(v.presentation ?? {}, key)), "presentation");
		for (const key of Object.keys(p)) bool(p[key], "presentation." + key);
	}
	if (v.taskType !== void 0) choice$1(v.taskType, [
		"auto",
		"reference",
		"edit",
		"extend"
	], "taskType");
	text$2(v.ratio, 64, "ratio");
	text$2(v.resolution, 64, "resolution");
	const durationMode = mode(v.duration);
	const duration = object$2(v.duration, durationMode === "auto" ? ["mode"] : ["mode", "seconds"], "duration");
	choice$1(duration.mode, ["auto", "fixed"], "duration.mode");
	if (duration.mode === "fixed") numeric(duration.seconds, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER, "duration.seconds");
	bool(v.generateAudio, "generateAudio");
	for (const key of ["watermark", "returnLastFrame"]) if (v[key] !== void 0) bool(v[key], key);
	const maxCount = v.provider?.model === "doubao-seedance-2-5-flash-261115" ? 8 : 1;
	if (!Number.isInteger(v.count) || v.count < 1 || v.count > maxCount) fail$3("count", maxCount === 1 ? "所选模型仅支持 1 条" : "1 至 8 的整数");
	if (!["mp4", "mov"].includes(v.format)) fail$3("generation.output");
	const roleIds = /* @__PURE__ */ new Set(), sourceIds = /* @__PURE__ */ new Set(), shotIds = /* @__PURE__ */ new Set();
	for (const [index, item] of list$1(v.roles, "roles").entries()) {
		const field = "roles[" + index + "]";
		const role = object$2(item, ["roleId", "roleRevision"], field);
		const id = text$2(role.roleId, 128, field + ".roleId");
		text$2(role.roleRevision, 256, field + ".roleRevision");
		if (roleIds.has(id)) fail$3(field + ".roleId", "不重复的角色标识");
		roleIds.add(id);
	}
	for (const [index, item] of list$1(v.references, "references").entries()) {
		const field = "references[" + index + "]";
		const reference = object$2(item, [
			"sourceId",
			"kind",
			...Object.hasOwn(item ?? {}, "role") ? ["role"] : []
		], field);
		if (reference.role !== void 0) choice$1(reference.role, [
			"first_frame",
			"last_frame",
			"reference_image",
			"reference_video",
			"reference_audio"
		], field + ".role");
		const id = text$2(reference.sourceId, 128, field + ".sourceId");
		choice$1(reference.kind, [
			"image",
			"video",
			"audio"
		], field + ".kind");
		if (sourceIds.has(id)) fail$3(field + ".sourceId", "不重复的素材标识");
		sourceIds.add(id);
	}
	for (const [index, item] of list$1(v.shots, "shots").entries()) {
		const field = "shots[" + index + "]";
		const shot = object$2(item, [
			"id",
			"roleId",
			"voice",
			"text",
			"durationSeconds",
			"referenceSourceIds"
		], field);
		const id = text$2(shot.id, 128, field + ".id");
		if (shotIds.has(id)) fail$3(field + ".id", "不重复的镜头标识");
		shotIds.add(id);
		if (shot.roleId !== null) text$2(shot.roleId, 128, field + ".roleId");
		choice$1(shot.voice, [
			"video",
			"doubao",
			"none"
		], field + ".voice");
		text$2(shot.text, 1e4, field + ".text", true);
		if (shot.durationSeconds !== null) numeric(shot.durationSeconds, Number.MIN_VALUE, 600, field + ".durationSeconds");
		const refs = list$1(shot.referenceSourceIds, field + ".referenceSourceIds");
		for (const [refIndex, ref] of refs.entries()) text$2(ref, 128, field + ".referenceSourceIds[" + refIndex + "]");
		if (new Set(refs).size !== refs.length) fail$3(field + ".referenceSourceIds", "不重复的素材标识列表");
	}
	return structuredClone(value);
}
/** Changing a discriminant starts a new branch; partial updates keep other fields. */
function patchPreferences(before, patch, validate) {
	const merge = (base, changed) => {
		if (!changed || typeof changed !== "object" || Array.isArray(changed)) return changed;
		const descriptors = Object.getOwnPropertyDescriptors(changed);
		for (const key of Reflect.ownKeys(changed)) {
			const descriptor = Object.getOwnPropertyDescriptor(changed, key);
			if (typeof key !== "string" || !descriptor.enumerable || !Object.hasOwn(descriptor, "value") || [
				"__proto__",
				"constructor",
				"prototype"
			].includes(key)) fail$3("patch");
		}
		if (![Object.prototype, null].includes(Object.getPrototypeOf(changed))) fail$3("patch");
		const old = base && typeof base === "object" && !Array.isArray(base) ? base : {};
		const next = Object.hasOwn(descriptors, "mode") && descriptors.mode.value !== old.mode ? {} : { ...old };
		for (const [key, descriptor] of Object.entries(descriptors)) next[key] = merge(next[key], descriptor.value);
		return next;
	};
	const merged = merge(before, patch);
	if (validate === validateEditing && merged.outputAspectRatio === null) delete merged.outputAspectRatio;
	if (validate === validateGeneration && Object.hasOwn(patch, "presentation") && patch.presentation && typeof patch.presentation === "object" && !Array.isArray(patch.presentation) && Object.keys(patch.presentation).length === 0) merged.presentation = {};
	return validate(merged);
}
//#endregion
//#region lib/types/style.js
/** Shared Host style validation, classic defaults, immutable edits, and content hashes. */
const DEFAULT_SUBTITLE_STROKE_PX = 15;
const SUBTITLE_CANVASES = Object.freeze({
	"21:9": {
		width: 2520,
		height: 1080
	},
	"16:9": {
		width: 1920,
		height: 1080
	},
	"4:3": {
		width: 1440,
		height: 1080
	},
	"1:1": {
		width: 1080,
		height: 1080
	},
	"3:4": {
		width: 1080,
		height: 1440
	},
	"9:16": {
		width: 1080,
		height: 1920
	}
});
const DEFAULT_PLATFORMS = [
	"wechat_channels",
	"douyin",
	"kuaishou"
];
/** Shared bounds of the current local renderer, not platform format requirements. */
const STYLE_LIMITS = Object.freeze({
	canvasMinWidth: 160,
	canvasMinHeight: 120,
	canvasSide: 4096,
	canvasPixels: 16777216,
	fontSizePx: 4096,
	strokePx: 128,
	lines: 8,
	subtitleChars: 120,
	lineSpacingPx: 1024
});
function invalid(path, reason) {
	throw Object.assign(/* @__PURE__ */ new Error(`${path}: ${reason}`), {
		code: "INVALID_STYLE",
		field: path,
		expected: reason
	});
}
function record$1(value, path) {
	if (value === null || typeof value !== "object" || Array.isArray(value)) invalid(path, "expected a plain object");
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) invalid(path, "expected a plain object");
	if (Reflect.ownKeys(value).some((key) => typeof key !== "string")) invalid(path, "symbol fields are not supported");
	for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) if (!descriptor.enumerable || !Object.hasOwn(descriptor, "value")) invalid(path, "expected enumerable data fields");
	return value;
}
const number = (min, max, integer = false) => (value, path) => {
	if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max || integer && !Number.isSafeInteger(value)) invalid(path, `expected ${integer ? "an integer" : "a number"} in ${min}..${max}`);
};
const boolean = (value, path) => {
	if (typeof value !== "boolean") invalid(path, "expected a boolean");
};
const choice = (...values) => (value, path) => {
	if (typeof value !== "string" || !values.includes(value)) invalid(path, `expected ${values.join("|")}`);
};
const font = (value, path) => {
	if (typeof value !== "string" || !value.trim() || value.length > 256 || /[\u0000-\u001f\u007f]/u.test(value)) invalid(path, "invalid font identity");
};
const color = (value, path) => {
	if (typeof value !== "string" || !/^#[0-9a-f]{6}$/i.test(value)) invalid(path, "expected #RRGGBB");
};
const fraction = number(0, 1);
const canvasShape = {
	width: number(STYLE_LIMITS.canvasMinWidth, STYLE_LIMITS.canvasSide, true),
	height: number(STYLE_LIMITS.canvasMinHeight, STYLE_LIMITS.canvasSide, true)
};
const strokeShape = {
	enabled: boolean,
	color,
	widthPx: number(0, STYLE_LIMITS.strokePx)
};
const textShape = {
	fontId: font,
	sizeMode: choice("classic-fit", "manual"),
	fontSizePx: number(1, STYLE_LIMITS.fontSizePx),
	color,
	stroke: strokeShape,
	align: choice("left", "center", "right"),
	x: fraction,
	y: fraction,
	maxLines: number(1, STYLE_LIMITS.lines, true),
	lineSpacingPx: number(0, STYLE_LIMITS.lineSpacingPx)
};
const subtitleShape = {
	enabled: boolean,
	referenceCanvas: canvasShape,
	fontId: font,
	fontSizePx: number(1, STYLE_LIMITS.fontSizePx),
	color,
	stroke: strokeShape,
	x: fraction,
	y: fraction,
	align: choice("left", "center", "right"),
	maxLines: number(1, STYLE_LIMITS.lines, true),
	maxCharsPerLine: number(1, STYLE_LIMITS.subtitleChars, true),
	lineSpacingPx: number(0, STYLE_LIMITS.lineSpacingPx),
	safeLeft: fraction,
	safeRight: fraction,
	overflow: choice("warn", "wrap", "fit-font")
};
const coverShape = {
	canvas: canvasShape,
	background: {
		fit: choice("cover", "contain"),
		cropPolicy: choice("classic", "full-source"),
		zoom: number(.01, 8),
		focusX: fraction,
		focusY: fraction,
		autoBrightness: boolean,
		brightness: number(0, 4),
		gradient: {
			enabled: boolean,
			start: fraction,
			strength: number(0, 255)
		}
	},
	title: textShape,
	subtitle: {
		...textShape,
		enabled: boolean,
		positionMode: choice("after-title", "absolute"),
		gapEm: number(0, 10)
	},
	titleAnchor: choice("classic-reference", "visible-center"),
	textMaxWidth: number(.01, 1),
	safeInset: number(0, .49),
	overflow: choice("warn", "wrap", "fit-font")
};
/** One recursive field table validates both complete styles and sparse nested patches. */
function shape(value, schema, path, partial = false) {
	const fields = record$1(value, path);
	for (const key of Object.keys(fields)) if (!Object.hasOwn(schema, key)) invalid(`${path}.${key}`, "unknown field");
	for (const [key, rule] of Object.entries(schema)) {
		if (!Object.hasOwn(fields, key)) {
			if (partial) continue;
			invalid(`${path}.${key}`, "required field");
		}
		if (typeof rule === "function") rule(fields[key], `${path}.${key}`);
		else shape(fields[key], rule, `${path}.${key}`, partial);
	}
}
function platformId(value) {
	if (typeof value !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(value) || [
		"constructor",
		"prototype",
		"__proto__"
	].includes(value)) invalid("platform", "invalid platform identity");
}
function validateTarget(value) {
	const target = record$1(value, "target");
	if (target.kind === "subtitle") {
		if (!["kind", "kind,ratio"].includes(Object.keys(target).sort().join(","))) invalid("target", "invalid subtitle fields");
		if (!Object.hasOwn(target, "ratio")) return { kind: "subtitle" };
		choice(...SUBTITLE_RATIOS)(target.ratio, "target.ratio");
		return {
			kind: "subtitle",
			ratio: target.ratio
		};
	}
	if (target.kind === "editing" || target.kind === "generation") {
		if (Object.keys(target).length !== 1) invalid("target", "this target has no platform or orientation");
		return { kind: target.kind };
	}
	if (target.kind !== "cover" || Object.keys(target).sort().join(",") !== "kind,orientation,platform") invalid("target", "expected a complete cover or subtitle target");
	platformId(target.platform);
	choice("vertical", "horizontal")(target.orientation, "target.orientation");
	return {
		kind: "cover",
		platform: target.platform,
		orientation: target.orientation
	};
}
function targetKey(target) {
	const valid = validateTarget(target);
	return valid.kind === "subtitle" && valid.ratio && valid.ratio !== "9:16" ? `subtitle:${valid.ratio}` : valid.kind === "cover" ? `cover:${valid.platform}:${valid.orientation}` : valid.kind;
}
function targetFromKey(key) {
	if (key === "subtitle" || key === "editing" || key === "generation") return { kind: key };
	if (key.startsWith("subtitle:")) return validateTarget({
		kind: "subtitle",
		ratio: key.slice(9)
	});
	const [kind, platform, orientation, extra] = key.split(":");
	if (kind !== "cover" || extra !== void 0) invalid("target", "invalid stored target");
	return validateTarget({
		kind,
		platform,
		orientation
	});
}
function validCanvas(canvas, path) {
	if (canvas.width * canvas.height > STYLE_LIMITS.canvasPixels) invalid(path, "canvas exceeds the pixel budget");
}
/** Validate every field and return a detached copy, without substituting fonts or changing geometry. */
function validateStyle(target, value) {
	const valid = validateTarget(target);
	if (valid.kind === "editing") return validateEditing(cloneStyle(value));
	if (valid.kind === "generation") return validateGeneration(cloneStyle(value));
	shape(value, valid.kind === "subtitle" ? subtitleShape : coverShape, "style");
	const copy = cloneStyle(value);
	if (valid.kind === "subtitle") {
		const subtitle = copy;
		validCanvas(subtitle.referenceCanvas, "style.referenceCanvas");
		if (valid.ratio) {
			const [width, height] = valid.ratio.split(":").map(Number);
			if (height === void 0 || width === void 0 || subtitle.referenceCanvas.width * height !== subtitle.referenceCanvas.height * width) invalid("style.referenceCanvas", "canvas does not match subtitle ratio");
		}
		if (subtitle.safeLeft + subtitle.safeRight >= 1) invalid("style.safeLeft", "safe margins leave no text width");
	} else {
		const cover = copy;
		validCanvas(cover.canvas, "style.canvas");
		if (cover.safeInset >= .5) invalid("style.safeInset", "safe inset leaves no inner canvas");
	}
	return copy;
}
/**
* Built-in styles used for new settings, missing targets, and explicit draft resets.
* @param target - Cover, subtitle, editing, or generation settings to initialize.
* @returns A fresh style; saved member settings are not migrated.
*/
function classicStyle(target) {
	const valid = validateTarget(target);
	if (valid.kind === "editing") return classicEditing();
	if (valid.kind === "generation") return classicGeneration();
	if (valid.kind === "subtitle") {
		const ratio = valid.ratio ?? "9:16";
		return {
			enabled: true,
			referenceCanvas: { ...SUBTITLE_CANVASES[ratio] },
			fontId: "classic-subtitle",
			fontSizePx: 90,
			color: "#FFFFFF",
			stroke: {
				enabled: true,
				color: "#121212",
				widthPx: DEFAULT_SUBTITLE_STROKE_PX
			},
			x: .5,
			y: ratio === "3:4" || ratio === "9:16" ? .8 : .9,
			align: "center",
			maxLines: 1,
			maxCharsPerLine: 12,
			lineSpacingPx: 0,
			safeLeft: .04,
			safeRight: .04,
			overflow: "fit-font"
		};
	}
	const platformCover = [
		"douyin",
		"wechat_channels",
		"kuaishou"
	].includes(valid.platform);
	const vertical = valid.orientation === "vertical";
	const titleColor = vertical ? "#0941c3" : "#5429a3";
	const subtitleColor = vertical ? "#0941c3" : "#5529a3";
	const strokeColor = vertical ? "#fefbfb" : "#ffffff";
	return {
		canvas: vertical ? {
			width: 1080,
			height: 1440
		} : {
			width: 1440,
			height: 1080
		},
		background: {
			fit: "cover",
			cropPolicy: "classic",
			zoom: 1,
			focusX: .5,
			focusY: .5,
			autoBrightness: true,
			brightness: 1,
			gradient: {
				enabled: true,
				start: .5,
				strength: 165
			}
		},
		title: {
			fontId: platformCover ? "classic-cover-subtitle" : "classic-cover-title",
			sizeMode: "classic-fit",
			fontSizePx: 128,
			color: platformCover ? titleColor : "#FFFFFF",
			stroke: {
				enabled: true,
				color: platformCover ? strokeColor : "#121212",
				widthPx: platformCover ? 15 : 5
			},
			align: "center",
			x: .5,
			y: .44,
			maxLines: 1,
			lineSpacingPx: 0
		},
		subtitle: {
			fontId: "classic-cover-subtitle",
			enabled: true,
			sizeMode: "classic-fit",
			fontSizePx: 64,
			color: platformCover ? subtitleColor : "#F2C650",
			stroke: {
				enabled: true,
				color: platformCover ? strokeColor : "#121212",
				widthPx: platformCover ? 15 : 3
			},
			align: "center",
			x: .5,
			y: .6,
			maxLines: 1,
			lineSpacingPx: 0,
			positionMode: "after-title",
			gapEm: 1.25
		},
		titleAnchor: "classic-reference",
		textMaxWidth: .97,
		safeInset: platformCover ? .1 : 0,
		overflow: platformCover ? "fit-font" : "warn"
	};
}
function classicCoverStyles(platform) {
	return {
		vertical: classicStyle({
			kind: "cover",
			platform,
			orientation: "vertical"
		}),
		horizontal: classicStyle({
			kind: "cover",
			platform,
			orientation: "horizontal"
		})
	};
}
function createDefaultStyles(platforms = DEFAULT_PLATFORMS) {
	if (!Array.isArray(platforms) || new Set(platforms).size !== platforms.length) invalid("platforms", "expected unique platform identities");
	const covers = {};
	for (const platform of platforms) {
		platformId(platform);
		covers[platform] = classicCoverStyles(platform);
	}
	return subtitleDefaults({
		schemaVersion: 1,
		subtitle: classicStyle({ kind: "subtitle" }),
		covers
	});
}
function validateStyles(value) {
	const document = record$1(value, "styles");
	if (Object.keys(document).some((key) => ![
		"covers",
		"schemaVersion",
		"subtitle",
		"subtitleRatios",
		"editing",
		"generation"
	].includes(key)) || document.schemaVersion !== 1) invalid("styles", "unsupported document schema");
	const covers = {};
	for (const [platform, pair] of Object.entries(record$1(document.covers, "styles.covers"))) {
		platformId(platform);
		const orientations = record$1(pair, `styles.covers.${platform}`);
		if (Object.keys(orientations).sort().join(",") !== "horizontal,vertical") invalid(`styles.covers.${platform}`, "both orientations are required");
		covers[platform] = {
			vertical: validateStyle({
				kind: "cover",
				platform,
				orientation: "vertical"
			}, orientations.vertical),
			horizontal: validateStyle({
				kind: "cover",
				platform,
				orientation: "horizontal"
			}, orientations.horizontal)
		};
	}
	const subtitleRatios = {};
	if (Object.hasOwn(document, "subtitleRatios")) for (const [ratio, style] of Object.entries(record$1(document.subtitleRatios, "styles.subtitleRatios"))) {
		if (ratio === "9:16" || !SUBTITLE_RATIOS.includes(ratio)) invalid("styles.subtitleRatios", "unknown or duplicated ratio");
		subtitleRatios[ratio] = validateStyle({
			kind: "subtitle",
			ratio
		}, style);
	}
	return {
		schemaVersion: 1,
		...Object.hasOwn(document, "subtitleRatios") ? { subtitleRatios } : {},
		subtitle: validateStyle({ kind: "subtitle" }, document.subtitle),
		covers,
		...Object.hasOwn(document, "editing") ? { editing: validateEditing(cloneStyle(document.editing)) } : {},
		...Object.hasOwn(document, "generation") ? { generation: validateGeneration(cloneStyle(document.generation)) } : {}
	};
}
function subtitleDefaults(styles, unselectedFontTargets) {
	const result = validateStyles(styles);
	result.subtitleRatios ??= {};
	for (const ratio of SUBTITLE_RATIOS) {
		const target = {
			kind: "subtitle",
			ratio
		};
		const style = ratio === "9:16" ? result.subtitle : result.subtitleRatios[ratio] ??= classicStyle(target);
		if (style.stroke.widthPx === 30 && unselectedFontTargets?.includes(targetKey(target))) style.stroke.widthPx = DEFAULT_SUBTITLE_STROKE_PX;
	}
	return result;
}
/** A new platform uses the same classic structure without mutating the stored document. */
function getStyle(styles, target) {
	const valid = validateTarget(target);
	if (valid.kind === "editing" || valid.kind === "generation") return validateStyle(valid, styles[valid.kind] ?? classicStyle(valid));
	return valid.kind === "subtitle" ? validateStyle(valid, !valid.ratio || valid.ratio === "9:16" ? styles.subtitle : styles.subtitleRatios?.[valid.ratio] ?? classicStyle(valid)) : validateStyle(valid, Object.hasOwn(styles.covers, valid.platform) ? styles.covers[valid.platform]?.[valid.orientation] : classicStyle(valid));
}
function setStyle(styles, target, value) {
	const valid = validateTarget(target);
	const updated = validateStyles(styles);
	const style = validateStyle(valid, value);
	if (valid.kind === "subtitle") if (!valid.ratio || valid.ratio === "9:16") updated.subtitle = style;
	else (updated.subtitleRatios ??= {})[valid.ratio] = style;
	else if (valid.kind === "editing") updated.editing = validateEditing(style);
	else if (valid.kind === "generation") updated.generation = validateGeneration(style);
	else {
		const covers = updated.covers[valid.platform] ??= classicCoverStyles(valid.platform);
		covers[valid.orientation] = style;
	}
	return updated;
}
function patchStyle(target, style, patch) {
	const valid = validateTarget(target);
	const base = validateStyle(valid, style);
	if (valid.kind === "editing") return patchPreferences(base, cloneStyle(patch), validateEditing);
	if (valid.kind === "generation") return patchPreferences(base, cloneStyle(patch), validateGeneration);
	shape(patch, valid.kind === "subtitle" ? subtitleShape : coverShape, "patch", true);
	const merge = (before, changed) => {
		if (changed === null || typeof changed !== "object") return changed;
		const result = { ...record$1(before, "style") };
		for (const [key, value] of Object.entries(record$1(changed, "patch"))) result[key] = merge(result[key], value);
		return result;
	};
	const result = validateStyle(valid, merge(base, patch));
	if (valid.kind === "cover" && "canvas" in result) {
		const changes = patch;
		const width = result.canvas.width;
		const inset = Math.ceil(width * Math.max(result.safeInset, (1 - result.textMaxWidth) / 2));
		for (const role of ["title", "subtitle"]) {
			const change = changes[role];
			if (change?.align !== void 0 && change.x === void 0) result[role].x = change.align === "left" ? inset / width : change.align === "right" ? (width - inset) / width : .5;
		}
	}
	return result;
}
/** Copy only within the same module, retaining target canvas and normalized layout. */
function copyStyle(sourceTarget, source, target, destination) {
	const from = validateTarget(sourceTarget), to = validateTarget(target);
	if (from.kind !== to.kind) invalid("target", "cannot copy between modules");
	const copied = validateStyle(from, source), current = validateStyle(to, destination);
	if (to.kind === "cover") {
		const cover = copied, canvas = current.canvas;
		const scale = canvas.width / cover.canvas.width;
		cover.canvas = canvas;
		for (const text of [cover.title, cover.subtitle]) {
			text.fontSizePx *= scale;
			text.stroke.widthPx *= scale;
			text.lineSpacingPx *= scale;
		}
	} else if (to.kind === "subtitle") {
		const subtitle = copied, canvas = current.referenceCanvas;
		const scale = canvas.width / subtitle.referenceCanvas.width;
		subtitle.referenceCanvas = canvas;
		subtitle.fontSizePx *= scale;
		subtitle.stroke.widthPx *= scale;
		subtitle.lineSpacingPx *= scale;
	}
	return validateStyle(to, copied);
}
/** Leaf-level changes, ordered by field path; undefined/non-JSON values are rejected. */
function styleChanges(before, after) {
	const left = cloneStyle(before), right = cloneStyle(after);
	const changes = [];
	const walk = (a, b, path) => {
		if (canonicalJson(a) === canonicalJson(b)) return;
		if (a !== null && b !== null && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) walk(a[key] ?? null, b[key] ?? null, path ? `${path}.${key}` : key);
		else changes.push({
			path,
			before: a,
			after: b
		});
	};
	walk(left, right, "");
	return changes;
}
/** Canonical JSON with lexically sorted keys; cycles, accessors and lossy JSON values are refused. */
function canonicalJson(value) {
	const ancestors = /* @__PURE__ */ new Set();
	const serialize = (current) => {
		if (current === null || typeof current === "string" || typeof current === "boolean") return JSON.stringify(current);
		if (typeof current === "number" && Number.isFinite(current)) return JSON.stringify(current);
		if (typeof current !== "object") invalid("json", "expected a lossless JSON value");
		if (ancestors.has(current)) invalid("json", "cyclic data");
		ancestors.add(current);
		try {
			if (Array.isArray(current)) {
				if (Object.keys(current).length !== current.length || Reflect.ownKeys(current).length !== current.length + 1) invalid("json", "expected a dense plain array");
				const parts = [];
				for (let index = 0; index < current.length; index += 1) {
					const descriptor = Object.getOwnPropertyDescriptor(current, String(index));
					if (!descriptor || !Object.hasOwn(descriptor, "value")) invalid("json", "array accessors are not supported");
					parts.push(serialize(descriptor.value));
				}
				return `[${parts.join(",")}]`;
			}
			const fields = record$1(current, "json");
			return `{${Object.keys(fields).sort().map((key) => `${JSON.stringify(key)}:${serialize(fields[key])}`).join(",")}}`;
		} finally {
			ancestors.delete(current);
		}
	};
	return serialize(value);
}
function cloneStyle(value) {
	return JSON.parse(canonicalJson(value));
}
function styleSha256(value) {
	return createHash("sha256").update(canonicalJson(value)).digest("hex");
}
//#endregion
//#region lib/types/performance.js
const active = new AsyncLocalStorage();
/**
* Check whether a value is a supported version-four UUID trace ID.
* @param value - Candidate correlation identifier.
* @returns Whether the supplied value is a valid trace ID.
*/
const validVideoTrace = (value) => typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value);
/**
* Fixed phase names and numeric observations only; no input text, identity or paths.
* @param phase - Name of the measured video processing phase.
* @param elapsedMs - Elapsed time in milliseconds to accumulate for the phase.
* @param count - Number of observations to add for the phase.
*/
function recordPerformance(phase, elapsedMs = 0, count = 1) {
	const record = active.getStore();
	if (!record || !/^[a-z][a-z0-9.-]{0,63}$/u.test(phase) || !Number.isFinite(elapsedMs) || elapsedMs < 0 || !Number.isFinite(count) || count < 0) return;
	if (!record.phases[phase] && Object.keys(record.phases).length >= 48) return;
	const item = record.phases[phase] ??= {
		count: 0,
		ms: 0
	};
	item.count += count;
	item.ms += elapsedMs;
}
/**
* Read the correlation ID of the active video performance measurement.
* @returns Active trace ID when the call is inside a video measurement.
*/
function videoCorrelationId() {
	return active.getStore()?.correlationId;
}
/**
* Measure a video operation and emit its timing record when it settles.
* @param operation - Name of the video operation being measured.
* @param run - Operation to execute in the measurement context.
* @param correlationId - Optional trace ID to propagate for this operation.
* @returns The measured operation's result.
*/
async function profileVideoRequest(operation, run, correlationId) {
	const record = {
		schemaVersion: 1,
		correlationId: validVideoTrace(correlationId) ? correlationId : videoCorrelationId() ?? randomUUID(),
		operation: /^[a-zA-Z0-9.-]{1,64}$/u.test(operation) ? operation : "unknown",
		phases: {},
		status: "failed",
		totalMs: 0
	};
	const started = performance.now();
	return active.run(record, async () => {
		try {
			const value = await run();
			record.status = "completed";
			return value;
		} finally {
			record.totalMs = performance.now() - started;
			console.info("[HUIZUO_VIDEO_PERF]", JSON.stringify(record));
		}
	});
}
//#endregion
//#region lib/types/store.js
const HASH$1 = /^[a-f0-9]{64}$/;
const FILE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const HISTORY_SHARD_BYTES = 8 * 1024 * 1024;
/** Storage errors expose only the stage and known errno, never local paths or underlying messages. */
var VideoSettingsStoreError = class extends Error {
	field;
	code;
	constructor(code, field) {
		super(code);
		this.field = field;
		this.name = "VideoSettingsStoreError";
		this.code = code;
	}
};
function fail$2(code, field) {
	throw new VideoSettingsStoreError(code, field);
}
function uid() {
	if (!process.getuid) throw new TypeError("process.getuid is not a function");
	return process.getuid();
}
function missingFile(error) {
	return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
function record(value) {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}
function text$1(value) {
	return typeof value === "string" && value.length > 0;
}
function revision(value) {
	return typeof value === "string" && HASH$1.test(value);
}
function version(value) {
	return Number.isSafeInteger(value) && Number(value) > 0;
}
function authorityRevision(value) {
	return Number.isSafeInteger(value) && Number(value) >= 0;
}
/** A split history names at least two distinct shards; a history that fits one file keeps the single pin. */
function historyShards(value) {
	return Array.isArray(value) && value.length >= 2 && value.every(revision) && new Set(value).size === value.length;
}
function taskRef(value) {
	return record(value) && text$1(value.sessionId) && text$1(value.taskId);
}
function map(value) {
	return record(value) && Object.keys(value).every((key) => ![
		"__proto__",
		"prototype",
		"constructor"
	].includes(key));
}
function validGenerationCostPolicy(value) {
	return record(value) && Object.keys(value).sort().join(",") === "amount_scale,currency,max_amount_units,mode" && value.currency === "CNY" && value.amount_scale === 1e6 && (value.mode === "always" ? value.max_amount_units === null : value.mode === "threshold" && typeof value.max_amount_units === "string" && /^(0|[1-9][0-9]{0,38})$/.test(value.max_amount_units));
}
function validGenerationConcurrency(value) {
	return Number.isSafeInteger(value) && Number(value) >= 1;
}
function memberGenerationConcurrency(state) {
	return state.generationConcurrency ? structuredClone(state.generationConcurrency) : {
		maxConcurrent: 2,
		revision: styleSha256({ maxConcurrent: 2 })
	};
}
function validGenerationGovernance(value) {
	return record(value) && Object.keys(value).sort().join(",") === "allow_automatic_paid_retry,external_paid_generation_enabled,migration_complete,require_explicit_paid_generation_approval,schema_version" && value.schema_version === "ark-generation-governance.v1" && value.migration_complete === true && typeof value.external_paid_generation_enabled === "boolean" && typeof value.require_explicit_paid_generation_approval === "boolean" && typeof value.allow_automatic_paid_retry === "boolean";
}
function initialState() {
	const styles = createDefaultStyles();
	return {
		schemaVersion: 1,
		defaultsRevision: styleSha256(styles),
		styles,
		unselectedFontTargets: fontTargets(styles),
		drafts: {},
		draftBindings: {},
		draftGrants: {},
		tasks: {},
		sources: {}
	};
}
function fontTargets(styles) {
	return [
		"subtitle",
		...Object.keys(styles.subtitleRatios ?? {}).map((ratio) => "subtitle:" + ratio),
		...Object.keys(styles.covers).flatMap((platform) => ["cover:" + platform + ":vertical", "cover:" + platform + ":horizontal"])
	];
}
function validUnselectedFontTargets(value, styles) {
	return value === void 0 || Array.isArray(value) && new Set(value).size === value.length && value.every((key) => typeof key === "string" && fontTargets(styles).includes(key));
}
/** The shared style validator remains the authority; this checks the persisted envelope. */
function validateState(value) {
	assertValidState(value);
	return value;
}
function assertValidState(value) {
	let field = "storage.state.envelope";
	try {
		if (!record(value) || value.schemaVersion !== 1 || !["defaultsRevision,draftBindings,drafts,schemaVersion,sources,styles,tasks", "defaultsRevision,draftBindings,draftGrants,drafts,schemaVersion,sources,styles,tasks"].includes(Object.keys(value).filter((key) => key !== "authorityRevision" && key !== "authorityGenerations" && key !== "costPolicy" && key !== "taskDefaults" && key !== "generationGovernance" && key !== "generationConcurrency" && key !== "unselectedFontTargets" && key !== "historySha256" && key !== "historyShards").sort().join(",")) || value.authorityRevision !== void 0 && !authorityRevision(value.authorityRevision) || value.authorityGenerations !== void 0 && (!map(value.authorityGenerations) || Object.entries(value.authorityGenerations).some(([key, stamp]) => !dependencyKey(key) || !authorityRevision(stamp) || stamp > Number(value.authorityRevision ?? 0))) || value.historySha256 !== void 0 && (!revision(value.historySha256) || !map(value.tasks) || Object.keys(value.tasks).length !== 0) || value.historyShards !== void 0 && (value.historySha256 !== void 0 || !historyShards(value.historyShards) || !map(value.tasks) || Object.keys(value.tasks).length !== 0) || !revision(value.defaultsRevision) || !map(value.drafts) || !map(value.draftBindings) || !map(value.tasks) || !map(value.sources)) fail$2("STORAGE_INVALID");
		field = "storage.state.costPolicy";
		if (value.costPolicy !== void 0) {
			if (!record(value.costPolicy)) fail$2("STORAGE_INVALID");
			const { revision: stamp, ...policy } = value.costPolicy;
			if (!revision(stamp) || !validGenerationCostPolicy(policy)) fail$2("STORAGE_INVALID");
		}
		field = "storage.state.generationConcurrency";
		if (value.generationConcurrency !== void 0 && (!record(value.generationConcurrency) || Object.keys(value.generationConcurrency).sort().join(",") !== "maxConcurrent,revision" || !revision(value.generationConcurrency.revision) || !validGenerationConcurrency(value.generationConcurrency.maxConcurrent))) fail$2("STORAGE_INVALID");
		field = "storage.state.generationGovernance";
		if (value.generationGovernance !== void 0 && !validGenerationGovernance(value.generationGovernance)) fail$2("STORAGE_INVALID");
		field = "storage.state.styles";
		const styles = validateStyles(value.styles);
		if (styleSha256(styles) !== value.defaultsRevision) fail$2("STORAGE_INVALID");
		field = "storage.state.unselectedFontTargets";
		if (!validUnselectedFontTargets(value.unselectedFontTargets, styles)) fail$2("STORAGE_INVALID");
		field = "storage.state.drafts";
		for (const [id, draft] of Object.entries(value.drafts)) {
			if (!record(draft) || draft.draftId !== id || !version(draft.version) || !revision(draft.baseRevision) || !record(draft.target) || ![
				"preview",
				"task",
				"defaults"
			].includes(String(draft.scope)) || !(draft.task === null || taskRef(draft.task)) || typeof draft.dirty !== "boolean" || typeof draft.updatedAt !== "number" || !Number.isFinite(draft.updatedAt) || !(draft.preview === null || record(draft.preview))) fail$2("STORAGE_INVALID");
			validateStyle(validateTarget(draft.target), draft.style);
		}
		field = "storage.state.draftBindings";
		for (const id of Object.values(value.draftBindings)) if (!text$1(id) || !Object.hasOwn(value.drafts, id)) fail$2("STORAGE_INVALID");
		field = "storage.state.draftGrants";
		if (Object.hasOwn(value, "draftGrants")) {
			if (!map(value.draftGrants)) fail$2("STORAGE_INVALID");
			const drafts = value.drafts;
			for (const ids of Object.values(value.draftGrants)) if (!Array.isArray(ids) || new Set(ids).size !== ids.length || ids.some((id) => !text$1(id) || !Object.hasOwn(drafts, id))) fail$2("STORAGE_INVALID");
		} else value.draftGrants = {};
		const grants = value.draftGrants;
		for (const [sessionId, id] of Object.entries(value.draftBindings)) {
			const ids = grants[sessionId] ??= [];
			if (!ids.includes(id)) ids.push(id);
		}
		field = "storage.state.tasks";
		for (const [key, task] of Object.entries(value.tasks)) {
			if (!record(task) || !taskRef(task.task) || key !== JSON.stringify([task.task.sessionId, task.task.taskId]) || !map(task.overrides) || !Array.isArray(task.versions)) fail$2("STORAGE_INVALID");
			if (task.issued !== void 0 && (!record(task.issued) || Object.keys(task.issued).sort().join(",") !== "callId,cwd" || !text$1(task.issued.callId) || !text$1(task.issued.cwd) || !isAbsolute(task.issued.cwd) || resolve(task.issued.cwd) !== task.issued.cwd)) fail$2("STORAGE_INVALID");
			if (task.renderOperations !== void 0) {
				if (!map(task.renderOperations)) fail$2("STORAGE_INVALID");
				for (const [operationId, operation] of Object.entries(task.renderOperations)) {
					if (!text$1(operationId) || !record(operation) || Object.keys(operation).filter((key) => key !== "completedIngestResumed").sort().join(",") !== "attempts,revision" || !Number.isSafeInteger(operation.revision) || Number(operation.revision) < 1 || !Array.isArray(operation.attempts) || operation.attempts.length < 1) fail$2("STORAGE_INVALID");
					const phases = [];
					for (const attempt of operation.attempts) {
						if (!record(attempt) || Object.keys(attempt).sort().join(",") !== "inputDigest,inputRevision,phase,sourceDigest" || !revision(attempt.inputDigest) || !revision(attempt.inputRevision) || !revision(attempt.sourceDigest) || ![
							"CLAIMED",
							"REJECTED_BEFORE_MEDIA",
							"EFFECTS_POSSIBLE"
						].includes(String(attempt.phase))) fail$2("STORAGE_INVALID");
						phases.push(attempt.phase);
					}
					const lastPhase = phases.at(-1) ?? fail$2("STORAGE_INVALID");
					if (Object.hasOwn(operation, "completedIngestResumed") && (operation.completedIngestResumed !== true || operation.attempts.length !== 1 || lastPhase !== "EFFECTS_POSSIBLE" || !/^generation-postprocess-[a-f0-9]{64}-recovery-1$/.test(operationId))) fail$2("STORAGE_INVALID");
					if (phases.slice(0, -1).some((phase) => phase !== "REJECTED_BEFORE_MEDIA") || operation.revision !== (operation.attempts.length - 1) * 2 + (lastPhase === "CLAIMED" ? 1 : 2)) fail$2("STORAGE_INVALID");
				}
			}
			if (task.createdDefaults !== void 0) {
				if (!record(task.createdDefaults) || Object.keys(task.createdDefaults).filter((key) => key !== "unselectedFontTargets").sort().join(",") !== "revision,styles" || !revision(task.createdDefaults.revision) || styleSha256(validateStyles(task.createdDefaults.styles)) !== task.createdDefaults.revision || !validUnselectedFontTargets(task.createdDefaults.unselectedFontTargets, validateStyles(task.createdDefaults.styles))) fail$2("STORAGE_INVALID");
			}
			if (task.adoptedDefaults !== void 0) {
				const adopted = task.adoptedDefaults;
				if (task.createdDefaults !== void 0 || !record(adopted) || Object.keys(adopted).sort().join(",") !== "adoptedAt,revision,styles" || !Number.isSafeInteger(adopted.adoptedAt) || Number(adopted.adoptedAt) < 0 || !revision(adopted.revision) || styleSha256(validateStyles(adopted.styles)) !== adopted.revision) fail$2("STORAGE_INVALID");
			}
			for (const [key, style] of Object.entries(task.overrides)) {
				if (!record(style)) fail$2("STORAGE_INVALID");
				validateStyle(targetFromKey(key), style);
			}
			let previous = 0;
			for (const entry of task.versions) {
				if (!record(entry) || !version(entry.version) || entry.version <= previous || !text$1(entry.snapshotId) || !revision(entry.snapshotSha256) || !revision(entry.requestSha256) || !text$1(entry.outputRoot) || !isAbsolute(entry.outputRoot) || ![
					"FROZEN",
					"RENDERED",
					"FAILED"
				].includes(String(entry.status)) || entry.operationId !== void 0 && !text$1(entry.operationId) || entry.reservationId !== void 0 && !text$1(entry.reservationId) || entry.workId !== void 0 && !text$1(entry.workId) || entry.requestDigest !== void 0 && !revision(entry.requestDigest) || entry.inputAuthorityRevision !== void 0 && !authorityRevision(entry.inputAuthorityRevision) || entry.inputUploadBindings !== void 0 && (!Array.isArray(entry.inputUploadBindings) || entry.inputUploadBindings.length > 16) || entry.inputAuthorityDependencies !== void 0 && (!Array.isArray(entry.inputAuthorityDependencies) || entry.inputAuthorityDependencies.length > 128)) fail$2("STORAGE_INVALID");
				previous = entry.version;
			}
		}
		field = "storage.state.sources";
		for (const source of Object.values(value.sources)) if (!record(source) || !text$1(source.sessionId) || !text$1(source.path) || !isAbsolute(source.path) || !revision(source.sha256) || ![
			"image",
			"video",
			"audio"
		].includes(String(source.kind)) || source.receiptId !== void 0 && !text$1(source.receiptId) || source.scope !== void 0 && source.scope !== "session" && source.scope !== "member-default-audio" || source.scope === "member-default-audio" && source.kind !== "audio") fail$2("STORAGE_INVALID");
	} catch {
		fail$2("STORAGE_INVALID", field);
	}
}
function draftAuthority(draft) {
	return {
		version: draft.version,
		target: draft.target,
		style: draft.style,
		scope: draft.scope,
		task: draft.task,
		baseRevision: draft.baseRevision
	};
}
function authorityProjection(state) {
	return styleSha256({
		generationConcurrency: memberGenerationConcurrency(state),
		sources: state.sources,
		draftBindings: state.draftBindings,
		draftGrants: state.draftGrants ?? {},
		drafts: Object.fromEntries(Object.entries(state.drafts).map(([id, draft]) => [id, draftAuthority(draft)]))
	});
}
function dependencyKey(key) {
	try {
		const parts = JSON.parse(key);
		return Array.isArray(parts) && parts.every((part) => text$1(part) && ![
			"__proto__",
			"prototype",
			"constructor"
		].includes(part)) && (parts.length === 1 && (parts[0] === "generationConcurrency" || parts[0] === "taskDefaults") || parts.length === 2 && (parts[0] === "source" || parts[0] === "draft") || parts.length === 3 && parts[0] === "draftGrant") && canonicalJson(parts) === key;
	} catch {
		return false;
	}
}
function dependencyProjections(state) {
	const values = new Map([[canonicalJson(["generationConcurrency"]), styleSha256(memberGenerationConcurrency(state))]]);
	for (const [id, source] of Object.entries(state.sources)) values.set(canonicalJson(["source", id]), styleSha256(source));
	for (const [id, draft] of Object.entries(state.drafts)) values.set(canonicalJson(["draft", id]), styleSha256(draftAuthority(draft)));
	for (const [sessionId, ids] of Object.entries(state.draftGrants ?? {})) for (const id of ids) values.set(canonicalJson([
		"draftGrant",
		sessionId,
		id
	]), styleSha256(true));
	return values;
}
function physical(info) {
	return [
		info.dev,
		info.ino,
		info.mode,
		info.uid,
		info.nlink,
		info.size,
		info.mtimeNs,
		info.ctimeNs
	].join(":");
}
function immutable(value) {
	if (value && typeof value === "object" && !Object.isFrozen(value)) {
		for (const child of Object.values(value)) immutable(child);
		Object.freeze(value);
	}
	return value;
}
/** One file per verified member; callers never supply a path or a credential. */
var VideoSettingsStore = class {
	historyShardBytes;
	root;
	lastRead;
	/** @param historyShardBytes - split target for task history; a task larger than the target is stored whole in its own shard. */
	constructor(root, historyShardBytes = HISTORY_SHARD_BYTES) {
		this.historyShardBytes = historyShardBytes;
		if (!isAbsolute(root) || root.includes("\0") || !Number.isSafeInteger(historyShardBytes) || historyShardBytes < 1) fail$2("STORAGE_INVALID");
		this.root = resolve(root);
	}
	/** Host-only path for owned preview runs and immutable snapshots. */
	memberRoot(ownerKey) {
		if (!revision(ownerKey)) fail$2("MEMBER_CHANGED");
		return join(this.root, "members", ownerKey);
	}
	/** Host-only capture; its returned check is synchronous for atomic-write's final callback. */
	async captureAuthority(ownerKey, assertCurrent, expectedRevision, dependencyScope) {
		const member = this.memberRoot(ownerKey), path = join(member, "state.json");
		if (expectedRevision !== void 0 && !authorityRevision(expectedRevision)) fail$2("SOURCE_NOT_AUTHORIZED");
		const scoped = dependencyScope !== void 0;
		if (scoped && (!record(dependencyScope) || Object.keys(dependencyScope).some((key) => key !== "expected") || expectedRevision !== void 0 !== Object.hasOwn(dependencyScope, "expected"))) fail$2("SOURCE_NOT_AUTHORIZED");
		const expected = dependencyScope?.expected;
		if (scoped && expectedRevision !== void 0 && (!Array.isArray(expected) || expected.length > 128)) fail$2("SOURCE_NOT_AUTHORIZED");
		const dependencies = /* @__PURE__ */ new Map();
		if (Array.isArray(expected)) for (const item of expected) {
			if (!record(item) || Object.keys(item).sort().join(",") !== "key,projection,revision" || typeof item.key !== "string" || !dependencyKey(item.key) || !authorityRevision(item.revision) || item.revision > Number(expectedRevision) || !revision(item.projection) || dependencies.has(item.key)) fail$2("SOURCE_NOT_AUTHORIZED");
			dependencies.set(item.key, {
				key: item.key,
				revision: item.revision,
				projection: item.projection
			});
		}
		const parents = (allowMissing = false) => {
			let path = "/";
			const identities = [];
			for (const part of ["", ...member.split("/").filter(Boolean)]) {
				if (part) path = join(path, part);
				let info;
				try {
					info = lstatSync(path, { bigint: true });
				} catch (error) {
					if (allowMissing && error.code === "ENOENT") break;
					throw error;
				}
				if (!info.isDirectory() || info.isSymbolicLink() || (path === this.root || path.startsWith(`${this.root}/`)) && (info.uid !== BigInt(uid()) || (info.mode & 63n) !== 0n)) fail$2("SOURCE_NOT_AUTHORIZED");
				identities.push([
					path,
					info.dev,
					info.ino,
					info.mode,
					info.uid
				].join(":"));
			}
			return identities.join("\n");
		};
		assertCurrent();
		try {
			parents(true);
			lstatSync(path);
		} catch (error) {
			if (error.code !== "ENOENT" || expectedRevision !== void 0) {
				assertCurrent();
				fail$2("SOURCE_NOT_AUTHORIZED");
			}
			await this.update(ownerKey, assertCurrent, () => {});
		}
		let cached;
		const load = () => {
			assertCurrent();
			const beforeParents = parents(), before = lstatSync(path, { bigint: true });
			if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n || before.uid !== BigInt(uid()) || (before.mode & 63n) !== 0n) fail$2("SOURCE_NOT_AUTHORIZED");
			const fd = openSync(path, constants$1.O_RDONLY | constants$1.O_NOFOLLOW | constants$1.O_NONBLOCK);
			try {
				if (physical(fstatSync(fd, { bigint: true })) !== physical(before)) fail$2("SOURCE_NOT_AUTHORIZED");
				const read = () => {
					const bytes = Buffer.alloc(Number(before.size) + 1);
					let length = 0;
					while (length < bytes.length) {
						const count = readSync(fd, bytes, length, bytes.length - length, length);
						if (!count) break;
						length += count;
					}
					if (BigInt(length) !== before.size) fail$2("SOURCE_NOT_AUTHORIZED");
					return bytes.subarray(0, length);
				};
				const bytes = read(), hash = createHash("sha256").update(bytes).digest("hex");
				if (hash !== createHash("sha256").update(read()).digest("hex") || physical(fstatSync(fd, { bigint: true })) !== physical(before) || physical(lstatSync(path, { bigint: true })) !== physical(before) || parents() !== beforeParents) fail$2("SOURCE_NOT_AUTHORIZED");
				if (cached?.hash !== hash) {
					const state = validateState(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
					assertCurrent();
					cached = {
						hash,
						derived: {
							revision: state.authorityRevision ?? 0,
							projection: scoped ? void 0 : authorityProjection(state),
							generations: state.authorityGenerations ?? {},
							dependencies: scoped ? dependencyProjections(state) : /* @__PURE__ */ new Map()
						}
					};
				} else assertCurrent();
				return {
					...cached.derived,
					parents: beforeParents
				};
			} finally {
				closeSync(fd);
			}
		};
		let captured;
		try {
			captured = load();
		} catch {
			assertCurrent();
			fail$2("SOURCE_NOT_AUTHORIZED");
		}
		if (!scoped && expectedRevision !== void 0 && captured.revision !== expectedRevision) fail$2("SOURCE_NOT_AUTHORIZED");
		let failed = false, failure;
		const check = () => {
			if (failed) throw failure;
			try {
				const current = load();
				if (current.parents !== captured.parents || !scoped && (current.revision !== captured.revision || current.projection !== captured.projection)) fail$2("SOURCE_NOT_AUTHORIZED");
				if (scoped) {
					for (const dependency of dependencies.values()) if ((current.generations[dependency.key] ?? 0) !== dependency.revision || current.dependencies.get(dependency.key) !== dependency.projection) fail$2("SOURCE_NOT_AUTHORIZED");
				}
			} catch {
				failed = true;
				try {
					assertCurrent();
					failure = new VideoSettingsStoreError("SOURCE_NOT_AUTHORIZED");
				} catch (currentError) {
					failure = currentError;
				}
				throw failure;
			}
		};
		const retainDependency = (key) => {
			check();
			if (!scoped || typeof key !== "string" || !dependencyKey(key)) fail$2("SOURCE_NOT_AUTHORIZED");
			if (dependencies.has(key)) return;
			if (expectedRevision !== void 0 || dependencies.size >= 128) fail$2("SOURCE_NOT_AUTHORIZED");
			const projection = captured.dependencies.get(key);
			if (projection === void 0) fail$2("SOURCE_NOT_AUTHORIZED");
			dependencies.set(key, {
				key,
				revision: captured.generations[key] ?? 0,
				projection
			});
			check();
		};
		if (scoped) check();
		return Object.freeze({
			revision: scoped ? expectedRevision ?? captured.revision : captured.revision,
			check,
			retainDependency,
			get dependencies() {
				return [...dependencies.values()].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0).map((item) => ({ ...item }));
			}
		});
	}
	async directory(path, create) {
		try {
			if (create) await mkdir(path, {
				recursive: true,
				mode: 448
			});
			const info = await lstat(path);
			if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 63) !== 0) fail$2("STORAGE_UNSAFE");
			return true;
		} catch (error) {
			if (!create && missingFile(error)) return false;
			if (error instanceof VideoSettingsStoreError) throw error;
			fail$2(create ? "WRITE_FAILED" : "STORAGE_INVALID");
		}
	}
	async prepare(ownerKey, create) {
		const member = this.memberRoot(ownerKey);
		for (const path of [
			this.root,
			join(this.root, "members"),
			member
		]) if (!await this.directory(path, create)) break;
		return member;
	}
	async readBytes(path, replacements = 0) {
		let handle, observed = false;
		const metadataField = "storage.read.metadata." + (path.endsWith("/state.json") ? "state." : "snapshot.");
		try {
			const before = await lstat(path);
			observed = true;
			if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.uid !== uid() || (before.mode & 63) !== 0) fail$2("STORAGE_UNSAFE", "storage.read.metadata");
			handle = await open(path, constants$1.O_RDONLY | constants$1.O_NOFOLLOW | constants$1.O_NONBLOCK);
			const info = await handle.stat();
			if (!info.isFile()) fail$2("STORAGE_INVALID", metadataField + "type");
			if (info.nlink !== 1 && info.nlink !== 0) fail$2("STORAGE_INVALID", metadataField + "links");
			if (info.uid !== uid()) fail$2("STORAGE_INVALID", metadataField + "owner");
			if ((info.mode & 63) !== 0) fail$2("STORAGE_INVALID", metadataField + "mode");
			if (info.nlink === 0 || info.ino !== before.ino || info.dev !== before.dev) {
				await handle.close();
				handle = void 0;
				if (replacements >= 2) fail$2("STORAGE_INVALID", "storage.read.changed");
				return await this.readBytes(path, replacements + 1);
			}
			return await handle.readFile();
		} catch (error) {
			if (!observed && replacements === 0 && missingFile(error)) return void 0;
			if (error instanceof VideoSettingsStoreError) throw error;
			fail$2("STORAGE_INVALID", "storage.read.io");
		} finally {
			await handle?.close().catch(() => {});
		}
	}
	historyDigests(value) {
		if (!record(value) || value.historySha256 === void 0 && value.historyShards === void 0) return [];
		const digests = value.historyShards === void 0 ? [value.historySha256] : value.historySha256 === void 0 && historyShards(value.historyShards) ? value.historyShards : [];
		if (!digests.length || !digests.every(revision) || !map(value.tasks) || Object.keys(value.tasks).length !== 0) fail$2("STORAGE_INVALID", "storage.history");
		return digests;
	}
	/** Verify every referenced shard on every read. Decode only when building a new view. */
	async readHistory(member, digests, decode) {
		const tasks = {};
		if (!digests.length) return tasks;
		const directory = join(member, "history");
		if (!await this.directory(directory, false)) fail$2("STORAGE_INVALID", "storage.history");
		for (const digest of digests) {
			const bytes = await this.readBytes(join(directory, `${digest}.json`));
			if (!bytes || createHash("sha256").update(bytes).digest("hex") !== digest) fail$2("STORAGE_INVALID", "storage.history");
			if (!decode) continue;
			try {
				const shard = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
				if (!map(shard) || Object.keys(shard).some((key) => Object.hasOwn(tasks, key))) fail$2("STORAGE_INVALID", "storage.history");
				Object.assign(tasks, shard);
			} catch (error) {
				if (error instanceof VideoSettingsStoreError) throw error;
				fail$2("STORAGE_INVALID", "storage.history");
			}
		}
		return tasks;
	}
	/** Fill shards in key order, so an unchanged run of tasks keeps its bytes and its file. */
	splitHistory(tasks) {
		const shards = [];
		let shard = {}, size = 3;
		for (const [key, task] of Object.entries(tasks).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
			const entry = Buffer.byteLength(`${JSON.stringify(key)}:${canonicalJson(task)},`);
			if (size > 3 && size + entry - 1 > this.historyShardBytes) {
				shards.push(this.bytes(shard));
				shard = {};
				size = 3;
			}
			shard[key] = task;
			size += entry;
		}
		shards.push(this.bytes(shard));
		return shards;
	}
	/** Persist task history separately; the main state carries only its immutable content hashes. */
	async writeHistory(member, state, assertCurrent) {
		const shards = Buffer.byteLength(canonicalJson(state.tasks)) + 1 > this.historyShardBytes ? this.splitHistory(state.tasks) : [this.bytes(state.tasks)];
		const directory = join(member, "history");
		await this.directory(directory, true);
		const digests = [];
		for (const bytes of shards) {
			const digest = createHash("sha256").update(bytes).digest("hex");
			const path = join(directory, `${digest}.json`);
			await this.locked(path, async () => {
				assertCurrent();
				const previous = await this.readBytes(path);
				if (previous && !previous.equals(bytes)) fail$2("STORAGE_INVALID", "storage.history");
				if (!previous) await this.commit(path, bytes, assertCurrent);
			});
			digests.push(digest);
		}
		const [first] = digests;
		return first !== void 0 && digests.length === 1 ? {
			...state,
			tasks: {},
			historySha256: first
		} : {
			...state,
			tasks: {},
			historyShards: digests
		};
	}
	/** A committed state owns only its current shards; older shards are reclaimable. */
	async pruneHistory(member, current) {
		const directory = join(member, "history");
		let names;
		try {
			names = await readdir(directory);
		} catch {
			recordPerformance("settings.history-cleanup-error");
			return;
		}
		for (const name of names) {
			if (!/^[a-f0-9]{64}\.json$/.test(name) || current.includes(name.slice(0, 64))) continue;
			const path = join(directory, name);
			try {
				const info = await lstat(path);
				if (info.isFile() && !info.isSymbolicLink()) await unlink(path);
			} catch {
				recordPerformance("settings.history-cleanup-error");
			}
		}
	}
	async load(path, borrow = false, rereads = 0) {
		let started = performance.now();
		const bytes = await this.readBytes(path);
		recordPerformance("settings.read", performance.now() - started);
		recordPerformance("settings.bytes", 0, bytes?.length ?? 0);
		if (bytes === void 0) {
			this.lastRead = void 0;
			return borrow ? immutable(initialState()) : initialState();
		}
		try {
			const cached = this.lastRead;
			let view;
			if (cached?.path === path && bytes.equals(cached.bytes)) {
				await this.readHistory(dirname(path), cached.history, false);
				recordPerformance("settings.cache-hit");
				view = cached.state;
			} else {
				started = performance.now();
				const decoded = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
				const history = this.historyDigests(decoded);
				if (record(decoded) && history.length) {
					decoded.tasks = await this.readHistory(dirname(path), history, true);
					delete decoded.historySha256;
					delete decoded.historyShards;
				}
				recordPerformance("settings.parse", performance.now() - started);
				started = performance.now();
				view = immutable(validateState(decoded));
				recordPerformance("settings.validate", performance.now() - started);
				this.lastRead = {
					path,
					bytes,
					history,
					state: view
				};
			}
			if (borrow) return view;
			started = performance.now();
			const copy = structuredClone(view);
			recordPerformance("settings.clone", performance.now() - started);
			return copy;
		} catch (error) {
			if (!(error instanceof VideoSettingsStoreError)) fail$2("STORAGE_INVALID", "storage.decode");
			if (error.field !== "storage.history" || rereads >= 2 || (await this.readBytes(path))?.equals(bytes)) throw error;
			return this.load(path, borrow, rereads + 1);
		}
	}
	bytes(value) {
		let bytes;
		try {
			bytes = Buffer.from(`${canonicalJson(value)}\n`);
		} catch {
			fail$2("STORAGE_INVALID", "storage.serialize");
		}
		return bytes;
	}
	async locked(path, operation) {
		let operationError;
		const started = performance.now();
		try {
			return await withFileLock(path, async () => {
				recordPerformance("settings.queue", performance.now() - started);
				try {
					return await operation();
				} catch (error) {
					operationError = error;
					throw error;
				}
			});
		} catch (error) {
			if (error === operationError) throw error;
			const code = error?.code;
			const safeCode = code === "FILE_LOCK_TIMEOUT" || typeof code === "string" && Object.hasOwn(constants.errno, code) ? code : void 0;
			fail$2("WRITE_FAILED", safeCode ? "storage.lock." + safeCode : "storage.lock");
		}
	}
	async commit(path, bytes, assertCurrent) {
		await this.readBytes(path);
		assertCurrent();
		try {
			await writeFileAtomic(path, bytes.toString("utf8"), {
				mode: 384,
				dirMode: 448,
				assertCurrent
			});
			const file = await open(path, constants$1.O_RDONLY | constants$1.O_NOFOLLOW);
			try {
				const stat = await file.stat(), current = await lstat(path);
				if (!stat.isFile() || stat.nlink !== 1 || stat.ino !== current.ino || stat.dev !== current.dev || !(await file.readFile()).equals(bytes)) fail$2("WRITE_FAILED");
				await file.sync();
			} finally {
				await file.close();
			}
			const directory = await open(dirname(path), constants$1.O_RDONLY | constants$1.O_NOFOLLOW);
			try {
				await directory.sync();
			} finally {
				await directory.close();
			}
			assertCurrent();
		} catch (error) {
			assertCurrent();
			const code = error?.code;
			const safeCode = code === "WRITE_FAILED" || typeof code === "string" && Object.hasOwn(constants.errno, code) ? code : void 0;
			fail$2("WRITE_FAILED", safeCode ? "storage.commit." + safeCode : "storage.commit");
		}
	}
	async read(ownerKey, assertCurrent) {
		assertCurrent();
		const member = await this.prepare(ownerKey, false);
		const state = await this.load(join(member, "state.json"));
		assertCurrent();
		return state;
	}
	/** Read-only authority view; every call still validates and reads the complete physical document. */
	async readAuthority(ownerKey, assertCurrent) {
		assertCurrent();
		const member = await this.prepare(ownerKey, false);
		const state = await this.load(join(member, "state.json"), true);
		assertCurrent();
		return state;
	}
	async update(ownerKey, assertCurrent, change) {
		assertCurrent();
		const member = await this.prepare(ownerKey, true);
		const path = join(member, "state.json");
		return this.locked(path, async () => {
			assertCurrent();
			const state = await this.load(path);
			assertCurrent();
			const hadRevision = state.authorityRevision !== void 0;
			const previousRevision = state.authorityRevision ?? 0, previousAuthority = authorityProjection(state);
			const previousDependencies = dependencyProjections(state), previousGenerations = { ...state.authorityGenerations };
			const result = await change(state);
			assertCurrent();
			state.defaultsRevision = styleSha256(state.styles);
			if (hadRevision) state.authorityRevision = previousRevision;
			else delete state.authorityRevision;
			state.authorityGenerations = previousGenerations;
			validateState(state);
			const changed = authorityProjection(state) !== previousAuthority;
			if (changed && previousRevision === Number.MAX_SAFE_INTEGER) fail$2("STORAGE_LIMIT");
			if (changed || hadRevision) state.authorityRevision = previousRevision + Number(changed);
			else delete state.authorityRevision;
			const currentDependencies = dependencyProjections(state);
			state.authorityGenerations = previousGenerations;
			for (const key of new Set([...previousDependencies.keys(), ...currentDependencies.keys()])) if (previousDependencies.get(key) !== currentDependencies.get(key)) state.authorityGenerations[key] = previousRevision + 1;
			const persisted = await this.writeHistory(member, state, assertCurrent);
			validateState(persisted);
			await this.commit(path, this.bytes(persisted), assertCurrent);
			await this.pruneHistory(member, "historyShards" in persisted ? persisted.historyShards : [persisted.historySha256]);
			assertCurrent();
			return result;
		});
	}
	/** Read an existing immutable member snapshot; missing evidence is never replaced with defaults. */
	async readSnapshot(ownerKey, assertCurrent, entry, task) {
		assertCurrent();
		if (!FILE_ID.test(entry.snapshotId)) fail$2("STORAGE_INVALID");
		const directory = join(await this.prepare(ownerKey, false), "snapshots");
		if (!await this.directory(directory, false)) return void 0;
		const bytes = await this.readBytes(join(directory, `${entry.snapshotId}.json`));
		assertCurrent();
		if (!bytes) return void 0;
		try {
			const snapshot = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
			const { sha256, ...unsigned } = snapshot;
			if (snapshot.id !== entry.snapshotId || snapshot.ownerKey !== ownerKey || snapshot.sessionId !== task.sessionId || snapshot.taskId !== task.taskId || snapshot.version !== entry.version || sha256 !== entry.snapshotSha256 || sha256 !== styleSha256(unsigned) || !revision(snapshot.defaultsRevision)) fail$2("SNAPSHOT_CHANGED");
			validateStyles(snapshot.styles);
			return snapshot;
		} catch {
			fail$2("SNAPSHOT_CHANGED");
		}
	}
	/** Same snapshot id is idempotent only for identical bytes; the result hash is the file hash. */
	async writeSnapshot(ownerKey, assertCurrent, id, snapshot) {
		assertCurrent();
		if (typeof id !== "string" || !FILE_ID.test(id) || !record(snapshot) || snapshot.id !== id || snapshot.ownerKey !== ownerKey) fail$2("STORAGE_INVALID");
		const { sha256, ...unsigned } = snapshot;
		if (!revision(sha256) || sha256 !== styleSha256(unsigned)) fail$2("STORAGE_INVALID");
		validateStyles(snapshot.styles);
		const bytes = this.bytes(snapshot);
		const directory = join(await this.prepare(ownerKey, true), "snapshots");
		await this.directory(directory, true);
		const path = join(directory, `${id}.json`);
		return this.locked(path, async () => {
			assertCurrent();
			const previous = await this.readBytes(path);
			assertCurrent();
			if (previous && !previous.equals(bytes)) fail$2("SNAPSHOT_CONFLICT");
			if (!previous) await this.commit(path, bytes, assertCurrent);
			assertCurrent();
			return {
				path,
				sha256: createHash("sha256").update(bytes).digest("hex")
			};
		});
	}
};
//#endregion
//#region lib/types/selection-plan-contract.js
const PLAN_LIMITS = Object.freeze({
	ranges: 1e3,
	reason: 4096,
	corrections: 1e3,
	sentences: 2e4,
	contextCorrections: 1e3
});
const PLAN_KEYS = Object.freeze({
	speechPlan: Object.freeze({
		required: [
			"attemptId",
			"transcriptSha256",
			"ranges",
			"reason"
		],
		optional: [
			"dialogue",
			"cover",
			"platformCopy"
		]
	}),
	visualPlan: Object.freeze({
		required: [
			"basis",
			"attemptId",
			"ranges",
			"reason",
			"evidenceFrames"
		],
		optional: [
			"dialogue",
			"cover",
			"platformCopy"
		]
	}),
	selectionSource: Object.freeze({
		required: [
			"operationId",
			"attemptId",
			"transcriptSha256",
			"ranges"
		],
		optional: ["dialogue"]
	}),
	dialogue: Object.freeze({
		required: [
			"task",
			"operationId",
			"sourceSha256",
			"wavSha256",
			"coordinateSystem",
			"corrections",
			"sentences"
		],
		optional: ["coverage", "contextProposalCount"]
	}),
	correctionEvidence: Object.freeze({
		required: ["kind", "note"],
		optional: ["context"]
	})
});
const CONTROL = /[\u0000-\u001f\u007f]/u;
const HASH = /^[a-f0-9]{64}$/u;
const object$1 = (value) => !!value && typeof value === "object" && !Array.isArray(value);
const has = (value, key) => Object.hasOwn(value ?? {}, key);
const text = (value, max) => typeof value === "string" && value.trim().length > 0 && value.length <= max && !CONTROL.test(value);
const coverText = (value) => typeof value === "string" && value.trim().length > 0 && value.length <= 4096 && !/[\u0000-\u0009\u000b-\u001f\u007f]/u.test(value);
const CONTEXT_KINDS = [
	"COMMON_WORD",
	"PROTECTED_ENTITY",
	"AMOUNT",
	"UNCERTAIN"
];
function isPlanRejection(error) {
	return error?.planRejection === true || error?.dialogueRejection === true;
}
function planRejectionError(code, field, reason, { expected, hint, details, execution = "NOT_STARTED" } = {}) {
	const message = String(reason).slice(0, 600);
	return Object.assign(/* @__PURE__ */ new Error(`${code}：${message}`), {
		code,
		field,
		expected: expected ?? `按共享计划校验规则修正 ${field}`,
		hint: hint ?? "未开始制作。保留原任务、原 operationId 和其他已验证内容，只修正指出的字段后重新提交。",
		retryable: true,
		execution: { state: execution },
		planRejection: true,
		planField: field,
		planReason: message,
		...code === "DIALOGUE_PLAN_INVALID" ? {
			dialogueRejection: true,
			dialogueReason: message
		} : {},
		...details ? { details } : {}
	});
}
const reject = (code, field, reason, options) => {
	throw planRejectionError(code, field, reason, options);
};
function checkPlanKeys(value, keys, label, code = "SELECTION_PLAN_INVALID") {
	if (!object$1(value)) reject(code, label, `${label} 须为对象`);
	const allowed = [...keys.required, ...keys.optional];
	const extra = Object.keys(value).filter((key) => !allowed.includes(key));
	const missing = keys.required.filter((key) => !has(value, key));
	if (extra.length || missing.length) reject(code, label, "字段不符" + (extra.length ? `，多出 ${extra.join("、")}` : "") + (missing.length ? `，缺少 ${missing.join("、")}` : ""));
}
function checkPlanRanges(ranges, { durationSeconds = Infinity, words = null, field = "selectionPlan.ranges", code = "SELECTION_PLAN_INVALID" } = {}) {
	if (!Array.isArray(ranges) || !ranges.length || ranges.length > PLAN_LIMITS.ranges) reject(code, field, "ranges 须为 1 至 1000 段");
	let end = 0;
	for (const [index, range] of ranges.entries()) {
		checkPlanKeys(range, {
			required: ["startSeconds", "endSeconds"],
			optional: []
		}, `${field}[${index}]`, code);
		if (!Number.isFinite(range.startSeconds) || !Number.isFinite(range.endSeconds)) reject(code, `${field}[${index}]`, "起止秒数须为有限数值");
		if (range.startSeconds < end) reject(code, `${field}[${index}].startSeconds`, `早于上一段结束 ${end} 秒`);
		if (range.endSeconds <= range.startSeconds) reject(code, `${field}[${index}].endSeconds`, "结束须晚于开始");
		if (Number.isFinite(durationSeconds) && range.endSeconds > durationSeconds + 1e-8) reject(code, `${field}[${index}].endSeconds`, `结束 ${range.endSeconds} 秒超出素材时长 ${durationSeconds.toFixed(3)} 秒`);
		if (words) {
			for (const word of words) if ([range.startSeconds, range.endSeconds].some((edge) => word.startSeconds < edge && edge < word.endSeconds)) reject(code === "SELECTION_PLAN_INVALID" ? "SELECTION_CROSSES_WORD" : code, `${field}[${index}]`, `切进词 ${word.wordIndex}「${word.text}」（${word.startSeconds}—${word.endSeconds} 秒），须放在词与词之间`);
		}
		end = range.endSeconds;
	}
}
function visualFullSourceProjection(request, selected, plan) {
	const clip = request?.clip, ingest = selected?.ingest, clock = ingest?.clock, normalization = ingest?.normalization;
	const receipt = normalization?.receipt, timeline = receipt?.parameters?.timeline, audio = receipt?.audioEvidence;
	const video = receipt?.sourceClockEvidence?.duration, rate = clock?.frameRate, range = plan?.ranges?.[0];
	if (plan?.basis !== "VISUAL_FRAMES" || plan.ranges?.length !== 1 || range?.startSeconds !== 0 || clip?.startSeconds !== 0 || normalization?.mode !== "timeline-cfr" || receipt?.mode !== "timeline-cfr" || receipt?.result?.status !== "VERIFIED" || timeline?.policy !== "COMMON_TIMELINE_NATIVE_PCM_PRESERVED" || timeline.videoPrefixFrames !== 0 || timeline.audioPrefixSamples !== 0 || typeof timeline.commonOrigin !== "string" || !/^[-]?\d+(?:\/[1-9]\d*)?$/.test(timeline.commonOrigin) || timeline.sourceOrigins?.videoFirst !== timeline.commonOrigin || timeline.sourceOrigins?.audioFirst !== timeline.commonOrigin || audio?.originalSamplesPreserved !== true || audio.paddingVerified !== true || !Number.isSafeInteger(audio.sourceSampleFrames) || audio.sourceSampleFrames < 1 || !Number.isSafeInteger(audio.nativeAudioRate) || audio.nativeAudioRate < 1 || audio.sourceSampleFrames !== timeline.sourceSampleFrames || audio.nativeAudioRate !== receipt.parameters.nativeAudioRate || !Number.isSafeInteger(video?.numerator) || video.numerator < 1 || !Number.isSafeInteger(video?.denominator) || video.denominator < 1 || !Number.isSafeInteger(clock?.frameCount) || clock.frameCount < 1 || clock.frameCount !== timeline.workingFrames || !Number.isSafeInteger(rate?.numerator) || rate.numerator < 1 || !Number.isSafeInteger(rate?.denominator) || rate.denominator < 1 || clock.durationSeconds !== clock.frameCount * rate.denominator / rate.numerator || clock.videoOriginSeconds !== 0 || receipt.clockId !== clock.id || receipt.workingClockEvidence?.frameCount !== clock.frameCount || receipt.workingClock?.frameRate?.numerator !== rate.numerator || receipt.workingClock.frameRate.denominator !== rate.denominator || receipt.sourceSha256 !== ingest.originalSource?.sha256 || receipt.workingSha256 !== ingest.workingSource?.sha256 || !HASH.test(receipt.sourceSha256 ?? "") || !HASH.test(receipt.workingSha256 ?? "") || request.source?.path !== ingest.originalSource.path || request.source.sha256 !== ingest.originalSource.sha256 || selected.source?.path !== ingest.workingSource.path || selected.source.sha256 !== ingest.workingSource.sha256) return;
	const sourceEnd = Math.max(video.numerator / video.denominator, audio.sourceSampleFrames / audio.nativeAudioRate);
	if (clip.endSeconds !== sourceEnd || sourceEnd > clock.durationSeconds || !Number.isFinite(range.endSeconds) || range.endSeconds < sourceEnd || range.endSeconds > clock.durationSeconds) return;
	const full = {
		startSeconds: 0,
		endSeconds: clock.durationSeconds
	};
	return {
		clip: full,
		ranges: [{ ...full }]
	};
}
/** Apply task-material wording, retaining CONTEXT_ONLY rather than claiming audio review. */
function contextCorrectionApplies(original, replacement, context) {
	if (context !== "COMMON_WORD" && context !== "PROTECTED_ENTITY") return false;
	const han = /^[\u{3007}\u{3400}-\u{4dbf}\u{4e00}-\u{9fff}\u{f900}-\u{faff}\u{20000}-\u{3134f}]+$/u;
	const before = [...original], after = [...replacement];
	if (!han.test(original) || !han.test(replacement) || before.length < 1 || before.length > 4 || before.length !== after.length) return false;
	let changes = 0;
	for (let index = 0; index < before.length; index++) {
		if (before[index] === after[index]) continue;
		if ("不没未无别非莫勿否".includes(before[index]) || "不没未无别非莫勿否".includes(after[index]) || "〇零一二两三四五六七八九十百千万亿".includes(after[index])) return false;
		changes++;
	}
	return changes >= 1 && changes <= 2;
}
function checkDialoguePlan(plan, context, words, ranges) {
	checkPlanKeys(plan, PLAN_KEYS.dialogue, "selectionPlan.dialogue", "DIALOGUE_PLAN_INVALID");
	checkPlanKeys(plan.task, {
		required: ["sessionId", "taskId"],
		optional: []
	}, "selectionPlan.dialogue.task", "DIALOGUE_PLAN_INVALID");
	if (plan.task.sessionId !== context.task.sessionId || plan.task.taskId !== context.task.taskId) reject("DIALOGUE_PLAN_INVALID", "selectionPlan.dialogue.task", "task 须与原准备一致");
	for (const key of [
		"operationId",
		"sourceSha256",
		"wavSha256"
	]) if (plan[key] !== context[key]) reject("DIALOGUE_PLAN_INVALID", `selectionPlan.dialogue.${key}`, `${key} 须与原准备一致`);
	if (plan.coordinateSystem !== "SOURCE_WAV_ABSOLUTE_SECONDS") reject("DIALOGUE_PLAN_INVALID", "selectionPlan.dialogue.coordinateSystem", "coordinateSystem 须为 SOURCE_WAV_ABSOLUTE_SECONDS");
	if (!Array.isArray(plan.corrections) || plan.corrections.length > PLAN_LIMITS.corrections) reject("DIALOGUE_PLAN_INVALID", "selectionPlan.dialogue.corrections", "corrections 须为至多 1000 项的数组");
	if (!Array.isArray(plan.sentences) || !plan.sentences.length || plan.sentences.length > PLAN_LIMITS.sentences) reject("DIALOGUE_PLAN_INVALID", "selectionPlan.dialogue.sentences", "sentences 须为 1 至 20000 段的数组");
	const coverage = plan.coverage === void 0 ? "all-words" : plan.coverage;
	if (!["all-words", "selected-ranges"].includes(coverage)) reject("DIALOGUE_PLAN_INVALID", "selectionPlan.dialogue.coverage", "coverage 只能是 all-words 或 selected-ranges");
	const wordCount = words?.length ?? plan.sentences.reduce((max, sentence) => Math.max(max, Number.isSafeInteger(sentence.lastWordIndex) ? sentence.lastWordIndex + 1 : 0), 0);
	let expected = coverage === "selected-ranges" && !words ? [...new Set(plan.sentences.flatMap((sentence) => Number.isSafeInteger(sentence.firstWordIndex) && Number.isSafeInteger(sentence.lastWordIndex) ? Array.from({ length: Math.max(0, sentence.lastWordIndex - sentence.firstWordIndex + 1) }, (_, offset) => sentence.firstWordIndex + offset) : []))].sort((a, b) => a - b) : Array.from({ length: wordCount }, (_, index) => index);
	if (coverage === "selected-ranges") {
		checkPlanRanges(ranges, {
			words,
			field: "selectionPlan.ranges",
			code: "DIALOGUE_PLAN_INVALID"
		});
		if (words) expected = expected.filter((index) => ranges.some((range) => range.startSeconds <= words[index].startSeconds && words[index].endSeconds <= range.endSeconds));
	}
	if (!expected.length) reject("DIALOGUE_PLAN_INVALID", "selectionPlan.ranges", "没有完整保留的词");
	let next = 0;
	for (const [sentenceIndex, sentence] of plan.sentences.entries()) {
		checkPlanKeys(sentence, {
			required: ["firstWordIndex", "lastWordIndex"],
			optional: []
		}, `selectionPlan.dialogue.sentences[${sentenceIndex}]`, "DIALOGUE_PLAN_INVALID");
		if (!Number.isSafeInteger(sentence.firstWordIndex) || !Number.isSafeInteger(sentence.lastWordIndex) || sentence.firstWordIndex < 0 || sentence.lastWordIndex < sentence.firstWordIndex || sentence.lastWordIndex >= wordCount) reject("DIALOGUE_PLAN_INVALID", `selectionPlan.dialogue.sentences[${sentenceIndex}]`, `词索引须为 0 至 ${wordCount - 1} 的整数，且 lastWordIndex 不小于 firstWordIndex`);
		for (let index = sentence.firstWordIndex; index <= sentence.lastWordIndex; index++) if (expected[next++] !== index) {
			const wanted = expected[next - 1] ?? "无";
			reject("DIALOGUE_PLAN_INVALID", `selectionPlan.dialogue.sentences[${sentenceIndex}]`, `${coverage} 须连续覆盖 ${expected.length} 个词（all-words 为全部 ${wordCount} 个词，selected-ranges 为保留的 ${expected.length} 个词）；第 ${next - 1} 个位置给出词 ${index}，此处应为 ${wanted}`);
		}
	}
	if (next !== expected.length) reject("DIALOGUE_PLAN_INVALID", "selectionPlan.dialogue.sentences", `${coverage} 分句只覆盖到第 ${next} 个，缺少从词 ${expected[next] ?? "末尾"} 起`);
	const allowed = new Set(expected), replacements = [], seen = /* @__PURE__ */ new Set();
	const currentContextual = plan.corrections.filter((change) => change?.evidence?.kind === "CONTEXT_ONLY" && change.text !== change.originalText).length;
	const contextual = plan.contextProposalCount ?? currentContextual;
	if (!Number.isSafeInteger(contextual) || contextual < currentContextual || contextual > 1e3) reject("DIALOGUE_PLAN_INVALID", "selectionPlan.dialogue.contextProposalCount", `contextProposalCount 须为不小于本次 CONTEXT_ONLY 改动数（${currentContextual}）且不大于 1000 的整数`);
	for (const [changeIndex, change] of plan.corrections.entries()) {
		const field = `selectionPlan.dialogue.corrections[${changeIndex}]`;
		checkPlanKeys(change, {
			required: [
				"wordIndex",
				"originalText",
				"text",
				"evidence"
			],
			optional: []
		}, field, "DIALOGUE_PLAN_INVALID");
		checkPlanKeys(change.evidence, PLAN_KEYS.correctionEvidence, `${field}.evidence`, "DIALOGUE_PLAN_INVALID");
		const index = change.wordIndex;
		if (!Number.isSafeInteger(index) || !allowed.has(index)) reject("DIALOGUE_PLAN_INVALID", `${field}.wordIndex`, "wordIndex 须指向本次保留的词");
		if (seen.has(index)) reject("DIALOGUE_PLAN_INVALID", `${field}.wordIndex`, `wordIndex ${index} 重复`);
		if (words && change.originalText !== words[index].text) reject("DIALOGUE_PLAN_INVALID", `${field}.originalText`, `originalText 须等于分页中词 ${index} 的完整原文「${words[index].text}」，收到「${change.originalText}」；整词单位（含合并词）不能只校对其中一部分`);
		if (!words && !text(change.originalText, 4096)) reject("DIALOGUE_PLAN_INVALID", `${field}.originalText`, "originalText 须为 1 至 4096 字且不含控制字符");
		if (!text(change.text, 120)) reject("DIALOGUE_PLAN_INVALID", `${field}.text`, "text 须为 1 至 120 字且不含控制字符");
		if (!text(change.evidence.note, 1024)) reject("DIALOGUE_PLAN_INVALID", `${field}.evidence.note`, "note 须为 1 至 1024 字且不含控制字符");
		if (![
			"AUDIO_REVIEW",
			"USER_CONFIRMED",
			"CONTEXT_ONLY"
		].includes(change.evidence.kind)) reject("DIALOGUE_PLAN_INVALID", `${field}.evidence.kind`, "不支持的证据类型");
		if (change.evidence.context !== void 0 && (change.evidence.kind !== "CONTEXT_ONLY" || !CONTEXT_KINDS.includes(change.evidence.context))) reject("DIALOGUE_PLAN_INVALID", `${field}.evidence.context`, "evidence.context 只用于 CONTEXT_ONLY，且须为 COMMON_WORD、PROTECTED_ENTITY、AMOUNT 或 UNCERTAIN");
		seen.add(index);
		if (change.text !== change.originalText && (change.evidence.kind !== "CONTEXT_ONLY" || contextual <= PLAN_LIMITS.contextCorrections && contextCorrectionApplies(change.originalText, change.text, change.evidence.context))) replacements.push({
			wordIndex: index,
			text: change.text
		});
	}
	return words ? replacements : null;
}
function checkSelectionPlan(plan, { attemptId, durationSeconds, words } = {}) {
	const visual = plan?.basis === "VISUAL_FRAMES";
	checkPlanKeys(plan, visual ? PLAN_KEYS.visualPlan : PLAN_KEYS.speechPlan, "selectionPlan");
	if (attemptId !== void 0 && plan.attemptId !== attemptId) reject("SELECTION_PLAN_INVALID", "selectionPlan.attemptId", `当前准备的尝试「${attemptId}」；收到「${plan.attemptId}」`);
	if (!text(plan.reason, PLAN_LIMITS.reason)) reject("SELECTION_PLAN_INVALID", "selectionPlan.reason", "reason 须为 1 至 4096 字且不含控制字符");
	if (visual) {
		if (plan.basis !== "VISUAL_FRAMES" || !Array.isArray(plan.evidenceFrames) || !plan.evidenceFrames.length || plan.evidenceFrames.length > 6) reject("SELECTION_PLAN_INVALID", "selectionPlan.evidenceFrames", "evidenceFrames 须为 1 至 6 个已呈现帧");
	} else if (!HASH.test(plan.transcriptSha256 ?? "")) reject("SELECTION_PLAN_INVALID", "selectionPlan.transcriptSha256", "transcriptSha256 须为当前转写的 64 位小写 SHA-256");
	checkPlanRanges(plan.ranges, {
		durationSeconds,
		words,
		field: "selectionPlan.ranges"
	});
	if (plan.cover !== void 0) {
		if (!object$1(plan.cover) || !Object.keys(plan.cover).length || Object.keys(plan.cover).some((key) => ![
			"title",
			"subtitle",
			"frame"
		].includes(key))) reject("SELECTION_COVER_INVALID", "selectionPlan.cover", "cover 只含 title、subtitle、frame，且至少一项");
		for (const key of ["title", "subtitle"]) if (plan.cover[key] !== void 0 && !coverText(plan.cover[key])) reject("SELECTION_COVER_INVALID", `selectionPlan.cover.${key}`, `${key} 须为 1 至 4096 字，可含换行 LF，不含其他控制字符`);
	}
	if (plan.platformCopy !== void 0 && (!object$1(plan.platformCopy) || !Object.keys(plan.platformCopy).length) || plan.platformCopy && Object.keys(plan.platformCopy).some((key) => ![
		"douyin",
		"wechat_channels",
		"kuaishou"
	].includes(key))) reject("SELECTION_PLAN_INVALID", "selectionPlan.platformCopy", "platformCopy 至少包含一个受支持平台的文案");
}
/** Keep the approved line boundaries when an older caller corrects words inside a line. */
function reconcileSubtitleCueWords(lines, changes, words) {
	const edits = new Map(changes.map((change) => [change.wordIndex, change.text]));
	const letters = (value) => Array.from(value).filter((c) => !/[\p{P}\s]/u.test(c));
	return lines.map((row) => {
		const touched = changes.filter((change) => change.wordIndex >= row.wordIndex && change.wordIndex <= row.endWordIndex);
		if (!touched.length) return row;
		const raw = words.slice(row.wordIndex, row.endWordIndex + 1);
		if (raw.length !== row.endWordIndex - row.wordIndex + 1 || raw.some((text) => typeof text !== "string")) throw Object.assign(Error("SUBTITLE_CUE_TIMELINE_INVALID"), { code: "SUBTITLE_CUE_TIMELINE_INVALID" });
		let text;
		if (touched.length === raw.length || raw.join("") === row.text) text = raw.map((word, i) => edits.get(row.wordIndex + i) ?? word).join("");
		else {
			const visible = Array.from(row.text), offsets = [];
			visible.forEach((c, index) => {
				if (!/[\p{P}\s]/u.test(c)) offsets.push(index);
			});
			if (letters(raw.join("")).join("") !== letters(row.text).join("")) throw Object.assign(Error("SUBTITLE_SENTENCE_REVISION_REQUIRED"), { code: "SUBTITLE_SENTENCE_REVISION_REQUIRED" });
			let end = offsets.length;
			for (let i = raw.length - 1; i >= 0; i--) {
				const start = end - letters(raw[i]).length, replacement = edits.get(row.wordIndex + i);
				if (replacement !== void 0) {
					if (start === end) throw Object.assign(Error("SUBTITLE_SENTENCE_REVISION_REQUIRED"), { code: "SUBTITLE_SENTENCE_REVISION_REQUIRED" });
					visible.splice(offsets[start], offsets[end - 1] - offsets[start] + 1, replacement);
				}
				end = start;
			}
			text = visible.join("");
		}
		return {
			...row,
			text
		};
	});
}
//#endregion
//#region lib/types/validation.js
/** Safe user-input failures. Durable identity, reservation and result errors never become retry grants. */
var RequestValidationError = class extends Error {
	field;
	expected;
	hint;
	code = "INVALID_REQUEST";
	received_type;
	constructor(field, expected, hint = "按 expected 修正该字段后，使用原操作标识重试。") {
		super("请求参数不符合要求。");
		this.field = field;
		this.expected = expected;
		this.hint = hint;
	}
};
function receivedType(value) {
	return value === void 0 ? "missing" : value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "number" ? Number.isInteger(value) ? "integer" : "number" : [
		"boolean",
		"string",
		"object"
	].includes(typeof value) ? typeof value : void 0;
}
function requestValue(request, field) {
	return field.replace(/^request\.?/, "").replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean).reduce((v, k) => v !== null && typeof v === "object" ? v[k] : void 0, request);
}
function invalidField(field, expected, ...received) {
	throw Object.assign(new RequestValidationError(field, expected), received.length ? { received_type: receivedType(received[0]) } : {});
}
/** Same 4096 Unicode-scalar/LF contract as the worker; no raw value is returned. */
function validateContentText(value, field, nonempty = false, recoveryOnly = false) {
	if (!recoveryOnly && field.endsWith(".subtitle") && typeof value === "string" && Array.from(value).length > 10) invalidField(field, "封面副标题最多 10 个字，标点、空格和换行均计数", value);
	if (typeof value !== "string" || nonempty && !value.trim() || Array.from(value).length > 4096 || /[\u0000-\u0009\u000b-\u001f\u007f\ud800-\udfff]/u.test(value)) invalidField(field, "最多 4096 个 Unicode 字符；只允许换行符 LF，不含其他控制字符或未配对代理字符", value);
}
const branches = [
	...videoSettingsParameters.properties.request.oneOf,
	videoSettingsRenderParameters.properties.request,
	...videoSettingsUiParameters
];
const requestActions = branches.map((branch) => branch.properties.action.const);
const branchFor = (action) => branches.find((branch) => branch.properties.action.const === action);
const preFreezeHash = z.string().regex(/^[a-f0-9]{64}$/u);
const preFreezePin = z.strictObject({
	path: z.string().refine((path) => isAbsolute(path) && resolve(path) === path),
	sha256: preFreezeHash
});
const frozenVideo = preFreezePin.extend({ kind: z.literal("video") });
const originalSourceAccess = z.object({
	source: preFreezePin.extend({
		kind: z.enum(["video", "image"]),
		frameSeconds: z.number().nonnegative().optional()
	}),
	lockedDialogue: preFreezePin.optional(),
	snapshot: z.object({
		sessionId: z.string().min(1),
		draftRefs: z.array(z.object({ draftId: z.string().min(1) })),
		sourceBinding: z.union([
			z.strictObject({ sourceId: z.string().min(1) }),
			z.strictObject({ sessionId: z.string().min(1) }),
			z.strictObject({ sampleId: z.string().min(1) })
		]).optional(),
		composition: z.object({
			source: frozenVideo,
			output: frozenVideo,
			input: z.object({ clips: z.array(z.object({ source: frozenVideo })) })
		}).optional(),
		ingest: z.object({
			workingSource: frozenVideo,
			originalSource: frozenVideo
		}).optional()
	})
});
/** Parse only the source-grant fields consulted when reusing a pinned original cover request.
* @param value JSON decoded from the pinned Host request.
* @returns The original source and snapshot grant, or null if malformed.
*/
function readCoverSourceAccess(value) {
	const parsed = originalSourceAccess.safeParse(value);
	return parsed.success ? parsed.data : null;
}
const preFreezeIndex = z.number().int().nonnegative();
const preFreezeRevision = z.strictObject({
	originalMaster: preFreezePin,
	baseTranscriptRefs: z.array(preFreezePin),
	replacements: z.array(z.strictObject({
		wordIndex: preFreezeIndex,
		text: z.string()
	}))
});
const preFreezeDisplay = z.strictObject({
	schemaVersion: z.literal(1),
	basis: z.enum(["TRANSCRIPT_WORDS", "AUTHORED_CUES"]),
	bindingSha256: preFreezeHash,
	units: z.array(z.strictObject({
		sourceIndex: preFreezeIndex,
		sourceSha256: preFreezeHash,
		text: z.string(),
		layers: z.array(z.strictObject({
			trackId: z.string(),
			text: z.string()
		})).optional()
	}))
});
function isRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
const subtitleSourceV1Field = "subtitleProvenance";
/** Recognize a recorded cue source in both live and stored renderer input. */
function isSubtitleSource(value) {
	return value === "ASR" || value === "SUBTITLE_FILE" || value === "USER_EDITED";
}
function isPreFreezeContent(value) {
	if (!isRecord(value) || "transcriptRefs" in value) return false;
	const { transcripts, [subtitleSourceV1Field]: subtitleSource, wechatTitleDraft, ...content } = value;
	if (wechatTitleDraft !== void 0 && wechatTitleDraft !== true || subtitleSource !== void 0 && !isSubtitleSource(subtitleSource) || transcripts !== void 0 && !z.array(preFreezePin).safeParse(transcripts).success) return false;
	const schema = branchFor("render")?.properties.content;
	return schema !== void 0 && validateJsonSchemaValue(schema, {
		...content,
		...transcripts === void 0 ? {} : { transcriptRefs: transcripts }
	}).length === 0;
}
const preFreezeFields = z.object({
	source: preFreezePin.extend({
		kind: z.enum(["image", "video"]),
		frameSeconds: z.number().nonnegative().optional()
	}),
	runtime: z.strictObject({
		ffmpeg: preFreezePin,
		ffprobe: preFreezePin
	}),
	content: z.custom(isPreFreezeContent),
	clip: z.strictObject({
		startSeconds: z.number().nonnegative(),
		endSeconds: z.number()
	}).refine((clip) => clip.endSeconds > clip.startSeconds).nullish(),
	subtitleRevision: preFreezeRevision.nullish(),
	subtitleDisplay: preFreezeDisplay.nullish()
});
/** Validate final renderer inputs persisted before a Host request was written.
* @param intent Original member-ledger intent.
* @returns Whether the frozen values can be read with the renderer field types.
*/
function hasPreFreezeFields(intent) {
	return preFreezeFields.safeParse(intent).success;
}
/** Reuse the public schema for field locations; never return input values. */
function schemaPaths(node, path, result = /* @__PURE__ */ new Set()) {
	result.add(path);
	if (node.oneOf) for (const child of node.oneOf) schemaPaths(child, path, result);
	if (node.properties) for (const [key, child] of Object.entries(node.properties)) schemaPaths(child, path + "." + key, result);
	if (node.items) schemaPaths(node.items, path + "[]", result);
	return result;
}
function validationField(action, field) {
	const branch = branchFor(action);
	if (!branch || field.length > 240) return "request";
	const paths = schemaPaths(branch, "request"), normalized = field.replace(/\[\d+\]/gu, "[]");
	if (paths.has(normalized)) return field;
	const dot = field.lastIndexOf("."), parent = field.slice(0, dot), key = field.slice(dot + 1);
	if (paths.has(parent.replace(/\[\d+\]/gu, "[]"))) return /^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(key) && !/secret|token|password|credential|authorization|api_?key/iu.test(key) ? field : parent;
	return "request";
}
function validateRequest(request, tool) {
	const reject = (field, expected) => invalidField(field, expected, requestValue(request, field));
	if (tool && (!tool.args || typeof tool.args !== "object" || Array.isArray(tool.args) || Object.keys(tool.args).join() !== "request")) reject("request", "仅包含 request 对象的工具参数");
	const branch = branchFor(requestValue(request, "request.action"));
	if (!branch || !request) reject("request.action", requestActions.join(" | "));
	if (tool && (tool.name === "video_settings_render" ? request.action !== "render" : request.action === "render")) reject("request.action", tool.name === "video_settings_render" ? "render" : "使用 video_settings_render 执行 render");
	const violation = validateJsonSchemaValue(branch, request, "request")[0];
	if (violation) {
		const match = /"([^"]*)"/u.exec(violation);
		const field = validationField(request.action, match?.[1] ?? "request");
		if (request.action === "patchDraft" && field === "request.patch.color") {
			const color = requestValue(request, "request.patch.color");
			if (color && typeof color === "object" && !Array.isArray(color) && (["auto", "custom"].includes(color.mode ?? "") || [
				"brightness",
				"contrast",
				"saturation"
			].some((key) => Object.hasOwn(color, key)))) throw Object.assign(/* @__PURE__ */ new Error("EDIT_COLOR_ORIGINAL_ONLY"), { code: "EDIT_COLOR_ORIGINAL_ONLY" });
		}
		reject(field, (violation.startsWith("missing required property") ? "必填字段" : violation.includes("not a declared property") ? "只包含该 action 声明的字段" : violation.includes("oneOf branch") ? "恰好一种声明的结构，不能混用不同分支" : violation.slice((match?.index ?? -1) + (match?.[0].length ?? 0)).trim()) || "符合该 action 的参数结构");
	}
	const r = request;
	const text = (value, field, max = 512) => {
		if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) reject(field, "非空字符串，最多 " + String(max) + " 字符且不含控制字符");
	};
	const positive = (value, field) => {
		if (!Number.isSafeInteger(value) || value < 1) reject(field, "正的安全整数");
	};
	const file = (value, field) => {
		if (typeof value.path !== "string" || !isAbsolute(value.path) || resolve(value.path) !== value.path || value.path.includes("\0")) reject(field + ".path", "规范的绝对文件路径");
		if (typeof value.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(value.sha256)) reject(field + ".sha256", "实际文件的 64 位小写 SHA-256");
	};
	const ref = "ref" in r ? r.ref : void 0;
	if (ref) {
		text(ref.draftId, "request.ref.draftId");
		positive(ref.version, "request.ref.version");
	}
	const task = "task" in r ? r.task : void 0;
	if (task) {
		text(task.sessionId, "request.task.sessionId");
		text(task.taskId, "request.task.taskId");
	}
	for (const key of [
		"operationId",
		"expectedAttemptId",
		"expectedRevision",
		"previewId",
		"receiptId",
		"sessionId",
		"contextSessionId",
		"draftId"
	]) {
		const value = requestValue(r, "request." + key);
		if (value !== void 0) text(value, "request." + key);
	}
	const draftRefs = "draftRefs" in r ? r.draftRefs : void 0;
	if (draftRefs) for (const [index, draft] of draftRefs.entries()) {
		text(draft.draftId, "request.draftRefs[" + String(index) + "].draftId");
		positive(draft.version, "request.draftRefs[" + String(index) + "].version");
	}
	const redoOfVersion = "redoOfVersion" in r ? r.redoOfVersion : void 0;
	if (redoOfVersion !== void 0) positive(redoOfVersion, "request.redoOfVersion");
	const outputDirectory = "outputDirectory" in r ? r.outputDirectory : void 0;
	if (outputDirectory !== void 0) {
		text(outputDirectory, "request.outputDirectory");
		if (!isAbsolute(outputDirectory) || resolve(outputDirectory) !== outputDirectory) reject("request.outputDirectory", "规范的绝对目录路径");
	}
	const listed = "targets" in r ? r.targets : void 0;
	const target = "target" in r ? r.target : void 0;
	const targets = listed ?? (target ? [target] : []);
	if (listed && (listed.length < 1 || listed.length > 10)) reject("request.targets", "1 至 10 个目标");
	targets.forEach((target, index) => {
		try {
			validateTarget(target);
		} catch {
			reject(listed ? "request.targets[" + String(index) + "]" : "request.target", "有效的字幕比例、剪辑、生成或平台封面目标");
		}
	});
	if (r.action === "render" && targets.filter((target) => target.kind === "subtitle").length > 1) reject("request.targets", "一次制作最多一个字幕比例");
	if (r.action === "render" && targets.some((target) => target.kind === "generation")) reject("request.targets", "本地字幕、剪辑或封面；生成方案使用 inspectPlan");
	if (r.action === "render" && r.sourceCopy && (targets.length !== 1 || targets[0]?.kind !== "editing" || Object.keys(targets[0]).join(",") !== "kind" || !r.content.platformCopy || !Object.keys(r.content.platformCopy).length || Object.keys(r.content).some((key) => ![
		"title",
		"subtitle",
		"platformCopy"
	].includes(key)) || [
		"draftRefs",
		"clip",
		"sourceTracks",
		"sourcePlan",
		"selectionSources",
		"selectionGoal",
		"selectionPlan",
		"dialogueReview",
		"redoOfVersion",
		"asrLanguage"
	].some((key) => requestValue(r, "request." + key) !== void 0))) reject("request.sourceCopy", "仅完整原视频和发布文案，不包含草稿、选段、字幕、合成或重做设置");
	const source = "source" in r ? r.source : void 0;
	if (source) {
		if ("path" in source) file(source, "request.source");
		else if ("sourceId" in source) text(source.sourceId, "request.source.sourceId");
		else text(source.sampleId, "request.source.sampleId");
		const frame = "frameSeconds" in source ? source.frameSeconds : void 0;
		if (frame !== void 0 && (!Number.isFinite(frame) || frame < 0)) reject("request.source.frameSeconds", "大于或等于 0 的有限秒数");
	}
	const sourceTracks = "sourceTracks" in r ? r.sourceTracks : void 0;
	if (sourceTracks && (!Object.keys(sourceTracks).length || Object.values(sourceTracks).some((value) => !Number.isSafeInteger(value) || value < 1 || value > 1024))) reject("request.sourceTracks", "video 或 audio 为从1开始的轨道序号");
	const sourcePlan = "sourcePlan" in r ? r.sourcePlan : void 0;
	if (sourcePlan) {
		let previous = 0;
		for (const [index, clip] of sourcePlan.clips.entries()) {
			file(clip.source, "request.sourcePlan.clips[" + String(index) + "].source");
			if (!Number.isFinite(clip.startSeconds) || !Number.isFinite(clip.endSeconds) || clip.startSeconds < 0 || clip.endSeconds <= clip.startSeconds) reject("request.sourcePlan.clips[" + String(index) + "]", "0 <= startSeconds < endSeconds");
			if (sourcePlan.mode === "broll") {
				if (typeof clip.atSeconds !== "number" || !Number.isFinite(clip.atSeconds) || clip.atSeconds < previous) reject("request.sourcePlan.clips[" + String(index) + "].atSeconds", "按主素材时间顺序且不重叠的插入位置");
				previous = clip.atSeconds + clip.endSeconds - clip.startSeconds;
			} else if (clip.atSeconds !== void 0) reject("request.sourcePlan.clips[" + String(index) + "].atSeconds", "仅 B-roll 使用 atSeconds");
			if (clip.sourceTracks && (!Object.keys(clip.sourceTracks).length || Object.values(clip.sourceTracks).some((value) => !Number.isSafeInteger(value) || value < 1 || value > 1024))) reject("request.sourcePlan.clips[" + String(index) + "].sourceTracks", "video 或 audio 为从1开始的轨道序号");
		}
	}
	const clip = "clip" in r ? r.clip : void 0;
	if (clip && (!Number.isFinite(clip.startSeconds) || !Number.isFinite(clip.endSeconds) || clip.startSeconds < 0 || clip.endSeconds <= clip.startSeconds)) reject("request.clip", "0 <= startSeconds < endSeconds，均为有限秒数且范围位于实际素材内");
	const content = "content" in r ? r.content : void 0;
	if (content) {
		for (const key of [
			"title",
			"subtitle",
			"subtitleText"
		]) if (content[key] !== void 0) validateContentText(content[key], "request.content." + key, false, "recoveryOnly" in r && r.recoveryOnly);
		if (content.wav) file(content.wav, "request.content.wav");
		content.transcriptRefs?.forEach((ref, i) => {
			file(ref, "request.content.transcriptRefs[" + String(i) + "]");
		});
	}
}
const ingestCodes = new Set([
	"EDIT_INGEST_CONTRACT_INVALID",
	"EDIT_INGEST_CLOCK_INVALID",
	"EDIT_INGEST_AUDIO_COPY_UNSUPPORTED",
	"EDIT_INGEST_WORKER_FAILED",
	"EDIT_DURATION_OR_FRAME_LIMIT",
	"EDIT_AUDIO_RESOURCE_LIMIT"
]);
const ingestFields = new Set([
	"ingest",
	"ingest.originalSource",
	"ingest.workingSource",
	"ingest.normalization",
	"ingest.normalization.parameters",
	"ingest.normalization.implementationSha256",
	"ingest.normalization.cacheKey",
	"ingest.normalization.receipt",
	"ingest.normalization.receipt.workingClock",
	"ingest.normalization.receipt.sourceClockEvidence",
	"ingest.normalization.receipt.workingClockEvidence",
	"ingest.normalization.receipt.audioEvidence",
	"ingest.normalization.receipt.commandTemplate",
	"ingest.normalization.receipt.clockId",
	"ingest.clock",
	"ingest.identities",
	"container.start_time",
	"video.start_time",
	"video.start_pts",
	"video.time_base",
	"audio.start_time",
	"audio.start_pts",
	"audio.time_base",
	"video.geometry",
	"video.first_pts",
	"video.timestamps",
	"probe.exitCode",
	"pcm.exitCode",
	"encode.exitCode",
	"video.duration",
	"video.frames",
	"audio.decoded_bytes",
	"file.bytes"
]);
/** Public failure facts are bounded protocol values, never worker messages, paths or logs. */
function ingestContext(error, code) {
	if (!ingestCodes.has(code) || !error || typeof error !== "object") return {};
	const e = error;
	const field = typeof e.field === "string" && ingestFields.has(e.field) ? e.field : e.diagnostics?.failureField;
	const diagnostics = {}, facts = {};
	for (const key of [
		"containerStartTime",
		"videoStartTime",
		"videoStartPts",
		"videoTimeBase",
		"audioStartTime",
		"audioStartPts",
		"audioTimeBase"
	]) {
		const value = e.diagnostics?.clockFacts?.[key];
		if (value === null || typeof value === "number" && Number.isSafeInteger(value) || typeof value === "string" && /^-?[0-9]{1,18}(?:\.[0-9]{1,18}|\/[0-9]{1,18})?$/.test(value)) facts[key] = value;
	}
	const resources = {};
	for (const key of [
		"actualBytes",
		"maxBytes",
		"durationMilliseconds",
		"maxDurationMilliseconds",
		"frameCount",
		"maxFrames",
		"decodedAudioBytes",
		"maxDecodedAudioBytes"
	]) {
		const value = e.diagnostics?.resourceFacts?.[key];
		if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) resources[key] = value;
	}
	if (Object.keys(resources).length) diagnostics.resourceFacts = resources;
	if (Object.keys(facts).length) diagnostics.clockFacts = facts;
	if (typeof field === "string" && ingestFields.has(field)) diagnostics.failureField = field;
	return {
		...diagnostics.failureField ? { field: diagnostics.failureField } : {},
		...Object.keys(diagnostics).length ? { diagnostics } : {}
	};
}
function safeValidationContext(error) {
	const e = error;
	const out = {};
	if (e?.execution?.state === "UNKNOWN" || e?.execution?.state === "NOT_STARTED") out.execution = { state: e.execution.state };
	if (e?.execution?.state === "UNKNOWN") {
		out.retryable = false;
		out.hint = "原请求执行结果未知；保留原任务和参数，只读核对原操作，不重新提交。";
	}
	if (typeof e?.operationId === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(e.operationId)) out.operationId = e.operationId;
	if (![
		"INVALID_REQUEST",
		"INVALID_INPUT",
		"INVALID_ARGS",
		"INPUT_INVALID"
	].includes(e?.code ?? "")) return out;
	if (typeof e?.field === "string" && e.field.length <= 200 && /^[A-Za-z][A-Za-z0-9_]*(?:(?:\.[A-Za-z][A-Za-z0-9_]*)|(?:\[[0-9]{1,6}\]))*$/.test(e.field)) out.field = e.field;
	if (typeof e?.expected === "string" && e.expected.length > 0 && e.expected.length <= 400 && !/[\u0000-\u001f\u007f/\\]/u.test(e.expected)) out.expected = e.expected;
	const received = e?.received_type;
	if (typeof received === "string" && [
		"missing",
		"null",
		"boolean",
		"integer",
		"number",
		"string",
		"array",
		"object"
	].includes(received)) out.received_type = received;
	if (typeof e?.stage === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(e.stage)) out.stage = e.stage;
	return out;
}
function safeError(error, allowValidation = false) {
	if (allowValidation && error instanceof RequestValidationError) return {
		code: error.code,
		message: error.message,
		field: error.field,
		expected: error.expected,
		hint: error.hint,
		retryable: true,
		...safeValidationContext(error)
	};
	const invalidStorageField = /* @__PURE__ */ new RegExp("^storage.(?:read.(?:metadata|changed|io)|state.(?:envelope|taskDefaults|costPolicy|generationConcurrency|generationGovernance|styles|drafts|draftBindings|draftGrants|tasks|sources)|decode|serialize)$");
	if (error instanceof VideoSettingsStoreError && error.field && invalidStorageField.test(error.field)) return {
		code: error.code,
		message: "当前任务的本地记录未通过校验，已保留原记录。",
		field: error.field,
		retryable: false,
		hint: "按原任务和错误分支检查；不清空设置，不更换任务编号重试。"
	};
	const value = error instanceof Error && "code" in error ? error.code : null;
	const code = typeof value === "string" && /^[A-Z][A-Z0-9_]{0,99}$/u.test(value) ? value : "VIDEO_SETTINGS_FAILED";
	if (isPlanRejection(error)) {
		const e = error;
		const reasonText = e.planReason ?? e.dialogueReason;
		const fieldName = e.planField ?? e.field;
		const reason = typeof reasonText === "string" ? reasonText : "计划未通过共享校验";
		const field = typeof fieldName === "string" ? fieldName : code === "DIALOGUE_PLAN_INVALID" ? "selectionPlan.dialogue" : "selectionPlan";
		const details = e.details;
		return {
			code,
			field,
			expected: typeof e.expected === "string" ? e.expected : "按共享计划校验规则修正该字段",
			message: (code === "DIALOGUE_PLAN_INVALID" ? "对话分句方案未通过校验：" : "选段计划未通过校验：") + reason,
			retryable: true,
			hint: typeof e.hint === "string" ? e.hint : "未开始制作。保留原任务和 operationId，只修正指出的字段后重新提交。",
			execution: { state: "NOT_STARTED" },
			...details ? { details } : {},
			...safeValidationContext(error)
		};
	}
	if (code === "EDIT_INGEST_CLOCK_INVALID") {
		const e = error;
		const g = e.diagnostics?.geometryFacts;
		const reasons = {
			dimensions: "画面宽高",
			sample_aspect_ratio: "像素比例",
			display_aspect_ratio: "显示比例",
			matrix_count: "旋转矩阵数量",
			matrix_format: "旋转矩阵格式",
			matrix_rotation: "旋转角度与矩阵一致性"
		};
		const reason = typeof g?.reason === "string" && Object.hasOwn(reasons, g.reason) ? reasons[g.reason] : void 0;
		if ((e.field === "video.geometry" || e.diagnostics?.failureField === "video.geometry") && g && reason !== void 0) {
			const facts = [];
			for (const key of [
				"width",
				"height",
				"matrixCount",
				"rotation"
			]) {
				const v = g[key];
				facts.push(key + "=" + (typeof v === "number" && Number.isSafeInteger(v) && Math.abs(v) <= 2147483647 ? String(v) : "未知"));
			}
			for (const key of ["sar", "dar"]) {
				const v = g[key];
				facts.push(key + "=" + (typeof v === "string" && /^[0-9]{1,10}:[0-9]{1,10}$/.test(v) ? v : "未知"));
			}
			return {
				code,
				field: "video.geometry",
				message: "素材画面几何校验未通过：" + reason + "；实际 " + facts.join("，") + "。",
				expected: "有效画面宽高、正像素比例或相符显示比例、最多一个且角度一致的正交旋转矩阵",
				...ingestContext(error, code),
				retryable: false,
				hint: "保留原素材和原操作；按上述实际值核查，未通过校验前不重编码或重试。"
			};
		}
	}
	if (code === "FONT_MISSING_GLYPHS") {
		const details = error.details;
		const points = Array.isArray(details?.missingCodepoints) ? details.missingCodepoints.filter((p) => typeof p === "string" && /^U\+[0-9A-F]{4,6}$/.test(p)).slice(0, 16) : [];
		const field = details?.fontField === "fontId" ? "fontId" : "subtitleFontId";
		const choice = details?.fontChoice;
		const validFontLabel = (value) => typeof value === "string" && value.length > 0 && value.length <= 80 && !/[\u0000-\u001f\u007f]/.test(value);
		const fontId = choice?.fontId, family = choice?.family, style = choice?.style;
		const available = typeof fontId === "string" && /^(?:[a-f0-9]{64}:[0-9]{1,3}|classic-(?:subtitle|cover-title|cover-subtitle)|noto-sans-cjk-sc-bold)$/.test(fontId) && validFontLabel(family) && validFontLabel(style);
		return {
			code,
			message: "所选字体缺少字形" + (points.length ? "（" + points.join("、") + "）" : "") + "。" + (available ? "可改用已检查完整字幕的 " + family + " " + style + "。" : "当前未找到能显示完整字幕的本地字体。"),
			field,
			expected: available ? field + "=" + fontId : "选择包含缺失字形的本地字体",
			hint: "保留原文和失败记录；明确选择替代字体后再生成新版，不静默丢字或重放原失败操作。",
			retryable: false
		};
	}
	const coverFailures = {
		COVER_TITLE_REQUIRED: [
			"content.title",
			"基于本片内容的非空主标题",
			"封面缺少主标题，原视频已保留。"
		],
		COVER_SUBTITLE_TOO_LONG: [
			"content.subtitle",
			"最多10个字，标点、空格和换行均计数",
			"封面副标题超过10个字，请在校对中改短后再出图。"
		],
		COVER_SUBTITLE_REQUIRED: [
			"content.subtitle",
			"已启用副标题时提供非空文字",
			"封面副标题已启用，但没有文字，原视频已保留。"
		],
		COVER_FRAME_REQUIRED: [
			"source.frameSeconds",
			"当前素材内明确选帧：普通制作按原素材，拼接按组合源，纯封面修订按已有成片",
			"封面尚未选择画面，原视频已保留。"
		],
		COVER_TEXT_QUALITY_FAILED: [
			"content",
			"文字完整位于封面可用区域",
			"封面文字布局未通过检查，原视频及失败记录已保留。"
		],
		COVER_VERSION_BINDING_INVALID: [
			"workId",
			"同一作品中已完成的原视频版本",
			"封面修订无法确认原视频版本，未重新剪辑。"
		]
	};
	if (coverFailures[code]) {
		const [field, expected, message] = coverFailures[code];
		return {
			code,
			field,
			expected,
			message,
			retryable: false,
			hint: "核对原版本及缺失字段，再明确提交修订；不重做原视频。",
			...safeValidationContext(error)
		};
	}
	if (code === "EDIT_DISK_SPACE_CHECK_FAILED" && error.stage === "HOST_DISK_PREFLIGHT") {
		const errno = error.cause?.code;
		const field = typeof errno === "string" ? "storage.disk." + errno : "";
		const message = mediaDiskPathMessages[field];
		if (Object.hasOwn(mediaDiskPathMessages, field) && message !== void 0) return {
			code,
			field,
			message,
			stage: "HOST_DISK_PREFLIGHT",
			retryable: false,
			...safeValidationContext(error)
		};
	}
	const details = safeMediaErrorDetails(error, code);
	if (code === "EDIT_COLOR_ORIGINAL_ONLY") return {
		code,
		message: errorMessages[code],
		field: "editing.color.mode",
		expected: "color.mode = original（原色）",
		retryable: false,
		hint: "先告知用户本版本仅支持原色；经用户同意后再以 color.mode=original 重新提交，不得静默改为原色。"
	};
	let storageField;
	if (error instanceof VideoSettingsStoreError && code === "WRITE_FAILED" && error.field) {
		const field = /^storage\.(lock|commit)(?:\.([A-Z][A-Z0-9_]{0,63}))?$/.exec(error.field);
		if (field && (!field[2] || Object.hasOwn(constants.errno, field[2]) || field[1] === "lock" && field[2] === "FILE_LOCK_TIMEOUT" || field[1] === "commit" && field[2] === "WRITE_FAILED")) storageField = error.field;
	}
	return {
		code,
		...details ? { details } : {},
		message: errorMessages[code] ?? "操作未完成，请查看当前任务状态和错误码。",
		...mediaExpectations[code],
		...ingestContext(error, code),
		retryable: false,
		hint: /UNKNOWN|RESERVED|IN_PROGRESS/u.test(code) ? "先查询原操作状态；不要更换操作标识或自动重试。" : "核对当前任务和素材；保留原操作标识及错误记录。",
		...safeValidationContext(error),
		...storageField ? { field: storageField } : {}
	};
}
function safeMediaErrorDetails(error, code) {
	const details = error?.details;
	if ([
		"EDIT_WORD_CROSSES_CUT",
		"SELECTION_CROSSES_WORD",
		"CLIP_EDGE_CROSSES_WORD"
	].includes(code) && details && typeof details === "object" && !Array.isArray(details)) {
		const out = {};
		const seconds = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER;
		if (details.stage === "editing" || details.stage === "selection") out.stage = details.stage;
		if (typeof details.conflictWordIndex === "number" && Number.isSafeInteger(details.conflictWordIndex) && details.conflictWordIndex >= 0 && details.conflictWordIndex < 2e4) out.conflictWordIndex = details.conflictWordIndex;
		for (const key of ["wordStart", "wordEnd"]) if (seconds(details[key])) out[key] = details[key];
		if (typeof details.speed === "number" && Number.isFinite(details.speed) && details.speed >= .25 && details.speed <= 4) out.speed = details.speed;
		if (typeof details.frameRate === "string" && /^[1-9][0-9]{0,9}(?:\/[1-9][0-9]{0,9})?$/.test(details.frameRate)) out.frameRate = details.frameRate;
		if (details.coordinateSystem === "SOURCE_WAV_ABSOLUTE_SECONDS") out.coordinateSystem = details.coordinateSystem;
		for (const key of ["sourceSha256", "wavSha256"]) if (typeof details[key] === "string" && /^[a-f0-9]{64}$/.test(details[key])) out[key] = details[key];
		if (Array.isArray(details.requestedRanges) && details.requestedRanges.length <= 4 && details.requestedRanges.every((r) => isRecord(r) && seconds(r.startSeconds) && seconds(r.endSeconds) && r.endSeconds > r.startSeconds)) out.requestedRanges = details.requestedRanges.map((r) => ({
			startSeconds: r.startSeconds,
			endSeconds: r.endSeconds
		}));
		if (Array.isArray(details.alignedRanges) && details.alignedRanges.length <= 4 && details.alignedRanges.every((r) => Array.isArray(r) && r.length === 2 && seconds(r[0]) && seconds(r[1]) && r[1] > r[0])) out.alignedRanges = details.alignedRanges.map((r) => [r[0], r[1]]);
		if (typeof details.rangesTruncated === "boolean") out.rangesTruncated = details.rangesTruncated;
		if (details.automaticSnap === "NOT_APPLIED") out.automaticSnap = details.automaticSnap;
		return Object.keys(out).length ? out : void 0;
	}
	if (code === "EDIT_DISK_SPACE_LOW" && typeof details?.requiredBytes === "number" && Number.isSafeInteger(details.requiredBytes) && details.requiredBytes >= 0 && typeof details.availableBytes === "number" && Number.isSafeInteger(details.availableBytes) && details.availableBytes >= 0) return {
		requiredBytes: details.requiredBytes,
		availableBytes: details.availableBytes
	};
	if (code === "RENDER_TIMEOUT" && typeof details?.stage === "string" && /^(?:asr|probe|editing|ingest\.(?:initial|memo|input-pins|worker|response|media-pins|identity-before|inspect-original|inspect-working|compare-media|final-pins|identity-after))$/.test(details.stage)) return { stage: details.stage };
}
/** Fixed diagnostics for the existing ingest protocol; worker strings never become public hints. */
const mediaExpectations = {
	EDIT_COLOR_ORIGINAL_ONLY: { expected: "color.mode = original（原色）" },
	EDIT_INGEST_CONTRACT_INVALID: { expected: "请求、媒体运行组件、策略与校验记录一致" },
	EDIT_INGEST_AUDIO_REQUIRED: { expected: "含可读取音轨的视频素材" },
	EDIT_INGEST_FRAME_RATE_INVALID: { expected: "可验证的帧率与帧时间戳" },
	EDIT_INGEST_CLOCK_INVALID: { expected: "源视频与工作副本具有一致、可验证的音视频时间轴" },
	EDIT_INGEST_AUDIO_COPY_UNSUPPORTED: { expected: "工作副本音轨可原样复制，解码内容与时长校验通过" },
	EDIT_INGEST_CACHE_INVALID: { expected: "缓存文件身份、内容哈希及当前导入请求完全匹配" },
	EDIT_INGEST_WORKER_FAILED: { expected: "导入进程完成并返回与原请求绑定的有效结果" },
	EDIT_HDR_SOURCE_UNSUPPORTED: { expected: "当前媒体运行组件支持的 SDR 视频素材" },
	EDIT_DURATION_OR_FRAME_LIMIT: { expected: "源视频时长与帧数必须完整可测并能安全表示；音轨在实际磁盘空间及当前 RIFF 格式容量内，帧率须通过实际时间轴校验" },
	EDIT_AUDIO_RESOURCE_LIMIT: { expected: "原生音轨解码不超过 RIFF 32位数据容量（为文件头预留64KiB），实际磁盘空间充足" },
	EDIT_DISK_SPACE_LOW: { expected: "素材导入与制作所需的临时空间及输出空间充足" },
	RENDER_TIMEOUT: { expected: "在原操作的总时间预算内完成本地媒体处理" },
	RENDER_CANCELLED: { expected: "核验原操作取消及临时文件保留状态后，再决定后续操作" }
};
const errorMessages = {
	WECHAT_SHORT_TITLE_PUNCTUATION_INVALID: "视频号短标题按本产品规则不得含标点，请改为不含标点的短标题，使用空格分隔。",
	GENERATION_CONCURRENCY_CONFLICT: "并发设置已变化，请重新读取后保存。",
	GENERATION_CONCURRENCY_UI_ONLY: "请在设置中修改生成并发数。",
	TASK_DEFAULTS_INVALID: "历史设置模块已移除，请按当前任务核对材料与输出位置。",
	TASK_DEFAULTS_CONFLICT: "历史设置模块已移除，请按当前任务核对材料与输出位置。",
	TASK_DEFAULTS_UI_ONLY: "历史设置模块已移除，请按当前任务核对材料与输出位置。",
	TASK_DEFAULTS_CHANGED: "历史设置模块已移除，请按当前任务核对材料与输出位置。",
	TASK_DEFAULTS_REVOKED: "历史设置模块已移除，请按当前任务核对材料与输出位置。",
	TASK_EXECUTION_SOURCE_REQUIRED: "缺少可核验的当前用户任务。",
	TASK_EXECUTION_UNTRUSTED: "任务执行设置与当前用户不一致。",
	TASK_DEPENDENCY_FAILED: "前一步未完成，此项暂未执行。",
	TASK_STOPPED: "任务已收到停止请求。",
	PLATFORM_UNAVAILABLE: "所选平台当前不可用。",
	EDIT_HDR_SOURCE_UNSUPPORTED: "该视频为 HDR 格式，请在相机中关闭 HDR 后重新拍摄，或导出 SDR 版本",
	EDIT_INGEST_CONTRACT_INVALID: "素材导入请求或校验记录不一致，已停止采用。",
	EDIT_INGEST_AUDIO_REQUIRED: "视频缺少可读取音轨，无法完成当前导入校验。",
	EDIT_INGEST_FRAME_RATE_INVALID: "无法确认视频帧率和帧时间戳，已停止导入。",
	EDIT_INGEST_CLOCK_INVALID: "素材时间轴校验未通过，工作副本尚未获确认。",
	EDIT_INGEST_AUDIO_COPY_UNSUPPORTED: "工作副本音轨无法通过原样复制校验，已停止采用。",
	EDIT_INGEST_CACHE_INVALID: "素材缓存校验未通过，已停止采用该缓存。",
	EDIT_INGEST_WORKER_FAILED: "素材导入进程未返回有效结果，请查看原操作记录。",
	EDIT_DURATION_OR_FRAME_LIMIT: "视频时长、帧率或帧数超出当前支持范围。",
	EDIT_AUDIO_RESOURCE_LIMIT: "音轨解码数据超出当前资源限制，已停止处理。",
	RENDER_CANCELLED: "本地媒体处理已收到取消请求，请查看原操作状态。",
	EDIT_SOURCE_PROBE_FAILED: "无法确认视频流和时间信息，请检查源视频。",
	EDIT_SPEED_AUDIO_CLOCK_MISMATCH: "变速音频未满足输出采样时长，未交付，请保留诊断信息。",
	EDIT_FILE_SIZE_BUDGET_TOO_SMALL: "文件大小上限不足以容纳当前时长，请提高上限或缩短视频。",
	EDIT_FILE_SIZE_LIMIT_EXCEEDED: "本次成片超过文件大小上限，未交付；请提高上限、降低分辨率或缩短视频后再试。",
	SOURCE_COPY_KEYFRAME_BOUNDARY_REQUIRED: "无损截取需要从关键帧开始，并在下一个关键帧或原片末尾结束；当前边界不满足，未进行替代转码。",
	SOURCE_COPY_INCOMPATIBLE_EDIT: "无损截取不能同时叠字、调色、裁剪、变速、混音或调整响度。",
	SOURCE_COPY_INCOMPATIBLE_ENCODING: "原视频复制保留原编码，不能同时更改位深、码率、文件大小上限或使用有损音频。",
	SOURCE_COPY_ORIGINAL_CLOCK_OR_GEOMETRY_UNSUPPORTED: "原片时间轴或画面几何与当前剪辑基准不同，无法直接无损截取；未进行替代转码。",
	SOURCE_COPY_AUDIO_TAIL_ADJUSTMENT_UNSUPPORTED: "原音轨需要补齐尾部采样，不能作为精确原音频无损截取交付。",
	SOURCE_COPY_DECODED_PIXELS_MISMATCH: "无损片段解码画面与原片不一致，已拒绝交付。",
	SOURCE_COPY_PACKET_IDENTITY_MISMATCH: "无损片段编码数据与原片不一致，已拒绝交付。",
	CLIP_EDGE_CROSSES_WORD: "截取边界落在字幕词内，请按完整词句调整切点。",
	EDIT_WORD_CROSSES_CUT: "选段边界截断了字幕词句，请把切点移到完整词句之间后继续。",
	EDIT_SOURCE_TRACK_UNAVAILABLE: "所选轨道不存在，请按素材中视频轨或音轨从1开始的顺序选择。",
	EDIT_DISK_SPACE_CHECK_FAILED: "无法完成本次磁盘检查。",
	EDIT_DISK_SPACE_LOW: "可用磁盘空间不足，请释放空间或选择其他输出目录。",
	RENDER_TIMEOUT: "本地媒体处理超时，请查看原任务状态。",
	EDIT_COLOR_ORIGINAL_ONLY: "本版本仅支持原色输出，调色功能将在后续版本提供。",
	INVALID_REQUEST: "请求参数不符合要求。",
	MEMBER_CHANGED: "当前会员身份已变化，请重新读取任务。",
	VIDEO_SETTINGS_FAILED: "视频设置操作未完成，请查看错误记录。"
};
Object.assign(errorMessages, {
	"INVALID_REQUEST": "请求格式不正确，请按字段提示修改。",
	"TASK_NOT_OWNED": "当前会话无法使用这个任务，请读取当前会话的任务信息。",
	"SOURCE_CHANGED": "素材内容或文件身份已变化，请重新选择并核验素材。",
	"INVALID_SOURCE": "素材参数不符合要求，请检查路径、类型或取帧时间。",
	"RENDER_EVIDENCE_TOO_LARGE": "制作校验记录超出大小限制，本次结果未获确认。",
	"RENDER_EVIDENCE_REQUIRED": "缺少必要制作校验记录，暂不能确认成品。",
	"INVALID_RENDER_FACTS": "制作校验记录不符合要求，暂不能确认成品。",
	"DRAFT_NOT_FOUND": "找不到指定草稿，请重新读取可用草稿。",
	"DRAFT_NOT_OWNED": "当前会话没有这个草稿的使用权限。",
	"DRAFT_CONFLICT": "草稿版本已变化，请读取最新草稿后重新确认修改。",
	"TASK_WORKSPACE_CHANGED": "任务工作目录已变化，请重新读取原任务状态。",
	"TASK_BINDING_CONFLICT": "任务绑定已变化，请重新读取当前会话状态。",
	"TASK_HISTORY_UNAVAILABLE": "暂时无法读取原任务记录，请保留原操作信息。",
	"SNAPSHOT_CHANGED": "原制作设置快照发生变化，已停止继续处理。",
	"TASK_BASELINE_MIGRATION_REQUIRED": "原任务缺少可用的设置基线，需要先恢复任务记录。",
	"PLAN_IMPACT_UNAVAILABLE": "暂时无法检查生成方案的影响范围。",
	"MEMBER_CHANGED": "会员会话已变化，请重新读取当前身份和任务。",
	"FONT_UNAVAILABLE": "所选字体当前不可用，请从可用字体列表重新选择。",
	"GENERATION_PREPARATION_UNAVAILABLE": "生成准备服务当前不可用，本次未完成准备。",
	"SOURCE_NOT_AUTHORIZED": "当前会话无权读取所选素材，请使用已授权素材。",
	"HUMAN_SOURCE_CHANGED": "用于授权的原始用户请求已变化，已停止本次准备。",
	"INVALID_RESERVATION": "制作操作的预留记录不一致，请先查询原操作。",
	"EXECUTION_ALREADY_RESERVED": "原制作操作已有记录，请先查询原操作，勿重复提交。",
	"PREPARATION_BINDING_INVALID": "生成准备的绑定记录无效，已停止继续处理。",
	"EXECUTION_BINDING_UNAVAILABLE": "原制作操作绑定不可用，请先查询原作品记录。",
	"INVALID_STYLE": "样式参数不符合要求，请按字段提示修改。",
	"RENDER_FAILED": "本次本地制作未完成，请查看原作品的失败记录。",
	"RENDER_REQUEST_CHANGED": "制作请求与已记录请求不一致，已停止继续处理。",
	"TRANSCRIPT_TOO_LARGE": "转写文件超出大小限制，无法继续读取。",
	"MASTER_NOT_AVAILABLE": "原作品的干净母版当前不可用。",
	"TRANSCRIPT_NOT_AVAILABLE": "原作品的转写文件当前不可用。",
	"REVISION_ORIGINAL_MASTER_REQUIRED": "修改字幕需要原作品的干净母版，暂不能继续。",
	"TRANSCRIPT_INVALID": "转写数据格式不符合要求，需要先核验转写文件。",
	"TRANSCRIPT_REVISION_MISMATCH": "字幕修订与原转写记录不一致，已停止继续处理。",
	"PERSISTENCE_BINDING_UI_ONLY": "此操作只能由设置界面读取。",
	"TASK_CREATION_TOOL_REQUIRED": "请通过当前会话的任务创建工具获取真实任务。",
	"ASR_PREPARATION_CORRUPT": "原识别准备记录不完整，暂不能继续制作。",
	"SOURCE_UPLOAD_UI_ONLY": "请通过界面上传并绑定素材。",
	"COVER_SETTINGS_UI_REQUIRED": "封面样式只能在设置界面修改和保存；本次可继续沿用已保存的样式修改文案或选帧。",
	"CONTEXT_UI_ONLY": "此上下文绑定操作只能由界面执行。",
	"PLAN_INSPECTION_UNAVAILABLE": "生成方案检查服务当前不可用。",
	"DEFAULTS_CONFLICT": "默认设置已变化，草稿已保留，请重新确认保存。",
	"EDIT_VIDEO_REQUIRED": "当前剪辑设置需要视频素材。",
	"INVALID_CONTENT": "标题、字幕或转写参数不符合要求，请按字段提示修改。",
	"RENDERER_CHANGED": "制作组件已变化，请先核验原制作状态。",
	"FONT_CHANGED": "所选字体文件已变化，已停止继续处理。",
	"ARTIFACT_PARENT_MISMATCH": "制作产物与原输入的关联不一致，暂不能交付。",
	"INVALID_RENDER_EVIDENCE": "制作校验记录无效，暂不能确认成品。",
	"RENDER_EVIDENCE_CHANGED": "制作校验记录发生变化，暂不能确认成品。",
	"RENDER_TARGET_INCOMPLETE": "制作目标未全部完成，请查看已保留的阶段产物。",
	"SUBTITLE_RATIO_DIMENSIONS_MISMATCH": "字幕视频尺寸与所选比例不一致，暂不能交付。",
	"GENERATION_INSPECT_ONLY": "生成方案应使用检查操作，不能通过本地渲染执行。",
	"EDIT_WORD_TIMELINE_REQUIRED": "剪辑预览需要原视频及可用的词级时间轴。",
	"SUBTITLE_SAMPLE_RATIO_MISMATCH": "预览样片与字幕比例不一致，请选择对应比例样片。",
	"PREVIEW_STALE": "预览已过期，请基于当前草稿重新预览。",
	"PREVIEW_NOT_FOUND": "找不到指定预览，请读取当前草稿的预览信息。",
	"PREVIEW_TOO_LARGE": "预览文件超出展示大小限制。",
	"ASR_PREPARATION_UNAVAILABLE": "本地识别准备服务当前不可用。",
	"ASR_RUNTIME_CHANGED": "本地识别运行组件已变化，请先查询原识别操作。",
	"ASR_RESULT_BINDING_MISMATCH": "识别结果与原任务绑定不一致，已停止采用。",
	"ASR_PREPARATION_NOT_FOUND": "找不到原识别准备记录，请核对原操作编号。",
	"ASR_ATTEMPT_CHANGED": "识别尝试已变化，请先查询原操作的当前状态。",
	"ASR_CANCELLATION_COMMIT_UNKNOWN": "取消请求的记录结果尚未确认，请查询原操作，勿重复制作。",
	"ASR_RETRY_NOT_ALLOWED": "当前识别状态不允许重试，请先查询原操作。",
	"INSTALLED_ASR_DEPENDENCY_UNBOUND": "本地识别组件未正确绑定，请修复运行环境。",
	"ASR_PREPARATION_QUERY_REQUIRED": "原制作已有识别准备记录，请查询原操作后再决定下一步。",
	"ASR_ADOPTION_COMMIT_UNKNOWN": "识别结果的采用状态尚未确认，请查询原操作，勿重复识别。",
	"ASR_PREPARATION_UNKNOWN": "识别准备结果尚未确认，请查询原操作，勿重复提交。",
	"OPERATION_ID_REQUIRED": "缺少稳定的制作操作编号，请使用原操作编号。",
	"OUTPUT_DIRECTORY_INVALID": "输出目录格式不正确，请使用规范的本机绝对目录。",
	"EXECUTION_RESERVATION_UNAVAILABLE": "制作记录服务当前不可用，暂不能开始制作。",
	"SAMPLE_PREVIEW_ONLY": "内置样片仅供预览，正式制作请选择已授权素材。",
	"TASK_VERSION_NOT_FOUND": "找不到原任务的指定版本，请读取原作品版本列表。",
	"ASR_EVIDENCE_CONFLICT": "原识别证据与本次任务记录不一致，已停止继续处理。",
	"RENDER_COMMIT_EVIDENCE_MISMATCH": "已找到原输出清单，但内容与该版本的登记计划不符。请核对原作品和操作编号。",
	"RENDER_COMMIT_UNKNOWN": "成品保存状态尚未确认，请查询原作品，勿重复制作。",
	"SELECTION_CROSSES_WORD": "选段切点落在一个词的中间，请把切点移到词与词之间。"
});
//#endregion
//#region lib/types/authored-word-spelling.js
const characters = new Map(Object.entries({
	"㑮": "㑮",
	"㑯": "㑔",
	"㑳": "㑇",
	"㑶": "㐹",
	"㒓": "㒓",
	"㓄": "㓄",
	"㓨": "刾",
	"㔋": "㔋",
	"㖮": "㖮",
	"㗲": "𠵾",
	"㗿": "㗿",
	"㘉": "㘉",
	"㘓": "㘓",
	"㘔": "㘔",
	"㘚": "㘎",
	"㛝": "㛝",
	"㜄": "㚯",
	"㜏": "㛣",
	"㜐": "㜐",
	"㜗": "㜗",
	"㜢": "𡞱",
	"㜷": "㜷",
	"㞞": "㞞",
	"㟺": "㟺",
	"㠏": "㟆",
	"㠣": "𫵷",
	"㢗": "㢗",
	"㢝": "㢝",
	"㥮": "㤘",
	"㦎": "㦎",
	"㦛": "㦛",
	"㦞": "㦞",
	"㨻": "㨻",
	"㩋": "㩋",
	"㩜": "㨫",
	"㩳": "㧐",
	"㩵": "擜",
	"㪎": "㪎",
	"㯤": "㯤",
	"㰙": "㰙",
	"㵗": "㵗",
	"㵾": "㵾",
	"㶆": "㶆",
	"㷍": "㷍",
	"㷿": "㷿",
	"㸇": "㸇",
	"㹽": "㹽",
	"㺏": "𤠋",
	"㺜": "㺜",
	"㻶": "㻶",
	"㿖": "㿖",
	"㿗": "㿗",
	"㿧": "㿧",
	"䀉": "䀉",
	"䀹": "䀹",
	"䁪": "𥇢",
	"䁻": "䀥",
	"䂎": "䂎",
	"䃮": "鿎",
	"䅐": "䅐",
	"䅳": "䅳",
	"䆉": "䆉",
	"䉑": "䉑",
	"䉙": "䉙",
	"䉬": "䉬",
	"䉲": "䉲",
	"䉶": "䉶",
	"䊭": "䊭",
	"䊷": "䌶",
	"䊺": "䊺",
	"䋃": "䋃",
	"䋔": "䋔",
	"䋙": "䌺",
	"䋚": "䌻",
	"䋦": "䋦",
	"䋹": "䌿",
	"䋻": "䌾",
	"䋼": "䋼",
	"䋿": "䋿",
	"䌈": "䌈",
	"䌋": "䌋",
	"䌖": "䌖",
	"䌝": "䌝",
	"䌟": "䌟",
	"䌥": "䌥",
	"䌰": "䌰",
	"䍤": "䍤",
	"䍦": "䍠",
	"䍽": "䍽",
	"䎙": "䎙",
	"䎱": "䎬",
	"䓣": "𬜯",
	"䕤": "䕤",
	"䕳": "䕳",
	"䖅": "䖅",
	"䗅": "䗅",
	"䗿": "䗿",
	"䙔": "䙔",
	"䙡": "䙌",
	"䙱": "䙱",
	"䚩": "䚩",
	"䛄": "䛄",
	"䛳": "䛳",
	"䜀": "䜧",
	"䜖": "䜖",
	"䝭": "䝭",
	"䝻": "䝻",
	"䝼": "䞍",
	"䞈": "䞈",
	"䞋": "䞋",
	"䞓": "䞓",
	"䟃": "䟃",
	"䟆": "䟆",
	"䟐": "䟐",
	"䠆": "䠆",
	"䠱": "䠱",
	"䡐": "䡐",
	"䡩": "䡩",
	"䡵": "𫟦",
	"䢨": "䢨",
	"䤤": "䤤",
	"䥄": "䥄",
	"䥇": "䦂",
	"䥑": "鿏",
	"䥕": "𬭯",
	"䥗": "䥗",
	"䥩": "䥩",
	"䥯": "䥯",
	"䥱": "䥾",
	"䦘": "䦘",
	"䦛": "䦶",
	"䦟": "䦷",
	"䦯": "䦯",
	"䦳": "䦳",
	"䧢": "𨸟",
	"䪊": "䪊",
	"䪏": "䪏",
	"䪗": "䪗",
	"䪘": "䪘",
	"䪴": "䪴",
	"䪾": "䪾",
	"䫀": "䫀",
	"䫂": "䫂",
	"䫟": "䫟",
	"䫴": "䫴",
	"䫶": "䫶",
	"䫻": "䫻",
	"䫾": "䫾",
	"䬓": "䬓",
	"䬘": "䬘",
	"䬝": "䬝",
	"䬞": "䬞",
	"䬧": "䬧",
	"䭀": "䭀",
	"䭃": "䭃",
	"䭑": "䭑",
	"䭔": "䭔",
	"䭿": "䭿",
	"䮄": "𫠊",
	"䮝": "䮝",
	"䮞": "䮞",
	"䮠": "䮠",
	"䮫": "䮫",
	"䮰": "䮰",
	"䮳": "䮳",
	"䮾": "䮾",
	"䯀": "䯅",
	"䯤": "䯤",
	"䰾": "鲃",
	"䱀": "䱀",
	"䱁": "䱁",
	"䱙": "䱙",
	"䱧": "䱧",
	"䱬": "䱬",
	"䱰": "䱰",
	"䱷": "䲣",
	"䱸": "䱸",
	"䱽": "䲝",
	"䲁": "鳚",
	"䲅": "䲅",
	"䲖": "䲖",
	"䲘": "鳤",
	"䲰": "䲰",
	"䳜": "䳜",
	"䳢": "䳢",
	"䳤": "䳤",
	"䳧": "䳧",
	"䳫": "䳫",
	"䴉": "鹮",
	"䴋": "䴋",
	"䴬": "䴬",
	"䴱": "䴱",
	"䴴": "䴴",
	"䴽": "䴽",
	"䵳": "䵳",
	"䵴": "䵴",
	"䶕": "䶕",
	"䶲": "䶲",
	"丟": "丢",
	"並": "并",
	"么": "么",
	"乾": "干",
	"亂": "乱",
	"亙": "亘",
	"亞": "亚",
	"仝": "仝",
	"佇": "伫",
	"佈": "布",
	"佔": "占",
	"併": "并",
	"來": "来",
	"侖": "仑",
	"侶": "侣",
	"侷": "局",
	"俁": "俣",
	"係": "系",
	"俓": "俓",
	"俔": "伣",
	"俠": "侠",
	"俥": "伡",
	"俬": "私",
	"俱": "俱",
	"倀": "伥",
	"倆": "俩",
	"倈": "俫",
	"倉": "仓",
	"個": "个",
	"們": "们",
	"倖": "幸",
	"倫": "伦",
	"倲": "㑈",
	"偉": "伟",
	"偑": "㐽",
	"側": "侧",
	"偵": "侦",
	"偽": "伪",
	"傌": "㐷",
	"傑": "杰",
	"傖": "伧",
	"傘": "伞",
	"備": "备",
	"傢": "家",
	"傭": "佣",
	"傯": "偬",
	"傳": "传",
	"傴": "伛",
	"債": "债",
	"傷": "伤",
	"傾": "倾",
	"僂": "偻",
	"僅": "仅",
	"僉": "佥",
	"像": "像",
	"僑": "侨",
	"僕": "仆",
	"僞": "伪",
	"僤": "𫢸",
	"僥": "侥",
	"僨": "偾",
	"僱": "雇",
	"價": "价",
	"儀": "仪",
	"儁": "俊",
	"儂": "侬",
	"億": "亿",
	"儈": "侩",
	"儉": "俭",
	"儎": "傤",
	"儐": "傧",
	"儔": "俦",
	"儕": "侪",
	"儘": "尽",
	"償": "偿",
	"儣": "儣",
	"優": "优",
	"儭": "儭",
	"儲": "储",
	"儷": "俪",
	"儸": "㑩",
	"儺": "傩",
	"儻": "傥",
	"儼": "俨",
	"兇": "凶",
	"兌": "兑",
	"兒": "儿",
	"兗": "兖",
	"內": "内",
	"兩": "两",
	"冊": "册",
	"冑": "胄",
	"冪": "幂",
	"凈": "净",
	"凍": "冻",
	"凙": "凙",
	"凜": "凛",
	"凱": "凯",
	"別": "别",
	"刪": "删",
	"剄": "刭",
	"則": "则",
	"剋": "克",
	"剎": "刹",
	"剗": "刬",
	"剛": "刚",
	"剝": "剥",
	"剮": "剐",
	"剴": "剀",
	"創": "创",
	"剷": "铲",
	"剾": "剾",
	"劃": "划",
	"劄": "札",
	"劇": "剧",
	"劉": "刘",
	"劊": "刽",
	"劌": "刿",
	"劍": "剑",
	"劏": "㓥",
	"劑": "剂",
	"劚": "㔉",
	"勁": "劲",
	"勑": "勑",
	"動": "动",
	"務": "务",
	"勛": "勋",
	"勝": "胜",
	"勞": "劳",
	"勢": "势",
	"勣": "𪟝",
	"勩": "勚",
	"勱": "劢",
	"勳": "勋",
	"勵": "励",
	"勸": "劝",
	"勻": "匀",
	"匭": "匦",
	"匯": "汇",
	"匱": "匮",
	"區": "区",
	"協": "协",
	"卹": "恤",
	"卻": "却",
	"卽": "即",
	"厙": "厍",
	"厠": "厕",
	"厤": "历",
	"厭": "厌",
	"厲": "厉",
	"厴": "厣",
	"參": "参",
	"叄": "叁",
	"叚": "叚",
	"叢": "丛",
	"吒": "咤",
	"吳": "吴",
	"吶": "呐",
	"呂": "吕",
	"咼": "呙",
	"員": "员",
	"哩": "哩",
	"哯": "哯",
	"唄": "呗",
	"唓": "唓",
	"唸": "念",
	"問": "问",
	"啓": "启",
	"啞": "哑",
	"啟": "启",
	"啢": "唡",
	"喆": "喆",
	"喎": "㖞",
	"喚": "唤",
	"喪": "丧",
	"喫": "吃",
	"喬": "乔",
	"單": "单",
	"喲": "哟",
	"嗆": "呛",
	"嗇": "啬",
	"嗊": "唝",
	"嗎": "吗",
	"嗚": "呜",
	"嗩": "唢",
	"嗰": "𠮶",
	"嗶": "哔",
	"嗹": "嗹",
	"嘆": "叹",
	"嘍": "喽",
	"嘓": "啯",
	"嘔": "呕",
	"嘖": "啧",
	"嘗": "尝",
	"嘜": "唛",
	"嘩": "哗",
	"嘪": "嘪",
	"嘮": "唠",
	"嘯": "啸",
	"嘰": "叽",
	"嘳": "嘳",
	"嘵": "哓",
	"嘸": "呒",
	"嘺": "嘺",
	"嘽": "啴",
	"噁": "恶",
	"噅": "噅",
	"噓": "嘘",
	"噚": "㖊",
	"噝": "咝",
	"噞": "噞",
	"噠": "哒",
	"噥": "哝",
	"噦": "哕",
	"噯": "嗳",
	"噲": "哙",
	"噴": "喷",
	"噸": "吨",
	"噹": "当",
	"嚀": "咛",
	"嚇": "吓",
	"嚌": "哜",
	"嚐": "尝",
	"嚕": "噜",
	"嚙": "啮",
	"嚛": "嚛",
	"嚥": "咽",
	"嚦": "呖",
	"嚧": "𠰷",
	"嚨": "咙",
	"嚮": "向",
	"嚲": "亸",
	"嚳": "喾",
	"嚴": "严",
	"嚶": "嘤",
	"嚽": "嚽",
	"囀": "啭",
	"囁": "嗫",
	"囂": "嚣",
	"囃": "囃",
	"囅": "冁",
	"囈": "呓",
	"囉": "啰",
	"囌": "苏",
	"囑": "嘱",
	"囒": "囒",
	"囪": "囱",
	"圇": "囵",
	"國": "国",
	"圍": "围",
	"園": "园",
	"圓": "圆",
	"圖": "图",
	"團": "团",
	"圞": "圞",
	"坏": "坏",
	"垻": "坝",
	"埡": "垭",
	"埨": "𫭢",
	"埬": "埬",
	"埰": "采",
	"執": "执",
	"堃": "堃",
	"堅": "坚",
	"堊": "垩",
	"堖": "垴",
	"堚": "堚",
	"堝": "埚",
	"堯": "尧",
	"報": "报",
	"場": "场",
	"塊": "块",
	"塋": "茔",
	"塏": "垲",
	"塒": "埘",
	"塗": "涂",
	"塚": "冢",
	"塢": "坞",
	"塤": "埙",
	"塵": "尘",
	"塸": "𫭟",
	"塹": "堑",
	"塿": "𪣻",
	"墊": "垫",
	"墜": "坠",
	"墠": "𫮃",
	"墮": "堕",
	"墰": "坛",
	"墲": "墲",
	"墳": "坟",
	"墶": "垯",
	"墻": "墙",
	"墾": "垦",
	"壇": "坛",
	"壈": "壈",
	"壋": "垱",
	"壎": "埙",
	"壓": "压",
	"壗": "𡋤",
	"壘": "垒",
	"壙": "圹",
	"壚": "垆",
	"壜": "坛",
	"壞": "坏",
	"壟": "垄",
	"壠": "垅",
	"壢": "坜",
	"壣": "壣",
	"壩": "坝",
	"壪": "塆",
	"壯": "壮",
	"壺": "壶",
	"壼": "壸",
	"壽": "寿",
	"夠": "够",
	"夢": "梦",
	"夥": "伙",
	"夾": "夹",
	"奐": "奂",
	"奧": "奥",
	"奩": "奁",
	"奪": "夺",
	"奬": "奖",
	"奮": "奋",
	"奼": "姹",
	"妝": "妆",
	"姍": "姗",
	"姦": "奸",
	"娙": "𫰛",
	"娛": "娱",
	"婁": "娄",
	"婡": "婡",
	"婦": "妇",
	"婭": "娅",
	"媈": "媈",
	"媧": "娲",
	"媯": "妫",
	"媰": "㛀",
	"媼": "媪",
	"媽": "妈",
	"嫋": "袅",
	"嫗": "妪",
	"嫵": "妩",
	"嫺": "娴",
	"嫻": "娴",
	"嫿": "婳",
	"嬀": "妫",
	"嬃": "媭",
	"嬇": "嬇",
	"嬈": "娆",
	"嬋": "婵",
	"嬌": "娇",
	"嬙": "嫱",
	"嬡": "嫒",
	"嬣": "嬣",
	"嬤": "嬷",
	"嬦": "嬦",
	"嬪": "嫔",
	"嬰": "婴",
	"嬸": "婶",
	"嬻": "嬻",
	"孃": "娘",
	"孄": "孄",
	"孆": "孆",
	"孇": "孇",
	"孋": "㛤",
	"孌": "娈",
	"孎": "孎",
	"孫": "孙",
	"學": "学",
	"孻": "𡥧",
	"孾": "孾",
	"孿": "孪",
	"宮": "宫",
	"寀": "采",
	"寠": "寠",
	"寢": "寝",
	"實": "实",
	"寧": "宁",
	"審": "审",
	"寫": "写",
	"寬": "宽",
	"寵": "宠",
	"寶": "宝",
	"將": "将",
	"專": "专",
	"尋": "寻",
	"對": "对",
	"導": "导",
	"尷": "尴",
	"屆": "届",
	"屍": "尸",
	"屓": "屃",
	"屜": "屉",
	"屢": "屡",
	"層": "层",
	"屨": "屦",
	"屩": "屩",
	"屬": "属",
	"岡": "冈",
	"峯": "峰",
	"峴": "岘",
	"島": "岛",
	"峽": "峡",
	"崍": "崃",
	"崑": "昆",
	"崗": "岗",
	"崙": "仑",
	"崢": "峥",
	"崬": "岽",
	"嵐": "岚",
	"嵗": "岁",
	"嵼": "嵼",
	"嵽": "𫶇",
	"嵾": "㟥",
	"嶁": "嵝",
	"嶄": "崭",
	"嶇": "岖",
	"嶈": "嶈",
	"嶔": "嵚",
	"嶗": "崂",
	"嶘": "嶘",
	"嶠": "峤",
	"嶢": "峣",
	"嶧": "峄",
	"嶨": "峃",
	"嶮": "崄",
	"嶸": "嵘",
	"嶹": "嶹",
	"嶺": "岭",
	"嶼": "屿",
	"嶽": "岳",
	"巊": "巊",
	"巋": "岿",
	"巒": "峦",
	"巔": "巅",
	"巖": "岩",
	"巗": "巗",
	"巘": "𪩘",
	"巰": "巯",
	"巹": "卺",
	"帥": "帅",
	"師": "师",
	"帳": "帐",
	"帶": "带",
	"幀": "帧",
	"幃": "帏",
	"幓": "㡎",
	"幗": "帼",
	"幘": "帻",
	"幝": "幝",
	"幟": "帜",
	"幣": "币",
	"幩": "幩",
	"幫": "帮",
	"幬": "帱",
	"幷": "并",
	"幹": "干",
	"幾": "几",
	"庫": "库",
	"廁": "厕",
	"廂": "厢",
	"廄": "厩",
	"廈": "厦",
	"廎": "庼",
	"廕": "荫",
	"廚": "厨",
	"廝": "厮",
	"廞": "𫷷",
	"廟": "庙",
	"廠": "厂",
	"廡": "庑",
	"廢": "废",
	"廣": "广",
	"廧": "廧",
	"廩": "廪",
	"廬": "庐",
	"廳": "厅",
	"弒": "弑",
	"弔": "吊",
	"弳": "弪",
	"張": "张",
	"強": "强",
	"彃": "彃",
	"彄": "𫸩",
	"彆": "别",
	"彈": "弹",
	"彌": "弥",
	"彎": "弯",
	"彔": "录",
	"彙": "汇",
	"彠": "彟",
	"彥": "彦",
	"彫": "雕",
	"彲": "彨",
	"彷": "彷",
	"彿": "佛",
	"後": "后",
	"徑": "径",
	"從": "从",
	"徠": "徕",
	"復": "复",
	"徵": "征",
	"徹": "彻",
	"徿": "徿",
	"恆": "恒",
	"恥": "耻",
	"悅": "悦",
	"悞": "悮",
	"悵": "怅",
	"悶": "闷",
	"悽": "凄",
	"惡": "恶",
	"惱": "恼",
	"惲": "恽",
	"惻": "恻",
	"愛": "爱",
	"愜": "惬",
	"愨": "悫",
	"愴": "怆",
	"愷": "恺",
	"愻": "愻",
	"愾": "忾",
	"慄": "栗",
	"態": "态",
	"慍": "愠",
	"慘": "惨",
	"慚": "惭",
	"慟": "恸",
	"慣": "惯",
	"慤": "悫",
	"慪": "怄",
	"慫": "怂",
	"慮": "虑",
	"慳": "悭",
	"慶": "庆",
	"慺": "㥪",
	"慼": "戚",
	"慾": "欲",
	"憂": "忧",
	"憊": "惫",
	"憐": "怜",
	"憑": "凭",
	"憒": "愦",
	"憖": "慭",
	"憚": "惮",
	"憢": "憢",
	"憤": "愤",
	"憫": "悯",
	"憮": "怃",
	"憲": "宪",
	"憶": "忆",
	"憸": "憸",
	"憹": "憹",
	"懀": "懀",
	"懇": "恳",
	"應": "应",
	"懌": "怿",
	"懍": "懔",
	"懎": "懎",
	"懞": "蒙",
	"懟": "怼",
	"懣": "懑",
	"懤": "㤽",
	"懨": "恹",
	"懲": "惩",
	"懶": "懒",
	"懷": "怀",
	"懸": "悬",
	"懺": "忏",
	"懼": "惧",
	"懾": "慑",
	"戀": "恋",
	"戇": "戆",
	"戔": "戋",
	"戧": "戗",
	"戩": "戬",
	"戰": "战",
	"戱": "戯",
	"戲": "戏",
	"戶": "户",
	"扞": "捍",
	"拋": "抛",
	"拚": "拼",
	"挩": "捝",
	"挱": "挲",
	"挾": "挟",
	"捨": "舍",
	"捫": "扪",
	"捱": "挨",
	"捲": "卷",
	"掃": "扫",
	"掄": "抡",
	"掆": "㧏",
	"掗": "挜",
	"掙": "挣",
	"掚": "掚",
	"掛": "挂",
	"採": "采",
	"揀": "拣",
	"揚": "扬",
	"換": "换",
	"揮": "挥",
	"揯": "搄",
	"損": "损",
	"搖": "摇",
	"搗": "捣",
	"搧": "扇",
	"搵": "揾",
	"搶": "抢",
	"摋": "摋",
	"摐": "摐",
	"摑": "掴",
	"摜": "掼",
	"摟": "搂",
	"摯": "挚",
	"摳": "抠",
	"摶": "抟",
	"摺": "折",
	"摻": "掺",
	"撈": "捞",
	"撊": "撊",
	"撏": "挦",
	"撐": "撑",
	"撓": "挠",
	"撝": "㧑",
	"撟": "挢",
	"撣": "掸",
	"撥": "拨",
	"撧": "撧",
	"撫": "抚",
	"撲": "扑",
	"撳": "揿",
	"撻": "挞",
	"撾": "挝",
	"撿": "捡",
	"擁": "拥",
	"擄": "掳",
	"擇": "择",
	"擊": "击",
	"擋": "挡",
	"擓": "㧟",
	"擔": "担",
	"據": "据",
	"擟": "擟",
	"擠": "挤",
	"擡": "抬",
	"擣": "捣",
	"擫": "擫",
	"擬": "拟",
	"擯": "摈",
	"擰": "拧",
	"擱": "搁",
	"擲": "掷",
	"擴": "扩",
	"擷": "撷",
	"擺": "摆",
	"擻": "擞",
	"擼": "撸",
	"擽": "㧰",
	"擾": "扰",
	"攄": "摅",
	"攆": "撵",
	"攋": "攋",
	"攏": "拢",
	"攔": "拦",
	"攖": "撄",
	"攙": "搀",
	"攛": "撺",
	"攜": "携",
	"攝": "摄",
	"攢": "攒",
	"攣": "挛",
	"攤": "摊",
	"攪": "搅",
	"攬": "揽",
	"敎": "教",
	"敓": "敚",
	"敗": "败",
	"敘": "叙",
	"敵": "敌",
	"數": "数",
	"斂": "敛",
	"斃": "毙",
	"斅": "斅",
	"斆": "敩",
	"斕": "斓",
	"斬": "斩",
	"斷": "断",
	"斸": "斸",
	"於": "于",
	"旂": "旗",
	"旣": "既",
	"昇": "升",
	"時": "时",
	"晉": "晋",
	"晛": "𬀪",
	"晝": "昼",
	"暈": "晕",
	"暉": "晖",
	"暐": "𬀩",
	"暘": "旸",
	"暢": "畅",
	"暫": "暂",
	"曄": "晔",
	"曆": "历",
	"曇": "昙",
	"曉": "晓",
	"曊": "曊",
	"曏": "向",
	"曖": "暧",
	"曠": "旷",
	"曥": "𣆐",
	"曨": "昽",
	"曬": "晒",
	"書": "书",
	"會": "会",
	"朥": "𦛨",
	"朧": "胧",
	"朮": "术",
	"東": "东",
	"枴": "拐",
	"柵": "栅",
	"柺": "拐",
	"査": "查",
	"桱": "𣐕",
	"桿": "杆",
	"梔": "栀",
	"梖": "梖",
	"梘": "枧",
	"梜": "𬂩",
	"條": "条",
	"梟": "枭",
	"梲": "棁",
	"棄": "弃",
	"棊": "棋",
	"棖": "枨",
	"棗": "枣",
	"棟": "栋",
	"棡": "㭎",
	"棧": "栈",
	"棲": "栖",
	"棶": "梾",
	"椀": "椀",
	"椏": "桠",
	"椲": "㭏",
	"楇": "楇",
	"楊": "杨",
	"楓": "枫",
	"楨": "桢",
	"業": "业",
	"極": "极",
	"榘": "矩",
	"榦": "干",
	"榪": "杩",
	"榮": "荣",
	"榲": "榅",
	"榿": "桤",
	"構": "构",
	"槍": "枪",
	"槓": "杠",
	"槤": "梿",
	"槧": "椠",
	"槨": "椁",
	"槫": "槫",
	"槮": "椮",
	"槳": "桨",
	"槶": "椢",
	"槼": "椝",
	"樁": "桩",
	"樂": "乐",
	"樅": "枞",
	"樑": "梁",
	"樓": "楼",
	"標": "标",
	"樞": "枢",
	"樠": "樠",
	"樢": "㭤",
	"樣": "样",
	"樤": "樤",
	"樧": "榝",
	"樫": "㭴",
	"樳": "桪",
	"樸": "朴",
	"樹": "树",
	"樺": "桦",
	"樿": "椫",
	"橈": "桡",
	"橋": "桥",
	"機": "机",
	"橢": "椭",
	"橫": "横",
	"橯": "𣓿",
	"檁": "檩",
	"檉": "柽",
	"檔": "档",
	"檜": "桧",
	"檟": "槚",
	"檢": "检",
	"檣": "樯",
	"檭": "檭",
	"檮": "梼",
	"檯": "台",
	"檳": "槟",
	"檵": "檵",
	"檸": "柠",
	"檻": "槛",
	"櫃": "柜",
	"櫅": "櫅",
	"櫍": "𬃊",
	"櫓": "橹",
	"櫚": "榈",
	"櫛": "栉",
	"櫝": "椟",
	"櫞": "橼",
	"櫟": "栎",
	"櫠": "櫠",
	"櫥": "橱",
	"櫧": "槠",
	"櫨": "栌",
	"櫪": "枥",
	"櫫": "橥",
	"櫬": "榇",
	"櫱": "蘖",
	"櫳": "栊",
	"櫸": "榉",
	"櫻": "樱",
	"欄": "栏",
	"欅": "榉",
	"欇": "欇",
	"權": "权",
	"欍": "欍",
	"欏": "椤",
	"欐": "欐",
	"欑": "欑",
	"欒": "栾",
	"欓": "𣗋",
	"欖": "榄",
	"欘": "欘",
	"欞": "棂",
	"欽": "钦",
	"歎": "叹",
	"歐": "欧",
	"歟": "欤",
	"歡": "欢",
	"歲": "岁",
	"歷": "历",
	"歸": "归",
	"歿": "殁",
	"殘": "残",
	"殞": "殒",
	"殢": "殢",
	"殤": "殇",
	"殨": "㱮",
	"殫": "殚",
	"殭": "僵",
	"殮": "殓",
	"殯": "殡",
	"殰": "㱩",
	"殲": "歼",
	"殺": "杀",
	"殻": "壳",
	"殼": "壳",
	"毀": "毁",
	"毆": "殴",
	"毊": "毊",
	"毿": "毵",
	"氂": "牦",
	"氈": "毡",
	"氌": "氇",
	"氣": "气",
	"氫": "氢",
	"氬": "氩",
	"氭": "氭",
	"氳": "氲",
	"氾": "泛",
	"汎": "泛",
	"汙": "污",
	"決": "决",
	"沈": "沈",
	"沒": "没",
	"沖": "冲",
	"況": "况",
	"泝": "溯",
	"洩": "泄",
	"洶": "汹",
	"浹": "浃",
	"浿": "𬇙",
	"涇": "泾",
	"涗": "涚",
	"涼": "凉",
	"淒": "凄",
	"淚": "泪",
	"淥": "渌",
	"淨": "净",
	"淩": "凌",
	"淪": "沦",
	"淵": "渊",
	"淶": "涞",
	"淺": "浅",
	"淼": "淼",
	"渙": "涣",
	"減": "减",
	"渢": "沨",
	"渦": "涡",
	"測": "测",
	"渾": "浑",
	"湊": "凑",
	"湋": "𣲗",
	"湞": "浈",
	"湧": "涌",
	"湯": "汤",
	"溈": "沩",
	"準": "准",
	"溝": "沟",
	"溡": "溡",
	"溫": "温",
	"溮": "浉",
	"溳": "涢",
	"溼": "湿",
	"滄": "沧",
	"滅": "灭",
	"滌": "涤",
	"滎": "荥",
	"滙": "汇",
	"滬": "沪",
	"滯": "滞",
	"滲": "渗",
	"滷": "卤",
	"滸": "浒",
	"滻": "浐",
	"滾": "滚",
	"滿": "满",
	"漁": "渔",
	"漊": "溇",
	"漍": "𬇹",
	"漚": "沤",
	"漢": "汉",
	"漣": "涟",
	"漬": "渍",
	"漲": "涨",
	"漵": "溆",
	"漸": "渐",
	"漿": "浆",
	"潁": "颍",
	"潑": "泼",
	"潔": "洁",
	"潕": "𣲘",
	"潙": "沩",
	"潚": "㴋",
	"潛": "潜",
	"潣": "潣",
	"潤": "润",
	"潯": "浔",
	"潰": "溃",
	"潷": "滗",
	"潿": "涠",
	"澀": "涩",
	"澂": "澂",
	"澅": "澅",
	"澆": "浇",
	"澇": "涝",
	"澐": "沄",
	"澗": "涧",
	"澠": "渑",
	"澤": "泽",
	"澦": "滪",
	"澩": "泶",
	"澫": "𬇕",
	"澬": "澬",
	"澮": "浍",
	"澱": "淀",
	"澾": "㳠",
	"濁": "浊",
	"濃": "浓",
	"濄": "㳡",
	"濆": "𣸣",
	"濕": "湿",
	"濘": "泞",
	"濚": "溁",
	"濛": "蒙",
	"濜": "浕",
	"濟": "济",
	"濤": "涛",
	"濧": "㳔",
	"濫": "滥",
	"濰": "潍",
	"濱": "滨",
	"濺": "溅",
	"濼": "泺",
	"濾": "滤",
	"濿": "濿",
	"瀂": "澛",
	"瀃": "瀃",
	"瀅": "滢",
	"瀆": "渎",
	"瀇": "㲿",
	"瀉": "泻",
	"瀋": "沈",
	"瀏": "浏",
	"瀕": "濒",
	"瀘": "泸",
	"瀝": "沥",
	"瀟": "潇",
	"瀠": "潆",
	"瀦": "潴",
	"瀧": "泷",
	"瀨": "濑",
	"瀰": "弥",
	"瀲": "潋",
	"瀾": "澜",
	"灃": "沣",
	"灄": "滠",
	"灍": "灍",
	"灑": "洒",
	"灒": "𪷽",
	"灕": "漓",
	"灘": "滩",
	"灙": "𣺼",
	"灝": "灏",
	"灡": "㳕",
	"灣": "湾",
	"灤": "滦",
	"灧": "滟",
	"灩": "滟",
	"災": "灾",
	"為": "为",
	"烏": "乌",
	"烴": "烃",
	"無": "无",
	"煇": "煇",
	"煉": "炼",
	"煒": "炜",
	"煙": "烟",
	"煢": "茕",
	"煥": "焕",
	"煩": "烦",
	"煬": "炀",
	"煱": "㶽",
	"熂": "熂",
	"熅": "煴",
	"熉": "熉",
	"熌": "熌",
	"熒": "荧",
	"熓": "熓",
	"熗": "炝",
	"熚": "熚",
	"熡": "熡",
	"熰": "𬉼",
	"熱": "热",
	"熲": "颎",
	"熾": "炽",
	"燀": "𬊤",
	"燁": "烨",
	"燈": "灯",
	"燉": "炖",
	"燒": "烧",
	"燖": "𬊈",
	"燙": "烫",
	"燜": "焖",
	"營": "营",
	"燦": "灿",
	"燬": "毁",
	"燭": "烛",
	"燴": "烩",
	"燶": "㶶",
	"燻": "熏",
	"燼": "烬",
	"燾": "焘",
	"爃": "爃",
	"爄": "爄",
	"爇": "爇",
	"爍": "烁",
	"爐": "炉",
	"爖": "爖",
	"爛": "烂",
	"爥": "爥",
	"爧": "爧",
	"爭": "争",
	"爲": "为",
	"爺": "爷",
	"爾": "尔",
	"牀": "床",
	"牆": "墙",
	"牘": "牍",
	"牴": "抵",
	"牽": "牵",
	"犇": "犇",
	"犖": "荦",
	"犛": "牦",
	"犞": "犞",
	"犢": "犊",
	"犧": "牺",
	"狀": "状",
	"狹": "狭",
	"狽": "狈",
	"猌": "猌",
	"猙": "狰",
	"猶": "犹",
	"猻": "狲",
	"獁": "犸",
	"獃": "呆",
	"獄": "狱",
	"獅": "狮",
	"獊": "獊",
	"獎": "奖",
	"獨": "独",
	"獩": "獩",
	"獪": "狯",
	"獫": "猃",
	"獮": "狝",
	"獰": "狞",
	"獱": "㺍",
	"獲": "获",
	"獵": "猎",
	"獷": "犷",
	"獸": "兽",
	"獺": "獭",
	"獻": "献",
	"獼": "猕",
	"玀": "猡",
	"玁": "玁",
	"珼": "珼",
	"現": "现",
	"琱": "雕",
	"琺": "珐",
	"琿": "珲",
	"瑋": "玮",
	"瑒": "玚",
	"瑣": "琐",
	"瑤": "瑶",
	"瑩": "莹",
	"瑪": "玛",
	"瑲": "玱",
	"瑻": "瑻",
	"瑽": "瑽",
	"璉": "琏",
	"璊": "𫞩",
	"璕": "𬍤",
	"璗": "𬍡",
	"璝": "璝",
	"璡": "琎",
	"璣": "玑",
	"璦": "瑷",
	"璫": "珰",
	"璯": "㻅",
	"環": "环",
	"璵": "玙",
	"璸": "瑸",
	"璼": "璼",
	"璽": "玺",
	"璾": "璾",
	"璿": "璇",
	"瓄": "瓄",
	"瓅": "𬍛",
	"瓊": "琼",
	"瓏": "珑",
	"瓔": "璎",
	"瓕": "瓕",
	"瓚": "瓒",
	"瓛": "𤩽",
	"甌": "瓯",
	"甕": "瓮",
	"產": "产",
	"産": "产",
	"甦": "甦",
	"甯": "甯",
	"畝": "亩",
	"畢": "毕",
	"畫": "画",
	"異": "异",
	"畵": "画",
	"當": "当",
	"畼": "畼",
	"疇": "畴",
	"疊": "叠",
	"痙": "痉",
	"痠": "酸",
	"痮": "痮",
	"痾": "疴",
	"瘂": "痖",
	"瘋": "疯",
	"瘍": "疡",
	"瘓": "痪",
	"瘞": "瘗",
	"瘡": "疮",
	"瘧": "疟",
	"瘮": "瘆",
	"瘱": "瘱",
	"瘲": "疭",
	"瘺": "瘘",
	"瘻": "瘘",
	"療": "疗",
	"癆": "痨",
	"癇": "痫",
	"癉": "瘅",
	"癐": "癐",
	"癒": "愈",
	"癘": "疠",
	"癟": "瘪",
	"癡": "痴",
	"癢": "痒",
	"癤": "疖",
	"癥": "症",
	"癧": "疬",
	"癩": "癞",
	"癬": "癣",
	"癭": "瘿",
	"癮": "瘾",
	"癰": "痈",
	"癱": "瘫",
	"癲": "癫",
	"發": "发",
	"皁": "皂",
	"皚": "皑",
	"皟": "皟",
	"皰": "疱",
	"皸": "皲",
	"皺": "皱",
	"盃": "杯",
	"盜": "盗",
	"盞": "盏",
	"盡": "尽",
	"監": "监",
	"盤": "盘",
	"盧": "卢",
	"盨": "盨",
	"盪": "荡",
	"眝": "眝",
	"眞": "真",
	"眥": "眦",
	"眾": "众",
	"睍": "𪾢",
	"睏": "困",
	"睜": "睁",
	"睞": "睐",
	"瞘": "眍",
	"瞜": "䁖",
	"瞞": "瞒",
	"瞤": "瞤",
	"瞭": "瞭",
	"瞶": "瞆",
	"瞼": "睑",
	"矇": "蒙",
	"矉": "矉",
	"矑": "矑",
	"矓": "眬",
	"矚": "瞩",
	"矯": "矫",
	"硃": "朱",
	"硜": "硁",
	"硤": "硖",
	"硨": "砗",
	"硯": "砚",
	"碕": "埼",
	"碙": "碙",
	"碩": "硕",
	"碭": "砀",
	"碸": "砜",
	"確": "确",
	"碼": "码",
	"碽": "䂵",
	"磑": "硙",
	"磚": "砖",
	"磠": "硵",
	"磣": "碜",
	"磧": "碛",
	"磯": "矶",
	"磽": "硗",
	"磾": "䃅",
	"礄": "硚",
	"礆": "礆",
	"礎": "础",
	"礐": "𬒈",
	"礒": "礒",
	"礙": "碍",
	"礦": "矿",
	"礪": "砺",
	"礫": "砾",
	"礬": "矾",
	"礮": "礮",
	"礱": "砻",
	"祇": "祇",
	"祕": "秘",
	"祿": "禄",
	"禍": "祸",
	"禎": "祯",
	"禕": "祎",
	"禡": "祃",
	"禦": "御",
	"禪": "禅",
	"禮": "礼",
	"禰": "祢",
	"禱": "祷",
	"禿": "秃",
	"秈": "籼",
	"稅": "税",
	"稈": "秆",
	"稏": "䅉",
	"稜": "棱",
	"稟": "禀",
	"種": "种",
	"稱": "称",
	"穀": "谷",
	"穇": "䅟",
	"穌": "稣",
	"積": "积",
	"穎": "颖",
	"穠": "秾",
	"穡": "穑",
	"穢": "秽",
	"穩": "稳",
	"穫": "获",
	"穭": "穞",
	"窩": "窝",
	"窪": "洼",
	"窮": "穷",
	"窯": "窑",
	"窵": "窎",
	"窶": "窭",
	"窺": "窥",
	"竄": "窜",
	"竅": "窍",
	"竇": "窦",
	"竈": "灶",
	"竊": "窃",
	"竚": "竚",
	"竪": "竖",
	"竱": "竱",
	"競": "竞",
	"筆": "笔",
	"筍": "笋",
	"筦": "筦",
	"筧": "笕",
	"筴": "䇲",
	"箇": "个",
	"箋": "笺",
	"箏": "筝",
	"箚": "札",
	"節": "节",
	"範": "范",
	"築": "筑",
	"篋": "箧",
	"篔": "筼",
	"篘": "篘",
	"篠": "筿",
	"篢": "𬕂",
	"篤": "笃",
	"篩": "筛",
	"篳": "筚",
	"篸": "𥮾",
	"簀": "箦",
	"簂": "簂",
	"簍": "篓",
	"簑": "蓑",
	"簞": "箪",
	"簡": "简",
	"簢": "簢",
	"簣": "篑",
	"簫": "箫",
	"簹": "筜",
	"簽": "签",
	"簾": "帘",
	"籃": "篮",
	"籅": "𥫣",
	"籋": "籋",
	"籌": "筹",
	"籔": "䉤",
	"籙": "箓",
	"籛": "篯",
	"籜": "箨",
	"籟": "籁",
	"籠": "笼",
	"籤": "签",
	"籩": "笾",
	"籪": "簖",
	"籬": "篱",
	"籮": "箩",
	"籲": "吁",
	"粵": "粤",
	"糉": "粽",
	"糝": "糁",
	"糞": "粪",
	"糧": "粮",
	"糰": "团",
	"糲": "粝",
	"糴": "籴",
	"糶": "粜",
	"糹": "纟",
	"糺": "糺",
	"糾": "纠",
	"紀": "纪",
	"紂": "纣",
	"紃": "𬘓",
	"約": "约",
	"紅": "红",
	"紆": "纡",
	"紇": "纥",
	"紈": "纨",
	"紉": "纫",
	"紋": "纹",
	"納": "纳",
	"紐": "纽",
	"紓": "纾",
	"純": "纯",
	"紕": "纰",
	"紖": "纼",
	"紗": "纱",
	"紘": "纮",
	"紙": "纸",
	"級": "级",
	"紛": "纷",
	"紜": "纭",
	"紝": "纴",
	"紞": "𬘘",
	"紟": "紟",
	"紡": "纺",
	"紬": "䌷",
	"紮": "扎",
	"細": "细",
	"紱": "绂",
	"紲": "绁",
	"紳": "绅",
	"紵": "纻",
	"紹": "绍",
	"紺": "绀",
	"紼": "绋",
	"紿": "绐",
	"絀": "绌",
	"絁": "絁",
	"終": "终",
	"絃": "弦",
	"組": "组",
	"絅": "䌹",
	"絆": "绊",
	"絍": "絍",
	"絎": "绗",
	"結": "结",
	"絕": "绝",
	"絙": "絙",
	"絛": "绦",
	"絜": "絜",
	"絝": "绔",
	"絞": "绞",
	"絡": "络",
	"絢": "绚",
	"絥": "絥",
	"給": "给",
	"絧": "絧",
	"絨": "绒",
	"絪": "𬘡",
	"絰": "绖",
	"統": "统",
	"絲": "丝",
	"絳": "绛",
	"絶": "绝",
	"絹": "绢",
	"絺": "𫄨",
	"綀": "綀",
	"綁": "绑",
	"綃": "绡",
	"綄": "𬘫",
	"綆": "绠",
	"綇": "綇",
	"綈": "绨",
	"綉": "绣",
	"綋": "綋",
	"綌": "绤",
	"綎": "𬘩",
	"綏": "绥",
	"綐": "䌼",
	"綑": "捆",
	"經": "经",
	"綖": "𫄧",
	"綜": "综",
	"綝": "𬘭",
	"綞": "缍",
	"綟": "綟",
	"綠": "绿",
	"綡": "𫟅",
	"綢": "绸",
	"綣": "绻",
	"綧": "𬘯",
	"綪": "𬘬",
	"綫": "线",
	"綬": "绶",
	"維": "维",
	"綯": "绹",
	"綰": "绾",
	"綱": "纲",
	"網": "网",
	"綳": "绷",
	"綴": "缀",
	"綵": "彩",
	"綸": "纶",
	"綹": "绺",
	"綺": "绮",
	"綻": "绽",
	"綽": "绰",
	"綾": "绫",
	"綿": "绵",
	"緄": "绲",
	"緇": "缁",
	"緊": "紧",
	"緋": "绯",
	"緍": "緍",
	"緑": "绿",
	"緒": "绪",
	"緓": "绬",
	"緔": "绱",
	"緗": "缃",
	"緘": "缄",
	"緙": "缂",
	"線": "线",
	"緝": "缉",
	"緞": "缎",
	"緟": "緟",
	"締": "缔",
	"緡": "缗",
	"緣": "缘",
	"緤": "緤",
	"緦": "缌",
	"編": "编",
	"緩": "缓",
	"緬": "缅",
	"緮": "緮",
	"緯": "纬",
	"緰": "緰",
	"緱": "缑",
	"緲": "缈",
	"練": "练",
	"緶": "缏",
	"緷": "緷",
	"緸": "緸",
	"緹": "缇",
	"緻": "致",
	"緼": "缊",
	"縈": "萦",
	"縉": "缙",
	"縊": "缢",
	"縋": "缒",
	"縍": "縍",
	"縎": "縎",
	"縐": "绉",
	"縑": "缣",
	"縕": "缊",
	"縗": "缞",
	"縛": "缚",
	"縝": "缜",
	"縞": "缟",
	"縟": "缛",
	"縣": "县",
	"縧": "绦",
	"縫": "缝",
	"縬": "縬",
	"縭": "缡",
	"縮": "缩",
	"縯": "𬙂",
	"縰": "縰",
	"縱": "纵",
	"縲": "缧",
	"縳": "䌸",
	"縴": "纤",
	"縵": "缦",
	"縶": "絷",
	"縷": "缕",
	"縸": "縸",
	"縹": "缥",
	"縺": "縺",
	"總": "总",
	"績": "绩",
	"繂": "繂",
	"繃": "绷",
	"繅": "缫",
	"繆": "缪",
	"繈": "繈",
	"繏": "繏",
	"繐": "繐",
	"繒": "缯",
	"繓": "繓",
	"織": "织",
	"繕": "缮",
	"繚": "缭",
	"繞": "绕",
	"繟": "繟",
	"繡": "绣",
	"繢": "缋",
	"繨": "繨",
	"繩": "绳",
	"繪": "绘",
	"繫": "系",
	"繬": "繬",
	"繭": "茧",
	"繮": "缰",
	"繯": "缳",
	"繰": "缲",
	"繳": "缴",
	"繶": "𫄷",
	"繷": "繷",
	"繸": "䍁",
	"繹": "绎",
	"繻": "𦈡",
	"繼": "继",
	"繽": "缤",
	"繾": "缱",
	"繿": "䍀",
	"纁": "𫄸",
	"纆": "𬙊",
	"纇": "颣",
	"纈": "缬",
	"纊": "纩",
	"續": "续",
	"纍": "累",
	"纏": "缠",
	"纓": "缨",
	"纔": "才",
	"纕": "𬙋",
	"纖": "纤",
	"纗": "纗",
	"纘": "缵",
	"纚": "纚",
	"纜": "缆",
	"缽": "钵",
	"罃": "䓨",
	"罈": "坛",
	"罌": "罂",
	"罎": "坛",
	"罰": "罚",
	"罵": "骂",
	"罷": "罢",
	"羅": "罗",
	"羆": "罴",
	"羈": "羁",
	"羋": "芈",
	"羣": "群",
	"羥": "羟",
	"羨": "羡",
	"義": "义",
	"羵": "羵",
	"羶": "膻",
	"習": "习",
	"翫": "玩",
	"翬": "翚",
	"翹": "翘",
	"翽": "翙",
	"耑": "耑",
	"耬": "耧",
	"耮": "耢",
	"聖": "圣",
	"聞": "闻",
	"聯": "联",
	"聰": "聪",
	"聲": "声",
	"聳": "耸",
	"聵": "聩",
	"聶": "聂",
	"職": "职",
	"聹": "聍",
	"聻": "聻",
	"聽": "听",
	"聾": "聋",
	"肅": "肃",
	"脅": "胁",
	"脈": "脉",
	"脛": "胫",
	"脣": "唇",
	"脥": "脥",
	"脩": "修",
	"脫": "脱",
	"脹": "胀",
	"腎": "肾",
	"腖": "胨",
	"腡": "脶",
	"腦": "脑",
	"腪": "腪",
	"腫": "肿",
	"腳": "脚",
	"腸": "肠",
	"膃": "腽",
	"膕": "腘",
	"膚": "肤",
	"膞": "䏝",
	"膠": "胶",
	"膢": "𦝼",
	"膩": "腻",
	"膹": "膹",
	"膽": "胆",
	"膾": "脍",
	"膿": "脓",
	"臉": "脸",
	"臍": "脐",
	"臏": "膑",
	"臗": "臗",
	"臘": "腊",
	"臚": "胪",
	"臟": "脏",
	"臠": "脔",
	"臢": "臜",
	"臥": "卧",
	"臨": "临",
	"臺": "台",
	"與": "与",
	"興": "兴",
	"舉": "举",
	"舊": "旧",
	"舖": "铺",
	"舘": "馆",
	"艙": "舱",
	"艣": "艣",
	"艤": "舣",
	"艦": "舰",
	"艫": "舻",
	"艱": "艰",
	"艷": "艳",
	"芻": "刍",
	"苧": "苎",
	"茲": "兹",
	"荊": "荆",
	"莊": "庄",
	"莖": "茎",
	"莢": "荚",
	"莧": "苋",
	"菉": "菉",
	"菕": "菕",
	"華": "华",
	"菴": "庵",
	"菸": "烟",
	"萇": "苌",
	"萊": "莱",
	"萬": "万",
	"萴": "荝",
	"萵": "莴",
	"葉": "叶",
	"葒": "荭",
	"葝": "葝",
	"葤": "荮",
	"葦": "苇",
	"葯": "药",
	"葷": "荤",
	"蒍": "𫇭",
	"蒐": "搜",
	"蒓": "莼",
	"蒔": "莳",
	"蒕": "蒀",
	"蒞": "莅",
	"蒭": "蒭",
	"蒼": "苍",
	"蓀": "荪",
	"蓆": "席",
	"蓋": "盖",
	"蓧": "蓧",
	"蓮": "莲",
	"蓯": "苁",
	"蓴": "莼",
	"蓽": "荜",
	"蔄": "𬜬",
	"蔔": "卜",
	"蔘": "参",
	"蔞": "蒌",
	"蔣": "蒋",
	"蔥": "葱",
	"蔦": "茑",
	"蔭": "荫",
	"蔯": "𫈟",
	"蔿": "𫇭",
	"蕁": "荨",
	"蕆": "蒇",
	"蕎": "荞",
	"蕒": "荬",
	"蕓": "芸",
	"蕕": "莸",
	"蕘": "荛",
	"蕝": "蕝",
	"蕢": "蒉",
	"蕩": "荡",
	"蕪": "芜",
	"蕭": "萧",
	"蕳": "蕳",
	"蕷": "蓣",
	"蕽": "蕽",
	"薀": "蕰",
	"薆": "薆",
	"薈": "荟",
	"薊": "蓟",
	"薌": "芗",
	"薑": "姜",
	"薔": "蔷",
	"薘": "荙",
	"薟": "莶",
	"薦": "荐",
	"薩": "萨",
	"薳": "薳",
	"薴": "苧",
	"薵": "䓓",
	"薹": "苔",
	"薺": "荠",
	"藉": "藉",
	"藍": "蓝",
	"藎": "荩",
	"藝": "艺",
	"藥": "药",
	"藪": "薮",
	"藭": "䓖",
	"藴": "蕴",
	"藶": "苈",
	"藷": "藷",
	"藹": "蔼",
	"藺": "蔺",
	"蘀": "萚",
	"蘄": "蕲",
	"蘆": "芦",
	"蘇": "苏",
	"蘊": "蕴",
	"蘋": "苹",
	"蘚": "藓",
	"蘞": "蔹",
	"蘟": "𦻕",
	"蘢": "茏",
	"蘭": "兰",
	"蘺": "蓠",
	"蘿": "萝",
	"虆": "蔂",
	"虉": "𬟁",
	"處": "处",
	"虛": "虚",
	"虜": "虏",
	"號": "号",
	"虧": "亏",
	"虯": "虬",
	"蛺": "蛱",
	"蛻": "蜕",
	"蜆": "蚬",
	"蝀": "𬟽",
	"蝕": "蚀",
	"蝟": "猬",
	"蝦": "虾",
	"蝨": "虱",
	"蝸": "蜗",
	"螄": "蛳",
	"螞": "蚂",
	"螢": "萤",
	"螮": "䗖",
	"螻": "蝼",
	"螿": "螀",
	"蟂": "蟂",
	"蟄": "蛰",
	"蟈": "蝈",
	"蟎": "螨",
	"蟘": "蟘",
	"蟜": "蟜",
	"蟣": "虮",
	"蟬": "蝉",
	"蟯": "蛲",
	"蟲": "虫",
	"蟳": "𫊻",
	"蟶": "蛏",
	"蟻": "蚁",
	"蠀": "蠀",
	"蠁": "蚃",
	"蠅": "蝇",
	"蠆": "虿",
	"蠍": "蝎",
	"蠐": "蛴",
	"蠑": "蝾",
	"蠔": "蚝",
	"蠙": "蠙",
	"蠟": "蜡",
	"蠣": "蛎",
	"蠦": "蠦",
	"蠨": "蟏",
	"蠱": "蛊",
	"蠶": "蚕",
	"蠻": "蛮",
	"蠾": "蠾",
	"衆": "众",
	"衊": "蔑",
	"術": "术",
	"衕": "同",
	"衚": "胡",
	"衛": "卫",
	"衝": "冲",
	"衹": "衹",
	"袞": "衮",
	"袷": "夹",
	"裊": "袅",
	"裏": "里",
	"補": "补",
	"裝": "装",
	"裡": "里",
	"製": "制",
	"複": "复",
	"褌": "裈",
	"褘": "袆",
	"褲": "裤",
	"褳": "裢",
	"褸": "褛",
	"褻": "亵",
	"襀": "𫌀",
	"襇": "裥",
	"襉": "裥",
	"襏": "袯",
	"襓": "襓",
	"襖": "袄",
	"襗": "襗",
	"襘": "襘",
	"襝": "裣",
	"襠": "裆",
	"襤": "褴",
	"襪": "袜",
	"襬": "摆",
	"襯": "衬",
	"襰": "襰",
	"襲": "袭",
	"襴": "襕",
	"襵": "襵",
	"覆": "覆",
	"覈": "核",
	"見": "见",
	"覎": "觃",
	"規": "规",
	"覓": "觅",
	"視": "视",
	"覘": "觇",
	"覛": "覛",
	"覡": "觋",
	"覥": "觍",
	"覦": "觎",
	"親": "亲",
	"覬": "觊",
	"覯": "觏",
	"覲": "觐",
	"覷": "觑",
	"覹": "覹",
	"覺": "觉",
	"覼": "覼",
	"覽": "览",
	"覿": "觌",
	"觀": "观",
	"觴": "觞",
	"觶": "觯",
	"觸": "触",
	"訁": "讠",
	"訂": "订",
	"訃": "讣",
	"計": "计",
	"訊": "讯",
	"訌": "讧",
	"討": "讨",
	"訏": "𬣙",
	"訐": "讦",
	"訑": "訑",
	"訒": "讱",
	"訓": "训",
	"訕": "讪",
	"訖": "讫",
	"託": "托",
	"記": "记",
	"訛": "讹",
	"訜": "訜",
	"訝": "讶",
	"訞": "訞",
	"訟": "讼",
	"訢": "䜣",
	"訣": "诀",
	"訥": "讷",
	"訨": "訨",
	"訩": "讻",
	"訪": "访",
	"設": "设",
	"許": "许",
	"訴": "诉",
	"訶": "诃",
	"診": "诊",
	"註": "注",
	"証": "证",
	"詀": "𧮪",
	"詁": "诂",
	"詆": "诋",
	"詊": "詊",
	"詎": "讵",
	"詐": "诈",
	"詑": "詑",
	"詒": "诒",
	"詓": "詓",
	"詔": "诏",
	"評": "评",
	"詖": "诐",
	"詗": "诇",
	"詘": "诎",
	"詛": "诅",
	"詝": "𬣞",
	"詞": "词",
	"詠": "咏",
	"詡": "诩",
	"詢": "询",
	"詣": "诣",
	"試": "试",
	"詩": "诗",
	"詪": "𬣳",
	"詫": "诧",
	"詬": "诟",
	"詭": "诡",
	"詮": "诠",
	"詰": "诘",
	"話": "话",
	"該": "该",
	"詳": "详",
	"詵": "诜",
	"詷": "𫍣",
	"詼": "诙",
	"詿": "诖",
	"誂": "誂",
	"誄": "诔",
	"誅": "诛",
	"誆": "诓",
	"誇": "夸",
	"誋": "誋",
	"誌": "志",
	"認": "认",
	"誑": "诳",
	"誒": "诶",
	"誕": "诞",
	"誘": "诱",
	"誚": "诮",
	"語": "语",
	"誠": "诚",
	"誡": "诫",
	"誣": "诬",
	"誤": "误",
	"誥": "诰",
	"誦": "诵",
	"誨": "诲",
	"說": "说",
	"誫": "誫",
	"説": "说",
	"誰": "谁",
	"課": "课",
	"誳": "誳",
	"誴": "誴",
	"誶": "谇",
	"誷": "誷",
	"誹": "诽",
	"誺": "誺",
	"誼": "谊",
	"誾": "訚",
	"調": "调",
	"諂": "谄",
	"諄": "谆",
	"談": "谈",
	"諉": "诿",
	"請": "请",
	"諍": "诤",
	"諏": "诹",
	"諑": "诼",
	"諒": "谅",
	"諓": "𬣡",
	"論": "论",
	"諗": "谂",
	"諛": "谀",
	"諜": "谍",
	"諝": "谞",
	"諞": "谝",
	"諟": "𬤊",
	"諡": "谥",
	"諢": "诨",
	"諣": "諣",
	"諤": "谔",
	"諥": "諥",
	"諦": "谛",
	"諧": "谐",
	"諫": "谏",
	"諭": "谕",
	"諮": "咨",
	"諯": "諯",
	"諰": "諰",
	"諱": "讳",
	"諲": "𬤇",
	"諳": "谙",
	"諴": "𫍯",
	"諶": "谌",
	"諷": "讽",
	"諸": "诸",
	"諺": "谚",
	"諼": "谖",
	"諾": "诺",
	"謀": "谋",
	"謁": "谒",
	"謂": "谓",
	"謄": "誊",
	"謅": "诌",
	"謆": "謆",
	"謉": "謉",
	"謊": "谎",
	"謎": "谜",
	"謏": "𫍲",
	"謐": "谧",
	"謔": "谑",
	"謖": "谡",
	"謗": "谤",
	"謙": "谦",
	"謚": "谥",
	"講": "讲",
	"謝": "谢",
	"謠": "谣",
	"謡": "谣",
	"謨": "谟",
	"謫": "谪",
	"謬": "谬",
	"謭": "谫",
	"謯": "謯",
	"謱": "謱",
	"謳": "讴",
	"謸": "謸",
	"謹": "谨",
	"謾": "谩",
	"譁": "哗",
	"譂": "譂",
	"譅": "譅",
	"譆": "譆",
	"證": "证",
	"譊": "譊",
	"譎": "谲",
	"譏": "讥",
	"譑": "譑",
	"譓": "𬤝",
	"譖": "谮",
	"識": "识",
	"譙": "谯",
	"譚": "谭",
	"譜": "谱",
	"譞": "𫍽",
	"譟": "噪",
	"譨": "譨",
	"譫": "谵",
	"譭": "毁",
	"譯": "译",
	"議": "议",
	"譴": "谴",
	"護": "护",
	"譸": "诪",
	"譽": "誉",
	"譾": "谫",
	"讀": "读",
	"讅": "谉",
	"變": "变",
	"讋": "詟",
	"讌": "䜩",
	"讎": "雠",
	"讒": "谗",
	"讓": "让",
	"讕": "谰",
	"讖": "谶",
	"讚": "赞",
	"讜": "谠",
	"讞": "谳",
	"谿": "溪",
	"豈": "岂",
	"豎": "竖",
	"豐": "丰",
	"豔": "艳",
	"豬": "猪",
	"豵": "豵",
	"豶": "豮",
	"貍": "狸",
	"貓": "猫",
	"貗": "貗",
	"貙": "䝙",
	"貝": "贝",
	"貞": "贞",
	"貟": "贠",
	"負": "负",
	"財": "财",
	"貢": "贡",
	"貧": "贫",
	"貨": "货",
	"販": "贩",
	"貪": "贪",
	"貫": "贯",
	"責": "责",
	"貯": "贮",
	"貰": "贳",
	"貲": "赀",
	"貳": "贰",
	"貴": "贵",
	"貶": "贬",
	"買": "买",
	"貸": "贷",
	"貺": "贶",
	"費": "费",
	"貼": "贴",
	"貽": "贻",
	"貿": "贸",
	"賀": "贺",
	"賁": "贲",
	"賂": "赂",
	"賃": "赁",
	"賄": "贿",
	"賅": "赅",
	"資": "资",
	"賈": "贾",
	"賊": "贼",
	"賑": "赈",
	"賒": "赊",
	"賓": "宾",
	"賕": "赇",
	"賙": "赒",
	"賚": "赉",
	"賜": "赐",
	"賝": "賝",
	"賞": "赏",
	"賟": "賟",
	"賠": "赔",
	"賡": "赓",
	"賢": "贤",
	"賣": "卖",
	"賤": "贱",
	"賦": "赋",
	"賧": "赕",
	"質": "质",
	"賫": "赍",
	"賬": "账",
	"賭": "赌",
	"賰": "䞐",
	"賴": "赖",
	"賵": "赗",
	"賺": "赚",
	"賻": "赙",
	"購": "购",
	"賽": "赛",
	"賾": "赜",
	"贃": "贃",
	"贄": "贽",
	"贅": "赘",
	"贇": "赟",
	"贈": "赠",
	"贉": "贉",
	"贊": "赞",
	"贋": "赝",
	"贍": "赡",
	"贏": "赢",
	"贐": "赆",
	"贑": "贑",
	"贓": "赃",
	"贔": "赑",
	"贖": "赎",
	"贗": "赝",
	"贚": "贚",
	"贛": "赣",
	"贜": "赃",
	"赬": "赪",
	"趕": "赶",
	"趙": "赵",
	"趨": "趋",
	"趲": "趱",
	"跡": "迹",
	"踐": "践",
	"踰": "逾",
	"踴": "踊",
	"蹌": "跄",
	"蹔": "蹔",
	"蹕": "跸",
	"蹟": "迹",
	"蹠": "跖",
	"蹣": "蹒",
	"蹤": "踪",
	"蹳": "蹳",
	"蹺": "跷",
	"蹻": "蹻",
	"躂": "跶",
	"躉": "趸",
	"躊": "踌",
	"躋": "跻",
	"躍": "跃",
	"躎": "䟢",
	"躑": "踯",
	"躒": "跞",
	"躓": "踬",
	"躕": "蹰",
	"躘": "躘",
	"躚": "跹",
	"躝": "躝",
	"躡": "蹑",
	"躥": "蹿",
	"躦": "躜",
	"躪": "躏",
	"軀": "躯",
	"軉": "軉",
	"車": "车",
	"軋": "轧",
	"軌": "轨",
	"軍": "军",
	"軏": "𫐄",
	"軑": "轪",
	"軒": "轩",
	"軔": "轫",
	"軕": "軕",
	"軗": "軗",
	"軛": "轭",
	"軜": "軜",
	"軝": "𬨂",
	"軟": "软",
	"軤": "轷",
	"軨": "軨",
	"軫": "轸",
	"軬": "軬",
	"軲": "轱",
	"軷": "軷",
	"軸": "轴",
	"軹": "轵",
	"軺": "轺",
	"軻": "轲",
	"軼": "轶",
	"軾": "轼",
	"軿": "軿",
	"較": "较",
	"輄": "𨐈",
	"輅": "辂",
	"輇": "辁",
	"輈": "辀",
	"載": "载",
	"輊": "轾",
	"輋": "𪨶",
	"輒": "辄",
	"輓": "挽",
	"輔": "辅",
	"輕": "轻",
	"輖": "輖",
	"輗": "𫐐",
	"輛": "辆",
	"輜": "辎",
	"輝": "辉",
	"輞": "辋",
	"輟": "辍",
	"輢": "輢",
	"輥": "辊",
	"輦": "辇",
	"輨": "輨",
	"輩": "辈",
	"輪": "轮",
	"輬": "辌",
	"輮": "𫐓",
	"輯": "辑",
	"輳": "辏",
	"輶": "𬨎",
	"輷": "輷",
	"輸": "输",
	"輻": "辐",
	"輼": "辒",
	"輾": "辗",
	"輿": "舆",
	"轀": "辒",
	"轂": "毂",
	"轄": "辖",
	"轅": "辕",
	"轆": "辘",
	"轇": "轇",
	"轉": "转",
	"轊": "轊",
	"轍": "辙",
	"轎": "轿",
	"轐": "轐",
	"轔": "辚",
	"轗": "轗",
	"轟": "轰",
	"轠": "轠",
	"轡": "辔",
	"轢": "轹",
	"轣": "轣",
	"轤": "轳",
	"辦": "办",
	"辭": "辞",
	"辮": "辫",
	"辯": "辩",
	"農": "农",
	"迴": "回",
	"迺": "迺",
	"逕": "径",
	"這": "这",
	"連": "连",
	"週": "周",
	"進": "进",
	"遊": "游",
	"運": "运",
	"過": "过",
	"達": "达",
	"違": "违",
	"遙": "遥",
	"遜": "逊",
	"遞": "递",
	"遠": "远",
	"遡": "溯",
	"適": "适",
	"遱": "遱",
	"遲": "迟",
	"遶": "绕",
	"遷": "迁",
	"選": "选",
	"遺": "遗",
	"遼": "辽",
	"邁": "迈",
	"還": "还",
	"邇": "迩",
	"邊": "边",
	"邏": "逻",
	"邐": "逦",
	"邨": "邨",
	"郟": "郏",
	"郵": "邮",
	"鄆": "郓",
	"鄉": "乡",
	"鄒": "邹",
	"鄔": "邬",
	"鄖": "郧",
	"鄟": "鄟",
	"鄧": "邓",
	"鄩": "𬩽",
	"鄭": "郑",
	"鄰": "邻",
	"鄲": "郸",
	"鄳": "𫑡",
	"鄴": "邺",
	"鄶": "郐",
	"鄺": "邝",
	"酇": "酂",
	"酈": "郦",
	"醃": "腌",
	"醖": "酝",
	"醜": "丑",
	"醞": "酝",
	"醟": "蒏",
	"醣": "糖",
	"醫": "医",
	"醬": "酱",
	"醱": "酦",
	"醲": "𬪩",
	"醶": "醶",
	"釀": "酿",
	"釁": "衅",
	"釃": "酾",
	"釅": "酽",
	"釋": "释",
	"釐": "厘",
	"釒": "钅",
	"釓": "钆",
	"釔": "钇",
	"釕": "钌",
	"釗": "钊",
	"釘": "钉",
	"釙": "钋",
	"釚": "釚",
	"針": "针",
	"釟": "釟",
	"釣": "钓",
	"釤": "钐",
	"釦": "扣",
	"釧": "钏",
	"釨": "釨",
	"釩": "钒",
	"釲": "釲",
	"釳": "釳",
	"釴": "𬬩",
	"釵": "钗",
	"釷": "钍",
	"釹": "钕",
	"釺": "钎",
	"釾": "䥺",
	"釿": "𬬱",
	"鈀": "钯",
	"鈁": "钫",
	"鈃": "钘",
	"鈄": "钭",
	"鈅": "钥",
	"鈆": "鈆",
	"鈇": "𫓧",
	"鈈": "钚",
	"鈉": "钠",
	"鈋": "鈋",
	"鈍": "钝",
	"鈎": "钩",
	"鈐": "钤",
	"鈑": "钣",
	"鈒": "钑",
	"鈔": "钞",
	"鈕": "钮",
	"鈖": "鈖",
	"鈗": "鈗",
	"鈛": "鈛",
	"鈞": "钧",
	"鈠": "鈠",
	"鈡": "钟",
	"鈣": "钙",
	"鈥": "钬",
	"鈦": "钛",
	"鈧": "钪",
	"鈮": "铌",
	"鈯": "鈯",
	"鈰": "铈",
	"鈲": "鈲",
	"鈳": "钶",
	"鈴": "铃",
	"鈷": "钴",
	"鈸": "钹",
	"鈹": "铍",
	"鈺": "钰",
	"鈽": "钸",
	"鈾": "铀",
	"鈿": "钿",
	"鉀": "钾",
	"鉁": "鉁",
	"鉅": "巨",
	"鉆": "钻",
	"鉈": "铊",
	"鉉": "铉",
	"鉊": "𬬿",
	"鉋": "铇",
	"鉍": "铋",
	"鉑": "铂",
	"鉔": "鉔",
	"鉕": "钷",
	"鉗": "钳",
	"鉚": "铆",
	"鉛": "铅",
	"鉝": "𫟷",
	"鉞": "钺",
	"鉠": "鉠",
	"鉢": "钵",
	"鉤": "钩",
	"鉥": "𬬸",
	"鉦": "钲",
	"鉧": "𬭁",
	"鉬": "钼",
	"鉭": "钽",
	"鉮": "𬬹",
	"鉳": "锫",
	"鉶": "铏",
	"鉷": "𫟹",
	"鉸": "铰",
	"鉺": "铒",
	"鉻": "铬",
	"鉽": "鉽",
	"鉾": "鉾",
	"鉿": "铪",
	"銀": "银",
	"銁": "銁",
	"銂": "銂",
	"銃": "铳",
	"銅": "铜",
	"銈": "𫓯",
	"銊": "銊",
	"銍": "铚",
	"銏": "銏",
	"銑": "铣",
	"銓": "铨",
	"銖": "铢",
	"銘": "铭",
	"銚": "铫",
	"銛": "铦",
	"銜": "衔",
	"銠": "铑",
	"銣": "铷",
	"銥": "铱",
	"銦": "铟",
	"銨": "铵",
	"銩": "铥",
	"銪": "铕",
	"銫": "铯",
	"銬": "铐",
	"銱": "铞",
	"銳": "锐",
	"銶": "𨱇",
	"銷": "销",
	"銹": "锈",
	"銻": "锑",
	"銼": "锉",
	"鋁": "铝",
	"鋂": "鋂",
	"鋃": "锒",
	"鋅": "锌",
	"鋇": "钡",
	"鋉": "鋉",
	"鋌": "铤",
	"鋏": "铗",
	"鋐": "𬭎",
	"鋒": "锋",
	"鋗": "𫓶",
	"鋙": "铻",
	"鋝": "锊",
	"鋟": "锓",
	"鋠": "鋠",
	"鋣": "铘",
	"鋤": "锄",
	"鋥": "锃",
	"鋦": "锔",
	"鋨": "锇",
	"鋩": "铓",
	"鋪": "铺",
	"鋭": "锐",
	"鋮": "铖",
	"鋯": "锆",
	"鋰": "锂",
	"鋱": "铽",
	"鋶": "锍",
	"鋸": "锯",
	"鋹": "𬬮",
	"鋼": "钢",
	"錀": "𬬭",
	"錁": "锞",
	"錂": "錂",
	"錄": "录",
	"錆": "锖",
	"錇": "锫",
	"錈": "锩",
	"錏": "铔",
	"錐": "锥",
	"錒": "锕",
	"錕": "锟",
	"錘": "锤",
	"錙": "锱",
	"錚": "铮",
	"錛": "锛",
	"錜": "錜",
	"錝": "錝",
	"錞": "𬭚",
	"錟": "锬",
	"錠": "锭",
	"錡": "锜",
	"錢": "钱",
	"錤": "𫓹",
	"錥": "錥",
	"錦": "锦",
	"錨": "锚",
	"錩": "锠",
	"錫": "锡",
	"錮": "锢",
	"錯": "错",
	"録": "录",
	"錳": "锰",
	"錶": "表",
	"錸": "铼",
	"錼": "镎",
	"錽": "錽",
	"鍀": "锝",
	"鍁": "锨",
	"鍃": "锪",
	"鍄": "鍄",
	"鍅": "钫",
	"鍆": "钔",
	"鍇": "锴",
	"鍈": "锳",
	"鍉": "鍉",
	"鍊": "炼",
	"鍋": "锅",
	"鍍": "镀",
	"鍒": "鍒",
	"鍔": "锷",
	"鍘": "铡",
	"鍚": "钖",
	"鍛": "锻",
	"鍠": "锽",
	"鍤": "锸",
	"鍥": "锲",
	"鍩": "锘",
	"鍬": "锹",
	"鍭": "𬭤",
	"鍮": "鍮",
	"鍰": "锾",
	"鍵": "键",
	"鍶": "锶",
	"鍺": "锗",
	"鍼": "针",
	"鍾": "钟",
	"鎂": "镁",
	"鎄": "锿",
	"鎇": "镅",
	"鎈": "鎈",
	"鎊": "镑",
	"鎌": "镰",
	"鎍": "鎍",
	"鎓": "𬭩",
	"鎔": "镕",
	"鎖": "锁",
	"鎘": "镉",
	"鎙": "鎙",
	"鎚": "锤",
	"鎛": "镈",
	"鎝": "𨱏",
	"鎞": "鎞",
	"鎡": "镃",
	"鎢": "钨",
	"鎣": "蓥",
	"鎦": "镏",
	"鎧": "铠",
	"鎩": "铩",
	"鎪": "锼",
	"鎬": "镐",
	"鎭": "镇",
	"鎮": "镇",
	"鎯": "鎯",
	"鎰": "镒",
	"鎲": "镋",
	"鎳": "镍",
	"鎵": "镓",
	"鎶": "鿔",
	"鎷": "鎷",
	"鎸": "镌",
	"鎿": "镎",
	"鏃": "镞",
	"鏆": "鏆",
	"鏇": "旋",
	"鏈": "链",
	"鏉": "鏉",
	"鏌": "镆",
	"鏍": "镙",
	"鏏": "𬭬",
	"鏐": "镠",
	"鏑": "镝",
	"鏗": "铿",
	"鏘": "锵",
	"鏚": "鏚",
	"鏜": "镗",
	"鏝": "镘",
	"鏞": "镛",
	"鏟": "铲",
	"鏡": "镜",
	"鏢": "镖",
	"鏤": "镂",
	"鏥": "鏥",
	"鏦": "鏦",
	"鏨": "錾",
	"鏰": "镚",
	"鏵": "铧",
	"鏷": "镤",
	"鏹": "镪",
	"鏺": "䥽",
	"鏻": "𬭸",
	"鏽": "锈",
	"鏾": "鏾",
	"鐃": "铙",
	"鐄": "𨱑",
	"鐇": "𫔍",
	"鐈": "鐈",
	"鐋": "铴",
	"鐍": "𫔎",
	"鐎": "鐎",
	"鐏": "𨱔",
	"鐐": "镣",
	"鐒": "铹",
	"鐓": "镦",
	"鐔": "镡",
	"鐘": "钟",
	"鐙": "镫",
	"鐝": "镢",
	"鐠": "镨",
	"鐥": "䦅",
	"鐦": "锎",
	"鐧": "锏",
	"鐨": "镄",
	"鐩": "𬭼",
	"鐪": "鐪",
	"鐫": "镌",
	"鐮": "镰",
	"鐯": "䦃",
	"鐲": "镯",
	"鐳": "镭",
	"鐵": "铁",
	"鐶": "镮",
	"鐸": "铎",
	"鐺": "铛",
	"鐼": "鐼",
	"鐽": "𫟼",
	"鐿": "镱",
	"鑀": "鑀",
	"鑄": "铸",
	"鑉": "鑉",
	"鑊": "镬",
	"鑌": "镔",
	"鑑": "鉴",
	"鑒": "鉴",
	"鑔": "镲",
	"鑕": "锧",
	"鑞": "镴",
	"鑠": "铄",
	"鑣": "镳",
	"鑥": "镥",
	"鑪": "𬬻",
	"鑭": "镧",
	"鑰": "钥",
	"鑱": "镵",
	"鑲": "镶",
	"鑴": "鑴",
	"鑷": "镊",
	"鑹": "镩",
	"鑼": "锣",
	"鑽": "钻",
	"鑾": "銮",
	"鑿": "凿",
	"钁": "镢",
	"钂": "镋",
	"長": "长",
	"門": "门",
	"閂": "闩",
	"閃": "闪",
	"閆": "闫",
	"閈": "闬",
	"閉": "闭",
	"開": "开",
	"閌": "闶",
	"閍": "閍",
	"閎": "闳",
	"閏": "闰",
	"閐": "閐",
	"閑": "闲",
	"閒": "闲",
	"間": "间",
	"閔": "闵",
	"閗": "閗",
	"閘": "闸",
	"閝": "閝",
	"閞": "閞",
	"閡": "阂",
	"閣": "阁",
	"閤": "合",
	"閥": "阀",
	"閨": "闺",
	"閩": "闽",
	"閫": "阃",
	"閬": "阆",
	"閭": "闾",
	"閱": "阅",
	"閲": "阅",
	"閵": "閵",
	"閶": "阊",
	"閹": "阉",
	"閻": "阎",
	"閼": "阏",
	"閽": "阍",
	"閾": "阈",
	"閿": "阌",
	"闃": "阒",
	"闆": "板",
	"闇": "暗",
	"闈": "闱",
	"闉": "𬮱",
	"闊": "阔",
	"闋": "阕",
	"闌": "阑",
	"闍": "阇",
	"闐": "阗",
	"闑": "𫔶",
	"闒": "阘",
	"闓": "闿",
	"闔": "阖",
	"闕": "阙",
	"闖": "闯",
	"關": "关",
	"闞": "阚",
	"闠": "阓",
	"闡": "阐",
	"闢": "辟",
	"闤": "阛",
	"闥": "闼",
	"阪": "阪",
	"陘": "陉",
	"陝": "陕",
	"陞": "升",
	"陣": "阵",
	"陰": "阴",
	"陳": "陈",
	"陸": "陆",
	"陽": "阳",
	"隉": "陧",
	"隊": "队",
	"階": "阶",
	"隑": "𬮿",
	"隕": "陨",
	"際": "际",
	"隤": "𬯎",
	"隨": "随",
	"險": "险",
	"隮": "𬯀",
	"隯": "陦",
	"隱": "隐",
	"隴": "陇",
	"隸": "隶",
	"隻": "只",
	"雋": "隽",
	"雖": "虽",
	"雙": "双",
	"雛": "雏",
	"雜": "杂",
	"雞": "鸡",
	"離": "离",
	"難": "难",
	"雲": "云",
	"電": "电",
	"霑": "沾",
	"霢": "霡",
	"霣": "霣",
	"霧": "雾",
	"霼": "霼",
	"霽": "霁",
	"靂": "雳",
	"靄": "霭",
	"靆": "叇",
	"靈": "灵",
	"靉": "叆",
	"靚": "靓",
	"靜": "静",
	"靝": "靔",
	"靦": "腼",
	"靧": "靧",
	"靨": "靥",
	"鞏": "巩",
	"鞝": "绱",
	"鞦": "秋",
	"鞽": "鞒",
	"鞾": "鞾",
	"韁": "缰",
	"韃": "鞑",
	"韆": "千",
	"韉": "鞯",
	"韋": "韦",
	"韌": "韧",
	"韍": "韨",
	"韓": "韩",
	"韙": "韪",
	"韚": "韚",
	"韛": "韛",
	"韜": "韬",
	"韝": "鞲",
	"韞": "韫",
	"韠": "韠",
	"韻": "韵",
	"響": "响",
	"頁": "页",
	"頂": "顶",
	"頃": "顷",
	"項": "项",
	"順": "顺",
	"頇": "顸",
	"須": "须",
	"頊": "顼",
	"頌": "颂",
	"頍": "𫠆",
	"頎": "颀",
	"頏": "颃",
	"預": "预",
	"頑": "顽",
	"頒": "颁",
	"頓": "顿",
	"頔": "𬱖",
	"頗": "颇",
	"領": "领",
	"頜": "颌",
	"頠": "𬱟",
	"頡": "颉",
	"頤": "颐",
	"頦": "颏",
	"頫": "𫖯",
	"頭": "头",
	"頮": "颒",
	"頰": "颊",
	"頲": "颋",
	"頴": "颕",
	"頵": "𫖳",
	"頷": "颔",
	"頸": "颈",
	"頹": "颓",
	"頻": "频",
	"頽": "颓",
	"顂": "顂",
	"顃": "顃",
	"顅": "顅",
	"顆": "颗",
	"題": "题",
	"額": "额",
	"顎": "颚",
	"顏": "颜",
	"顒": "颙",
	"顓": "颛",
	"顔": "颜",
	"顗": "𫖮",
	"願": "愿",
	"顙": "颡",
	"顛": "颠",
	"類": "类",
	"顢": "颟",
	"顣": "顣",
	"顥": "颢",
	"顧": "顾",
	"顫": "颤",
	"顬": "颥",
	"顯": "显",
	"顰": "颦",
	"顱": "颅",
	"顳": "颞",
	"顴": "颧",
	"風": "风",
	"颭": "飐",
	"颮": "飑",
	"颯": "飒",
	"颰": "颰",
	"颱": "台",
	"颳": "刮",
	"颶": "飓",
	"颷": "颷",
	"颸": "飔",
	"颺": "飏",
	"颻": "飖",
	"颼": "飕",
	"颾": "颾",
	"飀": "飗",
	"飄": "飘",
	"飆": "飙",
	"飈": "飚",
	"飋": "飋",
	"飛": "飞",
	"飠": "饣",
	"飢": "饥",
	"飣": "饤",
	"飥": "饦",
	"飦": "飦",
	"飩": "饨",
	"飪": "饪",
	"飫": "饫",
	"飭": "饬",
	"飯": "饭",
	"飱": "飧",
	"飲": "饮",
	"飴": "饴",
	"飵": "飵",
	"飶": "飶",
	"飼": "饲",
	"飽": "饱",
	"飾": "饰",
	"飿": "饳",
	"餃": "饺",
	"餄": "饸",
	"餅": "饼",
	"餈": "糍",
	"餉": "饷",
	"養": "养",
	"餌": "饵",
	"餎": "饹",
	"餏": "饻",
	"餑": "饽",
	"餒": "馁",
	"餓": "饿",
	"餔": "餔",
	"餕": "馂",
	"餖": "饾",
	"餗": "𫗧",
	"餘": "余",
	"餚": "肴",
	"餛": "馄",
	"餜": "馃",
	"餞": "饯",
	"餡": "馅",
	"餦": "餦",
	"餧": "餧",
	"館": "馆",
	"餪": "餪",
	"餫": "餫",
	"餬": "糊",
	"餭": "餭",
	"餱": "糇",
	"餳": "饧",
	"餵": "喂",
	"餶": "馉",
	"餷": "馇",
	"餸": "𩠌",
	"餺": "馎",
	"餼": "饩",
	"餾": "馏",
	"餿": "馊",
	"饁": "馌",
	"饃": "馍",
	"饅": "馒",
	"饈": "馐",
	"饉": "馑",
	"饊": "馓",
	"饋": "馈",
	"饌": "馔",
	"饑": "饥",
	"饒": "饶",
	"饗": "飨",
	"饘": "𫗴",
	"饜": "餍",
	"饞": "馋",
	"饟": "饟",
	"饠": "饠",
	"饢": "馕",
	"馬": "马",
	"馭": "驭",
	"馮": "冯",
	"馯": "馯",
	"馱": "驮",
	"馳": "驰",
	"馴": "驯",
	"馹": "驲",
	"馼": "𫘜",
	"駁": "驳",
	"駃": "𫘝",
	"駉": "𬳶",
	"駊": "駊",
	"駎": "駎",
	"駐": "驻",
	"駑": "驽",
	"駒": "驹",
	"駓": "𬳵",
	"駔": "驵",
	"駕": "驾",
	"駘": "骀",
	"駙": "驸",
	"駚": "駚",
	"駛": "驶",
	"駝": "驼",
	"駞": "駞",
	"駟": "驷",
	"駡": "骂",
	"駢": "骈",
	"駤": "駤",
	"駧": "駧",
	"駩": "駩",
	"駪": "𬳽",
	"駫": "駫",
	"駭": "骇",
	"駰": "骃",
	"駱": "骆",
	"駶": "駶",
	"駸": "骎",
	"駻": "駻",
	"駼": "𬳿",
	"駿": "骏",
	"騁": "骋",
	"騂": "骍",
	"騃": "騃",
	"騄": "𫘧",
	"騅": "骓",
	"騉": "騉",
	"騊": "𫘦",
	"騌": "骔",
	"騍": "骒",
	"騎": "骑",
	"騏": "骐",
	"騑": "𬴂",
	"騔": "騔",
	"騖": "骛",
	"騙": "骗",
	"騚": "騚",
	"騜": "騜",
	"騝": "騝",
	"騞": "𬴃",
	"騟": "騟",
	"騠": "𫘨",
	"騤": "骙",
	"騧": "䯄",
	"騪": "騪",
	"騫": "骞",
	"騭": "骘",
	"騮": "骝",
	"騰": "腾",
	"騱": "𫘬",
	"騴": "騴",
	"騵": "𫘪",
	"騶": "驺",
	"騷": "骚",
	"騸": "骟",
	"騻": "騻",
	"騼": "騼",
	"騾": "骡",
	"驀": "蓦",
	"驁": "骜",
	"驂": "骖",
	"驃": "骠",
	"驄": "骢",
	"驅": "驱",
	"驊": "骅",
	"驋": "驋",
	"驌": "骕",
	"驍": "骁",
	"驎": "𬴊",
	"驏": "骣",
	"驓": "驓",
	"驕": "骄",
	"驗": "验",
	"驙": "驙",
	"驚": "惊",
	"驛": "驿",
	"驟": "骤",
	"驢": "驴",
	"驤": "骧",
	"驥": "骥",
	"驦": "骦",
	"驨": "驨",
	"驪": "骊",
	"驫": "骉",
	"骯": "肮",
	"髏": "髅",
	"髒": "脏",
	"體": "体",
	"髕": "髌",
	"髖": "髋",
	"髮": "发",
	"鬆": "松",
	"鬍": "胡",
	"鬖": "鬖",
	"鬚": "须",
	"鬠": "鬠",
	"鬢": "鬓",
	"鬥": "斗",
	"鬧": "闹",
	"鬨": "哄",
	"鬩": "阋",
	"鬮": "阄",
	"鬱": "郁",
	"鬹": "鬶",
	"魎": "魉",
	"魘": "魇",
	"魚": "鱼",
	"魛": "鱽",
	"魟": "𫚉",
	"魢": "鱾",
	"魥": "魥",
	"魦": "魦",
	"魨": "鲀",
	"魯": "鲁",
	"魴": "鲂",
	"魵": "魵",
	"魷": "鱿",
	"魺": "鲄",
	"魽": "魽",
	"鮀": "𬶍",
	"鮁": "鲅",
	"鮃": "鲆",
	"鮄": "鮄",
	"鮅": "鮅",
	"鮆": "𫚖",
	"鮈": "𬶋",
	"鮊": "鲌",
	"鮋": "鲉",
	"鮍": "鲏",
	"鮎": "鲇",
	"鮐": "鲐",
	"鮑": "鲍",
	"鮒": "鲋",
	"鮓": "鲊",
	"鮚": "鲒",
	"鮜": "鲘",
	"鮝": "鲞",
	"鮞": "鲕",
	"鮟": "𩽾",
	"鮠": "𬶏",
	"鮡": "𬶐",
	"鮣": "䲟",
	"鮤": "鮤",
	"鮦": "鲖",
	"鮪": "鲔",
	"鮫": "鲛",
	"鮭": "鲑",
	"鮮": "鲜",
	"鮯": "鮯",
	"鮰": "鮰",
	"鮳": "鲓",
	"鮵": "鮵",
	"鮶": "鲪",
	"鮸": "𩾃",
	"鮺": "鲝",
	"鮿": "鮿",
	"鯀": "鲧",
	"鯁": "鲠",
	"鯄": "鯄",
	"鯆": "鯆",
	"鯇": "鲩",
	"鯉": "鲤",
	"鯊": "鲨",
	"鯒": "鲬",
	"鯔": "鲻",
	"鯕": "鲯",
	"鯖": "鲭",
	"鯗": "鲞",
	"鯛": "鲷",
	"鯝": "鲴",
	"鯞": "鯞",
	"鯡": "鲱",
	"鯢": "鲵",
	"鯤": "鲲",
	"鯧": "鲳",
	"鯨": "鲸",
	"鯪": "鲮",
	"鯫": "鲰",
	"鯬": "鯬",
	"鯰": "鲶",
	"鯱": "鯱",
	"鯴": "鲺",
	"鯶": "鯶",
	"鯷": "鳀",
	"鯻": "𬶟",
	"鯽": "鲫",
	"鯾": "鯾",
	"鯿": "鳊",
	"鰁": "鳈",
	"鰂": "鲗",
	"鰃": "鳂",
	"鰆": "䲠",
	"鰈": "鲽",
	"鰉": "鳇",
	"鰊": "𬶠",
	"鰋": "鰋",
	"鰌": "䲡",
	"鰍": "鳅",
	"鰏": "鲾",
	"鰐": "鳄",
	"鰑": "鰑",
	"鰒": "鳆",
	"鰓": "鳃",
	"鰕": "鰕",
	"鰛": "鳁",
	"鰜": "鳒",
	"鰟": "鳑",
	"鰠": "鳋",
	"鰣": "鲥",
	"鰤": "𫚕",
	"鰥": "鳏",
	"鰦": "鰦",
	"鰧": "䲢",
	"鰨": "鳎",
	"鰩": "鳐",
	"鰫": "鰫",
	"鰭": "鳍",
	"鰮": "鳁",
	"鰱": "鲢",
	"鰲": "鳌",
	"鰳": "鳓",
	"鰵": "鳘",
	"鰶": "𬶭",
	"鰷": "鲦",
	"鰹": "鲣",
	"鰺": "鲹",
	"鰻": "鳗",
	"鰼": "鳛",
	"鰽": "鰽",
	"鰾": "鳔",
	"鱀": "𬶨",
	"鱂": "鳉",
	"鱄": "鱄",
	"鱅": "鳙",
	"鱆": "鱆",
	"鱇": "𩾌",
	"鱈": "鳕",
	"鱉": "鳖",
	"鱊": "鱊",
	"鱒": "鳟",
	"鱔": "鳝",
	"鱖": "鳜",
	"鱗": "鳞",
	"鱘": "鲟",
	"鱚": "𬶮",
	"鱝": "鲼",
	"鱟": "鲎",
	"鱠": "鲙",
	"鱢": "鱢",
	"鱣": "鳣",
	"鱤": "鳡",
	"鱧": "鳢",
	"鱨": "鲿",
	"鱭": "鲚",
	"鱮": "鱮",
	"鱯": "鳠",
	"鱲": "𫚭",
	"鱷": "鳄",
	"鱸": "鲈",
	"鱺": "鲡",
	"鳥": "鸟",
	"鳧": "凫",
	"鳩": "鸠",
	"鳬": "凫",
	"鳲": "鸤",
	"鳳": "凤",
	"鳴": "鸣",
	"鳶": "鸢",
	"鳷": "鳷",
	"鳼": "鳼",
	"鳽": "鳽",
	"鳾": "䴓",
	"鴀": "鴀",
	"鴃": "鴃",
	"鴅": "鴅",
	"鴆": "鸩",
	"鴇": "鸨",
	"鴉": "鸦",
	"鴐": "鴐",
	"鴒": "鸰",
	"鴔": "鴔",
	"鴕": "鸵",
	"鴗": "鴗",
	"鴛": "鸳",
	"鴜": "鴜",
	"鴝": "鸲",
	"鴞": "鸮",
	"鴟": "鸱",
	"鴣": "鸪",
	"鴥": "鴥",
	"鴦": "鸯",
	"鴨": "鸭",
	"鴮": "鴮",
	"鴯": "鸸",
	"鴰": "鸹",
	"鴲": "鴲",
	"鴳": "鴳",
	"鴴": "鸻",
	"鴷": "䴕",
	"鴻": "鸿",
	"鴽": "鴽",
	"鴿": "鸽",
	"鵁": "䴔",
	"鵂": "鸺",
	"鵃": "鸼",
	"鵊": "鵊",
	"鵏": "𬷕",
	"鵐": "鹀",
	"鵑": "鹃",
	"鵒": "鹆",
	"鵓": "鹁",
	"鵚": "鵚",
	"鵜": "鹈",
	"鵝": "鹅",
	"鵟": "𫛭",
	"鵠": "鹄",
	"鵡": "鹉",
	"鵧": "鵧",
	"鵩": "鵩",
	"鵪": "鹌",
	"鵫": "鵫",
	"鵬": "鹏",
	"鵮": "鹐",
	"鵯": "鹎",
	"鵰": "雕",
	"鵲": "鹊",
	"鵷": "鹓",
	"鵾": "鹍",
	"鶄": "䴖",
	"鶇": "鸫",
	"鶉": "鹑",
	"鶊": "鹒",
	"鶌": "鶌",
	"鶒": "鶒",
	"鶓": "鹋",
	"鶖": "鹙",
	"鶗": "鶗",
	"鶘": "鹕",
	"鶚": "鹗",
	"鶠": "𬸘",
	"鶡": "鹖",
	"鶥": "鹛",
	"鶦": "鶦",
	"鶩": "鹜",
	"鶪": "䴗",
	"鶬": "鸧",
	"鶭": "鶭",
	"鶯": "莺",
	"鶰": "鶰",
	"鶱": "𬸣",
	"鶲": "鹟",
	"鶴": "鹤",
	"鶹": "鹠",
	"鶺": "鹡",
	"鶻": "鹘",
	"鶼": "鹣",
	"鶿": "鹚",
	"鷀": "鹚",
	"鷁": "鹢",
	"鷂": "鹞",
	"鷄": "鸡",
	"鷅": "鷅",
	"鷉": "䴘",
	"鷊": "鹝",
	"鷐": "鷐",
	"鷓": "鹧",
	"鷔": "鷔",
	"鷖": "鹥",
	"鷗": "鸥",
	"鷙": "鸷",
	"鷚": "鹨",
	"鷟": "𬸦",
	"鷣": "鷣",
	"鷤": "鷤",
	"鷥": "鸶",
	"鷦": "鹪",
	"鷨": "鷨",
	"鷩": "鷩",
	"鷫": "鹔",
	"鷭": "𬸪",
	"鷯": "鹩",
	"鷲": "鹫",
	"鷳": "鹇",
	"鷴": "鹇",
	"鷷": "鷷",
	"鷸": "鹬",
	"鷹": "鹰",
	"鷺": "鹭",
	"鷽": "鸴",
	"鷿": "鷿",
	"鸂": "㶉",
	"鸇": "鹯",
	"鸊": "䴙",
	"鸋": "鸋",
	"鸌": "鹱",
	"鸏": "鹲",
	"鸑": "𬸚",
	"鸕": "鸬",
	"鸗": "鸗",
	"鸘": "鹴",
	"鸚": "鹦",
	"鸛": "鹳",
	"鸝": "鹂",
	"鸞": "鸾",
	"鹵": "卤",
	"鹹": "咸",
	"鹺": "鹾",
	"鹼": "碱",
	"鹽": "盐",
	"麗": "丽",
	"麥": "麦",
	"麨": "麨",
	"麩": "麸",
	"麪": "面",
	"麫": "面",
	"麬": "𤿲",
	"麯": "曲",
	"麲": "麲",
	"麳": "𪎌",
	"麴": "曲",
	"麵": "面",
	"麷": "麷",
	"麼": "么",
	"麽": "么",
	"黃": "黄",
	"黌": "黉",
	"點": "点",
	"黨": "党",
	"黲": "黪",
	"黴": "霉",
	"黶": "黡",
	"黷": "黩",
	"黽": "黾",
	"黿": "鼋",
	"鼂": "鼌",
	"鼉": "鼍",
	"鼕": "冬",
	"鼴": "鼹",
	"齊": "齐",
	"齋": "斋",
	"齎": "赍",
	"齏": "齑",
	"齒": "齿",
	"齔": "龀",
	"齕": "龁",
	"齗": "龂",
	"齘": "𬹼",
	"齙": "龅",
	"齜": "龇",
	"齟": "龃",
	"齠": "龆",
	"齡": "龄",
	"齣": "出",
	"齦": "龈",
	"齧": "啮",
	"齩": "齩",
	"齪": "龊",
	"齬": "龉",
	"齭": "齭",
	"齮": "𬺈",
	"齯": "𫠜",
	"齰": "齰",
	"齲": "龋",
	"齴": "齴",
	"齶": "腭",
	"齷": "龌",
	"齼": "𬺓",
	"齾": "齾",
	"龍": "龙",
	"龎": "厐",
	"龐": "庞",
	"龑": "䶮",
	"龓": "龓",
	"龔": "龚",
	"龕": "龛",
	"龜": "龟",
	"龢": "龢",
	"龭": "龭",
	"龯": "龯",
	"鿁": "䜤",
	"鿓": "鿒",
	"𠁞": "𠀾",
	"𠌥": "𠌥",
	"𠏢": "𠏢",
	"𠐊": "𠐊",
	"𠗣": "㓆",
	"𠞆": "𠞆",
	"𠠎": "𠠎",
	"𠬙": "𠬙",
	"𠼤": "𠼤",
	"𠽃": "𠽃",
	"𠿕": "𠿕",
	"𡂡": "𡂡",
	"𡃄": "𡃄",
	"𡃕": "𠴛",
	"𡃤": "𡃤",
	"𡄔": "𡄔",
	"𡄣": "𡄣",
	"𡅏": "𠲥",
	"𡅯": "𡅯",
	"𡑍": "𫭼",
	"𡑭": "𡋗",
	"𡓁": "𡓁",
	"𡓾": "𡋀",
	"𡔖": "𡍣",
	"𡞵": "㛟",
	"𡟫": "𡟫",
	"𡠹": "㛿",
	"𡢃": "㛠",
	"𡮉": "𡭜",
	"𡮣": "𡭬",
	"𡳳": "𡳃",
	"𡸗": "𡸗",
	"𡹬": "𡹬",
	"𡻕": "岁",
	"𡽗": "𡽗",
	"𡾱": "㟜",
	"𡿖": "𡿖",
	"𢍰": "𢍰",
	"𢠼": "𢠼",
	"𢣐": "𢣐",
	"𢣚": "𢘝",
	"𢣭": "𢣭",
	"𢤩": "𢤩",
	"𢤱": "𢤱",
	"𢤿": "𢤿",
	"𢯷": "𢯷",
	"𢶒": "𢶒",
	"𢶫": "𢫞",
	"𢷮": "𢷮",
	"𢹿": "𢬦",
	"𢺳": "𢺳",
	"𣈶": "暅",
	"𣋋": "𣋋",
	"𣍐": "𣍐",
	"𣙎": "㭣",
	"𣜬": "𣜬",
	"𣝕": "𣝕",
	"𣞻": "𣘓",
	"𣠩": "𣞎",
	"𣠲": "𣑶",
	"𣯩": "𣯩",
	"𣯴": "𣯴",
	"𣯶": "毶",
	"𣽏": "𣽏",
	"𣾷": "㳢",
	"𣿉": "𣿉",
	"𤁣": "𣺽",
	"𤄷": "𤄷",
	"𤅶": "𣷷",
	"𤑳": "𤑳",
	"𤑹": "𤑹",
	"𤒎": "𤒎",
	"𤒻": "𤒻",
	"𤓌": "𤓌",
	"𤓎": "𤓎",
	"𤓩": "𤊰",
	"𤘀": "𤘀",
	"𤛮": "𤛮",
	"𤛱": "𤛱",
	"𤜆": "𤜆",
	"𤠮": "𤠮",
	"𤢟": "𤢟",
	"𤢻": "𤢻",
	"𤩂": "𤩂",
	"𤪺": "㻘",
	"𤫩": "㻏",
	"𤬅": "𤬅",
	"𤳷": "𤳷",
	"𤳸": "𤳄",
	"𤷃": "𤷃",
	"𤸫": "𤸫",
	"𤺔": "𤺔",
	"𥊝": "𥅿",
	"𥌃": "𥅘",
	"𥏝": "𥏝",
	"𥕥": "𥐰",
	"𥖅": "𥐯",
	"𥖲": "𥖲",
	"𥗇": "𥗇",
	"𥗽": "𬒗",
	"𥜐": "𥜐",
	"𥜰": "𥜰",
	"𥞵": "𥞵",
	"𥢢": "䅪",
	"𥢶": "𥢶",
	"𥢷": "𥢷",
	"𥨐": "𥨐",
	"𥪂": "𥪂",
	"𥯤": "𥯤",
	"𥴨": "𥴨",
	"𥴼": "𥴼",
	"𥵃": "𥵃",
	"𥵊": "𥵊",
	"𥶽": "𥶽",
	"𥸠": "𥮋",
	"𥻦": "𥻦",
	"𥼽": "𥹥",
	"𥽖": "𥽖",
	"𥾯": "𥾯",
	"𥿊": "𥿊",
	"𦀖": "𦀖",
	"𦂅": "𦂅",
	"𦃄": "𦃄",
	"𦃩": "𦃩",
	"𦅇": "𦅇",
	"𦅈": "𦅈",
	"𦆲": "𦆲",
	"𦒀": "𦒀",
	"𦔖": "𦔖",
	"𦘧": "𡳒",
	"𦟼": "𦟼",
	"𦠅": "𦠅",
	"𦡝": "𦡝",
	"𦢈": "𦢈",
	"𦣎": "𦟗",
	"𦧺": "𦧺",
	"𦪙": "䑽",
	"𦪽": "𦪽",
	"𦱌": "𦱌",
	"𦾟": "𦾟",
	"𧎈": "𧎈",
	"𧒯": "𧒯",
	"𧔥": "𧔥",
	"𧕟": "𧕟",
	"𧜗": "䘞",
	"𧜵": "䙊",
	"𧝞": "䘛",
	"𧞫": "𧞫",
	"𧟀": "𧝧",
	"𧡴": "𧡴",
	"𧢄": "𧢄",
	"𧦝": "𧦝",
	"𧦧": "𧦧",
	"𧩕": "𧩕",
	"𧩙": "䜥",
	"𧩼": "𧩼",
	"𧫝": "𧫝",
	"𧬤": "𧬤",
	"𧭈": "𧭈",
	"𧭹": "𧭹",
	"𧳟": "𧳟",
	"𧵳": "䞌",
	"𧶔": "𧶔",
	"𧶧": "䞎",
	"𧷎": "𧷎",
	"𧸘": "𧸘",
	"𧹈": "𧹈",
	"𧽯": "𧽯",
	"𨂐": "𨂐",
	"𨄣": "𨄣",
	"𨅍": "𨅍",
	"𨆪": "𨆪",
	"𨇁": "𨇁",
	"𨇞": "𨇞",
	"𨇤": "𨇤",
	"𨇰": "𨇰",
	"𨇽": "𨇽",
	"𨈊": "𨈊",
	"𨈌": "𨈌",
	"𨊰": "䢀",
	"𨊸": "䢁",
	"𨊻": "𨊻",
	"𨋢": "䢂",
	"𨌈": "𨌈",
	"𨍰": "𨍰",
	"𨎌": "𨎌",
	"𨎮": "𨎮",
	"𨏠": "𨏠",
	"𨏥": "𨏥",
	"𨞺": "𨞺",
	"𨟊": "𨟊",
	"𨢿": "𨢿",
	"𨣈": "𨣈",
	"𨣞": "𨣞",
	"𨣧": "𨣧",
	"𨤻": "𨤰",
	"𨥛": "𨥛",
	"𨥟": "𨥟",
	"𨦫": "䦀",
	"𨧀": "𬭊",
	"𨧜": "䦁",
	"𨧰": "𨧰",
	"𨧱": "𨧱",
	"𨨏": "𬭛",
	"𨨛": "𨨛",
	"𨨢": "𨨢",
	"𨩰": "𨩰",
	"𨪕": "𨪕",
	"𨫒": "𨫒",
	"𨬖": "𨬖",
	"𨭆": "𬭶",
	"𨭎": "𬭳",
	"𨭖": "𨭖",
	"𨭸": "𨭸",
	"𨮂": "𨮂",
	"𨮳": "𨮳",
	"𨯅": "䥿",
	"𨯟": "𨯟",
	"𨰃": "𨰃",
	"𨰋": "𨰋",
	"𨰥": "𨰥",
	"𨰲": "𨰲",
	"𨲳": "𨲳",
	"𨳑": "𨳑",
	"𨳕": "𨳕",
	"𨴗": "𨴗",
	"𨴹": "𨴹",
	"𨵩": "𨵩",
	"𨵸": "𨵸",
	"𨶀": "𨶀",
	"𨶏": "𨶏",
	"𨶮": "𨶮",
	"𨶲": "𨶲",
	"𨷲": "𨷲",
	"𨼳": "𨼳",
	"𨽏": "𨽏",
	"𩀨": "𩀨",
	"𩅙": "𩅙",
	"𩎖": "𩎖",
	"𩎢": "𩎢",
	"𩏂": "𩏂",
	"𩏠": "𩏠",
	"𩏪": "𩏪",
	"𩏷": "𩏷",
	"𩑔": "𩑔",
	"𩒎": "𩒎",
	"𩓣": "𩓣",
	"𩓥": "𩓥",
	"𩔑": "𩔑",
	"𩔳": "𩔳",
	"𩖰": "𩖰",
	"𩗀": "𩗀",
	"𩗓": "𩗓",
	"𩗴": "𩗴",
	"𩘀": "𩘀",
	"𩘝": "𩘝",
	"𩘹": "𩘹",
	"𩘺": "𩘺",
	"𩙈": "𩙈",
	"𩚛": "𩚛",
	"𩚥": "𩚥",
	"𩚩": "𩚩",
	"𩚵": "𩚵",
	"𩛆": "𩛆",
	"𩛌": "𩛌",
	"𩛡": "𩛡",
	"𩛩": "𩛩",
	"𩜇": "𩜇",
	"𩜦": "𩜦",
	"𩜵": "𩜵",
	"𩝔": "𩝔",
	"𩝽": "𩝽",
	"𩞄": "𩞄",
	"𩞦": "𩞦",
	"𩞯": "䭪",
	"𩟐": "𩟐",
	"𩟗": "𩟗",
	"𩠴": "𩠠",
	"𩡣": "𩡣",
	"𩡺": "𩡺",
	"𩢡": "𩢡",
	"𩢴": "𩢴",
	"𩢸": "𩢸",
	"𩢾": "𩢾",
	"𩣏": "𩣏",
	"𩣑": "䯃",
	"𩣫": "𩣫",
	"𩣵": "𩣵",
	"𩣺": "𩣺",
	"𩤊": "𩤊",
	"𩤙": "𩤙",
	"𩤲": "𩤲",
	"𩤸": "𩤸",
	"𩥄": "𩥄",
	"𩥇": "𩥇",
	"𩥉": "𩥉",
	"𩥑": "𩥑",
	"𩦠": "𩦠",
	"𩧆": "𩧆",
	"𩭙": "𩭙",
	"𩯁": "𩯁",
	"𩯳": "𩯳",
	"𩰀": "𩰀",
	"𩰹": "𩰹",
	"𩳤": "𩳤",
	"𩴵": "𩴵",
	"𩵦": "𩵦",
	"𩵩": "𩵩",
	"𩵹": "𩵹",
	"𩶁": "𩶁",
	"𩶘": "䲞",
	"𩶰": "𩶰",
	"𩶱": "𩶱",
	"𩷰": "𩷰",
	"𩸃": "𩸃",
	"𩸄": "𩸄",
	"𩸡": "𩸡",
	"𩸦": "𩸦",
	"𩻗": "𩻗",
	"𩻬": "𩻬",
	"𩻮": "𩻮",
	"𩼶": "𩼶",
	"𩽇": "𩽇",
	"𩿅": "𩿅",
	"𩿤": "𩿤",
	"𩿪": "𩿪",
	"𪀖": "𪀖",
	"𪀦": "𪀦",
	"𪀾": "𪀾",
	"𪁈": "𪁈",
	"𪁖": "𪁖",
	"𪂆": "𪂆",
	"𪃍": "𪃍",
	"𪃏": "𪃏",
	"𪃒": "𪃒",
	"𪃧": "𪃧",
	"𪄆": "𪄆",
	"𪄕": "𪄕",
	"𪅂": "𪅂",
	"𪆷": "𪆷",
	"𪇳": "𪇳",
	"𪈼": "𪈼",
	"𪉸": "𪉸",
	"𪋿": "𪋿",
	"𪌭": "𪌭",
	"𪍠": "𪍠",
	"𪓰": "𪓰",
	"𪔵": "𪔵",
	"𪘀": "𪘀",
	"𪘯": "𪘯",
	"𪙏": "𪙏",
	"𪟖": "𪟖",
	"𪷓": "𪷓",
	"𫒡": "𫒡",
	"𫜦": "𫜦",
	"𰻞": "𰻝"
}));
const phrases = new Map(Object.entries({
	"一坏": "一坯",
	"一目瞭然": "一目了然",
	"七逕": "七迳",
	"上逕": "上迳",
	"上鍊": "上链",
	"不可貲計": "不可赀计",
	"不瞭解": "不了解",
	"么麼": "幺麽",
	"么麽": "幺麽",
	"九逕山": "九迳山",
	"乾乾淨淨": "干干净净",
	"乾乾脆脆": "干干脆脆",
	"乾亨": "乾亨",
	"乾佑縣": "乾佑县",
	"乾元": "乾元",
	"乾化三年": "乾化三年",
	"乾化二年": "乾化二年",
	"乾化五年": "乾化五年",
	"乾化元年": "乾化元年",
	"乾化四年": "乾化四年",
	"乾化年間": "乾化年间",
	"乾卦": "乾卦",
	"乾嘉": "乾嘉",
	"乾圖": "乾图",
	"乾坤": "乾坤",
	"乾坤一擲": "乾坤一掷",
	"乾坤再造": "乾坤再造",
	"乾坤大挪移": "乾坤大挪移",
	"乾宅": "乾宅",
	"乾安縣": "乾安县",
	"乾安鎮": "乾安镇",
	"乾定": "乾定",
	"乾寧": "乾宁",
	"乾封": "乾封",
	"乾州": "乾州",
	"乾德": "乾德",
	"乾斷": "乾断",
	"乾斷食": "干断食",
	"乾旦": "乾旦",
	"乾明": "乾明",
	"乾曜": "乾曜",
	"乾清宮": "乾清宫",
	"乾盛世": "乾盛世",
	"乾祐": "乾祐",
	"乾符": "乾符",
	"乾紅": "干红",
	"乾統": "乾统",
	"乾綱": "乾纲",
	"乾縣": "乾县",
	"乾興": "乾兴",
	"乾象": "乾象",
	"乾造": "乾造",
	"乾道": "乾道",
	"乾闥婆": "乾闼婆",
	"乾陵": "乾陵",
	"乾隆": "乾隆",
	"乾隆年間": "乾隆年间",
	"乾隆皇帝": "乾隆皇帝",
	"二噁英": "二𫫇英",
	"仇讎": "仇雠",
	"以免藉口": "以免借口",
	"以功覆過": "以功覆过",
	"任筆沈詩": "任笔沈诗",
	"侔德覆載": "侔德覆载",
	"傢俱": "家具",
	"傷亡枕藉": "伤亡枕藉",
	"允祕": "允祕",
	"八濛山": "八濛山",
	"其陰多蒐": "其阴多蒐",
	"凌藉": "凌借",
	"出醜狼藉": "出丑狼藉",
	"函覆": "函复",
	"剋架": "剋架",
	"剋毒": "剋毒",
	"千鍾粟": "千锺粟",
	"南氾": "南氾",
	"南逕": "南迳",
	"反反覆覆": "反反复复",
	"反覆": "反复",
	"反覆思維": "反复思维",
	"反覆思量": "反复思量",
	"反覆性": "反复性",
	"名覆金甌": "名复金瓯",
	"吳祕": "吴祕",
	"吳育昇": "吴育昇",
	"哪吒": "哪吒",
	"回覆": "回复",
	"土坏": "土坯",
	"坏土": "坯土",
	"坏子": "坯子",
	"坏布": "坯布",
	"坏戶": "坯户",
	"墨沈沈": "墨沉沉",
	"壺裏乾坤": "壶里乾坤",
	"夥多": "夥多",
	"夥頤": "夥颐",
	"大目乾連冥間救母變文": "大目乾连冥间救母变文",
	"宫商角徵羽": "宫商角徵羽",
	"射覆": "射覆",
	"尼乾子": "尼乾子",
	"尼乾陀": "尼乾陀",
	"年釐": "年釐",
	"幺麼": "幺麽",
	"幺麼小丑": "幺麽小丑",
	"幺麼小醜": "幺麽小丑",
	"康乾": "康乾",
	"張昇": "张昇",
	"張法乾": "张法乾",
	"彷彿": "仿佛",
	"彷徨": "彷徨",
	"後梁乾化": "后梁乾化",
	"徐胤昇": "徐胤昇",
	"復甦": "复苏",
	"徵弦": "徵弦",
	"徵絃": "徵弦",
	"徵羽摩柯": "徵羽摩柯",
	"徵聲": "徵声",
	"徵調": "徵调",
	"徵音": "徵音",
	"情有獨鍾": "情有独钟",
	"想像": "想像",
	"意志消沈": "意志消沉",
	"慰藉": "慰藉",
	"慰藉着": "慰藉着",
	"憑藉": "凭借",
	"憑藉着": "凭借着",
	"懷釐": "怀釐",
	"成甦": "成甦",
	"所費不貲": "所费不赀",
	"手鍊": "手链",
	"打坏": "打坯",
	"扞格": "扞格",
	"扭轉乾坤": "扭转乾坤",
	"批覆": "批复",
	"找藉口": "找借口",
	"折戟沈沙": "折戟沉沙",
	"折戟沈河": "折戟沉河",
	"拉坏": "拉坯",
	"拉鍊": "拉链",
	"拉鍊工程": "拉链工程",
	"拜覆": "拜复",
	"挨剋": "挨剋",
	"捏坏": "捏坯",
	"擊沈": "击沉",
	"據瞭解": "据了解",
	"文錦覆阱": "文锦覆阱",
	"於世成": "於世成",
	"於乎": "於乎",
	"於仲完": "於仲完",
	"於倫": "於伦",
	"於其一": "於其一",
	"於則": "於则",
	"於勇明": "於勇明",
	"於呼哀哉": "於呼哀哉",
	"於單": "於单",
	"於坦": "於坦",
	"於崇文": "於崇文",
	"於忠祥": "於忠祥",
	"於惟一": "於惟一",
	"於戲": "於戏",
	"於敖": "於敖",
	"於梨華": "於梨华",
	"於清言": "於清言",
	"於潛": "於潜",
	"於琳": "於琳",
	"於穆": "於穆",
	"於竹屋": "於竹屋",
	"於菟": "於菟",
	"於邑": "於邑",
	"於陵子": "於陵子",
	"旋乾轉坤": "旋乾转坤",
	"旋轉乾坤": "旋转乾坤",
	"旋轉乾坤之力": "旋转乾坤之力",
	"明瞭": "明了",
	"明覆": "明复",
	"昏沈": "昏沉",
	"春蒐": "春蒐",
	"春釐": "春釐",
	"暗沈沈": "暗沉沉",
	"書中自有千鍾粟": "书中自有千锺粟",
	"有序": "有序",
	"朝乾夕惕": "朝乾夕惕",
	"木吒": "木吒",
	"李乾德": "李乾德",
	"李昇": "李昇",
	"李昇勳": "李昇勋",
	"李澤鉅": "李泽钜",
	"李祕": "李祕",
	"李鍊福": "李链福",
	"李鍾郁": "李锺郁",
	"束脩": "束脩",
	"東氾": "东氾",
	"林甦": "林甦",
	"校讎": "校雠",
	"梁乾化": "梁乾化",
	"梁昇卿": "梁昇卿",
	"梁章鉅": "梁章钜",
	"楊甦棣": "杨甦棣",
	"楊聯陞": "杨联陞",
	"樊於期": "樊於期",
	"橡椀": "橡椀",
	"死氣沈沈": "死气沉沉",
	"段脩": "段脩",
	"毛坏": "毛坯",
	"水逕": "水迳",
	"氾勝之": "氾胜之",
	"氾南": "氾南",
	"氾國": "氾国",
	"氾水": "氾水",
	"沈下": "沉下",
	"沈不住氣": "沉不住气",
	"沈住氣": "沉住气",
	"沈冤": "沉冤",
	"沈厚": "沉厚",
	"沈吟": "沉吟",
	"沈寂": "沉寂",
	"沈得住氣": "沉得住气",
	"沈思": "沉思",
	"沈思往事": "沉思往事",
	"沈悶": "沉闷",
	"沈沒": "沉没",
	"沈沒成本": "沉没成本",
	"沈浮": "沉浮",
	"沈浸": "沉浸",
	"沈浸於": "沉浸于",
	"沈淪": "沉沦",
	"沈湎": "沉湎",
	"沈湎酒色": "沉湎酒色",
	"沈溺": "沉溺",
	"沈滯": "沉滞",
	"沈滯性": "沉滞性",
	"沈澱": "沉淀",
	"沈澱出來": "沉淀出来",
	"沈澱劑": "沉淀剂",
	"沈澱法": "沉淀法",
	"沈澱物": "沉淀物",
	"沈濁": "沉浊",
	"沈甸甸": "沉甸甸",
	"沈痛": "沉痛",
	"沈痼": "沉痼",
	"沈痾": "沉疴",
	"沈睡": "沉睡",
	"沈睡不醒": "沉睡不醒",
	"沈砂池": "沉砂池",
	"沈積": "沉积",
	"沈積岩": "沉积岩",
	"沈積石": "沉积石",
	"沈筒": "沉筒",
	"沈船": "沉船",
	"沈落": "沉落",
	"沈詩任筆": "沈诗任笔",
	"沈迷": "沉迷",
	"沈迷不醒": "沉迷不醒",
	"沈醉": "沉醉",
	"沈重": "沉重",
	"沈降": "沉降",
	"沈陷": "沉陷",
	"沈靜": "沉静",
	"沈靜下來": "沉静下来",
	"沈香": "沉香",
	"沈鬱": "沉郁",
	"沈魚落雁": "沉鱼落雁",
	"沈默": "沉默",
	"沈默不語": "沉默不语",
	"沈默寡言": "沉默寡言",
	"沙逕": "沙迳",
	"河逕": "河迳",
	"流徵": "流徵",
	"浪蕩乾坤": "浪荡乾坤",
	"浮沈": "浮沉",
	"海哩": "海里",
	"深沈": "深沉",
	"深沈不露": "深沉不露",
	"溫昇豪": "温昇豪",
	"滑藉": "滑借",
	"烏昇": "乌昇",
	"烏沈沈": "乌沉沉",
	"烏逕": "乌迳",
	"無序": "无序",
	"狐藉虎威": "狐借虎威",
	"王彥昇": "王彦昇",
	"珍珠項鍊": "珍珠项链",
	"甚夥": "甚夥",
	"甚鉅": "甚钜",
	"甦生": "苏生",
	"甦醒": "苏醒",
	"申昇勳": "申昇勋",
	"申覆": "申复",
	"畢昇": "毕昇",
	"發覆": "发覆",
	"盧象昇": "卢象昇",
	"目劄": "目劄",
	"瞭哨": "瞭哨",
	"瞭如": "了如",
	"瞭如指掌": "了如指掌",
	"瞭望": "瞭望",
	"瞭然": "了然",
	"瞭然於心": "了然于心",
	"瞭若指掌": "了若指掌",
	"瞭解": "了解",
	"瞭解到": "了解到",
	"破釜沈舟": "破釜沉舟",
	"磚坏": "砖坯",
	"示覆": "示复",
	"社逕": "社迳",
	"祕丕笈": "祕丕笈",
	"祕彭祖": "祕彭祖",
	"祕瓊": "祕琼",
	"祝釐": "祝釐",
	"神祇": "神祇",
	"稟覆": "禀复",
	"竺乾": "竺乾",
	"答覆": "答复",
	"篤麼": "笃麽",
	"簡單明瞭": "简单明了",
	"籌畫": "筹划",
	"素藉": "素借",
	"老態龍鍾": "老态龙钟",
	"耳沈": "耳沉",
	"肉脩": "肉脩",
	"肘手鍊足": "肘手链足",
	"胤祕": "胤祕",
	"脩敬": "脩敬",
	"脩炳": "脩炳",
	"脩脡": "脩脡",
	"脩脯": "脩脯",
	"脩金": "脩金",
	"脫坏": "脱坯",
	"腶脩": "腶脩",
	"英哩": "英里",
	"茅蒐": "茅蒐",
	"茵藉": "茵借",
	"萬鍾": "万锺",
	"落雁沈魚": "落雁沉鱼",
	"蒐于紅": "蒐于红",
	"蒐於紅": "蒐于红",
	"蒐狩": "蒐狩",
	"蒐獮": "蒐狝",
	"蒐獵": "蒐猎",
	"蒐田": "蒐田",
	"蒐畋": "蒐畋",
	"蒐苗": "蒐苗",
	"蒜薹": "蒜薹",
	"蔣昇": "蒋昇",
	"蕓薹": "芸薹",
	"蕩覆": "荡覆",
	"蕭乾": "萧乾",
	"藉代": "借代",
	"藉以": "借以",
	"藉助": "借助",
	"藉助於": "借助于",
	"藉卉": "借卉",
	"藉口": "借口",
	"藉喻": "借喻",
	"藉寇兵": "借寇兵",
	"藉寇兵齎盜糧": "借寇兵赍盗粮",
	"藉手": "借手",
	"藉據": "借据",
	"藉故": "借故",
	"藉故推辭": "借故推辞",
	"藉方": "借方",
	"藉條": "借条",
	"藉槁": "借槁",
	"藉機": "借机",
	"藉此": "借此",
	"藉此機會": "借此机会",
	"藉甚": "借甚",
	"藉由": "借由",
	"藉着": "借着",
	"藉端": "借端",
	"藉端生事": "借端生事",
	"藉箸代籌": "借箸代筹",
	"藉草枕塊": "借草枕块",
	"藉藉": "藉藉",
	"藉藉无名": "藉藉无名",
	"藉詞": "借词",
	"藉讀": "借读",
	"藉資": "借资",
	"衹得": "只得",
	"衹見樹木": "只见树木",
	"衹見樹木不見森林": "只见树木不见森林",
	"袁祕": "袁祕",
	"袖裏乾坤": "袖里乾坤",
	"袷袢": "袷袢",
	"製坏": "制坯",
	"覆上": "覆上",
	"覆住": "覆住",
	"覆信": "复信",
	"覆冒": "覆冒",
	"覆呈": "复呈",
	"覆命": "复命",
	"覆墓": "复墓",
	"覆宗": "覆宗",
	"覆帳": "复帐",
	"覆幬": "覆帱",
	"覆成": "覆成",
	"覆按": "复按",
	"覆文": "复文",
	"覆杯": "覆杯",
	"覆校": "复校",
	"覆瓿": "覆瓿",
	"覆盂": "覆盂",
	"覆盆": "覆盆",
	"覆盆子": "覆盆子",
	"覆盤": "覆盘",
	"覆育": "覆育",
	"覆蕉尋鹿": "覆蕉寻鹿",
	"覆逆": "覆逆",
	"覆醢": "覆醢",
	"覆醬瓿": "覆酱瓿",
	"覆電": "复电",
	"覆露": "覆露",
	"覆鹿尋蕉": "覆鹿寻蕉",
	"覆鹿遺蕉": "覆鹿遗蕉",
	"覆鼎": "覆鼎",
	"見覆": "见复",
	"角徵": "角徵",
	"角徵羽": "角徵羽",
	"計畫": "计划",
	"許甦魂": "许甦魂",
	"變徵": "变徵",
	"變徵之聲": "变徵之声",
	"變徵之音": "变徵之音",
	"讎定": "雠定",
	"谿工": "谿工",
	"貂覆額": "貂覆额",
	"買臣覆水": "买臣覆水",
	"赤石逕": "赤石迳",
	"踅門瞭戶": "踅门了户",
	"躪藉": "躏借",
	"載沈載浮": "载沉载浮",
	"載浮載沈": "载浮载沉",
	"辛祕": "辛祕",
	"逆釐": "逆釐",
	"逕口": "迳口",
	"逕聯": "迳联",
	"逕頭": "迳头",
	"郭子乾": "郭子乾",
	"酒逢知己千鍾少": "酒逢知己千锺少",
	"醞藉": "酝借",
	"重覆": "重复",
	"金吒": "金吒",
	"金昇玟": "金昇玟",
	"金鍊": "金链",
	"鈞覆": "钧复",
	"鉅子": "钜子",
	"鉅萬": "钜万",
	"鉅防": "钜防",
	"鉸鍊": "铰链",
	"銀鍊": "银链",
	"鋼坏": "钢坯",
	"錢鍾書": "钱锺书",
	"鍊墜": "链坠",
	"鍊子": "链子",
	"鍊形": "链形",
	"鍊條": "链条",
	"鍊錘": "链锤",
	"鍊鎖": "链锁",
	"鍛鍾": "锻锺",
	"鍾繇": "锺繇",
	"鍾萬梅": "锺万梅",
	"鍾重發": "锺重发",
	"鍾鍛": "锺锻",
	"鍾馗": "锺馗",
	"鎖鍊": "锁链",
	"鐵鍊": "铁链",
	"鑽石項鍊": "钻石项链",
	"鑿坏": "凿坯",
	"閻鶴昇": "阎鹤昇",
	"陰沈": "阴沉",
	"陰沈沈": "阴沉沉",
	"陰陰沈沈": "阴阴沉沉",
	"陳志昇": "陈志昇",
	"陳昇": "陈昇",
	"陳甦": "陈甦",
	"陶坏": "陶坯",
	"雁杳魚沈": "雁杳鱼沉",
	"雖覆能復": "虽覆能复",
	"電覆": "电复",
	"露覆": "露覆",
	"韓昇延": "韩昇延",
	"韓甦": "韩甦",
	"項鍊": "项链",
	"頗覆": "颇覆",
	"頸鍊": "颈链",
	"顛乾倒坤": "颠乾倒坤",
	"顛倒乾坤": "颠倒乾坤",
	"顧藉": "顾借",
	"馮甦": "冯甦",
	"魏徵": "魏徵",
	"魚沈雁杳": "鱼沉雁杳",
	"麪坏兒": "面坯儿",
	"麼些族": "麽些族",
	"黃甦": "黄甦",
	"黃鍾公": "黄锺公",
	"黑沈沈": "黑沉沉",
	"龍鍾": "龙钟",
	"龔昇": "龚昇"
}));
const phraseLengths = [...new Set([...phrases.keys()].map((s) => [...s].length))].sort((a, b) => b - a);
function simplifiedDisplayText(text) {
	if (typeof text !== "string") return text;
	const points = [...text], result = [];
	for (let i = 0; i < points.length;) {
		let phrase;
		for (const size of phraseLengths) if (i + size <= points.length) {
			const value = phrases.get(points.slice(i, i + size).join(""));
			if (value !== void 0) {
				phrase = {
					value,
					size
				};
				break;
			}
		}
		if (phrase) {
			result.push(phrase.value);
			i += phrase.size;
		} else {
			result.push(characters.get(points[i]) ?? points[i]);
			i++;
		}
	}
	return result.join("");
}
function simplifiedDisplayTexts(texts) {
	const converted = [...simplifiedDisplayText(texts.join(""))];
	let offset = 0;
	return texts.map((text) => {
		const size = [...text].length;
		const value = converted.slice(offset, offset + size).join("");
		offset += size;
		return value;
	});
}
//#endregion
//#region lib/types/authored-cue-revision.js
/**
* Revisions of a delivered version whose subtitles were sealed as authored whole sentences
* (subtitleDisplay.basis === 'AUTHORED_CUES'). A text edit keeps the sealed sentence times;
* only a split needs word evidence from the source transcript and the parent's sealed segments.
*/
const spelling = (value) => value.normalize("NFKC").toLowerCase().replace(/[\p{P}\s]/gu, "");
const EPS = 1e-6;
const graphemes = new Intl.Segmenter("und", { granularity: "grapheme" });
function authoredCueSpans(cue, sourceWords) {
	if (!Array.isArray(sourceWords)) return {
		ok: false,
		reason: "NO_WORD_EVIDENCE"
	};
	const run = sourceWords.filter((word) => word.start < cue.end - EPS && word.end > cue.start + EPS);
	if (!run.length || Math.abs(run[0].start - cue.start) > EPS || Math.abs(run.at(-1).end - cue.end) > EPS || run.some((word, i) => typeof word.text !== "string" || !Number.isFinite(word.start) || !Number.isFinite(word.end) || word.end <= word.start || !Number.isSafeInteger(word.wordIndex) || word.wordIndex < 0 || i > 0 && (word.wordIndex <= run[i - 1].wordIndex || word.start < run[i - 1].end - EPS))) return {
		ok: false,
		reason: "NO_WORD_EVIDENCE"
	};
	const forms = simplifiedDisplayTexts(run.map((word) => word.text)).map(spelling);
	const source = forms.join("");
	const letters = Array.from(graphemes.segment(cue.text), (item) => item.segment);
	const folded = simplifiedDisplayTexts(letters);
	let authored = "", textOffset = 0;
	const offsets = new Map([[0, 0]]);
	for (const [i, letter] of letters.entries()) {
		authored += spelling(folded[i]);
		textOffset += letter.length;
		offsets.set(authored.length, textOffset);
	}
	if (!authored) return {
		ok: false,
		reason: "NO_WORD_EVIDENCE"
	};
	const exact = source === authored;
	const found = /* @__PURE__ */ new Map();
	const uniqueOffset = (text) => {
		if (!text) return -1;
		if (!found.has(text)) {
			const at = authored.indexOf(text);
			found.set(text, at >= 0 && at === authored.lastIndexOf(text) && source.indexOf(text) === source.lastIndexOf(text) ? at : -1);
		}
		return found.get(text);
	};
	const anchors = exact ? [] : forms.map(uniqueOffset);
	const firstAnchor = anchors.findIndex((at) => at >= 0), lastAnchor = anchors.findLastIndex((at) => at >= 0);
	let previousEnd = 0;
	for (const [i, at] of anchors.entries()) {
		if (at < 0) continue;
		if (at < previousEnd) return {
			ok: false,
			reason: "AMBIGUOUS"
		};
		previousEnd = at + forms[i].length;
	}
	const spans = [];
	let first = 0, from = 0, sourceOffset = 0;
	for (let i = 1; i < run.length; i++) {
		const left = forms[i - 1], right = forms[i];
		sourceOffset += left.length;
		if (!left || !right) continue;
		let at;
		if (exact) at = sourceOffset;
		else if (i > firstAnchor && i < lastAnchor && anchors[i] >= 0) at = anchors[i];
		else {
			const pairAt = uniqueOffset(left + right);
			if (pairAt < 0) continue;
			at = pairAt + left.length;
		}
		const to = offsets.get(at);
		if (to === void 0) continue;
		if (to <= from) return {
			ok: false,
			reason: "AMBIGUOUS"
		};
		spans.push({
			first,
			last: i - 1,
			text: cue.text.slice(from, to)
		});
		first = i;
		from = to;
	}
	if (!spans.length && source !== authored) return {
		ok: false,
		reason: "NO_WORD_EVIDENCE"
	};
	spans.push({
		first,
		last: run.length - 1,
		text: cue.text.slice(from)
	});
	return {
		ok: true,
		run,
		spans
	};
}
/**
* Sealed half-open source frame intervals of a delivered version, or null when they cannot be trusted.
* @param {{sourceStartFrame:number,sourceEndFrame:number}[]} segments
* @returns {[number,number][]|null}
*/
function sealedFrameRanges(segments) {
	if (!Array.isArray(segments) || !segments.length) return null;
	const ranges = [];
	for (const segment of segments) {
		const start = segment?.sourceStartFrame, end = segment?.sourceEndFrame;
		if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) return null;
		if (ranges.length && start <= ranges.at(-1)[1]) return null;
		ranges.push([start, end]);
	}
	return ranges;
}
/**
* Source-clock second range of one sealed segment, or null when it cannot be trusted.
* @param {{sourceStartSeconds?:number,sourceEndSeconds?:number,sourceStartFrame:number,sourceEndFrame:number}} segment
* @param {number} sourceFps
* @returns {[number,number]|null}
*/
function sealedSegmentSeconds(segment, sourceFps) {
	const start = segment.sourceStartSeconds ?? segment.sourceStartFrame / sourceFps;
	const end = segment.sourceEndSeconds ?? segment.sourceEndFrame / sourceFps;
	return Number.isFinite(start) && Number.isFinite(end) && end > start ? [start, end] : null;
}
/**
* Word-level timing for one sealed cue, derived from the source transcript and the parent's segments.
* @param {{cue:{start:number,end:number},authored:{start:number,end:number,text:string},
*   sourceWords:{wordIndex:number,text:string,start:number,end:number}[],
*   segments:object[],sourceFps:number}} input
* @returns {{ok:true,words:{wordIndex:number,text:string,startSeconds:number,endSeconds:number,cutBefore:boolean}[],
*   segmentIndices:number[]}
*   |{ok:false,reason:'NO_WORD_EVIDENCE'|'AMBIGUOUS'|'CROSSES_CUT'|'MAPPING_UNAVAILABLE'|'MAPPING_MISMATCH'}}
*/
function deriveAuthoredCueWords({ cue, authored, sourceWords, segments, sourceFps }) {
	if (!cue || !authored || !Array.isArray(sourceWords) || !Array.isArray(segments) || !segments.length || !Number.isFinite(sourceFps) || sourceFps <= 0) return {
		ok: false,
		reason: "NO_WORD_EVIDENCE"
	};
	const matched = authoredCueSpans(authored, sourceWords);
	if (!matched.ok) return matched;
	const toOutput = (seconds, segment) => {
		const range = sealedSegmentSeconds(segment, sourceFps);
		if (!range || seconds < range[0] - EPS || seconds > range[1] + EPS || !Number.isFinite(segment.outputStartSeconds)) return null;
		return segment.outputStartSeconds + (seconds - range[0]);
	};
	const times = [];
	for (const word of matched.run) {
		const segment = segments.findIndex((item) => toOutput(word.start, item) !== null && toOutput(word.end, item) !== null);
		if (segment < 0) return {
			ok: false,
			reason: "CROSSES_CUT"
		};
		times.push({
			start: toOutput(word.start, segments[segment]),
			end: toOutput(word.end, segments[segment]),
			segment
		});
	}
	if (Math.abs(times[0].start - cue.start) > EPS || Math.abs(times.at(-1).end - cue.end) > EPS) return {
		ok: false,
		reason: "MAPPING_MISMATCH"
	};
	return {
		ok: true,
		words: matched.spans.map(({ first, last, text }) => ({
			wordIndex: matched.run[first].wordIndex,
			text,
			startSeconds: times[first].start,
			endSeconds: times[last].end,
			cutBefore: first > 0 && times[first - 1].segment === times[first].segment
		})),
		segmentIndices: matched.spans.map((span) => times[span.first].segment)
	};
}
/**
* Apply text edits and splits to sealed authored cues. Times of untouched sentences never change.
* A split is only accepted on a boundary inside one sealed segment: the word before the cut and
* the word at the cut must both lie in the same retained range. Without verified segments the
* boundary cannot be checked, so a split is refused rather than guessed.
* @param {{cues:object[],replacements:object[],wordIndices:number[]|null,
*   sourceWords:{wordIndex:number,text:string,start:number,end:number}[]|null,
*   segments?:object[]|null,sourceFps?:number}} input
* @returns {{ok:true,cues:object[]}|{ok:false,code:string}}
*/
function reviseAuthoredCues({ cues, replacements, wordIndices, sourceWords, segments = null, sourceFps = NaN }) {
	if (!Array.isArray(cues) || !cues.length || !Array.isArray(replacements) || !replacements.length) return {
		ok: false,
		code: "SUBTITLE_CUE_TIMELINE_INVALID"
	};
	const indexOf = (wordIndex) => Array.isArray(wordIndices) ? wordIndices[wordIndex] : wordIndex;
	const edits = /* @__PURE__ */ new Map();
	for (const item of replacements) {
		const keys = Object.keys(item ?? {}).sort().join(",");
		if (keys !== "endWordIndex,text,wordIndex" && keys !== "endWordIndex,split,text,wordIndex") return {
			ok: false,
			code: "INVALID_REQUEST"
		};
		if (!Number.isSafeInteger(item.wordIndex) || item.wordIndex < 0 || item.endWordIndex !== item.wordIndex || typeof item.text !== "string") return {
			ok: false,
			code: "SUBTITLE_CUE_RANGE_UNSUPPORTED"
		};
		const index = indexOf(item.wordIndex);
		if (!Number.isSafeInteger(index) || index < 0 || index >= cues.length || edits.has(index)) return {
			ok: false,
			code: "SUBTITLE_CUE_TIMELINE_INVALID"
		};
		const split = item.split;
		let word;
		if (split !== void 0) {
			if (Object.keys(split).sort().join(",") !== "rightText,sourceWordIndex" || typeof split.rightText !== "string" || !Number.isSafeInteger(split.sourceWordIndex)) return {
				ok: false,
				code: "INVALID_REQUEST"
			};
			const cue = cues[index];
			const matched = authoredCueSpans(cue, sourceWords);
			if (!matched.ok) return {
				ok: false,
				code: "SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE"
			};
			const { run, spans } = matched;
			const position = spans.findIndex((span) => run[span.first].wordIndex === split.sourceWordIndex);
			if (position <= 0 || !item.text.trim() || !split.rightText.trim() || spelling(item.text) !== spelling(spans.slice(0, position).map((span) => span.text).join("")) || spelling(split.rightText) !== spelling(spans.slice(position).map((span) => span.text).join(""))) return {
				ok: false,
				code: "SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE"
			};
			const cut = spans[position].first;
			word = run[cut];
			if (!sealedFrameRanges(segments) || !Number.isFinite(sourceFps) || sourceFps <= 0) return {
				ok: false,
				code: "SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE"
			};
			const segmentOf = (candidate) => segments.findIndex((segment) => {
				const range = sealedSegmentSeconds(segment, sourceFps);
				return range !== null && candidate.start >= range[0] - EPS && candidate.end <= range[1] + EPS;
			});
			const before = segmentOf(run[cut - 1]), at = segmentOf(run[cut]);
			if (before < 0 || at < 0 || before !== at) return {
				ok: false,
				code: "SUBTITLE_SPLIT_CROSSES_CUT"
			};
		}
		edits.set(index, {
			text: item.text,
			split: split ?? null,
			word
		});
	}
	const next = [];
	for (const [index, cue] of cues.entries()) {
		const edit = edits.get(index);
		if (!edit) {
			next.push({ ...cue });
			continue;
		}
		if (edit.split) {
			next.push({
				...cue,
				text: edit.text,
				end: edit.word.start
			}, {
				...cue,
				start: edit.word.start,
				text: edit.split.rightText
			});
			continue;
		}
		if (edit.text !== "") next.push({
			...cue,
			text: edit.text
		});
	}
	if (!next.length) return {
		ok: false,
		code: "INVALID_SUBTITLE_CUE_EDIT"
	};
	for (let i = 1; i < next.length; i++) if (next[i].start < next[i - 1].end - EPS) return {
		ok: false,
		code: "SUBTITLE_CUE_TIMELINE_INVALID"
	};
	return {
		ok: true,
		cues: next
	};
}
//#endregion
//#region lib/types/authored-cue-timeline.js
/**
* Word-level read projection for a delivered version whose subtitles were sealed as authored whole
* sentences (subtitleDisplay.basis === 'AUTHORED_CUES').
*
* The renderer's final subtitle document carries one synthetic word per sealed sentence, so a card
* that reads it can never offer an intra-sentence cut. This projection derives real word boundaries
* from already sealed evidence: the parent's output-clock cues, the ledger's authored source-clock
* cues, the parent's sealed segments and the same-source transcript words.
*
* Corrected text keeps its authored spelling. Only verified adjacent source words supply a cut.
* When a sentence has no such words it remains editable as a whole.
*/
/**
* @param {{outputCues:object[],authoredCues:object[],
*   sourceWords:{wordIndex:number,text:string,start:number,end:number}[]|null,
*   segments:object[]|null,sourceFps:number}} input
* @returns {{ok:true,evidence:{available:boolean,reason:string|null},
*   words:{wordIndex:number,sourceWordIndex:number|null,text:string,startSeconds:number,endSeconds:number,
*     cutBefore:boolean}[],
*   cues:{index:number,start:number,end:number,text:string,wordIndices:number[],
*     split:{available:boolean,reason:string|null}}[]}
*   |{ok:false,code:string,cueIndex?:number}}
*/
function deriveAuthoredCueTimeline({ outputCues, authoredCues, sourceWords, segments, sourceFps, evidenceReason }) {
	if (!Array.isArray(outputCues) || !outputCues.length || outputCues.length > 2e4 || !Array.isArray(authoredCues) || authoredCues.length !== outputCues.length) return {
		ok: false,
		code: "SUBTITLE_CUE_TIMELINE_INVALID"
	};
	for (const [index, cue] of outputCues.entries()) {
		const authored = authoredCues[index];
		if (!cue || !authored || typeof cue.text !== "string" || !cue.text || authored.text !== cue.text || !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.end <= cue.start) return {
			ok: false,
			code: "SUBTITLE_CUE_TIMELINE_INVALID",
			cueIndex: index
		};
	}
	const evidence = !Array.isArray(sourceWords) || !sourceWords.length || !sealedFrameRanges(segments) || !Number.isFinite(sourceFps) || sourceFps <= 0 ? {
		available: false,
		reason: typeof evidenceReason === "string" && evidenceReason ? evidenceReason : "NO_WORD_EVIDENCE"
	} : {
		available: true,
		reason: null
	};
	const words = [], cues = [];
	for (const [index, cue] of outputCues.entries()) {
		const derived = evidence.available ? deriveAuthoredCueWords({
			cue: {
				start: cue.start,
				end: cue.end
			},
			authored: authoredCues[index],
			sourceWords,
			segments,
			sourceFps
		}) : {
			ok: false,
			reason: evidence.reason
		};
		const wordIndices = [];
		let cuttable = false;
		if (derived.ok) for (const word of derived.words) {
			const cutBefore = word.cutBefore;
			if (cutBefore) cuttable = true;
			wordIndices.push(words.length);
			words.push({
				wordIndex: words.length,
				sourceWordIndex: word.wordIndex,
				text: word.text,
				startSeconds: word.startSeconds,
				endSeconds: word.endSeconds,
				cutBefore
			});
		}
		else {
			wordIndices.push(words.length);
			words.push({
				wordIndex: words.length,
				sourceWordIndex: null,
				text: cue.text,
				startSeconds: cue.start,
				endSeconds: cue.end,
				cutBefore: false
			});
		}
		cues.push({
			index,
			start: cue.start,
			end: cue.end,
			text: cue.display === void 0 ? cue.text : cue.display?.text ?? cue.text,
			wordIndices,
			split: derived.ok === true ? {
				available: cuttable,
				reason: cuttable ? null : wordIndices.length > 1 ? "CROSSES_CUT" : "NO_WORD_EVIDENCE"
			} : {
				available: false,
				reason: derived.reason
			}
		});
	}
	if (!words.length || words.length > 1e5) return {
		ok: false,
		code: "SUBTITLE_CUE_TIMELINE_INVALID"
	};
	return {
		ok: true,
		evidence,
		words,
		cues
	};
}
//#endregion
//#region lib/types/dialogue.js
/** Host cover/evidence fields stay on its plan, outside the renderer dialogue protocol. */
function projectDialoguePlan(plan) {
	if (!plan?.dialogue) return void 0;
	const { attemptId, transcriptSha256, ranges, reason, dialogue } = plan;
	return {
		attemptId,
		transcriptSha256,
		ranges,
		reason,
		dialogue
	};
}
/** Review changes text only. Original ASR words, boundaries and uncertainty remain evidence. */
function compileDialoguePlan(plan, context, words, ranges) {
	return checkDialoguePlan(plan, context, words, ranges);
}
/** Keep whole untouched cues and replace covered ones on their original edited clock.
* An empty display keeps the auditable raw words/times and renders transparent. */
function projectSubtitleCueEdits(cues, words, sourceIndices, edits, maxChars) {
	const wordCount = (cue) => cue.display?.sourceIndices.length ?? 0;
	const starts = /* @__PURE__ */ new Map();
	const layered = /* @__PURE__ */ new Set();
	let offset = 0;
	for (const cue of cues) {
		const count = wordCount(cue);
		if (!count) throw Object.assign(Error("SUBTITLE_CUE_TIMELINE_INVALID"), { code: "SUBTITLE_CUE_TIMELINE_INVALID" });
		starts.set(offset, cue);
		if (cue.layers !== void 0) for (let i = offset; i < offset + count; i++) layered.add(i);
		offset += count;
	}
	if (offset !== words.length || sourceIndices.length !== words.length) throw Object.assign(Error("SUBTITLE_CUE_TIMELINE_INVALID"), { code: "SUBTITLE_CUE_TIMELINE_INVALID" });
	const result = [];
	let cursor = 0, next = 0;
	while (cursor < words.length) {
		const edit = edits[next];
		if (edit?.wordIndex === cursor) {
			const end = edit.endWordIndex;
			if (!Number.isSafeInteger(end) || end < cursor || end >= words.length || typeof edit.text !== "string" || edit.text !== "" && !edit.text.trim() || /[\u0000-\u001f\u007f]/u.test(edit.text) || Array.from(edit.text).length > maxChars) throw Object.assign(Error("INVALID_SUBTITLE_CUE_EDIT"), { code: "INVALID_SUBTITLE_CUE_EDIT" });
			const first = words[cursor], last = words[end];
			if (!first || !last) throw Object.assign(Error("SUBTITLE_CUE_TIMELINE_INVALID"), { code: "SUBTITLE_CUE_TIMELINE_INVALID" });
			const range = words.slice(cursor, end + 1);
			if (range.some((_, i) => layered.has(cursor + i))) throw Object.assign(Error("SUBTITLE_MULTITRACK_REQUIRES_FULL_PLAN"), { code: "SUBTITLE_MULTITRACK_REQUIRES_FULL_PLAN" });
			result.push({
				text: range.map((word) => word.word).join(""),
				start: first.start,
				end: last.end,
				display: {
					sourceIndices: sourceIndices.slice(cursor, end + 1),
					text: edit.text
				}
			});
			cursor = end + 1;
			next++;
		} else {
			const cue = starts.get(cursor);
			if (!cue || edit && edit.wordIndex < cursor + wordCount(cue)) throw Object.assign(Error("SUBTITLE_CUE_RANGE_INCOMPLETE"), { code: "SUBTITLE_CUE_RANGE_INCOMPLETE" });
			result.push(cue);
			cursor += wordCount(cue);
		}
	}
	if (next !== edits.length) throw Object.assign(Error("INVALID_SUBTITLE_CUE_EDIT"), { code: "INVALID_SUBTITLE_CUE_EDIT" });
	return result;
}
//#endregion
//#region lib/types/wechat-short-title.js
const graphemeSegments = new Intl.Segmenter("zh", { granularity: "grapheme" });
/** Count visible graphemes and the form's half-width ASCII slots for a Channels short title. */
function wechatShortTitleLengths(title) {
	let visible = 0;
	for (const { segment } of graphemeSegments.segment(title)) if (/[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{M}\p{Cc}]/u.test(segment)) visible++;
	const form = Math.ceil(title.replace(/[^\x00-\x7f]/g, "xx").length / 2);
	return {
		visible,
		form
	};
}
/** Require six visible graphemes and at most sixteen Chinese-character units of form width. */
function wechatShortTitleLengthIssue(title) {
	const { visible, form } = wechatShortTitleLengths(title.trim());
	if (form > 16) return {
		kind: "weightedMax",
		length: form,
		limit: 16
	};
	if (visible < 6) return {
		kind: "min",
		length: visible,
		limit: 6
	};
	return null;
}
/** Check a local title before an explicit revision or a new platform action. */
function wechatShortTitleIssue(title) {
	if (/\p{P}/u.test(title)) return { kind: "punctuation" };
	const lengthIssue = wechatShortTitleLengthIssue(title);
	if (lengthIssue) return lengthIssue;
	if (/[^\u4e00-\u9fa5A-Za-z0-9\t\p{Zs}+℃]/u.test(title)) return { kind: "characters" };
	return null;
}
//#endregion
//#region lib/types/audio-tail-clock.js
function fail$1() {
	throw Object.assign(/* @__PURE__ */ new Error("INVALID_RENDER_FACTS"), { code: "INVALID_RENDER_FACTS" });
}
function need(value) {
	if (!value) fail$1();
}
function required(value) {
	return value === void 0 ? fail$1() : value;
}
function row(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) fail$1();
	return value;
}
function exact$1(value, keys) {
	const result = row(value);
	need(Object.keys(result).length === keys.length && keys.every((key) => Object.hasOwn(result, key)));
	return result;
}
function int(value, min = 0, max = Number.MAX_SAFE_INTEGER) {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || Object.is(value, -0) || value < min || value > max) fail$1();
	return value;
}
function finite(value, min, max) {
	if (typeof value !== "number" || !Number.isFinite(value) || Object.is(value, -0) || value < min || value > max) fail$1();
	return value;
}
function hash(value) {
	if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)) fail$1();
	return value;
}
function list(value) {
	if (!Array.isArray(value)) fail$1();
	return value;
}
function sameSource(left, right) {
	const a = row(left), b = row(right);
	need(a.kind === "video" && b.kind === "video" && typeof a.path === "string" && a.path === b.path);
	need(hash(a.sha256) === hash(b.sha256));
}
function roundEven(n, d) {
	need(n >= 0n && d > 0n);
	const q = n / d, twice = 2n * (n % d);
	return q + (twice > d || twice === d && q % 2n === 1n ? 1n : 0n);
}
function decimal(value) {
	const [mantissa = "", power = "0"] = String(value).toLowerCase().split("e");
	const [whole = "", part = ""] = mantissa.split("."), exponent = Number(power) - part.length;
	const digits = BigInt(whole + part);
	return exponent >= 0 ? [digits * 10n ** BigInt(exponent), 1n] : [digits, 10n ** BigInt(-exponent)];
}
function derived(value, expected) {
	const actual = finite(value, 0, 601);
	need(Math.abs(actual - expected) <= Number.EPSILON * Math.max(1, Math.abs(expected)) * 4);
}
/** Pinned consumer contracts, not producer adoption or a runtime allowlist. */
function audioTailClockPolicy(identity) {
	const value = row(identity);
	need(value.schemaVersion === 1);
	const files = list(value.files).map(row);
	const producer = (path) => {
		const matches = files.filter((file) => file.path === path);
		if (matches.length !== 1 || !matches[0]) return fail$1();
		return matches[0];
	};
	const file = producer("render_editing.py");
	if (value.receiptPolicy !== void 0) {
		need(value.receiptPolicy === "codec-peak-v1");
		const subtitle = producer("render_subtitle_png.py");
		for (const pin of [file, subtitle]) {
			int(pin.bytes, 1);
			hash(pin.sha256);
		}
		return "codec-peak-v1";
	}
	if (file.bytes === 48402 && file.sha256 === "c4b76d0d06d2ea25977b9e2a459ec75bf039f8e93c0a8dfc435be268ead3436c") return "legacy";
	if (file.bytes === 51536 && file.sha256 === "1286dc6f48655da6942c3e01817b82503044cb45b1878e402fad7861fca98911") return "eof-clock-v1";
	if (file.bytes === 51596 && file.sha256 === "dbcacadda6325ff2d0ba1a149a4e748b9b3317eab51131d38386da1f1008c935") {
		const subtitle = producer("render_subtitle_png.py");
		need(subtitle.bytes === 74538 && subtitle.sha256 === "7df0a03a6e1b2de1cf4dbf2ac06d8d3b7e847330417e32527048b2fb7f472939");
		return "dynamic-loudness-v1";
	}
	if (file.bytes === 52086 && file.sha256 === "bf4ce5df528da2b04bf317978b6a6217bd3743f01730a75aabc2abc4cebb519b" || file.bytes === 53057 && file.sha256 === "c52214f34d9d34f81f893caec5eb72eb56d20c985dd287e6af0881ba36b9833c") {
		const subtitle = producer("render_subtitle_png.py");
		need(subtitle.bytes === 79564 && subtitle.sha256 === "df24a3187876232cba5e23f5befb9c177e2f0394db6f8fd89cfebf0d3238dd3c");
		return "codec-peak-v1";
	}
	if (file.bytes === 51956 && file.sha256 === "8b26a8af8601c388ba981c34839f3615d86612f634ea1a4a61522c42ad2f566f") {
		const subtitle = producer("render_subtitle_png.py");
		need(subtitle.bytes === 79105 && subtitle.sha256 === "13d213ade99779fca6ab2b0237f7124a2cbe8662704ab94af8bfb119c72ae32e" || subtitle.bytes === 79410 && subtitle.sha256 === "d5a7471e954a66e98168e8c1eb5f64ba4c247d1ec9ed7c4fae30e657688fb71b");
		return "codec-peak-v1";
	}
	return fail$1();
}
function canonical(value) {
	const sorted = (item) => Array.isArray(item) ? item.map(sorted) : item && typeof item === "object" ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, sorted(item[key])])) : item;
	return JSON.stringify(sorted(value));
}
function measurement(value) {
	if (typeof value !== "string" || value.length > 64 || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value)) fail$1();
	const result = Number(value);
	if (!Number.isFinite(result)) fail$1();
	return result;
}
function applyMeasurement(value, baseOffset, targetI, initial) {
	const calibration = exact$1(value, [
		...initial ? ["status"] : [],
		"observed",
		"offsetCorrected",
		"appliedOffsetDb",
		"correctionPasses"
	]);
	const observed = row(calibration.observed), mode = observed.normalization_type;
	need((!initial || calibration.status === "MEASURED_APPLY_GRAPH") && (mode === "linear" || mode === "dynamic"));
	const outputI = measurement(observed.output_i), residual = measurement(observed.target_offset);
	measurement(observed.output_tp);
	need(Math.abs(targetI - outputI - residual) <= .02);
	const corrected = mode === "dynamic" && Math.abs(residual) > 1, offset = corrected ? baseOffset + residual : baseOffset;
	need(Number.isFinite(offset) && offset >= -99 && offset <= 99 && calibration.offsetCorrected === corrected && calibration.correctionPasses === Number(corrected) && typeof calibration.appliedOffsetDb === "number" && calibration.appliedOffsetDb === offset);
	return {
		offset,
		corrected
	};
}
function sixDecimals(text, value) {
	return /^-?(?:0|[1-9][0-9]*)\.[0-9]{6}$/.test(text) && Math.abs(Number(text) - value) <= 5e-7 + 2 * Number.EPSILON * Math.max(1, Math.abs(value));
}
function editingOutputAudio(requestValue) {
	const request = row(requestValue), output = row(row(request.editing ?? {}).outputEncoding ?? {}), pcm = output.audioCodec === "source-pcm" || output.codec === "source-copy";
	need(output.audioCodec === void 0 || output.audioCodec === "aac" || pcm);
	if (!pcm) return {
		pcm: false,
		codec: "aac",
		rate: 48e3,
		width: 2,
		label: "AAC_48000_192K"
	};
	const parameters = row(row(row(row(request.snapshot).ingest).normalization).parameters), codec = parameters.nativePcmCodec ?? "pcm_s16le";
	need(typeof codec === "string" && [
		"pcm_s16le",
		"pcm_s24le",
		"pcm_s32le",
		"pcm_f32le"
	].includes(codec));
	return {
		pcm: true,
		codec,
		rate: int(parameters.nativeAudioRate, 8e3, 192e3),
		channels: int(parameters.nativeAudioChannels, 1, 8),
		width: codec === "pcm_s16le" ? 2 : codec === "pcm_s24le" ? 3 : 4,
		label: "SOURCE_PCM"
	};
}
function verifyNormalization(data, policy, request) {
	const encoding = row(data.encoding), sound = row(row(data.settings).audio), audio = row(data.audio);
	const targets = row(sound.loudness), enabled = targets.enabled;
	need(typeof enabled === "boolean");
	const codecPolicy = policy === "codec-peak-v1";
	if (policy !== "dynamic-loudness-v1" && !codecPolicy) {
		need(encoding.measurementPassCount === Number(enabled) && !(audio.loudness && (Object.hasOwn(row(audio.loudness), "dynamicCalibration") || Object.hasOwn(row(audio.loudness), "codecPeakCalibration"))));
		return;
	}
	exact$1(targets, [
		"enabled",
		"integratedLufs",
		"truePeakDbtp",
		"lra"
	]);
	const targetI = finite(targets.integratedLufs, -70, -5);
	const targetTP = finite(targets.truePeakDbtp, -9, 0);
	const targetLRA = finite(targets.lra, 1, 50);
	const loudness = row(audio.loudness), technical = row(row(data.qc).technical), music = row(sound.music);
	need(canonical(loudness) === canonical(technical.normalization) && canonical(targets) === canonical(technical.targets));
	const finalSilent = technical.loudnessMeasurementStatus === "DIGITAL_SILENCE";
	const finalI = technical.integratedLufs, finalTP = technical.truePeakDbtp;
	const unrequested = !enabled && technical.loudnessMeasurementStatus === "NOT_REQUESTED";
	need(finalSilent || unrequested ? finalI === null && finalTP === null : technical.loudnessMeasurementStatus === "FINITE" && typeof finalI === "number" && Number.isFinite(finalI) && typeof finalTP === "number" && Number.isFinite(finalTP));
	const missed = enabled && (finalSilent || Math.abs(finalI - targetI) > 1 || finalTP >= -1 || finalTP > targetTP);
	const warnings = list(technical.warnings);
	need(warnings.every((code) => typeof code === "string") && warnings.filter((code) => code === "LOUDNESS_TARGET_MISSED").length === Number(missed));
	need(typeof sound.originalEnabled === "boolean" && audio.originalGain === (sound.originalEnabled ? sound.originalVolume : 0) && audio.musicGain === (music.mode === "selected" ? music.volume : 0) && canonical(audio.music) === canonical(music.mode === "selected" ? music.resource : null));
	if (!enabled) {
		exact$1(loudness, [
			"status",
			"enabled",
			"integratedLufs",
			"truePeakDbtp",
			"lra"
		]);
		need(canonical(loudness) === canonical({
			status: "DISABLED_BY_SETTING",
			...targets
		}) && encoding.measurementPassCount === 0 && (!codecPolicy || encoding.loudnessProbeEncodeCount === 0));
		return;
	}
	need(canonical(loudness.targets) === canonical(targets));
	const measured = row(loudness.measured), hasCalibration = Object.hasOwn(loudness, "dynamicCalibration");
	if (measured.input_i === "-inf" && measured.input_tp === "-inf") {
		exact$1(loudness, [
			"status",
			"targets",
			"measured"
		]);
		measurement(measured.input_lra);
		measurement(measured.input_thresh);
		need(loudness.status === "SILENT_AUDIO_NOT_NORMALIZED" && encoding.measurementPassCount === 1 && (!codecPolicy || encoding.loudnessProbeEncodeCount === 0));
		return;
	}
	exact$1(loudness, [
		"status",
		"targets",
		"measured",
		"applyFilter",
		...hasCalibration ? ["dynamicCalibration"] : [],
		...codecPolicy ? ["codecPeakCalibration"] : []
	]);
	need(loudness.status === "MEASURED_FIRST_PASS");
	const inputI = measurement(measured.input_i), inputTP = measurement(measured.input_tp);
	const inputLRA = measurement(measured.input_lra), inputThreshold = measurement(measured.input_thresh);
	const initialOffset = measurement(measured.target_offset);
	need(initialOffset >= -99 && initialOffset <= 99);
	need(hasCalibration === !(inputTP !== 99 && inputThreshold !== -70 && inputLRA !== 0 && inputI !== 0 && inputLRA <= targetLRA && inputTP + (targetI - inputI) <= targetTP));
	let offset = initialOffset, corrected = false;
	if (hasCalibration) {
		const applied = applyMeasurement(loudness.dynamicCalibration, offset, targetI, true);
		offset = applied.offset;
		corrected = applied.corrected;
	}
	let internalTP = targetTP, adjusted = false, hasHeadroomMeasurement = false;
	if (codecPolicy) {
		const value = row(loudness.codecPeakCalibration);
		hasHeadroomMeasurement = Object.hasOwn(value, "applyMeasurement");
		const codec = exact$1(value, [
			"status",
			"observed",
			"probePath",
			"probeSha256",
			"requestedTruePeakDbtp",
			"hardCeilingDbtp",
			"roundingGuardDb",
			"ceilingAdjusted",
			"probeEncodeCount",
			"internalTruePeakDbtp",
			...hasHeadroomMeasurement ? ["applyMeasurement"] : []
		]);
		const observed = row(codec.observed);
		measurement(observed.input_i);
		const peak = measurement(observed.input_tp);
		need(codec.status === (editingOutputAudio(request).pcm ? "MEASURED_PCM_PRECHECK" : "MEASURED_AAC_PRECHECK") && codec.requestedTruePeakDbtp === targetTP && codec.hardCeilingDbtp === -1 && codec.roundingGuardDb === .02 && codec.probeEncodeCount === 1);
		need(typeof request.outputRoot === "string" && request.outputRoot.startsWith("/") && !request.outputRoot.endsWith("/") && codec.probePath === `${request.outputRoot}/editing/loudness-codec-probe.${editingOutputAudio(request).pcm ? "mov" : "mp4"}`);
		hash(codec.probeSha256);
		adjusted = peak > targetTP || peak >= -1;
		need(codec.ceilingAdjusted === adjusted && hasHeadroomMeasurement === adjusted);
		if (adjusted) internalTP = targetTP - (Math.max(0, peak - Math.min(targetTP, -1)) + .02);
		need(internalTP >= -9 && internalTP <= 0 && finite(codec.internalTruePeakDbtp, -9, 0) === internalTP);
		if (hasHeadroomMeasurement) offset = applyMeasurement(codec.applyMeasurement, offset, targetI, false).offset;
		need(encoding.loudnessProbeEncodeCount === 1);
	}
	need(encoding.measurementPassCount === 1 + Number(hasCalibration) + Number(codecPolicy) + Number(hasHeadroomMeasurement));
	const filter = loudness.applyFilter;
	if (typeof filter !== "string" || filter.length > 2048) fail$1();
	const fields = filter.split(":");
	need(fields.length === 10 && fields[8] === "linear=true" && fields[9] === "print_format=json");
	const field = (index, prefix) => {
		const text = required(fields[index]);
		need(text.startsWith(prefix));
		return text.slice(prefix.length);
	};
	const serializedOffset = field(7, "offset=");
	const offsetMatches = corrected || adjusted ? sixDecimals(serializedOffset, offset) : serializedOffset === measured.target_offset;
	const serializedTP = field(1, "TP=");
	const peakMatches = adjusted ? sixDecimals(serializedTP, internalTP) : measurement(serializedTP) === targetTP;
	need(measurement(field(0, "loudnorm=I=")) === targetI && peakMatches && measurement(field(2, "LRA=")) === targetLRA && field(3, "measured_I=") === measured.input_i && field(4, "measured_TP=") === measured.input_tp && field(5, "measured_LRA=") === measured.input_lra && field(6, "measured_thresh=") === measured.input_thresh && offsetMatches);
}
function sourcePcmInput(audio, request, codec) {
	if (audio.sourceTailPadding === null) return row(request.source);
	const completion = exact$1(row(audio.sourceTailPadding).nativeCompletion, [
		"pcmCodec",
		"inputWav",
		"outputWav",
		"completedPcmSha256"
	]);
	need(completion.pcmCodec === codec);
	hash(completion.completedPcmSha256);
	for (const key of ["inputWav", "outputWav"]) {
		const ref = exact$1(completion[key], ["path", "sha256"]);
		need(typeof ref.path === "string" && ref.path.startsWith("/") && !ref.path.includes("\0"));
		hash(ref.sha256);
	}
	return row(completion.outputWav);
}
/** Source-copy is a distinct validated delivery operation, never an encoder fallback. */
function verifySourceCopy(dataValue, requestValue) {
	const data = row(dataValue), request = row(requestValue), settings = row(data.settings), output = row(settings.outputEncoding ?? {});
	if (output.codec !== "source-copy") {
		need(row(data.encoding).sourceCopy === void 0);
		return;
	}
	need(canonical(output) === canonical(row(request.editing).outputEncoding));
	need(output.bitDepth === void 0 && output.videoBitrateBps === void 0 && output.maxFileBytes === void 0 && (output.audioCodec === void 0 || output.audioCodec === "source-pcm"));
	const sound = row(settings.audio), encoding = row(data.encoding), copy = row(encoding.sourceCopy);
	need(settings.pause === "preserve" && (settings.speed ?? 1) === 1 && row(settings.color).mode === "original" && settings.crop === void 0 && settings.outputSize === void 0 && sound.originalEnabled === true && sound.originalVolume === 1 && row(sound.music).mode === "none" && row(sound.loudness).enabled === false && list(data.cuts).length === 0 && data.integratedSubtitle === null && row(data.audio).sourceTailPadding === null);
	const snapshot = row(request.snapshot), ingest = row(snapshot.ingest), params = row(row(ingest.normalization).parameters);
	need(list(snapshot.targets).every((t) => row(t).kind !== "subtitle") && copy.policy === "ORIGINAL_VIDEO_PACKETS_NATIVE_PCM");
	sameSource(copy.originalSource, ingest.originalSource);
	need(copy.videoStreamIndex === params.videoStreamIndex && params.appliedRotationDegrees === 0);
	const segments = list(data.segments).map(row);
	need(segments.length === 1);
	const segment = required(segments[0]);
	need(copy.sourceStartFrame === segment.sourceStartFrame && copy.sourceEndFrame === segment.sourceEndFrame && copy.startSeconds === segment.sourceStartSeconds && copy.endSeconds === segment.sourceEndSeconds);
	hash(copy.originalClockSha256);
	const packets = exact$1(copy.originalPackets, [
		"sha256",
		"packets",
		"payloadBytes"
	]);
	hash(packets.sha256);
	int(packets.payloadBytes, 1);
	need(int(packets.packets, 1) === int(segment.outputEndFrame, 1) && canonical(copy.outputPackets) === canonical(packets));
	const original = row(copy.originalVideo), final = row(copy.outputVideo);
	const video = row(row(data.singleFinal).video), technical = row(row(data.qc).technical);
	need(["h264", "hevc"].includes(String(original.codec_name)) && original.index === copy.videoStreamIndex && typeof original.profile === "string" && typeof original.pix_fmt === "string" && typeof original.extradata_hash === "string" && /^SHA256:[a-f0-9]{64}$/.test(original.extradata_hash));
	for (const key of [
		"codec_name",
		"profile",
		"pix_fmt",
		"width",
		"height",
		"extradata_hash"
	]) need(original[key] === final[key]);
	need(original.width === video.width && original.height === video.height && original.width === params.width && original.height === params.height && Number(original.start_time) === 0 && Number(final.start_time) === 0 && ["1:1", void 0].includes(original.sample_aspect_ratio) && final.sample_aspect_ratio === original.sample_aspect_ratio && Number(final.nb_frames) === packets.packets && technical.videoCodec === original.codec_name && technical.videoProfile === original.profile && technical.pixelFormat === original.pix_fmt);
	const pixels = exact$1(copy.originalPixels, [
		"sha256",
		"bytes",
		"pixelFormat"
	]);
	hash(pixels.sha256);
	need(["yuv420p", "yuv420p10le"].includes(original.pix_fmt) && pixels.pixelFormat === original.pix_fmt && int(pixels.bytes, 1) === Number(original.width) * Number(original.height) * packets.packets * (original.pix_fmt === "yuv420p10le" ? 3 : 1.5) && canonical(copy.outputPixels) === canonical(pixels));
	const tags = (v) => Object.fromEntries([
		"color_primaries",
		"color_transfer",
		"color_space",
		"color_range"
	].map((k) => [k, v[k] ?? "unknown"]));
	need(canonical(tags(original)) === canonical(tags(final)) && canonical(row(data.color).output) === canonical(tags(original)) && row(data.color).rangePolicy === "ORIGINAL_PACKETS_PRESERVED");
	need(encoding.finalEncodeCount === 0 && encoding.finalRemuxCount === 1 && encoding.encoder === "copy" && encoding.audio === "SOURCE_PCM" && encoding.ingestEncodeCount === null && canonical(encoding.attempts) === canonical([{
		encoder: "copy",
		status: "SUCCEEDED"
	}]));
	return copy;
}
/** Fixed r4 graph/command templates only; callers supply authenticated text and command records. */
function selectionAudioGraph(item, selection, rate, source, target) {
	const start = int(item.sourceStartSample), end = int(item.sourceEndSample, start + 1);
	const cut = (a, b, label, silent = false) => `[${source}]atrim=start_sample=${a}:end_sample=${b},asetpts=PTS-STARTPTS` + (silent ? ",volume=0:precision=double" : "") + "[" + label + "]";
	if (selection === void 0 || row(selection).mode !== "keep-words") {
		need(!Object.hasOwn(item, "selectionRanges"));
		return [cut(start, end, target)];
	}
	const sample = (value) => {
		const [n, d] = decimal(finite(value, 0, Number.MAX_SAFE_INTEGER));
		return int(Number(roundEven(n * BigInt(rate), d)));
	};
	const expected = list(row(selection).ranges).map((value) => {
		const range = row(value);
		return [Math.max(start, sample(range.startSeconds)), Math.min(end, sample(range.endSeconds))];
	}).filter(([a, b]) => a < b);
	need(canonical(item.selectionRanges) === canonical(expected));
	const pieces = [];
	let cursor = start;
	for (const [left, right] of expected) {
		if (cursor < left) pieces.push([
			cursor,
			left,
			true
		]);
		pieces.push([
			left,
			right,
			false
		]);
		cursor = right;
	}
	if (cursor < end) pieces.push([
		cursor,
		end,
		true
	]);
	const [first] = pieces;
	if (pieces.length === 1 && first) return [cut(first[0], first[1], target, first[2])];
	const graph = pieces.map(([a, b, silent], i) => cut(a, b, `${target}w${i}`, silent));
	graph.push(pieces.map((_, i) => `[${target}w${i}]`).join("") + `concat=n=${pieces.length}:v=0:a=1[${target}]`);
	return graph;
}
function verifyAudioTailGraph(dataValue, requestValue, graphText, commands, boundPauseWords) {
	const data = row(dataValue), request = row(requestValue);
	if (audioTailClockPolicy(row(request.snapshot).rendererIdentity) !== "codec-peak-v1") return;
	verifyNormalization(data, "codec-peak-v1", request);
	verifyAutoEditorPlan(data, request, commands, boundPauseWords);
	const audio = row(data.audio), loudness = row(audio.loudness), sound = row(row(data.settings).audio);
	const targets = row(sound.loudness), music = row(sound.music), encoding = row(data.encoding);
	const parts = (text) => {
		if (typeof text !== "string") fail$1();
		const result = text.trim().split(";").map((item) => item.trim());
		need(result.every((item) => item.length > 0));
		return result;
	};
	const graph = parts(graphText), normalized = loudness.status === "MEASURED_FIRST_PASS";
	const { outputSize: requestedSize, crop: requestedCrop, outputAspectRatio: aspect } = row(data.settings);
	need(aspect === row(request.editing ?? {}).outputAspectRatio);
	if (requestedSize !== void 0 || requestedCrop !== void 0 || aspect !== void 0) {
		const source = row(row(row(row(request.snapshot).ingest).normalization).parameters);
		let sw = int(source.width, 1, 4096), sh = int(source.height, 1, 4096), suffix = "";
		if (requestedCrop !== void 0) {
			const r = exact$1(requestedCrop, [
				"x",
				"y",
				"width",
				"height"
			]);
			for (const key of [
				"x",
				"y",
				"width",
				"height"
			]) need(typeof r[key] === "number" && Number.isFinite(r[key]) && r[key] >= 0 && r[key] <= 1);
			const x = r.x, y = r.y, w = r.width, h = r.height;
			need(w > 0 && h > 0 && x + w <= 1 && y + h <= 1);
			const left = 2 * Math.floor(sw * x / 2), top = 2 * Math.floor(sh * y / 2);
			sw = 2 * Math.floor(sw * w / 2);
			sh = 2 * Math.floor(sh * h / 2);
			need(sw >= 2 && sh >= 2);
			suffix += `,crop=${sw}:${sh}:${left}:${top}`;
		}
		let fitted = [sw, sh], width = Math.max(sw, sh), height = width;
		if (requestedSize !== void 0) {
			const size = exact$1(requestedSize, ["width", "height"]);
			width = int(size.width, 160, 4096);
			height = int(size.height, 120, 4096);
			need(width % 2 === 0 && height % 2 === 0);
		}
		if (aspect !== void 0) {
			need(aspect === "4:3" || aspect === "9:16");
			const [rw, rh] = aspect === "4:3" ? [4, 3] : [9, 16];
			let unit = 2 * Math.floor(Math.min(width / (2 * rw), height / (2 * rh)));
			if (requestedSize === void 0) unit = Math.max(unit, 2 * Math.ceil(Math.max(160 / (2 * rw), 120 / (2 * rh))));
			fitted = [rw * unit, rh * unit];
			suffix += `,scale=${fitted[0]}:${fitted[1]}:force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1,pad=${fitted[0]}:${fitted[1]}:(ow-iw)/2:(oh-ih)/2:black`;
		} else if (requestedSize !== void 0) {
			const w = BigInt(width), h = BigInt(height), bw = BigInt(sw), bh = BigInt(sh);
			fitted = w * bh <= h * bw ? [width, 2 * Number(bh * w / (2n * bw))] : [2 * Number(bw * h / (2n * bh)), height];
			suffix += `,scale=${fitted[0]}:${fitted[1]}:reset_sar=1`;
		}
		need(fitted[0] >= 160 && fitted[1] >= 120);
		const video = row(row(data.singleFinal).video), visual = graph.filter((line) => line.startsWith("[vcut]"));
		need(video.width === fitted[0] && video.height === fitted[1] && visual.length === 1 && visual[0]?.endsWith(suffix + "[visual]"));
	}
	const spec = editingOutputAudio(request), pcmInput = spec.pcm ? sourcePcmInput(audio, request, spec.codec) : void 0;
	const apply = normalized ? loudness.applyFilter : "anull";
	need(typeof apply === "string" && graph.at(-1) === `[mixed]${apply},aresample=${spec.rate},asetpts=N/SR/TB[aout]`);
	need(graph.join(";").split("[mixed]").length === 3 && graph.join(";").split("[aout]").length === 2);
	const stretched = finite(row(data.settings).speed ?? 1, .25, 4) !== 1;
	const mapping = list(audio.sampleMapping).map(row), selection = row(request.editing ?? {}).selection;
	const cut = stretched ? ["[1:a:0]anull[acut]"] : mapping.flatMap((item, i) => selectionAudioGraph(item, selection, int(audio.sampleRate, 8e3, 192e3), "1:a:0", `a${i}`));
	if (!stretched) cut.push(mapping.map((_, i) => `[a${i}]`).join("") + `concat=n=${mapping.length}:v=0:a=1[acut]`);
	const mixLength = cut.length + (music.mode === "selected" ? 3 : 2);
	need(graph.length > mixLength);
	const mix = graph.slice(-mixLength - 1, -1);
	need((stretched ? mix[0] === "[1:a:0]anull[acut]" : mix[0]?.startsWith("[1:a:0]atrim=start_sample=")) && mix.at(-1) === (music.mode === "selected" ? "[original][music]amix=inputs=2:normalize=0:duration=first:dropout_transition=0[mixed]" : "[original]anull[mixed]"));
	if (spec.pcm) {
		const gain = (line, prefix, suffix, value) => {
			need(line.startsWith(prefix) && line.endsWith(suffix));
			const measured = Number(line.slice(prefix.length, -suffix.length));
			need(Number.isFinite(measured) && measured === value);
		};
		const offset = cut.length;
		gain(required(mix[offset]), "[acut]volume=", ":precision=double[original]", audio.originalGain);
		if (music.mode === "selected") gain(required(mix[offset + 1]), "[2:a:0]volume=", ":precision=double[music]", audio.musicGain);
	}
	if ((spec.pcm || row(row(request.editing ?? {}).selection ?? {}).mode === "keep-words") && !stretched) need(canonical(mix.slice(0, cut.length)) === canonical(cut));
	if (commands === void 0) return;
	const records = list(commands).map(row), ffmpeg = row(row(data.runtime).ffmpeg).path;
	need(typeof ffmpeg === "string" && ffmpeg.startsWith("/"));
	function stage(name, mandatory) {
		const found = records.filter((item) => item.stage === `editing-${name}`);
		need(found.length === Number(mandatory));
		if (!mandatory) return void 0;
		const record = required(found[0]);
		let argv = list(record.argv);
		if (row(request.execution ?? {}).progressTimeoutMs !== void 0) {
			need(canonical(argv.slice(1, 4)) === canonical([
				"-progress",
				"pipe:2",
				"-nostats"
			]));
			argv = [argv[0], ...argv.slice(4)];
		}
		need(record.exitCode === 0 && record.timedOut === false && argv[0] === ffmpeg);
		if (!argv.every((value) => typeof value === "string" && !value.includes("\0"))) fail$1();
		return argv;
	}
	const values = (argv, flag) => argv.flatMap((value, index) => value === flag ? [required(argv[index + 1])] : []);
	const one = (argv, flag, expected) => {
		need(canonical(values(argv, flag)) === canonical([expected]));
	};
	const outputEncoding = row(data.settings).outputEncoding === void 0 ? void 0 : row(row(data.settings).outputEncoding);
	const videoCodec = outputEncoding?.codec ?? "h264", depth = outputEncoding?.bitDepth ?? 8, copy = verifySourceCopy(data, request);
	need(copy ? encoding.encoder === "copy" : videoCodec === "hevc" ? encoding.encoder === "hevc_videotoolbox" : encoding.encoder === "h264_videotoolbox" || encoding.encoder === "libopenh264");
	const encoder = encoding.encoder;
	need(typeof encoder === "string");
	const videoIndex = copy ? int(copy.videoStreamIndex) : void 0;
	const final = stage(copy ? "final-copy" : `final-encode-${encoder}`, true);
	need(records.filter((item) => typeof item.stage === "string" && item.stage.startsWith("editing-final-encode-") && item.exitCode === 0).length === (copy ? 0 : 1));
	one(final, "-filter_complex_script", row(row(data.singleFinal).graph).path);
	need(![
		"-filter_complex",
		"-af",
		"-filter:a",
		"-an",
		"-vn"
	].some((flag) => final.includes(flag)));
	need(canonical(values(final, "-map")) === canonical([copy ? `2:${videoIndex}` : "[vout]", "[aout]"]));
	one(final, "-c:a", spec.codec);
	one(final, "-ar", String(spec.rate));
	if (spec.pcm) {
		one(final, "-ac", String(spec.channels));
		need(values(final, "-b:a").length === 0 && String(encoding.outputPath).endsWith(".mov"));
	} else one(final, "-b:a", "192k");
	one(final, "-c:v", encoding.encoder);
	if (outputEncoding && !copy) {
		one(final, "-profile:v", videoCodec === "hevc" ? depth === 10 ? "main10" : "main" : "high");
		one(final, "-pix_fmt", depth === 10 ? "yuv420p10le" : "yuv420p");
		if (videoCodec === "hevc") one(final, "-tag:v", "hvc1");
		if (outputEncoding.maxFileBytes !== void 0) {
			need(outputEncoding.videoBitrateBps === void 0);
			const maximum = int(outputEncoding.maxFileBytes, 1), duration = finite(row(list(data.segments).at(-1)).outputEndSeconds, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER);
			const audioBps = spec.pcm ? spec.rate * required(spec.channels) * spec.width * 8 : 192e3;
			const bps = Math.min(2e8, Math.floor((maximum - 16384) * 8 * .9 / duration - audioBps));
			need(bps >= 1e5);
			const budget = exact$1(encoding.fileSizeBudget, [
				"policy",
				"maxFileBytes",
				"durationSeconds",
				"containerReserveBytes",
				"headroomFraction",
				"audioBitrateBps",
				"videoBitrateBps",
				"actualFileBytes"
			]);
			need(budget.policy === "MAX_BYTES_SINGLE_FINAL_ENCODE" && budget.maxFileBytes === maximum && budget.durationSeconds === duration && budget.containerReserveBytes === 16384 && budget.headroomFraction === .1 && budget.audioBitrateBps === audioBps && budget.videoBitrateBps === bps);
			const artifact = row(list(data.artifacts).find((x) => row(x).role === "final-video"));
			need(int(budget.actualFileBytes, 1, maximum) === int(artifact.bytes, 1, maximum));
			one(final, "-b:v", String(bps));
			one(final, "-maxrate", String(Math.round(bps * 4 / 3)));
			one(final, "-bufsize", String(bps * 2));
		} else need(encoding.fileSizeBudget === void 0);
		if (outputEncoding.videoBitrateBps !== void 0) {
			const bps = int(outputEncoding.videoBitrateBps, 1e5, 2e8);
			one(final, "-b:v", String(bps));
			one(final, "-maxrate", String(Math.round(bps * 4 / 3)));
			one(final, "-bufsize", String(bps * 2));
		}
	}
	need(final.at(-1) === encoding.outputPath);
	const finalInputs = values(final, "-i"), inputCount = copy || music.mode === "selected" ? 3 : 2;
	const subtitleInput = data.integratedSubtitle && list(row(data.integratedSubtitle).cues).length > 0 ? 1 : 0;
	need(finalInputs.length === inputCount + subtitleInput && finalInputs[0] === row(request.source).path && finalInputs.every((path) => typeof path === "string" && path.startsWith("/")));
	if (copy) {
		need(graph.length === mixLength + 1 && finalInputs[2] === row(copy.originalSource).path);
		need(values(final, "-ss").length === 1 && Number(values(final, "-ss")[0]) === copy.startSeconds && values(final, "-t").length === 1 && Number(values(final, "-t")[0]) === row(data.after).durationSeconds);
		one(final, "-avoid_negative_ts", "disabled");
		one(final, "-movflags", "+faststart");
		need(canonical(final) === canonical([
			ffmpeg,
			"-hide_banner",
			"-nostdin",
			"-v",
			"error",
			"-n",
			"-filter_complex_threads",
			"1",
			"-i",
			row(request.source).path,
			"-i",
			required(pcmInput).path,
			"-ss",
			values(final, "-ss")[0],
			"-i",
			row(copy.originalSource).path,
			"-filter_complex_script",
			row(row(data.singleFinal).graph).path,
			"-map",
			`2:${videoIndex}`,
			"-map",
			"[aout]",
			"-c:v",
			"copy",
			"-c:a",
			spec.codec,
			"-ar",
			String(spec.rate),
			"-ac",
			String(spec.channels),
			"-t",
			values(final, "-t")[0],
			"-avoid_negative_ts",
			"disabled",
			"-movflags",
			"+faststart",
			encoding.outputPath
		]));
		need(![
			"-r",
			"-fps_mode",
			"-frames:v",
			"-pix_fmt",
			"-profile:v",
			"-b:v",
			"-bsf:v"
		].some((flag) => final.includes(flag)));
		const ffprobe = row(row(data.runtime).ffprobe).path;
		for (const [name, path] of [
			["copy-original-probe", row(copy.originalSource).path],
			["copy-original-clock", row(copy.originalSource).path],
			["copy-original-packets", row(copy.originalSource).path],
			["copy-output-packets", encoding.outputPath]
		]) {
			const matches = records.filter((item) => item.stage === "editing-" + name);
			need(matches.length === 1);
			const item = required(matches[0]), args = list(item.argv);
			need(item.exitCode === 0 && item.timedOut === false && args[0] === ffprobe && args.at(-1) === path);
			if (name.endsWith("packets")) need(args.includes("-show_packets") && args.includes("-show_data_hash") && args.includes("sha256"));
		}
		for (const [name, path, map] of [[
			"copy-original-pixels",
			row(copy.originalSource).path,
			`0:${videoIndex}`
		], [
			"copy-output-pixels",
			encoding.outputPath,
			"0:v:0"
		]]) {
			const args = stage(name, true);
			one(args, "-i", path);
			one(args, "-map", map);
			one(args, "-pix_fmt", row(copy.originalPixels).pixelFormat);
			one(args, "-f", "rawvideo");
			one(args, "-fps_mode", "passthrough");
			need(args.at(-1) === "-" && args.includes("-xerror"));
			if (name === "copy-original-pixels") one(args, "-vf", `trim=start_frame=${int(copy.sourceStartFrame)}:end_frame=${int(copy.sourceEndFrame)},setpts=PTS-STARTPTS`);
			else need(values(args, "-vf").length === 0);
		}
	}
	const speedCommand = stage("speed-audio", stretched);
	if (stretched) {
		const stretch = row(audio.timeStretch), input = row(spec.pcm ? stretch.inputSource : stretch.inputWav), flush = row(stretch.flushWav), output = row(stretch.outputWav);
		need(finalInputs[1] === output.path);
		one(final, "-frames:v", String(row(row(data.qc).technical).frameCount));
		one(final, "-r", row(row(data.qc).technical).frameRate);
		one(final, "-fps_mode", "cfr");
		const [n, d = "1"] = String(row(row(data.qc).technical).frameRate).split("/");
		const visual = graph.filter((line) => line.startsWith("[vcut]"));
		const framePts = `N*${d}/${n}/TB`;
		need(visual.length === 1 && [`ceil(${framePts})`, framePts].some((pts) => visual[0]?.startsWith(`[vcut]setpts=${pts},`)));
		const native = stage("native-audio", true);
		one(native, "-i", row(request.source).path);
		one(native, "-c:a", "pcm_s16le");
		const expectedInput = spec.pcm ? required(pcmInput).path : audio.sourceTailPadding === null ? native.at(-1) : String(native.at(-1)).replace(/source-audio\.wav$/u, "source-audio-completed.wav");
		need(input.path === expectedInput);
		if (spec.pcm) need(input.sha256 === required(pcmInput).sha256);
		else if (audio.sourceTailPadding !== null) need(input.sha256 === row(audio.sourceTailPadding).completedWavSha256);
		need(canonical(speedCommand) === canonical([
			ffmpeg,
			"-hide_banner",
			"-nostdin",
			"-v",
			"error",
			"-n",
			"-filter_complex_threads",
			"1",
			"-i",
			input.path,
			"-i",
			flush.path,
			"-filter_complex",
			stretch.filter,
			"-map",
			"[speed]",
			"-vn",
			"-ar",
			String(audio.sampleRate),
			"-ac",
			String(audio.channels),
			"-c:a",
			spec.pcm ? spec.codec : "pcm_s16le",
			output.path
		]));
	}
	if (spec.pcm) {
		if (!stretched) need(finalInputs[1] === required(pcmInput).path);
		const completionCommand = stage("native-source-audio", audio.sourceTailPadding !== null);
		if (completionCommand) {
			const completion = row(row(audio.sourceTailPadding).nativeCompletion), native = stage("native-audio", true), base = String(native.at(-1));
			need(base.endsWith("/source-audio.wav") && row(completion.inputWav).path === base.replace(/source-audio\.wav$/u, "source-audio-native.wav") && required(pcmInput).path === base.replace(/source-audio\.wav$/u, "source-audio-native-completed.wav"));
			need(canonical(completionCommand) === canonical([
				ffmpeg,
				"-hide_banner",
				"-nostdin",
				"-v",
				"error",
				"-n",
				"-i",
				row(request.source).path,
				"-map",
				"0:a:0",
				"-vn",
				"-c:a",
				spec.codec,
				row(completion.inputWav).path
			]));
		}
		const musicCommand = stage("selected-music-native", music.mode === "selected");
		if (musicCommand) {
			one(musicCommand, "-i", row(audio.music).path);
			one(musicCommand, "-c:a", spec.codec);
			one(musicCommand, "-ar", String(spec.rate));
			one(musicCommand, "-ac", String(spec.channels));
			need(musicCommand.at(-1) === finalInputs[2]);
		}
		if (stretched) {
			const analysis = stage("speed-analysis", true), stretch = row(audio.timeStretch);
			one(analysis, "-i", row(stretch.outputWav).path);
			one(analysis, "-c:a", "pcm_s16le");
			need(analysis.at(-1) === row(stretch.analysisWav).path);
		}
	}
	const previewCodec = copy ? row(copy.originalVideo).codec_name : videoCodec, hevc = previewCodec === "hevc";
	if (outputEncoding) need(row(row(data.qc).technical).videoCodec === previewCodec);
	const preview = stage("after-browser-preview", true), previews = list(data.artifacts).map(row);
	const afters = previews.filter((item) => item.role === "after-editing-video"), befores = previews.filter((item) => item.role === "before-editing-video");
	need(afters.length === 1 && befores.length === 1);
	const after = required(afters[0]), before = required(befores[0]), finalVideo = row(row(data.singleFinal).video);
	need(after.parentSha256 === finalVideo.sha256 && before.parentSha256 === row(request.source).sha256);
	function previewPath(item) {
		const path = item.path;
		need(typeof path === "string" && !path.startsWith("/") && !path.split("/").some((part) => !part || part === "." || part === ".."));
		need(typeof request.outputRoot === "string");
		return request.outputRoot + "/" + path;
	}
	const color = row(row(data.color).output), colorFlags = [];
	if (hevc) {
		for (const [key, flag] of [
			["color_primaries", "-color_primaries"],
			["color_transfer", "-color_trc"],
			["color_space", "-colorspace"],
			["color_range", "-color_range"]
		]) {
			const value = color[key];
			if (![
				"unknown",
				"unspecified",
				null
			].includes(value)) {
				need(typeof value === "string");
				colorFlags.push(flag, value);
			}
		}
		if (color.color_range === "tv" && [
			"color_primaries",
			"color_transfer",
			"color_space"
		].every((key) => [
			"unknown",
			"unspecified",
			null
		].includes(color[key]))) colorFlags.push("-bsf:v", "h264_metadata=colour_primaries=2:transfer_characteristics=2:matrix_coefficients=2:video_full_range_flag=0");
	}
	need(canonical(preview) === canonical([
		ffmpeg,
		"-hide_banner",
		"-nostdin",
		"-v",
		"error",
		"-n",
		"-i",
		encoding.outputPath,
		"-map",
		"0:v:0",
		"-map",
		"0:a:0",
		...hevc ? [
			"-c:v",
			"libopenh264",
			"-profile:v",
			"high",
			"-pix_fmt",
			"yuv420p",
			"-b:v",
			"8M",
			...colorFlags
		] : ["-c:v", "copy"],
		...spec.pcm ? [
			"-c:a",
			"aac",
			"-ar",
			"48000",
			"-b:a",
			"192k"
		] : ["-c:a", "copy"],
		"-movflags",
		"+faststart",
		previewPath(after)
	]));
	for (const [name, item] of [["before", before], ["after", after]]) need(canonical(stage(name + "-preview-full-decode", true)) === canonical([
		ffmpeg,
		"-hide_banner",
		"-nostdin",
		"-v",
		"error",
		"-xerror",
		"-err_detect",
		"explode",
		"-i",
		previewPath(item),
		"-map",
		"0:v:0",
		"-map",
		"0:a:0",
		"-f",
		"null",
		"-"
	]));
	const inputs = finalInputs.slice(0, inputCount).flatMap((path) => ["-i", path]);
	const base = [
		ffmpeg,
		"-hide_banner",
		"-nostdin",
		"-v",
		"info",
		...inputs
	];
	const inline = (argv) => {
		const text = values(argv, "-filter_complex");
		need(text.length === 1);
		return required(text[0]);
	};
	const sameMix = (text, suffix) => {
		const segments = parts(text), last = required(segments.at(-1));
		need(canonical(segments.slice(0, -1)) === canonical(mix) && last.startsWith("[mixed]") && last.endsWith(suffix));
		return last.slice(7, -suffix.length);
	};
	if (row(row(data.qc).technical).loudnessMeasurementStatus === "NOT_REQUESTED") {
		need(targets.enabled === false);
		stage("final-loudness-measure", false);
	}
	const measure = stage("loudness-measure", targets.enabled === true);
	const initial = stage("loudness-apply-measure", Object.hasOwn(loudness, "dynamicCalibration"));
	const probe = stage("loudness-codec-probe", normalized), codecMeasure = stage("loudness-codec-measure", normalized);
	const codec = normalized ? row(loudness.codecPeakCalibration) : void 0;
	const headroom = stage("loudness-headroom-apply-measure", codec?.ceilingAdjusted === true);
	const analysis = (argv) => {
		const text = inline(argv);
		need(canonical(argv) === canonical([
			...base,
			"-filter_complex",
			text,
			"-map",
			"[measure]",
			"-vn",
			"-f",
			"null",
			"-"
		]));
		return sameMix(text, "[measure]");
	};
	const userOptions = (text) => {
		const fields = text.split(":");
		need(fields.length === 4 && fields[3] === "print_format=json");
		for (const [index, prefix, target] of [
			[
				0,
				"loudnorm=I=",
				targets.integratedLufs
			],
			[
				1,
				"TP=",
				targets.truePeakDbtp
			],
			[
				2,
				"LRA=",
				targets.lra
			]
		]) {
			const field = required(fields[index]);
			need(field.startsWith(prefix) && measurement(field.slice(prefix.length)) === target);
		}
	};
	if (measure) userOptions(analysis(measure));
	if (!normalized) return;
	need(probe && codecMeasure && codec);
	const measured = row(loudness.measured), finalFields = apply.split(":");
	const firstOffset = measurement(measured.target_offset);
	const calibration = loudness.dynamicCalibration ? row(loudness.dynamicCalibration) : void 0;
	const initialOffset = calibration ? calibration.appliedOffsetDb : firstOffset;
	const matchesApply = (text, tp, fixedTP, offset, fixedOffset) => {
		const fields = text.split(":"), peak = required(fields[1]), adjustment = required(fields[7]);
		need(fields.length === finalFields.length && fields.every((value, index) => index === 1 || index === 7 || value === finalFields[index]) && peak.startsWith("TP=") && adjustment.startsWith("offset="));
		const peakText = peak.slice(3), offsetText = adjustment.slice(7);
		need(fixedTP ? sixDecimals(peakText, tp) : measurement(peakText) === tp);
		need(fixedOffset ? sixDecimals(offsetText, offset) : offsetText === measured.target_offset);
	};
	if (initial) matchesApply(analysis(initial), targets.truePeakDbtp, false, firstOffset, false);
	const probeGraph = inline(probe);
	need(canonical(probe) === canonical([
		ffmpeg,
		"-hide_banner",
		"-nostdin",
		"-v",
		"info",
		"-n",
		"-filter_complex_threads",
		"1",
		...inputs,
		"-filter_complex",
		probeGraph,
		"-map",
		"[codecprobe]",
		"-vn",
		"-c:a",
		spec.codec,
		"-ar",
		String(spec.rate),
		...spec.pcm ? ["-ac", String(spec.channels)] : ["-b:a", "192k"],
		"-f",
		spec.pcm ? "mov" : "mp4",
		codec.probePath
	]));
	matchesApply(sameMix(probeGraph, `,aresample=${spec.rate},asetpts=N/SR/TB[codecprobe]`), targets.truePeakDbtp, false, initialOffset, calibration?.offsetCorrected === true);
	const options = values(codecMeasure, "-af");
	need(options.length === 1);
	userOptions(required(options[0]));
	need(canonical(codecMeasure) === canonical([
		ffmpeg,
		"-hide_banner",
		"-nostdin",
		"-v",
		"info",
		"-i",
		codec.probePath,
		"-map",
		"0:a:0",
		"-af",
		options[0],
		"-f",
		"null",
		"-"
	]));
	if (headroom) matchesApply(analysis(headroom), codec.internalTruePeakDbtp, true, initialOffset, true);
}
function editingSelectionFrames(value, fps, first, last) {
	if (value === void 0) return [[first, last]];
	const selection = exact$1(value, Object.hasOwn(row(value), "frameRanges") ? [
		"frameRanges",
		"mode",
		"ranges"
	] : ["mode", "ranges"]);
	need(selection.mode === "keep" || selection.mode === "remove" || selection.mode === "keep-words");
	if (selection.frameRanges !== void 0) {
		const sealed = list(selection.frameRanges), inherited = [];
		need(sealed.length > 0 && sealed.length <= 1e4);
		for (const pair of sealed) {
			need(Array.isArray(pair) && pair.length === 2);
			const left = int(pair[0]), right = int(pair[1]), previous = inherited.at(-1);
			need(left >= first && right <= last && left < right && (previous === void 0 || left > previous[1]));
			inherited.push([left, right]);
		}
		return inherited;
	}
	const ranges = list(selection.ranges);
	need(ranges.length > 0 && ranges.length <= 1e4);
	let previous = first / fps;
	let selected = [];
	for (const value of ranges) {
		const range = exact$1(value, ["startSeconds", "endSeconds"]), a = finite(range.startSeconds, previous, last / fps), b = finite(range.endSeconds, a, last / fps);
		need(b > a);
		previous = b;
		const left = Math.max(first, selection.mode === "keep" ? Math.ceil(a * fps - 1e-8) : Math.floor(a * fps + 1e-8));
		const right = Math.min(last, selection.mode === "keep" ? Math.floor(b * fps + 1e-8) : Math.ceil(b * fps - 1e-8));
		need(left < right);
		const prior = selected.at(-1);
		if (prior && left <= prior[1]) prior[1] = Math.max(prior[1], right);
		else selected.push([left, right]);
	}
	if (selection.mode === "remove") {
		const kept = [];
		let end = first;
		for (const [from, to] of selected) {
			if (from > end) kept.push([end, from]);
			end = to;
		}
		if (last > end) kept.push([end, last]);
		selected = kept;
	}
	need(selected.length > 0);
	return selected;
}
function verifyAudioTailClock(dataValue, requestValue, boundAnalysisSamples) {
	const data = row(dataValue), request = row(requestValue), snapshot = row(request.snapshot);
	if (request.pauseAsr !== void 0) need(row(row(data.autoEditor).wordBinding).samples === int(boundAnalysisSamples, 1, 19200001));
	const policy = audioTailClockPolicy(snapshot.rendererIdentity);
	if (row(data.settings).outputEncoding !== void 0) {
		const output = row(row(data.settings).outputEncoding), technical = row(row(data.qc).technical), encoding = row(data.encoding);
		const copy = verifySourceCopy(data, request);
		if (!copy) {
			need((output.codec === "h264" || output.codec === "hevc") && (output.bitDepth === void 0 || output.bitDepth === 8 || output.bitDepth === 10) && !(output.codec === "h264" && output.bitDepth === 10));
			need(technical.videoCodec === output.codec && technical.pixelFormat === (output.bitDepth === 10 ? "yuv420p10le" : "yuv420p") && technical.videoProfile === (output.codec === "h264" ? "High" : output.bitDepth === 10 ? "Main 10" : "Main"));
			need(output.codec === "hevc" ? encoding.encoder === "hevc_videotoolbox" : encoding.encoder === "h264_videotoolbox" || encoding.encoder === "libopenh264");
		}
		const color = row(data.color), inputColor = row(color.input), outputColor = row(color.output);
		const parameters = row(row(row(snapshot.ingest).normalization).parameters), tags = row(parameters.colorTags);
		const expectedColor = {
			color_primaries: tags.primaries ?? "unknown",
			color_transfer: tags.transfer ?? "unknown",
			color_space: tags.matrix ?? "unknown",
			color_range: tags.range ?? "unknown"
		};
		need(canonical(inputColor) === canonical(expectedColor) && color.inputPixelFormat === parameters.pixelFormat);
		const limitedDefault = output.codec === "hevc" && [
			"unknown",
			"unspecified",
			null
		].includes(inputColor.color_range);
		if (limitedDefault) need(["yuv420p", "yuv420p10le"].includes(String(parameters.pixelFormat)));
		if (!copy) {
			need(color.rangePolicy === (limitedDefault ? "HEVC_LIMITED_RANGE_DEFAULT" : "PRESERVE"));
			need(canonical(outputColor) === canonical(limitedDefault ? {
				...expectedColor,
				color_range: "tv"
			} : expectedColor));
		}
	}
	verifyNormalization(data, policy, request);
	const audio = row(data.audio), comparison = row(data.comparison), technical = row(row(data.qc).technical);
	const rate = int(audio.sampleRate, 8e3, 192e3), channels = int(audio.channels, 1, 8);
	const spec = editingOutputAudio(request);
	need(row(row(data.settings).outputEncoding ?? {}).audioCodec === row(row(request.editing ?? {}).outputEncoding ?? {}).audioCodec);
	need(audio.sampleCutRounding === "nearest native sample ties to even" && audio.encoding === spec.label);
	if (spec.pcm) need(rate === spec.rate && channels === spec.channels && technical.audioCodec === spec.codec && technical.audioSampleRate === spec.rate && row(data.encoding).audio === spec.label);
	const rateText = comparison.frameRate;
	if (typeof rateText !== "string" || rateText.length > 64 || !/^[1-9]\d*(?:\/[1-9]\d*)?$/u.test(rateText)) fail$1();
	const [n, d = "1"] = rateText.split("/"), numerator = BigInt(required(n)), denominator = BigInt(d);
	need(numerator >= denominator && numerator <= 120n * denominator);
	const fps = Number(numerator) / Number(denominator);
	finite(fps, 1, 120);
	const speed = finite(row(data.settings).speed ?? 1, .25, 4), outputText = technical.frameRate;
	need(speed === (row(request.editing ?? {}).speed ?? 1));
	if (typeof outputText !== "string" || outputText.length > 64 || !/^[1-9]\d*(?:\/[1-9]\d*)?$/u.test(outputText)) fail$1();
	const [on, od = "1"] = outputText.split("/"), outputN = BigInt(required(on)), outputD = BigInt(od), [speedN, speedD] = decimal(speed);
	need(outputN * denominator * speedD === numerator * outputD * speedN);
	const outputFps = Number(outputN) / Number(outputD);
	const at = (frame) => int(Number(roundEven(BigInt(frame) * BigInt(rate) * denominator, numerator)));
	const segments = list(data.segments).map(row), mapping = list(audio.sampleMapping).map(row);
	if (row(data.settings).selection !== void 0) {
		const frames = int(row(row(row(row(snapshot.ingest).normalization).receipt).workingClockEvidence).frameCount, 1, Number.MAX_SAFE_INTEGER);
		const clip = request.clip === void 0 ? void 0 : row(request.clip);
		const first = clip ? Math.ceil(finite(clip.startSeconds, 0, frames / fps) * fps - 1e-8) : 0, last = clip ? Math.floor(finite(clip.endSeconds, first / fps, frames / fps) * fps + 1e-8) : frames;
		const kept = editingSelectionFrames(row(data.settings).selection, fps, first, last);
		const spans = [...segments.map((s) => [int(s.sourceStartFrame), int(s.sourceEndFrame)]), ...list(data.cuts).map((value) => {
			const c = row(value);
			return [Math.round(finite(c.sourceStartSeconds, 0, frames / fps) * fps), Math.round(finite(c.sourceEndSeconds, 0, frames / fps) * fps)];
		})].sort(([left], [right]) => left - right);
		let index = 0;
		for (const [from, to] of kept) {
			let end = from;
			let span = spans[index];
			while (span && span[0] < to) {
				need(span[0] === end && span[1] > span[0] && span[1] <= to);
				end = span[1];
				span = spans[++index];
			}
			need(end === to);
		}
		need(index === spans.length);
		if (row(data.settings).pause === "preserve") need(list(data.cuts).length === 0);
	}
	need(segments.length > 0 && segments.length <= Number.MAX_SAFE_INTEGER && mapping.length === segments.length);
	let sourceFrame = 0, outputFrame = 0, outputSample = 0;
	const ranges = [];
	for (const [index, segment] of segments.entries()) {
		const a = int(segment.sourceStartFrame, 0, Number.MAX_SAFE_INTEGER), b = int(segment.sourceEndFrame, 0, Number.MAX_SAFE_INTEGER);
		const c = int(segment.outputStartFrame, 0, Number.MAX_SAFE_INTEGER), e = int(segment.outputEndFrame, 0, Number.MAX_SAFE_INTEGER);
		need(a >= sourceFrame && a < b && c === outputFrame && e - c === b - a);
		for (const [key, frame] of [
			["sourceStartSeconds", a],
			["sourceEndSeconds", b],
			["outputStartSeconds", c],
			["outputEndSeconds", e]
		]) need(Math.abs(finite(segment[key], 0, Number.MAX_SAFE_INTEGER) - frame / (key.startsWith("output") ? outputFps : fps)) <= 1e-8);
		const start = at(a), end = at(b), next = outputSample + end - start, item = required(mapping[index]);
		need(start < end && item.sourceStartSample === start && item.sourceEndSample === end && item.outputStartSample === outputSample && item.outputEndSample === next && item.expectedOutputStartSample === at(c) && item.expectedOutputEndSample === at(e));
		selectionAudioGraph(item, row(request.editing ?? {}).selection, rate, "0:a:0", `s${index}`);
		const startNumerator = BigInt(outputSample) * numerator - BigInt(c) * denominator * BigInt(rate);
		const endNumerator = BigInt(next) * numerator - BigInt(e) * denominator * BigInt(rate);
		const abs = (v) => v < 0n ? -v : v;
		need(abs(startNumerator) <= BigInt(rate) * denominator && abs(endNumerator) <= BigInt(rate) * denominator);
		need(Math.abs(finite(item.startDriftSeconds, -1 / fps, 1 / fps) - (outputSample / rate - c / fps)) <= 1e-8 && Math.abs(finite(item.endDriftSeconds, -1 / fps, 1 / fps) - (next / rate - e / fps)) <= 1e-8);
		ranges.push({
			start,
			end,
			sourceEnd: b
		});
		sourceFrame = b;
		outputFrame = e;
		outputSample = next;
	}
	const drift = BigInt(outputSample) * numerator - BigInt(outputFrame) * denominator * BigInt(rate);
	need((drift < 0n ? -drift : drift) * 50n <= BigInt(rate) * numerator);
	need((drift < 0n ? -drift : drift) * 50n * speedD <= BigInt(rate) * numerator * speedN);
	need(technical.frameCount === outputFrame && Math.abs(finite(row(data.after).durationSeconds, .001, Number.MAX_SAFE_INTEGER) - outputFrame / outputFps) <= .0201);
	if (speed === 1) need(audio.timeStretch === void 0);
	else {
		need(policy === "codec-peak-v1");
		const stretch = exact$1(audio.timeStretch, [
			"policy",
			"speed",
			"factors",
			"sourceSampleFrames",
			"outputSampleFrames",
			"flushSampleFrames",
			...spec.pcm ? [
				"inputSource",
				"pcmCodec",
				"analysisWav"
			] : ["inputWav"],
			"flushWav",
			"outputWav",
			"filter",
			"backgroundMusic"
		]);
		need(stretch.policy === "ATEMPO_FLUSH_THEN_EXACT_SAMPLES" && stretch.speed === speed && stretch.backgroundMusic === "ORIGINAL_SPEED" && stretch.sourceSampleFrames === outputSample && stretch.flushSampleFrames === Number(roundEven(BigInt(rate), 2n)));
		const expectedSamples = Number(roundEven(BigInt(outputFrame) * BigInt(rate) * outputD, outputN));
		need(int(stretch.outputSampleFrames, 1) === expectedSamples);
		for (const key of [
			...spec.pcm ? ["inputSource", "analysisWav"] : ["inputWav"],
			"flushWav",
			"outputWav"
		]) {
			const ref = exact$1(stretch[key], ["path", "sha256"]);
			need(typeof ref.path === "string" && ref.path.startsWith("/") && !ref.path.includes("\0"));
			hash(ref.sha256);
		}
		if (spec.pcm) {
			const input = sourcePcmInput(audio, request, spec.codec);
			need(stretch.pcmCodec === spec.codec && row(stretch.inputSource).path === input.path && row(stretch.inputSource).sha256 === input.sha256);
		}
		const factors = [];
		let remaining = speed;
		while (remaining < .5) {
			factors.push(.5);
			remaining /= .5;
		}
		while (remaining > 2) {
			factors.push(2);
			remaining /= 2;
		}
		factors.push(remaining);
		need(canonical(stretch.factors) === canonical(factors));
		const text = stretch.filter;
		need(typeof text === "string");
		const prefix = mapping.flatMap((item, i) => selectionAudioGraph(item, row(request.editing ?? {}).selection, rate, "0:a:0", `s${i}`));
		prefix.push(mapping.map((_, i) => `[s${i}]`).join("") + `[1:a:0]concat=n=${mapping.length + 1}:v=0:a=1[flush]`);
		const parts = text.split(";");
		need(parts.length === prefix.length + 1 && canonical(parts.slice(0, -1)) === canonical(prefix));
		const tail = required(parts.at(-1)), suffix = `,atrim=end_sample=${expectedSamples},asetpts=N/SR/TB[speed]`;
		need(tail.startsWith("[flush]") && tail.endsWith(suffix));
		const tempo = tail.slice(7, -suffix.length).split(",");
		need(tempo.length === factors.length);
		tempo.forEach((part, i) => {
			need(part.startsWith("atempo="));
			need(Math.abs(measurement(part.slice(7)) - required(factors[i])) <= Number.EPSILON * 8);
		});
	}
	const fields = [
		"sampleAdjustment",
		"sourceTailPadding",
		"outputSampleClock"
	];
	if (policy === "legacy") {
		need(fields.every((key) => !Object.hasOwn(audio, key)));
		if (snapshot.ingest === void 0) return fps;
	} else {
		need(fields.every((key) => Object.hasOwn(audio, key)));
		const clock = exact$1(audio.outputSampleClock, [
			"policy",
			"sampleRate",
			"originSamples"
		]);
		need(clock.policy === "POST_NORMALIZATION_SAMPLE_COUNT" && int(clock.sampleRate, 8e3, 192e3) === spec.rate && int(clock.originSamples, 0, 0) === 0);
		need(audio.sampleAdjustment === "NONE" || audio.sampleAdjustment === "SOURCE_EOF_SILENCE");
	}
	const ingest = row(snapshot.ingest), normalization = row(ingest.normalization), receipt = row(normalization.receipt);
	need(ingest.schemaVersion === 1 && receipt.schemaVersion === 1 && [
		"none",
		"vfr-cfr",
		"hdr-sdr-cfr",
		"timeline-cfr"
	].includes(String(normalization.mode)) && receipt.mode === normalization.mode && hash(receipt.sourceSha256) === hash(row(ingest.originalSource).sha256));
	const clock = row(ingest.clock), working = row(receipt.workingClock), evidence = row(receipt.workingClockEvidence);
	const pcm = row(receipt.audioEvidence), parameters = row(row(ingest.normalization).parameters), frameRate = row(clock.frameRate);
	const pcmCodec = parameters.nativePcmCodec ?? "pcm_s16le";
	need(typeof pcmCodec === "string" && [
		"pcm_s16le",
		"pcm_s24le",
		"pcm_s32le",
		"pcm_f32le"
	].includes(pcmCodec) && pcm.pcmCodec === parameters.nativePcmCodec);
	need(parameters.nativePcmCodec !== "pcm_s16le" && (![
		"pcm_s16le",
		"pcm_s24le",
		"pcm_s32le",
		"pcm_f32le"
	].includes(String(parameters.audioCodec)) || pcmCodec === parameters.audioCodec));
	const sampleWidth = pcmCodec === "pcm_s16le" ? 2 : pcmCodec === "pcm_s24le" ? 3 : 4;
	const absent = parameters.audioStreamIndex === null;
	if (absent) need(normalization.mode === "timeline-cfr" && parameters.audioPolicy === "synthesized-silence" && parameters.audioCodec === null && pcm.sourceAbsent === true && pcm.sourcePcmSha256 === null && pcm.sourceSampleFrames === 0 && rate === 48e3 && channels === 1);
	else need(pcm.sourceAbsent === void 0);
	sameSource(request.source, ingest.workingSource);
	sameSource(data.source, request.source);
	sameSource(row(data.singleFinal).source, request.source);
	const sourceFrames = int(clock.frameCount, 1, Number.MAX_SAFE_INTEGER), original = int(pcm.sampleFrames, 1);
	const clockN = int(frameRate.numerator, 1), clockD = int(frameRate.denominator, 1);
	need(BigInt(clockN) * denominator === numerator * BigInt(clockD) && sourceFrames / fps <= Number.MAX_SAFE_INTEGER && evidence.frameCount === sourceFrames && clock.nativeAudioRate === rate && working.nativeAudioRate === rate && working.analysisSampleRate === 16e3 && clock.analysisSampleRate === 16e3 && clock.videoOriginSeconds === 0 && clock.audioOriginSamples === 0 && working.videoOriginSeconds === 0 && working.audioOriginSamples === 0 && clock.videoStreamIndex === working.videoStreamIndex && clock.audioStreamIndex === working.audioStreamIndex && int(clock.videoStreamIndex, 0, 1023) !== int(clock.audioStreamIndex, 0, 1023) && hash(clock.id) === hash(receipt.clockId));
	const workingRate = row(working.frameRate), parameterRate = row(parameters.targetFrameRate);
	need(workingRate.numerator === clockN && workingRate.denominator === clockD && parameterRate.numerator === clockN && parameterRate.denominator === clockD);
	need(pcm.nativeAudioRate === rate && pcm.nativeAudioChannels === channels && parameters.nativeAudioRate === rate && parameters.nativeAudioChannels === channels && pcm.copyVerified === (normalization.mode !== "timeline-cfr") && (normalization.mode === "timeline-cfr" ? pcm.paddingVerified === true && pcm.originalSamplesPreserved === true && (absent || hash(pcm.sourcePcmSha256).length === 64) && hash(pcm.expectedPaddedPcmSha256) === hash(pcm.workingPcmSha256) : hash(pcm.sourcePcmSha256) === hash(pcm.workingPcmSha256)) && BigInt(original) * BigInt(channels) * BigInt(sampleWidth) === BigInt(int(pcm.decodedBytes, 1, 4294901760)) && hash(receipt.workingSha256) === hash(row(ingest.workingSource).sha256));
	if (normalization.mode === "timeline-cfr") {
		const timeline = row(parameters.timeline);
		need(parameters.audioPolicy === (absent ? "synthesized-silence" : sampleWidth === 2 ? "pcm16-common-timeline" : "pcm-source-common-timeline") && parameters.container === "mov" && timeline.policy === (absent ? "VIDEO_TIMELINE_SYNTHETIC_SILENCE" : "COMMON_TIMELINE_NATIVE_PCM_PRESERVED") && int(timeline.workingFrames, 1, Number.MAX_SAFE_INTEGER) === sourceFrames && int(timeline.workingSampleFrames, 1) === original && int(timeline.sourceSampleFrames, absent ? 0 : 1) === int(pcm.sourceSampleFrames, absent ? 0 : 1) && int(timeline.audioPrefixSamples) + int(pcm.sourceSampleFrames, absent ? 0 : 1) + int(timeline.audioSuffixSamples) === original);
	}
	need(ranges.every((range) => range.sourceEnd <= sourceFrames));
	if (policy === "legacy" || audio.sampleAdjustment === "NONE") {
		if (policy !== "legacy") need(audio.sourceTailPadding === null);
		need(ranges.every((range) => range.start >= 0 && range.start < range.end && range.end <= original));
		return fps;
	}
	const padding = exact$1(audio.sourceTailPadding, [
		"policy",
		"sourceFrames",
		"frameRate",
		"sampleRate",
		"channels",
		"declaredAudioDurationSeconds",
		"analysisSamples",
		"sourceTailGapSeconds",
		"originalNativePcmSha256",
		"originalSamplesPerChannel",
		"declaredSamplesPerChannel",
		"paddedSamplesPerChannel",
		"completedSamplesPerChannel",
		"paddingSeconds",
		"maxPaddingSeconds",
		"originalSamplesPreserved",
		"placement",
		"sourceSha256",
		"originalWavSha256",
		"completedWavSha256",
		...spec.pcm ? ["nativeCompletion"] : []
	]);
	if (spec.pcm) sourcePcmInput(audio, request, spec.codec);
	need(padding.policy === "DECLARED_SOURCE_EOF_SILENCE_NO_RETIME" && padding.placement === "SOURCE_EOF_ONLY" && padding.originalSamplesPreserved === true && padding.sourceFrames === sourceFrames && padding.frameRate === rateText && padding.sampleRate === rate && padding.channels === channels && padding.originalSamplesPerChannel === original && hash(padding.sourceSha256) === hash(row(request.source).sha256) && hash(padding.originalNativePcmSha256) === hash(pcm.workingPcmSha256));
	hash(padding.originalWavSha256);
	hash(padding.completedWavSha256);
	const completed = at(sourceFrames), missing = completed - original;
	need(missing > 0 && padding.completedSamplesPerChannel === completed && padding.paddedSamplesPerChannel === missing);
	int(padding.sourceFrames, 1, Number.MAX_SAFE_INTEGER);
	int(padding.sampleRate, 8e3, 192e3);
	int(padding.channels, 1, 8);
	int(padding.originalSamplesPerChannel, 1);
	int(padding.completedSamplesPerChannel, 1);
	int(padding.paddedSamplesPerChannel, 1);
	const gapNumerator = BigInt(sourceFrames) * denominator * BigInt(rate) - BigInt(original) * numerator;
	need(gapNumerator > 0n && gapNumerator * 50n <= BigInt(rate) * numerator && gapNumerator <= BigInt(rate) * denominator && BigInt(missing) * 50n <= BigInt(rate) && BigInt(missing) * numerator <= BigInt(rate) * denominator);
	const [declaredN, declaredD] = decimal(finite(padding.declaredAudioDurationSeconds, 0, Number.MAX_SAFE_INTEGER)), declared = int(padding.declaredSamplesPerChannel, 1);
	need(BigInt(declared) === roundEven(declaredN * BigInt(rate), declaredD) && Math.abs(original - declared) <= 1);
	const analysis = int(padding.analysisSamples, 1, 19200001), analysisDelta = BigInt(original) * 16000n - BigInt(analysis) * BigInt(rate);
	need((analysisDelta < 0n ? -analysisDelta : analysisDelta) <= BigInt(rate));
	if (boundAnalysisSamples !== void 0) need(analysis === int(boundAnalysisSamples, 1, 19200001));
	derived(padding.sourceTailGapSeconds, Number(gapNumerator) / Number(BigInt(rate) * numerator));
	derived(padding.paddingSeconds, missing / rate);
	derived(padding.maxPaddingSeconds, Math.min(.02, 1 / fps));
	const last = required(ranges.at(-1));
	need(last.sourceEnd === sourceFrames && last.end === completed && last.start < original && ranges.slice(0, -1).every((range) => range.end <= original));
	return fps;
}
/** Verify the new planner evidence; old producer identities retain their original contract. */
function verifyAutoEditorPlan(dataValue, requestValue, commandsValue, boundPauseWords) {
	const data = row(dataValue), request = row(requestValue);
	if (!list(row(row(request.snapshot).rendererIdentity).files).some((file) => row(file).path === "auto_editor_planner.py")) {
		need(request.pauseAsr === void 0);
		return;
	}
	if (row(data.settings).pause === "preserve") {
		need(data.autoEditor === null && request.pauseAsr === void 0);
		return;
	}
	const plan = row(data.autoEditor), source = row(request.source), bound = row(plan.sourceIdentity);
	need(bound.path === source.path && hash(bound.sha256) === source.sha256);
	int(bound.bytes, 1);
	const binding = row(plan.wordBinding), content = row(request.content);
	const pauseInput = request.pauseAsr === void 0 ? content : exact$1(request.pauseAsr, ["transcripts", "wav"]);
	need(binding.pcmMatched === true && canonical(binding.wav) === canonical(pauseInput.wav) && canonical(binding.transcripts) === canonical(pauseInput.transcripts) && list(binding.transcripts).length > 0);
	int(binding.samples, 1, 19200001);
	const runtime = row(plan.runtime);
	need(typeof runtime.path === "string" && runtime.path.endsWith("/dsh-auto-editor-runtime-darwin-arm64/bin/auto-editor") && (runtime.bytes === 27241808 && runtime.sha256 === "21f3d9369e80c21189375f8cd49442c71e9c0e4f518430cc6ee898cdde913f99" || runtime.bytes === 27241968 && runtime.sha256 === "667ea08110b23726abe51e232440f542af19a49dd135151dd647a8ddcb1edeb3"));
	const commands = list(commandsValue).map(row).filter((command) => command.stage === "editing-auto-editor-plan");
	need(commands.length === 1);
	const command = required(commands[0]), process = row(command.process);
	const planTail = [
		"--edit",
		"audio:threshold=-35dB,stream=all",
		"--margin",
		"0.2s",
		"--smooth",
		"0.3s,0.2s",
		"--export",
		"v1",
		"--output",
		"-",
		"--no-cache",
		"--progress",
		"none"
	];
	need(command.exitCode === 0 && command.timedOut === false && process.writerState === "REAPED" && process.exitCode === 0 && process.signal === null && typeof command.stdout === "string" && command.stdout.length <= 16 * 1024 * 1024);
	const argv = list(command.argv).map((item) => typeof item === "string" ? item : fail$1());
	need(argv[0] === runtime.path && argv[1] === source.path);
	let declaredRate = null;
	if (argv[2] === "--frame-rate") {
		need(argv.length === planTail.length + 4 && typeof argv[3] === "string" && /^[1-9]\d*(?:\/[1-9]\d*)?$/.test(argv[3]));
		declaredRate = argv[3];
		need(canonical(argv.slice(4)) === canonical(planTail));
	} else need(argv.length === planTail.length + 2 && canonical(argv.slice(2)) === canonical(planTail));
	let original;
	try {
		original = row(JSON.parse(command.stdout));
	} catch {
		fail$1();
	}
	const timeline = row(plan.timeline), summary = row(plan.summary), rateText = row(data.comparison).frameRate;
	if (typeof rateText !== "string" || !/^[1-9]\d*(?:\/[1-9]\d*)?$/.test(rateText)) fail$1();
	const [n, d = "1"] = rateText.split("/"), fps = Number(n) / Number(d);
	finite(fps, 1, 120);
	if (declaredRate !== null) {
		const [dn, dd = "1"] = declaredRate.split("/");
		const clock = row(row(row(request.snapshot).ingest).clock).frameRate;
		need(BigInt(required(dn)) * BigInt(int(row(clock).denominator, 1)) === BigInt(int(row(clock).numerator, 1)) * BigInt(dd));
		const trackRate = row(row(data.qc).technical).frameRate;
		if (typeof trackRate !== "string" || !/^[1-9]\d*(?:\/[1-9]\d*)?$/.test(trackRate)) fail$1();
		const [tn, td = "1"] = trackRate.split("/");
		need(BigInt(required(dn)) * BigInt(td) === BigInt(required(tn)) * BigInt(dd));
	}
	need(original.version === "1" && original.source === source.path && timeline.version === "1" && timeline.source === source.path);
	for (const value of [
		original.timebase,
		timeline.timebase,
		...declaredRate === null ? [] : [declaredRate]
	]) {
		if (typeof value !== "string" || !/^[1-9]\d*(?:\/[1-9]\d*)?$/.test(value)) fail$1();
		const [vn, vd = "1"] = value.split("/");
		need(BigInt(required(vn)) * BigInt(d) === BigInt(required(n)) * BigInt(vd));
	}
	const frames = int(summary.sourceFrames, 1), cuts = list(plan.cuts).map(row), chunks = list(original.chunks);
	let terminalFrames = frames;
	if (plan.terminalBoundary !== void 0) {
		const boundary = exact$1(plan.terminalBoundary, [
			"policy",
			"originalEndFrame",
			"videoEndFrame",
			"analysisSamples",
			"analysisSampleRate"
		]);
		need(boundary.policy === "CLIP_AUDIO_ROUNDING_TO_VIDEO_EOF_V1" && boundary.videoEndFrame === frames && boundary.originalEndFrame === frames + 1 && boundary.analysisSampleRate === 16e3 && boundary.analysisSamples === binding.samples);
		const samples = BigInt(int(boundary.analysisSamples, 1, 19200001)), rn = BigInt(required(n)), rd = BigInt(d);
		const excess = samples * rn - BigInt(frames) * 16000n * rd;
		need(excess > 0n && excess * 10000n <= 201n * 16000n * rn && (samples * rn + 16000n * rd - 1n) / (16000n * rd) === BigInt(frames) + 1n);
		terminalFrames = frames + 1;
	}
	let cursor = 0;
	for (const [index, value] of chunks.entries()) {
		const chunk = list(value);
		need(chunk.length === 3 && chunk[0] === cursor);
		cursor = int(chunk[1], cursor + 1, index === chunks.length - 1 ? terminalFrames : frames);
		need(chunk[2] === 1 || chunk[2] === 99999);
	}
	need(cursor === terminalFrames && cuts.length <= 1e4 && summary.wordMarginSeconds === .1 && summary.minimumCutSeconds === .3);
	const words = list(row(data.subtitleMap).before).map(row);
	if (request.pauseAsr !== void 0) {
		need(list(content.subtitleCues).length > 0 && content.wav === void 0 && content.transcripts === void 0 && boundPauseWords?.length);
		words.push(...list(boundPauseWords).map(row));
	}
	need(words.length > 0);
	let removed = 0;
	cursor = 0;
	const expectedChunks = [];
	for (const cut of cuts) {
		const a = int(cut.sourceStartFrame, cursor, frames), b = int(cut.sourceEndFrame, a + 1, frames);
		const originalChunk = list(chunks[int(cut.originalChunkIndex, 0, chunks.length - 1)]);
		need(originalChunk[2] === 99999 && a >= Number(originalChunk[0]) && b <= Number(originalChunk[1]) && (b - a) / fps >= .2999999999);
		for (const word of words) {
			const left = finite(word.start, 0, frames / fps), right = finite(word.end, left, frames / fps);
			need(b / fps <= Math.max(0, left - .1) + 1e-10 || a / fps >= Math.min(frames / fps, right + .1) - 1e-10);
		}
		if (a > cursor) expectedChunks.push([
			cursor,
			a,
			1
		]);
		expectedChunks.push([
			a,
			b,
			99999
		]);
		cursor = b;
		removed += b - a;
	}
	if (cursor < frames) expectedChunks.push([
		cursor,
		frames,
		1
	]);
	need(canonical(timeline.chunks) === canonical(expectedChunks) && summary.removedFrames === removed && summary.outputFrames === frames - removed && summary.status === (cuts.length ? "SAFE_CUTS_PLANNED" : "NO_SAFE_CUTS"));
	let end = 0;
	for (const value of list(data.cuts)) {
		const cut = row(value), a = finite(cut.sourceStartSeconds, end, frames / fps), b = finite(cut.sourceEndSeconds, a, frames / fps);
		need(b > a && cuts.some((c) => a >= Number(c.sourceStartFrame) / fps - 1e-10 && b <= Number(c.sourceEndFrame) / fps + 1e-10));
		end = b;
	}
}
/** Exact decoder process facts for a bound manually edited cover. */
function verifyEditedCoverDecode(editedValue, measurementValue, commandsValue) {
	const edited = row(editedValue), canvas = row(row(edited.binding).canvas);
	const facts = row(row(measurementValue).imageMagick), runtime = row(facts.runtime);
	const expected = `PNG ${int(canvas.width, 1, 4096)} ${int(canvas.height, 1, 4096)}`;
	const imagePath = row(edited.image).path;
	need(typeof imagePath === "string");
	need(typeof runtime.path === "string" && runtime.path.endsWith("/dsh-imagemagick-runtime-darwin-arm64/bin/magick") && (runtime.bytes === 5860480 && runtime.sha256 === "95eeb56074ef7ecc41ab24c5e8f4f9dbf28d5585649816db750b547c191b42fe" || runtime.bytes === 5860656 && runtime.sha256 === "ab6d454823c853cd76485a91578a9992a0a76b48a8306b7d35655a1c028ca224") && facts.decoded === expected);
	const commands = list(commandsValue).map(row).filter((c) => c.stage === "edited-cover-imagemagick");
	need(commands.length === 1);
	const c = required(commands[0]), p = row(c.process);
	need(c.exitCode === 0 && c.timedOut === false && p.writerState === "REAPED" && p.exitCode === 0 && p.signal === null && typeof c.stdout === "string" && c.stdout.trim() === expected && canonical(c.argv) === canonical([
		runtime.path,
		"-regard-warnings",
		"-limit",
		"memory",
		"256MiB",
		"-limit",
		"map",
		"0",
		"-limit",
		"disk",
		"0",
		"PNG:" + imagePath,
		"-format",
		"%m %w %h",
		"info:"
	]));
}
//#endregion
//#region lib/types/engine.js
/** Member-owned settings, drafts, frozen render inputs and verified local results. */
const PRE_MEDIA_PLAN_REASONS = {
	SELECTION_PLAN_INVALID: ["selectionPlan", "选段计划的字段或内容不符合共享校验规则"],
	SELECTION_TRANSCRIPT_CHANGED: ["selectionPlan.transcriptSha256", "transcriptSha256 须与当前准备的转写一致"],
	DIALOGUE_REVIEW_REQUIRED: ["selectionPlan.dialogue", "本次计划必须包含完整的 dialogue 校对与分句"],
	DIALOGUE_PLAN_INVALID: ["selectionPlan.dialogue", "dialogue 的字段、分句或校对内容不符合共享校验规则"],
	SELECTION_HAS_NO_SPEECH: ["selectionPlan.ranges", "ranges 没有完整保留的可发声词"],
	SELECTION_PLAN_EMPTY_SPEECH: ["selectionPlan.ranges", "ranges 没有完整保留的可发声词"],
	SELECTION_DURATION_MISMATCH: ["selectionPlan.ranges", "保留时长不在本次目标范围内"],
	SELECTION_SOURCE_MISMATCH: ["selectionSources", "各素材选段必须与原计划 clips 一致"],
	SELECTION_VISUAL_RENDER_UNAVAILABLE: ["selectionPlan.basis", "当前渲染路径不接受纯画面计划"],
	SELECTION_VISUAL_SPEECH_REQUIRED: ["selectionPlan.basis", "原任务仍有字幕或对白义务，纯画面计划不能代替语音证据"],
	AUTHORED_SELECTION_MUST_PRESERVE_SOURCE: ["selectionPlan", "已有明确时序字幕时须保留原素材、原速度和完整词序列"]
};
function reasonedPlanError(error) {
	if (isPlanRejection(error) || !(error instanceof Error) || !("code" in error)) return error;
	const code = String(error.code);
	if (code === "SELECTION_CROSSES_WORD") {
		Object.assign(error, {
			field: "selectionPlan.ranges",
			expected: "切点位于词与词之间，不穿词",
			hint: "未开始制作。保留原 ranges 的其他部分，只把冲突切点移到词与词之间后重新提交。",
			retryable: true,
			execution: { state: "NOT_STARTED" },
			planRejection: true,
			planField: "selectionPlan.ranges",
			planReason: "选段切点落在一个词的中间，须移动到词与词之间"
		});
		return error;
	}
	const item = PRE_MEDIA_PLAN_REASONS[code];
	return item ? planRejectionError(code, item[0], item[1], { details: error.details }) : error;
}
const FONT_ALIASES = { "pingfang-sc-semibold": "noto-sans-cjk-sc-bold" };
function resolvedFontCatalog(fonts) {
	return [...fonts.filter((font) => !Object.hasOwn(FONT_ALIASES, font.fontId)), ...Object.entries(FONT_ALIASES).flatMap(([fontId, target]) => {
		const font = fonts.find((entry) => entry.fontId === target);
		return font ? [{
			...font,
			fontId
		}] : [];
	})];
}
function relocatedWriterFonts(fonts, recordedFfmpeg, currentFfmpeg) {
	const packagedExecutable = ".app/Contents/Resources/baishang-entry/app/input/packages/dsh-media-runtime-darwin-arm64/bin/ffmpeg";
	if (!recordedFfmpeg.endsWith(packagedExecutable) || !currentFfmpeg.endsWith(packagedExecutable)) return fonts;
	const directory = "preset/skills/video-ip-cover-packaging/assets/fonts";
	const oldFonts = join(recordedFfmpeg.slice(0, -51), directory);
	const newFonts = join(currentFfmpeg.slice(0, -51), directory);
	return fonts.map((font) => (font.fontId === "classic-cover-title" || font.fontId === "classic-cover-subtitle") && dirname(font.path) === oldFonts ? {
		...font,
		path: join(newFonts, basename(font.path))
	} : font);
}
const renderProgress = channel("huizuo.video-settings.render-phase");
var Rejected = class extends Error {
	code;
	draft;
	current;
	constructor(code, draft, current) {
		super(code);
		this.code = code;
		this.draft = draft;
		this.current = current;
	}
};
function fail(code, field) {
	throw field === void 0 ? new Rejected(code) : Object.assign(new Rejected(code), { field });
}
const clone = (value) => structuredClone(value);
/** Global defaults exclude work-specific music; never rewrite stored task inputs on read. */
function memberDefaults(state) {
	const styles = subtitleDefaults(state.styles, state.unselectedFontTargets);
	if (styles.editing?.audio.music.mode === "selected") styles.editing.audio.music = { mode: "none" };
	return {
		styles,
		revision: styleSha256(styles),
		...state.unselectedFontTargets === void 0 ? {} : { unselectedFontTargets: clone(state.unselectedFontTargets) }
	};
}
/** Older frozen editing requests omitted the then-default auto color; project it without rewriting history. */
function frozenStyles(styles, targets) {
	const result = validateStyles(styles);
	if (!result.editing && targets.some((target) => target.kind === "editing")) {
		result.editing = {
			...getStyle(result, { kind: "editing" }),
			color: { mode: "auto" }
		};
		delete result.editing.audio.loudness;
	}
	return result;
}
/** Declare legacy audio semantics only in a new execution selection, never in stored history. */
function assertOriginalColor(styles, targets, sourceKind) {
	if (sourceKind === "image") return;
	if (!styles.editing && !targets.some((target) => target.kind === "editing")) return;
	if (getStyle(styles, { kind: "editing" }).color.mode !== "original") throw Object.assign(new Rejected("EDIT_COLOR_ORIGINAL_ONLY"), {
		field: "editing.color.mode",
		expected: "original"
	});
}
function executionAudio(styles) {
	if (styles.editing && !styles.editing.audio.loudness) styles.editing.audio.loudness = {
		enabled: false,
		integratedLufs: -16,
		truePeakDbtp: -1.5,
		lra: 11
	};
}
function defaultRevision(defaults, target) {
	return target.kind === "cover" || target.kind === "subtitle" && target.ratio ? styleSha256(getStyle(defaults.styles, target)) : defaults.revision;
}
const taskKey = (task) => JSON.stringify([task.sessionId, task.taskId]);
const within = (root, path) => {
	const rel = relative(root, path);
	return !isAbsolute(rel) && rel !== ".." && !rel.startsWith("../");
};
const safeText = (value, maxLength = 512) => typeof value === "string" && value.length > 0 && value.length <= maxLength && !/[\u0000-\u001f\u007f]/u.test(value);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const subtitleEvidenceSourceField = "provenance";
function subtitleContentFields(value) {
	return Object.fromEntries(Object.entries(value).filter(([key]) => ![
		subtitleEvidenceSourceField,
		"evidence",
		"confidence"
	].includes(key)));
}
function object(value) {
	return !!value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}
/** Narrow the producer actually adopted from a sealed request; the shape checks stay runtime checks. */
function sealedProducer(snapshot, runtime) {
	if (!object(runtime)) fail("RENDER_REQUEST_CHANGED");
	const rendererIdentity = snapshot.rendererIdentity, ffmpeg = runtime.ffmpeg, ffprobe = runtime.ffprobe;
	if (!sealedRendererIdentity(rendererIdentity) || !sealedRuntimeFile(ffmpeg) || !sealedRuntimeFile(ffprobe)) fail("RENDER_REQUEST_CHANGED");
	return {
		rendererIdentity,
		runtime: {
			...runtime,
			ffmpeg,
			ffprobe
		}
	};
}
/** Narrow a JSON array without widening its element type. */
function unknownList(value) {
	return Array.isArray(value);
}
/** A sealed renderer identity must carry the recorded v1 shape before it can stand in for a producer. */
function sealedRendererIdentity(value) {
	return object(value) && value.schemaVersion === 1 && (value.receiptPolicy === void 0 || value.receiptPolicy === "codec-peak-v1") && unknownList(value.files) && value.files.every((file) => object(file) && typeof file.path === "string" && typeof file.sha256 === "string" && /^[a-f0-9]{64}$/u.test(file.sha256) && typeof file.bytes === "number" && Number.isSafeInteger(file.bytes) && file.bytes >= 0);
}
/** A sealed runtime role must be a real pinned source path and digest. */
function sealedRuntimeFile(value) {
	return object(value) && typeof value.path === "string" && isAbsolute(value.path) && resolve(value.path) === value.path && typeof value.sha256 === "string" && /^[a-f0-9]{64}$/u.test(value.sha256);
}
/** Final public boundary: never project arbitrary diagnostic strings from a receipt. */
function isAsrDiagnostic(value, code) {
	if (!object(value) || Object.keys(value).sort().join(",") !== "actual,constraint,field,indexSpace,reason,schemaVersion,segmentIndex,stage,wordIndex" || value.schemaVersion !== 1 || value.reason !== code || ![
		"ASR_RESULT_INVALID",
		"ASR_RESULT_TEXT_INVALID",
		"ASR_WORD_TIMESTAMPS_MISSING",
		"ASR_TIMESTAMPS_INVALID",
		"ASR_WORD_TIMESTAMPS_INVALID",
		"ASR_WORD_PROBABILITY_INVALID",
		"ASR_TIMING_GROUPS_CONFLICT",
		"ASR_WINDOW_TIMESTAMP_OUT_OF_RANGE"
	].includes(code ?? "") || !["TRANSCRIPT_VALIDATING", "TIMESTAMP_NORMALIZATION"].includes(value.stage) || value.indexSpace !== "ORIGINAL_ASR_SEGMENT_WORDS" || ![value.segmentIndex, value.wordIndex].every((index) => index === null || typeof index === "number" && Number.isSafeInteger(index) && index >= 0) || ![
		"result",
		"text",
		"segments",
		"segment",
		"words",
		"word",
		"start",
		"end",
		"probability",
		"timing_groups"
	].includes(value.field)) return false;
	const actual = value.actual;
	const safeActual = actual === null || typeof actual === "boolean" || typeof actual === "number" && Number.isFinite(actual) && Math.abs(actual) <= 1e100 || object(actual) && (actual.type === "unsupported" && Object.keys(actual).join(",") === "type" || actual.type === "number" && Object.keys(actual).sort().join(",") === "finite,type" && typeof actual.finite === "boolean" || [
		"string",
		"array",
		"object"
	].includes(actual.type) && Object.keys(actual).sort().join(",") === "length,type" && typeof actual.length === "number" && Number.isSafeInteger(actual.length) && actual.length >= 0);
	const constraints = [
		"object required",
		"str required",
		"list required",
		"no control characters",
		"nonempty text requires timed words",
		"finite number required; boolean excluded",
		"start >= 0",
		"end >= start",
		"end > start",
		"segment start >= previous segment end minus 1e-8",
		"nonblank string, at most 4096 characters, no control characters",
		"word start >= previous word end minus 1e-8",
		"finite number in [0, 1]; boolean excluded",
		"zero-duration words require an adjacent positive interval with an exact shared boundary in the same segment",
		"grouped word at most 4096 characters",
		"existing timing_groups must not be overwritten"
	];
	const window = typeof value.constraint === "string" && value.constraint.length <= 100 ? /^end <= sampled window duration ([0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?) seconds$/u.exec(value.constraint) : null;
	if (!safeActual || typeof value.constraint !== "string" || !(constraints.includes(value.constraint) || window && Number.isFinite(Number(window[1])) && Number(window[1]) >= 0 && Number(window[1]) <= 1e100)) return false;
	return true;
}
function safeAsrDiagnostic(value, code) {
	return isAsrDiagnostic(value, code) ? clone(value) : null;
}
function exact(value, keys) {
	if (!object(value) || Object.keys(value).some((key) => !keys.includes(key))) fail("INVALID_REQUEST");
}
function checkTask(task) {
	exact(task, ["sessionId", "taskId"]);
	if (!safeText(task.sessionId) || !safeText(task.taskId)) fail("TASK_NOT_OWNED");
}
const readFlags = constants$1.O_RDONLY | constants$1.O_NOFOLLOW | constants$1.O_NONBLOCK;
const pinScopes = new AsyncLocalStorage();
const pinFields = [
	"dev",
	"ino",
	"mode",
	"uid",
	"nlink",
	"size",
	"mtimeNs",
	"ctimeNs"
];
const pinIdentity = (value) => ({
	dev: value.dev,
	ino: value.ino,
	mode: value.mode,
	uid: value.uid,
	nlink: value.nlink,
	size: value.size,
	mtimeNs: value.mtimeNs,
	ctimeNs: value.ctimeNs
});
const samePinIdentity = (left, right) => pinFields.every((key) => left[key] === right[key]);
/** The scope carries the owner, the epoch, the caller and the work session that authorized the pins. */
function openPinScope(id, caller, taskSessionId) {
	const proofs = /* @__PURE__ */ new Map();
	return {
		ownerKey: id.ownerKey,
		ownerEpoch: id.ownerEpoch,
		callerSessionId: caller?.sessionId ?? "",
		taskSessionId,
		proofs,
		dispose: async () => {
			const held = [...proofs.values()];
			proofs.clear();
			for (const proof of held) try {
				await proof.fd.close();
			} catch {}
		}
	};
}
const pinKey = (scope, file, allowHardlinks) => [
	scope.ownerKey,
	scope.ownerEpoch,
	scope.callerSessionId,
	scope.taskSessionId,
	file.path,
	file.sha256,
	allowHardlinks ? "1" : "0"
].join("\0");
/** Re-hash the opened canonical regular file; a swapped FIFO must never block. */
async function pinnedFile(file, allowHardlinks = false) {
	if (!isAbsolute(file.path) || resolve(file.path) !== file.path || !/^[a-f0-9]{64}$/u.test(file.sha256)) fail("SOURCE_CHANGED");
	const scope = typeof pinScopes === "undefined" ? void 0 : pinScopes.getStore();
	const key = scope ? pinKey(scope, file, allowHardlinks) : "";
	const proven = scope?.proofs.get(key);
	if (proven) {
		const current = await lstat(file.path, { bigint: true });
		if (!current.isFile() || !allowHardlinks && current.nlink !== 1n || await realpath(file.path) !== file.path) fail("SOURCE_CHANGED");
		if (!samePinIdentity(proven.identity, pinIdentity(current))) fail("SOURCE_CHANGED");
		const opened = await proven.fd.stat({ bigint: true });
		if (!opened.isFile() || !samePinIdentity(proven.identity, pinIdentity(opened))) fail("SOURCE_CHANGED");
		if (proven.sha256 !== file.sha256) fail("SOURCE_CHANGED");
		return;
	}
	const before = await lstat(file.path, { bigint: true });
	if (!before.isFile() || !allowHardlinks && before.nlink !== 1n || await realpath(file.path) !== file.path) fail("SOURCE_CHANGED");
	const fd = await open(file.path, readFlags);
	let keep = false;
	try {
		const first = await fd.stat({ bigint: true });
		const same = (value) => [
			"dev",
			"ino",
			"mode",
			"uid",
			"nlink",
			"size",
			"mtimeNs",
			"ctimeNs"
		].every((key) => value[key] === before[key]);
		if (!first.isFile() || !same(first)) fail("SOURCE_CHANGED");
		const hash = createHash("sha256");
		let bytes = 0n;
		const chunksFromFile = fd.createReadStream({
			autoClose: false,
			start: 0
		});
		for await (const chunk of chunksFromFile) {
			bytes += BigInt(chunk.length);
			if (bytes > first.size) fail("SOURCE_CHANGED");
			hash.update(chunk);
		}
		if (bytes !== first.size || hash.digest("hex") !== file.sha256 || !same(await fd.stat({ bigint: true })) || !same(await lstat(file.path, { bigint: true })) || await realpath(file.path) !== file.path) fail("SOURCE_CHANGED");
		if (scope && !scope.proofs.has(key)) {
			scope.proofs.set(key, {
				fd,
				identity: pinIdentity(first),
				sha256: file.sha256
			});
			keep = true;
		}
	} finally {
		if (!keep) await fd.close();
	}
}
function mediaKind(path) {
	if ([
		".png",
		".jpg",
		".jpeg",
		".webp"
	].includes(extname(path).toLowerCase())) return "image";
	if ([
		".mp4",
		".mov",
		".m4v",
		".webm",
		".mkv",
		".lrf"
	].includes(extname(path).toLowerCase())) return "video";
	fail("INVALID_SOURCE");
}
const finiteRange = (value, min, max) => typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
function copyJson(value) {
	return JSON.parse(canonicalJson(value));
}
function boundedJson(value) {
	const bytes = canonicalJson(value);
	if (Buffer.byteLength(bytes) > 32 * 1024 * 1024) fail("RENDER_EVIDENCE_TOO_LARGE");
	return JSON.parse(bytes);
}
function snapshotBinding(input, target, requestSha256) {
	return boundedJson({
		snapshot: Object.fromEntries([
			"id",
			"sha256",
			"version",
			"defaultsRevision",
			"ownerKey",
			"sessionId",
			"taskId",
			"workId",
			"displayId",
			"operationId",
			"reservationId"
		].filter((key) => Object.hasOwn(input.snapshot, key)).map((key) => [key, input.snapshot[key]])),
		target,
		requestSha256,
		mode: input.mode
	});
}
function editedArtifact(artifact) {
	return ["master", "video"].includes(artifact.kind) && artifact.role === "edited-master" || artifact.kind === "video" && artifact.role === "final-video" && artifact.renderGraphVersion === 1;
}
const artifactsHaveSingleFinal = (artifacts) => artifacts.some((item) => item.renderGraphVersion === 1);
/** A currently authorized sample/source may show one style caption, never ASR or final evidence. */
const syntheticSubtitlePreview = (input) => input.mode === "preview" && input.source.kind === "video" && !!input.snapshot.sourceBinding && Object.keys(input.snapshot.sourceBinding).length === 1 && ("sampleId" in input.snapshot.sourceBinding && safeText(input.snapshot.sourceBinding.sampleId) || "sourceId" in input.snapshot.sourceBinding && safeText(input.snapshot.sourceBinding.sourceId)) && !input.editing && !input.clip && !input.subtitleRevision && !input.content.subtitleCues?.length && !input.content.transcripts?.length && !input.content.wav && input.snapshot.targets.some((target) => target.kind === "subtitle");
const technicalWarningMessages = {
	BLACK_SPAN: "检测到黑屏片段，请检查成片。",
	FIRST_FRAME_BLACK: "成片首帧为黑屏，请检查开头。",
	SILENCE_SPAN: "检测到静音片段，请检查成片声音。",
	CLIPPED_PCM_SAMPLES: "解码音频出现满幅采样，请检查削波失真。",
	LOUDNESS_TARGET_MISSED: "成片响度或真峰值未达到设定目标，请检查声音。"
};
function hasDraftCheck(scope) {
	return object(scope) && typeof scope.allowsWechatTitleDraft === "function";
}
function validatePlatformCopy(value) {
	exact(value, [
		"douyin",
		"wechat_channels",
		"kuaishou"
	]);
	if (!Object.keys(value).length) fail("PLATFORM_COPY_INVALID");
	const title = value.wechat_channels?.title;
	const scope = Reflect.get(globalThis, Symbol.for("huizuo.task-settings.scope.v1"));
	const draft = typeof title === "string" && (!title.trim() || /\p{P}/u.test(title)) && hasDraftCheck(scope) && scope.allowsWechatTitleDraft() === true;
	for (const [platform, fields] of Object.entries(value)) {
		exact(fields, platform === "douyin" ? [
			"title",
			"description",
			"lead"
		] : ["title", "description"]);
		for (const key of [
			"title",
			"description",
			...fields.lead === void 0 ? [] : ["lead"]
		]) {
			const text = fields[key];
			const deferredTitle = draft && platform === "wechat_channels" && key === "title";
			if (typeof text !== "string" || !text.trim() && !deferredTitle || text.length > (key === "description" ? 16e3 : 4096) || /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(text) || key !== "description" && /[\r\n]/u.test(text)) fail("PLATFORM_COPY_INVALID");
		}
		if (platform === "wechat_channels" && !draft && /\p{P}/u.test(fields.title)) fail("WECHAT_SHORT_TITLE_PUNCTUATION_INVALID");
	}
	return draft;
}
function materializeSelectionCover(record, plan) {
	const selected = clone(record.selection.selected);
	if (plan.platformCopy !== void 0) {
		if (validatePlatformCopy(plan.platformCopy)) selected.content.wechatTitleDraft = true;
		if (selected.content.platformCopy !== void 0 && canonicalJson(selected.content.platformCopy) !== canonicalJson(plan.platformCopy)) fail("PLATFORM_COPY_CONFLICT");
		selected.content.platformCopy = clone(plan.platformCopy);
	}
	if (plan.cover === void 0) return selected;
	exact(plan.cover, [
		"title",
		"subtitle",
		"frame"
	]);
	const attempt = record.attempts.at(-1), evidence = attempt?.frameEvidence;
	if (plan.attemptId !== record.currentAttemptId || attempt?.attemptId !== record.currentAttemptId || !evidence || !Object.keys(plan.cover).length) fail("SELECTION_FRAME_NOT_PRESENTED");
	for (const key of ["title", "subtitle"]) {
		const text = plan.cover[key];
		if (text === void 0) continue;
		if (typeof text !== "string" || !text.trim() || text.length > 4096 || /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(text)) fail("SELECTION_COVER_INVALID");
		if (!evidence.coverRequirements[key] && text !== selected.content[key]) throw planRejectionError("SELECTION_COVER_INVALID", `selectionPlan.cover.${key}`, "FROZEN_COVER_VALUE", {
			expected: "保留原任务已经固定的封面文字",
			hint: `省略 cover.${key} 以沿用原值，或填写原任务中完全相同的文字；尚未开始渲染。`
		});
		selected.content[key] = text;
	}
	if (plan.cover.frame) {
		const ref = plan.cover.frame;
		exact(ref, [
			"operationId",
			"attemptId",
			"frameId"
		]);
		if (ref.operationId !== record.operationId || ref.attemptId !== record.currentAttemptId) fail("SELECTION_FRAME_BINDING_MISMATCH");
		const frame = evidence.frames.find((item) => item.frameId === ref.frameId);
		if (!frame || !plan.ranges.some((range) => range.startSeconds <= frame.observedSeconds && range.endSeconds > frame.observedSeconds)) fail("SELECTION_FRAME_NOT_PRESENTED");
		if (!evidence.coverRequirements.frame && selected.source.frameSeconds !== frame.observedSeconds) fail("SELECTION_COVER_INVALID");
		selected.source.frameSeconds = frame.observedSeconds;
	}
	return selected;
}
function validateCoverIntent(content, source, styles, targets) {
	const covers = targets.filter((target) => target.kind === "cover");
	const firstCover = covers[0];
	if (!firstCover) return;
	if (content.editedCover) {
		const binding = content.editedCover.binding;
		if (targets.length !== 1 || covers.length !== 1 || canonicalJson(binding.target) !== canonicalJson({
			platform: firstCover.platform,
			orientation: firstCover.orientation
		}) || canonicalJson(binding.canvas) !== canonicalJson(getStyle(styles, firstCover).canvas)) fail("COVER_BINDING_INVALID");
		return;
	}
	if (typeof content.title !== "string" || !content.title.trim() || ["视频", "新作品"].includes(content.title.trim())) fail("COVER_TITLE_REQUIRED");
	if (typeof content.subtitle === "string" && Array.from(content.subtitle).length > 10) fail("COVER_SUBTITLE_TOO_LONG");
	if (covers.some((target) => getStyle(styles, target).subtitle.enabled) && (typeof content.subtitle !== "string" || !content.subtitle.trim())) fail("COVER_SUBTITLE_REQUIRED");
	if (source.kind === "video" && !finiteRange(source.frameSeconds, 0, Number.MAX_SAFE_INTEGER)) fail("COVER_FRAME_REQUIRED");
}
function verifySubtitleDisplay(input, target, documents, sourceIndices, cues, measurements) {
	function isIntegerBounds(value) {
		return Array.isArray(value) && value.length === 4 && Number.isSafeInteger(value[0]) && Number.isSafeInteger(value[1]) && Number.isSafeInteger(value[2]) && Number.isSafeInteger(value[3]);
	}
	const display = input.subtitleDisplay;
	if (display === void 0) return;
	function bad() {
		return fail("INVALID_RENDER_FACTS");
	}
	const particles = new Set(Array.from("吗嘛呢吧啊呀啦了的么哦喔呗嗎麼唄"));
	const linkers = new Set(Array.from("跟和與与及並并而而且然後然后之後因为因為所以按照根據根据把被從从到對对讓让將将"));
	const punctuation = new Set(Array.from(",.?!;:，。？！、；：…—\"“”'‘’()（）《》 "));
	const less = (a, b) => {
		for (const i of [
			0,
			1,
			2,
			3,
			4
		]) if (a[i] !== b[i]) return a[i] < b[i];
		return false;
	};
	function subtitlePieces(texts, gaps, capacity) {
		let offset = 0;
		const tokens = texts.map((text) => {
			const characters = Array.from(text);
			const core = characters.filter((character) => !punctuation.has(character));
			const token = {
				offset,
				length: characters.length,
				core: core.join(""),
				coreLength: core.length
			};
			offset += token.length;
			return token;
		});
		const wordBoundaries = /* @__PURE__ */ new Set();
		let wordOffset = 0;
		for (const item of new Intl.Segmenter("zh", { granularity: "word" }).segment(texts.join(""))) {
			wordOffset += Array.from(item.segment).length;
			wordBoundaries.add(wordOffset);
		}
		const best = [[
			0,
			0,
			0,
			0,
			0
		]];
		const prior = [];
		for (const [endIndex, last] of tokens.entries()) {
			const end = endIndex + 1, penultimate = tokens[endIndex - 1];
			let size = 0, coreSize = 0;
			for (let start = endIndex; start >= 0; start--) {
				const first = tokens[start] ?? bad();
				size += first.length;
				coreSize += first.coreLength;
				if (size > capacity && end - start > 1) break;
				const penalty = Number(!first.core || particles.has(first.core) || coreSize <= 1) + Number(start > 0 && !wordBoundaries.has(first.offset)) + 2 * Number(end > start + 1 && linkers.has(last.core)) + Number(end > start + 2 && penultimate !== void 0 && linkers.has(penultimate.core) && last.coreLength <= 1);
				const previous = tokens[start - 1];
				const joint = previous ? Number(previous.coreLength >= 2) + Number(first.coreLength >= 2) : 0;
				const old = best[start] ?? bad();
				const gap = start ? gaps[start] ?? bad() : 0;
				const score = [
					old[0] + penalty,
					old[1] + 1,
					old[2] - joint,
					old[3] - gap,
					old[4] + size * size
				];
				const current = best[end];
				if (!current || less(score, current)) {
					best[end] = score;
					prior[end] = start;
				}
			}
		}
		const pieces = [];
		for (let end = tokens.length; end > 0;) {
			const start = prior[end] ?? bad();
			pieces.push([start, end]);
			end = start;
		}
		return pieces.reverse();
	}
	const style = getStyle(input.snapshot.styles, target);
	const units = display.units;
	if (!Array.isArray(cues) || !Array.isArray(measurements) || !Array.isArray(units) || sourceIndices.some((index, i) => !Number.isSafeInteger(index) || index < 0 || index >= units.length || i > 0 && index <= (sourceIndices[i - 1] ?? bad()) || units[index]?.sourceIndex !== index)) bad();
	const expected = [];
	let position = 0;
	const capacity = style.maxCharsPerLine * style.maxLines;
	if (!Number.isSafeInteger(capacity) || capacity < 1) bad();
	for (const document of documents) {
		const words = document.words;
		if (!Array.isArray(words)) bad();
		const boundaries = /* @__PURE__ */ new Set();
		if (document.segments !== void 0) {
			if (!Array.isArray(document.segments)) bad();
			let offset = 0;
			const flat = [];
			for (const segment of document.segments) {
				if (!object(segment) || !Array.isArray(segment.words)) bad();
				const segmentWords = segment.words;
				boundaries.add(offset);
				offset += segmentWords.length;
				flat.push(...segmentWords);
			}
			if (canonicalJson(flat) !== canonicalJson(words)) bad();
		}
		let previous = 0;
		const runs = [];
		for (const [index, word] of words.entries()) {
			if (!object(word) || typeof word.word !== "string" || typeof word.start !== "number" || typeof word.end !== "number" || !Number.isFinite(word.start) || !Number.isFinite(word.end) || word.end <= word.start || word.start < previous - 1e-8) bad();
			const sourceIndex = sourceIndices[position++];
			if (sourceIndex === void 0) bad();
			const unit = units[sourceIndex];
			if (!unit || typeof unit.text !== "string") bad();
			const current = runs.at(-1), previousItem = current?.at(-1);
			const item = {
				word,
				sourceIndex,
				unit
			};
			if (current && previousItem && !Object.hasOwn(word, "layers") && !Object.hasOwn(previousItem.word, "layers") && !boundaries.has(index)) current.push(item);
			else runs.push([item]);
			previous = word.end;
		}
		for (const run of runs) for (const [a, b] of subtitlePieces(run.map((item) => display.basis === "TRANSCRIPT_WORDS" ? item.unit.text : item.word.word), run.map((item, i) => i ? Math.floor((item.word.start - (run[i - 1] ?? bad()).word.end) * 1e3 + .5) : 0), capacity)) {
			const items = run.slice(a, b), firstItem = items[0], lastItem = items.at(-1);
			if (!firstItem || !lastItem) bad();
			const first = firstItem.word;
			const cue = {
				text: items.map((item) => item.word.word).join(""),
				start: first.start,
				end: lastItem.word.end,
				...Object.hasOwn(first, "layers") ? { layers: first.layers } : {},
				display: {
					sourceIndices: items.map((item) => item.sourceIndex),
					text: items.map((item) => item.unit.text).join("")
				}
			};
			if (Object.hasOwn(cue, "layers")) {
				if (cue.display.sourceIndices.length !== 1 || !Array.isArray(firstItem.unit.layers)) bad();
				cue.display.layers = firstItem.unit.layers;
			}
			expected.push(cue);
		}
	}
	if (position !== sourceIndices.length) bad();
	if (input.content?.subtitleCues?.length) {
		const pages = [];
		for (const cue of expected) {
			const raw = Array.from(cue.text), visible = Array.from(cue.display.text);
			const basis = raw.length >= visible.length ? raw : visible;
			const pieces = cue.layers === void 0 && basis.length > capacity ? subtitlePieces(basis, basis.map((_, i) => Number(i > 0 && punctuation.has(basis[i - 1] ?? bad()))), capacity) : [[0, basis.length]];
			for (const [a, b] of pieces) pages.push({
				...cue,
				text: raw.slice(Math.floor(raw.length * a / basis.length), Math.floor(raw.length * b / basis.length)).join(""),
				start: a === 0 ? cue.start : cue.start + (cue.end - cue.start) * a / basis.length,
				end: b === basis.length ? cue.end : cue.start + (cue.end - cue.start) * b / basis.length,
				display: {
					...cue.display,
					text: visible.slice(Math.floor(visible.length * a / basis.length), Math.floor(visible.length * b / basis.length)).join("")
				}
			});
		}
		expected.splice(0, expected.length, ...pages);
	}
	if (input.snapshot.cueEdits?.length) {
		const revised = projectSubtitleCueEdits(expected, documents.flatMap((doc) => doc.words), sourceIndices, input.snapshot.cueEdits, Math.min(12, style.maxCharsPerLine));
		expected.splice(0, expected.length, ...revised);
	}
	if (!style.enabled) expected.length = 0;
	if (cues.length !== expected.length || measurements.length !== expected.length) bad();
	const pixels = (row, text, effective = style) => {
		if (!object(row) || row.enabled !== style.enabled || !Number.isSafeInteger(row.width) || !Number.isSafeInteger(row.height) || row.width < 160 || row.height < 120 || row.width > 4096 || row.height > 4096 || !Array.isArray(row.lines) || row.lines.some((line) => typeof line !== "string") || !Array.isArray(row.warnings)) bad();
		if (!text.trim()) {
			if (row.bbox !== null || row.font !== null || row.lines.length || !row.warnings.includes("EMPTY_SUBTITLE_DISPLAY")) bad();
			return null;
		}
		const lines = row.lines;
		let index = 0;
		for (const paragraph of text.split("\n")) {
			if (!paragraph) {
				if (lines[index++] !== "") bad();
				continue;
			}
			let joined = "";
			do {
				const line = lines[index++];
				if (!line) bad();
				joined += line;
			} while (joined.length < paragraph.length && paragraph.startsWith(joined));
			if (joined !== paragraph) bad();
		}
		const maxLines = effective.overflow === "fit-font" ? Math.max(effective.maxLines, text.split("\n").length) : effective.maxLines;
		if (index !== lines.length || lines.length > Math.min(8, maxLines)) bad();
		const fonts = input.snapshot.fonts.filter((font) => font.fontId === style.fontId);
		if (fonts.length !== 1 || canonicalJson(row.font) !== canonicalJson(fonts[0])) bad();
		const box = row.bbox;
		if (!isIntegerBounds(box) || box[0] < 0 || box[1] < 0 || box[2] > row.width || box[3] > row.height || box[0] >= box[2] || box[1] >= box[3]) bad();
		return box;
	};
	for (const [index, expectedCue] of expected.entries()) {
		const cue = cues[index], row = measurements[index];
		if (!object(cue) || canonicalJson({
			text: cue.text,
			start: cue.start,
			end: cue.end,
			...Object.hasOwn(cue, "layers") ? { layers: cue.layers } : {},
			display: cue.display
		}) !== canonicalJson(expectedCue) || !object(row) || row.cue !== index + 1 || row.start !== expectedCue.start || row.end !== expectedCue.end || row.durationSeconds !== expectedCue.end - expectedCue.start || row.charCount !== Array.from(expectedCue.display.text).length) bad();
		if (expectedCue.layers === void 0) {
			if (Object.hasOwn(row, "layers")) bad();
			pixels(row, expectedCue.display.text);
		} else {
			const raw = expectedCue.layers, visible = expectedCue.display.layers;
			if (!Array.isArray(raw) || !Array.isArray(visible) || !Array.isArray(row.layers) || raw.length !== visible.length || raw.length !== row.layers.length) bad();
			const lines = [];
			const boxes = [];
			for (const [i, layer] of raw.entries()) {
				const projected = visible[i], measured = row.layers[i];
				if (!object(layer) || !object(projected) || !object(measured) || measured.trackId !== layer.trackId || projected.trackId !== layer.trackId || measured.text !== projected.text || typeof projected.text !== "string" || canonicalJson(measured.layout) !== canonicalJson(layer.layout)) bad();
				if (!object(layer.layout) || measured.width !== row.width || measured.height !== row.height) bad();
				const bounds = pixels(measured, projected.text, {
					...style,
					...layer.layout
				});
				if (bounds) boxes.push(bounds);
				lines.push(...measured.lines);
			}
			const bounds = boxes.length ? [
				Math.min(...boxes.map((box) => box[0])),
				Math.min(...boxes.map((box) => box[1])),
				Math.max(...boxes.map((box) => box[2])),
				Math.max(...boxes.map((box) => box[3]))
			] : null;
			if (row.enabled !== style.enabled || canonicalJson(row.bbox) !== canonicalJson(bounds) || canonicalJson(row.lines) !== canonicalJson(lines)) bad();
		}
	}
}
function verifyCoverMeasurement(row, input, target) {
	const finiteCoordinate = (value) => typeof value === "number" && Number.isFinite(value);
	const style = getStyle(input.snapshot.styles, target);
	if (canonicalJson(row.canvas) !== canonicalJson(style.canvas) || !Array.isArray(row.text)) fail("INVALID_RENDER_FACTS");
	if (input.content?.editedCover) {
		const edited = input.content.editedCover;
		if (canonicalJson(row.editedCover) !== canonicalJson(edited) || row.text.length !== 0 || !Array.isArray(row.boxes) || row.boxes.length !== 0) fail("INVALID_RENDER_FACTS");
		return;
	}
	const { width, height } = style.canvas;
	const roles = ["title", ...style.subtitle.enabled ? ["subtitle"] : []];
	if (row.text.some((record) => !object(record) || !roles.includes(String(record.role)))) fail("INVALID_RENDER_FACTS");
	for (const role of roles) {
		const spec = role === "title" ? style.title : style.subtitle;
		const records = row.text.filter((record) => object(record) && record.role === role);
		const text = role === "title" ? input.content?.title : input.content?.subtitle;
		const font = input.snapshot.fonts.find((font) => font.fontId === spec.fontId);
		if (!font || typeof text !== "string" || !text.trim() || /[\u0000\r]/u.test(text)) fail("INVALID_RENDER_FACTS");
		const lines = text.split("\n");
		if (lines.length > 8) fail("INVALID_RENDER_FACTS");
		const maxLines = spec.sizeMode === "classic-fit" ? Math.min(8, Math.max(spec.maxLines, lines.length)) : spec.maxLines;
		const [firstRecord] = records;
		if (!firstRecord || records.length > maxLines || (style.overflow === "wrap" ? records.map((record) => record.text).join("") !== lines.join("") : records.length !== lines.length || records.some((record, index) => record.text !== lines[index]))) fail("INVALID_RENDER_FACTS");
		for (const [index, record] of records.entries()) {
			const box = record.visibleBbox;
			if (record.lineIndex !== index || record.fontId !== spec.fontId || record.fontFamily !== font.family || record.fontStyle !== font.style || record.requestedFontSize !== spec.fontSizePx || record.sizeMode !== spec.sizeMode || !Number.isSafeInteger(record.fontSize) || !finiteRange(record.fontSize, 1, 4096) || spec.sizeMode === "manual" && (style.overflow === "fit-font" ? record.fontSize > Math.round(spec.fontSizePx) : record.fontSize !== Math.round(spec.fontSizePx)) || record.fontSize !== firstRecord.fontSize || record.requestedOutlineWidth !== (spec.stroke.enabled ? spec.stroke.widthPx : 0) || record.outlineRadius !== Math.round(spec.stroke.enabled ? spec.stroke.widthPx : 0) || typeof record.text !== "string") fail("INVALID_RENDER_FACTS");
			if (box === null && !record.text.trim()) continue;
			if (!Array.isArray(box) || box.length !== 4) fail("INVALID_RENDER_FACTS");
			const [left, top, right, bottom] = box;
			if (!finiteCoordinate(left) || !finiteCoordinate(top) || !finiteCoordinate(right) || !finiteCoordinate(bottom)) fail("INVALID_RENDER_FACTS");
			if (left < width * style.safeInset || top < height * style.safeInset || right > width * (1 - style.safeInset) || bottom > height * (1 - style.safeInset) || left >= right || top >= bottom || right - left > width * Math.min(style.textMaxWidth, 1 - 2 * style.safeInset)) fail("COVER_TEXT_QUALITY_FAILED");
		}
	}
}
/** Keep only named measurements attached to an actual verified result artifact. */
function renderFacts(result, input, artifacts, requestDigest, asr) {
	const measurements = {}, warnings = [];
	if (input.mode === "final") {
		if (!result.evidence || !object(result.measurements)) fail("RENDER_EVIDENCE_REQUIRED");
		boundedJson({
			measurements: result.measurements,
			warnings: result.warnings
		});
		measurements.renderer = clone(result.measurements);
	}
	const measuredTarget = (value) => {
		if (!object(value)) fail("INVALID_RENDER_FACTS");
		const target = input.snapshot.targets.find((item) => canonicalJson(item) === canonicalJson(value));
		if (!target || !artifacts.some((artifact) => target.kind === "cover" ? artifact.kind === "cover" && artifact.platform === target.platform && artifact.orientation === target.orientation : target.kind === "editing" ? editedArtifact(artifact) : target.kind === "subtitle" && artifact.kind === "video" && artifact.role !== "edited-master")) fail("INVALID_RENDER_FACTS");
		return clone(target);
	};
	const observed = result.measurements;
	const observedTargets = observed && typeof observed === "object" && "targets" in observed ? observed.targets : void 0;
	if (observedTargets !== void 0) {
		if (!Array.isArray(observedTargets) || observedTargets.length > 10) fail("INVALID_RENDER_FACTS");
		const seen = /* @__PURE__ */ new Set();
		measurements.targets = observedTargets.map((value) => {
			if (!object(value) || !object(value.canvas)) fail("INVALID_RENDER_FACTS");
			const target = measuredTarget(value.target), { width, height } = value.canvas;
			if (!finiteRange(width, 160, 4096) || !Number.isSafeInteger(width) || !finiteRange(height, 120, 4096) || !Number.isSafeInteger(height) || width * height > 16777216) fail("INVALID_RENDER_FACTS");
			if (target.kind === "subtitle" && target.ratio) {
				const [rw, rh] = target.ratio.split(":").map(Number);
				if (rh === void 0 || rw === void 0 || width * rh !== height * rw) fail("INVALID_RENDER_FACTS");
			}
			const matching = artifacts.some((artifact) => artifact.width === width && artifact.height === height && (target.kind === "cover" ? artifact.kind === "cover" && artifact.platform === target.platform && artifact.orientation === target.orientation : target.kind === "editing" ? editedArtifact(artifact) : artifact.kind === "video" && artifact.role !== "edited-master"));
			const key = canonicalJson(target);
			if (!matching || seen.has(key)) fail("INVALID_RENDER_FACTS");
			seen.add(key);
			return {
				target,
				canvas: {
					width,
					height
				}
			};
		});
	}
	if (result.editing) {
		const measuredDuration = (side) => side?.durationSeconds;
		const before = measuredDuration(result.editing.before);
		const after = measuredDuration(result.editing.after);
		const pause = result.editing.pauseReducedSeconds;
		if (!artifacts.some((artifact) => editedArtifact(artifact)) || !finiteRange(before, 0, Number.MAX_SAFE_INTEGER) || before === 0 || !finiteRange(after, 0, Number.MAX_SAFE_INTEGER) || after === 0 || pause !== void 0 && !finiteRange(pause, 0, before)) fail("INVALID_RENDER_FACTS");
		measurements.editing = {
			beforeDurationSeconds: before,
			afterDurationSeconds: after,
			...pause === void 0 ? {} : { pauseReducedSeconds: pause }
		};
	}
	const knownWarnings = [
		"ASR_ACCURACY_UNVERIFIED",
		"BROWSER_PREVIEW_AUDIO_AAC_FORMAL_MASTER_PCM16",
		"PREVIEW_AUDIO_REENCODED_AAC_FORMAL_AUDIO_UNCHANGED",
		"SYNTHETIC_PREVIEW_NOT_ASR",
		"LOW_OR_MISSING_WORD_CONFIDENCE"
	];
	if (!Array.isArray(result.warnings) || result.warnings.length > 1e3) fail("INVALID_RENDER_FACTS");
	const verifiedQc = result.editing?.qc;
	const technicalWarnings = artifactsHaveSingleFinal(artifacts) && object(verifiedQc) && Array.isArray(verifiedQc.warnings) ? verifiedQc.warnings : [];
	for (const raw of [...result.warnings, ...technicalWarnings]) {
		if (typeof raw !== "string" || raw.length > 4096) fail("INVALID_RENDER_FACTS");
		let warning;
		if (knownWarnings.includes(raw)) warning = { code: raw };
		else if (Object.hasOwn(technicalWarningMessages, raw)) {
			const qc = result.editing?.qc;
			if (!artifactsHaveSingleFinal(artifacts) || !object(qc) || !Array.isArray(qc.warnings) || !qc.warnings.includes(raw)) fail("INVALID_RENDER_FACTS");
			const code = raw;
			warning = {
				code,
				message: technicalWarningMessages[code]
			};
		} else {
			let value;
			try {
				value = JSON.parse(raw);
			} catch {
				continue;
			}
			if (!object(value) || value.code !== "PRODUCIBLE_NOT_USED_BY_CURRENT_UPLOAD") continue;
			if (Object.keys(value).some((key) => !["code", "target"].includes(key))) fail("INVALID_RENDER_FACTS");
			const target = measuredTarget(value.target);
			if (target.kind !== "cover" || target.orientation !== "horizontal" || !["wechat_channels", "kuaishou"].includes(target.platform)) fail("INVALID_RENDER_FACTS");
			warning = {
				code: "PRODUCIBLE_NOT_USED_BY_CURRENT_UPLOAD",
				target
			};
		}
		if (!warnings.some((item) => canonicalJson(item) === canonicalJson(warning))) warnings.push(warning);
	}
	const checks = [
		"RENDER_BINDING_VERIFIED",
		"INPUT_FILES_VERIFIED",
		"RENDER_REQUEST_FILE_VERIFIED",
		"ARTIFACT_FILES_VERIFIED"
	];
	if (artifacts.some((artifact) => artifact.kind === "preview")) checks.push("PREVIEW_PARENTS_VERIFIED");
	checks.push("SNAPSHOT_FILE_VERIFIED");
	return {
		schemaVersion: 1,
		stage: "LOCAL_RENDER_COMPLETED",
		requestDigest,
		requestFileSha256: result.requestFileSha256,
		checks,
		measurements,
		warnings,
		...asr ? { asr: clone(asr) } : {},
		...result.evidence ? {
			rendererResult: {
				...result.evidence,
				path: "render-result.json"
			},
			rendererWarnings: clone(result.warnings)
		} : {}
	};
}
/** This code is produced by the current local renderer's whole-frame range check. */
function durationFailure(error, editing) {
	const value = error;
	const range = editing?.targetDuration, details = value?.details;
	if (value?.code !== "DURATION_UNACHIEVABLE" || range?.mode !== "range" || !object(details) || details.reason !== "No whole-frame duration is inside the requested range using only safe quiet-span cuts." || Object.keys(details).some((key) => ![
		"achievableMinSeconds",
		"achievableMaxSeconds",
		"requestedMinSeconds",
		"requestedMaxSeconds",
		"frameDurationSeconds",
		"reason",
		"mediaStages",
		"renderFailure"
	].includes(key))) return;
	const { achievableMinSeconds, achievableMaxSeconds, requestedMinSeconds, requestedMaxSeconds, frameDurationSeconds } = details;
	if (!finiteRange(achievableMinSeconds, 0, Number.MAX_SAFE_INTEGER) || !finiteRange(achievableMaxSeconds, achievableMinSeconds, Number.MAX_SAFE_INTEGER) || !finiteRange(requestedMinSeconds, .05, Number.MAX_SAFE_INTEGER) || !finiteRange(requestedMaxSeconds, requestedMinSeconds, Number.MAX_SAFE_INTEGER) || !finiteRange(frameDurationSeconds, 1 / (120 * (editing?.speed ?? 1)), 1 / (editing?.speed ?? 1)) || requestedMinSeconds !== range.minSeconds || requestedMaxSeconds !== range.maxSeconds) return;
	return {
		achievableMinSeconds,
		achievableMaxSeconds,
		requestedMinSeconds,
		requestedMaxSeconds,
		frameDurationSeconds
	};
}
/** The same engine serves Remote and model tools; callers cannot select an owner or store path. */
var VideoSettingsEngine = class {
	bindings;
	store;
	bootId = randomUUID();
	operations = /* @__PURE__ */ new Set();
	controller = new AbortController();
	selectionInputRejections = /* @__PURE__ */ new WeakSet();
	preMediaRejections = /* @__PURE__ */ new WeakMap();
	asrOperations = /* @__PURE__ */ new Map();
	constructor(bindings) {
		this.bindings = bindings;
		this.store = new VideoSettingsStore(bindings.root);
	}
	async close() {
		this.controller.abort();
		await Promise.allSettled([...this.operations]);
	}
	identity(generation = false) {
		const captured = generation && this.bindings.captureGenerationOwner ? this.bindings.captureGenerationOwner() : this.bindings.captureOwner();
		const ownerKey = styleSha256(captured.accountOwner);
		const ownerEpoch = captured.ownerEpoch ?? sha(`${this.bootId}:${ownerKey}:${captured.generation}`);
		const check = () => {
			this.controller.signal.throwIfAborted();
			captured.assertCurrent();
		};
		check();
		return {
			captured,
			ownerKey,
			ownerEpoch,
			check,
			generation
		};
	}
	/** Capture one trusted queue-policy revision through the existing scoped member authority. */
	captureGenerationQueuePolicy(scope, control) {
		const operation = this.captureGenerationQueuePolicyInternal(scope, control);
		this.operations.add(operation);
		operation.finally(() => this.operations.delete(operation)).catch(() => {});
		return operation;
	}
	async captureGenerationQueuePolicyInternal(scope, control) {
		const id = this.identity(true);
		const current = () => {
			id.check();
			control.signal?.throwIfAborted();
			if (scope?.ownerKey !== id.ownerKey || typeof control.assertCurrent !== "function") fail("MEMBER_CHANGED");
			const result = control.assertCurrent();
			if (result !== void 0) {
				if (result && typeof result.then === "function") Promise.resolve(result).catch(() => {});
				fail("MEMBER_CHANGED");
			}
		};
		current();
		const authority = await this.store.captureAuthority(id.ownerKey, current, void 0, {});
		current();
		authority.retainDependency(canonicalJson(["generationConcurrency"]));
		const check = () => {
			current();
			authority.check();
		};
		const state = await this.store.read(id.ownerKey, check);
		check();
		const policy = memberGenerationConcurrency(state);
		return {
			configured: policy.maxConcurrent,
			verifiedLimit: null,
			check,
			assertCurrent: async () => {
				check();
				const fresh = await this.store.read(id.ownerKey, check);
				check();
				if (memberGenerationConcurrency(fresh).revision !== policy.revision) fail("GENERATION_CONCURRENCY_CONFLICT");
			}
		};
	}
	/** Fresh private Host read; a member preference is not a verified provider quota. */
	readGenerationConcurrency() {
		const operation = this.readGenerationConcurrencyInternal();
		this.operations.add(operation);
		operation.finally(() => this.operations.delete(operation)).catch(() => {});
		return operation;
	}
	async readGenerationConcurrencyInternal() {
		const id = this.identity(true);
		const state = await this.store.read(id.ownerKey, id.check);
		id.check();
		return {
			configured: memberGenerationConcurrency(state).maxConcurrent,
			verifiedLimit: null
		};
	}
	owned(id, sessionId, includeTaskContext = true) {
		id.check();
		const session = id.readOnlySource?.sessionId === sessionId ? id.readOnlySource.session() : this.bindings.session(sessionId, includeTaskContext);
		if (!session || session.id !== sessionId || canonicalJson(session.accountOwner) !== canonicalJson(id.captured.accountOwner) || !isAbsolute(session.cwd)) fail("TASK_NOT_OWNED");
		return session;
	}
	draft(state, ref, caller, id) {
		exact(ref, ["draftId", "version"]);
		const draft = state.drafts[ref.draftId];
		if (!draft || !Number.isSafeInteger(ref.version)) fail("DRAFT_NOT_FOUND");
		if (caller && !state.draftGrants?.[caller.sessionId]?.includes(draft.draftId)) fail("DRAFT_NOT_OWNED");
		if (draft.version !== ref.version) throw new Rejected("DRAFT_CONFLICT", clone(draft));
		id?.retainDependency?.(canonicalJson(["draft", ref.draftId]));
		if (caller) id?.retainDependency?.(canonicalJson([
			"draftGrant",
			caller.sessionId,
			ref.draftId
		]));
		return draft;
	}
	grant(state, sessionId, draftId) {
		const ids = (state.draftGrants ??= {})[sessionId] ??= [];
		if (!ids.includes(draftId)) ids.push(draftId);
	}
	currentTask(state, id, session) {
		const validate = (task) => {
			if (!task) return null;
			checkTask(task);
			if (task.sessionId !== session.id) fail("TASK_NOT_OWNED");
			const issued = state.tasks[taskKey(task)]?.issued;
			if (issued) {
				if (task.taskId !== `local-${sha(JSON.stringify([
					id.ownerKey,
					session.id,
					issued.callId
				])).slice(0, 24)}`) fail("TASK_BINDING_CONFLICT");
			}
			return clone(task);
		};
		const task = validate(session.currentTask), current = task ? state.tasks[taskKey(task)] : void 0;
		if (task && (session.currentTaskFallback === void 0 || current?.issued || current?.createdDefaults || current?.adoptedDefaults || current?.versions.length)) return task;
		const issued = Object.values(state.tasks).filter((item) => item.task.sessionId === session.id && item.issued);
		if (issued.length > 1) fail("TASK_BINDING_CONFLICT");
		const local = validate(issued[0]?.task ?? null);
		return task && session.currentTaskFallback !== void 0 ? validate(session.currentTaskFallback ?? local) : task ?? local;
	}
	async task(state, id, task, caller) {
		checkTask(task);
		const session = this.owned(id, task.sessionId);
		if (caller && caller.sessionId !== task.sessionId) fail("TASK_NOT_OWNED");
		const existing = state.tasks[taskKey(task)];
		if (!existing && !caller && this.currentTask(state, id, session)?.taskId !== task.taskId) fail("TASK_NOT_OWNED");
		if (existing?.issued) {
			if (task.taskId !== `local-${sha(JSON.stringify([
				id.ownerKey,
				session.id,
				existing.issued.callId
			])).slice(0, 24)}`) fail("TASK_BINDING_CONFLICT");
		}
		if (existing) return existing;
		if (!this.bindings.taskHistory) fail("TASK_HISTORY_UNAVAILABLE");
		const history = await this.bindings.taskHistory(task, id.captured, caller);
		id.check();
		if (typeof history !== "object" || history === null || !("exists" in history) || typeof history.exists !== "boolean") fail("TASK_HISTORY_UNAVAILABLE");
		return state.tasks[taskKey(task)] = {
			task: clone(task),
			overrides: {},
			versions: [],
			...history.exists ? {} : { createdDefaults: memberDefaults(state) }
		};
	}
	/** Resolve proven task inputs without backfilling a historical creation baseline. */
	async taskStyles(task, id, caller, version, targets = [], initialize, source) {
		if (version === void 0 && task.createdDefaults) return {
			...clone(task.createdDefaults),
			source: "creation"
		};
		if (version === void 0 && task.adoptedDefaults) return {
			styles: clone(task.adoptedDefaults.styles),
			revision: task.adoptedDefaults.revision,
			source: "adoption"
		};
		const entry = version === void 0 ? task.versions.at(-1) : task.versions.find((item) => item.version === version);
		if (entry) {
			const snapshot = await this.store.readSnapshot(id.ownerKey, id.check, entry, task.task);
			id.check();
			if (snapshot) return {
				styles: frozenStyles(snapshot.styles, targets),
				revision: snapshot.defaultsRevision,
				source: "execution"
			};
		}
		if (this.bindings.taskHistory) {
			const history = await this.bindings.taskHistory(task.task, id.captured, caller, version);
			id.check();
			const exists = typeof history.exists === "boolean" && history.exists;
			if (exists && history.frozen) {
				const styles = validateStyles(history.frozen.styles);
				if (!Number.isSafeInteger(history.frozen.version) || history.frozen.version < 1 || history.frozen.revision !== styleSha256(styles) || version !== void 0 && history.frozen.version !== version) fail("SNAPSHOT_CHANGED");
				return {
					styles: frozenStyles(styles, targets),
					revision: history.frozen.revision,
					source: "execution"
				};
			}
			if (version !== void 0 && task.versions.length === 0 && exists && history.generatedSource?.version === version && source && "sha256" in source && /^[a-f0-9]{64}$/.test(source.sha256) && history.generatedSource.sha256 === source.sha256) {
				if (!task.createdDefaults) {
					if (!initialize) fail("TASK_BASELINE_MIGRATION_REQUIRED");
					task.createdDefaults = { ...clone(initialize) };
				}
				const baseline = clone(task.createdDefaults);
				if (styleSha256(validateStyles(baseline.styles)) !== baseline.revision) fail("SNAPSHOT_CHANGED");
				return {
					...baseline,
					source: "creation"
				};
			}
			const unexecuted = version === void 0 && task.versions.length === 0 && history.canInitializeDefaults === true;
			const completed = history.canAdoptDefaults === true && task.versions.every((item) => item.status === "RENDERED");
			if (initialize && !targets.some((target) => target.kind === "generation") && (unexecuted || completed)) {
				const baseline = task.adoptedDefaults ?? initialize;
				let styles = validateStyles(baseline.styles);
				if (styleSha256(styles) !== baseline.revision) fail("SNAPSHOT_CHANGED");
				styles = setStyle(styles, { kind: "editing" }, getStyle(styles, { kind: "editing" }));
				const revision = styleSha256(styles);
				task.adoptedDefaults ??= {
					styles: clone(styles),
					revision,
					adoptedAt: Date.now()
				};
				return {
					styles,
					revision,
					source: "adoption"
				};
			}
		}
		fail("TASK_BASELINE_MIGRATION_REQUIRED");
	}
	/** Host-only read of existing member drafts; never an invocation or snapshot rewrite. */
	async readGenerationPlanImpact(configId, captured) {
		const hasCurrentCheck = (owner) => typeof owner?.assertCurrent === "function";
		if (!safeText(configId) || !hasCurrentCheck(captured)) fail("PLAN_IMPACT_UNAVAILABLE");
		captured.assertCurrent();
		const id = this.identity();
		const check = () => {
			captured.assertCurrent();
			id.check();
			if (canonicalJson(captured.accountOwner) !== canonicalJson(id.captured.accountOwner)) fail("MEMBER_CHANGED");
		};
		check();
		const state = await this.store.read(id.ownerKey, check);
		check();
		const items = Object.values(state.drafts).filter((draft) => draft.target.kind === "generation" && draft.style.provider?.configId === configId).map((draft) => ({
			draftId: draft.draftId,
			name: "生成方案 " + draft.draftId.slice(0, 8),
			reason: "CREDENTIAL_CHANGE_REQUIRES_RECHECK",
			locator: {
				section: "video-generation",
				draftId: draft.draftId
			}
		}));
		return {
			state: "complete",
			count: items.length,
			items,
			scope: "current-member-generation-drafts"
		};
	}
	fontSelection(style) {
		if ("fontId" in style) return canonicalJson([style.enabled, style.fontId]);
		if ("title" in style) return canonicalJson([
			style.title.fontId,
			style.subtitle.enabled,
			style.subtitle.fontId
		]);
		return "";
	}
	async verifyDraftFonts(styles, target, signal) {
		const catalog = await (this.bindings.fontCatalog?.({ signal }) ?? this.bindings.capabilities({ signal }));
		await this.fonts(styles, [target], catalog);
	}
	async fonts(styles, targets, caps) {
		const ids = /* @__PURE__ */ new Set();
		for (const target of targets) {
			if (target.kind === "editing" || target.kind === "generation") continue;
			const style = getStyle(styles, target);
			if ("fontId" in style) {
				if (style.enabled) ids.add(style.fontId);
			} else if ("title" in style) {
				ids.add(style.title.fontId);
				if (style.subtitle.enabled) ids.add(style.subtitle.fontId);
			}
		}
		const pins = [];
		for (const fontId of ids) {
			const font = resolvedFontCatalog(caps.fonts).find((item) => item.fontId === fontId);
			if (!font || typeof font.available === "boolean" && !font.available) fail("FONT_UNAVAILABLE");
			await pinnedFile(font);
			const { path, sha256, faceIndex, family, style } = font;
			pins.push({
				fontId,
				path,
				sha256,
				faceIndex,
				family,
				style
			});
		}
		return pins;
	}
	async resolveDefaultFontFallback(request, selected, caps, id, signal) {
		if (!this.bindings.fontCoverage || request.draftRefs?.length || request.redoOfVersion !== void 0) return;
		const task = (await this.store.read(id.ownerKey, id.check)).tasks[taskKey(request.task)];
		const targets = request.targets.filter((target) => target.kind === "subtitle" || target.kind === "cover");
		if (targets.some((target) => Object.hasOwn(task?.overrides ?? {}, targetKey(target)))) return;
		const unselected = task?.createdDefaults?.unselectedFontTargets;
		if (!unselected || targets.some((target) => !unselected.includes(targetKey(target)))) return;
		const defaults = new Set([
			"classic-subtitle",
			"classic-cover-title",
			"classic-cover-subtitle"
		]);
		const eligible = selected.fonts.filter((font) => defaults.has(font.fontId));
		if (!eligible.length) return;
		const check = async () => {
			id.check();
			signal.throwIfAborted();
			await pinnedFile(selected.source, true);
			id.check();
		};
		const text = [
			selected.content.title,
			selected.content.subtitle,
			selected.content.subtitleText
		].filter((value) => typeof value === "string");
		for (const cue of selected.content.subtitleCues ?? []) {
			text.push(cue.text);
			for (const layer of cue.layers ?? []) text.push(layer.text);
		}
		if (selected.content.transcripts?.length) {
			if (!selected.content.wav) return;
			const read = async (path) => readFile(path, { flag: readFlags });
			const transcript = await this.readTranscriptWords(selected.content.transcripts, selected.content.wav, read, check);
			text.push(...transcript.words.map((word) => word.text));
		}
		const glyphs = [...new Set(text.join(""))].join("");
		if (!glyphs || Array.from(glyphs).length > 1e4) return;
		const coverage = async (fonts) => {
			await check();
			const rows = await this.bindings.fontCoverage?.(fonts, glyphs, {
				signal,
				assertCurrent: check
			});
			await check();
			if (!Array.isArray(rows) || rows.length !== fonts.length || rows.some((row, i) => {
				const font = fonts[i];
				return !row || !font || row.fontId !== font.fontId || row.sha256 !== font.sha256 || row.faceIndex !== font.faceIndex || ![
					"SUPPORTED",
					"MISSING",
					"UNAVAILABLE"
				].includes(row.state);
			})) fail("FONT_COVERAGE_UNAVAILABLE");
			return rows;
		};
		let missing, replacement;
		try {
			missing = (await coverage(eligible)).filter((row) => row.state === "MISSING").map((row) => row.fontId);
			if (!missing.length) return;
			const candidates = caps.fonts.filter((font) => (typeof font.available !== "boolean" || font.available) && !missing.includes(font.fontId) && !font.family.toLowerCase().includes("lastresort")).sort((a, b) => Number(b.chineseRecommended === true) - Number(a.chineseRecommended === true)).slice(0, 128).map(({ fontId, path, sha256, faceIndex, family, style }) => ({
				fontId,
				path,
				sha256,
				faceIndex,
				family,
				style
			}));
			const supported = (await coverage(candidates)).find((row) => row.state === "SUPPORTED");
			replacement = candidates.find((font) => font.fontId === supported?.fontId);
		} catch (error) {
			if (error instanceof Error && "code" in error && error.code === "FONT_COVERAGE_UNAVAILABLE") return;
			throw error;
		}
		if (!replacement) return;
		let styles = clone(selected.styles);
		for (const target of targets) {
			const style = getStyle(styles, target);
			if ("fontId" in style) {
				if (missing.includes(style.fontId)) style.fontId = replacement.fontId;
			} else if ("title" in style) {
				for (const part of [style.title, style.subtitle]) if (missing.includes(part.fontId)) part.fontId = replacement.fontId;
			}
			styles = setStyle(styles, target, style);
		}
		const fonts = await this.fonts(styles, targets, caps);
		await check();
		selected.styles = styles;
		selected.fonts = fonts;
		selected.fontFallbacks = missing.map((originalFontId) => ({
			originalFontId,
			replacementFontId: replacement.fontId,
			reason: "MISSING_GLYPHS",
			sha256: replacement.sha256
		}));
	}
	/** Validate JSON at both wire and tool boundaries, then preserve one captured member across every await. */
	call(request, caller, signal, restoreCoverFrameAdmission = false) {
		const action = object(request) && typeof request.action === "string" ? request.action : "unknown";
		const traceId = object(request) && "traceId" in request ? request.traceId : void 0;
		const operation = profileVideoRequest("video-settings." + action, () => this.perform(request, caller, signal, restoreCoverFrameAdmission), traceId);
		this.operations.add(operation);
		operation.finally(() => this.operations.delete(operation)).catch(() => {});
		return operation;
	}
	/**
	* Host-only Ark preparation reads the selected text and material bytes. No provider task is created.
	* Host adapter operation with explicit owner and input authority.
	* @param input - exact adapter input
	* @param caller - originating session or call identity
	* @param control - cancellation and current-owner checks
	* @returns - Promise<JsonValue>
	*/
	prepareGeneration(input, caller, control) {
		const isNamedInput = (value) => !!value && "selection" in value;
		const operation = isNamedInput(input) ? this.prepareNamedGeneration(input, caller, control) : this.prepareGenerationInternal(input, caller, control);
		this.operations.add(operation);
		operation.finally(() => this.operations.delete(operation)).catch(() => {});
		return operation;
	}
	captureGenerationSource(id, caller, control, checkRights) {
		const signal = control.signal ? AbortSignal.any([control.signal, this.controller.signal]) : this.controller.signal;
		const human = canonicalJson(control.readHuman());
		const check = () => {
			id.check();
			signal.throwIfAborted();
			this.owned(id, caller.sessionId);
			checkRights?.();
			if (canonicalJson(control.readHuman()) !== human) fail("HUMAN_SOURCE_CHANGED");
		};
		check();
		return {
			signal,
			check,
			human
		};
	}
	async prepareNamedGeneration(input, caller, control) {
		exact(input, [
			"selection",
			"task",
			"operationId",
			"topic",
			"cover",
			"platformCopy",
			"basePromptPath",
			"dialoguePath"
		]);
		checkTask(input.task);
		if (!this.bindings.resolveGenerationSelection || !caller || caller.sessionId !== input.task.sessionId || !safeText(input.operationId) || typeof control.readHuman !== "function") fail("INVALID_REQUEST");
		const id = this.identity(true);
		this.owned(id, caller.sessionId);
		const { signal, check } = this.captureGenerationSource(id, caller, control);
		const defaultsState = await this.store.read(id.ownerKey, check);
		check();
		const defaults = clone(getStyle(memberDefaults(defaultsState).styles, { kind: "generation" }));
		const selected = await this.bindings.resolveGenerationSelection(clone(input.selection), {
			captured: id.captured,
			sessionId: caller.sessionId,
			signal,
			defaults,
			readHuman: control.readHuman
		});
		check();
		selected.check();
		const current = async () => {
			check();
			await selected.assertCurrent();
			check();
		};
		await current();
		const draftId = "generation-" + sha(canonicalJson([caller.sessionId, input.operationId])).slice(0, 32);
		const draft = await this.store.update(id.ownerKey, () => {
			check();
			selected.check();
		}, async (state) => {
			const existing = state.drafts[draftId];
			if (existing) {
				this.draft(state, {
					draftId,
					version: 1
				}, caller);
				if (existing.target.kind !== "generation" || existing.scope !== "task" || canonicalJson(existing.task) !== canonicalJson(input.task) || canonicalJson(existing.style) !== canonicalJson(selected.plan)) fail("DRAFT_CONFLICT");
				return clone(existing);
			}
			const task = await this.task(state, id, input.task, caller);
			check();
			selected.check();
			await this.taskStyles(task, id, caller);
			check();
			selected.check();
			const created = {
				draftId,
				version: 1,
				baseRevision: memberDefaults(state).revision,
				target: { kind: "generation" },
				scope: "task",
				task: clone(input.task),
				style: clone(selected.plan),
				preview: null,
				dirty: true,
				updatedAt: Date.now()
			};
			state.drafts[draftId] = created;
			this.grant(state, caller.sessionId, draftId);
			return clone(created);
		});
		await current();
		const { selection: _selection, ...request } = input;
		return this.prepareGenerationInternal({
			...request,
			settingsDraft: {
				draftId,
				version: draft.version,
				ownerEpoch: id.ownerEpoch
			}
		}, caller, {
			...control,
			signal,
			readHuman: () => {
				check();
				selected.check();
				return control.readHuman();
			},
			assertCurrent: current
		});
	}
	async prepareGenerationInternal(input, caller, control) {
		if (!this.bindings.reserveExecution || !this.bindings.ingestExecution || !this.bindings.prepareGeneration) fail("GENERATION_PREPARATION_UNAVAILABLE");
		exact(input, [
			"settingsDraft",
			"task",
			"operationId",
			"topic",
			"cover",
			"platformCopy",
			"basePromptPath",
			"dialoguePath"
		]);
		exact(input.settingsDraft, [
			"draftId",
			"version",
			"ownerEpoch"
		]);
		checkTask(input.task);
		if (!caller || !safeText(caller.sessionId) || caller.sessionId !== input.task.sessionId || !safeText(input.operationId) || !safeText(input.topic) || typeof control.readHuman !== "function") fail("INVALID_REQUEST");
		if (input.platformCopy !== void 0) validatePlatformCopy(input.platformCopy);
		if (input.cover !== void 0) {
			exact(input.cover, [
				"title",
				"subtitle",
				"frameSeconds"
			]);
			for (const key of ["title", "subtitle"]) if (input.cover[key] !== void 0) validateContentText(input.cover[key], "cover." + key, true);
			if (input.cover.frameSeconds !== void 0 && (!Number.isFinite(input.cover.frameSeconds) || input.cover.frameSeconds < 0)) invalidField("cover.frameSeconds", "大于或等于0的有限秒数");
		}
		const id = this.identity(true), session = this.owned(id, caller.sessionId);
		const rightsRoot = control.rightsRoot ?? session.cwd;
		if (!safeText(rightsRoot) || !isAbsolute(rightsRoot) || resolve(rightsRoot) !== rightsRoot) fail("SOURCE_NOT_AUTHORIZED");
		const { signal, check, human } = this.captureGenerationSource(id, caller, control, () => {
			if ((control.rightsRoot ?? session.cwd) !== rightsRoot) fail("SOURCE_NOT_AUTHORIZED");
		});
		const draftRef = {
			draftId: input.settingsDraft.draftId,
			version: input.settingsDraft.version
		};
		const state = await this.store.read(id.ownerKey, check), draft = this.draft(state, draftRef, caller);
		check();
		if (draft.target.kind !== "generation") fail("INVALID_REQUEST");
		await this.store.update(id.ownerKey, check, async (current) => {
			this.draft(current, draftRef, caller);
			const task = await this.task(current, id, input.task, caller);
			await this.taskStyles(task, id, caller);
		});
		const plan = clone(draft.style);
		const draftSource = {
			ref: draftRef,
			baseRevision: draft.baseRevision,
			scope: draft.scope,
			task: draft.task,
			plan
		};
		const sourcePins = {};
		for (const reference of plan.references) {
			const source = await this.authorizedSource(state, reference.sourceId, id, caller, caller.sessionId);
			check();
			if (source.kind !== reference.kind) fail("INVALID_SOURCE");
			sourcePins[reference.sourceId] = {
				path: source.path,
				sha256: source.sha256,
				kind: source.kind
			};
		}
		const file = async (raw) => {
			if (!safeText(raw, 4096)) fail("SOURCE_NOT_AUTHORIZED");
			const managed = raw.startsWith("workspace:");
			const selected = resolve(managed ? rightsRoot : session.cwd, managed ? raw.slice(10) : raw);
			this.bindings.assertContentReadPath(selected);
			const path = await realpath(selected);
			check();
			this.bindings.assertContentReadPath(path);
			const stat = await lstat(path);
			check();
			if (!stat.isFile()) fail("SOURCE_NOT_AUTHORIZED");
			const bytes = await readFile(path);
			check();
			return {
				path,
				sha256: createHash("sha256").update(bytes).digest("hex")
			};
		};
		const readFiles = async () => ({
			basePrompt: await file(input.basePromptPath),
			...input.dialoguePath === void 0 ? {} : { dialogue: await file(input.dialoguePath) }
		});
		const files = await readFiles();
		const intent = {
			task: input.task,
			topic: input.topic,
			...input.cover === void 0 ? {} : { cover: clone(input.cover) },
			draft: draftSource,
			files,
			sources: sourcePins,
			humanSha256: sha(human)
		};
		const requestDigest = styleSha256(intent);
		const current = async () => {
			check();
			const latest = await this.store.read(id.ownerKey, check), selected = this.draft(latest, draftRef, caller);
			check();
			if (canonicalJson({
				ref: draftRef,
				baseRevision: selected.baseRevision,
				scope: selected.scope,
				task: selected.task,
				plan: selected.style
			}) !== canonicalJson(draftSource)) fail("DRAFT_CONFLICT");
			for (const reference of plan.references) {
				const source = await this.authorizedSource(latest, reference.sourceId, id, caller, caller.sessionId);
				check();
				if (canonicalJson({
					path: source.path,
					sha256: source.sha256,
					kind: source.kind
				}) !== canonicalJson(sourcePins[reference.sourceId])) fail("SOURCE_CHANGED");
			}
			if (canonicalJson(await readFiles()) !== canonicalJson(files)) fail("SOURCE_CHANGED");
			const final = await this.store.read(id.ownerKey, check);
			this.draft(final, draftRef, caller);
			check();
			await control.assertCurrent?.();
			check();
		};
		await current();
		const reservation = await this.bindings.reserveExecution({
			task: input.task,
			operationId: input.operationId,
			kind: "generate",
			title: input.topic,
			requestDigest,
			identities: { settingsDraft: {
				draftId: draftRef.draftId,
				version: draftRef.version,
				ownerEpoch: id.ownerEpoch
			} },
			snapshot: copyJson(intent)
		}, id.captured, caller);
		check();
		if (reservation.operationId !== input.operationId || !Number.isSafeInteger(reservation.version) || reservation.version < 1) fail("INVALID_RESERVATION");
		if (reservation.replayed) {
			await current();
			if (reservation.preparation !== void 0) return clone(reservation.preparation);
			if (!reservation.preparationRetryable) fail("EXECUTION_ALREADY_RESERVED");
		}
		let preparationReturned = false;
		const ingest = async (kind, payload) => {
			check();
			if (!this.bindings.ingestExecution) fail("GENERATION_PREPARATION_UNAVAILABLE");
			await this.bindings.ingestExecution({
				eventId: styleSha256({
					operationId: input.operationId,
					kind,
					payload
				}),
				operationId: input.operationId,
				workId: reservation.workId,
				version: reservation.version,
				kind,
				at: (/* @__PURE__ */ new Date()).toISOString(),
				requestDigest,
				payload
			}, id.captured);
			check();
		};
		try {
			await current();
			const referenceBindings = plan.references.map((ref) => {
				const pin = sourcePins[ref.sourceId] ?? fail("SOURCE_CHANGED");
				return {
					...ref,
					path: pin.path,
					...ref.kind === "video" ? { sha256: pin.sha256 } : {}
				};
			});
			const prepared = await this.bindings.prepareGeneration(clone(plan), clone(input), reservation, {
				captured: id.captured,
				signal,
				readHuman: control.readHuman,
				sourceFiles: clone(files),
				referenceBindings
			});
			check();
			await control.assertCurrent?.();
			check();
			exact(prepared, ["preparation", "preparationBinding"]);
			if (!object(prepared.preparation) || !object(prepared.preparationBinding)) fail("PREPARATION_BINDING_INVALID");
			exact(prepared.preparationBinding, ["providerBinding", "roleBindings"]);
			const { preparation } = prepared;
			const preparationPath = preparation.preparation_path;
			const preparationSha256 = preparation.preparation_sha256;
			const generationDigest = preparation.generation_digest;
			const durableJobId = preparation.durable_job_id, durableRevision = preparation.durable_revision;
			if (typeof preparationPath !== "string" || typeof preparationSha256 !== "string" || typeof generationDigest !== "string" || !/^[a-f0-9]{64}$/.test(preparationSha256) || !/^[a-f0-9]{64}$/.test(generationDigest) || typeof durableJobId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(durableJobId) || typeof durableRevision !== "number" || !Number.isSafeInteger(durableRevision) || durableRevision < 1) fail("PREPARATION_BINDING_INVALID");
			canonicalJson(prepared);
			preparationReturned = true;
			const preparationBinding = {
				...clone(prepared.preparationBinding),
				schemaVersion: 1,
				task: {
					sessionId: input.task.sessionId,
					taskId: input.task.taskId
				},
				cwd: session.cwd,
				workId: reservation.workId,
				version: reservation.version,
				operationId: reservation.operationId,
				reservationId: reservation.reservationId,
				requestDigest,
				preparationPath,
				preparationSha256,
				generationDigest,
				durableJobId,
				durableRevision
			};
			canonicalJson(preparationBinding);
			await current();
			await ingest("progress", {
				stage: "prepared",
				preparation,
				preparationBinding
			});
			await current();
			return clone(preparation);
		} catch (error) {
			await ingest(preparationReturned ? "diagnostic" : "failed", { code: preparationReturned ? "PREPARATION_COMMIT_UNKNOWN" : "PREPARATION_FAILED" }).catch(() => {});
			throw error;
		}
	}
	/** Re-render an exact granted work version through the same version allocator. */
	repairWork(request, bound, caller, control) {
		const operation = this.repairWorkInternal(request, bound, caller, control);
		this.operations.add(operation);
		operation.finally(() => this.operations.delete(operation)).catch(() => {});
		return operation;
	}
	async repairWorkInternal(request, bound, caller, control) {
		const id = this.identity(), signal = control.signal ? AbortSignal.any([control.signal, this.controller.signal]) : this.controller.signal;
		if (request.ownerEpoch !== id.ownerEpoch) fail("MEMBER_CHANGED");
		if (!this.bindings.reserveExecution || !this.bindings.ingestExecution || !safeText(request.operationId)) fail("EXECUTION_BINDING_UNAVAILABLE");
		if (bound.reservation.workId !== request.workId || bound.reservation.version !== request.version) fail("EXECUTION_BINDING_UNAVAILABLE");
		if (bound.ingestMemoTimedOut && request.operationId === bound.reservation.operationId) fail("EXECUTION_ALREADY_RESERVED");
		const coverTitles = request.action === "reviseSubtitle" ? request.coverTitles : void 0;
		const musicDraft = request.action === "reviseSubtitle" && request.draftRefs !== void 0;
		const editsSubtitles = request.action === "reviseSubtitle" && Array.isArray(request.replacements) && request.replacements.length > 0;
		if (request.action === "reviseSubtitle" && (!Array.isArray(request.replacements) || request.replacements.length > 500 || !editsSubtitles && !musicDraft && !coverTitles)) fail("INVALID_REQUEST");
		if (musicDraft && request.draftRefs?.length !== 1) fail("MUSIC_DRAFT_MISMATCH");
		if (coverTitles) {
			exact(coverTitles, ["title", "subtitle"]);
			if (!Object.keys(coverTitles).length) fail("INVALID_REQUEST");
			for (const key of ["title", "subtitle"]) if (coverTitles[key] !== void 0) validateContentText(coverTitles[key], "request.coverTitles." + key, true, request.recoveryOnly === true);
		}
		const coverRevision = request.action === "repair" ? request.coverRevision : void 0;
		if (coverRevision !== void 0) {
			exact(coverRevision, [
				"title",
				"subtitle",
				"frameSeconds",
				"editedCover",
				"platformCopy"
			]);
			if (request.action !== "repair" || request.targets?.some((target) => target.kind !== "cover")) fail("INVALID_REQUEST");
			for (const key of ["title", "subtitle"]) if (coverRevision[key] !== void 0) validateContentText(coverRevision[key], "request.coverRevision." + key, true, request.recoveryOnly === true);
			if (coverRevision.frameSeconds !== void 0 && (!Number.isFinite(coverRevision.frameSeconds) || coverRevision.frameSeconds < 0)) fail("INVALID_REQUEST");
		}
		if (coverRevision?.platformCopy !== void 0) {
			validatePlatformCopy(coverRevision.platformCopy);
			const title = coverRevision.platformCopy.wechat_channels?.title;
			if (!request.recoveryOnly && title !== void 0 && wechatShortTitleIssue(title)) invalidField("request.coverRevision.platformCopy.wechat_channels.title", "视频号短标题至少需要 6 个可见字符（空白不计），不得含标点。总宽度最多折合 16 个汉字或 32 个半角 ASCII 字符", title);
		}
		if ((coverRevision?.editedCover || coverRevision?.platformCopy !== void 0) && !bound.receipt) fail("COVER_BASELINE_REQUIRED");
		if (coverRevision !== void 0 && !bound.receipt && request.action === "repair") return this.repairGeneratedCover(request, bound, id, caller, control, signal);
		const copyOnly = request.action === "repair" && coverRevision?.platformCopy !== void 0 && Object.keys(coverRevision).length === 1 && request.targets === void 0 && !request.draftRefs?.length;
		let mediaBase = bound;
		let subtitleCoverPins;
		const musicOnly = request.action === "repair" && request.musicOnly === true;
		if (musicOnly && (!bound.receipt || request.coverRevision || request.targets || request.draftRefs?.length !== 1)) fail("INVALID_REQUEST");
		const rebuildWithSavedCovers = request.action === "repair" && !musicOnly && !coverRevision && request.targets === void 0 && !request.draftRefs?.length && object(bound.snapshot) && Array.isArray(bound.snapshot.subtitleCoverPins) && !bound.receipt?.artifacts.some((a) => a.kind === "cover");
		const addCoverTargets = request.action === "repair" && coverRevision !== void 0 && !Object.keys(coverRevision).length && request.targets?.length && !request.draftRefs?.length ? request.targets : void 0;
		if ((request.action === "reviseSubtitle" || musicOnly || rebuildWithSavedCovers || addCoverTargets) && bound.receipt) {
			if (!addCoverTargets && bound.subtitleSourceVersion !== void 0) {
				if (!control.readBase || bound.subtitleSourceVersion >= request.version) fail("COVER_VERSION_BINDING_INVALID");
				mediaBase = await control.readBase(bound.subtitleSourceVersion);
				if (mediaBase.reservation.workId !== request.workId || mediaBase.reservation.version !== bound.subtitleSourceVersion || canonicalJson(mediaBase.task) !== canonicalJson(bound.task)) fail("COVER_VERSION_BINDING_INVALID");
			}
			const snapshot = object(bound.snapshot) ? bound.snapshot : {};
			const saved = snapshot.subtitleCoverPins ?? snapshot.reusedCovers;
			const receipt = bound.receipt;
			const declared = receipt.artifacts.filter((a) => a.kind === "cover").map((a) => ({
				path: resolve(receipt.output_root, a.path),
				sha256: a.sha256,
				platform: a.platform,
				orientation: a.orientation,
				snapshotSha256: receipt.snapshot.sha256
			}));
			const savedFiles = Array.isArray(saved) ? saved : [];
			const existing = [...declared, ...clone(savedFiles)];
			const intersects = addCoverTargets?.some((target) => target.kind === "cover" && existing.some((pin) => {
				if (pin == null) fail("COVER_VERSION_BINDING_INVALID");
				return object(pin) && pin.platform === target.platform && pin.orientation === target.orientation;
			}));
			if (!addCoverTargets || existing.length && !intersects) {
				if (!existing.every((pin) => object(pin) && typeof pin.path === "string" && typeof pin.sha256 === "string")) fail("COVER_VERSION_BINDING_INVALID");
				for (const pin of existing) {
					if (!bound.artifacts.some((a) => ["image", "cover"].includes(a.kind) && resolve(bound.cwd, a.path) === pin.path && a.sha256 === pin.sha256)) fail("COVER_VERSION_BINDING_INVALID");
					await pinnedFile(pin, true);
				}
				subtitleCoverPins = existing;
			}
		}
		const { task, input, source, content, sourceBinding, ingest, composition, access: readAccess, retainInputs: retainWorkInputs, proofread, revisionPlan, coverSource, reusedCovers } = await this.readWork(mediaBase, id, caller, control, signal, editsSubtitles, false, coverRevision !== void 0, coverRevision?.frameSeconds, request.action === "repair" ? request.targets : [], copyOnly ? "copy" : coverRevision?.editedCover ? "upload" : musicOnly || musicDraft && !editsSubtitles ? "music" : void 0);
		let original = null;
		if (!copyOnly && !coverRevision?.editedCover && coverSource?.originalRequest && !coverSource.image) {
			const origin = readCoverSourceAccess(await this.evidenceJson(coverSource.originalRequest, id));
			if (!origin) fail("COVER_FRAME_MAPPING_UNAVAILABLE");
			if (!(coverSource.master ? coverSource.master.path === origin.source.path && coverSource.master.sha256 === origin.source.sha256 : coverSource.editing && canonicalJson((await this.evidenceJson(coverSource.editing, id)).source) === canonicalJson(origin.source))) fail("COVER_FRAME_MAPPING_UNAVAILABLE");
			original = origin;
		}
		const access = async (verifyBytes = true) => {
			await readAccess(verifyBytes);
			if (original) await this.inputAccess(original, id, void 0, false, verifyBytes);
		};
		const retainInputs = async (retained) => {
			await retainWorkInputs(retained);
			if (original) await this.inputAccess(original, retained, void 0, false, false);
		};
		let targets = request.action === "repair" ? request.targets ?? input.snapshot.targets : revisionPlan || !editsSubtitles || musicDraft && !input.editing && !input.clip && source.sha256 === input.source.sha256 ? input.snapshot.targets : input.snapshot.targets.filter((target) => target.kind !== "editing");
		if (coverRevision !== void 0) {
			targets = targets.filter((target) => target.kind === "cover");
			for (const key of ["title", "subtitle"]) if (coverRevision[key] !== void 0) content[key] = coverRevision[key];
			if (coverRevision.frameSeconds !== void 0) source.frameSeconds = coverRevision.frameSeconds;
			if (coverRevision.platformCopy !== void 0) {
				const currentCopy = content.platformCopy;
				if (!copyOnly && (!currentCopy || Object.keys(coverRevision.platformCopy).some((platform) => !Object.hasOwn(currentCopy, platform)))) fail("INVALID_REQUEST");
				content.platformCopy = {
					...currentCopy,
					...clone(coverRevision.platformCopy)
				};
				if (coverRevision.platformCopy.wechat_channels !== void 0) delete content.wechatTitleDraft;
				validatePlatformCopy(content.wechatTitleDraft ? coverRevision.platformCopy : content.platformCopy);
			}
		}
		const editedCover = coverRevision?.editedCover && request.action === "repair" ? await this.prepareEditedCover(request, bound, id, caller, access) : void 0;
		if (editedCover) content.editedCover = editedCover.value;
		const retainSubtitlePlan = musicOnly || !editsSubtitles && request.action === "reviseSubtitle" || revisionPlan || !bound.receipt;
		let subtitleRevision = retainSubtitlePlan && input.subtitleRevision ? clone(input.subtitleRevision) : void 0;
		let cueEdits = retainSubtitlePlan && !coverRevision ? input.snapshot.cueEdits : void 0;
		let authoredCueRevision;
		let revisionStyles = input.snapshot.styles;
		if (subtitleCoverPins && !addCoverTargets) {
			targets = targets.filter((target) => target.kind !== "cover");
			if (mediaBase !== bound) {
				delete content.platformCopy;
				delete content.wechatTitleDraft;
				if (object(bound.snapshot) && object(bound.snapshot.content)) {
					for (const key of [
						"title",
						"subtitle",
						"platformCopy"
					]) if (bound.snapshot.content[key] !== void 0) Object.assign(content, { [key]: clone(bound.snapshot.content[key]) });
					if (bound.snapshot.content.wechatTitleDraft === true) content.wechatTitleDraft = true;
				}
			}
			if (coverTitles && subtitleCoverPins.length) {
				const coverVersion = bound.coverSourceVersion ?? request.version;
				const owner = coverVersion === request.version ? bound : await control.readBase?.(coverVersion);
				if (!owner?.receipt || owner.reservation.version !== coverVersion || coverVersion > request.version || owner.reservation.workId !== request.workId || canonicalJson(owner.task) !== canonicalJson(task) || !object(owner.snapshot)) fail("COVER_VERSION_BINDING_INVALID");
				const baseline = owner.snapshot;
				revisionStyles = {
					...input.snapshot.styles,
					covers: clone(baseline.styles.covers)
				};
				for (const key of ["title", "subtitle"]) if (baseline.content[key] !== void 0) content[key] = baseline.content[key];
				if (baseline.source.sha256 === source.sha256) if (baseline.source.frameSeconds === void 0) delete source.frameSeconds;
				else source.frameSeconds = baseline.source.frameSeconds;
				else {
					const editPin = baseline.coverSource?.editing, resultPin = owner.receipt.facts?.rendererResult;
					if (!editPin || !resultPin || resultPin.path !== "render-result.json") fail("COVER_FRAME_MAPPING_UNAVAILABLE");
					const edit = await this.evidenceJson(editPin, id);
					const result = await this.evidenceJson({
						...resultPin,
						path: resolve(owner.receipt.output_root, resultPin.path)
					}, id);
					const frame = result.cleanCoverFrame ?? edit.cleanCoverFrame;
					const rate = object(edit.comparison) ? edit.comparison.frameRate : void 0;
					if (result.requestSha256 !== owner.receipt.request_sha256 || result.sourceSha256 !== baseline.source.sha256 || !object(edit.source) || edit.source.sha256 !== source.sha256 || !object(frame) || typeof frame.sourceFrame !== "number" || !Number.isSafeInteger(frame.sourceFrame) || frame.sourceFrame < 0 || typeof rate !== "string" || !/^[1-9][0-9]*(?:\/[1-9][0-9]*)?$/u.test(rate)) fail("COVER_FRAME_MAPPING_UNAVAILABLE");
					const [numerator, denominator = "1"] = rate.split("/");
					source.frameSeconds = frame.sourceFrame * Number(denominator) / Number(numerator);
				}
				Object.assign(content, coverTitles);
				targets.push(...subtitleCoverPins.map((pin) => validateTarget({
					kind: "cover",
					platform: pin.platform,
					orientation: pin.orientation
				})));
				subtitleCoverPins = void 0;
			} else if (coverTitles) Object.assign(content, coverTitles);
		}
		if ((musicOnly || musicDraft) && !targets.some((t) => t.kind === "editing")) fail("WORK_MUSIC_BASELINE_UNAVAILABLE");
		if (request.action === "reviseSubtitle" && editsSubtitles) {
			if (!proofread) fail("INVALID_REQUEST");
			const indices = /* @__PURE__ */ new Set();
			const sentences = request.replacements[0]?.endWordIndex !== void 0;
			const changes = new Map((revisionPlan?.replacements ?? []).map((item) => [item.wordIndex, item.text]));
			if (sentences && input.subtitleDisplay?.basis === "AUTHORED_CUES" && Array.isArray(input.content.subtitleCues) && input.content.subtitleCues.length) {
				const subtitleTarget = targets.find((target) => target.kind === "subtitle");
				if (!subtitleTarget) fail("SUBTITLE_CUE_TIMELINE_INVALID");
				const limit = Math.min(12, getStyle(input.snapshot.styles, subtitleTarget).maxCharsPerLine);
				for (const item of request.replacements) if (item.text !== "" && Array.from(item.text).length > limit) fail("INVALID_SUBTITLE_CUE_EDIT");
				let rawWords = content.transcripts?.length && content.wav ? (await this.readTranscriptWords(content.transcripts, content.wav, (path) => readFile(path, { flag: readFlags }), access)).words : null;
				if (!rawWords && request.replacements.some((item) => object(item) && item.split !== void 0)) {
					const evidence = await this.authoredSourceWords(mediaBase, control, source, access);
					if (!evidence.ok) fail(evidence.code);
					rawWords = evidence.words;
				}
				const sourceWords = rawWords ? rawWords.map((word, wordIndex) => ({
					wordIndex,
					text: word.text ?? word.word ?? "",
					start: word.start ?? word.startSeconds ?? NaN,
					end: word.end ?? word.endSeconds ?? NaN
				})) : null;
				let sealedSegments = null;
				if (request.replacements.some((item) => object(item) && item.split !== void 0)) {
					const parentReceipt = mediaBase.receipt ?? fail("SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE");
					if (!Array.isArray(parentReceipt.artifacts)) fail("SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE");
					const editingEvidence = parentReceipt.artifacts.filter((item) => item.kind === "receipt" && item.role === "editing");
					const artifact = editingEvidence[0];
					if (editingEvidence.length !== 1 || !artifact) fail("SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE");
					const document = await this.evidenceJson({
						...artifact,
						path: resolve(parentReceipt.output_root, artifact.path)
					}, id);
					sealedSegments = Array.isArray(document.segments) ? document.segments : null;
				}
				const frameRate = input.snapshot.ingest?.clock.frameRate;
				const sourceFps = object(frameRate) && Number.isFinite(frameRate.numerator) && Number.isFinite(frameRate.denominator) && frameRate.denominator > 0 ? frameRate.numerator / frameRate.denominator : NaN;
				const revised = reviseAuthoredCues({
					cues: input.content.subtitleCues,
					replacements: request.replacements,
					wordIndices: revisionPlan?.wordIndices ?? null,
					sourceWords,
					segments: sealedSegments,
					sourceFps
				});
				if (!revised.ok) fail(revised.code);
				content.subtitleCues = revised.cues;
				authoredCueRevision = {
					baseReservationId: mediaBase.reservation.reservationId,
					baseRequestDigest: mediaBase.requestDigest,
					cuesSha256: styleSha256(content.subtitleCues)
				};
			} else if (sentences) {
				if (!revisionPlan?.cues || input.subtitleDisplay?.basis !== "TRANSCRIPT_WORDS") fail("SUBTITLE_CUE_TIMELINE_INVALID");
				const edits = request.replacements.map((item) => {
					exact(item, [
						"wordIndex",
						"endWordIndex",
						"text"
					]);
					if (typeof item.endWordIndex !== "number") fail("INVALID_REQUEST");
					return {
						wordIndex: item.wordIndex,
						endWordIndex: item.endWordIndex,
						text: item.text
					};
				});
				const words = proofread.words.map((w) => ({
					word: w.text,
					start: w.startSeconds,
					end: w.endSeconds
				}));
				const subtitleTarget = targets.find((target) => target.kind === "subtitle");
				if (!subtitleTarget) fail("SUBTITLE_CUE_TIMELINE_INVALID");
				const style = getStyle(input.snapshot.styles, subtitleTarget);
				projectSubtitleCueEdits(revisionPlan.cues, words, revisionPlan.wordIndices, edits, Math.min(12, style.maxCharsPerLine));
				cueEdits = [...(cueEdits ?? []).filter((old) => !edits.some((edit) => edit.wordIndex <= old.endWordIndex && old.wordIndex <= edit.endWordIndex)), ...edits].sort((a, b) => a.wordIndex - b.wordIndex);
			} else for (const item of request.replacements) {
				exact(item, ["wordIndex", "text"]);
				if (!Number.isSafeInteger(item.wordIndex) || item.wordIndex < 0 || item.wordIndex >= proofread.words.length || indices.has(item.wordIndex) || typeof item.text !== "string" || !item.text.trim() || Array.from(item.text).length > 120 || /[\u0000-\u001f\u007f]/u.test(item.text)) fail("INVALID_REQUEST");
				indices.add(item.wordIndex);
				const index = revisionPlan ? revisionPlan.wordIndices[item.wordIndex] : item.wordIndex;
				if (index === void 0) fail("SUBTITLE_CUE_TIMELINE_INVALID");
				changes.set(index, item.text);
			}
			if (!sentences && cueEdits?.length) {
				cueEdits = reconcileSubtitleCueWords(cueEdits, request.replacements, proofread.words.map((word) => word.text));
				const target = targets.find((item) => item.kind === "subtitle");
				if (!target || cueEdits.some((row) => Array.from(row.text).length > Math.min(12, getStyle(input.snapshot.styles, target).maxCharsPerLine))) fail("INVALID_SUBTITLE_CUE_EDIT");
			}
			if (changes.size > 1e3) fail("INVALID_REQUEST");
			if (content.subtitleCues?.length) content.subtitleCues = content.subtitleCues.map((cue, index) => {
				const text = changes.get(index);
				if (text === void 0) return cue;
				if (!cue.layers) return {
					...cue,
					text
				};
				const [layer] = cue.layers;
				if (cue.layers.length !== 1 || !layer) fail("SUBTITLE_MULTITRACK_REQUIRES_FULL_PLAN");
				return {
					...cue,
					text,
					layers: [{
						...layer,
						text
					}]
				};
			});
			else if (changes.size) subtitleRevision = {
				originalMaster: {
					path: source.path,
					sha256: source.sha256
				},
				baseTranscriptRefs: clone(content.transcripts ?? fail("TRANSCRIPT_NOT_AVAILABLE")),
				replacements: [...changes].sort(([a], [b]) => a - b).map(([wordIndex, text]) => ({
					wordIndex,
					text
				}))
			};
			if (!targets.some((target) => target.kind === "subtitle")) targets = [...targets, { kind: "subtitle" }];
		}
		const dialoguePlan = retainSubtitlePlan && input.snapshot.dialoguePlan ? clone(input.snapshot.dialoguePlan) : void 0;
		if (dialoguePlan?.dialogue) dialoguePlan.dialogue.operationId = request.operationId;
		if (dialoguePlan?.dialogue && !musicOnly) {
			const dialogue = dialoguePlan.dialogue;
			const { words } = await this.readTranscriptWords(content.transcripts, content.wav, (path) => readFile(path, { flag: readFlags }), access);
			const old = new Map(dialogue.corrections.map((c) => [c.wordIndex, c]));
			dialogue.contextProposalCount ??= dialogue.corrections.filter((c) => c.evidence.kind === "CONTEXT_ONLY" && c.text !== c.originalText).length;
			dialogue.corrections = (subtitleRevision?.replacements ?? (!bound.receipt ? dialogue.corrections.map((c) => ({
				wordIndex: c.wordIndex,
				text: c.text
			})) : [])).map((change) => {
				const previous = old.get(change.wordIndex);
				return previous?.text === change.text && (!bound.receipt || input.subtitleRevision?.replacements.some((c) => c.wordIndex === change.wordIndex && c.text === change.text)) ? previous : {
					wordIndex: change.wordIndex,
					originalText: words[change.wordIndex]?.text ?? fail("TRANSCRIPT_REVISION_MISMATCH"),
					text: change.text,
					evidence: {
						kind: "EXPLICIT_REVISION",
						note: "已授权作品字幕修订请求；未声明已听辨音频"
					}
				};
			});
			for (const previous of old.values()) if (previous.evidence.kind === "CONTEXT_ONLY" && !dialogue.corrections.some((c) => c.wordIndex === previous.wordIndex)) dialogue.corrections.push(previous);
		}
		if (!Array.isArray(targets) || !targets.length && !copyOnly) fail("INVALID_STYLE");
		targets.forEach(validateTarget);
		const workActionRequest = copyJson({
			action: request.action,
			workId: request.workId,
			version: request.version,
			operationId: request.operationId,
			...request.outputDirectory === void 0 ? {} : { outputDirectory: request.outputDirectory },
			...request.action === "reviseSubtitle" ? {
				replacements: clone(request.replacements),
				...coverTitles ? { coverTitles: clone(coverTitles) } : {},
				...musicDraft ? { draftRefs: clone(request.draftRefs) } : {}
			} : {
				...Object.hasOwn(request, "draftRefs") ? { draftRefs: clone(request.draftRefs) } : {},
				...musicOnly ? { musicOnly: true } : {},
				...Object.hasOwn(request, "targets") ? { targets: clone(request.targets) } : {},
				...coverRevision === void 0 ? {} : { coverRevision: clone(coverRevision) }
			}
		});
		const inheritedEditing = musicOnly || musicDraft ? void 0 : coverRevision !== void 0 ? null : !bound.receipt ? input.editing : revisionPlan ? request.action === "reviseSubtitle" || !request.draftRefs?.length ? revisionPlan.editing : void 0 : subtitleRevision ? null : void 0;
		const segmentFrames = revisionPlan?.segments;
		const sealedFrames = segmentFrames && sealedFrameRanges(segmentFrames);
		const revisionEditing = inheritedEditing?.selection && sealedFrames ? {
			...inheritedEditing,
			selection: {
				...inheritedEditing.selection,
				frameRanges: sealedFrames
			}
		} : inheritedEditing;
		const producerBase = mediaBase.receipt ? mediaBase : bound;
		const producerReceipt = producerBase.receipt;
		const producerRequestFileSha256 = producerReceipt?.facts?.requestFileSha256;
		const producerSnapshot = object(producerBase.snapshot) ? producerBase.snapshot : null;
		const historicalProducer = !(mediaBase.receipt?.facts?.asr ?? (!mediaBase.receipt && object(bound.snapshot) ? bound.snapshot.asr : void 0)) && producerReceipt && typeof producerRequestFileSha256 === "string" && ingest ? await (async () => {
			const original = await this.sealedRenderRequest({
				path: join(producerReceipt.output_root, "render-request.json"),
				sha256: producerRequestFileSha256
			}, id);
			if (original.requestSha256 !== producerReceipt.request_sha256 || !producerSnapshot || canonicalJson(original.snapshot.rendererIdentity) !== canonicalJson(producerSnapshot.rendererIdentity) || canonicalJson(original.ingest ?? null) !== canonicalJson(ingest)) fail("RENDER_REQUEST_CHANGED");
			const producer = sealedProducer(original.snapshot, original.runtime);
			return {
				rendererIdentity: clone(producer.rendererIdentity),
				runtime: clone(producer.runtime)
			};
		})() : void 0;
		const payload = await this.render({
			action: "render",
			ownerEpoch: request.ownerEpoch,
			operationId: request.operationId,
			task,
			...coverRevision === void 0 && input.lockedDialogue ? { lockedDialogue: input.lockedDialogue } : {},
			...request.recoveryOnly ? { recoveryOnly: true } : {},
			draftRefs: request.draftRefs ?? [],
			targets: clone(targets),
			content: {},
			source: {
				path: source.path,
				sha256: source.sha256
			},
			redoOfVersion: request.version,
			...request.outputDirectory === void 0 ? {} : { outputDirectory: request.outputDirectory }
		}, id, caller, signal, {
			defaultsRevision: input.snapshot.defaultsRevision,
			styles: frozenStyles(revisionStyles, targets),
			source,
			...historicalProducer ? { historicalProducer } : {},
			coverSource,
			reusedCovers,
			subtitleCoverPins,
			...coverRevision === void 0 && input.pauseAsr ? { pauseAsr: input.pauseAsr } : {},
			...coverRevision !== void 0 ? { publicationVideo: {
				workId: bound.reservation.workId,
				version: bound.reservation.version,
				path: source.path,
				sha256: source.sha256
			} } : {},
			...ingest ? { ingest } : {},
			...composition ? { composition } : {},
			...sourceBinding ? { sourceBinding } : {},
			content,
			...coverRevision === void 0 && input.clip ? { clip: clone(input.clip) } : {},
			editing: revisionEditing,
			...cueEdits?.length ? { cueEdits } : {},
			...subtitleRevision ? { subtitleRevision } : {},
			...authoredCueRevision ? { authoredCueRevision: {
				...authoredCueRevision,
				actionSha256: styleSha256(workActionRequest)
			} } : {},
			...dialoguePlan ? { dialoguePlan } : {},
			...coverRevision === void 0 && (mediaBase.receipt?.facts?.asr ?? (!mediaBase.receipt && object(bound.snapshot) ? bound.snapshot.asr : void 0)) ? { asr: clone(mediaBase.receipt?.facts?.asr ?? bound.snapshot.asr) } : {},
			workActionRequest,
			assertCurrent: editedCover ? async (bytes) => {
				await access(bytes);
				await editedCover.check(bytes);
			} : access,
			retainInputs: editedCover ? async (retained) => {
				await retainInputs(retained);
				await editedCover.retain(retained);
			} : retainInputs
		});
		await access();
		if (payload.action !== "render") fail("RENDER_FAILED");
		return payload.render;
	}
	/** Safe word indices for exactly the transcript sequence consumed by reviseSubtitle. */
	proofreadWork(bound, caller, control) {
		const operation = (async () => {
			const id = this.identity(), signal = control.signal ? AbortSignal.any([control.signal, this.controller.signal]) : this.controller.signal;
			if (control.readSourceSession) id.readOnlySource = {
				sessionId: bound.task.sessionId,
				session: control.readSourceSession
			};
			const work = await this.readWork(bound, id, caller, control, signal, true, true);
			await work.access();
			return work.proofread ?? fail("TIMELINE_NOT_VERIFIED");
		})();
		this.operations.add(operation);
		operation.finally(() => this.operations.delete(operation)).catch(() => {});
		return operation;
	}
	/**
	* Sealed transcript words of this work's own version chain root, or an explicit reason.
	* The root must belong to the same work and the same source; a pure text edit never calls this.
	*/
	async authoredSourceWords(base, control, source, access) {
		if (!control.readBase) return {
			ok: false,
			code: "SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE"
		};
		let version = base;
		const seen = new Set([base.reservation.version]);
		for (;;) {
			const snapshot = object(version.snapshot) ? version.snapshot : {};
			const declared = typeof snapshot.redoOfVersion === "number" ? snapshot.redoOfVersion : version.receipt?.redo_of_version;
			if (declared === null || declared === void 0) break;
			if (!Number.isSafeInteger(declared) || declared < 1 || declared >= version.reservation.version || seen.has(declared)) return {
				ok: false,
				code: "SUBTITLE_SPLIT_EVIDENCE_VERSION_MISMATCH"
			};
			const prior = await control.readBase(declared);
			if (prior.reservation.workId !== base.reservation.workId || prior.reservation.version !== declared || canonicalJson(prior.task) !== canonicalJson(base.task)) return {
				ok: false,
				code: "SUBTITLE_SPLIT_EVIDENCE_VERSION_MISMATCH"
			};
			seen.add(declared);
			version = prior;
		}
		const root = object(version.snapshot) ? version.snapshot : {};
		const rootContent = object(root.content) ? root.content : {};
		const rootSource = object(root.source) ? root.source : {};
		const isSourceFile = (value) => object(value) && typeof value.path === "string" && typeof value.sha256 === "string";
		if (!Array.isArray(rootContent.transcripts) || !rootContent.transcripts.length || !rootContent.transcripts.every(isSourceFile) || !isSourceFile(rootContent.wav)) return {
			ok: false,
			code: "SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE"
		};
		if (!("sha256" in source) || typeof source.sha256 !== "string" || rootSource.sha256 !== source.sha256) return {
			ok: false,
			code: "SUBTITLE_SPLIT_EVIDENCE_SOURCE_MISMATCH"
		};
		try {
			const { words } = await this.readTranscriptWords(rootContent.transcripts, rootContent.wav, (path) => readFile(path, { flag: readFlags }), access);
			return {
				ok: true,
				words
			};
		} catch (error) {
			const code = typeof error === "object" && error !== null && "code" in error ? error.code : void 0;
			return {
				ok: false,
				code: typeof code === "string" && /^[A-Z0-9_]{1,100}$/.test(code) ? code : "SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE"
			};
		}
	}
	/**
	* Word-level read projection for a delivered version sealed as authored whole sentences.
	* The renderer's final subtitle document carries one synthetic word per sealed sentence, so a
	* card that reads it can never offer an intra-sentence cut. An unavailable evidence chain is
	* reported as an explicit reason; text editing stays available either way.
	*/
	authoredCueTimeline(bound, caller, control) {
		const id = this.identity(), signal = control.signal ? AbortSignal.any([control.signal, this.controller.signal]) : this.controller.signal;
		if (control.readSourceSession) id.readOnlySource = {
			sessionId: bound.task.sessionId,
			session: control.readSourceSession
		};
		const scope = openPinScope(id, caller, bound.task.sessionId);
		const operation = pinScopes.run(scope, async () => {
			const work = await this.readWork(bound, id, caller, control, signal, true, true);
			await work.access();
			const receipt = bound.receipt;
			if (!receipt || !Object.is(receipt.schema_version, "baishang-video-settings-render.v1") || receipt.session_id !== bound.task.sessionId || receipt.task_id !== bound.task.taskId || receipt.work_id !== bound.reservation.workId || receipt.version !== bound.reservation.version || !object(receipt.snapshot)) fail("TIMELINE_NOT_VERIFIED");
			const input = work.input;
			if (input.subtitleDisplay?.basis !== "AUTHORED_CUES" || !Array.isArray(input.content.subtitleCues) || !input.content.subtitleCues.length) fail("SUBTITLE_CUE_TIMELINE_INVALID");
			if (!Array.isArray(receipt.artifacts)) fail("TIMELINE_NOT_VERIFIED");
			const artifacts = receipt.artifacts;
			const pick = (kind, role) => {
				const matches = artifacts.filter((item) => item.kind === kind && item.role === role);
				const artifact = matches[0];
				if (matches.length !== 1 || !artifact) fail("TIMELINE_NOT_VERIFIED");
				return artifact;
			};
			const final = pick("video", "final-video"), subtitle = pick("transcript", "final-subtitle");
			const mapped = pick("transcript", "mapped-transcript"), editing = pick("receipt", "editing");
			const read = (artifact) => this.evidenceJson({
				...artifact,
				path: resolve(receipt.output_root, artifact.path)
			}, id);
			const data = await read(subtitle);
			const binding = object(data.binding) ? data.binding : {};
			const pin = object(binding.snapshot) ? binding.snapshot : {};
			if (data.schemaVersion !== 1 || data.status !== "SUBTITLE_DATA_NOT_QC" || data.videoSha256 !== final.sha256 || binding.requestSha256 !== receipt.request_sha256 || pin.id !== receipt.snapshot.id || pin.sha256 !== receipt.snapshot.sha256 || !Array.isArray(data.cues) || !data.cues.length) fail("TIMELINE_NOT_VERIFIED");
			const transcript = await read(mapped);
			if (transcript.provenance !== "AUTHORED_TIMED_SUBTITLES_NOT_ASR" || transcript.asr_run !== false || canonicalJson(transcript.authored_cues) !== canonicalJson(input.content.subtitleCues)) fail("SUBTITLE_CUE_TIMELINE_INVALID");
			const evidenceDocument = await read(editing);
			const rate = input.snapshot.ingest?.clock.frameRate;
			const sourceFps = object(rate) && Number.isFinite(rate.numerator) && Number.isFinite(rate.denominator) && rate.denominator > 0 ? rate.numerator / rate.denominator : NaN;
			const words = await this.authoredSourceWords(bound, control, work.source, () => work.access());
			return deriveAuthoredCueTimeline({
				outputCues: data.cues,
				authoredCues: input.content.subtitleCues,
				sourceWords: words.ok ? words.words.map((word) => ({
					wordIndex: word.wordIndex,
					text: word.text,
					start: word.startSeconds,
					end: word.endSeconds
				})) : null,
				segments: Array.isArray(evidenceDocument.segments) ? evidenceDocument.segments : null,
				sourceFps,
				evidenceReason: words.ok ? void 0 : words.code
			});
		});
		this.operations.add(operation);
		operation.finally(() => {
			this.operations.delete(operation);
			scope.dispose();
		}).catch(() => {});
		return operation;
	}
	/** Host report authority only: recheck source grants without another ingest/probe. */
	assertReportSource(input, caller, control) {
		const operation = (async () => {
			const id = this.identity(), signal = control.signal ? AbortSignal.any([control.signal, this.controller.signal]) : this.controller.signal;
			const check = async () => {
				id.check();
				signal.throwIfAborted();
				await control.assertCurrent();
				id.check();
				signal.throwIfAborted();
			};
			await check();
			if (control.readSourceSession) id.readOnlySource = {
				sessionId: input.snapshot.sessionId,
				session: control.readSourceSession
			};
			if (input.mode !== "final" || input.snapshot.ownerKey !== id.ownerKey || !input.snapshot.sessionId) fail("SOURCE_NOT_AUTHORIZED");
			const binding = input.snapshot.sourceBinding;
			if (!binding || !("sourceId" in binding || "sessionId" in binding)) fail("SOURCE_NOT_AUTHORIZED");
			const session = this.owned(id, input.snapshot.sessionId, false);
			if (caller && this.owned(id, caller.sessionId, false).cwd !== session.cwd) fail("TASK_NOT_OWNED");
			await this.inputAccess(input, id, void 0, true, control.verifyBytes !== false);
			await check();
		})();
		this.operations.add(operation);
		operation.finally(() => this.operations.delete(operation)).catch(() => {});
		return operation;
	}
	async prepareEditedCover(request, bound, id, caller, access) {
		const changes = request.coverRevision, uploads = changes?.editedCover, refs = request.draftRefs, targets = request.targets;
		if (caller?.tool || !changes || Object.keys(changes).join() !== "editedCover" || !uploads || Object.keys(uploads).sort().join() !== "imageReceiptId,projectReceiptId" || !Object.values(uploads).every((value) => safeText(value) && value.length <= 256) || uploads.imageReceiptId === uploads.projectReceiptId || refs?.length !== 1 || !safeText(refs[0]?.draftId) || !Number.isSafeInteger(refs[0].version) || refs[0].version < 1 || targets?.length !== 1 || targets[0]?.kind !== "cover" || !this.bindings.resolveEditedCover || !this.bindings.captureUploadAuthority) fail("COVER_BINDING_INVALID");
		const target = targets[0], covers = (bound.inheritedEditorCovers ?? bound.receipt?.artifacts)?.filter((item) => item.kind === "cover" && item.platform === target.platform && item.orientation === target.orientation);
		const cover = covers?.[0];
		if (covers?.length !== 1 || !cover) fail("COVER_BASELINE_REQUIRED");
		if (!("width" in cover) || !("height" in cover) || !Number.isSafeInteger(cover.width) || !Number.isSafeInteger(cover.height)) fail("COVER_BINDING_INVALID");
		const base = {
			path: resolve((bound.receipt ?? fail("COVER_BASELINE_REQUIRED")).output_root, cover.path),
			sha256: cover.sha256
		};
		if (!bound.artifacts.some((item) => item.sha256 === base.sha256 && resolve(bound.cwd, item.path) === base.path)) fail("COVER_BINDING_INVALID");
		const expected = {
			ownerEpoch: request.ownerEpoch,
			sessionId: bound.task.sessionId,
			taskId: bound.task.taskId,
			workId: request.workId,
			workVersion: request.version,
			draftId: refs[0].draftId,
			draftVersion: refs[0].version,
			sourceSha256: cover.sha256,
			target: {
				platform: target.platform,
				orientation: target.orientation
			},
			canvas: {
				width: cover.width,
				height: cover.height
			}
		};
		const grants = Object.values(uploads).map((receiptId) => this.bindings.captureUploadAuthority?.(bound.task.sessionId, receiptId) ?? fail("COVER_BINDING_INVALID"));
		const current = async () => {
			id.check();
			await access(false);
			grants.forEach((grant) => {
				grant.check();
			});
			id.check();
		};
		await current();
		this.bindings.assertContentReadPath(base.path);
		await pinnedFile(base, true);
		await current();
		const value = await this.bindings.resolveEditedCover(bound.task.sessionId, uploads, expected);
		if (canonicalJson(value.binding) !== canonicalJson(expected)) fail("COVER_BINDING_INVALID");
		await current();
		const check = async (verifyBytes = true) => {
			await current();
			if (verifyBytes) for (const pin of [
				base,
				value.image,
				value.project
			]) {
				this.bindings.assertContentReadPath(pin.path);
				await pinnedFile(pin, true);
				await current();
			}
		};
		await check();
		return {
			value,
			check,
			retain: async (retained) => {
				retained.check();
				for (const receiptId of Object.values(uploads)) retained.retainUpload?.({
					sessionId: bound.task.sessionId,
					receiptId
				});
				await current();
				retained.check();
			}
		};
	}
	/** A delivered provider video needs no render receipt or original ASR to receive its first cover. */
	async repairGeneratedCover(request, bound, id, caller, control, signal) {
		const task = clone(bound.task), changes = request.coverRevision ?? fail("INVALID_REQUEST");
		checkTask(task);
		const prior = bound.snapshot;
		const videos = bound.artifacts.filter((item) => item.kind === "video");
		const [video] = videos;
		if (bound.reservation.status !== "COMPLETED" || videos.length !== 1 || !video || !prior || typeof prior.topic !== "string") fail("VIDEO_NOT_READY");
		const frameSeconds = changes.frameSeconds ?? prior.cover?.frameSeconds;
		const source = {
			path: resolve(bound.cwd, video.path),
			sha256: video.sha256,
			kind: "video",
			...frameSeconds === void 0 ? {} : { frameSeconds }
		};
		const title = changes.title ?? prior.cover?.title;
		if (typeof title !== "string" || !title.trim()) fail("COVER_TITLE_REQUIRED");
		const subtitle = changes.subtitle ?? prior.cover?.subtitle;
		const content = {
			title,
			...subtitle === void 0 ? {} : { subtitle }
		};
		const access = async (verifyBytes = true) => {
			id.check();
			signal.throwIfAborted();
			await control.assertCurrent();
			id.check();
			signal.throwIfAborted();
			if (this.owned(id, task.sessionId).cwd !== bound.cwd || caller && this.owned(id, caller.sessionId).cwd !== bound.cwd) fail("TASK_NOT_OWNED");
			this.bindings.assertContentReadPath(source.path);
			if (verifyBytes) await pinnedFile(source, true);
			await control.assertCurrent();
			id.check();
			signal.throwIfAborted();
		};
		await access();
		const targets = request.targets ?? [{
			kind: "cover",
			platform: "douyin",
			orientation: "vertical"
		}];
		if (!targets.length || targets.some((target) => target.kind !== "cover")) fail("INVALID_REQUEST");
		targets.forEach(validateTarget);
		const frozen = await this.store.update(id.ownerKey, id.check, async (state) => {
			const record = await this.task(state, id, task, caller);
			return this.taskStyles(record, id, caller, void 0, targets);
		});
		await access();
		const { ownerEpoch: _owner, recoveryOnly: _recovery, ...workFields } = request;
		const workActionRequest = copyJson(workFields);
		const payload = await this.render({
			action: "render",
			ownerEpoch: request.ownerEpoch,
			operationId: request.operationId,
			task,
			targets,
			...request.recoveryOnly ? { recoveryOnly: true } : {},
			content: {},
			source: {
				path: source.path,
				sha256: source.sha256
			},
			redoOfVersion: request.version,
			draftRefs: request.draftRefs ?? [],
			...request.outputDirectory === void 0 ? {} : { outputDirectory: request.outputDirectory }
		}, id, caller, signal, {
			defaultsRevision: frozen.revision,
			styles: frozen.styles,
			source,
			sourceBinding: { sessionId: task.sessionId },
			content,
			editing: null,
			coverSource: { master: {
				path: source.path,
				sha256: source.sha256
			} },
			publicationVideo: {
				workId: bound.reservation.workId,
				version: bound.reservation.version,
				path: source.path,
				sha256: source.sha256
			},
			workActionRequest,
			assertCurrent: access,
			retainInputs: async (retained) => {
				retained.check();
				await access();
				retained.check();
			}
		});
		await access();
		if (payload.action !== "render") fail("RENDER_FAILED");
		return payload.render;
	}
	/** Recover a failed local input for a different version. The original render claim remains terminal. */
	async readPreFreezeWork(bound, id, caller, control, signal) {
		const { task, reservation } = bound, intent = bound.snapshot;
		if (!control.assertWriterNotPrepared || !object(intent) || bound.artifacts.length || styleSha256(intent) !== bound.requestDigest || canonicalJson(task) !== canonicalJson(intent.task)) fail("EXECUTION_BINDING_UNAVAILABLE");
		const recoveredFields = [
			"asr",
			"content",
			"dialoguePlan",
			"draftRefs",
			"editing",
			"fonts",
			"ingest",
			"redoOfVersion",
			"rendererIdentity",
			"runtime",
			"source",
			"styles",
			"subtitleDisplay",
			"subtitleRevision",
			"targets",
			"task",
			"sourceBinding",
			"outputDirectory",
			"clip"
		];
		if (Object.keys(intent).some((field) => !recoveredFields.includes(field))) fail("EXECUTION_BINDING_UNAVAILABLE");
		const lease = async () => {
			id.check();
			signal.throwIfAborted();
			await control.assertCurrent();
			if (this.owned(id, task.sessionId).cwd !== bound.cwd || caller && this.owned(id, caller.sessionId).cwd !== bound.cwd) fail("TASK_NOT_OWNED");
			const saved = (await this.store.readAuthority(id.ownerKey, () => {
				id.check();
			})).tasks[taskKey(task)];
			if (this.asrOperations.has(this.asrKey(id, task, reservation.operationId)) || !saved || saved.versions.some((v) => v.version === reservation.version) || saved.renderOperations?.[reservation.operationId]?.attempts.at(-1)?.phase !== "EFFECTS_POSSIBLE") fail("EXECUTION_BINDING_UNAVAILABLE");
			if (!control.assertWriterNotPrepared) fail("EXECUTION_BINDING_UNAVAILABLE");
			await control.assertWriterNotPrepared();
			id.check();
			signal.throwIfAborted();
		};
		await lease();
		const record = await this.asrRecord({
			action: "read",
			task,
			operationId: reservation.operationId
		}, id, caller, signal);
		const attempt = record?.attempts.find((row) => row.attemptId === record.currentAttemptId);
		if (!record || record.cancelled || !this.writerQuiescent(record, id) || record.ownerKey !== id.ownerKey || record.cwd !== bound.cwd || canonicalJson(record.task) !== canonicalJson(task) || record.operationId !== reservation.operationId || record.render?.workId !== reservation.workId || record.render.version !== reservation.version || record.render.reservationId !== reservation.reservationId || styleSha256(record.selection) !== record.intentDigest || !attempt?.hostAdopted || attempt.stage !== "ADOPTED" || attempt.result?.processSettled !== true || !attempt.evidence || canonicalJson(attempt.evidence) !== canonicalJson(intent.asr)) fail("EXECUTION_BINDING_UNAVAILABLE");
		const parent = typeof intent.outputDirectory === "string" ? intent.outputDirectory : join(bound.cwd, "media-output");
		this.bindings.assertContentReadPath(parent, { directory: true });
		if (await realpath(parent) !== parent) fail("SOURCE_CHANGED");
		let matched;
		for (const dir of await readdir(parent, { withFileTypes: true })) {
			signal.throwIfAborted();
			if (!dir.isDirectory() || !dir.name.startsWith("run-")) continue;
			const outputRoot = join(parent, dir.name), file = join(outputRoot, "snapshot.json");
			let bytes;
			try {
				if (await realpath(outputRoot) !== outputRoot) continue;
				const f = await open(file, readFlags);
				try {
					const st = await f.stat();
					if (!st.isFile() || st.size > 1024 * 1024) continue;
					bytes = await f.readFile();
				} finally {
					await f.close();
				}
			} catch (error) {
				if (["ENOENT", "ELOOP"].includes(error.code ?? "")) continue;
				throw error;
			}
			if (!bytes.includes(reservation.reservationId)) continue;
			const found = JSON.parse(bytes.toString("utf8"));
			if (found.reservationId !== reservation.reservationId) continue;
			if (matched || found.operationId !== reservation.operationId || found.workId !== reservation.workId || found.version !== reservation.version || found.ownerKey !== id.ownerKey || found.sessionId !== task.sessionId || found.taskId !== task.taskId) fail("SNAPSHOT_CHANGED");
			const snapshot = await this.store.readSnapshot(id.ownerKey, () => {
				id.check();
			}, {
				version: found.version,
				snapshotId: found.id,
				snapshotSha256: found.sha256
			}, task);
			if (!snapshot || canonicalJson(snapshot) !== canonicalJson(found) || snapshot.defaultsRevision !== record.selection.selected.defaultsRevision || canonicalJson(snapshot.sourceBinding) !== canonicalJson(record.selection.sourceBinding)) fail("SNAPSHOT_CHANGED");
			for (const field of [
				"styles",
				"targets",
				"fonts",
				"rendererIdentity",
				"ingest",
				"dialoguePlan"
			]) if (canonicalJson(snapshot[field] ?? null) !== canonicalJson(intent[field] ?? null)) fail("SNAPSHOT_CHANGED");
			matched = {
				outputRoot,
				snapshot
			};
		}
		if (!matched || !matched.snapshot.ingest) fail("EXECUTION_BINDING_UNAVAILABLE");
		const { outputRoot, snapshot } = matched;
		if (!hasPreFreezeFields(intent)) fail("EXECUTION_BINDING_UNAVAILABLE");
		const state = await this.store.readAuthority(id.ownerKey, () => {
			id.check();
		});
		const editing = await this.editing(state, frozenStyles(snapshot.styles, snapshot.targets), snapshot.targets, id, void 0, task.sessionId, intent.source.kind, false);
		if (canonicalJson(editing ?? null) !== canonicalJson(intent.editing ?? null)) fail("SOURCE_CHANGED");
		const input = {
			schemaVersion: 1,
			mode: "final",
			outputRoot,
			snapshot,
			source: intent.source,
			content: intent.content,
			runtime: intent.runtime,
			...editing ? { editing } : {},
			...intent.clip ? { clip: intent.clip } : {},
			...intent.subtitleRevision ? { subtitleRevision: intent.subtitleRevision } : {},
			...intent.subtitleDisplay ? { subtitleDisplay: intent.subtitleDisplay } : {}
		};
		const access = async (verifyBytes = true) => {
			await lease();
			if ((await readdir(outputRoot)).some((name) => name !== "snapshot.json")) fail("EXECUTION_BINDING_UNAVAILABLE");
			await this.inputAccess(input, id, void 0, true, verifyBytes);
			await lease();
		};
		await access();
		return {
			task,
			input,
			source: clone(input.source),
			content: clone(input.content),
			sourceBinding: snapshot.sourceBinding,
			ingest: snapshot.ingest,
			composition: snapshot.composition,
			access,
			retainInputs: async (retained) => {
				retained.check();
				await access();
				retained.check();
			},
			proofread: void 0,
			revisionPlan: void 0
		};
	}
	async readWork(bound, id, caller, control, signal, cleanMaster, historicalRead = false, coverOnly = false, explicitCoverSeconds, repairTargets, revisionMode) {
		if (!bound.receipt) {
			const timelineRead = cleanMaster && historicalRead && !coverOnly;
			if (!control.assertFailedWriter || coverOnly || !(timelineRead || !cleanMaster && !historicalRead)) fail("EXECUTION_BINDING_UNAVAILABLE");
			const task = clone(bound.task), state = await this.store.read(id.ownerKey, id.check);
			checkTask(task);
			const entry = state.tasks[taskKey(task)]?.versions.find((v) => v.version === bound.reservation.version);
			if (!entry && bound.ingestMemoTimedOut && control.assertWriterNotPrepared) return this.readPreFreezeWork(bound, id, caller, control, signal);
			if (!entry || entry.receipt || entry.operationId !== bound.reservation.operationId || entry.workId !== bound.reservation.workId || entry.reservationId !== bound.reservation.reservationId || entry.requestDigest !== bound.requestDigest || !object(bound.snapshot)) fail("EXECUTION_BINDING_UNAVAILABLE");
			const entryPin = canonicalJson(entry), root = entry.outputRoot;
			const lease = async () => {
				id.check();
				signal.throwIfAborted();
				await control.assertCurrent();
				id.check();
				signal.throwIfAborted();
				if (this.owned(id, task.sessionId).cwd !== bound.cwd || caller && this.owned(id, caller.sessionId).cwd !== bound.cwd) fail("TASK_NOT_OWNED");
				if (canonicalJson((await this.store.read(id.ownerKey, id.check)).tasks[taskKey(task)]?.versions.find((v) => v.version === entry.version) ?? null) !== entryPin) fail("RENDER_REQUEST_CHANGED");
			};
			const read = async (name) => {
				await lease();
				const path = join(root, name);
				this.bindings.assertContentReadPath(path);
				const stat = await lstat(path);
				if (await realpath(path) !== path || !stat.isFile() || stat.size > 1024 * 1024) fail("SOURCE_CHANGED");
				const bytes = await readFile(path, { flag: readFlags });
				await lease();
				return bytes;
			};
			const readRequest = async () => JSON.parse((await read("host-request.json")).toString("utf8"));
			const input = await readRequest();
			if (input.mode !== "final" || input.outputRoot !== root || dirname(root) !== (input.snapshot.outputDirectory ?? join(bound.cwd, "media-output")) || this.bindings.requestSha256(input) !== entry.requestSha256 || input.snapshot.id !== entry.snapshotId || input.snapshot.sha256 !== entry.snapshotSha256 || input.snapshot.ownerKey !== id.ownerKey || input.snapshot.sessionId !== task.sessionId || input.snapshot.taskId !== task.taskId || input.snapshot.version !== entry.version || input.snapshot.operationId !== entry.operationId || input.snapshot.workId !== entry.workId || input.snapshot.reservationId !== entry.reservationId || canonicalJson(bound.snapshot.source) !== canonicalJson(input.source)) fail("RENDER_REQUEST_CHANGED");
			const { sha256: _sha, ...unsigned } = input.snapshot;
			if (styleSha256(unsigned) !== input.snapshot.sha256 || canonicalJson(JSON.parse((await read("snapshot.json")).toString("utf8"))) !== canonicalJson(input.snapshot)) fail("SNAPSHOT_CHANGED");
			await control.assertFailedWriter(input);
			await lease();
			if (input.snapshot.ingest) {
				const producer = await this.ingestVerificationContext(input.snapshot.ingest, task, entry.operationId, id, void 0, signal);
				await this.bindings.verifyIngest(input.snapshot.ingest, {
					signal,
					historicalProducer: {
						rendererIdentity: input.snapshot.rendererIdentity,
						runtime: input.runtime
					},
					...producer,
					assertCurrent: async () => {
						await lease();
						await producer.assertCurrent();
					},
					assertTick: () => new Promise((resolve) => {
						id.check();
						signal.throwIfAborted();
						resolve();
					})
				});
				await producer.assertCurrent();
			}
			const access = async (verifyBytes = true) => {
				await lease();
				if (this.bindings.requestSha256(await readRequest()) !== entry.requestSha256) fail("RENDER_REQUEST_CHANGED");
				await this.inputAccess(input, id, void 0, true, verifyBytes);
				await lease();
			};
			let proofread;
			if (timelineRead) {
				let rendered;
				try {
					rendered = await read("render-result.json");
				} catch (error) {
					if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") fail("TIMELINE_NOT_VERIFIED");
					throw error;
				}
				const result = JSON.parse(rendered.toString("utf8"));
				const after = result.editing?.subtitleMap?.after;
				const transcripts = (result.artifacts ?? []).filter((item) => item.kind === "transcript" && item.role === "mapped-transcript");
				if (!Array.isArray(after) || !after.length || after.length > 1e5 || !transcripts.length || transcripts.some((item) => !/^[a-f0-9]{64}$/.test(item.sha256)) || after.some((word) => typeof word.word !== "string" || !Number.isFinite(word.start) || !Number.isFinite(word.end) || word.end < word.start)) fail("TIMELINE_NOT_VERIFIED");
				for (const item of transcripts) if (sha(await read(item.path)) !== item.sha256) fail("SOURCE_CHANGED");
				proofread = {
					sourceSha256: input.source.sha256,
					transcriptSha256s: transcripts.map((item) => item.sha256),
					words: after.map((word, wordIndex) => ({
						wordIndex,
						text: word.word,
						startSeconds: word.start,
						endSeconds: word.end
					}))
				};
			}
			await access();
			return {
				task,
				input,
				source: clone(input.source),
				content: clone(input.content),
				sourceBinding: input.snapshot.sourceBinding,
				ingest: input.snapshot.ingest,
				composition: input.snapshot.composition,
				access,
				retainInputs: async (retained) => {
					retained.check();
					await access();
					retained.check();
				},
				proofread,
				revisionPlan: void 0
			};
		}
		const receipt = clone(bound.receipt), task = clone(bound.task);
		checkTask(task);
		const lease = async () => {
			id.check();
			signal.throwIfAborted();
			await control.assertCurrent();
			id.check();
			signal.throwIfAborted();
			if (this.owned(id, task.sessionId).cwd !== bound.cwd) fail("TASK_NOT_OWNED");
			if (caller && this.owned(id, caller.sessionId).cwd !== bound.cwd) fail("TASK_NOT_OWNED");
		};
		await lease();
		if (receipt.session_id !== task.sessionId || receipt.task_id !== task.taskId || receipt.version !== bound.reservation.version || !isAbsolute(receipt.output_root) || resolve(receipt.output_root) !== receipt.output_root) fail("EXECUTION_BINDING_UNAVAILABLE");
		const outputFile = (path) => {
			if (!safeText(path) || isAbsolute(path) || path.split(/[\\/]/).some((part) => !part || part === "." || part === "..")) fail("SOURCE_NOT_AUTHORIZED");
			const result = resolve(receipt.output_root, path);
			if (!within(receipt.output_root, result)) fail("SOURCE_NOT_AUTHORIZED");
			return result;
		};
		const read = async (path, limit = 1024 * 1024) => {
			await lease();
			this.bindings.assertContentReadPath(path);
			const stat = await lstat(path);
			if (await realpath(path) !== path || !stat.isFile() || stat.size > limit) fail("SOURCE_CHANGED");
			const bytes = await readFile(path, { flag: readFlags });
			await lease();
			if (bytes.length > limit) fail("SOURCE_CHANGED");
			return bytes;
		};
		const requestPath = outputFile("host-request.json");
		const requestBytes = await read(requestPath);
		const input = JSON.parse(requestBytes.toString("utf8"));
		const outputDirectory = input.snapshot.outputDirectory ?? join(bound.cwd, "media-output");
		if (!safeText(outputDirectory) || !isAbsolute(outputDirectory) || resolve(outputDirectory) !== outputDirectory || dirname(receipt.output_root) !== outputDirectory) fail("EXECUTION_BINDING_UNAVAILABLE");
		if (this.bindings.requestSha256(input) !== receipt.request_sha256 || input.outputRoot !== receipt.output_root || input.snapshot.id !== receipt.snapshot.id || input.snapshot.sha256 !== receipt.snapshot.sha256 || input.snapshot.version !== bound.reservation.version || input.snapshot.sessionId !== task.sessionId || input.snapshot.taskId !== task.taskId) fail("RENDER_REQUEST_CHANGED");
		if (!object(bound.snapshot) || canonicalJson(bound.snapshot.source) !== canonicalJson(input.source)) fail("RENDER_REQUEST_CHANGED");
		const snapshotBytes = await read(outputFile(receipt.snapshot.path));
		if (sha(snapshotBytes) !== receipt.snapshot.file_sha256 || canonicalJson(JSON.parse(snapshotBytes.toString("utf8"))) !== canonicalJson(input.snapshot)) fail("SNAPSHOT_CHANGED");
		const { sha256: _sha256, ...unsigned } = input.snapshot;
		if (styleSha256(unsigned) !== input.snapshot.sha256) fail("SNAPSHOT_CHANGED");
		const coverMappingPins = [];
		const outputCoverSeconds = async (output) => {
			if (explicitCoverSeconds !== void 0) return explicitCoverSeconds;
			const seconds = input.source.frameSeconds;
			if (seconds === void 0) return void 0;
			if (!Number.isFinite(seconds) || seconds < 0) fail("COVER_FRAME_REQUIRED");
			if (input.source.path === output.path && input.source.sha256 === output.sha256) return seconds;
			const edits = receipt.artifacts.filter((item) => item.kind === "receipt" && item.role === "editing");
			const [artifact] = edits;
			if (!artifact || edits.length !== 1) fail("COVER_FRAME_MAPPING_UNAVAILABLE");
			const path = outputFile(artifact.path);
			if (!bound.artifacts.some((item) => item.kind === "receipt" && item.sha256 === artifact.sha256 && (item.path === path || item.path === relative(bound.cwd, path)))) fail("SOURCE_NOT_AUTHORIZED");
			const bytes = await read(path, 32 * 1024 * 1024);
			if (sha(bytes) !== artifact.sha256) fail("SOURCE_CHANGED");
			const data = JSON.parse(bytes.toString("utf8"));
			if (!object(data) || canonicalJson(data.source) !== canonicalJson(input.source) || !Array.isArray(data.artifacts) || !data.artifacts.some((item) => object(item) && (item.role === "final-video" || item.role === "edited-master") && item.sha256 === output.sha256 && typeof item.path === "string" && outputFile(item.path) === output.path) || data.singleFinal && (!object(data.singleFinal) || data.singleFinal.requestSha256 !== receipt.request_sha256) || !object(data.comparison) || !object(data.qc) || !object(data.qc.technical) || !Array.isArray(data.segments) || !data.segments.length) fail("COVER_FRAME_MAPPING_UNAVAILABLE");
			const rate = (value) => {
				if (typeof value !== "string" || !/^[1-9][0-9]*(?:\/[1-9][0-9]*)?$/.test(value)) fail("COVER_FRAME_MAPPING_UNAVAILABLE");
				const [n, d = "1"] = value.split("/"), result = Number(n) / Number(d);
				if (!Number.isFinite(result) || result <= 0) fail("COVER_FRAME_MAPPING_UNAVAILABLE");
				return result;
			};
			const sourceRate = rate(data.comparison.frameRate), outputRate = rate(data.qc.technical.frameRate);
			const speed = object(data.settings) ? data.settings.speed ?? 1 : 1;
			if (typeof speed !== "number" || !Number.isFinite(speed) || speed < .25 || speed > 4 || speed !== (input.editing?.speed ?? 1) || sourceRate < 1 || sourceRate > 120 || Math.abs(outputRate - sourceRate * speed) > Number.EPSILON * Math.max(1, sourceRate * speed) * 4) fail("COVER_FRAME_MAPPING_UNAVAILABLE");
			const sourceFrame = Math.ceil(seconds * sourceRate - 1e-8), matches = [];
			let count = 0;
			const segments = data.segments;
			const frameNumber = (value) => typeof value === "number" && Number.isSafeInteger(value);
			for (const segment of segments) {
				if (!object(segment)) fail("COVER_FRAME_MAPPING_UNAVAILABLE");
				const { sourceStartFrame: a, sourceEndFrame: b, outputStartFrame: c, outputEndFrame: d } = segment;
				if (!frameNumber(a) || !frameNumber(b) || !frameNumber(c) || !frameNumber(d) || a < 0 || b <= a || c !== count || d - c !== b - a) fail("COVER_FRAME_MAPPING_UNAVAILABLE");
				if (sourceFrame >= a && sourceFrame < b) matches.push(c + sourceFrame - a);
				count = d;
			}
			const [match] = matches;
			if (match === void 0 || matches.length !== 1 || data.qc.technical.frameCount !== count) fail("COVER_FRAME_NOT_RETAINED");
			coverMappingPins.push({
				path,
				sha256: artifact.sha256
			});
			return match / outputRate;
		};
		if (coverOnly) {
			if (bound.reservation.status !== "COMPLETED") fail("VIDEO_NOT_READY");
			const videos = bound.artifacts.filter((item) => item.kind === "video");
			const [video] = videos;
			if (videos.length !== 1 || !video) fail("VIDEO_NOT_READY");
			const final = {
				path: resolve(bound.cwd, video.path),
				sha256: video.sha256
			};
			const declaredPin = (item) => {
				const path = outputFile(item.path);
				if (!bound.artifacts.some((grant) => resolve(bound.cwd, grant.path) === path && grant.sha256 === item.sha256)) fail("SOURCE_NOT_AUTHORIZED");
				return {
					path,
					sha256: item.sha256
				};
			};
			const coverSource = clone(input.coverSource ?? {});
			const edit = receipt.artifacts.find((a) => a.role === "editing" && a.kind === "receipt");
			const clean = receipt.artifacts.find((a) => a.role === "clean-cover-frame" && a.kind === "preview" && a.parentSha256 === input.source.sha256);
			const master = receipt.artifacts.find((a) => a.role === "edited-master" && (a.kind === "master" || a.kind === "video"));
			if (edit && revisionMode !== "copy") {
				coverSource.editing = declaredPin(edit);
				coverSource.originalRequest = {
					path: requestPath,
					sha256: sha(requestBytes)
				};
			}
			if (master && revisionMode !== "copy") {
				coverSource.master = declaredPin(master);
				delete coverSource.originalRequest;
			}
			if (clean && revisionMode !== "copy") coverSource.image = declaredPin(clean);
			const uneditedSource = !input.coverSource && !edit && !master && !input.editing && !input.clip && input.source.kind === "video" && input.source.path !== final.path && input.source.sha256 !== final.sha256 && input.snapshot.targets.some((t) => t.kind === "subtitle");
			if (uneditedSource && revisionMode !== "copy") {
				coverSource.master = {
					path: input.source.path,
					sha256: input.source.sha256
				};
				coverSource.originalRequest = {
					path: requestPath,
					sha256: sha(requestBytes)
				};
			}
			if (explicitCoverSeconds !== void 0) delete coverSource.image;
			else if (!revisionMode && input.coverSource && !input.coverSource.image && !input.reusedCovers && !input.content.editedCover && receipt.facts?.rendererResult) {
				const result = await this.evidenceJson({
					...receipt.facts.rendererResult,
					path: outputFile(receipt.facts.rendererResult.path)
				}, id);
				if (result.requestSha256 !== receipt.request_sha256) fail("RENDER_REQUEST_CHANGED");
				if (object(result.cleanCoverFrame) && result.cleanCoverFrame.path === "source-frame.png" && typeof result.cleanCoverFrame.sha256 === "string") coverSource.image = {
					path: outputFile("source-frame.png"),
					sha256: result.cleanCoverFrame.sha256
				};
			}
			const savedFrame = receipt.editing && "cleanCoverFrame" in receipt.editing ? receipt.editing.cleanCoverFrame : void 0;
			const selection = object(savedFrame) ? savedFrame.selection : void 0;
			let frameSeconds;
			if (uneditedSource || input.source.path === final.path && input.source.sha256 === final.sha256) frameSeconds = explicitCoverSeconds ?? input.source.frameSeconds;
			else if (revisionMode) frameSeconds = object(selection) && typeof selection.outputSeconds === "number" ? selection.outputSeconds : void 0;
			else frameSeconds = await outputCoverSeconds(final);
			const subtitlePins = object(bound.snapshot) && Array.isArray(bound.snapshot.subtitleCoverPins) ? bound.snapshot.subtitleCoverPins : void 0;
			const reusedCovers = revisionMode !== "copy" ? void 0 : clone([...subtitlePins ?? input.reusedCovers ?? [], ...receipt.artifacts.filter((a) => a.kind === "cover").map((a) => {
				if (!a.platform || !a.orientation) fail("COVER_VERSION_BINDING_INVALID");
				return {
					...declaredPin(a),
					platform: a.platform,
					orientation: a.orientation,
					snapshotSha256: receipt.snapshot.sha256
				};
			})]);
			const baseVersion = receipt.redo_of_version;
			if (!revisionMode && !coverSource.image && (!coverSource.master && !coverSource.editing || input.reusedCovers && explicitCoverSeconds === void 0) && control.readBase && typeof baseVersion === "number" && baseVersion > 0 && baseVersion < receipt.version && input.snapshot.targets.every((t) => t.kind === "cover") && input.source.path === final.path && input.source.sha256 === final.sha256) {
				const prior = await control.readBase(baseVersion);
				if (prior.reservation.workId !== bound.reservation.workId || prior.reservation.version !== baseVersion || canonicalJson(prior.task) !== canonicalJson(task)) fail("EXECUTION_BINDING_UNAVAILABLE");
				const selected = await this.readWork(prior, id, caller, control, signal, false, false, true, input.reusedCovers ? explicitCoverSeconds : frameSeconds);
				if (selected.source.path !== final.path || selected.source.sha256 !== final.sha256) fail("COVER_VERSION_BINDING_INVALID");
				Object.assign(coverSource, selected.coverSource);
				frameSeconds ??= selected.source.frameSeconds;
			}
			const source = {
				...final,
				kind: "video",
				...frameSeconds === void 0 ? {} : { frameSeconds }
			};
			const pins = [
				source,
				...coverMappingPins,
				...reusedCovers ?? []
			];
			if (!revisionMode) {
				const pin = coverSource.image ?? coverSource.master ?? coverSource.editing;
				if (!pin) fail("COVER_FRAME_MAPPING_UNAVAILABLE");
				pins.push(pin);
			}
			const access = async (verifyBytes = true) => {
				await lease();
				if (verifyBytes) for (const pin of pins) await pinnedFile(pin, true);
				await lease();
			};
			await access();
			return {
				task,
				input,
				source,
				content: {
					...input.content.title === void 0 ? {} : { title: input.content.title },
					...input.content.subtitle === void 0 ? {} : { subtitle: input.content.subtitle },
					...input.content.platformCopy === void 0 ? {} : { platformCopy: clone(input.content.platformCopy) },
					...input.content.wechatTitleDraft ? { wechatTitleDraft: true } : {}
				},
				coverSource,
				reusedCovers,
				sourceBinding: { sessionId: task.sessionId },
				ingest: void 0,
				composition: void 0,
				access,
				retainInputs: async (retained) => {
					retained.check();
					await access();
					retained.check();
				},
				proofread: void 0,
				revisionPlan: void 0
			};
		}
		const singleFinal = artifactsHaveSingleFinal(receipt.artifacts);
		const checkEditing = singleFinal && (cleanMaster || input.subtitleRevision != null || input.snapshot.dialoguePlan != null || !!input.snapshot.cueEdits?.length);
		let sourceCaps = await this.inputAccess(input, id, void 0, checkEditing);
		let retainedSourceCheck;
		const sourceAccess = async () => {
			await lease();
			if (retainedSourceCheck) {
				retainedSourceCheck();
				return;
			}
			await this.inputAccess(input, id, void 0, checkEditing, false, sourceCaps);
			await lease();
		};
		await sourceAccess();
		const sourceTick = () => new Promise((resolve) => {
			id.check();
			signal.throwIfAborted();
			resolve();
		});
		if (input.snapshot.composition) await this.bindings.verifyComposition(input.snapshot.composition, {
			signal,
			assertCurrent: sourceAccess,
			assertTick: sourceTick
		});
		if (input.snapshot.ingest) {
			const producer = await this.ingestVerificationContext(input.snapshot.ingest, task, receipt.facts?.asr?.operationId ?? input.snapshot.operationId, id, void 0, signal);
			await this.bindings.verifyIngest(input.snapshot.ingest, {
				signal,
				assertTick: sourceTick,
				historicalProducer: producer.historicalProducer ?? await this.archivedIngestProducer(bound, input, task, id, control),
				assertCurrent: async () => {
					await sourceAccess();
					await producer.assertCurrent();
				}
			});
			await producer.assertCurrent();
		}
		const artifactPin = async (artifact) => {
			const path = outputFile(artifact.path);
			if (!bound.artifacts.find((item) => item.sha256 === artifact.sha256 && (item.path === path || within(bound.cwd, path) && item.path === relative(bound.cwd, path)))) fail("SOURCE_NOT_AUTHORIZED");
			if (artifact.kind === "transcript" || artifact.kind === "audio") this.bindings.assertContentReadPath(path);
			if (artifact.kind === "transcript" && (await lstat(path)).size > 1024 * 1024) fail("TRANSCRIPT_TOO_LARGE");
			const pin = {
				path,
				sha256: artifact.sha256
			};
			await pinnedFile(pin);
			await sourceAccess();
			return pin;
		};
		let source = clone(input.source), content = clone(input.content);
		let ingest = input.snapshot.ingest ? clone(input.snapshot.ingest) : void 0;
		let sourceBinding = input.snapshot.sourceBinding;
		let pureRevision;
		let revisionPlan;
		if (singleFinal && checkEditing) {
			if (input.source.kind !== "video" || !input.content.subtitleCues?.length && (!input.content.wav || !input.content.transcripts?.length) || !receipt.artifacts.some((item) => item.kind === "receipt" && item.role === "editing")) fail("REVISION_ORIGINAL_MASTER_REQUIRED");
			for (const artifact of receipt.artifacts) await artifactPin(artifact);
			let commands;
			const resultPin = receipt.facts?.rendererResult;
			if (resultPin) {
				if (resultPin.path !== "render-result.json") fail("INVALID_RENDER_EVIDENCE");
				const original = await this.evidenceJson({
					...resultPin,
					path: resolve(input.outputRoot, resultPin.path)
				}, id);
				if (original.status !== "RENDERED_LOCAL" || original.requestSha256 !== receipt.request_sha256 || original.requestSha256 !== this.bindings.requestSha256(input) || original.snapshotId !== input.snapshot.id || original.snapshotSha256 !== input.snapshot.sha256 || original.sourceSha256 !== input.source.sha256 || canonicalJson(original.artifacts) !== canonicalJson(receipt.artifacts)) fail("INVALID_RENDER_EVIDENCE");
				commands = original.commands;
			}
			const data = await this.verifyArtifacts(receipt.artifacts, input, input.snapshot.targets, id, commands);
			const mapping = data?.subtitleMap;
			if (!object(mapping) || !Array.isArray(mapping.after) || !Array.isArray(mapping.wordIndices)) fail("TRANSCRIPT_NOT_AVAILABLE");
			const finalVideo = receipt.artifacts.find((item) => item.kind === "video" && item.role === "final-video");
			const integrated = data?.integratedSubtitle;
			const cues = object(integrated) && Array.isArray(integrated.cues) && input.subtitleDisplay?.basis === "TRANSCRIPT_WORDS" && mapping.after.length === mapping.wordIndices.length && integrated.cues.every((c) => object(c) && object(c.display) && Array.isArray(c.display.sourceIndices)) ? integrated.cues : void 0;
			revisionPlan = {
				...cues ? { cues } : {},
				editing: input.editing ? clone(input.editing) : null,
				segments: Array.isArray(data?.segments) ? data.segments : null,
				wordIndices: clone(mapping.wordIndices),
				replacements: clone(input.subtitleRevision?.replacements ?? []),
				proofread: {
					sourceSha256: input.source.sha256,
					...finalVideo === void 0 ? {} : { playbackSha256: finalVideo.sha256 },
					transcriptSha256s: receipt.artifacts.filter((item) => item.kind === "transcript" && item.role === "mapped-transcript").map((item) => item.sha256),
					words: mapping.after.map((word, wordIndex) => ({
						wordIndex,
						text: word.word,
						startSeconds: word.start,
						endSeconds: word.end
					}))
				}
			};
		} else if (revisionMode !== "music" && (cleanMaster || input.subtitleRevision != null && input.editing == null && input.clip == null)) {
			const masters = receipt.artifacts.filter((item) => ["master", "video"].includes(item.kind) && item.role === "edited-master");
			if (masters.length > 1) fail("MASTER_NOT_AVAILABLE");
			const [masterArtifact] = masters;
			if (masterArtifact) {
				const master = await artifactPin(masterArtifact);
				const consumesCover = (Array.isArray(repairTargets) ? repairTargets : input.snapshot.targets).some((target) => target?.kind === "cover");
				const frameSeconds = historicalRead || !consumesCover ? void 0 : await outputCoverSeconds(master);
				source = {
					...master,
					kind: "video",
					...frameSeconds === void 0 ? {} : { frameSeconds }
				};
				ingest = void 0;
				sourceBinding = { sessionId: task.sessionId };
				const transcripts = receipt.artifacts.filter((item) => item.kind === "transcript" && item.role === "mapped-transcript");
				const wavs = receipt.artifacts.filter((item) => item.kind === "audio" && item.role === "edited-analysis");
				const [wav] = wavs;
				if (!transcripts.length || transcripts.length > 64 || wavs.length !== 1 || !wav) fail("TRANSCRIPT_NOT_AVAILABLE");
				const refs = [];
				for (const artifact of transcripts) refs.push(await artifactPin(artifact));
				content = {
					...content,
					transcripts: refs,
					wav: await artifactPin(wav)
				};
			} else {
				if (input.editing || input.clip || input.source.kind !== "video") fail("MASTER_NOT_AVAILABLE");
				if (input.subtitleRevision) {
					exact(input.subtitleRevision, [
						"originalMaster",
						"baseTranscriptRefs",
						"replacements"
					]);
					if (canonicalJson(input.subtitleRevision.originalMaster) !== canonicalJson({
						path: input.source.path,
						sha256: input.source.sha256
					}) || canonicalJson(input.subtitleRevision.baseTranscriptRefs) !== canonicalJson(input.content.transcripts)) fail("REVISION_ORIGINAL_MASTER_REQUIRED");
					const mapped = receipt.artifacts.filter((item) => item.kind === "transcript" && item.role === "mapped-transcript");
					if (!input.content.transcripts?.length || input.content.transcripts.length > 64 || mapped.length !== input.content.transcripts.length || mapped.some((item, index) => item.path !== `subtitle-revision/transcript-${String(index).padStart(3, "0")}.json`) || receipt.artifacts.some((item) => item.role === "edited-analysis")) fail("TRANSCRIPT_NOT_AVAILABLE");
					const refs = [];
					for (const artifact of mapped) refs.push(await artifactPin(artifact));
					content = {
						...content,
						transcripts: refs
					};
					pureRevision = input.subtitleRevision;
				}
			}
			if (!content.transcripts?.length || content.transcripts.length > 64 || !content.wav) fail("TRANSCRIPT_NOT_AVAILABLE");
		}
		const access = async (verifyBytes = true) => {
			if (verifyBytes) sourceCaps = await this.inputAccess(input, id, void 0, checkEditing);
			await sourceAccess();
			if (verifyBytes) for (const pin of [
				input.source,
				source,
				...coverMappingPins
			]) {
				await pinnedFile(pin, true);
				await lease();
			}
			if (verifyBytes) for (const pin of [...content.transcripts ?? [], ...content.wav ? [content.wav] : []]) {
				await this.pinnedContentFile(pin);
				await lease();
			}
			if (verifyBytes) await sourceAccess();
		};
		const retainInputs = async (retained) => {
			await lease();
			retained.check();
			await this.inputAccess(input, retained, void 0, checkEditing, false, sourceCaps);
			await lease();
			retained.check();
			retainedSourceCheck = retained.check;
		};
		await access();
		const readWords = (data) => this.readTranscriptWords(data.transcripts, data.wav, read, sourceAccess);
		let proofread;
		if (cleanMaster || pureRevision || revisionPlan) {
			const current = revisionPlan && content.subtitleCues?.length ? {
				words: revisionPlan.proofread.words,
				documents: []
			} : await readWords(content);
			if (pureRevision) {
				const base = await readWords(input.content);
				const changes = pureRevision.replacements;
				if (!Array.isArray(changes) || !changes.length || changes.length > 1e3) fail("TRANSCRIPT_INVALID");
				const replacements = /* @__PURE__ */ new Map();
				for (const change of changes) {
					exact(change, ["wordIndex", "text"]);
					if (!Number.isSafeInteger(change.wordIndex) || change.wordIndex < 0 || change.wordIndex >= base.words.length || replacements.has(change.wordIndex) || typeof change.text !== "string" || !change.text.trim() || Array.from(change.text).length > 120 || /[\u0000-\u001f\u007f]/u.test(change.text)) fail("TRANSCRIPT_INVALID");
					replacements.set(change.wordIndex, change.text);
				}
				const expected = clone(base.documents);
				let wordIndex = 0;
				for (const transcript of expected) {
					const words = transcript.words;
					for (const word of words) {
						word.word = replacements.get(wordIndex) ?? word.word;
						wordIndex++;
					}
					let offset = 0;
					for (const segment of transcript.segments ?? []) {
						const length = segment.words.length;
						segment.words = words.slice(offset, offset + length);
						if (Object.hasOwn(segment, "text")) segment.text = segment.words.map((word) => word.word).join("");
						offset += length;
					}
					if (Object.hasOwn(transcript, "text")) transcript.text = words.map((word) => word.word).join("");
					Object.assign(transcript, {
						[subtitleEvidenceSourceField]: "LOCAL_SUBTITLE_TEXT_REVISION_NOT_NEW_ASR",
						asr_accuracy: "UNVERIFIED",
						original_transcripts: clone(input.content.transcripts),
						text_revision: clone(input.subtitleRevision)
					});
				}
				if (canonicalJson(current.documents) !== canonicalJson(expected)) fail("TRANSCRIPT_REVISION_MISMATCH");
			}
			proofread = revisionPlan?.proofread ?? {
				sourceSha256: source.sha256,
				transcriptSha256s: content.transcripts?.map((ref) => ref.sha256) ?? fail("TRANSCRIPT_NOT_AVAILABLE"),
				words: current.words
			};
		}
		await access();
		const composition = ingest && canonicalJson(source) === canonicalJson(input.source) ? input.snapshot.composition : void 0;
		return {
			task,
			input,
			source,
			content,
			sourceBinding,
			ingest,
			composition,
			access,
			retainInputs,
			proofread,
			revisionPlan
		};
	}
	async perform(request, caller, signal, restoreCoverFrameAdmission = false) {
		let id;
		let dispatched = false;
		let releaseDialogue;
		try {
			const identityStarted = performance.now();
			const wire = object(request) ? request : void 0;
			id = this.identity(wire?.action === "readGenerationConcurrency" || wire?.action === "saveGenerationConcurrency");
			if (restoreCoverFrameAdmission) id.restoreCoverFrameAdmission = true;
			recordPerformance("identity", performance.now() - identityStarted);
			if (caller) this.owned(id, caller.sessionId);
			if (wire && wire.action !== "read" && wire.action !== "readIdentity" && !id.generation && wire.ownerEpoch !== void 0 && wire.ownerEpoch !== id.ownerEpoch) fail("MEMBER_CHANGED");
			if (object(request) && request.action === "render" && request.lockedDialogue !== void 0) {
				releaseDialogue = await this.bindings.assertGenerationDialogue(request, caller);
				const { lockedDialogue: _issued, ...rest } = request;
				validateRequest(rest, caller?.tool);
			} else validateRequest(request, caller?.tool);
			const expected = {
				readGenerationConcurrency: [],
				saveGenerationConcurrency: ["maxConcurrent", "expectedRevision"],
				readPreparation: [
					"task",
					"operationId",
					"selectionOffset"
				],
				prepareSelectionFrames: [
					"task",
					"operationId",
					"expectedAttemptId",
					"timestamps"
				],
				retryPreparation: [
					"task",
					"operationId",
					"expectedAttemptId"
				],
				cancelPreparation: [
					"task",
					"operationId",
					"expectedAttemptId"
				],
				readIdentity: ["traceId"],
				read: [
					"draftId",
					"sessionId",
					"includePersistenceBinding",
					"projection",
					"traceId"
				],
				ensureTask: [],
				openDraft: [
					"target",
					"scope",
					"task",
					"contextSessionId"
				],
				patchDraft: ["ref", "patch"],
				resetDraft: ["ref"],
				copyStyle: ["ref", "targets"],
				preview: [
					"ref",
					"content",
					"source",
					"clip"
				],
				saveDefault: [
					"ref",
					"expectedRevision",
					"previewId"
				],
				applyTask: [
					"ref",
					"task",
					"previewId"
				],
				render: [
					"task",
					"draftRefs",
					"targets",
					"content",
					"source",
					"redoOfVersion",
					"operationId",
					"outputDirectory",
					"asrLanguage",
					"clip",
					"sourceTracks",
					"sourcePlan",
					"selectionSources",
					"selectionGoal",
					"selectionPlan",
					"lockedDialogue",
					"dialogueReview",
					"continuation",
					"writerContinuation",
					"recoveryOnly",
					"sourceCopy"
				],
				artifact: ["previewId", "artifactPath"],
				bindSource: [
					"sessionId",
					"receiptId",
					"frameSeconds"
				],
				bindAudioSource: [
					"sessionId",
					"receiptId",
					"source"
				],
				inspectPlan: ["ref", "sessionId"],
				bindContext: ["ref", "sessionId"]
			};
			if (!object(request) || !Object.hasOwn(expected, request.action)) fail("INVALID_REQUEST");
			exact(request, [
				"action",
				...["read", "readIdentity"].includes(request.action) ? [] : ["ownerEpoch"],
				...expected[request.action]
			]);
			if (request.action === "render" && request.asrLanguage !== void 0 && (typeof request.asrLanguage !== "string" || !/^(auto|[a-z]{2,3})$/.test(request.asrLanguage))) fail("ASR_LANGUAGE_UNSUPPORTED");
			if (request.action === "read" && request.includePersistenceBinding !== void 0) {
				if (wire?.includePersistenceBinding !== true) fail("INVALID_REQUEST");
				if (caller) fail("PERSISTENCE_BINDING_UI_ONLY");
				if (request.draftId !== void 0 || request.sessionId !== void 0) fail("INVALID_REQUEST");
			}
			if (request.action !== "read" && request.action !== "readIdentity" && !id.generation && request.ownerEpoch !== id.ownerEpoch) fail("MEMBER_CHANGED");
			if (caller) this.owned(id, caller.sessionId);
			const operationSignal = signal ? AbortSignal.any([signal, this.controller.signal]) : this.controller.signal;
			operationSignal.throwIfAborted();
			if (request.action === "readIdentity") {
				id.check();
				operationSignal.throwIfAborted();
				return {
					ok: true,
					action: "readIdentity",
					ownerKey: id.ownerKey,
					ownerEpoch: id.ownerEpoch
				};
			}
			dispatched = true;
			const payload = await this.dispatch(request, id, caller, operationSignal);
			id.check();
			operationSignal.throwIfAborted();
			if (payload.action === "read") return {
				ok: true,
				ownerKey: id.ownerKey,
				ownerEpoch: id.ownerEpoch,
				defaultsRevision: styleSha256(payload.styles),
				...payload
			};
			const state = await this.store.read(id.ownerKey, id.check);
			id.check();
			operationSignal.throwIfAborted();
			if ("generationConcurrency" in payload && memberGenerationConcurrency(state).revision !== payload.generationConcurrency.revision) fail("GENERATION_CONCURRENCY_CONFLICT");
			return {
				ok: true,
				ownerKey: id.ownerKey,
				ownerEpoch: id.ownerEpoch,
				defaultsRevision: "styles" in payload ? styleSha256(payload.styles) : memberDefaults(state).revision,
				...payload
			};
		} catch (error) {
			const action = object(request) ? request.action : void 0;
			const operationId = object(request) && "operationId" in request ? request.operationId : void 0;
			const failure = error instanceof Error ? error : void 0;
			const preMedia = failure && this.preMediaRejections.get(failure);
			const selectionRejected = failure && this.selectionInputRejections.has(failure);
			const context = safeValidationContext({
				code: "INVALID_REQUEST",
				stage: action,
				operationId,
				execution: { state: !dispatched || preMedia ? "NOT_STARTED" : "UNKNOWN" }
			});
			if (selectionRejected) context.execution = { state: "NOT_STARTED" };
			const reason = safeError(error, !dispatched || action === "patchDraft");
			if (preMedia) {
				context.preMediaRejection = preMedia;
				context.retryable = false;
				context.hint = "本次媒体处理尚未开始。修正原因后，沿原任务和原操作继续。";
			} else if (action === "render" && failure && "workerFailure" in failure && failure.workerFailure === true && (reason.code === "EDIT_INGEST_CLOCK_INVALID" || reason.code === "EDIT_INGEST_AUDIO_COPY_UNSUPPORTED")) {
				context.stage = "ingest.response";
				context.hint = "本次素材导入已失败，成片渲染尚未开始。沿原任务查询此操作的导入记录。";
			}
			if (failure && reason.code === "SELECTION_PREPARATION_CHANGED" && "field" in failure && typeof failure.field === "string") context.field = failure.field;
			return {
				ok: false,
				action: action !== void 0 && requestActions.includes(action) ? action : "read",
				error: {
					...reason,
					...context
				},
				...error instanceof Rejected && error.draft ? { draft: error.draft } : {},
				...error instanceof Rejected && error.current ? { current: error.current } : {}
			};
		} finally {
			releaseDialogue?.();
		}
	}
	async dispatch(request, id, caller, signal) {
		if (request.action === "readGenerationConcurrency" || request.action === "saveGenerationConcurrency") {
			if (caller) fail("GENERATION_CONCURRENCY_UI_ONLY");
			const check = () => {
				id.check();
				signal.throwIfAborted();
			};
			const view = (state) => ({
				action: request.action,
				generationConcurrency: {
					...memberGenerationConcurrency(state),
					ownerEpoch: id.ownerEpoch,
					effectiveMaxConcurrent: memberGenerationConcurrency(state).maxConcurrent,
					verifiedProviderLimit: null
				}
			});
			if (request.action === "readGenerationConcurrency") {
				const state = await this.store.read(id.ownerKey, check);
				check();
				return view(state);
			}
			if (!validGenerationConcurrency(request.maxConcurrent) || !/^[a-f0-9]{64}$/.test(request.expectedRevision)) fail("INVALID_REQUEST");
			return this.store.update(id.ownerKey, check, (state) => {
				check();
				const current = memberGenerationConcurrency(state);
				if (current.revision !== request.expectedRevision) fail("GENERATION_CONCURRENCY_CONFLICT");
				if (current.maxConcurrent !== request.maxConcurrent) state.generationConcurrency = {
					maxConcurrent: request.maxConcurrent,
					revision: styleSha256({
						previous: current.revision,
						maxConcurrent: request.maxConcurrent
					})
				};
				return view(state);
			});
		}
		if (request.action === "readPreparation") {
			const result = await this.preparationAction(request, id, caller, signal);
			if (result.action !== "readPreparation" || !this.bindings.readRenderOperation) return result;
			const operationId = result.preparation?.operationId ?? request.operationId;
			const operation = await this.bindings.readRenderOperation({
				task: request.task,
				operationId
			}, id.captured, caller, signal);
			id.check();
			signal.throwIfAborted();
			const render = result.preparation?.render;
			if (render && (!operation || operation.workId !== render.workId || operation.version !== render.version)) fail("EXECUTION_BINDING_CHANGED");
			return operation ? {
				...result,
				operation
			} : result;
		}
		if (request.action === "prepareSelectionFrames" || request.action === "retryPreparation" || request.action === "cancelPreparation") return this.preparationAction(request, id, caller, signal);
		if (request.action === "ensureTask") {
			if (!caller || !safeText(caller.callId)) fail("TASK_CREATION_TOOL_REQUIRED");
			const callId = caller.callId, session = this.owned(id, caller.sessionId), cwd = session.cwd;
			const projectionKey = (value) => canonicalJson([value.currentTask, ...value.currentTaskFallback === void 0 ? [] : [value.currentTaskFallback]]);
			const projection = projectionKey(session);
			const check = () => {
				id.check();
				signal.throwIfAborted();
				const current = this.owned(id, caller.sessionId);
				if (current.cwd !== cwd) fail("TASK_WORKSPACE_CHANGED");
				if (projectionKey(current) !== projection) fail("TASK_BINDING_CONFLICT");
			};
			const state = await this.store.read(id.ownerKey, check);
			check();
			const current = this.currentTask(state, id, session);
			if (current) return {
				action: "ensureTask",
				currentTask: current,
				created: false
			};
			return this.store.update(id.ownerKey, check, async (state) => {
				const current = this.currentTask(state, id, this.owned(id, caller.sessionId));
				if (current) return {
					action: "ensureTask",
					currentTask: current,
					created: false
				};
				const task = {
					sessionId: session.id,
					taskId: `local-${sha(JSON.stringify([
						id.ownerKey,
						session.id,
						callId
					])).slice(0, 24)}`
				};
				if (state.tasks[taskKey(task)]) fail("TASK_BINDING_CONFLICT");
				const registered = await this.task(state, id, task, caller);
				check();
				registered.issued = {
					callId,
					cwd
				};
				return {
					action: "ensureTask",
					currentTask: clone(task),
					created: true
				};
			});
		}
		if (request.action === "read") {
			const includePersistenceBinding = request.includePersistenceBinding === true;
			const state = await this.store.read(id.ownerKey, id.check);
			const full = request.projection === void 0;
			const caps = full || request.projection === "capabilities" ? await this.bindings.capabilities({ signal }) : request.projection === "fonts" ? {
				...await (this.bindings.fontCatalog?.({ signal }) ?? this.bindings.capabilities({ signal })),
				samples: [],
				sampleAvailability: {
					status: "UNKNOWN",
					code: null
				}
			} : void 0;
			id.check();
			const generationReadiness = (full || request.projection === "generation") && this.bindings.generationReadiness ? await this.bindings.generationReadiness(id.captured, { signal }) : void 0;
			id.check();
			signal.throwIfAborted();
			const sessionId = caller?.sessionId ?? request.sessionId;
			const session = sessionId ? this.owned(id, sessionId) : void 0;
			let preparations;
			if ((full || request.projection === "preparations") && session && this.bindings.asrPreparation) {
				const records = await this.bindings.asrPreparation({
					action: "list",
					sessionId: session.id
				}, id.captured, caller, signal);
				id.check();
				this.owned(id, session.id);
				if (!Array.isArray(records) || records.length > 50) fail("ASR_PREPARATION_CORRUPT");
				preparations = records.map((record) => {
					const view = this.preparationView(record, void 0, !this.asrOperations.has(this.asrKey(id, record.task, record.operationId)));
					if (view.status === "PREPARING" && !this.asrOperations.has(this.asrKey(id, record.task, record.operationId))) {
						view.status = "UNKNOWN";
						view.errorCode = "ASR_RESULT_QUERY_REQUIRED";
					}
					return view;
				});
			}
			const draftId = request.draftId ?? (sessionId ? state.draftBindings[sessionId] : void 0);
			const draft = draftId ? state.drafts[draftId] : void 0;
			if (caller && draft && !state.draftGrants?.[caller.sessionId]?.includes(draft.draftId)) fail("DRAFT_NOT_OWNED");
			const currentTask = session ? this.currentTask(state, id, this.owned(id, session.id)) : null;
			let taskBaseline;
			if (full && currentTask) {
				checkTask(currentTask);
				this.owned(id, currentTask.sessionId);
				const task = state.tasks[taskKey(currentTask)] ?? {
					task: currentTask,
					overrides: {},
					versions: []
				};
				try {
					const base = await this.taskStyles(task, id, caller);
					taskBaseline = {
						status: base.source,
						revision: base.revision
					};
				} catch (error) {
					if (!(error instanceof Error) || !("code" in error) || ![
						"TASK_BASELINE_MIGRATION_REQUIRED",
						"TASK_HISTORY_UNAVAILABLE",
						"HISTORY_UNAVAILABLE",
						"SNAPSHOT_CHANGED"
					].includes(String(error.code))) throw error;
					taskBaseline = { status: "migration-required" };
				}
			}
			return {
				action: "read",
				features: { perSourceSelection: 1 },
				...generationReadiness ? { generationReadiness } : {},
				...preparations ? { preparations } : {},
				styles: memberDefaults(state).styles,
				fonts: resolvedFontCatalog(caps?.fonts ?? []).map(({ fontId, family, style, faceIndex, available, reason, label, chineseRecommended, glyphSample, glyphCheck, missingGlyphs }) => ({
					fontId,
					family,
					style,
					faceIndex,
					...label !== void 0 ? { label } : {},
					chineseRecommended: chineseRecommended === true,
					glyphSample: glyphSample ?? "",
					glyphCheck: glyphCheck ?? "UNVERIFIED",
					missingGlyphs: missingGlyphs ?? [],
					available: typeof available !== "boolean" || available,
					...reason ? { reason } : {}
				})),
				platforms: Object.keys(state.styles.covers).map((platform) => ({
					id: platform,
					label: {
						douyin: "抖音",
						wechat_channels: "微信视频号",
						kuaishou: "快手"
					}[platform] ?? platform,
					covers: {
						vertical: {
							production: true,
							upload: [
								"douyin",
								"wechat_channels",
								"kuaishou"
							].includes(platform)
						},
						horizontal: {
							production: true,
							upload: platform === "douyin"
						}
					}
				})),
				sampleAvailability: caps ? caps.sampleAvailability ?? {
					status: "UNAVAILABLE",
					code: "ARK_SAMPLE_SOURCE_UNVERIFIED"
				} : {
					status: "UNKNOWN",
					code: null
				},
				limits: caps?.limits ?? {},
				samples: (caps?.samples ?? []).map((sample) => ({
					sampleId: sample.sampleId,
					label: sample.label,
					kind: sample.source.kind,
					provenance: sample.provenance ?? "UNVERIFIED"
				})),
				...draft ? { draft } : {},
				currentTask,
				...taskBaseline ? { taskBaseline } : {},
				...includePersistenceBinding ? { persistenceBinding: { root: this.store.root } } : {}
			};
		}
		if (request.action === "bindAudioSource" && request.source !== void 0) {
			if (request.receiptId !== void 0) fail("INVALID_SOURCE");
			if (!caller || caller.sessionId !== request.sessionId) fail("SOURCE_NOT_AUTHORIZED");
			this.owned(id, request.sessionId);
			exact(request.source, ["path", "sha256"]);
			if (![
				".wav",
				".mp3",
				".m4a",
				".aac",
				".flac",
				".ogg"
			].includes(extname(request.source.path).toLowerCase())) fail("INVALID_SOURCE");
			await this.pinnedContentFile(request.source);
			id.check();
			this.owned(id, request.sessionId);
			const source = {
				...request.source,
				sessionId: request.sessionId,
				kind: "audio",
				scope: "session"
			};
			const sourceId = await this.store.update(id.ownerKey, id.check, (state) => {
				const existing = Object.entries(state.sources).find(([, value]) => value.scope === "session" && !value.receiptId && value.sessionId === source.sessionId && value.kind === "audio" && value.path === source.path && value.sha256 === source.sha256);
				if (existing) return existing[0];
				const key = randomUUID();
				state.sources[key] = source;
				return key;
			});
			return {
				action: request.action,
				source: {
					sourceId,
					sha256: source.sha256,
					kind: source.kind
				}
			};
		}
		if (request.action === "bindSource" || request.action === "bindAudioSource") {
			if (caller) fail("SOURCE_UPLOAD_UI_ONLY");
			this.owned(id, request.sessionId);
			const receiptId = request.receiptId;
			if (!safeText(receiptId)) fail("INVALID_SOURCE");
			const file = await this.bindings.resolveUpload(request.sessionId, receiptId);
			id.check();
			await pinnedFile(file);
			id.check();
			const sourceId = randomUUID(), kind = file.kind;
			if (request.action === "bindAudioSource" !== (kind === "audio")) fail("INVALID_SOURCE");
			const frameSeconds = request.action === "bindSource" ? request.frameSeconds : void 0;
			this.frame(frameSeconds);
			this.owned(id, request.sessionId);
			await this.store.update(id.ownerKey, id.check, (state) => {
				state.sources[sourceId] = {
					sessionId: request.sessionId,
					path: file.path,
					sha256: file.sha256,
					kind,
					receiptId,
					scope: "session"
				};
			});
			return {
				action: request.action,
				source: {
					sourceId,
					sha256: file.sha256,
					kind,
					...frameSeconds === void 0 ? {} : { frameSeconds }
				}
			};
		}
		if (request.action === "bindContext") {
			if (caller) fail("CONTEXT_UI_ONLY");
			this.owned(id, request.sessionId);
			const result = await this.store.update(id.ownerKey, id.check, (state) => {
				if (request.ref === null) {
					Reflect.deleteProperty(state.draftBindings, request.sessionId);
					if (state.draftGrants) Reflect.deleteProperty(state.draftGrants, request.sessionId);
					return { context: null };
				}
				const draft = this.draft(state, request.ref);
				this.grant(state, request.sessionId, draft.draftId);
				state.draftBindings[request.sessionId] = draft.draftId;
				return {
					context: {
						kind: "video-settings-context.v1",
						draftId: draft.draftId,
						draftVersion: draft.version,
						target: draft.target,
						scope: draft.scope,
						task: draft.task,
						previewId: draft.preview?.previewId ?? null,
						ownerEpoch: id.ownerEpoch
					},
					draft: clone(draft)
				};
			});
			await this.bindings.injectContext(request.sessionId, result.context);
			id.check();
			return {
				action: "bindContext",
				...result
			};
		}
		if (request.action === "inspectPlan") {
			if (!this.bindings.inspectPlan) fail("PLAN_INSPECTION_UNAVAILABLE");
			const state = await this.store.read(id.ownerKey, id.check), draft = this.draft(state, request.ref, caller);
			if (draft.target.kind !== "generation") fail("INVALID_REQUEST");
			const sessionId = caller?.sessionId ?? request.sessionId ?? draft.task?.sessionId;
			if (sessionId) this.owned(id, sessionId);
			const inspection = await this.bindings.inspectPlan(draft.style, {
				captured: id.captured,
				draftId: draft.draftId,
				...sessionId ? { sessionId } : {},
				signal
			});
			id.check();
			const current = await this.store.read(id.ownerKey, id.check);
			this.draft(current, request.ref, caller);
			return {
				action: "inspectPlan",
				draft: clone(draft),
				...inspection
			};
		}
		if (request.action === "preview") return this.preview(request, id, caller, signal);
		if (request.action === "render") return this.render(request, id, caller, signal);
		if (request.action === "artifact") return this.artifact(request, id, caller);
		return this.store.update(id.ownerKey, id.check, async (state) => {
			const defaults = memberDefaults(state);
			if (caller?.tool && [
				"patchDraft",
				"resetDraft",
				"copyStyle",
				"saveDefault",
				"applyTask"
			].includes(request.action) && "ref" in request && this.draft(state, request.ref, caller).target.kind === "cover") fail("COVER_SETTINGS_UI_REQUIRED");
			switch (request.action) {
				case "openDraft": {
					validateTarget(request.target);
					const defaultsOnly = request.scope === "defaults" && request.target.kind !== "generation";
					if (defaultsOnly && request.task !== void 0) fail("INVALID_REQUEST");
					const sessionId = caller?.sessionId ?? request.contextSessionId;
					const session = sessionId ? this.owned(id, sessionId) : void 0;
					const task = defaultsOnly ? null : request.task ?? (session ? this.currentTask(state, id, session) : null);
					const taskState = task ? await this.task(state, id, task, caller) : void 0;
					const base = taskState ? await this.taskStyles(taskState, id, caller, void 0, [request.target], request.target.kind === "generation" ? void 0 : defaults) : void 0;
					const scope = request.scope ?? (task ? "task" : "preview");
					if (![
						"task",
						"preview",
						"defaults"
					].includes(scope) || scope === "task" && !task) fail("TASK_NOT_OWNED");
					const draft = {
						draftId: randomUUID(),
						version: 1,
						baseRevision: defaultRevision(defaults, request.target),
						target: clone(request.target),
						scope,
						task,
						style: clone(getStyle(base?.styles ?? defaults.styles, request.target)),
						preview: null,
						dirty: false,
						updatedAt: Date.now()
					};
					if (task) {
						const override = state.tasks[taskKey(task)]?.overrides[targetKey(request.target)];
						if (override) draft.style = clone(override);
					}
					state.drafts[draft.draftId] = draft;
					if (sessionId) {
						this.grant(state, sessionId, draft.draftId);
						if (!defaultsOnly) state.draftBindings[sessionId] = draft.draftId;
					}
					return {
						action: "openDraft",
						draft: clone(draft)
					};
				}
				case "patchDraft":
				case "resetDraft": {
					const draft = this.draft(state, request.ref, caller), before = clone(draft.style);
					let nextStyle;
					try {
						nextStyle = request.action === "resetDraft" ? clone(getStyle(createDefaultStyles(), draft.target)) : patchStyle(draft.target, draft.style, request.patch);
					} catch (error) {
						if (request.action !== "patchDraft" || !(error instanceof Error) || !("code" in error) || error.code !== "INVALID_STYLE") throw error;
						const detail = error;
						const field = detail.field && detail.field.length <= 160 && /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*|\[\d{1,3}\])*$/u.test(detail.field) ? detail.field.replace(/^(subtitle|cover|editing|generation|style|patch)\./u, "") : "";
						throw new RequestValidationError(validationField("patchDraft", "request.patch" + (field ? "." + field : "")), detail.expected ?? "符合所选草稿类型的字段及范围");
					}
					if (draft.target.kind === "editing") assertOriginalColor(setStyle(defaults.styles, draft.target, nextStyle), [draft.target]);
					draft.style = nextStyle;
					const styles = setStyle(defaults.styles, draft.target, draft.style);
					if (this.fontSelection(before) !== this.fontSelection(draft.style)) await this.verifyDraftFonts(styles, draft.target, signal);
					id.check();
					signal.throwIfAborted();
					if (request.action === "resetDraft" && draft.target.kind === "cover" && draft.task === null && draft.scope !== "task") draft.baseRevision = defaultRevision(defaults, draft.target);
					draft.version++;
					draft.dirty = true;
					draft.updatedAt = Date.now();
					delete draft.previewRequestId;
					return {
						action: request.action,
						draft: clone(draft),
						changes: styleChanges(before, draft.style)
					};
				}
				case "copyStyle": {
					const from = this.draft(state, request.ref, caller);
					if (!Array.isArray(request.targets) || request.targets.length < 1 || request.targets.length > 10) fail("INVALID_STYLE");
					return {
						action: "copyStyle",
						drafts: request.targets.map((target) => {
							validateTarget(target);
							if (target.kind !== from.target.kind) fail("INVALID_STYLE");
							const style = copyStyle(from.target, from.style, target, getStyle(defaults.styles, target));
							const draft = {
								...clone(from),
								draftId: randomUUID(),
								version: 1,
								baseRevision: defaultRevision(defaults, target),
								target: clone(target),
								style,
								preview: null,
								dirty: true,
								updatedAt: Date.now()
							};
							delete draft.previewRequestId;
							state.drafts[draft.draftId] = draft;
							for (const [sessionId, ids] of Object.entries(state.draftGrants ?? {})) if (ids.includes(from.draftId)) this.grant(state, sessionId, draft.draftId);
							return clone(draft);
						})
					};
				}
				case "saveDefault":
				case "applyTask": {
					const draft = this.draft(state, request.ref, caller);
					if (request.action === "applyTask" && draft.scope === "defaults" && draft.task === null && draft.target.kind !== "generation") fail("INVALID_REQUEST");
					if (draft.target.kind === "editing") assertOriginalColor(setStyle(defaults.styles, draft.target, draft.style), [draft.target]);
					if (request.previewId !== void 0) await this.checkPreview(draft, request.previewId, id, caller);
					const styles = setStyle(defaults.styles, draft.target, draft.style);
					if (this.fontSelection(getStyle(defaults.styles, draft.target)) !== this.fontSelection(draft.style)) await this.verifyDraftFonts(styles, draft.target, signal);
					id.check();
					signal.throwIfAborted();
					if (request.action === "saveDefault") {
						let unchanged = request.expectedRevision === defaultRevision(defaults, draft.target) || draft.target.kind === "cover" && request.expectedRevision === defaults.revision;
						if (!unchanged && state.styles.subtitleRatios === void 0 && !(draft.target.kind === "subtitle" && draft.target.ratio)) {
							const legacy = clone(defaults.styles);
							delete legacy.subtitleRatios;
							unchanged = request.expectedRevision === styleSha256(legacy);
						}
						if (request.expectedRevision !== draft.baseRevision || !unchanged) throw new Rejected("DEFAULTS_CONFLICT", clone(draft), clone(defaults.styles));
						if (draft.target.kind === "editing" && draft.style.audio.music.mode === "selected") fail("INVALID_STYLE");
						const before = clone(getStyle(defaults.styles, draft.target));
						state.styles = setStyle(state.styles, draft.target, draft.style);
						state.defaultsRevision = styleSha256(state.styles);
						if (state.unselectedFontTargets) state.unselectedFontTargets = state.unselectedFontTargets.filter((key) => key !== targetKey(draft.target));
						const saved = memberDefaults(state);
						draft.baseRevision = defaultRevision(saved, draft.target);
						draft.scope = "defaults";
						draft.dirty = false;
						return {
							action: "saveDefault",
							styles: saved.styles,
							draft: clone(draft),
							changes: styleChanges(before, draft.style)
						};
					}
					const task = await this.task(state, id, request.task, caller);
					await this.taskStyles(task, id, caller, void 0, [draft.target], draft.target.kind === "generation" ? void 0 : defaults);
					if (draft.target.kind === "editing") await this.editing(state, styles, [draft.target], id, caller, request.task.sessionId);
					task.overrides[targetKey(draft.target)] = clone(draft.style);
					draft.scope = "task";
					draft.task = clone(request.task);
					draft.dirty = false;
					return {
						action: "applyTask",
						draft: clone(draft)
					};
				}
				default: throw new Rejected("INVALID_REQUEST");
			}
		});
	}
	async readTranscriptWords(refs, wav, read, sourceAccess) {
		if (!refs || !wav) fail("TRANSCRIPT_NOT_AVAILABLE");
		const words = [], documents = [];
		let previousSample = 0, sourceSamples;
		for (const ref of refs) {
			await sourceAccess();
			const bytes = await read(ref.path);
			await sourceAccess();
			if (sha(bytes) !== ref.sha256) fail("SOURCE_CHANGED");
			let transcript;
			try {
				transcript = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
			} catch {
				fail("TRANSCRIPT_INVALID");
			}
			if (!object(transcript) || transcript.schema_version !== "baishang-local-wav-transcript.v1" || transcript.status !== "TRANSCRIBED_NOT_QC" || !object(transcript.source) || transcript.source.sha256 !== wav.sha256 || !Number.isSafeInteger(transcript.source.samples) || transcript.source.samples <= 0 || !Array.isArray(transcript.words)) fail("TRANSCRIPT_INVALID");
			if (sourceSamples !== void 0 && sourceSamples !== transcript.source.samples) fail("TRANSCRIPT_INVALID");
			sourceSamples = transcript.source.samples;
			const timeline = Object.hasOwn(transcript, "timeline") ? transcript.timeline : {
				coordinate_system: "SOURCE_WAV_ABSOLUTE_SECONDS",
				start_sample: 0,
				end_sample: transcript.source.samples,
				sample_rate: 16e3
			};
			if (!object(timeline) || timeline.coordinate_system !== "SOURCE_WAV_ABSOLUTE_SECONDS" || timeline.sample_rate !== 16e3 || !Number.isSafeInteger(timeline.start_sample) || !Number.isSafeInteger(timeline.end_sample)) fail("TRANSCRIPT_INVALID");
			const first = timeline.start_sample, last = timeline.end_sample;
			if (first < previousSample || first >= last || last > transcript.source.samples) fail("TRANSCRIPT_INVALID");
			previousSample = last;
			documents.push(transcript);
			if (transcript.segments !== void 0) {
				if (!Array.isArray(transcript.segments)) fail("TRANSCRIPT_INVALID");
				const flat = [];
				for (const segment of transcript.segments) {
					if (!object(segment) || !Array.isArray(segment.words)) fail("TRANSCRIPT_INVALID");
					const segmentWords = segment.words;
					flat.push(...segmentWords);
				}
				if (canonicalJson(flat) !== canonicalJson(transcript.words)) fail("TRANSCRIPT_INVALID");
			}
			if (words.length + transcript.words.length > 2e4) fail("TRANSCRIPT_TOO_LARGE");
			let previousEnd = first / 16e3;
			for (const word of transcript.words) {
				if (!object(word) || typeof word.word !== "string" || !word.word.trim() || Array.from(word.word).length > 4096 || /[\u0000-\u001f]/u.test(word.word) || typeof word.start !== "number" || !Number.isFinite(word.start) || typeof word.end !== "number" || !Number.isFinite(word.end) || word.start < previousEnd - 1e-8 || word.end <= word.start || word.end > last / 16e3 + 1e-8) fail("TRANSCRIPT_INVALID");
				words.push({
					wordIndex: words.length,
					text: word.word,
					startSeconds: word.start,
					endSeconds: word.end
				});
				previousEnd = word.end;
			}
		}
		if (!words.length) fail("TRANSCRIPT_NOT_AVAILABLE");
		return {
			words,
			documents
		};
	}
	clip(value) {
		if (value === void 0) return void 0;
		exact(value, ["startSeconds", "endSeconds"]);
		if (!Number.isFinite(value.startSeconds) || !Number.isFinite(value.endSeconds) || value.startSeconds < 0 || value.endSeconds <= value.startSeconds) fail("INVALID_SOURCE");
		return clone(value);
	}
	async authorizedSource(state, sourceId, id, caller, sessionId, verifyBytes = true) {
		const source = state.sources[sourceId];
		if (!source) fail("SOURCE_NOT_AUTHORIZED");
		id.retainDependency?.(canonicalJson(["source", sourceId]));
		if (source.scope !== "member-default-audio") {
			this.owned(id, source.sessionId);
			if (caller && caller.sessionId !== source.sessionId || sessionId !== void 0 && sessionId !== source.sessionId) fail("TASK_NOT_OWNED");
			if (source.receiptId) {
				id.retainUpload?.(source);
				const current = await this.bindings.resolveUpload(source.sessionId, source.receiptId, verifyBytes);
				id.check();
				this.owned(id, source.sessionId);
				if (current.path !== source.path || current.sha256 !== source.sha256 || current.kind !== source.kind) fail("SOURCE_CHANGED");
			}
		} else if (source.kind !== "audio") fail("SOURCE_NOT_AUTHORIZED");
		if (source.scope === "session" && !source.receiptId) this.bindings.assertContentReadPath(source.path);
		if (verifyBytes) await pinnedFile(source, true);
		id.check();
		return source;
	}
	editingPreferences(editing) {
		if (!editing?.selection || !Object.hasOwn(editing.selection, "frameRanges")) return editing;
		const { frameRanges: _frameEvidence, ...selection } = editing.selection;
		return {
			...editing,
			selection
		};
	}
	async editing(state, styles, targets, id, caller, sessionId, sourceKind, verifyBytes = true) {
		if (sourceKind === "image") {
			if (targets.some((target) => target.kind === "editing")) fail("EDIT_VIDEO_REQUIRED");
			return;
		}
		if (!styles.editing && !targets.some((target) => target.kind === "editing")) return void 0;
		const preferences = getStyle(styles, { kind: "editing" });
		const { music, ...audio } = preferences.audio;
		if (music.mode === "none") return {
			...preferences,
			audio: {
				...audio,
				music: { mode: "none" }
			}
		};
		const file = await this.authorizedSource(state, music.sourceId, id, caller, sessionId, verifyBytes);
		if (file.kind !== "audio") fail("INVALID_SOURCE");
		return {
			...preferences,
			audio: {
				...audio,
				music: {
					mode: "selected",
					volume: music.volume,
					resource: {
						path: file.path,
						sha256: file.sha256
					}
				}
			}
		};
	}
	/** Every result/read uses the current grant document, not the grant captured at start. */
	async inputAccess(input, id, caller, checkEditing = true, verifyBytes = true, authorityCaps) {
		const source = input.snapshot.composition?.source ?? input.snapshot.ingest?.originalSource ?? input.source;
		if (input.snapshot.ingest && canonicalJson({
			kind: input.source.kind,
			path: input.source.path,
			sha256: input.source.sha256
		}) !== canonicalJson(input.snapshot.ingest.workingSource)) fail("SOURCE_CHANGED");
		const state = await this.store.readAuthority(id.ownerKey, id.check);
		if (caller) {
			this.owned(id, caller.sessionId, false);
			for (const ref of input.snapshot.draftRefs) {
				if (!state.draftGrants?.[caller.sessionId]?.includes(ref.draftId)) fail("DRAFT_NOT_OWNED");
				id.retainDependency?.(canonicalJson(["draft", ref.draftId]));
				id.retainDependency?.(canonicalJson([
					"draftGrant",
					caller.sessionId,
					ref.draftId
				]));
			}
		}
		const sessionId = input.snapshot.sessionId || caller?.sessionId;
		if (sessionId) this.owned(id, sessionId, false);
		const binding = input.snapshot.sourceBinding;
		const caps = !binding || "sampleId" in binding ? !verifyBytes && authorityCaps ? authorityCaps : await this.bindings.capabilities() : void 0;
		id.check();
		const sample = caps?.samples.some((item) => item.source.path === source.path && item.source.sha256 === source.sha256 && item.source.kind === source.kind) ?? false;
		const namedSource = binding && "sourceId" in binding ? state.sources[binding.sourceId] : void 0;
		const sourceEntry = binding && "sourceId" in binding && namedSource ? [binding.sourceId, namedSource] : !binding ? Object.entries(state.sources).find(([, item]) => item.path === source.path && item.sha256 === source.sha256 && item.kind === source.kind) : void 0;
		if (binding && "sourceId" in binding) {
			const authorized = await this.authorizedSource(state, binding.sourceId, id, caller, sessionId, verifyBytes);
			if (authorized.path !== source.path || authorized.sha256 !== source.sha256 || authorized.kind !== source.kind) fail("SOURCE_CHANGED");
		} else if (binding && "sampleId" in binding) {
			if (!caps?.samples.some((item) => item.sampleId === binding.sampleId && item.source.path === source.path && item.source.sha256 === source.sha256 && item.source.kind === source.kind)) fail("SOURCE_CHANGED");
		} else if (binding && "sessionId" in binding) {
			if (binding.sessionId !== sessionId || caller && caller.sessionId !== binding.sessionId) fail("SOURCE_NOT_AUTHORIZED");
			this.owned(id, binding.sessionId, false);
		} else if (!sample) if (sourceEntry) await this.authorizedSource(state, sourceEntry[0], id, caller, sessionId, verifyBytes);
		else if (!sessionId) fail("SOURCE_NOT_AUTHORIZED");
		else this.owned(id, sessionId, false);
		if (input.snapshot.composition) {
			const composition = input.snapshot.composition;
			if (canonicalJson(composition.output) !== canonicalJson(input.snapshot.ingest?.originalSource)) fail("SOURCE_CHANGED");
			for (const item of composition.input.clips) {
				this.bindings.assertContentReadPath(item.source.path);
				if (verifyBytes) await pinnedFile(item.source, true);
				id.check();
			}
		}
		if (verifyBytes) {
			await pinnedFile(source, true);
			if (input.snapshot.ingest) await pinnedFile(input.source, true);
		}
		id.check();
		if (input.lockedDialogue) {
			this.bindings.assertContentReadPath(input.lockedDialogue.path);
			if (verifyBytes) await pinnedFile(input.lockedDialogue, true);
			id.check();
		}
		if (checkEditing) {
			if (!("mode" in input)) fail("SOURCE_CHANGED");
			if (canonicalJson(await this.editing(state, frozenStyles(input.snapshot.styles, input.snapshot.targets), input.snapshot.targets, id, caller, sessionId, source.kind, verifyBytes) ?? null) !== canonicalJson(this.editingPreferences(input.editing) ?? null)) fail("SOURCE_CHANGED");
		}
		const current = await this.store.readAuthority(id.ownerKey, id.check);
		if (sourceEntry && canonicalJson(current.sources[sourceEntry[0]] ?? null) !== canonicalJson(sourceEntry[1])) fail("SOURCE_NOT_AUTHORIZED");
		const music = "mode" in input ? input.snapshot.styles.editing?.audio.music : void 0;
		if (checkEditing && music?.mode === "selected" && canonicalJson(current.sources[music.sourceId] ?? null) !== canonicalJson(state.sources[music.sourceId] ?? null)) fail("SOURCE_NOT_AUTHORIZED");
		if (caller) {
			for (const ref of input.snapshot.draftRefs) if (!current.draftGrants?.[caller.sessionId]?.includes(ref.draftId)) fail("DRAFT_NOT_OWNED");
		}
		id.check();
		if (sessionId) this.owned(id, sessionId, false);
		if (caller && caller.sessionId !== sessionId) this.owned(id, caller.sessionId, false);
		return caps;
	}
	comparison(result, input) {
		const find = (role) => {
			const artifact = result.artifacts.find((item) => item.kind === "preview" && item.role === role);
			return artifact && extname(artifact.path) === ".mp4" ? {
				artifactPath: artifact.path,
				sha256: artifact.sha256,
				sourceSha256: input.source.sha256,
				...artifact.parentSha256 ? { parentSha256: artifact.parentSha256 } : {},
				...artifact.startSeconds !== void 0 && artifact.endSeconds !== void 0 ? { clip: {
					startSeconds: artifact.startSeconds,
					endSeconds: artifact.endSeconds
				} } : {}
			} : null;
		};
		const before = find("before-editing-video"), after = find("after-editing-video");
		return {
			before,
			after,
			...!before || !after ? { unavailableReason: "COMPARISON_ARTIFACT_UNAVAILABLE" } : {}
		};
	}
	frame(value) {
		if (value !== void 0 && (!Number.isFinite(value) || value < 0)) fail("INVALID_SOURCE");
	}
	async source(state, source, id, caps, caller, expectedSessionId, beforeVerify) {
		const selected = source ?? { sampleId: caps.samples[0]?.sampleId ?? "" };
		this.frame(selected.frameSeconds);
		let file;
		if ("sampleId" in selected) {
			exact(selected, ["sampleId", "frameSeconds"]);
			const sample = caps.samples.find((item) => item.sampleId === selected.sampleId);
			if (!sample) fail(caps.sampleAvailability?.code ?? "INVALID_SOURCE");
			file = clone(sample.source);
		} else if ("sourceId" in selected) {
			exact(selected, ["sourceId", "frameSeconds"]);
			const stored = await this.authorizedSource(state, selected.sourceId, id, caller, expectedSessionId, !beforeVerify);
			if (stored.kind === "audio") fail("INVALID_SOURCE");
			file = {
				path: stored.path,
				sha256: stored.sha256,
				kind: stored.kind
			};
		} else {
			exact(selected, [
				"path",
				"sha256",
				"frameSeconds"
			]);
			if (!caller || expectedSessionId !== void 0 && expectedSessionId !== caller.sessionId) fail("SOURCE_NOT_AUTHORIZED");
			this.owned(id, caller.sessionId);
			this.bindings.assertContentReadPath(selected.path);
			const path = await realpath(selected.path);
			id.check();
			this.bindings.assertContentReadPath(path);
			file = {
				path,
				sha256: selected.sha256,
				kind: mediaKind(path)
			};
		}
		if (selected.frameSeconds !== void 0) file.frameSeconds = selected.frameSeconds;
		beforeVerify?.(file);
		if (beforeVerify && "sourceId" in selected) await this.authorizedSource(state, selected.sourceId, id, caller, expectedSessionId);
		await pinnedFile(file, true);
		id.check();
		return file;
	}
	async pinnedContentFile(file) {
		this.bindings.assertContentReadPath(file.path);
		await pinnedFile(file);
	}
	async content(content, id, caller, source, caps) {
		exact(content, [
			"title",
			"subtitle",
			"subtitleText",
			"subtitleCues",
			subtitleSourceV1Field,
			"subtitleFile",
			"transcriptRefs",
			"wav",
			"platformCopy"
		]);
		let subtitleSource = content[subtitleSourceV1Field];
		if (subtitleSource !== void 0 && !isSubtitleSource(subtitleSource)) fail("INVALID_CONTENT");
		const wechatTitleDraft = content.platformCopy !== void 0 && validatePlatformCopy(content.platformCopy);
		if (content.subtitleFile) {
			const file = content.subtitleFile;
			exact(file, ["path", "sha256"]);
			if (!caller || content.subtitleCues || content.transcriptRefs?.length || content.wav) fail("INVALID_CONTENT");
			this.owned(id, caller.sessionId);
			if (!/\.(srt|vtt)$/iu.test(file.path)) fail("SUBTITLE_FILE_FORMAT_UNSUPPORTED");
			await this.pinnedContentFile(file);
			id.check();
			const fd = await open(file.path, readFlags), chunks = [];
			let size = 0;
			try {
				const info = await fd.stat();
				id.check();
				if (!info.isFile()) fail("SOURCE_CHANGED");
				if (info.size > 16 * 1024 * 1024) fail("SUBTITLE_FILE_TOO_LARGE");
				const chunksFromFile = fd.createReadStream({ autoClose: false });
				for await (const chunk of chunksFromFile) {
					id.check();
					size += chunk.length;
					if (size > info.size || size > 16 * 1024 * 1024) fail("SOURCE_CHANGED");
					chunks.push(chunk);
				}
			} finally {
				await fd.close();
			}
			const bytes = Buffer.concat(chunks);
			id.check();
			if (sha(bytes) !== file.sha256) fail("SOURCE_CHANGED");
			await this.pinnedContentFile(file);
			id.check();
			const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
			const timestamp = (raw) => {
				const match = raw.match(/^(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})$/u);
				if (!match || Number(match[2]) > 59 || Number(match[3]) > 59) fail("SUBTITLE_FILE_INVALID_TIMING");
				return Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1e3;
			};
			const cues = [];
			for (const block of text.trim().split(/\n[\t ]*\n/gu)) {
				const lines = block.split("\n");
				const [header = ""] = lines;
				if (/^WEBVTT(?:\s|$)|^NOTE(?:\s|$)/u.test(header)) continue;
				if (/^(STYLE|REGION)(?:\s|$)/u.test(header)) continue;
				if (!header.includes("-->")) lines.shift();
				const [, start, end] = lines.shift()?.match(/^(\S+)\s+-->\s+(\S+)(?:\s+.*)?$/u) ?? [];
				if (start === void 0 || end === void 0 || !lines.length) fail("SUBTITLE_FILE_INVALID_TIMING");
				const cueText = lines.join("\n").replace(/<\/?(?:b|i|u|font|c|v|lang)(?:[ .][^<>]*)?>/giu, "").replace(/&(amp|lt|gt|nbsp);/gu, (_, name) => ({
					amp: "&",
					lt: "<",
					gt: ">",
					nbsp: " "
				})[name]);
				cues.push({
					text: cueText,
					start: timestamp(start),
					end: timestamp(end)
				});
			}
			content = {
				...content,
				subtitleCues: cues
			};
			subtitleSource = "SUBTITLE_FILE";
			delete content.subtitleFile;
		}
		for (const key of [
			"title",
			"subtitle",
			"subtitleText"
		]) if (content[key] !== void 0) validateContentText(content[key], "request.content." + key);
		if (content.subtitleCues !== void 0) {
			if (!Array.isArray(content.subtitleCues) || !content.subtitleCues.length || content.transcriptRefs?.length || content.wav) fail("INVALID_CONTENT");
			let previous = 0;
			for (const cue of content.subtitleCues) {
				exact(cue, [
					"text",
					"start",
					"end",
					"layers"
				]);
				if (cue.layers !== void 0) {
					if (!Array.isArray(cue.layers) || !cue.layers.length || cue.layers.length > 8) fail("INVALID_CONTENT");
					const ids = /* @__PURE__ */ new Set();
					for (const layer of cue.layers) {
						exact(layer, [
							"trackId",
							"text",
							"layout"
						]);
						exact(layer.layout, [
							"x",
							"y",
							"fontSizePx",
							"color",
							"maxLines",
							"maxCharsPerLine",
							"lineSpacingPx",
							"align"
						]);
						if (!/^[a-zA-Z0-9_-]{1,64}$/u.test(layer.trackId) || ids.has(layer.trackId) || typeof layer.text !== "string" || !layer.text.trim()) fail("INVALID_CONTENT");
						ids.add(layer.trackId);
						for (const [key, min, max, integer] of [
							[
								"x",
								0,
								1,
								false
							],
							[
								"y",
								0,
								1,
								false
							],
							[
								"fontSizePx",
								1,
								4096,
								false
							],
							[
								"maxLines",
								1,
								8,
								true
							],
							[
								"maxCharsPerLine",
								1,
								120,
								true
							],
							[
								"lineSpacingPx",
								0,
								1024,
								false
							]
						]) {
							const value = layer.layout[key];
							if (value !== void 0 && (!Number.isFinite(value) || value < min || value > max || integer && !Number.isSafeInteger(value))) fail("INVALID_CONTENT");
						}
						if (layer.layout.color !== void 0 && !/^#[0-9A-Fa-f]{6}$/u.test(layer.layout.color) || layer.layout.align !== void 0 && ![
							"left",
							"center",
							"right"
						].includes(layer.layout.align)) fail("INVALID_CONTENT");
					}
					if (cue.text !== cue.layers.map((layer) => layer.text).join("\n")) fail("INVALID_CONTENT");
				}
				if (typeof cue.text !== "string" || !cue.text.trim() || cue.text.length > 4096 || /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(cue.text) || !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.start < previous || cue.end <= cue.start) fail("INVALID_CONTENT");
				previous = cue.end;
			}
		}
		const result = { ...content };
		if (content.subtitleCues !== void 0) result[subtitleSourceV1Field] = subtitleSource ?? "USER_EDITED";
		if (wechatTitleDraft) result.wechatTitleDraft = true;
		if (source && "sampleId" in source) {
			result.title ??= "AI新媒体员工工作台";
			result.subtitleText ??= "AI新媒体员工工作台";
		}
		delete result.transcriptRefs;
		for (const file of [...content.transcriptRefs ?? [], ...content.wav ? [content.wav] : []]) {
			exact(file, ["path", "sha256"]);
			if (!caller) fail("SOURCE_NOT_AUTHORIZED");
			this.owned(id, caller.sessionId);
			await this.pinnedContentFile(file);
			id.check();
		}
		if (content.transcriptRefs) result.transcripts = clone(content.transcriptRefs);
		if (source && "sampleId" in source && content.transcriptRefs === void 0 && content.wav === void 0) {
			const sample = caps?.samples.find((item) => item.sampleId === source.sampleId);
			if (sample?.transcripts) result.transcripts = clone(sample.transcripts);
			if (sample?.wav) result.wav = clone(sample.wav);
			for (const file of [...result.transcripts ?? [], ...result.wav ? [result.wav] : []]) {
				await this.pinnedContentFile(file);
				id.check();
			}
		}
		return result;
	}
	/** Read the original producer from this operation's owned preparation. */
	/** The sealed producer of this version's ingest: the redo ancestor whose own sealed request carries that exact ingest. */
	async archivedIngestProducer(bound, input, task, id, control) {
		const own = {
			rendererIdentity: input.snapshot.rendererIdentity,
			runtime: input.runtime
		};
		const redoOf = (receipt) => {
			const value = receipt?.redo_of_version;
			return typeof value === "number" ? value : null;
		};
		let declared = redoOf(bound.receipt);
		let version = bound.reservation.version;
		let found;
		for (let step = 0; step < 32 && declared !== null && declared > 0 && declared < version; step += 1) {
			if (!control.readBase) break;
			const prior = await control.readBase(declared);
			if (prior.reservation.workId !== bound.reservation.workId || prior.reservation.version !== declared || canonicalJson(prior.task) !== canonicalJson(task)) fail("EXECUTION_BINDING_UNAVAILABLE");
			const priorReceipt = prior.receipt;
			if (!priorReceipt || typeof priorReceipt.facts?.requestFileSha256 !== "string") break;
			const original = await this.sealedRenderRequest({
				path: join(priorReceipt.output_root, "render-request.json"),
				sha256: priorReceipt.facts.requestFileSha256
			}, id);
			if (original.requestSha256 !== priorReceipt.request_sha256) fail("RENDER_REQUEST_CHANGED");
			if (canonicalJson(original.ingest ?? null) !== canonicalJson(input.snapshot.ingest)) break;
			found = {
				snapshot: original.snapshot,
				runtime: original.runtime
			};
			version = declared;
			declared = redoOf(priorReceipt);
		}
		if (!found) return own;
		const producer = sealedProducer(found.snapshot, found.runtime);
		return {
			rendererIdentity: clone(producer.rendererIdentity),
			runtime: clone(producer.runtime)
		};
	}
	async ingestVerificationContext(ingest, task, operationId, id, caller, signal, verifiedProducer) {
		const read = async () => {
			id.check();
			signal.throwIfAborted();
			if (!operationId || !this.bindings.asrPreparation) return verifiedProducer;
			const record = await this.asrRecord({
				action: "read",
				task,
				operationId
			}, id, caller, signal);
			if (!record) return verifiedProducer;
			const session = this.owned(id, task.sessionId);
			if (record.ownerKey !== id.ownerKey || canonicalJson(record.task) !== canonicalJson(task) || record.operationId !== operationId || record.cwd !== session.cwd || record.selection.cwd !== session.cwd || canonicalJson(record.selection.request.task) !== canonicalJson(task) || record.selection.request.operationId !== operationId || canonicalJson(record.selection.selected.ingest ?? null) !== canonicalJson(ingest) || !this.bindings.canReadSealedSelection?.(record.selection) && canonicalJson(Object.entries(record.selection.runtime).map(([role, pin]) => [role, pin?.sha256 ?? null]).sort()) !== canonicalJson(Object.entries(this.bindings.runtime).map(([role, pin]) => [role, pin?.sha256 ?? null]).sort())) fail("INGEST_PRODUCER_BINDING_CHANGED");
			await this.checkAsrSelection(record.selection, id, caller, signal, false, false, false, true);
			const producer = clone({
				rendererIdentity: record.selection.rendererIdentity,
				runtime: record.selection.runtime
			});
			if (verifiedProducer && canonicalJson(producer) !== canonicalJson(verifiedProducer)) fail("INGEST_PRODUCER_BINDING_CHANGED");
			return producer;
		};
		const historicalProducer = await read();
		return {
			...historicalProducer ? { historicalProducer } : {},
			assertCurrent: async () => {
				if (canonicalJson(await read() ?? null) !== canonicalJson(historicalProducer ?? null)) fail("INGEST_PRODUCER_BINDING_CHANGED");
			}
		};
	}
	async verifyInput(input, id, caller, access, signal = new AbortController().signal, producerOperationId, historicalProducer) {
		const authorityCaps = access ? (await access(), void 0) : await this.inputAccess(input, id, caller);
		const tick = () => new Promise((resolve) => {
			signal.throwIfAborted();
			resolve();
		});
		if (input.snapshot.ingest) {
			const producer = await this.ingestVerificationContext(input.snapshot.ingest, {
				sessionId: input.snapshot.sessionId,
				taskId: input.snapshot.taskId
			}, producerOperationId ?? input.snapshot.operationId, id, caller, signal, historicalProducer);
			await this.bindings.verifyIngest(input.snapshot.ingest, {
				signal,
				...producer,
				...id.confirmedWriter ? { confirmedImplementation: id.confirmedWriter.implementation } : {},
				assertCurrent: async () => {
					await producer.assertCurrent();
					id.check();
					signal.throwIfAborted();
					if (access) await access(false);
					else await this.inputAccess(input, id, caller, false, false, authorityCaps);
					await producer.assertCurrent();
				},
				assertTick: tick
			});
			await producer.assertCurrent();
		}
		if (input.snapshot.composition) await this.bindings.verifyComposition(input.snapshot.composition, {
			signal,
			assertCurrent: async () => {
				id.check();
				signal.throwIfAborted();
				if (access) await access(false);
				else await this.inputAccess(input, id, caller, false, false, authorityCaps);
			},
			assertTick: tick
		});
		const music = input.editing?.audio.music.mode === "selected" ? input.editing.audio.music.resource : void 0;
		for (const file of [
			input.source,
			...input.snapshot.fonts,
			input.runtime.ffmpeg,
			input.runtime.ffprobe,
			...music ? [music] : []
		]) {
			await pinnedFile(file, file === input.source || file === music);
			id.check();
		}
		for (const file of [...input.content.transcripts ?? [], ...input.content.wav ? [input.content.wav] : []]) {
			await this.pinnedContentFile(file);
			id.check();
		}
		if (input.pauseAsr) for (const file of [...input.pauseAsr.transcripts, input.pauseAsr.wav]) {
			await this.pinnedContentFile(file);
			id.check();
		}
		const caps = await this.bindings.capabilities();
		id.check();
		if (id.confirmedWriter ? styleSha256(input.snapshot.rendererIdentity) !== id.confirmedWriter.rendererSha256 : canonicalJson(caps.rendererIdentity) !== canonicalJson(input.snapshot.rendererIdentity)) fail("RENDERER_CHANGED");
		const reusedCovers = input.reusedCovers ?? [];
		const fontTargets = input.reusedCovers ? input.snapshot.targets.filter((target) => target.kind !== "cover" || !reusedCovers.some((cover) => cover.platform === target.platform && cover.orientation === target.orientation)) : input.snapshot.targets;
		const currentFonts = await this.fonts(input.snapshot.styles, fontTargets, caps);
		id.check();
		const recordedFonts = input.snapshot.fonts;
		const currentFontJson = canonicalJson(currentFonts);
		if (currentFontJson !== canonicalJson(recordedFonts) && (!id.confirmedWriter || currentFontJson !== canonicalJson(relocatedWriterFonts(recordedFonts, input.runtime.ffmpeg.path, this.bindings.runtime.ffmpeg.path)))) fail("FONT_CHANGED");
		if (access) await access();
		else await this.inputAccess(input, id, caller);
	}
	verifyParents(artifacts, input) {
		const masters = artifacts.filter(editedArtifact);
		const videos = artifacts.filter((item) => item.kind === "video" && item.role !== "edited-master");
		for (const artifact of artifacts.filter((item) => item.kind === "preview")) {
			const role = artifact.role ?? "";
			if (["before-editing", "before-editing-video"].includes(role)) {
				if (artifact.parentSha256 !== input.source.sha256) fail("ARTIFACT_PARENT_MISMATCH");
			} else if (role === "clean-cover-frame") {
				if (!artifactsHaveSingleFinal(artifacts) || !input.snapshot.targets.some((target) => target.kind === "cover") || artifact.parentSha256 !== input.source.sha256) fail("ARTIFACT_PARENT_MISMATCH");
			} else if (["after-editing", "after-editing-video"].includes(role)) {
				const [master] = masters;
				if (masters.length !== 1 || !master || artifact.parentSha256 !== master.sha256) fail("ARTIFACT_PARENT_MISMATCH");
			} else {
				const cover = artifacts.find((item) => item.kind === "cover" && item.sha256 === artifact.parentSha256 && input.snapshot.targets.some((target) => target.kind === "cover" && item.platform === target.platform && item.orientation === target.orientation));
				const [video] = videos;
				if (!cover && (videos.length !== 1 || !video || artifact.parentSha256 !== video.sha256)) fail("ARTIFACT_PARENT_MISMATCH");
			}
		}
	}
	async verifyResult(result, input, requestSha256, id, caller, access, producerOperationId, historicalProducer) {
		const rendered = (value) => value.status === "RENDERED_LOCAL";
		if (!rendered(result) || result.snapshotId !== input.snapshot.id || result.snapshotSha256 !== input.snapshot.sha256 || result.sourceSha256 !== input.source.sha256 || result.requestSha256 !== requestSha256 || !Array.isArray(result.artifacts) || !result.artifacts.length) fail("RENDER_FAILED");
		await this.verifyRequest(input, requestSha256, result.requestFileSha256, id, caller, access, producerOperationId, historicalProducer);
		if (input.mode === "final" || result.evidence) await this.evidence(result, input, "render-result.json", id);
		const commands = "commands" in result ? result.commands : void 0;
		const reusedCovers = input.reusedCovers ?? [];
		const copyOnly = input.reusedCovers !== void 0 && !input.editing && !input.clip && !input.content.subtitleCues?.length && input.snapshot.targets.every((target) => target.kind === "cover");
		const renderTargets = copyOnly ? [] : input.reusedCovers ? input.snapshot.targets.filter((target) => target.kind !== "cover" || !reusedCovers.some((cover) => cover.platform === target.platform && cover.orientation === target.orientation)) : input.snapshot.targets;
		if (copyOnly && result.artifacts.some((a) => a.role !== "platform-copy" || a.kind !== "receipt")) fail("COVER_VERSION_BINDING_INVALID");
		await this.verifyArtifacts(result.artifacts, input, renderTargets, id, commands);
		this.verifyEditedCoverResult(input.content, result, commands);
		if (input.mode === "final" || input.subtitleDisplay !== void 0) await this.verifySubtitleFacts(result.measurements, result.artifacts, input, requestSha256, id, renderTargets, commands);
		if (input.editing && !result.editing) fail("RENDER_FAILED");
		if (result.editing) {
			const evidence = result.editing;
			const singleFinal = artifactsHaveSingleFinal(result.artifacts);
			if (singleFinal) {
				if (audioTailClockPolicy(input.snapshot.rendererIdentity) === "codec-peak-v1" && !Array.isArray(commands)) fail("INVALID_RENDER_FACTS");
				const recorded = await this.singleFinalEvidence(result.artifacts, input, requestSha256, id, commands);
				const comparable = {
					...evidence,
					artifacts: evidence.artifacts.filter((item) => !result.artifacts.some((ref) => ref.role === "editing" && ref.path === item.path))
				};
				if (canonicalJson(recorded) !== canonicalJson(comparable)) fail("INVALID_RENDER_FACTS");
			}
			const subtitleFinal = singleFinal && input.snapshot.targets.some((target) => target.kind === "subtitle");
			const authoredSubtitles = subtitleFinal && !!input.content.subtitleCues?.length;
			const boundSubtitles = subtitleFinal && input.snapshot.targets.length === 1 && input.mode === "final" && input.source.kind === "video" && !!input.content.wav && !!input.content.transcripts?.length;
			if (!input.editing && !input.clip && !input.subtitleRevision && !authoredSubtitles && !boundSubtitles && !(singleFinal && syntheticSubtitlePreview(input)) || input.editing && canonicalJson(evidence.settings) !== canonicalJson(input.editing) || evidence.source.path !== input.source.path || evidence.source.sha256 !== input.source.sha256 || canonicalJson(evidence.runtime) !== canonicalJson(input.runtime) || !Array.isArray(evidence.artifacts)) fail("RENDER_FAILED");
			for (const artifact of evidence.artifacts) {
				if (!safeText(artifact.path) || isAbsolute(artifact.path) || !within(input.outputRoot, resolve(input.outputRoot, artifact.path)) || !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 0 || !safeText(artifact.kind)) fail("RENDER_FAILED");
				const path = resolve(input.outputRoot, artifact.path);
				await pinnedFile({
					path,
					sha256: artifact.sha256
				});
				id.check();
				if ((await lstat(path)).size !== artifact.bytes) fail("SOURCE_CHANGED");
			}
		}
		if (access) await access();
		else await this.inputAccess(input, id, caller);
		return clone(result.artifacts);
	}
	verifyEditedCoverResult(content, result, commands) {
		const edited = content?.editedCover;
		if (!edited) return;
		const images = result.artifacts.filter((item) => item.kind === "cover");
		const projects = result.artifacts.filter((item) => item.kind === "receipt" && item.role === "cover-project");
		const [image] = images, [project] = projects;
		if (images.length !== 1 || !image || image.sha256 !== edited.image.sha256 || projects.length !== 1 || !project || project.sha256 !== edited.project.sha256) fail("INVALID_RENDER_FACTS");
		const rows = result.measurements.targets;
		if (!Array.isArray(rows)) fail("INVALID_RENDER_FACTS");
		verifyEditedCoverDecode(edited, rows.find((item) => object(item) && object(item.target) && item.target.kind === "cover"), commands);
	}
	async verifyRequest(input, requestSha256, requestFileSha256, id, caller, access, producerOperationId, historicalProducer) {
		await this.verifyInput(input, id, caller, access, void 0, producerOperationId, historicalProducer);
		await pinnedFile({
			path: join(input.outputRoot, "host-request.json"),
			sha256: sha(canonicalJson(input))
		});
		id.check();
		if (input.mode === "final") await pinnedFile({
			path: join(input.outputRoot, "snapshot.json"),
			sha256: sha(canonicalJson(input.snapshot))
		});
		await pinnedFile({
			path: join(input.outputRoot, "render-request.json"),
			sha256: requestFileSha256
		});
		id.check();
		const requestBytes = await readFile(join(input.outputRoot, "render-request.json"), { flag: readFlags });
		if (requestBytes.length > 32 * 1024 * 1024) fail("RENDER_EVIDENCE_TOO_LARGE");
		const frozen = JSON.parse(requestBytes.toString("utf8"));
		const { requestSha256: _requestSha256, ...requestBody } = frozen;
		if (sha(requestBytes) !== requestFileSha256 || canonicalJson(requestBody) !== canonicalJson(input) || this.bindings.requestSha256(frozen) !== requestSha256) fail("RENDER_REQUEST_CHANGED");
	}
	async evidence(value, input, name, id) {
		if (!object(value) || !object(value.evidence)) fail("RENDER_EVIDENCE_REQUIRED");
		const { evidence, ...body } = value;
		if (evidence.path !== join(input.outputRoot, name) || typeof evidence.sha256 !== "string" || !Number.isSafeInteger(evidence.bytes) || !finiteRange(evidence.bytes, 1, 32 * 1024 * 1024)) fail("INVALID_RENDER_EVIDENCE");
		const pin = {
			path: evidence.path,
			sha256: evidence.sha256,
			bytes: evidence.bytes
		};
		if (canonicalJson(await this.evidenceJson(pin, id)) !== canonicalJson(body)) fail("RENDER_EVIDENCE_CHANGED");
		return {
			...pin,
			path: name
		};
	}
	async evidenceJson(pin, id) {
		await pinnedFile(pin);
		id.check();
		const info = await lstat(pin.path);
		if (info.size > 32 * 1024 * 1024 || pin.bytes !== void 0 && pin.bytes !== info.size) fail("INVALID_RENDER_EVIDENCE");
		const bytes = await readFile(pin.path, { flag: readFlags });
		id.check();
		if (sha(bytes) !== pin.sha256 || bytes.length !== info.size) fail("SOURCE_CHANGED");
		const value = JSON.parse(bytes.toString("utf8"));
		if (!object(value)) fail("INVALID_RENDER_EVIDENCE");
		return value;
	}
	/** A sealed render request must at least be an object with a request digest; the producer is narrowed when adopted. */
	async sealedRenderRequest(pin, id) {
		const original = await this.evidenceJson(pin, id);
		const requestSha256 = original.requestSha256, snapshot = original.snapshot, runtime = original.runtime;
		if (typeof requestSha256 !== "string" || !object(snapshot)) fail("RENDER_REQUEST_CHANGED");
		return {
			requestSha256,
			snapshot,
			runtime,
			ingest: snapshot.ingest
		};
	}
	async verifyArtifacts(artifacts, input, targets, id, commands) {
		if (!Array.isArray(artifacts) || artifacts.length < 1 || artifacts.length > 48) fail("RENDER_FAILED");
		const seen = /* @__PURE__ */ new Set();
		for (const artifact of artifacts) {
			if (!object(artifact) || !safeText(artifact.path) || isAbsolute(artifact.path) || !within(input.outputRoot, resolve(input.outputRoot, artifact.path)) || relative(input.outputRoot, resolve(input.outputRoot, artifact.path)) !== artifact.path || seen.has(artifact.path) || ![
				"video",
				"master",
				"cover",
				"preview",
				"audio",
				"transcript",
				"receipt"
			].includes(artifact.kind)) fail("RENDER_FAILED");
			seen.add(artifact.path);
			if (artifact.role !== void 0 && !safeText(artifact.role)) fail("RENDER_FAILED");
			if (artifact.kind === "cover" && !targets.some((target) => target.kind === "cover" && target.platform === artifact.platform && target.orientation === artifact.orientation)) fail("RENDER_FAILED");
			if (artifact.kind === "cover" && artifact.role !== void 0 && artifact.role !== (artifact.orientation === "vertical" ? "portrait_3_4" : "landscape_4_3")) fail("RENDER_FAILED");
			if (artifact.kind === "master" && artifact.role !== "edited-master") fail("RENDER_FAILED");
			if (artifact.role === "edited-master" && (!["video", "master"].includes(artifact.kind) || !input.editing && !input.clip && !input.subtitleRevision)) fail("RENDER_FAILED");
			if (artifact.kind === "video" && artifact.role !== "edited-master" && !editedArtifact(artifact) && !targets.some((target) => target.kind === "subtitle")) fail("RENDER_FAILED");
			if ([
				"video",
				"master",
				"cover",
				"preview"
			].includes(artifact.kind) && (!Number.isSafeInteger(artifact.width) || !Number.isSafeInteger(artifact.height) || !finiteRange(artifact.width, 1, 4096) || !finiteRange(artifact.height, 1, 4096))) fail("RENDER_FAILED");
			await pinnedFile({
				path: resolve(input.outputRoot, artifact.path),
				sha256: artifact.sha256
			});
			id.check();
			if (artifact.bytes !== void 0 && (!Number.isSafeInteger(artifact.bytes) || artifact.bytes < 0 || (await lstat(resolve(input.outputRoot, artifact.path))).size !== artifact.bytes)) fail("SOURCE_CHANGED");
		}
		const copies = input.content.platformCopy ?? {}, declared = artifacts.filter((artifact) => artifact.role === "platform-copy");
		if (declared.length !== Object.keys(copies).length) fail("PLATFORM_COPY_ARTIFACT_INVALID");
		for (const [platform, fields] of Object.entries(copies)) {
			const matches = declared.filter((artifact) => artifact.kind === "receipt" && artifact.platform === platform && artifact.path === `publish-copy-${platform}.json`);
			const [match] = matches;
			if (matches.length !== 1 || !match) fail("PLATFORM_COPY_ARTIFACT_INVALID");
			const bytes = await readFile(resolve(input.outputRoot, match.path), { flag: readFlags });
			id.check();
			if (bytes.length > 1e5 || sha(bytes) !== match.sha256 || canonicalJson(JSON.parse(bytes.toString())) !== canonicalJson(fields)) fail("PLATFORM_COPY_ARTIFACT_INVALID");
		}
		for (const target of targets) {
			if (!artifacts.some((artifact) => target.kind === "cover" ? artifact.kind === "cover" && artifact.platform === target.platform && artifact.orientation === target.orientation : target.kind === "editing" ? editedArtifact(artifact) : target.kind === "subtitle" && artifact.kind === "video" && artifact.role !== "edited-master")) fail("RENDER_TARGET_INCOMPLETE");
			if (target.kind !== "subtitle" || !target.ratio) continue;
			const [rw, rh] = target.ratio.split(":").map(Number);
			const videos = artifacts.filter((item) => item.kind === "video" && item.role !== "edited-master");
			const [video] = videos;
			if (videos.length !== 1 || !video || !Number.isSafeInteger(video.width) || !Number.isSafeInteger(video.height) || !finiteRange(video.width, 160, 4096) || !finiteRange(video.height, 120, 4096) || rw === void 0 || rh === void 0 || video.width * rh !== video.height * rw) fail("SUBTITLE_RATIO_DIMENSIONS_MISMATCH");
		}
		const singles = artifacts.filter((artifact) => artifact.renderGraphVersion !== void 0);
		const [single] = singles;
		if (singles.length && (singles.length !== 1 || !single || single.kind !== "video" || single.role !== "final-video" || single.renderGraphVersion !== 1 || artifacts.some((item) => item.role === "edited-master"))) fail("INVALID_RENDER_FACTS");
		const master = artifacts.find((artifact) => artifact.role === "edited-master");
		for (const artifact of artifacts.filter((item) => item.kind === "video" && item.role === "final-video")) if (master && artifact.parentSha256 !== master.sha256 || !master && artifact.parentSha256 !== void 0 && artifact.parentSha256 !== input.source.sha256) fail("ARTIFACT_PARENT_MISMATCH");
		this.verifyParents(artifacts, input);
		if (singles.length) return this.singleFinalEvidence(artifacts, input, this.bindings.requestSha256(input), id, commands);
	}
	singleFinalSettings(editing, rendererIdentity) {
		if (editing) return editing;
		const settings = clone(getStyle(createDefaultStyles(), { kind: "editing" }));
		settings.pause = "preserve";
		if (rendererIdentity?.receiptPolicy === "codec-peak-v1") settings.audio.loudness = {
			enabled: false,
			integratedLufs: -16,
			truePeakDbtp: -1.5,
			lra: 11
		};
		return settings;
	}
	/** Verify the new producer graph through its declared, hashed receipt; legacy graphs keep their old path. */
	async singleFinalEvidence(artifacts, input, digest, id, commands) {
		const finals = artifacts.filter((item) => item.kind === "video" && item.role === "final-video" && item.renderGraphVersion === 1);
		const receipts = artifacts.filter((item) => item.kind === "receipt" && item.role === "editing");
		const [video] = finals, [receipt] = receipts;
		if (finals.length !== 1 || receipts.length !== 1 || !video || !receipt || artifacts.filter((item) => ["video", "master"].includes(item.kind)).length !== 1) fail("INVALID_RENDER_FACTS");
		const videoPath = resolve(input.outputRoot, video.path);
		if (video.parentSha256 !== input.source.sha256 || video.sha256 === input.source.sha256 || videoPath === input.source.path) fail("ARTIFACT_PARENT_MISMATCH");
		const data = await this.evidenceJson({
			...receipt,
			path: resolve(input.outputRoot, receipt.path)
		}, id);
		const single = data.singleFinal, reedit = data.reeditSource, encoding = data.encoding;
		const sourceCopy = input.editing?.outputEncoding?.codec === "source-copy";
		const expectedEditing = this.singleFinalSettings(input.editing, input.snapshot.rendererIdentity);
		if (data.schemaVersion !== 1 || canonicalJson(data.source) !== canonicalJson(input.source) || canonicalJson(data.runtime) !== canonicalJson(input.runtime) || !object(data.settings) || canonicalJson(data.settings) !== canonicalJson(expectedEditing) || !object(single) || !object(reedit) || !object(encoding) || !Array.isArray(data.artifacts)) fail("INVALID_RENDER_FACTS");
		exact(single, [
			"schemaVersion",
			"source",
			"video",
			"graph",
			"targets",
			"subtitle",
			"subtitleCoverage",
			"requestSha256"
		]);
		if (single.schemaVersion !== 1 || single.requestSha256 !== digest || canonicalJson(single.source) !== canonicalJson(input.source) || canonicalJson(single.video) !== canonicalJson(video) || canonicalJson(single.targets) !== canonicalJson(input.snapshot.targets.filter((target) => ["editing", "subtitle"].includes(target.kind))) || reedit.cleanEditedMaster !== (sourceCopy ? "NOT_CREATED_SOURCE_COPY" : "NOT_CREATED_SINGLE_ENCODE") || reedit.burnedFinalNotRevisionSource !== true || canonicalJson(reedit.original) !== canonicalJson(input.source) || canonicalJson(reedit.originalContent) !== canonicalJson(input.content) || canonicalJson(reedit.settings) !== canonicalJson(data.settings) || canonicalJson(reedit.segments) !== canonicalJson(data.segments)) fail("INVALID_RENDER_FACTS");
		const internalPin = async (value) => {
			if (!object(value) || !safeText(value.path) || !isAbsolute(value.path) || !within(input.outputRoot, value.path) || typeof value.sha256 !== "string") fail("INVALID_RENDER_FACTS");
			const pin = {
				path: value.path,
				sha256: value.sha256
			};
			await pinnedFile(pin);
			id.check();
			return pin;
		};
		const coverageArtifacts = artifacts.filter((item) => item.kind === "receipt" && item.role === "subtitle-coverage");
		if (coverageArtifacts.length !== (single.subtitleCoverage === void 0 ? 0 : 1)) fail("INVALID_RENDER_FACTS");
		if (single.subtitleCoverage !== void 0) {
			const coveragePin = await internalPin(single.subtitleCoverage), [artifact] = coverageArtifacts;
			if (!artifact || resolve(input.outputRoot, artifact.path) !== coveragePin.path || artifact.sha256 !== coveragePin.sha256) fail("INVALID_RENDER_FACTS");
			const coverage = await this.evidenceJson(coveragePin, id);
			if (coverage.schema !== "subtitle-coverage-report.v1" || coverage.phase !== "POST_RENDER" || coverage.sourceSha256 !== input.source.sha256 || coverage.outputVideoSha256 !== video.sha256 || !finiteRange(coverage.coverageRatio, 0, 1) || ![
				"OK",
				"WARN",
				"INSUFFICIENT"
			].includes(String(coverage.verdict))) fail("INVALID_RENDER_FACTS");
		}
		const graph = await internalPin(single.graph);
		const outputAudio = editingOutputAudio(input);
		const originalVideo = verifySourceCopy(data, input)?.originalVideo;
		const copyVideo = sourceCopy ? object(originalVideo) ? originalVideo : fail("INVALID_RENDER_FACTS") : void 0;
		const outputCodec = copyVideo ? copyVideo.codec_name : expectedEditing.outputEncoding?.codec ?? "h264";
		const outputDepth = expectedEditing.outputEncoding?.bitDepth ?? 8, previewVideoEncode = outputCodec === "hevc";
		if (encoding.finalEncodeCount !== (sourceCopy ? 0 : 1) || encoding.outputPath !== videoPath || encoding.ingestEncodeCount !== null || encoding.audio !== outputAudio.label || encoding.previewVideoEncodeCount !== (previewVideoEncode ? 2 : 1) || encoding.previewAudioEncodeCount !== (outputAudio.pcm ? 2 : 1) || encoding.previewRemuxCount !== (outputAudio.pcm || previewVideoEncode ? 0 : 1) || !Array.isArray(encoding.attempts) || encoding.attempts.length < 1 || encoding.attempts.length > 2) fail("INVALID_RENDER_FACTS");
		const expectedEncoder = sourceCopy ? "copy" : outputCodec === "hevc" ? "hevc_videotoolbox" : encoding.attempts.length === 1 ? "h264_videotoolbox" : "libopenh264";
		const expectedProfile = copyVideo ? copyVideo.profile : outputCodec === "h264" ? "High" : outputDepth === 10 ? "Main 10" : "Main";
		if (outputCodec === "hevc" && encoding.attempts.length !== 1) fail("INVALID_RENDER_FACTS");
		const success = encoding.attempts.at(-1);
		if (!object(success) || success.status !== "SUCCEEDED" || success.encoder !== encoding.encoder || encoding.encoder !== expectedEncoder) fail("INVALID_RENDER_FACTS");
		if (encoding.attempts.length === 2) {
			const failed = encoding.attempts[0];
			if (!object(failed) || failed.encoder !== "h264_videotoolbox" || failed.status !== "FAILED" || !Number.isSafeInteger(failed.sessionError) || failed.sessionError === 0 || !safeText(failed.stage) || !failed.stage.endsWith("final-encode-h264_videotoolbox")) fail("INVALID_RENDER_FACTS");
		}
		for (const item of data.artifacts) if (!object(item) || !artifacts.some((artifact) => canonicalJson(artifact) === canonicalJson(item))) fail("INVALID_RENDER_FACTS");
		const qc = data.qc, technical = object(qc) ? qc.technical : void 0;
		if (!object(qc) || !object(technical) || qc.semantic !== "UNVERIFIED" || technical.schemaVersion !== 1 || technical.status !== "MEASURED" || technical.videoSha256 !== video.sha256 || technical.fullDecode !== "PASS" || canonicalJson(technical.runtime) !== canonicalJson(input.runtime) || !object(data.settings.audio) || canonicalJson(technical.targets) !== canonicalJson(data.settings.audio.loudness) || !object(technical.targets) || !Array.isArray(technical.warnings) || canonicalJson(technical.warnings) !== canonicalJson(qc.warnings) || !finiteRange(technical.avDurationDifferenceSeconds, 0, .0201) || technical.videoProfile !== expectedProfile || !sourceCopy && expectedEditing.outputEncoding && (technical.videoCodec !== outputCodec || technical.pixelFormat !== (outputDepth === 10 ? "yuv420p10le" : "yuv420p")) || technical.audioCodec !== outputAudio.codec || technical.audioSampleRate !== outputAudio.rate) fail("INVALID_RENDER_FACTS");
		const silent = technical.loudnessMeasurementStatus === "DIGITAL_SILENCE";
		const unrequested = technical.targets.enabled === false && technical.loudnessMeasurementStatus === "NOT_REQUESTED";
		if (silent || unrequested ? technical.integratedLufs !== null || technical.truePeakDbtp !== null : technical.loudnessMeasurementStatus !== "FINITE" || !finiteRange(technical.integratedLufs, -Number.MAX_VALUE, Number.MAX_VALUE) || !finiteRange(technical.truePeakDbtp, -Number.MAX_VALUE, Number.MAX_VALUE)) fail("INVALID_RENDER_FACTS");
		const spans = (value) => {
			if (!Array.isArray(value) || value.length > Number.MAX_SAFE_INTEGER) fail("INVALID_RENDER_FACTS");
			let last = 0;
			for (const span of value) {
				if (!object(span) || !finiteRange(span.start, last, Number.MAX_SAFE_INTEGER) || !finiteRange(span.end, span.start, Number.MAX_SAFE_INTEGER) || !finiteRange(span.duration, 0, Number.MAX_SAFE_INTEGER) || Math.abs(span.end - span.start - span.duration) > .001) fail("INVALID_RENDER_FACTS");
				last = span.end;
			}
			return value;
		};
		const black = spans(technical.blackSpans), silence = spans(technical.silences);
		if (typeof technical.firstFrameBlack !== "boolean" || !Number.isSafeInteger(technical.decodedPcmBytes) || !finiteRange(technical.decodedPcmBytes, 2, 4294901760) || technical.decodedPcmBytes % 2 || !Number.isSafeInteger(technical.clippedSamples) || !finiteRange(technical.clippedSamples, 0, technical.decodedPcmBytes / 2) || technical.openSilenceStart !== null && !finiteRange(technical.openSilenceStart, 0, Number.MAX_SAFE_INTEGER) || technical.clippedSampleMethod !== "decoded PCM16 full-scale observations") fail("INVALID_RENDER_FACTS");
		const warnings = [
			...black.length ? ["BLACK_SPAN"] : [],
			...technical.firstFrameBlack ? ["FIRST_FRAME_BLACK"] : [],
			...silence.length || technical.openSilenceStart !== null ? ["SILENCE_SPAN"] : [],
			...technical.clippedSamples ? ["CLIPPED_PCM_SAMPLES"] : [],
			...technical.targets.enabled && (silent || Math.abs(technical.integratedLufs - technical.targets.integratedLufs) > 1 || technical.truePeakDbtp >= -1 || ["dynamic-loudness-v1", "codec-peak-v1"].includes(audioTailClockPolicy(input.snapshot.rendererIdentity)) && technical.truePeakDbtp > technical.targets.truePeakDbtp) ? ["LOUDNESS_TARGET_MISSED"] : []
		];
		if (canonicalJson(technical.warnings) !== canonicalJson(warnings)) fail("INVALID_RENDER_FACTS");
		const qcArtifacts = artifacts.filter((item) => item.kind === "receipt" && item.role === "content-qc");
		const [qcArtifact] = qcArtifacts;
		if (qcArtifacts.length !== 1 || !qcArtifact) fail("INVALID_RENDER_FACTS");
		const qcFile = await this.evidenceJson({
			...qcArtifact,
			path: resolve(input.outputRoot, qcArtifact.path)
		}, id);
		if (qcFile.schema_version !== "baishang-video-content-qc.v1" || qcFile.status !== "NEEDS_REVIEW" || qcFile.video_sha256 !== video.sha256 || canonicalJson(qcFile.technical) !== canonicalJson(technical) || qcFile.technical_status !== (warnings.some((code) => ["CLIPPED_PCM_SAMPLES", "LOUDNESS_TARGET_MISSED"].includes(code)) ? "FAIL" : "PASS")) fail("INVALID_RENDER_FACTS");
		let boundAnalysisSamples;
		const originalWords = (input.content.subtitleCues ?? []).map((cue) => ({
			word: cue.text,
			start: cue.start,
			end: cue.end,
			...cue.layers ? { layers: cue.layers } : {}
		}));
		const originalDocuments = input.content.subtitleCues?.length ? [{
			words: originalWords,
			segments: originalWords.map((word) => ({ words: [word] }))
		}] : [];
		const analysis = input.pauseAsr ?? input.content;
		const pauseWords = input.pauseAsr ? [] : void 0;
		for (const pin of analysis.transcripts ?? []) {
			const original = await this.evidenceJson(pin, id);
			if (pauseWords) {
				if (original.schema_version !== "baishang-local-wav-transcript.v1" || original.status !== "TRANSCRIBED_NOT_QC" || original.synthetic === true || original.asr_run === false || [
					"SYNTHETIC_PREVIEW_NOT_ASR",
					"SYNTHETIC_TRANSCRIPT_NOT_ASR",
					"AUTHORED_TIMED_SUBTITLES_NOT_ASR"
				].includes(String(original[subtitleEvidenceSourceField]))) fail("INVALID_RENDER_FACTS");
			} else originalDocuments.push(original);
			if (!object(original.source) || original.source.sha256 !== analysis.wav?.sha256 || !Number.isSafeInteger(original.source.samples) || !finiteRange(original.source.samples, 1, 19200001) || !Array.isArray(original.words) || boundAnalysisSamples !== void 0 && original.source.samples !== boundAnalysisSamples) fail("INVALID_RENDER_FACTS");
			boundAnalysisSamples = original.source.samples;
			for (const word of original.words) {
				if (!object(word)) fail("INVALID_RENDER_FACTS");
				(pauseWords ?? originalWords).push(word);
			}
		}
		const fps = verifyAudioTailClock(data, input, boundAnalysisSamples);
		if (audioTailClockPolicy(input.snapshot.rendererIdentity) === "codec-peak-v1") {
			const readInternal = async (pin, asText = false) => {
				if (!within(input.outputRoot, pin.path) || !/^[a-f0-9]{64}$/u.test(pin.sha256)) fail("INVALID_RENDER_FACTS");
				const parents = [];
				for (let at = dirname(pin.path);; at = dirname(at)) {
					const info = await lstat(at, { bigint: true });
					id.check();
					if (!info.isDirectory() || info.isSymbolicLink()) fail("SOURCE_CHANGED");
					parents.push({
						path: at,
						info
					});
					if (at === dirname(at)) break;
				}
				if (await realpath(pin.path) !== pin.path) fail("SOURCE_CHANGED");
				const before = await lstat(pin.path, { bigint: true });
				id.check();
				const keys = [
					"dev",
					"ino",
					"size",
					"mtimeNs",
					"ctimeNs",
					"mode",
					"uid",
					"nlink"
				];
				if (!before.isFile() || before.nlink !== 1n || typeof process.geteuid !== "function" || before.uid !== BigInt(process.geteuid()) || (before.mode & 18n) !== 0n || asText && before.size > 2n * 1024n * 1024n) fail("INVALID_RENDER_FACTS");
				const fd = await open(pin.path, constants$1.O_RDONLY | constants$1.O_NOFOLLOW | constants$1.O_NONBLOCK);
				try {
					const opened = await fd.stat({ bigint: true });
					id.check();
					if (keys.some((key) => opened[key] !== before[key])) fail("SOURCE_CHANGED");
					const digest = createHash("sha256"), chunks = [];
					let bytesRead = 0n;
					const chunksFromFile = fd.createReadStream({
						autoClose: false,
						start: 0
					});
					for await (const chunk of chunksFromFile) {
						id.check();
						bytesRead += BigInt(chunk.length);
						if (bytesRead > before.size) fail("SOURCE_CHANGED");
						digest.update(chunk);
						if (asText) chunks.push(Buffer.from(chunk));
					}
					const after = await fd.stat({ bigint: true }), current = await lstat(pin.path, { bigint: true });
					id.check();
					if (bytesRead !== before.size || digest.digest("hex") !== pin.sha256 || keys.some((key) => after[key] !== before[key] || current[key] !== before[key]) || await realpath(pin.path) !== pin.path) fail("SOURCE_CHANGED");
					for (const parent of parents) {
						const now = await lstat(parent.path, { bigint: true });
						id.check();
						if (!now.isDirectory() || [
							"dev",
							"ino",
							"mode",
							"uid"
						].some((key) => now[key] !== parent.info[key])) fail("SOURCE_CHANGED");
					}
					return asText ? new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks)) : void 0;
				} finally {
					await fd.close();
					id.check();
				}
			};
			if (artifacts.some((item) => ["editing/loudness-codec-probe.mp4", "editing/loudness-codec-probe.mov"].includes(item.path))) fail("INVALID_RENDER_FACTS");
			const audio = object(data.audio) ? data.audio : {}, loudness = object(audio.loudness) ? audio.loudness : {};
			if (object(loudness.codecPeakCalibration)) {
				const codec = loudness.codecPeakCalibration;
				if (typeof codec.probePath !== "string" || typeof codec.probeSha256 !== "string") fail("INVALID_RENDER_FACTS");
				await readInternal({
					path: codec.probePath,
					sha256: codec.probeSha256
				});
			}
			verifyAudioTailGraph(data, input, await readInternal(graph, true), commands, pauseWords);
		}
		const comparison = data.comparison;
		if (!object(comparison) || !Array.isArray(data.segments) || !object(data.after) || !finiteRange(data.after.durationSeconds, .001, Number.MAX_SAFE_INTEGER)) fail("INVALID_RENDER_FACTS");
		const targets = input.snapshot.targets.filter((target) => target.kind === "subtitle"), integrated = data.integratedSubtitle;
		if (!targets.length) {
			if (single.subtitle !== null || integrated !== null || qcFile.subtitle !== null || qcFile.subtitle_sync_status !== "NOT_APPLICABLE") fail("INVALID_RENDER_FACTS");
			return data;
		}
		const [target] = targets;
		if (targets.length !== 1 || !target || !object(integrated) || integrated.status !== "RENDERED_LOCAL" || integrated.videoSha256 !== video.sha256 || canonicalJson(integrated.binding) !== canonicalJson(snapshotBinding(input, target, digest)) || canonicalJson(single.subtitle) !== canonicalJson(integrated.finalSubtitles) || canonicalJson(qcFile.subtitle) !== canonicalJson(single.subtitle) || qcFile.subtitle_sync_status !== "NOT_VERIFIED" || !Array.isArray(integrated.cues) || integrated.cues.length > 1e4 || !object(integrated.sequence)) fail("INVALID_RENDER_FACTS");
		const subtitlePin = await internalPin(single.subtitle);
		const declared = artifacts.filter((item) => item.kind === "transcript" && item.role === "final-subtitle");
		const [subtitle] = declared;
		if (declared.length !== 1 || !subtitle || resolve(input.outputRoot, subtitle.path) !== subtitlePin.path || subtitle.sha256 !== subtitlePin.sha256) fail("INVALID_RENDER_FACTS");
		const subtitles = await this.evidenceJson(subtitlePin, id), mapping = data.subtitleMap;
		const wavs = artifacts.filter((item) => item.kind === "audio" && item.role === "edited-analysis");
		const mapped = artifacts.filter((item) => item.kind === "transcript" && item.role === "mapped-transcript");
		const [wav] = wavs, [mappedArtifact] = mapped;
		if (wavs.length !== 1 || mapped.length !== 1 || !wav || !mappedArtifact || !object(mapping) || !Array.isArray(mapping.before) || !Array.isArray(mapping.after) || !Array.isArray(mapping.wordIndices) || mapping.after.length > 2e4 || canonicalJson(mapping.originalTranscripts) !== canonicalJson(input.content.transcripts ?? [])) fail("INVALID_RENDER_FACTS");
		const mappedPin = {
			path: resolve(input.outputRoot, mappedArtifact.path),
			sha256: mappedArtifact.sha256
		};
		const transcript = await this.evidenceJson(mappedPin, id);
		const transcriptSource = transcript[subtitleEvidenceSourceField];
		const allWords = mapping.after;
		const isScriptInferred = (value) => object(value) && value[subtitleEvidenceSourceField] === "SCRIPT_INFERRED";
		const isMapped = (word) => {
			if (!object(word)) fail("INVALID_RENDER_FACTS");
			return !isScriptInferred(word);
		};
		const mappedAfter = allWords.filter(isMapped);
		const mappedSegments = (Array.isArray(transcript.segments) ? transcript.segments : [{ words: transcript.words }]).filter((segment) => !isScriptInferred(segment)).map((segment) => object(segment) ? subtitleContentFields(segment) : segment);
		if (mapping.before.length !== mappedAfter.length || mapping.wordIndices.length !== mappedAfter.length) fail("INVALID_RENDER_FACTS");
		if (input.content.subtitleCues?.length && (transcriptSource !== "AUTHORED_TIMED_SUBTITLES_NOT_ASR" || transcript.asr_run !== false || canonicalJson(transcript.authored_cues) !== canonicalJson(input.content.subtitleCues) || input.content.transcripts?.length || input.content.wav || input.subtitleRevision)) fail("INVALID_RENDER_FACTS");
		if (!object(transcript.source) || transcript.source.sha256 !== wav.sha256 || canonicalJson(transcript.words) !== canonicalJson(mapping.after) || canonicalJson(mapping.derivedTranscripts) !== canonicalJson([mappedPin]) || subtitles.schemaVersion !== 1 || subtitles.status !== "SUBTITLE_DATA_NOT_QC" || canonicalJson(subtitles.binding) !== canonicalJson(integrated.binding) || subtitles.videoSha256 !== video.sha256 || subtitles.wavSha256 !== wav.sha256 || canonicalJson(subtitles.transcripts) !== canonicalJson([mappedPin]) || canonicalJson(subtitles.words) !== canonicalJson(mapping.after) || subtitles.subtitleSemantic !== "UNVERIFIED" || subtitles.readability !== "UNVERIFIED" || !Array.isArray(subtitles.cues) || subtitles.cues.length !== integrated.cues.length) fail("INVALID_RENDER_FACTS");
		const syntheticPreview = syntheticSubtitlePreview(input);
		if (!syntheticPreview && (transcript.synthetic === true || ["SYNTHETIC_PREVIEW_NOT_ASR", "SYNTHETIC_TRANSCRIPT_NOT_ASR"].includes(String(transcriptSource)))) fail("INVALID_RENDER_FACTS");
		if (syntheticPreview) {
			const before = data.before, clock = input.snapshot.ingest?.clock;
			const receipt = input.snapshot.ingest?.normalization.receipt, pcm = object(receipt) ? receipt.audioEvidence : void 0;
			if (!object(before) || !clock || !object(pcm) || transcript.synthetic !== true || transcript.asr_run !== false || transcriptSource !== "LOCAL_EDIT_FROM_BOUND_TRANSCRIPT_NOT_NEW_ASR" || !Array.isArray(data.warnings) || !data.warnings.includes("SYNTHETIC_PREVIEW_NOT_ASR") || before.durationSeconds !== clock.frameCount / fps || !Number.isSafeInteger(before.audioSamples) || !finiteRange(before.audioSamples, 1, 19200001) || !Number.isSafeInteger(pcm.sampleFrames) || !finiteRange(pcm.sampleFrames, 1, Number.MAX_SAFE_INTEGER) || !finiteRange(pcm.nativeAudioRate, 8e3, 192e3) || Math.abs(before.audioSamples - pcm.sampleFrames * 16e3 / pcm.nativeAudioRate) > 1) fail("INVALID_RENDER_FACTS");
			const end = Math.min(before.audioSamples / 16e3, before.durationSeconds);
			if (end <= .1) fail("INVALID_RENDER_FACTS");
			const words = [{
				word: input.content.subtitleText || "字幕样式预览",
				start: Math.min(.15, end / 4),
				end: end * .9
			}];
			originalWords.push(...words);
			originalDocuments.push({
				words,
				segments: [{ words }]
			});
		}
		let expectedIndices = originalWords.map((_word, index) => index);
		if (input.subtitleRevision) {
			exact(input.subtitleRevision, [
				"originalMaster",
				"baseTranscriptRefs",
				"replacements"
			]);
			if (canonicalJson(input.subtitleRevision.originalMaster) !== canonicalJson({
				path: input.source.path,
				sha256: input.source.sha256
			}) || canonicalJson(input.subtitleRevision.baseTranscriptRefs) !== canonicalJson(input.content.transcripts) || !Array.isArray(input.subtitleRevision.replacements) || !input.subtitleRevision.replacements.length || input.subtitleRevision.replacements.length > 1e3) fail("INVALID_RENDER_FACTS");
			const indices = /* @__PURE__ */ new Set();
			for (const change of input.subtitleRevision.replacements) {
				exact(change, ["wordIndex", "text"]);
				if (!Number.isSafeInteger(change.wordIndex) || change.wordIndex < 0 || change.wordIndex >= originalWords.length || indices.has(change.wordIndex) || typeof change.text !== "string" || !change.text.trim() || Array.from(change.text).length > 120 || /[\u0000-\u001f\u007f]/u.test(change.text)) fail("INVALID_RENDER_FACTS");
				indices.add(change.wordIndex);
			}
		}
		if (input.clip) {
			const start = Math.ceil(input.clip.startSeconds * fps - 1e-8) / fps, end = Math.floor(input.clip.endSeconds * fps + 1e-8) / fps;
			if (!object(data.clip) || canonicalJson(data.clip.requested) !== canonicalJson(input.clip) || data.clip.actualStartSeconds !== start || data.clip.actualEndSeconds !== end) fail("INVALID_RENDER_FACTS");
			expectedIndices = expectedIndices.filter((index) => {
				const word = originalWords[index] ?? fail("INVALID_RENDER_FACTS");
				return word.start >= start && word.end <= end;
			});
		}
		if (input.editing?.selection) {
			const receipt = input.snapshot.ingest?.normalization.receipt;
			const clockEvidence = object(receipt) ? receipt.workingClockEvidence : void 0;
			const frames = object(clockEvidence) ? clockEvidence.frameCount : void 0;
			if (typeof frames !== "number" || !Number.isSafeInteger(frames) || frames <= 0) fail("INVALID_RENDER_FACTS");
			const selected = editingSelectionFrames(input.editing.selection, fps, input.clip ? Math.ceil(input.clip.startSeconds * fps - 1e-8) : 0, input.clip ? Math.floor(input.clip.endSeconds * fps + 1e-8) : frames);
			const speech = input.editing.selection.mode === "keep-words" ? input.editing.selection.ranges.map((r) => [r.startSeconds, r.endSeconds]) : selected.map(([from, to]) => [from / fps, to / fps]);
			if (input.editing.selection.mode === "keep-words" && originalWords.some((w) => speech.some(([a, b]) => [a, b].some((time) => w.start < time && time < w.end)))) fail("INVALID_RENDER_FACTS");
			expectedIndices = expectedIndices.filter((index) => {
				const word = originalWords[index] ?? fail("INVALID_RENDER_FACTS");
				return speech.some(([a, b]) => word.start >= a && word.end <= b);
			});
		}
		if (canonicalJson(mapping.wordIndices) !== canonicalJson(expectedIndices) || getStyle(input.snapshot.styles, target).enabled && expectedIndices.length && !integrated.cues.length) fail("INVALID_RENDER_FACTS");
		let previousIndex = -1;
		for (const [index, wordIndex] of expectedIndices.entries()) {
			if (!Number.isSafeInteger(wordIndex) || wordIndex <= previousIndex || wordIndex >= originalWords.length) fail("INVALID_RENDER_FACTS");
			previousIndex = wordIndex;
			const before = originalWords[wordIndex] ?? fail("INVALID_RENDER_FACTS");
			const after = mappedAfter[index];
			if (canonicalJson(mapping.before[index]) !== canonicalJson(before) || !finiteRange(before.start, 0, Number.MAX_SAFE_INTEGER) || !finiteRange(before.end, before.start, Number.MAX_SAFE_INTEGER)) fail("INVALID_RENDER_FACTS");
			const segments = data.segments.filter((segment) => object(segment) && before.start >= segment.sourceStartSeconds - 1e-8 && before.end <= segment.sourceEndSeconds + 1e-8);
			const [segment] = segments;
			const sourceStart = segment?.sourceStartSeconds, outputStart = segment?.outputStartSeconds;
			if (segments.length !== 1 || typeof sourceStart !== "number" || typeof outputStart !== "number") fail("INVALID_RENDER_FACTS");
			const speed = input.editing?.speed ?? 1, shift = sourceStart - outputStart;
			const replacement = input.subtitleRevision?.replacements.find((item) => item.wordIndex === wordIndex)?.text;
			if (canonicalJson(after) !== canonicalJson({
				...before,
				...replacement === void 0 ? {} : { word: replacement },
				start: speed === 1 ? before.start - shift : (before.start - sourceStart) / speed + outputStart,
				end: speed === 1 ? before.end - shift : (before.end - sourceStart) / speed + outputStart
			})) fail("INVALID_RENDER_FACTS");
		}
		if (input.snapshot.dialoguePlan) {
			const plan = input.snapshot.dialoguePlan, dialogue = plan.dialogue;
			if (!dialogue || canonicalJson(transcript.dialogue_plan) !== canonicalJson(plan)) fail("INVALID_RENDER_FACTS");
			const afterWords = mappedAfter;
			const byOriginal = new Map(expectedIndices.map((original, index) => [original, afterWords[index]]));
			const expectedSegments = dialogue.sentences.map((sentence) => {
				const words = [];
				for (let index = sentence.firstWordIndex; index <= sentence.lastWordIndex; index++) {
					const word = byOriginal.get(index);
					if (word) words.push(word);
				}
				const first = words[0], last = words.at(-1);
				return first && last ? {
					words,
					text: words.map((w) => w.word).join(""),
					start: first.start,
					end: last.end
				} : null;
			}).filter(Boolean);
			if (canonicalJson(mappedSegments) !== canonicalJson(expectedSegments)) fail("INVALID_RENDER_FACTS");
		}
		if (input.subtitleDisplay) {
			if (!input.snapshot.dialoguePlan) {
				const retained = new Map(expectedIndices.map((original, index) => [original, mappedAfter[index]]));
				const segments = [];
				let offset = 0;
				for (const document of originalDocuments) {
					const sourceSegments = document.segments ?? [{ words: document.words }];
					if (!Array.isArray(sourceSegments)) fail("INVALID_RENDER_FACTS");
					for (const segment of sourceSegments) {
						if (!object(segment) || !Array.isArray(segment.words)) fail("INVALID_RENDER_FACTS");
						const words = [];
						for (let i = 0; i < segment.words.length; i++) {
							const word = retained.get(offset++);
							if (word !== void 0) {
								if (!object(word)) fail("INVALID_RENDER_FACTS");
								words.push(word);
							}
						}
						const first = words[0], last = words.at(-1);
						if (first && last) segments.push({
							...segment,
							words,
							...Object.hasOwn(segment, "text") ? { text: words.map((word) => word.word).join("") } : {},
							...Object.hasOwn(segment, "start") ? { start: first.start } : {},
							...Object.hasOwn(segment, "end") ? { end: last.end } : {}
						});
					}
				}
				if (offset !== originalWords.length || canonicalJson(transcript.segments) !== canonicalJson(segments)) fail("INVALID_RENDER_FACTS");
			}
			if (!Array.isArray(integrated.measurements)) fail("INVALID_RENDER_FACTS");
			const integratedCues = integrated.cues;
			const originalDisplayPositions = /* @__PURE__ */ new Map();
			let originalDisplayIndex = 0;
			allWords.forEach((word, index) => {
				if (isMapped(word)) originalDisplayPositions.set(index, originalDisplayIndex++);
			});
			const hasInsertedWords = mapping.after.length !== mappedAfter.length;
			const originalCues = integratedCues.filter((cue) => !isScriptInferred(cue)).map((cue) => {
				if (!hasInsertedWords || !object(cue) || !object(cue.display) || !Array.isArray(cue.display.sourceIndices)) return cue;
				return {
					...cue,
					display: {
						...cue.display,
						sourceIndices: cue.display.sourceIndices.map((index) => typeof index === "number" ? originalDisplayPositions.get(index) : void 0)
					}
				};
			});
			const originalMeasurements = integrated.measurements.filter((_measurement, index) => !isScriptInferred(integratedCues[index])).map((measurement, index) => object(measurement) ? {
				...measurement,
				cue: index + 1
			} : measurement);
			verifySubtitleDisplay(input, target, [{
				...transcript,
				words: mappedAfter,
				segments: mappedSegments
			}], expectedIndices, originalCues, originalMeasurements);
		}
		for (const word of mapping.after) if (object(word) && Array.isArray(word.layers)) {
			const cue = integrated.cues.find((c) => object(c) && c.start === word.start && c.end === word.end && c.text === word.word);
			if (!object(cue) || canonicalJson(cue.layers) !== canonicalJson(word.layers)) fail("INVALID_RENDER_FACTS");
		}
		const sequence = integrated.sequence;
		await internalPin(sequence);
		if (Object.hasOwn(sequence, "overlayBounds")) {
			const bounds = sequence.overlayBounds;
			if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isSafeInteger) || bounds[0] < 0 || bounds[1] < 0 || bounds[2] > video.width || bounds[3] > video.height || bounds[0] >= bounds[2] || bounds[1] >= bounds[3]) fail("INVALID_RENDER_FACTS");
		}
		if (sequence.overlayCount !== Number(integrated.cues.length > 0) || sequence.cueInputCount !== Number(integrated.cues.length > 0) || sequence.interval !== "start<=frameTime<end" || sequence.frameRate !== technical.frameRate) fail("INVALID_RENDER_FACTS");
		const base = dirname(subtitlePin.path);
		const subtitleEnd = data.after.durationSeconds + Number.EPSILON * Math.max(1, data.after.durationSeconds) * 4;
		for (const [index, cue] of integrated.cues.entries()) {
			if (!object(cue) || !safeText(cue.png) || !within(base, cue.png) || typeof cue.png_sha256 !== "string" || !finiteRange(cue.start, 0, subtitleEnd) || !finiteRange(cue.end, cue.start, subtitleEnd) || canonicalJson(subtitles.cues[index]) !== canonicalJson({
				...cue,
				png: relative(base, cue.png)
			})) fail("INVALID_RENDER_FACTS");
			await internalPin({
				path: cue.png,
				sha256: cue.png_sha256
			});
		}
		return data;
	}
	async verifySubtitleFacts(measurements, artifacts, input, requestSha256, id, requiredTargets = input.snapshot.targets, commands) {
		boundedJson(measurements);
		if (!object(measurements) || !Array.isArray(measurements.targets) || measurements.targets.length > 10) fail("INVALID_RENDER_FACTS");
		const seen = /* @__PURE__ */ new Set();
		for (const row of measurements.targets) {
			if (!object(row) || !object(row.target) || !object(row.canvas)) fail("INVALID_RENDER_FACTS");
			const canvas = row.canvas;
			const key = canonicalJson(row.target), target = input.snapshot.targets.find((target) => canonicalJson(target) === key) ?? (row.target.kind === "editing" && Object.keys(row.target).length === 1 && (input.editing || input.clip || input.subtitleRevision) ? { kind: "editing" } : void 0);
			if (!target || seen.has(key) || !artifacts.some((artifact) => artifact.width === canvas.width && artifact.height === canvas.height && (target.kind === "cover" ? artifact.kind === "cover" && artifact.platform === target.platform && artifact.orientation === target.orientation : target.kind === "editing" ? editedArtifact(artifact) : artifact.kind === "video" && artifact.role !== "edited-master"))) fail("INVALID_RENDER_FACTS");
			if (target.kind === "cover") verifyCoverMeasurement(row, input, target);
			seen.add(key);
		}
		if (requiredTargets.some((target) => target.kind === "cover" && !seen.has(canonicalJson(target)))) fail("INVALID_RENDER_FACTS");
		const rows = measurements.targets.filter((row) => object(row) && object(row.target) && row.target.kind === "subtitle");
		if (artifacts.some((artifact) => artifact.renderGraphVersion === 1)) {
			const evidence = await this.singleFinalEvidence(artifacts, input, requestSha256, id, commands);
			const subtitle = evidence.integratedSubtitle;
			for (const row of rows) if (!object(row) || !object(subtitle) || canonicalJson(row.subtitle) !== canonicalJson(subtitle.measurements) || canonicalJson(row.encoding) !== canonicalJson(evidence.encoding)) fail("INVALID_RENDER_FACTS");
			if (requiredTargets.some((target) => target.kind === "subtitle") && rows.length !== 1) fail("INVALID_RENDER_FACTS");
			return;
		}
		for (const row of rows) {
			if (!object(row) || row.subtitle === void 0) continue;
			const target = input.snapshot.targets.find((target) => canonicalJson(target) === canonicalJson(row.target));
			const qc = artifacts.filter((artifact) => artifact.kind === "receipt" && artifact.role === "subtitle-qc");
			const [file] = qc;
			if (!target || target.kind !== "subtitle" || qc.length !== 1 || !file) fail("INVALID_RENDER_FACTS");
			const base = dirname(resolve(input.outputRoot, file.path));
			const timeline = await this.evidenceJson({
				...file,
				path: resolve(input.outputRoot, file.path)
			}, id);
			const binding = snapshotBinding(input, target, requestSha256);
			if (timeline.status !== "RENDERED_LOCAL" || timeline.renderStatus !== "RENDERED_AND_DECODED" || canonicalJson(timeline.binding) !== canonicalJson(binding) || canonicalJson(timeline.settings) !== canonicalJson(getStyle(input.snapshot.styles, target)) || canonicalJson(timeline.runtime) !== canonicalJson(input.runtime) || canonicalJson(timeline.measurements) !== canonicalJson(row.subtitle) || canonicalJson(timeline.decode) !== canonicalJson(row.decode) || canonicalJson(timeline.dimensions) !== canonicalJson(row.canvas) || !object(timeline.video) || !Array.isArray(timeline.transcripts) || !object(timeline.finalSubtitles) || !Array.isArray(timeline.cues)) fail("INVALID_RENDER_FACTS");
			const master = artifacts.find((artifact) => artifact.role === "edited-master");
			const source = master ? {
				path: resolve(input.outputRoot, master.path),
				sha256: master.sha256
			} : input.source;
			if (timeline.video.path !== source.path || timeline.video.sha256 !== source.sha256) fail("INVALID_RENDER_FACTS");
			await pinnedFile(source, !master);
			id.check();
			const wav = artifacts.find((artifact) => artifact.kind === "audio" && artifact.role === "edited-analysis");
			const wavPin = wav ? {
				path: resolve(input.outputRoot, wav.path),
				sha256: wav.sha256
			} : input.content.wav;
			if (!wavPin || timeline.wav_sha256 !== wavPin.sha256) fail("INVALID_RENDER_FACTS");
			await this.pinnedContentFile(wavPin);
			id.check();
			const mapped = artifacts.filter((artifact) => artifact.kind === "transcript" && artifact.role === "mapped-transcript");
			const transcripts = mapped.length ? mapped.map((artifact) => ({
				path: resolve(input.outputRoot, artifact.path),
				sha256: artifact.sha256
			})) : input.content.transcripts ?? [];
			if (canonicalJson(timeline.transcripts) !== canonicalJson(transcripts)) fail("INVALID_RENDER_FACTS");
			for (const pin of transcripts) {
				await this.pinnedContentFile(pin);
				id.check();
			}
			const displayDocuments = [];
			if (input.subtitleDisplay) {
				if (mapped.length) fail("INVALID_RENDER_FACTS");
				if (input.subtitleDisplay.basis === "AUTHORED_CUES") {
					const authored = input.content.subtitleCues;
					if (!authored?.length) fail("INVALID_RENDER_FACTS");
					const words = authored.map(({ text, start, end, layers }) => ({
						word: text,
						start,
						end,
						...layers === void 0 ? {} : { layers }
					}));
					displayDocuments.push({
						words,
						segments: words.map((word) => ({ words: [word] }))
					});
				} else for (const pin of transcripts) displayDocuments.push(await this.evidenceJson(pin, id));
			}
			const subtitle = timeline.finalSubtitles;
			if (!safeText(subtitle.path) || isAbsolute(subtitle.path) || typeof subtitle.sha256 !== "string") fail("INVALID_RENDER_FACTS");
			const subtitlePath = resolve(base, subtitle.path);
			const declared = artifacts.find((artifact) => resolve(input.outputRoot, artifact.path) === subtitlePath && artifact.sha256 === subtitle.sha256 && artifact.kind === "transcript" && artifact.role === "final-subtitle");
			if (!declared) fail("INVALID_RENDER_FACTS");
			const data = await this.evidenceJson({
				...declared,
				path: subtitlePath
			}, id);
			if (canonicalJson(data.binding) !== canonicalJson(binding) || canonicalJson(data.transcripts) !== canonicalJson(transcripts) || data.wavSha256 !== wavPin.sha256 || data.subtitleSemantic !== "UNVERIFIED" || data.readability !== "UNVERIFIED" || !Array.isArray(data.cues) || data.cues.length !== timeline.cues.length || !Array.isArray(timeline.artifacts)) fail("INVALID_RENDER_FACTS");
			if (input.subtitleDisplay) verifySubtitleDisplay(input, target, displayDocuments, displayDocuments.flatMap((document) => {
				if (!Array.isArray(document.words)) fail("INVALID_RENDER_FACTS");
				return document.words;
			}).map((_word, index) => index), timeline.cues, timeline.measurements);
			for (const [index, cue] of timeline.cues.entries()) {
				if (!object(cue) || !safeText(cue.png) || !within(base, cue.png) || typeof cue.png_sha256 !== "string" || canonicalJson(subtitleContentFields(data.cues[index])) !== canonicalJson(subtitleContentFields({
					...cue,
					png: relative(base, cue.png)
				}))) fail("INVALID_RENDER_FACTS");
				await pinnedFile({
					path: cue.png,
					sha256: cue.png_sha256
				});
				id.check();
			}
			const videos = timeline.artifacts.filter((artifact) => object(artifact) && artifact.kind === "video");
			const firstVideo = videos[0];
			if (videos.length !== 1 || !object(firstVideo) || !safeText(firstVideo.path) || !object(timeline.decode)) fail("INVALID_RENDER_FACTS");
			const videoPath = firstVideo.path, videoSha256 = firstVideo.sha256;
			const output = artifacts.find((artifact) => artifact.kind === "video" && artifact.role !== "edited-master" && resolve(input.outputRoot, artifact.path) === resolve(base, videoPath) && artifact.sha256 === videoSha256);
			if (!output || timeline.decode.outputSha256 !== output.sha256) fail("INVALID_RENDER_FACTS");
		}
	}
	async mediaFailure(error, input, id, caller, access, producerOperationId, historicalProducer) {
		if (!object(error) && !(error instanceof Error)) return;
		const details = error.details;
		if (!object(details) || !object(details.renderFailure)) return;
		const failure = details.renderFailure, stages = details.mediaStages ?? [];
		if (input.mode !== "final" || failure.status !== "FAILED_NOT_ACCEPTED" || !safeText(failure.code) || !/^[A-Z][A-Z0-9_]{0,159}$/u.test(failure.code) || typeof failure.message !== "string" || !safeText(failure.stage) || failure.snapshotId !== input.snapshot.id || failure.snapshotSha256 !== input.snapshot.sha256 || failure.requestSha256 !== this.bindings.requestSha256(input) || typeof failure.requestFileSha256 !== "string" || !Array.isArray(stages) || stages.length > 32) fail("INVALID_RENDER_EVIDENCE");
		const requestSha256 = this.bindings.requestSha256(input);
		await this.verifyRequest(input, requestSha256, failure.requestFileSha256, id, caller, access, producerOperationId, historicalProducer);
		const failurePin = await this.evidence(failure, input, "render-failure.json", id);
		const completed = [], verified = [];
		let previous = [];
		for (const [index, stage] of stages.entries()) {
			if (!object(stage) || stage.schemaVersion !== 1 || stage.status !== "RENDERED_LOCAL" || stage.mode !== input.mode || stage.snapshotId !== input.snapshot.id || stage.snapshotSha256 !== input.snapshot.sha256 || stage.sourceSha256 !== input.source.sha256 || stage.requestSha256 !== requestSha256 || stage.requestFileSha256 !== failure.requestFileSha256 || stage.asrAccuracy !== "UNVERIFIED" || !object(stage.target) || !Array.isArray(stage.artifacts) || !object(stage.measurements) || !Array.isArray(stage.warnings) || stage.warnings.length > 1e3) fail("INVALID_RENDER_EVIDENCE");
			if (stage.warnings.some((warning) => {
				if (typeof warning === "string") return warning.length > 4096;
				if (!object(warning)) return true;
				if (warning.code === "TEXT_FONT_FITTED") return Object.keys(warning).sort().join(",") !== "code,from,role,to" || warning.role !== "title" && warning.role !== "subtitle" || !Number.isSafeInteger(warning.from) || !finiteRange(warning.from, 1, Number.MAX_SAFE_INTEGER) || !Number.isSafeInteger(warning.to) || !finiteRange(warning.to, 1, Number.MAX_SAFE_INTEGER) || warning.to >= warning.from;
				if (warning.code === "TEXT_SAFE_INSET_EXCEEDED" || warning.code === "TEXT_MAX_WIDTH_EXCEEDED") {
					if (Object.keys(warning).sort().join(",") !== "bounds,code,role" || warning.role !== "title" && warning.role !== "subtitle" || !Array.isArray(warning.bounds) || warning.bounds.length !== 4) return true;
					const [left, top, right, bottom] = warning.bounds;
					return !finiteRange(left, 0, 4096) || !finiteRange(top, 0, 4096) || !finiteRange(right, 0, 4096) || !finiteRange(bottom, 0, 4096) || left > right || top > bottom;
				}
				return Object.keys(warning).some((key) => !["code", "target"].includes(key)) || warning.code !== "PRODUCIBLE_NOT_USED_BY_CURRENT_UPLOAD" || !object(warning.target) || warning.target.kind !== "cover" || warning.target.orientation !== "horizontal" || !["wechat_channels", "kuaishou"].includes(String(warning.target.platform)) || !input.snapshot.targets.some((target) => canonicalJson(target) === canonicalJson(warning.target));
			})) fail("INVALID_RENDER_EVIDENCE");
			const target = input.snapshot.targets.find((target) => canonicalJson(target) === canonicalJson(stage.target)) ?? (stage.target.kind === "editing" && Object.keys(stage.target).length === 1 && (input.editing || input.clip || input.subtitleRevision) ? { kind: "editing" } : void 0);
			if (!target || completed.some((item) => canonicalJson(item) === canonicalJson(target)) || canonicalJson(stage.binding) !== canonicalJson(snapshotBinding(input, target, requestSha256))) fail("INVALID_RENDER_EVIDENCE");
			const pin = await this.evidence(stage, input, `render-stage-${String(index + 1).padStart(2, "0")}.json`, id);
			const artifacts = stage.artifacts;
			completed.push(target);
			await this.verifyArtifacts(artifacts, input, completed, id, stage.commands);
			if (!artifacts.some((artifact) => target.kind === "cover" ? artifact.kind === "cover" && artifact.platform === target.platform && artifact.orientation === target.orientation : target.kind === "editing" ? editedArtifact(artifact) : artifact.kind === "video" && artifact.role !== "edited-master") || previous.some((artifact) => !artifacts.some((item) => canonicalJson(item) === canonicalJson(artifact)))) fail("INVALID_RENDER_EVIDENCE");
			await this.verifySubtitleFacts(stage.measurements, artifacts, input, requestSha256, id, completed, stage.commands);
			previous = artifacts;
			verified.push(boundedJson({
				...stage,
				evidence: pin
			}));
		}
		if (access) await access();
		else await this.inputAccess(input, id, caller);
		return boundedJson({
			outputRoot: input.outputRoot,
			snapshot: {
				id: input.snapshot.id,
				sha256: input.snapshot.sha256,
				path: "snapshot.json",
				file_sha256: sha(canonicalJson(input.snapshot))
			},
			requestSha256,
			requestFileSha256: failure.requestFileSha256,
			failure: {
				...failure,
				evidence: failurePin
			},
			stages: verified
		});
	}
	async preview(request, id, caller, signal) {
		const ownerCheck = id.check;
		id = {
			...id,
			check: () => {
				ownerCheck();
				signal.throwIfAborted();
			}
		};
		const caps = await this.bindings.capabilities();
		id.check();
		const previewId = randomUUID(), requestId = randomUUID();
		const selected = await this.store.update(id.ownerKey, id.check, async (state) => {
			const draft = this.draft(state, request.ref, caller);
			if (draft.target.kind === "generation") fail("GENERATION_INSPECT_ONLY");
			const task = draft.task ? await this.task(state, id, draft.task, caller) : void 0;
			const base = task ? await this.taskStyles(task, id, caller, void 0, [draft.target]) : memberDefaults(state);
			let styles = clone(base.styles);
			if (task) for (const [key, style] of Object.entries(task.overrides)) styles = setStyle(styles, targetFromKey(key), style);
			styles = setStyle(styles, draft.target, draft.style);
			executionAudio(styles);
			if (draft.target.kind === "editing") assertOriginalColor(styles, [draft.target]);
			draft.previewRequestId = requestId;
			return {
				draft: clone(draft),
				styles,
				defaultsRevision: base.revision,
				state: clone(state)
			};
		});
		if (selected.draft.target.kind === "editing" && (!request.source || "sampleId" in request.source)) fail("EDIT_WORD_TIMELINE_REQUIRED");
		const ratio = selected.draft.target.kind === "subtitle" ? selected.draft.target.ratio ?? "9:16" : void 0;
		const subtitleSampleId = ratio === "9:16" ? "classic-subtitle-sample" : ratio ? `classic-subtitle-sample-${ratio.replace(":", "x")}` : void 0;
		const sourceRequest = request.source ?? { sampleId: subtitleSampleId ?? caps.samples.find((sample) => sample.source.kind === "image")?.sampleId ?? "" };
		if (subtitleSampleId && "sampleId" in sourceRequest && sourceRequest.sampleId !== subtitleSampleId) fail("SUBTITLE_SAMPLE_RATIO_MISMATCH");
		let source = await this.source(selected.state, sourceRequest, id, caps, caller, selected.draft.task?.sessionId, (source) => {
			assertOriginalColor(selected.styles, [selected.draft.target], source.kind);
		});
		if (selected.draft.target.kind === "cover" && source.kind === "video" && source.frameSeconds === void 0) source.frameSeconds = 0;
		let content = await this.content(request.content, id, caller, sourceRequest, caps);
		const originalPreviewSource = clone(source);
		const verifyPreviewBinding = async (expected) => {
			const state = await this.store.read(id.ownerKey, id.check);
			if (this.draft(state, request.ref, caller).previewRequestId !== requestId) fail("PREVIEW_STALE");
			if ("sourceId" in sourceRequest) {
				const saved = await this.authorizedSource(state, sourceRequest.sourceId, id, caller, selected.draft.task?.sessionId ?? caller?.sessionId, false);
				if (saved.path !== expected.path || saved.sha256 !== expected.sha256) fail("SOURCE_NOT_AUTHORIZED");
			}
		};
		const sourceInspection = await this.bindings.inspectSource(source, {
			signal,
			assertCurrent: () => new Promise((resolve) => {
				id.check();
				signal.throwIfAborted();
				if (caller) this.owned(id, caller.sessionId);
				resolve();
			})
		});
		id.check();
		signal.throwIfAborted();
		let ingest;
		if (source.kind === "video") {
			const original = {
				kind: "video",
				path: source.path,
				sha256: source.sha256
			};
			const assertCurrent = async () => {
				id.check();
				signal.throwIfAborted();
				if (caller) this.owned(id, caller.sessionId);
				await verifyPreviewBinding(original);
			};
			ingest = await this.bindings.prepareIngest(original, {
				signal,
				assertCurrent,
				durationSeconds: sourceInspection?.durationSeconds ?? fail("EDIT_INGEST_CONTRACT_INVALID"),
				operationId: previewId
			});
			source = {
				...clone(ingest.workingSource),
				...source.frameSeconds === void 0 ? {} : { frameSeconds: source.frameSeconds }
			};
		}
		const readPreviewDisplay = this.bindings.readTaskDisplayInputs;
		const checkPreviewSource = async () => {
			id.check();
			signal.throwIfAborted();
			await verifyPreviewBinding(originalPreviewSource);
			id.check();
			signal.throwIfAborted();
		};
		const previewProof = selected.draft.task ? await readPreviewDisplay?.call(this.bindings, {
			mode: "preview",
			targets: [clone(selected.draft.target)],
			task: selected.draft.task,
			operationId: previewId,
			source: clone(source),
			content: clone(content),
			...ingest ? { ingest: clone(ingest) } : {}
		}, id.captured, {
			signal,
			assertCurrent: checkPreviewSource
		}) : null;
		if (selected.draft.task && !readPreviewDisplay) fail("DISPLAY_INPUT_READER_UNAVAILABLE");
		if (previewProof) content = clone(previewProof.content);
		const previewDisplay = previewProof?.subtitleDisplay === void 0 ? void 0 : clone(previewProof.subtitleDisplay);
		const previewProjection = canonicalJson({
			content,
			subtitleDisplay: previewDisplay ?? null
		});
		const assertPreviewDisplay = async (previewRenderInput) => {
			const check = () => {
				id.check();
				signal.throwIfAborted();
				if (this.bindings.readTaskDisplayInputs !== readPreviewDisplay || canonicalJson({
					content,
					subtitleDisplay: previewDisplay ?? null
				}) !== previewProjection || previewRenderInput && canonicalJson({
					content: previewRenderInput.content,
					subtitleDisplay: previewRenderInput.subtitleDisplay ?? null
				}) !== previewProjection) fail("DISPLAY_INPUT_SOURCE_CHANGED");
				previewProof?.check();
			};
			check();
			await previewProof?.assertCurrent();
			check();
		};
		await assertPreviewDisplay();
		const fonts = await this.fonts(selected.styles, [selected.draft.target], caps);
		id.check();
		const editing = await this.editing(selected.state, selected.styles, [selected.draft.target], id, caller, selected.draft.task?.sessionId, source.kind);
		const clip = this.clip(request.clip);
		const sourceBinding = "sourceId" in sourceRequest ? { sourceId: sourceRequest.sourceId } : "sampleId" in sourceRequest ? { sampleId: sourceRequest.sampleId } : { sessionId: caller?.sessionId ?? fail("SOURCE_NOT_AUTHORIZED") };
		const snapshot = {
			...ingest ? { ingest } : sourceInspection ? { sourceInspection } : {},
			sourceBinding,
			operationId: previewId,
			id: previewId,
			sha256: "",
			ownerKey: id.ownerKey,
			sessionId: selected.draft.task?.sessionId ?? caller?.sessionId ?? "",
			taskId: selected.draft.task?.taskId ?? "preview",
			version: selected.draft.version,
			defaultsRevision: selected.defaultsRevision,
			draftRefs: [request.ref],
			styles: selected.styles,
			targets: [selected.draft.target],
			fonts,
			rendererIdentity: caps.rendererIdentity
		};
		const { sha256: _sha256, ...unsigned } = snapshot;
		snapshot.sha256 = styleSha256(unsigned);
		const outputRoot = join(this.store.memberRoot(id.ownerKey), "previews", previewId);
		await mkdir(outputRoot, {
			recursive: true,
			mode: 448
		});
		id.check();
		const input = {
			schemaVersion: 1,
			mode: "preview",
			snapshot,
			source,
			content,
			...previewDisplay === void 0 ? {} : { subtitleDisplay: clone(previewDisplay) },
			outputRoot,
			runtime: clone(this.bindings.runtime),
			...editing ? { editing } : {},
			...clip ? { clip } : {}
		};
		try {
			await this.bindings.prepareExecution(input, { signal });
			id.check();
			signal.throwIfAborted();
			let inputSha256;
			const result = await this.bindings.render(input, {
				signal,
				beforeFreeze: async () => {
					await assertPreviewDisplay(input);
					await this.verifyInput(input, id, caller, void 0, signal);
					await assertPreviewDisplay(input);
				},
				freeze: async () => {
					await assertPreviewDisplay(input);
					if (inputSha256 !== void 0) fail("EXECUTION_ALREADY_RESERVED");
					id.check();
					signal.throwIfAborted();
					await this.store.update(id.ownerKey, id.check, async (current) => {
						const draft = this.draft(current, request.ref, caller);
						if (draft.previewRequestId !== requestId) fail("PREVIEW_STALE");
						if (draft.task) await this.task(current, id, draft.task, caller);
						inputSha256 = this.bindings.requestSha256(input);
						await writeFile(join(outputRoot, "host-request.json"), canonicalJson(input), {
							flag: "wx",
							mode: 384
						});
						id.check();
						signal.throwIfAborted();
					});
					id.check();
					signal.throwIfAborted();
				}
			});
			id.check();
			signal.throwIfAborted();
			await assertPreviewDisplay(input);
			if (inputSha256 === void 0) fail("INVALID_RENDER_EXECUTION");
			const artifacts = await this.verifyResult(result, input, inputSha256, id, caller);
			const preview = {
				...result.editing ? {
					editing: clone(result.editing),
					comparison: this.comparison(result, input)
				} : {},
				previewId,
				requestId,
				inputSha256,
				draftId: selected.draft.draftId,
				draftVersion: selected.draft.version,
				target: selected.draft.target,
				settingsSha256: styleSha256(selected.draft.style),
				sourceSha256: source.sha256,
				fontPins: fonts,
				artifacts,
				measurements: result.measurements,
				warnings: result.warnings,
				status: "RENDERED_LOCAL"
			};
			return await this.store.update(id.ownerKey, id.check, (state) => {
				const draft = this.draft(state, request.ref, caller);
				if (draft.previewRequestId !== requestId) fail("PREVIEW_STALE");
				draft.preview = preview;
				return {
					action: "preview",
					draft: clone(draft),
					preview
				};
			});
		} finally {
			this.bindings.releaseExecution(input);
		}
	}
	async checkPreview(draft, previewId, id, caller) {
		const preview = draft.preview;
		if (!preview || preview.previewId !== previewId || preview.draftVersion !== draft.version || preview.requestId !== draft.previewRequestId || preview.settingsSha256 !== styleSha256(draft.style)) fail("PREVIEW_STALE");
		const input = JSON.parse(await readFile(join(this.store.memberRoot(id.ownerKey), "previews", previewId, "host-request.json"), {
			encoding: "utf8",
			flag: readFlags
		}));
		if (this.bindings.requestSha256(input) !== preview.inputSha256) fail("PREVIEW_STALE");
		await this.verifyInput(input, id, caller);
	}
	async artifact(request, id, caller) {
		const state = await this.store.read(id.ownerKey, id.check);
		const draft = Object.values(state.drafts).find((draft) => draft.preview?.previewId === request.previewId);
		if (!draft) fail("PREVIEW_NOT_FOUND");
		if (caller) this.draft(state, {
			draftId: draft.draftId,
			version: draft.version
		}, caller);
		const artifact = draft.preview?.artifacts.find((item) => item.path === request.artifactPath && item.kind === "preview");
		if (!artifact) fail("PREVIEW_NOT_FOUND");
		const mime = {
			".png": "image/png",
			".jpg": "image/jpeg",
			".jpeg": "image/jpeg",
			".webp": "image/webp",
			".mp4": "video/mp4"
		}[extname(artifact.path)];
		if (!mime) fail("INVALID_SOURCE");
		const root = join(this.store.memberRoot(id.ownerKey), "previews", request.previewId), path = resolve(root, artifact.path);
		if (!within(root, path)) fail("INVALID_SOURCE");
		if ((await lstat(path)).size > (mime === "video/mp4" ? 32 : 8) * 1024 * 1024) fail("PREVIEW_TOO_LARGE");
		await pinnedFile({
			path,
			sha256: artifact.sha256
		});
		id.check();
		const bytes = await readFile(path, { flag: readFlags });
		id.check();
		if (sha(bytes) !== artifact.sha256) fail("SOURCE_CHANGED");
		const current = await this.store.read(id.ownerKey, id.check);
		const currentDraft = this.draft(current, {
			draftId: draft.draftId,
			version: draft.version
		}, caller);
		if (currentDraft.preview?.previewId !== request.previewId || currentDraft.previewRequestId !== draft.previewRequestId) fail("PREVIEW_STALE");
		const frozenInput = JSON.parse(await readFile(join(root, "host-request.json"), {
			encoding: "utf8",
			flag: readFlags
		}));
		if (this.bindings.requestSha256(frozenInput) !== currentDraft.preview.inputSha256) fail("PREVIEW_STALE");
		this.verifyParents(currentDraft.preview.artifacts, frozenInput);
		await this.verifyInput(frozenInput, id, caller);
		const finalState = await this.store.read(id.ownerKey, id.check);
		this.draft(finalState, {
			draftId: draft.draftId,
			version: draft.version
		}, caller);
		return {
			action: "artifact",
			mimeType: mime,
			base64: bytes.toString("base64")
		};
	}
	asrKey(id, task, operationId) {
		return styleSha256([
			id.ownerKey,
			task.sessionId,
			task.taskId,
			operationId
		]);
	}
	preparationView(record, result, inactive = false) {
		const attempt = record.attempts.find((item) => item.attemptId === record.currentAttemptId);
		if (!attempt) fail("ASR_PREPARATION_CORRUPT");
		const original = attempt.result, observed = result ?? original;
		const adoptionUnknown = inactive && attempt.hostAdopted && !record.selectionPlan && !record.render && !record.cancelled;
		const status = adoptionUnknown ? "UNKNOWN" : record.cancelled && !attempt.hostAdopted || observed?.emptyResult === true ? "FAILED" : result?.status ?? attempt.status;
		let recovery = {
			action: "none",
			reason: "ASR_OPERATION_SETTLED",
			willRunInference: false
		};
		if (!record.cancelled && !record.render && !attempt.hostAdopted) {
			recovery = {
				action: "query",
				reason: observed?.code ?? "ASR_RESULT_NOT_COMMITTED",
				willRunInference: null
			};
			if (result?.status === "FAILED" && result.processSettled === true && result.emptyResult !== true) {
				recovery = {
					action: "none",
					reason: result.recoveryReason ?? result.code ?? "ASR_RETRY_NOT_ALLOWED",
					willRunInference: false
				};
				const runtime = attempt.processing?.runtime ?? record.selection.asrRuntime;
				if (result.reprocess && this.bindings.asrRuntime && canonicalJson(runtime.runtimeManifest) === canonicalJson(this.bindings.asrRuntime.runtimeManifest)) recovery = runtime.producer.sha256 !== this.bindings.asrRuntime.producer.sha256 ? {
					action: "reprocessRaw",
					reason: "ASR_RAW_REPROCESS_AVAILABLE",
					willRunInference: false
				} : {
					action: "none",
					reason: "ASR_NORMALIZATION_REVISION_REQUIRED",
					willRunInference: false
				};
				else if (result.code !== void 0 && !attempt.processing && this.bindings.asrRuntime && ([
					"ASR_CHILD_START_FAILED",
					"ASR_EXECUTABLE_MISSING",
					"ASR_TIMEOUT",
					"ASR_LOG_LIMIT",
					"ASR_PROGRESS_HANDLER_FAILED",
					"RENDER_TIMEOUT",
					"RENDER_LOG_LIMIT",
					"ASR_WORKER_KILLED",
					"ASR_WORKER_FAILED"
				].includes(result.code) || result.code === "ASR_RESOURCE_CHANGED" && runtime.runtimeManifest.path === this.bindings.asrRuntime.runtimeManifest.path && runtime.runtimeManifest.sha256 !== this.bindings.asrRuntime.runtimeManifest.sha256 && canonicalJson(runtime.worker) === canonicalJson(this.bindings.asrRuntime.worker) && canonicalJson(runtime.producer) === canonicalJson(this.bindings.asrRuntime.producer))) recovery = {
					action: "retryInference",
					reason: result.code,
					willRunInference: true
				};
			} else if (result?.emptyResult === true) recovery = {
				action: "none",
				reason: "ASR_EMPTY_RESULT",
				willRunInference: false
			};
		} else if (adoptionUnknown) recovery = {
			action: "query",
			reason: "ASR_ADOPTION_COMMIT_UNKNOWN",
			willRunInference: null
		};
		const ingest = object(record.selection.selected) ? record.selection.selected.ingest : void 0;
		const speechEvidence = ingest && object(ingest.normalization.parameters) && ingest.normalization.parameters.audioStreamIndex === null && object(ingest.normalization.receipt) && object(ingest.normalization.receipt.audioEvidence) && ingest.normalization.receipt.audioEvidence.sourceAbsent === true ? "NO_AUDIO_STREAM" : observed?.status === "FAILED" && observed.processSettled === true && observed.code === "ASR_INPUT_DIGITAL_SILENCE" ? "DIGITAL_SILENCE" : observed?.emptyResult === true ? "EMPTY_TRANSCRIPTION_UNEXPLAINED" : observed?.status === "TRANSCRIBED_NOT_QC" && observed.emptyResult === false ? "TRANSCRIBED" : "UNKNOWN";
		return {
			operationId: record.operationId,
			task: clone(record.task),
			attemptId: attempt.attemptId,
			status,
			speechEvidence,
			processSettled: observed?.processSettled === true,
			attempts: [...clone(record.recoveryHistory ?? []), ...record.attempts.map((item) => {
				const evidence = item.attemptId === record.currentAttemptId ? observed : item.result;
				return {
					attemptId: item.attemptId,
					operationId: record.operationId,
					status: evidence?.status ?? item.status,
					stage: item.stage,
					errorCode: evidence?.code ?? item.errorCode,
					processSettled: evidence?.processSettled === true
				};
			})],
			stage: record.cancelled ? "STOPPED" : attempt.stage,
			errorCode: adoptionUnknown ? "ASR_ADOPTION_COMMIT_UNKNOWN" : record.cancelled ? "ASR_CANCELLED" : observed?.emptyResult === true ? "ASR_EMPTY_RESULT" : result?.code ?? attempt.errorCode,
			diagnostic: safeAsrDiagnostic(observed?.diagnostic, observed?.code),
			normalizationRevision: observed?.normalizationRevision === "WHISPER_SHARED_BOUNDARY_V2" ? observed.normalizationRevision : null,
			semanticQC: "UNVERIFIED",
			warnings: clone(attempt.evidence?.warnings ?? observed?.warnings ?? []),
			emptyResult: observed?.emptyResult ?? null,
			automaticRetry: false,
			retryable: false,
			recovery,
			canRetry: recovery.action === "reprocessRaw" || recovery.action === "retryInference",
			parentAttemptId: attempt.processing?.parentAttemptId ?? null,
			processingRevision: attempt.processing?.processingRevision ?? null,
			reusedInference: observed?.reusedInference === true,
			hostAdopted: attempt.hostAdopted,
			cancelled: record.cancelled,
			render: record.render ? {
				workId: record.render.workId,
				version: record.render.version
			} : null
		};
	}
	async asrRecord(input, id, caller, signal) {
		if (!this.bindings.asrPreparation) fail("ASR_PREPARATION_UNAVAILABLE");
		const result = await this.bindings.asrPreparation(boundedJson(input), id.captured, caller, signal);
		if (Array.isArray(result)) fail("ASR_PREPARATION_CORRUPT");
		id.check();
		return result;
	}
	async checkAsrSelection(selection, id, caller, signal, verifyFiles = false, historical = false, verifyMedia = true, failureOnly = false, sealedSelectionRead = false) {
		id.check();
		signal.throwIfAborted();
		const session = this.owned(id, selection.request.task.sessionId);
		if (!failureOnly && session.cwd !== selection.cwd || caller && caller.sessionId !== session.id) fail("TASK_NOT_OWNED");
		const sealedRead = sealedSelectionRead && this.bindings.canReadSealedSelection?.(selection) === true;
		if (!failureOnly && !sealedRead && (canonicalJson(Object.entries(selection.runtime).map(([role, pin]) => [role, pin?.sha256 ?? null]).sort()) !== canonicalJson(Object.entries(this.bindings.runtime).map(([role, pin]) => [role, pin?.sha256 ?? null]).sort()) || !this.bindings.asrRuntime || (historical ? selection.asrRuntime.runtimeManifest.sha256 !== this.bindings.asrRuntime.runtimeManifest.sha256 : canonicalJson(Object.entries({ ...selection.asrRuntime }).map(([role, pin]) => [role, pin?.sha256 ?? null]).sort()) !== canonicalJson(Object.entries({ ...this.bindings.asrRuntime }).map(([role, pin]) => [role, pin?.sha256 ?? null]).sort())))) fail("ASR_RUNTIME_CHANGED");
		if (!failureOnly && historical && verifyMedia && canonicalJson((await this.bindings.capabilities()).rendererIdentity) !== canonicalJson(selection.rendererIdentity)) fail("RENDERER_CHANGED");
		id.check();
		signal.throwIfAborted();
		const current = await this.store.readAuthority(id.ownerKey, id.check);
		for (const ref of selection.request.draftRefs ?? []) this.draft(current, ref, caller, id);
		if (selection.sourceBinding && "sourceId" in selection.sourceBinding) {
			const source = await this.authorizedSource(current, selection.sourceBinding.sourceId, id, caller, session.id, verifyMedia);
			const original = selection.selected.composition?.source ?? selection.selected.ingest?.originalSource ?? selection.selected.source;
			if (source.path !== original.path || source.sha256 !== original.sha256) fail("SOURCE_CHANGED");
		} else if (selection.sourceBinding && "sessionId" in selection.sourceBinding) {
			if (selection.sourceBinding.sessionId !== session.id) fail("SOURCE_NOT_AUTHORIZED");
		} else fail("SOURCE_NOT_AUTHORIZED");
		if (verifyMedia) await pinnedFile(failureOnly ? selection.selected.composition?.source ?? selection.selected.ingest?.originalSource ?? selection.selected.source : selection.selected.source, true);
		id.check();
		signal.throwIfAborted();
		if (!failureOnly && verifyMedia && selection.selected.ingest && (verifyFiles || historical)) {
			const task = { ...selection.request.task }, cwd = session.cwd;
			const assertTick = async () => {
				id.check();
				signal.throwIfAborted();
				const currentSession = this.owned(id, task.sessionId, false);
				if (currentSession.cwd !== cwd || selection.cwd !== cwd || selection.request.task.sessionId !== task.sessionId || selection.request.task.taskId !== task.taskId || caller && caller.sessionId !== currentSession.id) fail("TASK_NOT_OWNED");
				return Promise.resolve();
			};
			await this.bindings.verifyIngest(selection.selected.ingest, {
				signal,
				assertTick,
				historicalProducer: {
					rendererIdentity: selection.rendererIdentity,
					runtime: selection.runtime
				},
				assertCurrent: () => this.checkAsrSelection(selection, id, caller, signal, false, historical, false, false, sealedSelectionRead)
			});
		}
		const music = selection.selected.editing?.audio.music.mode === "selected" ? selection.selected.editing.audio.music.resource : void 0;
		if (verifyFiles && !failureOnly && music) await pinnedFile(music, true);
		id.check();
		signal.throwIfAborted();
	}
	async asrMigrationRequired(record, id) {
		if (!this.bindings.asrRuntime) fail("INSTALLED_ASR_DEPENDENCY_UNBOUND");
		return record.cwd !== this.owned(id, record.task.sessionId).cwd || !record.selection.selected.ingest && record.selection.selected.source.kind === "video" || canonicalJson(Object.entries(record.selection.runtime).map(([role, pin]) => [role, pin?.sha256 ?? null]).sort()) !== canonicalJson(Object.entries(this.bindings.runtime).map(([role, pin]) => [role, pin?.sha256 ?? null]).sort()) || record.selection.asrRuntime.worker.sha256 !== this.bindings.asrRuntime.worker.sha256 || record.selection.asrRuntime.runtimeManifest.sha256 !== this.bindings.asrRuntime.runtimeManifest.sha256 || canonicalJson(record.selection.rendererIdentity) !== canonicalJson((await this.bindings.capabilities()).rendererIdentity);
	}
	writerQuiescent(record, id, renderController) {
		const attempt = record.attempts.find((item) => item.attemptId === record.currentAttemptId), writer = attempt?.writer;
		if (!writer || !Number.isSafeInteger(writer.pid) || writer.pid < 1) return false;
		const active = this.asrOperations.get(this.asrKey(id, record.task, record.operationId));
		if (active ? active.controller !== renderController : renderController !== void 0) return false;
		if (renderController?.signal.aborted) return false;
		if ((attempt.status === "FAILED" || attempt.status === "TRANSCRIBED_NOT_QC") && attempt.result?.status === attempt.status && attempt.result.processSettled === true && attempt.result.binding && canonicalJson(attempt.result.binding) === canonicalJson({
			ownerKey: record.ownerKey,
			sessionId: record.task.sessionId,
			taskId: record.task.taskId,
			operationId: record.operationId
		})) return true;
		if (writer.pid === process.pid) return writer.instanceId === this.bootId;
		try {
			process.kill(writer.pid, 0);
			return false;
		} catch (error) {
			return error?.code === "ESRCH";
		}
	}
	async observePreparation(record, id, caller, signal) {
		const attempt = record.attempts.find((item) => item.attemptId === record.currentAttemptId);
		if (!attempt) fail("ASR_PREPARATION_CORRUPT");
		if (!this.writerQuiescent(record, id)) return {
			status: "UNKNOWN",
			code: "ASR_WRITER_EXIT_UNCONFIRMED"
		};
		if (record.cancelled || record.render || attempt.hostAdopted) return {
			status: "UNKNOWN",
			code: "ASR_OPERATION_SETTLED"
		};
		if (!(attempt.parameters || attempt.analysisRun) || !this.bindings.recoverAsr) return {
			status: "UNKNOWN",
			code: "ASR_RESULT_NOT_COMMITTED"
		};
		const failureOnly = await this.asrMigrationRequired(record, id);
		if (failureOnly && attempt.processing) return {
			status: "UNKNOWN",
			code: "ASR_REPROCESS_MIGRATION_UNSUPPORTED"
		};
		const assertCurrent = () => this.checkAsrSelection(record.selection, id, caller, signal, false, true, false, failureOnly);
		await this.checkAsrSelection(record.selection, id, caller, signal, true, true, true, failureOnly);
		let result;
		try {
			result = await this.bindings.recoverAsr(record, {
				captured: id.captured,
				caller,
				signal,
				assertCurrent,
				failureOnly
			});
			await this.checkAsrSelection(record.selection, id, caller, signal, true, true, true, failureOnly);
		} catch (error) {
			if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
			return {
				status: "UNKNOWN",
				code: "ASR_RESULT_NOT_COMMITTED"
			};
		}
		if (!this.writerQuiescent(record, id) || result.processSettled !== true) return {
			status: "UNKNOWN",
			code: "ASR_WRITER_EXIT_UNCONFIRMED"
		};
		if (result.status !== "UNKNOWN") {
			const expected = {
				ownerKey: record.ownerKey,
				sessionId: record.task.sessionId,
				taskId: record.task.taskId,
				operationId: record.operationId
			};
			if (!result.binding || canonicalJson(result.binding) !== canonicalJson(expected) || !result.request) fail("ASR_RESULT_BINDING_MISMATCH");
			const previous = attempt.result?.request;
			if (previous && canonicalJson(previous) !== canonicalJson(result.request)) fail("ASR_RESULT_BINDING_MISMATCH");
			if (attempt.result?.analysisFailure && canonicalJson(attempt.result.analysisFailure) !== canonicalJson(result.analysisFailure)) fail("ASR_RESULT_BINDING_MISMATCH");
			const analysisRequest = object(attempt.analysisRun) && object(attempt.analysisRun.request) ? attempt.analysisRun.request : null;
			const expectedPath = attempt.parameters ? join(record.cwd, "media-output", "asr-preparations", sha(JSON.stringify(expected)).slice(0, 32), attempt.attemptId, "request.json") : analysisRequest?.path;
			if (result.request.path !== expectedPath || !attempt.parameters && result.request.sha256 !== analysisRequest?.sha256) fail("ASR_RESULT_BINDING_MISMATCH");
			if (result.reprocess) {
				const parent = result.reprocess, runtime = attempt.processing?.runtime ?? record.selection.asrRuntime;
				if (attempt.processing || result.status !== "FAILED" || parent.attemptId !== attempt.attemptId || canonicalJson(parent.request) !== canonicalJson(result.request) || [
					"runtimeManifest",
					"worker",
					"producer"
				].some((key) => canonicalJson(parent[key]) !== canonicalJson(runtime[key])) || parent.process.path !== join(dirname(expectedPath), "process.json") || parent.failure.path !== join(dirname(expectedPath), "asr-failure.json") || parent.rawResult.path !== join(dirname(expectedPath), "raw-asr.json")) fail("ASR_RESULT_BINDING_MISMATCH");
			}
			await pinnedFile(result.request);
			await assertCurrent();
			if (result.status === "TRANSCRIBED_NOT_QC") {
				if (result.semanticQC !== "UNVERIFIED" || typeof result.emptyResult !== "boolean" || !Array.isArray(result.warnings) || !Array.isArray(result.content?.transcriptRefs) || !result.content.transcriptRefs.length || !object(result.content.wav)) fail("ASR_RESULT_BINDING_MISMATCH");
				for (const file of [...result.content.transcriptRefs, result.content.wav]) {
					if (!within(record.cwd, file.path)) fail("ASR_RESULT_BINDING_MISMATCH");
					await this.pinnedContentFile(file);
				}
				if (result.emptyResult) return result;
				const review = {
					operationId: record.operationId,
					attemptId: attempt.attemptId,
					status: "TRANSCRIBED_NOT_QC",
					semanticQC: "UNVERIFIED",
					warnings: clone(result.warnings),
					emptyResult: false
				};
				await this.asrRecord({
					action: "adopt",
					task: record.task,
					operationId: record.operationId,
					attemptId: attempt.attemptId,
					evidence: review
				}, id, caller, signal);
				await assertCurrent();
			}
		}
		return result;
	}
	async selectionEvidence(record, id, caller, signal, offset = 0, sealedSelectionRead = false) {
		const attempt = record.attempts.at(-1), selected = record.selection.selected, goal = record.selection.request.selectionGoal;
		if (!safeText(goal, 4096) || record.cancelled || !attempt || attempt.attemptId !== record.currentAttemptId || attempt.result?.status !== "TRANSCRIBED_NOT_QC" || attempt.result.emptyResult !== false || attempt.result.processSettled !== true || !selected.ingest || !selected.editing || !this.bindings.recoverAsr) fail("SELECTION_PREPARATION_UNAVAILABLE");
		if (!Number.isSafeInteger(offset) || offset < 0 || offset > 2e4) fail("INVALID_REQUEST");
		const checkSelection = (verifyFiles) => this.checkAsrSelection(record.selection, id, caller, signal, verifyFiles, false, verifyFiles, false, sealedSelectionRead);
		const check = () => checkSelection(false);
		await checkSelection(true);
		const result = await this.bindings.recoverAsr(record, {
			captured: id.captured,
			caller,
			signal,
			assertCurrent: check,
			sealedSelectionRead
		});
		if (result.status !== "TRANSCRIBED_NOT_QC" || result.processSettled !== true || result.emptyResult !== false || !result.content || canonicalJson(result.content) !== canonicalJson(attempt.result.content) || canonicalJson(result.request) !== canonicalJson(attempt.result.request)) fail("SELECTION_PREPARATION_CHANGED", "selection.evidence.recoveredResult");
		const content = result.content;
		for (const pin of [...content.transcriptRefs, content.wav]) {
			await this.pinnedContentFile(pin);
			await check();
		}
		const { words } = await this.readTranscriptWords(content.transcriptRefs, content.wav, (path) => readFile(path, { flag: readFlags }), check);
		if (offset > words.length) fail("INVALID_REQUEST");
		const clock = selected.ingest.clock;
		const context = {
			operationId: record.operationId,
			task: clone(record.task),
			attemptId: attempt.attemptId,
			goal,
			transcriptSha256: styleSha256(content),
			sourceSha256: selected.source.sha256,
			wavSha256: content.wav.sha256,
			durationSeconds: clock.durationSeconds,
			fps: clock.frameRate.numerator / clock.frameRate.denominator,
			speed: selected.editing.speed ?? 1,
			targetDuration: boundedJson(selected.editing.targetDuration),
			words: [],
			offset,
			nextOffset: words.length,
			totalWords: words.length,
			request: boundedJson(record.selection.request),
			semanticQC: "UNVERIFIED"
		};
		let next = offset, characters = 0, serialized = JSON.stringify(context).length;
		for (const word of words.slice(offset, offset + 1e3)) {
			const size = JSON.stringify(word).length + (next > offset ? 1 : 0);
			if (characters + word.text.length > 24e3 || serialized + size > 32e3) break;
			serialized += size;
			characters += word.text.length;
			next++;
		}
		if (serialized > 32e3 || next === offset && next < words.length) fail("SELECTION_CONTEXT_TOO_LARGE");
		context.words = words.slice(offset, next);
		context.nextOffset = next < words.length ? next : null;
		await checkSelection(true);
		return {
			context,
			words,
			result
		};
	}
	async preparedSelectionContext(record, id, caller, signal, offset = 0, renderController) {
		const attempt = record.attempts.at(-1), selected = record.selection.selected, goal = record.selection.request.selectionGoal;
		if (attempt?.result?.status === "TRANSCRIBED_NOT_QC" && attempt.result.emptyResult === false) return (await this.selectionEvidence(record, id, caller, signal, offset)).context;
		if (offset !== 0) fail("INVALID_REQUEST");
		const ingest = selected.ingest, clock = ingest?.clock;
		if (!safeText(goal, 4096) || !attempt || attempt.attemptId !== record.currentAttemptId || record.cancelled || record.render || !ingest || !clock || !selected.editing || selected.source.kind !== "video" || selected.source.path !== ingest.workingSource.path || selected.source.sha256 !== ingest.workingSource.sha256 || !this.writerQuiescent(record, id, renderController)) fail("SELECTION_PREPARATION_UNAVAILABLE");
		const originalPin = styleSha256(record);
		const check = async () => {
			id.check();
			signal.throwIfAborted();
			const session = this.owned(id, record.task.sessionId);
			if (record.ownerKey !== id.ownerKey || record.cwd !== session.cwd || record.selection.cwd !== session.cwd || record.selection.request.operationId !== record.operationId || canonicalJson(record.selection.request.task) !== canonicalJson(record.task) || styleSha256(record.selection) !== record.intentDigest || canonicalJson(Object.entries(record.selection.runtime).map(([role, pin]) => [role, pin?.sha256 ?? null]).sort()) !== canonicalJson(Object.entries(this.bindings.runtime).map(([role, pin]) => [role, pin?.sha256 ?? null]).sort()) || !this.writerQuiescent(record, id, renderController)) fail("SELECTION_PREPARATION_CHANGED", "selection.visual.binding");
			await this.checkAsrSelection(record.selection, id, caller, signal, false, false, false, true);
			const current = await this.asrRecord({
				action: "read",
				task: record.task,
				operationId: record.operationId
			}, id, caller, signal);
			if (!current || styleSha256(current) !== originalPin) fail("SELECTION_PREPARATION_CHANGED", "selection.visual.recordChanged");
			id.check();
			signal.throwIfAborted();
		};
		await check();
		await this.bindings.capabilities({ signal });
		await check();
		const tick = async () => {
			id.check();
			signal.throwIfAborted();
			const session = this.owned(id, record.task.sessionId, false);
			if (record.cwd !== session.cwd || record.selection.cwd !== session.cwd || caller && caller.sessionId !== session.id || !this.writerQuiescent(record, id, renderController)) fail("SELECTION_PREPARATION_CHANGED", "selection.visual.tick");
			return Promise.resolve();
		};
		await this.bindings.verifyIngest(ingest, {
			signal,
			assertCurrent: check,
			assertTick: tick,
			historicalProducer: {
				rendererIdentity: record.selection.rendererIdentity,
				runtime: record.selection.runtime
			}
		});
		await check();
		if (selected.composition) {
			await this.bindings.verifyComposition(selected.composition, {
				signal,
				assertCurrent: check,
				assertTick: tick
			});
			await check();
		}
		await pinnedFile(selected.source, true);
		await check();
		const context = {
			basis: "VISUAL_FRAMES",
			coordinateSystem: "WORKING_SOURCE_SECONDS",
			operationId: record.operationId,
			task: clone(record.task),
			attemptId: attempt.attemptId,
			goal,
			sourceSha256: selected.source.sha256,
			clockId: clock.id,
			durationSeconds: clock.durationSeconds,
			fps: clock.frameRate.numerator / clock.frameRate.denominator,
			speed: selected.editing.speed ?? 1,
			targetDuration: boundedJson(selected.editing.targetDuration),
			request: boundedJson(record.selection.request),
			speechEvidence: this.preparationView(record).speechEvidence,
			semanticQC: "UNVERIFIED",
			...attempt.frameEvidence ? { coverRequirements: clone(attempt.frameEvidence.coverRequirements) } : {}
		};
		if (!Number.isFinite(context.fps) || context.fps <= 0 || !Number.isFinite(context.durationSeconds) || context.durationSeconds <= 0 || !Number.isFinite(context.speed) || context.speed <= 0) fail("SELECTION_PREPARATION_CHANGED", "selection.visual.clock");
		await check();
		return context;
	}
	async checkedSelectionSources(request, id, caller, signal) {
		try {
			const parts = request.selectionSources, plan = request.sourcePlan;
			if (!Array.isArray(parts) || !parts.length || parts.length > 128 || plan?.mode !== "concat" || request.clip || request.sourceTracks) fail("SELECTION_PLAN_INVALID");
			const clips = [], identities = /* @__PURE__ */ new Map();
			for (const part of parts) {
				exact(part, [
					"operationId",
					"attemptId",
					"transcriptSha256",
					"ranges",
					"dialogue"
				]);
				if (!safeText(part.operationId, 128) || part.operationId === request.operationId || !Array.isArray(part.ranges) || !part.ranges.length) fail("SELECTION_PLAN_INVALID");
				const record = await this.asrRecord({
					action: "read",
					task: request.task,
					operationId: part.operationId
				}, id, caller, signal);
				if (!record || record.cancelled || record.render || record.currentAttemptId !== part.attemptId || !object(record.selection) || !object(record.selection.selected) || !record.selection.selected.ingest || !this.writerQuiescent(record, id)) fail("SELECTION_PREPARATION_CHANGED", "selection.sources.part");
				const { context, words } = await this.selectionEvidence(record, id, caller, signal);
				if (part.transcriptSha256 !== context.transcriptSha256) fail("SELECTION_TRANSCRIPT_CHANGED");
				if (record.selection.request.dialogueReview && !part.dialogue) fail("DIALOGUE_REVIEW_REQUIRED");
				if (part.dialogue) compileDialoguePlan(part.dialogue, context, words, part.ranges);
				const ingest = record.selection.selected.ingest, fps = ingest.clock.frameRate.numerator / ingest.clock.frameRate.denominator;
				let end = 0;
				for (const range of part.ranges) {
					exact(range, ["startSeconds", "endSeconds"]);
					if (!Number.isFinite(range.startSeconds) || !Number.isFinite(range.endSeconds) || range.startSeconds < end || range.endSeconds <= range.startSeconds || range.endSeconds > ingest.clock.durationSeconds + 1e-8) fail("SELECTION_PLAN_INVALID");
					const a = Math.ceil(range.startSeconds * fps - 1e-8) / fps, b = Math.floor(range.endSeconds * fps + 1e-8) / fps;
					if (b <= a || !words.some((word) => word.startSeconds >= a - 1e-8 && word.endSeconds <= b + 1e-8)) fail("SELECTION_PLAN_EMPTY_SPEECH");
					if (words.some((word) => a > word.startSeconds + 1e-8 && a < word.endSeconds - 1e-8 || b > word.startSeconds + 1e-8 && b < word.endSeconds - 1e-8)) fail("SELECTION_CROSSES_WORD");
					clips.push({
						source: clone(ingest.originalSource),
						ingest: clone(ingest),
						...range
					});
					if (clips.length > 128) fail("SELECTION_PLAN_INVALID");
					end = range.endSeconds;
				}
				identities.set(part.operationId, styleSha256(record));
			}
			if (canonicalJson(clips.map(({ source, startSeconds, endSeconds }) => ({
				source: {
					path: source.path,
					sha256: source.sha256
				},
				startSeconds,
				endSeconds
			}))) !== canonicalJson(plan.clips)) fail("SELECTION_SOURCE_MISMATCH");
			const assertCurrent = async () => {
				id.check();
				signal.throwIfAborted();
				for (const [operationId, digest] of identities) {
					const record = await this.asrRecord({
						action: "read",
						task: request.task,
						operationId
					}, id, caller, signal);
					if (!record || record.cancelled || record.render || !this.writerQuiescent(record, id) || styleSha256(record) !== digest) fail("SELECTION_PREPARATION_CHANGED", "selection.sources.record");
				}
				id.check();
				signal.throwIfAborted();
			};
			await assertCurrent();
			return {
				clips,
				assertCurrent
			};
		} catch (error) {
			this.rejectSelectionInput(error);
		}
	}
	rejectSelectionInput(error) {
		const refined = reasonedPlanError(error);
		if (this.selectionInputRejections instanceof WeakSet) {
			if (error instanceof Rejected || isPlanRejection(error)) this.selectionInputRejections.add(error);
			if (refined !== error && isPlanRejection(refined)) this.selectionInputRejections.add(refined);
		}
		throw refined;
	}
	async completeSelection(request, record, id, caller, signal, renderController) {
		const plan = request.selectionPlan;
		if (!plan) fail("SELECTION_PREPARATION_UNAVAILABLE");
		let review;
		try {
			checkSelectionPlan(plan, {
				attemptId: record.currentAttemptId,
				durationSeconds: record.selection.selected.ingest?.clock.durationSeconds
			});
			const { ownerEpoch: _owner, selectionPlan: _plan, ...original } = request;
			if (canonicalJson(original) !== canonicalJson(record.selection.request)) fail("SELECTION_PREPARATION_CHANGED", "selection.sources.request");
			const { editing } = record.selection.selected;
			if (!record.selection.selected.ingest || !editing) fail("SELECTION_PREPARATION_UNAVAILABLE");
			if ("basis" in plan) {
				if (request.targets.some((target) => target.kind === "subtitle") || request.dialogueReview || record.selection.selected.content.subtitleCues?.length) throw planRejectionError("SELECTION_VISUAL_SPEECH_REQUIRED", "selectionPlan.basis", "原任务仍有字幕或对白义务，不能用纯画面计划替代");
				const context = await this.preparedSelectionContext(record, id, caller, signal, 0, renderController);
				if (!("basis" in context)) fail("SELECTION_PREPARATION_CHANGED", "selection.sources.basis");
				const projection = visualFullSourceProjection(record.selection.request, record.selection.selected, plan);
				const clock = record.selection.selected.ingest.clock, clip = projection?.clip ?? record.selection.request.clip, fps = context.fps;
				const duration = editingSelectionFrames({
					mode: "keep",
					ranges: projection?.ranges ?? plan.ranges
				}, fps, clip ? Math.ceil(clip.startSeconds * fps - 1e-8) : 0, clip ? Math.floor(clip.endSeconds * fps + 1e-8) : clock.frameCount).reduce((sum, [a, b]) => sum + b - a, 0) / fps / context.speed, target = editing.targetDuration;
				if (target.mode === "range" && (duration < target.minSeconds - 1e-8 || duration > target.maxSeconds + 1e-8)) fail("SELECTION_DURATION_MISMATCH");
			} else {
				const sealedRead = !record.attempts.at(-1)?.processing && this.writerQuiescent(record, id, renderController) && this.bindings.canReadSealedSelection?.(record.selection) === true;
				const { context, words, result } = await this.selectionEvidence(record, id, caller, signal, 0, sealedRead);
				if (!Array.isArray(result.warnings)) fail("ASR_RESULT_BINDING_MISMATCH");
				review = {
					operationId: record.operationId,
					attemptId: record.currentAttemptId,
					status: "TRANSCRIBED_NOT_QC",
					semanticQC: "UNVERIFIED",
					warnings: clone(result.warnings),
					emptyResult: false
				};
				if (plan.transcriptSha256 !== context.transcriptSha256) throw planRejectionError("SELECTION_TRANSCRIPT_CHANGED", "selectionPlan.transcriptSha256", `transcriptSha256 须为当前转写「${context.transcriptSha256}」`);
				if (record.selection.selected.content.subtitleCues?.length) {
					const clock = record.selection.selected.ingest.clock;
					if ((record.selection.selected.editing?.speed ?? 1) !== 1 || plan.dialogue || plan.ranges.length !== 1 || plan.ranges[0]?.startSeconds !== 0 || Math.abs(plan.ranges[0].endSeconds - clock.durationSeconds) > 1e-8 || record.selection.request.clip && (record.selection.request.clip.startSeconds !== 0 || Math.abs(record.selection.request.clip.endSeconds - clock.durationSeconds) > 1 / context.fps)) fail("AUTHORED_SELECTION_MUST_PRESERVE_SOURCE");
				}
				if (request.dialogueReview && !plan.dialogue) fail("DIALOGUE_REVIEW_REQUIRED");
				const clip = record.selection.selected.content.subtitleCues?.length ? void 0 : record.selection.request.clip, clock = record.selection.selected.ingest.clock, fps = context.fps;
				const ranges = editingSelectionFrames({
					mode: "keep-words",
					ranges: plan.ranges
				}, fps, clip ? Math.ceil(clip.startSeconds * fps - 1e-8) : 0, clip ? Math.floor(clip.endSeconds * fps + 1e-8) : clock.frameCount);
				const conflictWordIndex = words.findIndex((w) => plan.ranges.some((r) => [r.startSeconds, r.endSeconds].some((time) => w.startSeconds < time && time < w.endSeconds)));
				const word = words[conflictWordIndex];
				if (word !== void 0) {
					const requestedRanges = plan.ranges.filter((r) => r.startSeconds <= word.endSeconds && r.endSeconds >= word.startSeconds);
					const alignedRanges = ranges.map(([a, b]) => [a / fps, b / fps]).filter(([a, b]) => a <= word.endSeconds && b >= word.startSeconds);
					throw Object.assign(new Rejected("SELECTION_CROSSES_WORD"), { details: {
						stage: "editing",
						conflictWordIndex,
						wordStart: word.startSeconds,
						wordEnd: word.endSeconds,
						coordinateSystem: "SOURCE_WAV_ABSOLUTE_SECONDS",
						sourceSha256: context.sourceSha256,
						wavSha256: context.wavSha256,
						frameRate: String(clock.frameRate.numerator) + "/" + String(clock.frameRate.denominator),
						requestedRanges: requestedRanges.slice(0, 4),
						alignedRanges: alignedRanges.slice(0, 4),
						rangesTruncated: requestedRanges.length > 4 || alignedRanges.length > 4,
						automaticSnap: "NOT_APPLIED"
					} });
				}
				if (!words.some((w) => plan.ranges.some((r) => w.startSeconds >= r.startSeconds && w.endSeconds <= r.endSeconds))) fail("SELECTION_HAS_NO_SPEECH");
				if (plan.dialogue) compileDialoguePlan(plan.dialogue, context, words, plan.ranges);
				const duration = ranges.reduce((sum, [a, b]) => sum + b - a, 0) / fps / context.speed, target = editing.targetDuration;
				if (target.mode === "range" && (duration < target.minSeconds - 1e-8 || duration > target.maxSeconds + 1e-8)) fail("SELECTION_DURATION_MISMATCH");
			}
			const material = materializeSelectionCover(record, plan);
			validateCoverIntent(material.content, material.source, material.styles, request.targets);
		} catch (error) {
			this.rejectSelectionInput(error);
		}
		const planned = await this.asrRecord({
			action: "plan",
			task: record.task,
			operationId: record.operationId,
			attemptId: record.currentAttemptId,
			plan
		}, id, caller, signal);
		if ("basis" in plan) {
			if (!planned || planned.currentAttemptId !== record.currentAttemptId || canonicalJson(planned.selectionPlan) !== canonicalJson(plan)) fail("SELECTION_PLAN_COMMIT_UNKNOWN");
			return planned;
		}
		if (!review) fail("ASR_RESULT_BINDING_MISMATCH");
		const adopted = await this.asrRecord({
			action: "adopt",
			task: record.task,
			operationId: record.operationId,
			attemptId: record.currentAttemptId,
			evidence: review
		}, id, caller, signal);
		if (!adopted?.attempts.at(-1)?.hostAdopted) fail("ASR_ADOPTION_COMMIT_UNKNOWN");
		return adopted;
	}
	async preparationAction(request, id, caller, signal) {
		checkTask(request.task);
		if (!safeText(request.operationId) || request.action !== "readPreparation" && !safeText(request.expectedAttemptId)) fail("INVALID_REQUEST");
		const record = await this.asrRecord({
			action: "read",
			task: request.task,
			operationId: request.operationId
		}, id, caller, signal);
		if (!record) {
			if (request.action !== "readPreparation") fail("ASR_PREPARATION_NOT_FOUND");
			return {
				action: request.action,
				preparation: null
			};
		}
		const requestedOperationId = request.operationId;
		const view = (result, inactive = false) => ({
			...this.preparationView(record, result, inactive),
			requestedOperationId
		});
		request = {
			...request,
			operationId: record.operationId
		};
		const key = this.asrKey(id, request.task, request.operationId), active = this.asrOperations.get(key);
		if (request.action === "cancelPreparation") {
			if (request.expectedAttemptId !== record.currentAttemptId) fail("ASR_ATTEMPT_CHANGED");
			const stop = async () => {
				active?.controller.abort();
				try {
					await this.bindings.cancelAsr?.({
						task: request.task,
						operationId: request.operationId,
						attemptId: request.expectedAttemptId
					}, id.captured);
				} finally {
					if (active) await active.operation.catch(() => {});
				}
			};
			let cancelled;
			try {
				cancelled = await this.asrRecord({
					action: "cancel",
					task: request.task,
					operationId: request.operationId,
					attemptId: request.expectedAttemptId
				}, id, caller, signal);
			} catch (_unconfirmed) {
				await stop().catch(() => {});
				fail("ASR_CANCELLATION_COMMIT_UNKNOWN");
			}
			await stop();
			return {
				action: request.action,
				preparation: cancelled ? this.preparationView(cancelled) : null
			};
		}
		if (request.action === "prepareSelectionFrames") {
			if (active || request.expectedAttemptId !== record.currentAttemptId || record.cancelled || record.render || !Array.isArray(request.timestamps) || request.timestamps.length < 1 || request.timestamps.length > 6 || new Set(request.timestamps).size !== request.timestamps.length || request.timestamps.some((time, index) => !Number.isFinite(time) || time < 0 || index > 0 && time <= (request.timestamps[index - 1] ?? time)) || !this.bindings.prepareSelectionFrames) fail("SELECTION_PREPARATION_UNAVAILABLE");
			const context = await this.preparedSelectionContext(record, id, caller, signal);
			let expected = clone(record);
			const check = async (candidate = expected) => {
				id.check();
				signal.throwIfAborted();
				if (this.owned(id, record.task.sessionId).cwd !== record.cwd) fail("SELECTION_PREPARATION_CHANGED", "selection.frames.cwd");
				if (canonicalJson(Object.entries(record.selection.runtime).map(([role, pin]) => [role, pin?.sha256 ?? null]).sort()) !== canonicalJson(Object.entries(this.bindings.runtime).map(([role, pin]) => [role, pin?.sha256 ?? null]).sort())) fail("SELECTION_PREPARATION_CHANGED", "selection.frames.runtime");
				await this.checkAsrSelection(record.selection, id, caller, signal, false, false, false, true);
				const current = await this.asrRecord({
					action: "read",
					task: record.task,
					operationId: record.operationId
				}, id, caller, signal);
				if (!current) fail("SELECTION_PREPARATION_CHANGED", "selection.frames.recordMissing");
				if (styleSha256(current) !== styleSha256(candidate)) fail("SELECTION_PREPARATION_CHANGED", "selection.frames.recordChanged");
				if (!this.writerQuiescent(current, id)) fail("SELECTION_PREPARATION_CHANGED", "selection.frames.writer");
				id.check();
				signal.throwIfAborted();
			};
			const assertFrameCommit = async (committed) => {
				if (!committed.attempts.at(-1)?.frameEvidence) fail("SELECTION_FRAME_COMMIT_UNKNOWN");
				const before = clone(expected), after = clone(committed);
				for (const value of [before, after]) {
					Reflect.deleteProperty(value, "updatedAt");
					const attempt = value.attempts.at(-1);
					if (!attempt) fail("SELECTION_PREPARATION_CHANGED", "selection.frames.ownWrite");
					Reflect.deleteProperty(attempt, "updatedAt");
					delete attempt.frameEvidence;
				}
				if (styleSha256(before) !== styleSha256(after)) fail("SELECTION_PREPARATION_CHANGED", "selection.frames.ownWrite");
				await check(committed);
				expected = clone(committed);
			};
			await check();
			const evidence = await this.bindings.prepareSelectionFrames({
				task: record.task,
				operationId: record.operationId,
				attemptId: record.currentAttemptId,
				selection: clone(record.selection),
				timestamps: request.timestamps
			}, {
				captured: id.captured,
				caller,
				signal,
				assertCurrent: () => check(),
				assertFrameCommit
			});
			await check();
			const updated = await this.asrRecord({
				action: "read",
				task: record.task,
				operationId: record.operationId
			}, id, caller, signal);
			await check();
			if (!updated?.attempts.at(-1)?.frameEvidence || canonicalJson(updated.attempts.at(-1)?.frameEvidence) !== canonicalJson(evidence) || evidence.clockId !== record.selection.selected.ingest?.clock.id || request.timestamps.some((time) => !evidence.frames.some((frame) => frame.requestedSeconds === time))) fail("SELECTION_FRAME_COMMIT_UNKNOWN");
			const common = {
				task: clone(record.task),
				operationId: record.operationId,
				attemptId: record.currentAttemptId,
				ingest: clone(record.selection.selected.ingest),
				coordinateSystem: "WORKING_SOURCE_SECONDS",
				frames: clone(evidence.frames.filter((frame) => request.timestamps.includes(frame.requestedSeconds)))
			};
			if ("basis" in context) {
				if (context.speechEvidence === "TRANSCRIBED") fail("SELECTION_PREPARATION_CHANGED", "selection.frames.speechEvidence");
				return {
					action: "selectionFramesPrepared",
					selectionFrames: {
						...common,
						speechEvidence: context.speechEvidence
					}
				};
			}
			return {
				action: "selectionFramesPrepared",
				selectionFrames: {
					...common,
					speechEvidence: "TRANSCRIBED",
					wavSha256: context.wavSha256,
					transcriptSha256: context.transcriptSha256
				}
			};
		}
		if (request.action === "retryPreparation") {
			if (active || request.expectedAttemptId !== record.currentAttemptId || record.cancelled || record.render) fail("ASR_RETRY_NOT_ALLOWED");
			const result = await this.observePreparation(record, id, caller, signal);
			const attempt = record.attempts.find((item) => item.attemptId === record.currentAttemptId);
			if (!attempt?.writer || !this.preparationView(record, result).canRetry) fail("ASR_RETRY_NOT_ALLOWED");
			const observation = {
				result,
				writer: clone(attempt.writer),
				writerQuiescent: true
			};
			const currentAsr = this.bindings.asrRuntime;
			if (!currentAsr) fail("INSTALLED_ASR_DEPENDENCY_UNBOUND");
			const migration = !result.reprocess && canonicalJson(Object.entries(record.selection.asrRuntime).map(([role, pin]) => [role, pin?.sha256 ?? null]).sort()) !== canonicalJson(Object.entries(currentAsr).map(([role, pin]) => [role, pin?.sha256 ?? null]).sort()) || await this.asrMigrationRequired(record, id);
			const operationId = migration ? "asr-migrate-" + styleSha256([
				record.operationId,
				record.currentAttemptId,
				this.bindings.runtime,
				this.bindings.asrRuntime,
				this.owned(id, record.task.sessionId).cwd
			]).slice(0, 40) : record.operationId;
			const original = {
				...clone(record.selection.request),
				operationId,
				ownerEpoch: id.ownerEpoch
			};
			if (migration && original.asrLanguage === void 0 && object(attempt.parameters) && typeof attempt.parameters.language === "string") original.asrLanguage = attempt.parameters.language;
			const rendered = await this.render(original, id, caller, signal, void 0, record, observation);
			if (rendered.action === "selectionPrepared") return rendered;
			if (rendered.action !== "render") fail("RENDER_FAILED");
			const latest = await this.asrRecord({
				action: "read",
				task: request.task,
				operationId: request.operationId
			}, id, caller, signal);
			return {
				action: request.action,
				preparation: latest ? {
					...this.preparationView(latest),
					requestedOperationId
				} : null,
				render: rendered.render
			};
		}
		const attempt = record.attempts.find((item) => item.attemptId === record.currentAttemptId);
		if (!attempt) fail("ASR_PREPARATION_CORRUPT");
		if (record.selection.request.selectionGoal && !record.cancelled && !record.render) {
			const selectionOffset = "selectionOffset" in request ? request.selectionOffset : void 0;
			const last = record.attempts.at(-1), transcribed = last?.result?.status === "TRANSCRIBED_NOT_QC" && last.result.emptyResult === false;
			if (!active && (transcribed || this.writerQuiescent(record, id))) {
				const context = transcribed && !last.processing && this.writerQuiescent(record, id) && this.bindings.canReadSealedSelection?.(record.selection) ? (await this.selectionEvidence(record, id, caller, signal, selectionOffset, true)).context : await this.preparedSelectionContext(record, id, caller, signal, selectionOffset);
				return {
					action: request.action,
					preparation: transcribed || attempt.hostAdopted ? view() : view(await this.observePreparation(record, id, caller, signal)),
					selection: context
				};
			}
		}
		if (!active && !record.cancelled && !record.render && !attempt.hostAdopted) {
			const observed = await this.observePreparation(record, id, caller, signal);
			return {
				action: request.action,
				preparation: view(observed)
			};
		}
		return {
			action: request.action,
			preparation: view(void 0, !active)
		};
	}
	async prepareRenderAsr(request, operationId, selection, id, caller, signal, retry, failureObservation) {
		if (!this.bindings.prepareAsr || !this.bindings.asrRuntime) fail("INSTALLED_ASR_DEPENDENCY_UNBOUND");
		const migration = !!retry && request.operationId !== retry.operationId;
		const reprocess = migration ? void 0 : failureObservation?.result.reprocess;
		const processing = retry && reprocess ? {
			kind: "raw-reprocess",
			parentAttemptId: retry.currentAttemptId,
			processingRevision: this.bindings.asrRuntime.producer.sha256,
			runtime: clone(this.bindings.asrRuntime),
			parent: clone(reprocess)
		} : void 0;
		const executionSelection = processing ? {
			...selection,
			asrRuntime: processing.runtime
		} : selection;
		const assertCurrent = () => this.checkAsrSelection(executionSelection, id, caller, signal, false, false, false);
		await this.checkAsrSelection(executionSelection, id, caller, signal, true);
		const attemptId = randomUUID();
		const record = await this.asrRecord({
			action: "begin",
			task: request.task,
			operationId: request.operationId,
			attemptId,
			selection,
			intentDigest: styleSha256(selection),
			writer: {
				pid: process.pid,
				instanceId: this.bootId
			},
			...retry ? migration ? { migrationFrom: {
				operationId: retry.operationId,
				attemptId: retry.currentAttemptId,
				intentDigest: retry.intentDigest,
				failureObservation
			} } : {
				expectedAttemptId: retry.currentAttemptId,
				failureObservation
			} : {},
			...processing ? { processing } : {}
		}, id, caller, signal);
		if (!record || record.currentAttemptId !== attemptId) fail("ASR_PREPARATION_QUERY_REQUIRED");
		let adopted = false, acknowledged = false, adopting = false;
		try {
			await assertCurrent();
			const result = await this.bindings.prepareAsr({
				task: request.task,
				operationId,
				attemptId,
				selection,
				...processing ? { processing } : {}
			}, {
				captured: id.captured,
				caller,
				signal,
				assertCurrent
			});
			await assertCurrent();
			const status = result.processSettled !== true ? "UNKNOWN" : result.emptyResult ? "FAILED" : result.status;
			const errorCode = result.processSettled !== true ? "ASR_WRITER_EXIT_UNCONFIRMED" : result.emptyResult ? "ASR_EMPTY_RESULT" : result.code ?? null;
			await this.asrRecord({
				action: "update",
				task: request.task,
				operationId: request.operationId,
				attemptId,
				result,
				status,
				errorCode
			}, id, caller, signal);
			acknowledged = true;
			if (status !== "TRANSCRIBED_NOT_QC") fail(errorCode ?? "ASR_RESULT_NOT_COMMITTED");
			if (result.semanticQC !== "UNVERIFIED" || result.emptyResult !== false || !Array.isArray(result.warnings) || !result.content?.transcriptRefs.length || !object(result.content.wav)) fail("ASR_RESULT_BINDING_MISMATCH");
			if (processing ? result.inference !== false || result.reusedInference !== true || result.parentAttemptId !== processing.parentAttemptId || result.processingRevision !== processing.processingRevision : result.inference !== true) fail("ASR_RESULT_BINDING_MISMATCH");
			for (const file of [...result.content.transcriptRefs, result.content.wav]) {
				if (!within(selection.cwd, file.path)) fail("ASR_RESULT_BINDING_MISMATCH");
				await this.pinnedContentFile(file);
			}
			const review = {
				operationId,
				attemptId,
				status: "TRANSCRIBED_NOT_QC",
				semanticQC: "UNVERIFIED",
				warnings: clone(result.warnings),
				emptyResult: false
			};
			await this.checkAsrSelection(executionSelection, id, caller, signal, true);
			if (request.selectionGoal) return {
				content: {
					...selection.selected.content,
					transcripts: clone(result.content.transcriptRefs),
					wav: clone(result.content.wav)
				},
				review
			};
			adopting = true;
			await this.asrRecord({
				action: "adopt",
				task: request.task,
				operationId: request.operationId,
				attemptId,
				evidence: review
			}, id, caller, signal);
			adopted = true;
			await assertCurrent();
			return {
				content: {
					...selection.selected.content,
					transcripts: clone(result.content.transcriptRefs),
					wav: clone(result.content.wav)
				},
				review
			};
		} catch (error) {
			if (adopting && !adopted) fail("ASR_ADOPTION_COMMIT_UNKNOWN");
			if (!adopted && !acknowledged) {
				await this.asrRecord({
					action: "update",
					task: request.task,
					operationId: request.operationId,
					attemptId,
					status: "UNKNOWN",
					errorCode: "ASR_PREPARATION_UNKNOWN"
				}, id, caller).catch(() => {});
				if (error instanceof Error && "code" in error && typeof error.code === "string" && [
					"MEMBER_CHANGED",
					"TASK_NOT_OWNED",
					"SOURCE_CHANGED",
					"SOURCE_NOT_AUTHORIZED",
					"DRAFT_CONFLICT",
					"ASR_RUNTIME_CHANGED",
					"ASR_RESULT_BINDING_MISMATCH",
					"ASR_PREPARATION_BINDING_CHANGED"
				].includes(error.code)) throw error;
				fail("ASR_PREPARATION_UNKNOWN");
			}
			throw error;
		}
	}
	async claimRender(request, operationId, id, caller, admission) {
		const { ownerEpoch: _epoch, continuation, ...input } = request;
		const inputDigest = styleSha256(input);
		const { frameSeconds: _frame, ...source } = Object.hasOwn(request, "source") ? request.source : {};
		const sourceDigest = styleSha256({
			task: request.task,
			source,
			sourcePlan: request.sourcePlan ?? null,
			sourceTracks: request.sourceTracks ?? null,
			redoOfVersion: request.redoOfVersion ?? null
		});
		const revision = await this.store.update(id.ownerKey, id.check, async (state) => {
			const task = await this.task(state, id, request.task, caller);
			const operations = task.renderOperations ??= {}, previous = operations[operationId];
			if (id.restoreCoverFrameAdmission) {
				const original = previous?.attempts[0];
				if (!previous || previous.revision !== 2 || previous.attempts.length !== 1 || previous.completedIngestResumed || original?.phase !== "EFFECTS_POSSIBLE" || original.inputDigest !== inputDigest || original.sourceDigest !== sourceDigest || original.inputRevision !== state.defaultsRevision || task.versions.length) fail("RENDER_CONTINUATION_CONFLICT");
				previous.completedIngestResumed = true;
				return previous.revision;
			}
			if (continuation) {
				exact(continuation, [
					"expectedRevision",
					"originalInputDigest",
					"inputRevision",
					"successorInputDigest"
				]);
				const original = previous?.attempts.at(-1);
				if (!previous || original?.phase !== "REJECTED_BEFORE_MEDIA" || continuation.expectedRevision !== previous.revision || continuation.originalInputDigest !== original.inputDigest || continuation.inputRevision !== state.defaultsRevision || continuation.successorInputDigest !== inputDigest || sourceDigest !== original.sourceDigest) fail("RENDER_CONTINUATION_CONFLICT");
			} else if (previous) fail("RENDER_OPERATION_QUERY_REQUIRED");
			const attempt = {
				inputDigest,
				inputRevision: state.defaultsRevision,
				sourceDigest,
				phase: "CLAIMED"
			};
			const operation = previous ? {
				revision: previous.revision + 1,
				attempts: [...previous.attempts, attempt]
			} : {
				revision: 1,
				attempts: [attempt]
			};
			operations[operationId] = operation;
			return operation.revision;
		});
		Object.assign(admission, {
			revision,
			inputDigest,
			phase: id.restoreCoverFrameAdmission ? "EFFECTS_POSSIBLE" : "CLAIMED"
		});
	}
	async settleRenderAdmission(request, operationId, id, admission, phase) {
		if (admission.phase !== "CLAIMED") fail("RENDER_CONTINUATION_CONFLICT");
		admission.phase = "UNCONFIRMED";
		const proof = await this.store.update(id.ownerKey, id.check, (state) => {
			const operation = state.tasks[taskKey(request.task)]?.renderOperations?.[operationId];
			const attempt = operation?.attempts.at(-1);
			if (!operation || !attempt || operation.revision !== admission.revision || attempt.phase !== "CLAIMED" || attempt.inputDigest !== admission.inputDigest) fail("RENDER_CONTINUATION_CONFLICT");
			attempt.phase = phase;
			operation.revision++;
			return phase === "REJECTED_BEFORE_MEDIA" ? {
				revision: operation.revision,
				inputDigest: attempt.inputDigest,
				inputRevision: attempt.inputRevision
			} : void 0;
		});
		if (phase === "EFFECTS_POSSIBLE") admission.phase = phase;
		return proof;
	}
	/**
	* Host adapter for render.
	* @param request - exact operation request
	* @param id - requested detail identity
	* @param caller - originating session or call identity
	* @param signal - caller cancellation for this operation
	* @param trusted - exact operation input
	* @param retry - exact operation input
	* @param failureObservation - exact operation input
	* @returns - Promise<Payload>
	*/
	async render(request, id, caller, signal, trusted, retry, failureObservation) {
		if (!safeText(request.operationId)) fail("OPERATION_ID_REQUIRED");
		if (request.continuation && trusted) fail("RENDER_CONTINUATION_CONFLICT");
		if (request.writerContinuation !== void 0) {
			exact(request.writerContinuation, ["recordId", "preparedSha256"]);
			if (typeof request.writerContinuation.recordId !== "string" || typeof request.writerContinuation.preparedSha256 !== "string" || !/^[a-f0-9]{64}$/.test(request.writerContinuation.recordId) || !/^[a-f0-9]{64}$/.test(request.writerContinuation.preparedSha256) || request.continuation || request.sourcePlan || request.selectionPlan || trusted || retry || !this.bindings.checkRenderAdmission) fail("RENDER_WRITER_CONTINUATION_CONFLICT");
		}
		if (request.selectionPlan) {
			retry = await this.asrRecord({
				action: "read",
				task: request.task,
				operationId: request.operationId
			}, id, caller, signal) ?? void 0;
			if (!retry || !retry.render && !this.writerQuiescent(retry, id)) fail("SELECTION_PREPARATION_UNAVAILABLE");
		}
		const key = this.asrKey(id, request.task, request.operationId);
		if (this.asrOperations.has(key)) fail("ASR_PREPARATION_QUERY_REQUIRED");
		const controller = new AbortController(), combined = AbortSignal.any([signal, controller.signal]);
		const admission = {};
		const operation = this.renderInternal(request, id, caller, combined, trusted, retry, failureObservation, admission, controller);
		const active = {
			controller,
			operation
		};
		this.asrOperations.set(key, active);
		let failure;
		try {
			return await operation;
		} catch (error) {
			failure = error;
		} finally {
			if (this.asrOperations.get(key) === active) this.asrOperations.delete(key);
		}
		if (admission.phase === "CLAIMED" && !request.writerContinuation) {
			const proof = await this.settleRenderAdmission(request, request.operationId, id, admission, "REJECTED_BEFORE_MEDIA");
			if (proof && failure instanceof Error && this.preMediaRejections instanceof WeakMap) this.preMediaRejections.set(failure, proof);
		}
		if (request.selectionGoal && !request.selectionPlan && failure instanceof Error && "code" in failure) {
			id.check();
			signal.throwIfAborted();
			const record = await this.asrRecord({
				action: "read",
				task: request.task,
				operationId: request.operationId
			}, id, caller, signal);
			const attempt = record?.attempts.at(-1);
			const { ownerEpoch: _epoch, ...original } = request;
			if (record && attempt?.attemptId === record.currentAttemptId && attempt.status === "FAILED" && attempt.result?.processSettled === true && (attempt.result.status === "FAILED" || attempt.result.emptyResult === true) && attempt.errorCode === failure.code && (attempt.result.emptyResult ? "ASR_EMPTY_RESULT" : attempt.result.code) === failure.code && canonicalJson(record.selection.request) === canonicalJson(original)) {
				const context = await this.preparedSelectionContext(record, id, caller, signal);
				const preparation = this.preparationView(record);
				return {
					action: "selectionPrepared",
					selection: context,
					preparation,
					warnings: [{ code: preparation.errorCode ?? "ASR_WORKER_FAILED" }]
				};
			}
		}
		throw failure;
	}
	async publicationReceipt(request, reservation, input, result, requestDigest, asr, id, caller, checkAccess, trusted) {
		const runRoot = input.outputRoot, version = reservation.version, requestSha256 = this.bindings.requestSha256(input);
		const artifacts = await this.verifyResult(result, input, requestSha256, id, caller, checkAccess, trusted?.asr?.operationId, trusted?.historicalProducer);
		const snapshotBytes = await readFile(join(runRoot, "snapshot.json"), { flag: readFlags });
		if (snapshotBytes.toString() !== canonicalJson(input.snapshot)) fail("SNAPSHOT_CHANGED");
		const snapshot = {
			id: input.snapshot.id,
			sha256: input.snapshot.sha256,
			path: "snapshot.json",
			file_sha256: sha(snapshotBytes)
		};
		const facts = renderFacts(result, input, artifacts, requestDigest, asr);
		const platforms = {};
		for (const artifact of artifacts.filter((item) => item.kind === "cover")) {
			if (!artifact.platform || !artifact.orientation) fail("RENDER_FAILED");
			const entry = platforms[artifact.platform] ??= { covers: {} };
			entry.covers[artifact.orientation === "vertical" ? "portrait_3_4" : "landscape_4_3"] = {
				path: artifact.path,
				sha256: artifact.sha256,
				orientation: artifact.orientation,
				snapshot_sha256: input.snapshot.sha256
			};
		}
		for (const cover of trusted?.subtitleCoverPins ?? input.reusedCovers ?? []) {
			await pinnedFile(cover, true);
			id.check();
			const target = validateTarget({
				kind: "cover",
				platform: cover.platform,
				orientation: cover.orientation
			});
			if (target.kind !== "cover" || typeof cover.snapshotSha256 !== "string" || !/^[a-f0-9]{64}$/.test(cover.snapshotSha256)) fail("COVER_VERSION_BINDING_INVALID");
			const entry = platforms[target.platform] ??= { covers: {} };
			entry.covers[target.orientation === "vertical" ? "portrait_3_4" : "landscape_4_3"] = {
				path: relative(runRoot, cover.path),
				sha256: cover.sha256,
				orientation: target.orientation,
				snapshot_sha256: cover.snapshotSha256
			};
		}
		for (const artifact of artifacts.filter((item) => item.role === "platform-copy")) {
			if (!artifact.platform) fail("RENDER_FAILED");
			const entry = platforms[artifact.platform] ??= { covers: {} };
			entry.copy = {
				path: artifact.path,
				sha256: artifact.sha256
			};
		}
		const channel = platforms.wechat_channels;
		if (channel) {
			const title = input.content.platformCopy?.wechat_channels?.title;
			if (!channel.copy || !title || wechatShortTitleIssue(title)) {
				delete channel.copy;
				channel.short_title_status = "NEEDS_INPUT";
			}
		}
		const linkage = {
			work_id: reservation.workId,
			display_id: reservation.displayId,
			operation_id: reservation.operationId,
			reservation_id: reservation.reservationId
		};
		const finals = artifacts.filter((item) => item.kind === "video" && item.role !== "edited-master");
		const videos = finals.length ? finals : artifacts.filter((item) => ["video", "master"].includes(item.kind) && item.role === "edited-master");
		if (videos.length > 1) fail("PUBLICATION_VIDEO_AMBIGUOUS");
		let video = videos[0] ? {
			path: videos[0].path,
			sha256: videos[0].sha256
		} : void 0;
		if (trusted?.publicationVideo) {
			const inherited = clone(trusted.publicationVideo);
			if (videos.length || !input.snapshot.targets.length && !input.reusedCovers || input.snapshot.targets.some((target) => target.kind !== "cover") || input.editing || input.source.kind !== "video" || inherited.workId !== reservation.workId || inherited.version !== request.redoOfVersion || inherited.version >= version || input.source.path !== inherited.path || input.source.sha256 !== inherited.sha256) fail("COVER_VERSION_BINDING_INVALID");
			await trusted.assertCurrent();
			id.check();
			await pinnedFile(inherited, true);
			id.check();
			await trusted.assertCurrent();
			id.check();
			if (canonicalJson(trusted.publicationVideo) !== canonicalJson(inherited)) fail("COVER_VERSION_BINDING_INVALID");
			video = {
				path: relative(runRoot, inherited.path),
				sha256: inherited.sha256
			};
		}
		const manifestBytes = canonicalJson({
			...linkage,
			schema_version: "baishang-video-settings-manifest.v1",
			package_id: request.task.taskId,
			session_id: request.task.sessionId,
			task_id: request.task.taskId,
			version,
			redo_of_version: request.redoOfVersion ?? null,
			snapshot,
			request_sha256: requestSha256,
			artifacts,
			platforms,
			facts,
			...video ? { video } : {},
			...result.editing ? { editing: result.editing } : {}
		});
		return {
			receipt: {
				...linkage,
				schema_version: "baishang-video-settings-render.v1",
				session_id: request.task.sessionId,
				task_id: request.task.taskId,
				version,
				redo_of_version: request.redoOfVersion ?? null,
				snapshot,
				request_sha256: requestSha256,
				output_root: runRoot,
				artifacts,
				manifest_path: "manifest.json",
				manifest_sha256: sha(manifestBytes),
				facts,
				...result.editing ? { editing: clone(result.editing) } : {}
			},
			manifest: manifestBytes
		};
	}
	/** Keep the original upload grants alongside the Store epoch; never replace them after selection. */
	async captureCommitAuthority(id, sessionId, caller, signal, expectedRevision, expectedUploads, expectedDependencies) {
		const cwd = this.owned(id, sessionId, false).cwd;
		if (expectedRevision !== void 0 && (!Array.isArray(expectedUploads) || expectedUploads.length > 16 || !Array.isArray(expectedDependencies) || expectedDependencies.length > 128)) fail("SOURCE_AUTHORITY_REQUIRED");
		const uploads = /* @__PURE__ */ new Map();
		let sealed = expectedRevision !== void 0, failed = false, failure;
		const check = () => {
			if (failed) throw failure;
			try {
				id.check();
				signal.throwIfAborted();
				if (this.owned(id, sessionId, false).cwd !== cwd || caller && this.owned(id, caller.sessionId, false).cwd !== cwd) fail("TASK_WORKSPACE_CHANGED");
				for (const upload of uploads.values()) if (upload.check() !== void 0) fail("SOURCE_AUTHORITY_REQUIRED");
			} catch (error) {
				failed = true;
				failure = error;
				throw error;
			}
		};
		const capture = (uploadSession, receiptId, expected) => {
			check();
			const key = canonicalJson([uploadSession, receiptId]);
			if (uploads.has(key)) {
				if (expected !== void 0) fail("SOURCE_AUTHORITY_REQUIRED");
				return;
			}
			if (sealed && expected === void 0 || uploads.size >= 16 || !this.bindings.captureUploadAuthority) fail("SOURCE_AUTHORITY_REQUIRED");
			const captured = this.bindings.captureUploadAuthority(uploadSession, receiptId, expected);
			if (typeof captured !== "object" || Object.is(captured, null) || typeof captured.check !== "function" || !object(captured.binding) || captured.binding.sessionId !== uploadSession || captured.binding.receiptId !== receiptId) fail("SOURCE_AUTHORITY_REQUIRED");
			const binding = clone(captured.binding);
			if (expected !== void 0 && canonicalJson(binding) !== canonicalJson(expected)) fail("SOURCE_AUTHORITY_REQUIRED");
			uploads.set(key, {
				binding,
				check: captured.check.bind(captured)
			});
			check();
		};
		if (Array.isArray(expectedUploads)) for (const binding of expectedUploads) {
			if (!object(binding) || !safeText(binding.sessionId) || !safeText(binding.receiptId)) fail("SOURCE_AUTHORITY_REQUIRED");
			capture(binding.sessionId, binding.receiptId, binding);
		}
		const settings = await this.store.captureAuthority(id.ownerKey, check, expectedRevision, expectedRevision !== void 0 && Array.isArray(expectedDependencies) ? { expected: expectedDependencies } : {});
		const dependencyKeys = new Set(settings.dependencies.map((item) => item.key));
		const uploadBindings = () => [...uploads.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, upload]) => clone(upload.binding));
		const guard = Object.freeze({
			revision: settings.revision,
			get uploadBindings() {
				return uploadBindings();
			},
			get dependencies() {
				return settings.dependencies;
			},
			check: settings.check
		});
		return {
			id: {
				...id,
				check: guard.check,
				retainDependency: (key) => {
					if (sealed && !dependencyKeys.has(key)) fail("SOURCE_AUTHORITY_REQUIRED");
					settings.retainDependency(key);
					dependencyKeys.add(key);
				},
				retainUpload: (source) => {
					guard.check();
					if (source.scope !== "member-default-audio" && source.receiptId) capture(source.sessionId, source.receiptId);
					guard.check();
				}
			},
			guard,
			seal() {
				guard.check();
				sealed = true;
			}
		};
	}
	async recoverPublication(request, reservation, requestDigest, asr, id, caller, signal, trusted, extraCheck, expectedAuthorityRevision, expectedUploadBindings, expectedDependencies) {
		const check = async (verifyBytes = true) => {
			id.check();
			signal.throwIfAborted();
			if (trusted) await trusted.assertCurrent(verifyBytes);
			if (extraCheck) await extraCheck();
			id.check();
			signal.throwIfAborted();
		};
		await check();
		let receipt = reservation.receipt;
		if (!receipt) {
			if (expectedAuthorityRevision === void 0 || !Number.isSafeInteger(expectedAuthorityRevision) || expectedAuthorityRevision < 0) fail("SOURCE_AUTHORITY_REQUIRED");
			const authority = await this.captureCommitAuthority(id, request.task.sessionId, caller, signal, expectedAuthorityRevision, expectedUploadBindings, expectedDependencies);
			const commitAuthority = authority.guard;
			id = authority.id;
			if (trusted?.retainInputs) {
				await trusted.retainInputs(id);
				id.check();
			}
			if (!this.bindings.recoverArtifactPublication || !this.bindings.ingestExecution) fail("RENDER_COMMIT_UNKNOWN");
			const action = trusted?.workActionRequest;
			const reconcileCancellation = request.recoveryOnly === true && object(action) && (action.action === "repair" || action.action === "reviseSubtitle") && action.operationId === reservation.operationId && action.workId === reservation.workId && reservation.status === "PROCESSING";
			const recovered = await this.bindings.recoverArtifactPublication(reservation, {
				recoveryOnly: request.recoveryOnly === true,
				reconcileCancellation,
				task: request.task,
				cwd: this.owned(id, request.task.sessionId).cwd,
				requestDigest,
				captured: id.captured,
				signal,
				assertCurrent: () => check(false),
				prepare: async (input, result, confirmedWriter) => {
					await check();
					if (input.mode !== "final" || input.snapshot.ownerKey !== id.ownerKey || input.snapshot.workId !== reservation.workId || input.snapshot.operationId !== reservation.operationId || input.snapshot.reservationId !== reservation.reservationId || input.snapshot.sessionId !== request.task.sessionId || input.snapshot.taskId !== request.task.taskId || input.snapshot.version !== reservation.version) fail("INVALID_RESERVATION");
					const access = async (verifyBytes = true) => {
						await check(verifyBytes);
						await this.inputAccess(input, id, trusted ? void 0 : caller, true, verifyBytes);
						await check(verifyBytes);
					};
					return this.publicationReceipt(request, reservation, input, result, requestDigest, asr, confirmedWriter ? {
						...id,
						confirmedWriter
					} : id, caller, access, trusted);
				}
			});
			await check();
			if ("failureCode" in recovered) {
				if (!reconcileCancellation || !Object.is(recovered.failureCode, "RENDER_CANCELLED")) fail("RENDER_COMMIT_UNKNOWN");
				const payload = { code: recovered.failureCode };
				const eventId = styleSha256({
					operationId: reservation.operationId,
					kind: "failed",
					payload
				});
				await this.store.update(id.ownerKey, id.check, (current) => {
					const entry = current.tasks[taskKey(request.task)]?.versions.find((item) => item.version === reservation.version);
					if (!entry || entry.workId !== reservation.workId || entry.operationId !== reservation.operationId || entry.reservationId !== reservation.reservationId || entry.requestDigest !== requestDigest || entry.receipt || entry.status === "RENDERED") fail("EXECUTION_BINDING_CHANGED");
					entry.status = "FAILED";
				});
				await check(false);
				await this.bindings.ingestExecution({
					eventId,
					operationId: reservation.operationId,
					workId: reservation.workId,
					version: reservation.version,
					kind: "failed",
					at: (/* @__PURE__ */ new Date()).toISOString(),
					requestDigest,
					payload
				}, id.captured, signal, caller ?? { sessionId: request.task.sessionId });
				fail("RENDER_CANCELLED");
			}
			const payload = {
				receipt: boundedJson(recovered.receipt),
				artifactPublication: recovered.artifactPublication
			};
			const eventId = styleSha256({
				operationId: reservation.operationId,
				kind: "media_completed",
				payload
			});
			try {
				await this.bindings.ingestExecution({
					eventId,
					operationId: reservation.operationId,
					workId: reservation.workId,
					version: reservation.version,
					kind: "media_completed",
					at: (/* @__PURE__ */ new Date()).toISOString(),
					requestDigest,
					payload
				}, id.captured, signal, caller ?? { sessionId: request.task.sessionId }, commitAuthority);
				await check();
			} catch {
				fail("RENDER_COMMIT_UNKNOWN");
			}
			receipt = recovered.receipt;
		}
		const completed = receipt;
		await this.store.update(id.ownerKey, id.check, (current) => {
			const entry = current.tasks[taskKey(request.task)]?.versions.find((entry) => entry.version === reservation.version);
			if (!entry || entry.operationId !== reservation.operationId || entry.reservationId !== reservation.reservationId || entry.status === "FAILED") fail("TASK_VERSION_NOT_FOUND");
			entry.status = "RENDERED";
			entry.receipt = completed;
		});
		await check();
		return {
			action: "render",
			render: completed
		};
	}
	async renderInternal(request, id, caller, signal, trusted, retry, failureObservation, admission, renderController) {
		const ownerCheck = id.check;
		id = {
			...id,
			check: () => {
				ownerCheck();
				signal.throwIfAborted();
			}
		};
		checkTask(request.task);
		if (trusted) await trusted.assertCurrent();
		const session = this.owned(id, request.task.sessionId), caps = await this.bindings.capabilities();
		id.check();
		let clip = this.clip(trusted?.clip ?? request.clip);
		if (request.outputDirectory !== void 0) {
			if (!safeText(request.outputDirectory) || !isAbsolute(request.outputDirectory) || resolve(request.outputDirectory) !== request.outputDirectory) fail("OUTPUT_DIRECTORY_INVALID");
			let existing = request.outputDirectory;
			while (true) try {
				await lstat(existing);
				break;
			} catch (error) {
				if (!(error instanceof Error && "code" in error && error.code === "ENOENT") || dirname(existing) === existing) throw error;
				existing = dirname(existing);
			}
			const canonicalParent = await realpath(existing);
			if (!(await lstat(canonicalParent)).isDirectory()) fail("OUTPUT_DIRECTORY_INVALID");
			request = {
				...request,
				outputDirectory: resolve(canonicalParent, relative(existing, request.outputDirectory))
			};
			id.check();
			signal.throwIfAborted();
		}
		if (!Array.isArray(request.targets) || request.targets.length < 1 && !trusted?.reusedCovers || request.targets.length > 10) fail("INVALID_STYLE");
		request.targets.forEach(validateTarget);
		if (request.targets.filter((target) => target.kind === "subtitle").length > 1) fail("INVALID_STYLE");
		if (request.targets.some((target) => target.kind === "generation")) fail("GENERATION_INSPECT_ONLY");
		if (!this.bindings.reserveExecution || !this.bindings.ingestExecution) fail("EXECUTION_RESERVATION_UNAVAILABLE");
		if (!safeText(request.operationId)) fail("OPERATION_ID_REQUIRED");
		const operationId = request.operationId;
		if (request.dialogueReview !== void 0 && (!Object.is(request.dialogueReview, true) || !request.selectionGoal || !request.targets.some((t) => t.kind === "subtitle"))) fail("DIALOGUE_REVIEW_REQUIRED");
		if (request.selectionGoal !== void 0 && (!safeText(request.selectionGoal, 4096) || !request.selectionGoal.trim())) fail("INVALID_REQUEST");
		const requestedSource = Object.hasOwn(request, "source") ? request.source : void 0;
		const renderSource = requestedSource ?? (trusted?.source ? {
			path: trusted.source.path,
			sha256: trusted.source.sha256
		} : void 0);
		if (!renderSource || "sampleId" in renderSource || trusted?.sourceBinding && "sampleId" in trusted.sourceBinding) fail("SAMPLE_PREVIEW_ONLY");
		const { ownerEpoch: _requestOwnerEpoch, recoveryOnly, ...originalRenderRequest } = request;
		const renderRequestDigest = styleSha256({
			request: originalRenderRequest,
			workActionRequest: trusted?.workActionRequest ?? null
		});
		const previousExecution = await this.bindings.lookupExecution?.({
			task: request.task,
			operationId,
			renderRequestDigest
		}, id.captured, caller, signal);
		id.check();
		signal.throwIfAborted();
		if (previousExecution) {
			if (typeof previousExecution.assertCurrent !== "function") fail("EXECUTION_BINDING_CHANGED");
			const saved = previousExecution.snapshot;
			if (!object(saved)) fail("SNAPSHOT_MISMATCH");
			let asr;
			if (saved.asr != null) {
				if (!object(saved.asr)) fail("SNAPSHOT_MISMATCH");
				const { operationId, attemptId, status, semanticQC, emptyResult, warnings } = saved.asr;
				if (typeof operationId !== "string" || typeof attemptId !== "string" || status !== "TRANSCRIBED_NOT_QC" || semanticQC !== "UNVERIFIED" || emptyResult !== false || !Array.isArray(warnings)) fail("SNAPSHOT_MISMATCH");
				asr = {
					operationId,
					attemptId,
					status,
					semanticQC,
					emptyResult,
					warnings
				};
			}
			return this.recoverPublication(request, previousExecution.reservation, previousExecution.requestDigest, asr, id, caller, signal, trusted, previousExecution.assertCurrent.bind(previousExecution), previousExecution.inputAuthorityRevision, previousExecution.inputUploadBindings, previousExecution.inputAuthorityDependencies);
		}
		if (recoveryOnly) fail("EXECUTION_BINDING_UNAVAILABLE");
		const issuedState = await this.store.read(id.ownerKey, id.check);
		id.check();
		const issuedCwd = issuedState.tasks[taskKey(request.task)]?.issued?.cwd;
		const executionCwd = issuedCwd !== void 0 && issuedCwd !== session.cwd ? session.cwd : void 0;
		if (executionCwd !== void 0 && request.outputDirectory === void 0) request = {
			...request,
			outputDirectory: join(executionCwd, "media-output")
		};
		if (!trusted && !retry && this.bindings.asrPreparation) {
			const previous = await this.asrRecord({
				action: "read",
				task: request.task,
				operationId
			}, id, caller, signal);
			if (previous) {
				const { ownerEpoch: _owner, ...original } = request;
				if (request.selectionGoal && canonicalJson(original) === canonicalJson(previous.selection.request)) return {
					action: "selectionPrepared",
					selection: await this.preparedSelectionContext(previous, id, caller, signal, 0, renderController)
				};
				fail("ASR_PREPARATION_QUERY_REQUIRED");
			}
		}
		let sourceSelections;
		if (request.selectionSources) try {
			sourceSelections = await this.checkedSelectionSources(request, id, caller, signal);
		} catch (error) {
			if (error instanceof Rejected && error.code === "SELECTION_CROSSES_WORD" && this.selectionInputRejections instanceof WeakSet) this.selectionInputRejections.add(error);
			throw error;
		}
		let completedIngest;
		if (id.restoreCoverFrameAdmission) {
			const source = requestedSource;
			if (trusted || retry || request.continuation || request.writerContinuation || request.selectionPlan || request.selectionGoal || request.sourcePlan || !source || !("path" in source) || typeof source.frameSeconds !== "number" || !/^generation-postprocess-[a-f0-9]{64}-recovery-1$/.test(operationId) || !this.bindings.readCompletedGenerationIngest || !this.bindings.lookupExecution || !this.bindings.asrPreparation) fail("RENDER_CONTINUATION_CONFLICT");
			completedIngest = await this.bindings.readCompletedGenerationIngest(request, {
				captured: id.captured,
				...caller ? { caller } : {},
				signal,
				assertCurrent: id.check
			});
			if (!object(completedIngest) || !object(completedIngest.originalSource) || !Object.is(completedIngest.originalSource.kind, "video") || completedIngest.originalSource.path !== source.path || completedIngest.originalSource.sha256 !== source.sha256) fail("SOURCE_CHANGED");
			id.check();
			signal.throwIfAborted();
		} else if (!trusted && !retry && this.bindings.checkRenderAdmission) {
			await this.bindings.checkRenderAdmission(request, {
				captured: id.captured,
				...caller ? { caller } : {},
				signal,
				assertCurrent: id.check
			});
			id.check();
		}
		const preflightCover = !trusted && !retry && !!admission && !request.continuation && !id.restoreCoverFrameAdmission && !request.selectionGoal && request.targets.some((target) => target.kind === "cover") && !issuedState.tasks[taskKey(request.task)]?.renderOperations?.[operationId];
		if (!trusted && !retry && admission && !preflightCover) await this.claimRender(request, operationId, id, caller, admission);
		if (request.selectionPlan) {
			if (!retry) fail("SELECTION_PREPARATION_UNAVAILABLE");
			retry = await this.completeSelection(request, retry, id, caller, signal, renderController);
		}
		if (retry?.selectionPlan) clip = visualFullSourceProjection(retry.selection.request, retry.selection.selected, retry.selectionPlan)?.clip ?? clip;
		if (retry?.selectionPlan && retry.selection.selected.content.subtitleCues?.length) clip = void 0;
		const authority = await this.captureCommitAuthority(id, request.task.sessionId, caller, signal);
		const commitAuthority = authority.guard;
		id = authority.id;
		if (trusted?.retainInputs) {
			await trusted.retainInputs(id);
			id.check();
		}
		const migration = !!retry && operationId !== retry.operationId;
		const trustedTaskState = (state) => state.tasks[taskKey(request.task)] ??= {
			task: clone(request.task),
			overrides: {},
			versions: []
		};
		const selected = retry ? retry.selectionPlan ? materializeSelectionCover(retry, retry.selectionPlan) : clone(retry.selection.selected) : await this.store.update(id.ownerKey, id.check, async (current) => {
			const task = trusted ? trustedTaskState(current) : await this.task(current, id, request.task, caller);
			if (!this.bindings.reserveExecution && request.redoOfVersion !== void 0 && !task.versions.some((item) => item.version === request.redoOfVersion)) fail("TASK_VERSION_NOT_FOUND");
			const base = trusted ? {
				styles: trusted.styles,
				revision: trusted.defaultsRevision
			} : await this.taskStyles(task, id, caller, request.redoOfVersion, request.targets, memberDefaults(current), renderSource);
			let styles = clone(base.styles);
			if (trusted?.editing === null && request.targets.every((target) => target.kind === "cover")) delete styles.editing;
			if (!trusted && request.redoOfVersion === void 0) for (const [key, style] of Object.entries(task.overrides)) styles = setStyle(styles, targetFromKey(key), style);
			for (const ref of request.draftRefs ?? []) {
				const draft = this.draft(current, ref, caller, id);
				if (object(trusted?.workActionRequest) && (trusted.workActionRequest.musicOnly === true || trusted.workActionRequest.action === "reviseSubtitle")) {
					const baseline = styles.editing, edited = draft.style;
					if (draft.scope !== "task" || canonicalJson(draft.task) !== canonicalJson(request.task) || draft.target.kind !== "editing" || !baseline || canonicalJson({
						...edited,
						audio: {
							...edited.audio,
							music: baseline.audio.music
						}
					}) !== canonicalJson(baseline)) fail("MUSIC_DRAFT_MISMATCH");
				}
				if (caller?.tool && draft.target.kind === "cover" && canonicalJson(draft.style) !== canonicalJson(styles.covers[draft.target.platform]?.[draft.target.orientation])) fail("COVER_SETTINGS_UI_REQUIRED");
				if (trusted?.editing === null && request.targets.every((target) => target.kind === "cover") && (draft.scope !== "task" || canonicalJson(draft.task) !== canonicalJson(request.task) || draft.target.kind !== "cover" || !request.targets.some((target) => targetKey(target) === targetKey(draft.target)))) fail("INVALID_REQUEST");
				styles = setStyle(styles, draft.target, draft.style);
			}
			if (request.sourceCopy) {
				const editing = classicEditing();
				editing.pause = "preserve";
				const loudness = editing.audio.loudness ?? fail("INVALID_STYLE");
				loudness.enabled = false;
				styles = setStyle(styles, { kind: "editing" }, {
					...editing,
					outputEncoding: { codec: "source-copy" }
				});
			}
			for (const target of request.targets) if (target.kind === "editing" || target.kind === "subtitle" && target.ratio) styles = setStyle(styles, target, getStyle(styles, target));
			executionAudio(styles);
			validateStyles(styles);
			if (trusted || request.targets.some((target) => target.kind === "editing")) assertOriginalColor(styles, request.targets, trusted?.source.kind);
			const fonts = await this.fonts(styles, trusted?.reusedCovers ? [] : request.targets, caps);
			id.check();
			const source = trusted ? clone(trusted.source) : await this.source(current, renderSource, id, caps, caller, request.task.sessionId, (source) => {
				assertOriginalColor(styles, request.targets, source.kind);
			});
			if (caps.samples.some((sample) => sample.source.path === source.path && sample.source.sha256 === source.sha256)) fail("SAMPLE_PREVIEW_ONLY");
			const content = trusted ? clone(trusted.content) : await this.content(request.content, id, caller, renderSource, caps);
			const editing = trusted && trusted.editing !== void 0 ? trusted.editing ?? void 0 : await this.editing(current, styles, request.targets, id, trusted ? void 0 : caller, request.task.sessionId, source.kind);
			if (trusted) await trusted.assertCurrent();
			return {
				styles,
				fonts,
				source,
				content,
				...trusted?.composition ? { composition: clone(trusted.composition) } : {},
				...trusted?.ingest ? { ingest: clone(trusted.ingest) } : {},
				...editing ? { editing } : {},
				defaultsRevision: base.revision
			};
		});
		if (!trusted?.reusedCovers && (!request.selectionGoal || retry?.selectionPlan)) try {
			validateCoverIntent(selected.content, selected.source, selected.styles, request.targets);
		} catch (error) {
			if (preflightCover && error instanceof Rejected && this.selectionInputRejections instanceof WeakSet) this.selectionInputRejections.add(error);
			throw error;
		}
		if (preflightCover) await this.claimRender(request, operationId, id, caller, admission);
		let dialogueRevision;
		if (retry?.selectionPlan) {
			const visual = "basis" in retry.selectionPlan;
			if (!selected.editing || !selected.styles.editing || !visual && !retry.attempts.at(-1)?.hostAdopted) fail("SELECTION_PREPARATION_UNAVAILABLE");
			selected.fonts = await this.fonts(selected.styles, request.targets, caps);
			selected.editing.selection = {
				mode: visual ? "keep" : "keep-words",
				ranges: clone(visualFullSourceProjection(retry.selection.request, retry.selection.selected, retry.selectionPlan)?.ranges ?? retry.selectionPlan.ranges)
			};
			selected.styles.editing.selection = clone(selected.editing.selection);
			if (visual) {
				selected.editing.pause = "preserve";
				selected.styles.editing.pause = "preserve";
			}
			if (!visual && !selected.content.subtitleCues?.length) {
				const content = retry.attempts.at(-1)?.result?.content;
				if (!content) fail("SELECTION_PREPARATION_UNAVAILABLE");
				selected.content = {
					...selected.content,
					transcripts: clone(content.transcriptRefs),
					wav: clone(content.wav)
				};
			}
			if (retry.selectionPlan.dialogue) {
				const { transcripts, wav } = selected.content;
				if (!transcripts || !wav) fail("SELECTION_PREPARATION_UNAVAILABLE");
				const { words } = await this.readTranscriptWords(transcripts, wav, (path) => readFile(path, { flag: readFlags }), async () => {
					id.check();
					signal.throwIfAborted();
					return Promise.resolve();
				});
				const replacements = compileDialoguePlan(retry.selectionPlan.dialogue, {
					task: request.task,
					operationId,
					sourceSha256: selected.source.sha256,
					wavSha256: wav.sha256
				}, words, retry.selectionPlan.ranges);
				if (replacements.length) dialogueRevision = {
					originalMaster: {
						path: selected.source.path,
						sha256: selected.source.sha256
					},
					baseTranscriptRefs: clone(transcripts),
					replacements
				};
			}
		}
		if (request.selectionGoal && !retry?.selectionPlan) {
			if (selected.content.transcripts?.length || selected.content.wav || !selected.editing) fail("SELECTION_REQUIRES_UNPLANNED_ASR");
			delete selected.editing.selection;
			if (selected.styles.editing) delete selected.styles.editing.selection;
		}
		if (migration && retry) {
			const oldAsr = retry.selection.asrRuntime, currentAsr = this.bindings.asrRuntime;
			if (!(selected.ingest && !selected.composition && failureObservation?.result.code === "ASR_RESOURCE_CHANGED" && canonicalJson(retry.selection.runtime) === canonicalJson(this.bindings.runtime) && oldAsr.runtimeManifest.path === currentAsr?.runtimeManifest.path && oldAsr.runtimeManifest.sha256 !== currentAsr.runtimeManifest.sha256 && canonicalJson(oldAsr.worker) === canonicalJson(currentAsr.worker) && canonicalJson(oldAsr.producer) === canonicalJson(currentAsr.producer))) {
				selected.source = {
					...clone(selected.composition?.source ?? selected.ingest?.originalSource ?? selected.source),
					...selected.source.frameSeconds === void 0 ? {} : { frameSeconds: selected.source.frameSeconds }
				};
				delete selected.ingest;
				delete selected.composition;
			}
			executionAudio(selected.styles);
			if (selected.editing && !Object.hasOwn(selected.editing.audio, "loudness")) {
				if (!selected.styles.editing) fail("INVALID_STYLE");
				selected.editing.audio.loudness = clone(selected.styles.editing.audio.loudness ?? fail("INVALID_STYLE"));
			}
			validateStyles(selected.styles);
			selected.fonts = await this.fonts(selected.styles, request.targets, caps);
		}
		assertOriginalColor(selected.styles, request.targets, (selected.composition?.source ?? selected.ingest?.originalSource ?? selected.source).kind);
		let ingestAccessState;
		const checkIngestAccess = async () => {
			id.check();
			signal.throwIfAborted();
			if (sourceSelections) await sourceSelections.assertCurrent();
			const current = ingestAccessState ?? await this.store.read(id.ownerKey, id.check);
			for (const ref of request.draftRefs ?? []) this.draft(current, ref, caller, id);
			if (this.owned(id, request.task.sessionId, false).cwd !== session.cwd) fail("TASK_WORKSPACE_CHANGED");
			const original = selected.composition?.source ?? selected.ingest?.originalSource ?? selected.source;
			const binding = trusted?.sourceBinding ?? retry?.selection.sourceBinding ?? renderSource;
			if ("sourceId" in binding) {
				const stored = await this.authorizedSource(current, binding.sourceId, id, trusted ? void 0 : caller, session.id, false);
				if (stored.path !== original.path || stored.sha256 !== original.sha256 || stored.sessionId !== session.id) fail("SOURCE_NOT_AUTHORIZED");
			}
			for (const stage of retry?.selectionPlan ? [retry.selection.selected, selected] : [selected]) {
				const expected = clone(stage.editing ?? null);
				const expectedPreferences = this.editingPreferences(expected);
				if (canonicalJson((trusted?.editing === null ? void 0 : await this.editing(current, stage.styles, request.targets, id, trusted ? void 0 : caller, session.id, original.kind, false)) ?? null) !== canonicalJson(expectedPreferences) || canonicalJson(stage.editing ?? null) !== canonicalJson(expected)) fail("SOURCE_CHANGED");
			}
			if (trusted) await trusted.assertCurrent(false);
			id.check();
			signal.throwIfAborted();
			ingestAccessState ??= current;
		};
		const tickIngestAccess = async () => {
			signal.throwIfAborted();
			return Promise.resolve();
		};
		await checkIngestAccess();
		if (trusted) await trusted.assertCurrent();
		if (retry && !migration && selected.source.kind === "video" && !selected.ingest) fail("EDIT_INGEST_LEGACY_RETRY_UNSUPPORTED");
		if (request.writerContinuation && (selected.ingest || selected.composition || selected.source.kind !== "video" || !request.targets.some((target) => target.kind === "editing" || target.kind === "subtitle"))) fail("RENDER_WRITER_CONTINUATION_CONFLICT");
		if (admission?.phase === "CLAIMED") await this.settleRenderAdmission(request, operationId, id, admission, "EFFECTS_POSSIBLE");
		if (request.sourcePlan && !selected.composition) {
			if (retry && !migration || trusted || selected.source.kind !== "video") fail("EDIT_COMPOSITION_INVALID");
			const primarySource = {
				kind: "video",
				path: selected.source.path,
				sha256: selected.source.sha256
			};
			const primaryInfo = await this.bindings.inspectSource(primarySource, {
				signal,
				assertCurrent: checkIngestAccess,
				...request.sourceTracks ? { sourceTracks: request.sourceTracks } : {}
			});
			const primary = sourceSelections ? clone(sourceSelections.clips[0]?.ingest ?? fail("SELECTION_SOURCE_MISMATCH")) : await this.bindings.prepareIngest(primarySource, {
				signal,
				assertCurrent: checkIngestAccess,
				assertTick: tickIngestAccess,
				operationId: operationId + ":composition-primary",
				durationSeconds: primaryInfo?.durationSeconds ?? fail("EDIT_COMPOSITION_INVALID"),
				...request.sourceTracks ? { sourceTracks: request.sourceTracks } : {}
			});
			const clips = [];
			for (const clip of request.sourcePlan.clips) {
				const state = await this.store.read(id.ownerKey, id.check);
				const source = await this.source(state, clip.source, id, caps, caller, session.id);
				if (source.kind !== "video") fail("EDIT_COMPOSITION_INVALID");
				const pin = {
					kind: "video",
					path: source.path,
					sha256: source.sha256
				};
				const same = canonicalJson(pin) === canonicalJson(primarySource) && canonicalJson(clip.sourceTracks ?? null) === canonicalJson(request.sourceTracks ?? null);
				const info = same ? primaryInfo : await this.bindings.inspectSource(pin, {
					signal,
					assertCurrent: checkIngestAccess,
					...clip.sourceTracks ? { sourceTracks: clip.sourceTracks } : {}
				});
				const evidence = sourceSelections?.clips[clips.length];
				if (evidence && (evidence.source.path !== pin.path || evidence.source.sha256 !== pin.sha256)) fail("SELECTION_SOURCE_MISMATCH");
				const ingest = evidence ? clone(evidence.ingest) : same ? primary : await this.bindings.prepareIngest(pin, {
					signal,
					assertCurrent: checkIngestAccess,
					assertTick: tickIngestAccess,
					operationId: `${operationId}:composition-clip-${String(clips.length)}`,
					durationSeconds: info?.durationSeconds ?? fail("EDIT_COMPOSITION_INVALID"),
					...clip.sourceTracks ? { sourceTracks: clip.sourceTracks } : {}
				});
				clips.push({
					source: pin,
					ingest,
					startSeconds: clip.startSeconds,
					endSeconds: clip.endSeconds,
					...clip.atSeconds === void 0 ? {} : { atSeconds: clip.atSeconds }
				});
			}
			if (request.sourcePlan.mode === "concat" && canonicalJson(clips[0]?.source) !== canonicalJson(primarySource)) fail("EDIT_COMPOSITION_INVALID");
			selected.composition = await this.bindings.prepareComposition({
				mode: request.sourcePlan.mode,
				primary: {
					source: primarySource,
					ingest: primary
				},
				clips
			}, {
				signal,
				assertCurrent: checkIngestAccess,
				assertTick: tickIngestAccess,
				operationId
			});
			selected.source = {
				...clone(selected.composition.output),
				...selected.source.frameSeconds === void 0 ? {} : { frameSeconds: selected.source.frameSeconds }
			};
		}
		if (selected.composition) await this.bindings.verifyComposition(selected.composition, {
			signal,
			assertCurrent: checkIngestAccess,
			assertTick: tickIngestAccess
		});
		if (completedIngest) {
			if (selected.composition || selected.ingest || selected.source.kind !== "video" || completedIngest.originalSource.path !== selected.source.path || completedIngest.originalSource.sha256 !== selected.source.sha256 || !request.targets.some((target) => target.kind === "subtitle" || target.kind === "editing")) fail("SOURCE_CHANGED");
			selected.ingest = completedIngest;
		}
		const sourceInspection = selected.ingest ? void 0 : await this.bindings.inspectSource(selected.source, {
			signal,
			assertCurrent: checkIngestAccess,
			...!selected.composition && request.sourceTracks ? { sourceTracks: request.sourceTracks } : {}
		});
		if (selected.source.kind === "video" && request.targets.some((target) => target.kind === "editing" || target.kind === "subtitle")) {
			if (selected.ingest) {
				const producer = trusted ? await this.ingestVerificationContext(selected.ingest, request.task, trusted.asr?.operationId ?? operationId, id, caller, signal, trusted.historicalProducer) : void 0;
				await this.bindings.verifyIngest(selected.ingest, {
					signal,
					assertTick: tickIngestAccess,
					...producer?.historicalProducer ? { historicalProducer: producer.historicalProducer } : retry && !migration ? { historicalProducer: {
						rendererIdentity: retry.selection.rendererIdentity,
						runtime: retry.selection.runtime
					} } : {},
					assertCurrent: async () => {
						await producer?.assertCurrent();
						await checkIngestAccess();
						await producer?.assertCurrent();
					}
				});
				await producer?.assertCurrent();
			} else selected.ingest = await this.bindings.prepareIngest({
				kind: "video",
				path: selected.source.path,
				sha256: selected.source.sha256
			}, {
				signal,
				assertCurrent: checkIngestAccess,
				assertTick: tickIngestAccess,
				durationSeconds: sourceInspection?.durationSeconds ?? fail("EDIT_INGEST_CONTRACT_INVALID"),
				operationId: selected.composition ? operationId + ":composition-output" : operationId,
				...request.writerContinuation ? {
					renderRequest: clone(request),
					captured: id.captured,
					...caller ? { caller } : {}
				} : {},
				...!selected.composition && request.sourceTracks ? { sourceTracks: request.sourceTracks } : {}
			});
			selected.source = {
				...clone(selected.ingest.workingSource),
				...selected.source.frameSeconds === void 0 ? {} : { frameSeconds: selected.source.frameSeconds }
			};
			if (selected.composition && (selected.ingest.clock.frameCount !== selected.composition.plan.frameCount || Math.abs(selected.ingest.clock.durationSeconds - selected.composition.plan.durationSeconds) > .001)) fail("EDIT_COMPOSITION_CLOCK_MISMATCH");
		}
		await checkIngestAccess();
		if (trusted) await trusted.assertCurrent();
		let asr = trusted?.asr ?? (retry?.selectionPlan && !("basis" in retry.selectionPlan) ? retry.attempts.at(-1)?.evidence : void 0), inherited;
		const asrHistoryInputs = () => ({
			source: selected.source,
			content: selected.content,
			...selected.composition ? { composition: selected.composition } : {},
			...selected.ingest ? { ingest: selected.ingest } : {}
		});
		if (!trusted && !retry && request.redoOfVersion !== void 0 && this.bindings.taskHistory) {
			const history = await this.bindings.taskHistory(request.task, id.captured, caller, request.redoOfVersion, signal, asrHistoryInputs());
			id.check();
			signal.throwIfAborted();
			const original = history.frozen?.asr;
			if (original && history.frozen?.version === request.redoOfVersion && canonicalJson([
				selected.source,
				selected.content.transcripts ?? null,
				selected.content.wav ?? null,
				selected.ingest ?? null,
				selected.composition ?? null
			]) === canonicalJson([
				original.source,
				original.content.transcripts ?? null,
				original.content.wav ?? null,
				original.ingest ?? null,
				original.composition ?? null
			])) {
				inherited = clone(original);
				asr = clone(original.evidence);
			}
		}
		const assertInheritance = async () => {
			if (!inherited || !this.bindings.taskHistory) return;
			const current = await this.bindings.taskHistory(request.task, id.captured, caller, request.redoOfVersion, signal, asrHistoryInputs());
			id.check();
			signal.throwIfAborted();
			if (current.frozen?.version !== request.redoOfVersion || canonicalJson(current.frozen?.asr ?? null) !== canonicalJson(inherited)) fail("ASR_EVIDENCE_CONFLICT");
		};
		const needsPauseAsr = !!(selected.content.subtitleCues?.length && selected.editing && selected.editing.pause !== "preserve");
		let pauseAsr = needsPauseAsr ? trusted?.pauseAsr ?? inherited?.pauseAsr : void 0;
		if (needsPauseAsr && retry?.selectionPlan) {
			const result = retry.attempts.at(-1)?.result?.content;
			if (!result?.transcriptRefs.length || !object(result.wav)) fail("ASR_RESULT_BINDING_MISMATCH");
			pauseAsr = {
				transcripts: clone(result.transcriptRefs),
				wav: clone(result.wav)
			};
		}
		if ((!trusted || needsPauseAsr && !pauseAsr) && !retry?.selectionPlan && selected.source.kind === "video" && (request.selectionGoal || request.targets.some((target) => target.kind === "subtitle") || selected.editing && selected.editing.pause !== "preserve") && !selected.content.transcripts?.length && !selected.content.wav && (request.selectionGoal || !selected.content.subtitleCues?.length || needsPauseAsr && !pauseAsr)) {
			if (!this.bindings.asrRuntime) fail("INSTALLED_ASR_DEPENDENCY_UNBOUND");
			const { ownerEpoch: _ownerEpoch, ...originalRequest } = request;
			const selection = retry && !migration ? retry.selection : {
				request: clone(originalRequest),
				selected: clone(selected),
				sourceBinding: retry?.selection.sourceBinding ?? ("sourceId" in renderSource ? { sourceId: renderSource.sourceId } : { sessionId: request.task.sessionId }),
				cwd: session.cwd,
				rendererIdentity: clone(caps.rendererIdentity),
				runtime: clone(this.bindings.runtime),
				asrRuntime: clone(this.bindings.asrRuntime)
			};
			if (canonicalJson(selection.rendererIdentity) !== canonicalJson(caps.rendererIdentity)) fail("RENDERER_CHANGED");
			const prepared = await this.prepareRenderAsr(request, operationId, selection, id, caller, signal, retry, failureObservation);
			if (request.selectionGoal) {
				const record = await this.asrRecord({
					action: "read",
					task: request.task,
					operationId
				}, id, caller, signal);
				if (!record) fail("SELECTION_PREPARATION_UNAVAILABLE");
				const { context } = await this.selectionEvidence(record, id, caller, signal);
				return {
					action: "selectionPrepared",
					selection: context
				};
			}
			if (needsPauseAsr) pauseAsr = {
				transcripts: prepared.content.transcripts,
				wav: prepared.content.wav
			};
			else selected.content = prepared.content;
			asr = prepared.review;
		}
		if (inherited?.sourceBinding && "sourceId" in inherited.sourceBinding) {
			const current = await this.store.read(id.ownerKey, id.check);
			const original = selected.composition?.source ?? selected.ingest?.originalSource ?? selected.source;
			const source = await this.authorizedSource(current, inherited.sourceBinding.sourceId, id, caller, session.id, false);
			if (source.path !== original.path || source.sha256 !== original.sha256 || source.kind !== original.kind) fail("SOURCE_CHANGED");
		}
		if (retry && selected.editing && !Object.hasOwn(selected.editing.audio, "loudness")) {
			if (!selected.ingest || !selected.styles.editing || Object.hasOwn(selected.styles.editing.audio, "loudness")) fail("TASK_BASELINE_MIGRATION_REQUIRED");
			executionAudio(selected.styles);
			selected.editing.audio.loudness = clone(selected.styles.editing.audio.loudness ?? fail("INVALID_STYLE"));
			await checkIngestAccess();
		}
		if (!trusted && (!retry || request.selectionPlan && canonicalJson(retry.selection.rendererIdentity) === canonicalJson(caps.rendererIdentity))) await this.resolveDefaultFontFallback(request, selected, caps, id, signal);
		const dialoguePlan = projectDialoguePlan(retry?.selectionPlan?.dialogue ? retry.selectionPlan : trusted?.dialoguePlan);
		if (dialoguePlan && canonicalJson(selected.editing?.selection) !== canonicalJson({
			mode: "keep-words",
			ranges: dialoguePlan.ranges
		})) fail("DIALOGUE_SELECTION_CHANGED");
		const readDisplay = this.bindings.readTaskDisplayInputs;
		const activeSubtitleRevision = dialogueRevision ?? trusted?.subtitleRevision;
		if (typeof readDisplay !== "function") fail("DISPLAY_INPUT_READER_UNAVAILABLE");
		const displayProducer = selected.ingest ? await this.ingestVerificationContext(selected.ingest, request.task, trusted?.asr?.operationId ?? operationId, id, caller, signal, trusted?.historicalProducer) : void 0;
		const displayProof = !trusted?.reusedCovers ? await readDisplay.call(this.bindings, {
			mode: "final",
			targets: clone(request.targets),
			task: request.task,
			operationId,
			source: clone(selected.source),
			content: clone(selected.content),
			...dialoguePlan?.dialogue ? { sentenceEnds: dialoguePlan.dialogue.sentences.map((sentence) => sentence.lastWordIndex) } : {},
			...selected.ingest ? { ingest: clone(selected.ingest) } : {},
			...activeSubtitleRevision ? { subtitleRevision: clone(activeSubtitleRevision) } : {}
		}, id.captured, {
			signal,
			...displayProducer,
			assertCurrent: async () => {
				id.check();
				await checkIngestAccess();
				await displayProducer?.assertCurrent();
				id.check();
			}
		}) : null;
		id.check();
		if (displayProof) selected.content = clone(displayProof.content);
		const subtitleDisplay = displayProof?.subtitleDisplay === void 0 ? void 0 : clone(displayProof.subtitleDisplay);
		if (trusted?.cueEdits?.length && subtitleDisplay?.basis !== "TRANSCRIPT_WORDS") fail("SUBTITLE_CUE_TIMELINE_INVALID");
		let displayRenderInput;
		const displayContent = canonicalJson(selected.content), displayPayload = canonicalJson(subtitleDisplay ?? null);
		const checkDisplay = () => {
			id.check();
			signal.throwIfAborted();
			if (this.bindings.readTaskDisplayInputs !== readDisplay || canonicalJson(selected.content) !== displayContent || canonicalJson(subtitleDisplay ?? null) !== displayPayload) fail("DISPLAY_INPUT_SOURCE_CHANGED");
			if (displayRenderInput && (canonicalJson(displayRenderInput.content) !== displayContent || canonicalJson(displayRenderInput.subtitleDisplay ?? null) !== displayPayload)) fail("DISPLAY_INPUT_SOURCE_CHANGED");
			displayProof?.check();
		};
		const assertDisplay = async () => {
			checkDisplay();
			await displayProof?.assertCurrent();
			checkDisplay();
		};
		await assertDisplay();
		if (!trusted?.reusedCovers) validateCoverIntent(selected.content, selected.source, selected.styles, request.targets);
		authority.seal();
		const coverInputs = {
			...trusted?.coverSource ? { coverSource: trusted.coverSource } : {},
			...trusted?.reusedCovers ? { reusedCovers: trusted.reusedCovers } : {}
		};
		const originalSourceBinding = trusted?.sourceBinding ?? inherited?.sourceBinding;
		const intent = {
			...coverInputs,
			...trusted?.cueEdits?.length ? { cueEdits: clone(trusted.cueEdits) } : {},
			...trusted?.subtitleCoverPins ? { subtitleCoverPins: trusted.subtitleCoverPins } : {},
			...selected.composition ? { composition: selected.composition } : {},
			...selected.ingest ? { ingest: selected.ingest } : sourceInspection ? { sourceInspection } : {},
			task: request.task,
			targets: request.targets,
			draftRefs: request.draftRefs ?? [],
			redoOfVersion: request.redoOfVersion ?? null,
			...request.lockedDialogue ? { lockedDialogue: request.lockedDialogue } : {},
			...pauseAsr ? { pauseAsr } : {},
			...request.outputDirectory === void 0 ? {} : { outputDirectory: request.outputDirectory },
			styles: selected.styles,
			source: selected.source,
			content: selected.content,
			editing: selected.editing ?? null,
			...clip ? { clip } : {},
			fonts: selected.fonts,
			rendererIdentity: caps.rendererIdentity,
			runtime: this.bindings.runtime,
			subtitleRevision: activeSubtitleRevision ?? null,
			...dialoguePlan ? { dialoguePlan } : {},
			...subtitleDisplay === void 0 ? {} : { subtitleDisplay },
			...asr ? { asr } : {},
			...originalSourceBinding ? { sourceBinding: originalSourceBinding } : {}
		};
		const requestDigest = styleSha256(intent);
		let reservation, outputRoot, version = 0;
		const frozenDirectory = intent.outputDirectory ?? join(session.cwd, "media-output");
		let mediaCommitted = false, mediaCommitAttempted = false, publicationAttempted = false, rendering = false;
		let terminalError;
		let renderInput, renderAccess;
		const ingest = async (kind, payload, settleStop = false) => {
			if (!reservation || !this.bindings.ingestExecution) return;
			const check = settleStop ? ownerCheck : id.check;
			check();
			const eventId = styleSha256({
				operationId: reservation.operationId,
				kind,
				payload
			});
			await this.bindings.ingestExecution({
				eventId,
				operationId: reservation.operationId,
				workId: reservation.workId,
				version: reservation.version,
				kind,
				at: (/* @__PURE__ */ new Date()).toISOString(),
				requestDigest,
				payload
			}, id.captured, settleStop ? void 0 : signal, caller ?? { sessionId: request.task.sessionId }, kind === "media_completed" ? commitAuthority : void 0);
			check();
		};
		try {
			signal.throwIfAborted();
			if (trusted) await trusted.assertCurrent();
			await assertInheritance();
			await assertDisplay();
			reservation = await this.bindings.reserveExecution({
				task: request.task,
				operationId,
				kind: request.redoOfVersion === void 0 ? "make" : "repair",
				...request.redoOfVersion === void 0 ? {} : { baseVersion: request.redoOfVersion },
				title: selected.content.title || request.task.taskId,
				requestDigest,
				identities: {
					...selected.fontFallbacks ? { fontFallbacks: clone(selected.fontFallbacks) } : {},
					...executionCwd === void 0 ? {} : { executionCwd },
					rendererIdentity: copyJson(caps.rendererIdentity),
					renderRequestDigest,
					inputAuthorityRevision: commitAuthority.revision,
					inputUploadBindings: commitAuthority.uploadBindings,
					inputAuthorityDependencies: commitAuthority.dependencies,
					...trusted?.workActionRequest === void 0 ? {} : { workActionRequest: clone(trusted.workActionRequest) }
				},
				snapshot: copyJson(intent)
			}, id.captured, caller, signal, trusted?.authoredCueRevision);
			id.check();
			checkDisplay();
			if (trusted) await trusted.assertCurrent();
			await assertInheritance();
			if (reservation.replayed) {
				const previous = await this.bindings.lookupExecution?.({
					task: request.task,
					operationId,
					renderRequestDigest
				}, id.captured, caller, signal);
				if (!previous || typeof previous.assertCurrent !== "function" || previous.requestDigest !== requestDigest || previous.reservation.workId !== reservation.workId || previous.reservation.version !== reservation.version || previous.reservation.operationId !== reservation.operationId || previous.reservation.reservationId !== reservation.reservationId) fail("EXECUTION_BINDING_CHANGED");
				const check = async () => {
					await assertInheritance();
					await previous.assertCurrent();
				};
				return await this.recoverPublication(request, previous.reservation, requestDigest, asr, id, caller, signal, trusted, check, previous.inputAuthorityRevision, previous.inputUploadBindings, previous.inputAuthorityDependencies);
			}
			version = reservation.version;
			if (!Number.isSafeInteger(version) || version < 1 || reservation.operationId !== operationId) fail("INVALID_RESERVATION");
			await ingest("started", {});
			id.check();
			signal.throwIfAborted();
			if (this.owned(id, request.task.sessionId).cwd !== session.cwd) fail("TASK_NOT_OWNED");
			outputRoot = await this.bindings.allocateRun(session.cwd, request.outputDirectory);
			id.check();
			const runRoot = outputRoot;
			const boundReservation = reservation;
			if (typeof runRoot !== "string" || !isAbsolute(runRoot) || resolve(runRoot) !== runRoot || runRoot === frozenDirectory || dirname(runRoot) !== frozenDirectory) fail("OUTPUT_DIRECTORY_INVALID");
			const input = await this.store.update(id.ownerKey, id.check, async (current) => {
				const task = trusted ? trustedTaskState(current) : await this.task(current, id, request.task, caller);
				if (trusted) await trusted.assertCurrent();
				for (const ref of request.draftRefs ?? []) this.draft(current, ref, caller, id);
				if (!reservation) version = (task.versions.at(-1)?.version ?? 0) + 1;
				if (task.versions.some((entry) => entry.version === version)) fail("EXECUTION_ALREADY_RESERVED");
				const linkage = reservation ? {
					workId: reservation.workId,
					displayId: reservation.displayId,
					operationId: reservation.operationId,
					reservationId: reservation.reservationId
				} : {};
				const sourceBinding = originalSourceBinding ?? retry?.selection.sourceBinding ?? ("sourceId" in renderSource ? { sourceId: renderSource.sourceId } : { sessionId: caller?.sessionId ?? fail("SOURCE_NOT_AUTHORIZED") });
				const snapshot = {
					...trusted?.cueEdits?.length ? { cueEdits: clone(trusted.cueEdits) } : {},
					...dialoguePlan ? { dialoguePlan: clone(dialoguePlan) } : {},
					...selected.composition ? { composition: clone(selected.composition) } : {},
					...selected.ingest ? { ingest: clone(selected.ingest) } : sourceInspection ? { sourceInspection } : {},
					...linkage,
					sourceBinding,
					...request.outputDirectory === void 0 ? {} : { outputDirectory: request.outputDirectory },
					id: randomUUID(),
					sha256: "",
					ownerKey: id.ownerKey,
					sessionId: request.task.sessionId,
					taskId: request.task.taskId,
					version,
					defaultsRevision: selected.defaultsRevision,
					draftRefs: clone(request.draftRefs ?? []),
					styles: selected.styles,
					targets: clone(request.targets),
					fonts: selected.fonts,
					rendererIdentity: caps.rendererIdentity
				};
				const { sha256: _sha256, ...unsigned } = snapshot;
				snapshot.sha256 = styleSha256(unsigned);
				const renderRevision = dialogueRevision ?? trusted?.subtitleRevision;
				const input = {
					...coverInputs,
					schemaVersion: 1,
					mode: "final",
					snapshot,
					source: selected.source,
					content: selected.content,
					...subtitleDisplay === void 0 ? {} : { subtitleDisplay: clone(subtitleDisplay) },
					outputRoot: runRoot,
					runtime: clone(this.bindings.runtime),
					...clip ? { clip } : {},
					...selected.editing ? { editing: selected.editing } : {},
					...renderRevision ? { subtitleRevision: clone(renderRevision) } : {}
				};
				if (request.lockedDialogue) input.lockedDialogue = clone(request.lockedDialogue);
				if (pauseAsr) input.pauseAsr = clone(pauseAsr);
				renderInput = input;
				displayRenderInput = input;
				checkDisplay();
				await this.store.writeSnapshot(id.ownerKey, id.check, snapshot.id, snapshot);
				await writeFile(join(runRoot, "snapshot.json"), canonicalJson(snapshot), {
					flag: "wx",
					mode: 384
				});
				return input;
			});
			let requestSha256;
			await this.bindings.prepareExecution(input, { signal });
			id.check();
			signal.throwIfAborted();
			const checkAccess = trusted || inherited ? async (verifyBytes = true) => {
				if (trusted) await trusted.assertCurrent(verifyBytes);
				await assertInheritance();
				if (!input.subtitleRevision || input.editing) await this.inputAccess(input, id, trusted ? void 0 : caller, true, verifyBytes);
				if (caller) {
					const current = await this.store.readAuthority(id.ownerKey, id.check);
					for (const ref of input.snapshot.draftRefs) if (!current.draftGrants?.[caller.sessionId]?.includes(ref.draftId)) fail("DRAFT_NOT_OWNED");
				}
				if (trusted) await trusted.assertCurrent(verifyBytes);
				await assertInheritance();
			} : void 0;
			renderInput = input;
			renderAccess = checkAccess;
			signal.throwIfAborted();
			rendering = true;
			let writerResultObserved = false;
			const onWriterResult = () => {
				if (writerResultObserved) return;
				id.check();
				signal.throwIfAborted();
				writerResultObserved = true;
				if (renderProgress.hasSubscribers) renderProgress.publish({
					task: request.task,
					epoch: id.ownerEpoch,
					operation: operationId,
					phase: "VERIFYING_OUTPUT"
				});
			};
			const result = await this.bindings.render(input, {
				signal,
				requestDigest,
				onWriterResult,
				assertCurrent: async () => {
					checkDisplay();
					if (checkAccess) await checkAccess(false);
					else await this.inputAccess(input, id, caller, true, false);
					checkDisplay();
				},
				beforeFreeze: async () => {
					await assertDisplay();
					await this.verifyInput(input, id, caller, checkAccess, signal, trusted?.asr?.operationId, trusted?.historicalProducer);
					await assertDisplay();
				},
				freeze: async () => {
					await assertDisplay();
					if (requestSha256 !== void 0) fail("EXECUTION_ALREADY_RESERVED");
					id.check();
					signal.throwIfAborted();
					const digest = this.bindings.requestSha256(input);
					requestSha256 = digest;
					await this.store.update(id.ownerKey, id.check, async (current) => {
						const task = current.tasks[taskKey(request.task)];
						if (!task) fail("TASK_NOT_OWNED");
						await this.task(current, id, request.task, caller);
						if (this.owned(id, request.task.sessionId).cwd !== session.cwd) fail("TASK_NOT_OWNED");
						for (const ref of request.draftRefs ?? []) this.draft(current, ref, caller, id);
						if (task.versions.some((entry) => entry.version === version)) fail("EXECUTION_ALREADY_RESERVED");
						await writeFile(join(runRoot, "host-request.json"), canonicalJson(input), {
							flag: "wx",
							mode: 384
						});
						id.check();
						signal.throwIfAborted();
						const linkage = {
							workId: boundReservation.workId,
							displayId: boundReservation.displayId,
							operationId: boundReservation.operationId,
							reservationId: boundReservation.reservationId
						};
						task.versions.push({
							...linkage,
							requestDigest,
							inputAuthorityRevision: commitAuthority.revision,
							inputUploadBindings: commitAuthority.uploadBindings,
							inputAuthorityDependencies: commitAuthority.dependencies,
							version,
							snapshotId: input.snapshot.id,
							snapshotSha256: input.snapshot.sha256,
							requestSha256: digest,
							outputRoot: runRoot,
							status: "FROZEN"
						});
						task.versions.sort((a, b) => a.version - b.version);
					});
					id.check();
					signal.throwIfAborted();
					if (renderProgress.hasSubscribers) renderProgress.publish({
						task: request.task,
						epoch: id.ownerEpoch,
						operation: operationId,
						phase: "RENDERING"
					});
				}
			});
			publicationAttempted = true;
			rendering = false;
			id.check();
			signal.throwIfAborted();
			if (requestSha256 === void 0) fail("INVALID_RENDER_EXECUTION");
			onWriterResult();
			const { receipt, manifest: manifestBytes } = await this.publicationReceipt(request, reservation, input, result, requestDigest, asr, id, caller, checkAccess, trusted);
			if (checkAccess) await checkAccess();
			else await this.inputAccess(input, id, caller);
			if (!this.bindings.finalizeArtifactPublication) fail("ARTIFACT_PUBLICATION_REQUIRED");
			const artifactPublication = await this.bindings.finalizeArtifactPublication(input, {
				receipt,
				manifest: manifestBytes,
				signal,
				assertCurrent: async () => {
					id.check();
					signal.throwIfAborted();
					if (checkAccess) await checkAccess();
					else await this.inputAccess(input, id, caller);
				}
			});
			const completedPayload = {
				receipt: boundedJson(receipt),
				artifactPublication
			};
			mediaCommitAttempted = true;
			await ingest("media_completed", completedPayload);
			mediaCommitted = true;
			await this.store.update(id.ownerKey, id.check, (current) => {
				const entry = current.tasks[taskKey(request.task)]?.versions.find((entry) => entry.version === version);
				if (!entry) fail("TASK_VERSION_NOT_FOUND");
				entry.status = "RENDERED";
				entry.receipt = receipt;
			});
			return {
				action: "render",
				render: receipt
			};
		} catch (error) {
			terminalError = error;
			const publicFailure = safeError(error);
			if (!mediaCommitAttempted && publicFailure.code !== "RENDER_COMMIT_UNKNOWN" && (publicFailure.code === "RENDER_CANCELLED" || signal.aborted && error === signal.reason) && version && reservation && !reservation.replayed) {
				ownerCheck();
				const stoppedReservation = reservation;
				const payload = { code: "RENDER_CANCELLED" };
				if (renderInput && this.bindings.retainStoppedRender) try {
					const evidence = await this.bindings.retainStoppedRender(renderInput, id.captured);
					const mediaFailure = await this.mediaFailure(evidence, renderInput, {
						...id,
						check: ownerCheck
					}, caller, void 0, trusted?.asr?.operationId, trusted?.historicalProducer);
					if (object(mediaFailure)) payload.mediaFailure = boundedJson(mediaFailure);
				} catch {
					ownerCheck();
				}
				await ingest("failed", payload, true);
				await this.store.update(id.ownerKey, ownerCheck, (current) => {
					const entry = current.tasks[taskKey(request.task)]?.versions.find((item) => item.version === version);
					if (entry?.operationId === stoppedReservation.operationId && entry.reservationId === stoppedReservation.reservationId && entry.status !== "RENDERED") entry.status = "FAILED";
				});
				fail("RENDER_CANCELLED");
			}
			if (!mediaCommitted && (mediaCommitAttempted || publicationAttempted || error instanceof Error && error.message === "RENDER_COMMIT_UNKNOWN")) fail("RENDER_COMMIT_UNKNOWN");
			if (!reservation?.replayed && !mediaCommitted) {
				if (version) await this.store.update(id.ownerKey, id.check, (current) => {
					const entry = current.tasks[taskKey(request.task)]?.versions.find((entry) => entry.version === version);
					if (entry) entry.status = "FAILED";
				}).catch(() => {});
				const details = rendering ? durationFailure(error, selected.editing) : void 0;
				let payload = details ? {
					code: "DURATION_UNACHIEVABLE",
					details: { ...details },
					adviceCode: "REVIEW_DURATION_RANGE"
				} : { code: "RENDER_FAILED" };
				if (rendering && renderInput) try {
					const mediaFailure = await this.mediaFailure(error, renderInput, id, caller, renderAccess, trusted?.asr?.operationId, trusted?.historicalProducer);
					if (object(mediaFailure) && object(mediaFailure.failure) && typeof mediaFailure.failure.code === "string") {
						payload = {
							...payload,
							code: mediaFailure.failure.code,
							mediaFailure: boundedJson(mediaFailure)
						};
						boundedJson(payload);
					}
				} catch (_invalidEvidence) {
					payload = details ? {
						code: "DURATION_UNACHIEVABLE",
						details: { ...details },
						adviceCode: "REVIEW_DURATION_RANGE"
					} : { code: "RENDER_FAILED" };
				}
				if (["EDIT_DISK_SPACE_LOW", "RENDER_TIMEOUT"].includes(publicFailure.code) && publicFailure.details && (!payload.mediaFailure || payload.code === publicFailure.code)) payload = {
					...payload,
					code: publicFailure.code,
					details: { ...publicFailure.details }
				};
				await ingest("failed", payload).catch(() => {});
			}
			throw error;
		} finally {
			if (renderInput) this.bindings.releaseExecution(renderInput);
			if (outputRoot) try {
				await this.bindings.finishRun(session.cwd, outputRoot);
			} catch (cleanupError) {
				if (terminalError instanceof Error) Object.assign(terminalError, { cleanupFailure: cleanupError instanceof Error ? cleanupError.message : "CLEANUP_FAILED" });
				else if (terminalError === void 0) throw cleanupError;
			}
		}
	}
};
//#endregion
//#region lib/types/index.js
var __runInitializers = function(thisArg, initializers, value) {
	var useValue = arguments.length > 2;
	for (var i = 0; i < initializers.length; i++) value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
	return useValue ? value : void 0;
};
var __esDecorate = function(ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
	function accept(f) {
		if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected");
		return f;
	}
	var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
	var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
	var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
	var _, done = false;
	for (var i = decorators.length - 1; i >= 0; i--) {
		var context = {};
		for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
		for (var p in contextIn.access) context.access[p] = contextIn.access[p];
		context.addInitializer = function(f) {
			if (done) throw new TypeError("Cannot add initializers after decoration has completed");
			extraInitializers.push(accept(f || null));
		};
		var result = (0, decorators[i])(kind === "accessor" ? {
			get: descriptor.get,
			set: descriptor.set
		} : descriptor[key], context);
		if (kind === "accessor") {
			if (result === void 0) continue;
			if (result === null || typeof result !== "object") throw new TypeError("Object expected");
			if (_ = accept(result.get)) descriptor.get = _;
			if (_ = accept(result.set)) descriptor.set = _;
			if (_ = accept(result.init)) initializers.unshift(_);
		} else if (_ = accept(result)) if (kind === "field") initializers.unshift(_);
		else descriptor[key] = _;
	}
	if (target) Object.defineProperty(target, contextIn.name, descriptor);
	done = true;
};
/** A single member-bound implementation backs settings UI and existing conversations. */
let VideoSettingsService = (() => {
	let _classSuper = TypertRemoteService;
	let _instanceExtraInitializers = [];
	let _call_decorators;
	let _readRunReport_decorators;
	let _stopRunReport_decorators;
	let _regenerateRunReport_decorators;
	let _readRunReportAccount_decorators;
	let _works_decorators;
	return class VideoSettingsService extends _classSuper {
		static {
			const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
			_call_decorators = [Remote];
			_readRunReport_decorators = [Remote];
			_stopRunReport_decorators = [Remote];
			_regenerateRunReport_decorators = [Remote];
			_readRunReportAccount_decorators = [Remote];
			_works_decorators = [Remote];
			__esDecorate(this, null, _call_decorators, {
				kind: "method",
				name: "call",
				static: false,
				private: false,
				access: {
					has: (obj) => "call" in obj,
					get: (obj) => obj.call
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _readRunReport_decorators, {
				kind: "method",
				name: "readRunReport",
				static: false,
				private: false,
				access: {
					has: (obj) => "readRunReport" in obj,
					get: (obj) => obj.readRunReport
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _stopRunReport_decorators, {
				kind: "method",
				name: "stopRunReport",
				static: false,
				private: false,
				access: {
					has: (obj) => "stopRunReport" in obj,
					get: (obj) => obj.stopRunReport
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _regenerateRunReport_decorators, {
				kind: "method",
				name: "regenerateRunReport",
				static: false,
				private: false,
				access: {
					has: (obj) => "regenerateRunReport" in obj,
					get: (obj) => obj.regenerateRunReport
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _readRunReportAccount_decorators, {
				kind: "method",
				name: "readRunReportAccount",
				static: false,
				private: false,
				access: {
					has: (obj) => "readRunReportAccount" in obj,
					get: (obj) => obj.readRunReportAccount
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _works_decorators, {
				kind: "method",
				name: "works",
				static: false,
				private: false,
				access: {
					has: (obj) => "works" in obj,
					get: (obj) => obj.works
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			if (_metadata) Object.defineProperty(this, Symbol.metadata, {
				enumerable: true,
				configurable: true,
				writable: true,
				value: _metadata
			});
		}
		static inject = ["videoSettingsBindings", "tools"];
		engine = __runInitializers(this, _instanceExtraInitializers);
		constructor(ctx) {
			super(ctx, "videoSettings");
			this.engine = new VideoSettingsEngine(ctx.videoSettingsBindings);
			ctx.effect(() => () => this.engine.close());
			for (const name of [
				"video_settings",
				"video_settings_render",
				"video_cards"
			]) ctx.effect(() => ctx.tools.register({
				name,
				description: name === "video_cards" ? "读取当前会话已授权的视频卡片列表、具体版本和文件，或按用户要求继续原生成任务、只读查询原发布状态、修改字幕、修复作品。ownerEpoch 从 video_settings.read 获取；只使用已绑定的真实 workId/version。先读 detail；字幕 replacements 使用其中 proofread.words 的 wordIndex。草稿没有作品编号，旧版本可用不代表当前版本成功。授权绑定由界面完成。" : name === "video_settings" ? "调整字幕、剪辑偏好或生成方案；平台封面样式仅设置界面可编辑保存，模型只能读取并修改文案/选帧，不能修改、应用或保存封面草稿。其他目标：read → openDraft/patchDraft → preview（生成方案用 inspectPlan）→ applyTask 或 saveDefault。先 read 获取 ownerEpoch；正式本地制作若 currentTask 为空，先 ensureTask 创建并读取真实任务，再原样用于制作。字幕明确六比例 ratio；保存传原 draft.baseRevision，每次修改使用新 ref。用户明确长期保存可直接 saveDefault，不二次确认。上传素材使用 UI 返回的 sourceId。剪辑/字幕/封面制作调用 video_settings_render。生成方案仅保存与检查，不触发付费生成或发布。" : "仅 render：先按会员默认、当前任务覆盖和可选 draftRefs 固定本次设置。封面只继承本次保存的平台横竖样式；模型传入封面草稿时必须与该样式完全相同，不能覆盖字号、坐标、间距或描边。原视频字幕缺少明确时间字幕、转写及 WAV 时先执行真实本地识别；明确时间字幕按原时间绘制并标注非 ASR，再冻结完整请求、预留原操作与作品版本，执行本地渲染。识别结果仍待人工校对；失败或重启先用 video_settings.readPreparation 查询，仅 canRetry=true 才可按用户要求 retryPreparation；reprocessRaw 复用原 raw，retryInference 才重新识别，不重新调用 render 造卡。先 read 取得当前会员、任务及版本；currentTask 为空时先调用 video_settings.ensureTask，任务 ID 必须来自 Host 返回值；source、transcriptRefs 和 wav 使用本机可读且哈希固定的绝对路径（可在工作区外），source 也可使用 UI 已绑定 sourceId；outputDirectory 可指定本机可写的绝对目录，Host 在其中新建 run，省略时使用会话 media-output。内置样片仅供 preview。重做指定同任务 redoOfVersion，产生新版本并保留旧文件；阶段失败保留已验证产物，不表示整项制作成功；纯封面只交付本地图片。不调用付费生成，不发布。",
				parameters: { ...name === "video_cards" ? videoCardsParameters : name === "video_settings" ? videoSettingsParameters : videoSettingsRenderParameters },
				output: {
					schema: { type: "object" },
					render: (_args, result) => [{
						type: "text",
						text: JSON.stringify(result)
					}]
				},
				execute: async (args, exec) => {
					if (!exec.agent) return {
						ok: false,
						action: "read",
						error: safeError(Object.assign(/* @__PURE__ */ new Error(), { code: "VIDEO_SETTINGS_SESSION_REQUIRED" }))
					};
					if (name === "video_cards") {
						if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).join() !== "request") return {
							ok: false,
							action: "list",
							error: safeError(new RequestValidationError("request", "仅包含 request 对象的工具参数"), true)
						};
						const input = args.request;
						if (!input || ![
							"list",
							"detail",
							"files",
							"resumeGeneration",
							"readPublication",
							"reviseSubtitle",
							"repair"
						].includes(input.action)) return {
							ok: false,
							action: "list",
							error: safeError(Object.assign(/* @__PURE__ */ new Error(), { code: "VIDEO_SETTINGS_TOOL_ACTION_MISMATCH" }))
						};
						const request = input.action === "reviseSubtitle" || input.action === "repair" ? {
							...input,
							operationId: input.operationId === void 0 ? exec.callId : input.operationId
						} : input;
						const response = await this.workCall(request, {
							sessionId: exec.agent.session.id,
							tool: {
								name,
								args
							}
						}, exec.signal);
						return response.ok && [
							"reviseSubtitle",
							"repair",
							"resumeGeneration"
						].includes(response.action) && "result" in response ? response.result : response;
					}
					let request = args?.request;
					if (request?.action === "render" && request.operationId === void 0) request = {
						...request,
						operationId: exec.callId
					};
					const response = await this.engine.call(request, {
						sessionId: exec.agent.session.id,
						tool: {
							name,
							args
						},
						...request?.action === "ensureTask" ? { callId: exec.callId } : {}
					}, exec.signal);
					return response.ok && (response.action === "render" || response.action === "retryPreparation" && response.render) ? response.render : response;
				}
			}));
		}
		/**
		* Queue capture retains the current member and settings revision; never Remote-configurable.
		Execute this operation through the member-owned video settings engine.
		* @param args - forwarded method arguments
		* @returns - ReturnType<VideoSettingsEngine['captureGenerationQueuePolicy']>
		*/
		captureGenerationQueuePolicy(...args) {
			return this.engine.captureGenerationQueuePolicy(...args);
		}
		/**
		* Fresh current-member queue preference; private Host method, never a Remote endpoint.
		Execute this operation through the member-owned video settings engine.
		* @returns - ReturnType<VideoSettingsEngine['readGenerationConcurrency']>
		*/
		readGenerationConcurrency() {
			return this.engine.readGenerationConcurrency();
		}
		/**
		* Host-only current-member draft impact; no Remote method.
		Execute this operation through the member-owned video settings engine.
		* @param configId - generation-plan configuration identity
		* @param captured - captured owner and current authority
		* @returns - ReturnType<VideoSettingsEngine['readGenerationPlanImpact']>
		*/
		readGenerationPlanImpact(configId, captured) {
			return this.engine.readGenerationPlanImpact(configId, captured);
		}
		/**
		* Execute one current-member operation through the generated Remote namespace.
		Execute this operation through the member-owned video settings engine.
		* @param request - exact operation request
		* @param signal - caller cancellation for this operation
		* @returns - Promise<VideoSettingsResponse>
		* @typertProjectResult
		*/
		call(request, signal) {
			return this.engine.call(request, void 0, signal);
		}
		/**
		* Exact owned journal projection; no model-tool registration or task activation.
		Execute this operation through the member-owned video settings engine.
		* @param request - exact operation request
		* @param signal - caller cancellation for this operation
		* @returns - Promise<RunReportEnvelope[]>
		*/
		readRunReport(request, signal) {
			const handler = this.engine.bindings.readRunReport;
			if (!handler) throw Error("RUN_REPORT_UNAVAILABLE");
			return handler(request, signal);
		}
		/**
		* Trusted UI endpoint; intentionally absent from model tools.
		Execute this operation through the member-owned video settings engine.
		* @param request - exact operation request
		* @param signal - caller cancellation for this operation
		* @returns - Promise<RunReportStopResult>
		*/
		stopRunReport(request, signal) {
			const handler = this.engine.bindings.stopRunReport;
			if (!handler) throw Error("RUN_WORKER_UNAVAILABLE");
			return handler(request, signal);
		}
		/**
		* Fixed UI action; never a model tool.
		Execute this operation through the member-owned video settings engine.
		* @param request - exact operation request
		* @param signal - caller cancellation for this operation
		* @returns - Promise<RunReportRegenerateResult>
		*/
		regenerateRunReport(request, signal) {
			const handler = this.engine.bindings.regenerateRunReport;
			if (!handler) throw Error("RUN_WORKER_UNAVAILABLE");
			return handler(request, signal);
		}
		/**
		* Explicit UI-only account read; no model tool and no automatic subscription.
		Execute this operation through the member-owned video settings engine.
		* @param request - exact operation request
		* @param signal - caller cancellation for this operation
		* @returns - Promise<JsonValue>
		*/
		readRunReportAccount(request, signal) {
			const handler = this.engine.bindings.readRunReportAccount;
			if (!handler) throw Error("ACCOUNT_QUERY_UNAVAILABLE");
			return handler(request, signal);
		}
		/**
		* Private Host completion retains the original session and live work authority.
		Execute this operation through the member-owned video settings engine.
		* @param request - exact operation request
		* @param caller - originating session or call identity
		* @param control - cancellation and current-owner checks
		* @returns - Promise<VideoSettingsResponse>
		*/
		async renderGenerationPostprocess(request, caller, control) {
			await control.assertCurrent();
			control.signal?.throwIfAborted();
			const isSessionRender = (value) => value.action === "render" && value.task.sessionId === caller.sessionId;
			if (!isSessionRender(request)) throw Error("SOURCE_NOT_AUTHORIZED");
			const response = await this.engine.call(request, caller, control.signal, control.restoreCoverFrameAdmission === true);
			await control.assertCurrent();
			control.signal?.throwIfAborted();
			return response;
		}
		/**
		* Existing Ark tool only: its real execution supplies the human source and call identity.
		Execute this operation through the member-owned video settings engine.
		* @param args - forwarded method arguments
		* @param exec - actual tool execution context
		* @param control - cancellation and current-owner checks
		* @returns - Promise<JsonValue>
		*/
		prepareGeneration(args, exec, control) {
			const validGenerationToolFields = (value) => value !== null && typeof value === "object" && Object.keys(value).every((key) => [
				"settingsDraft",
				"selection",
				"topic",
				"cover",
				"platformCopy",
				"basePromptPath",
				"dialoguePath"
			].includes(key));
			if (!exec.agent || typeof exec.callId !== "string" || !exec.callId || !validGenerationToolFields(args)) throw Error("GENERATION_TOOL_INPUT_INVALID");
			const sessionId = exec.agent.session.id;
			const taskId = `generation-${createHash("sha256").update(JSON.stringify([sessionId, exec.callId])).digest("hex").slice(0, 24)}`;
			return this.engine.prepareGeneration({
				...args,
				task: {
					sessionId,
					taskId
				},
				operationId: exec.callId
			}, { sessionId }, {
				readHuman: control.readHuman,
				...control.rightsRoot === void 0 ? {} : { rightsRoot: control.rightsRoot },
				signal: exec.signal
			});
		}
		/**
		* Work service supplies the stored version and its live grant lease.
		Execute this operation through the member-owned video settings engine.
		* @param request - exact operation request
		* @param bound - exact work and execution binding
		* @param caller - originating session or call identity
		* @param control - cancellation and current-owner checks
		* @returns - Promise<RenderReceipt>
		*/
		repairWork(request, bound, caller, control) {
			return this.engine.repairWork(request, bound, caller, control);
		}
		/**
		* Safe word indices are read from the same stored inputs used by subtitle revision.
		Execute this operation through the member-owned video settings engine.
		* @param bound - exact work and execution binding
		* @param caller - originating session or call identity
		* @param control - cancellation and current-owner checks
		* @returns - Promise<{ sourceSha256: string; transcriptSha256s: string[]; words: WorkWord[] }>
		*/
		proofreadWork(bound, caller, control) {
			return this.engine.proofreadWork(bound, caller, control);
		}
		/**
		* Host-only word-level read projection for a version sealed as authored whole sentences; deliberately
		* not a Remote method and never a model tool. The engine keeps the caller, assertCurrent,
		* readBase/readSourceSession and current-member checks, so this forwards the exact call shape the
		* Host adapter uses without widening any authority.
		Execute this operation through the member-owned video settings engine.
		* @param args - forwarded method arguments
		* @returns - ReturnType<VideoSettingsEngine['authoredCueTimeline']>
		*/
		authoredCueTimeline(...args) {
			return this.engine.authoredCueTimeline(...args);
		}
		/**
		* Host-only exact working-source authority; deliberately not a Remote method.
		Execute this operation through the member-owned video settings engine.
		* @param args - forwarded method arguments
		* @returns - ReturnType<VideoSettingsEngine['assertReportSource']>
		*/
		assertReportSource(...args) {
			return this.engine.assertReportSource(...args);
		}
		async workCall(request, caller, signal) {
			try {
				const handler = this.engine.bindings.works;
				if (!handler) throw Error("VIDEO_WORKS_UNAVAILABLE");
				const response = await handler(request, caller, signal);
				if (response.ok && response.action === "detail") return {
					...response,
					work: {
						...response.work,
						diagnostics: {
							...response.work.diagnostics,
							items: response.work.diagnostics.items.map((item) => ({
								...item,
								message: safeError(Object.assign(/* @__PURE__ */ new Error(), { code: item.code })).message
							}))
						}
					}
				};
				return response;
			} catch (error) {
				const raw = error instanceof Error && "code" in error ? error.code : error instanceof Error ? error.message : null;
				const code = typeof raw === "string" && /^[A-Z][A-Z0-9_]{0,99}$/.test(raw) ? raw : "VIDEO_WORKS_FAILED";
				const action = request?.action ?? "list";
				if ((action === "repair" || action === "reviseSubtitle") && ["MEMBERSHIP_LOGIN_REQUIRED", "MEMBER_CHANGED"].includes(code)) return {
					ok: false,
					action,
					error: {
						...safeError(error),
						field: "binding.member"
					}
				};
				if (code === "LOCAL_RENDER_BINDING_UNAVAILABLE" && error instanceof Error && "missingBinding" in error) {
					const labels = {
						task: "原任务",
						version: "作品版本",
						writer: "本地渲染写入器",
						preparation: "原制作记录",
						source: "源文件",
						member: "当前会员"
					};
					const missing = error.missingBinding;
					if (typeof missing === "string" && Object.hasOwn(labels, missing)) {
						const label = labels[missing];
						if (label !== void 0) return {
							ok: false,
							action,
							error: {
								...safeError(error),
								field: "binding." + missing,
								message: "本地渲染缺少绑定：" + label + "。"
							}
						};
					}
				}
				return {
					ok: false,
					action,
					error: safeError(error instanceof VideoSettingsStoreError && code === "WRITE_FAILED" ? error : Object.assign(/* @__PURE__ */ new Error(), {
						code,
						details: error instanceof Error && "details" in error ? error.details : void 0
					}))
				};
			}
		}
		/**
		* Library and conversation consumers share the same ledger and authority checks.
		* Execute this operation through the member-owned video settings engine.
		* @param request - exact operation request
		* @param signal - caller cancellation for this operation
		* @returns - Promise<VideoWorksResponse>
		* @typertCodec request ./remote-codecs#videoWorksRequest
		* @typertCodec result ./remote-codecs#videoWorksResult
		*/
		works(request, signal) {
			return this.workCall(request, void 0, signal);
		}
	};
})();
//#endregion
export { VideoSettingsService, VideoSettingsService as default, profileVideoRequest, recordPerformance, validVideoTrace, videoCorrelationId };

//# sourceMappingURL=index.mjs.map