/** Two explicit macOS-native actions. No startup import, renderer entry, or persisted re-arm. */
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { fixedRootAcceptanceIntent } from "./membership-root-attempt.js";
const MAX_INTENT_BYTES = 16 * 1024;
/** Same opened file, bounded bytes read once; subsequent confirmation never reloads the selected path. */
async function readIntent(path) {
    const handle = await open(path, 'r');
    let body;
    try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size === 0 || stat.size > MAX_INTENT_BYTES)
            throw new Error('ROOT 意图文件大小无效');
        const buffer = Buffer.alloc(MAX_INTENT_BYTES + 1);
        let length = 0;
        while (length < buffer.length) {
            const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
            if (bytesRead === 0)
                break;
            length += bytesRead;
        }
        if (length === 0 || length > MAX_INTENT_BYTES)
            throw new Error('ROOT 意图文件超出读取上限');
        body = buffer.subarray(0, length);
    }
    finally {
        await handle.close();
    }
    const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
    return Object.freeze({ intent: fixedRootAcceptanceIntent(parsed), bodyBytes: body.length,
        bodySha256: createHash('sha256').update(body).digest('hex') });
}
/** One closure per main lifetime; menu refresh/backend recreation must retain it. */
export function createRootAcceptanceNativeActions(dialog, currentHost, attemptPath, enabled) {
    let busy = false;
    let bindingAttempted = false;
    let executionConfirmed = false;
    let bound;
    let host;
    let action;
    const assertEnabled = () => {
        if (!enabled())
            throw new Error('ROOT 原生受控动作当前不可用');
    };
    return Object.freeze({
        async loadIntent(...args) {
            assertEnabled();
            if (args.length !== 0 || busy || bindingAttempted)
                throw new Error('ROOT 意图已绑定或操作进行中');
            busy = true;
            try {
                const selected = await dialog.showOpenDialog({ title: '装入本次受控问答意图',
                    properties: ['openFile'], filters: [{ name: 'ROOT 固定意图', extensions: ['json'] }] });
                assertEnabled();
                if (selected.canceled)
                    return null;
                if (selected.filePaths.length !== 1 || selected.filePaths[0] === undefined)
                    throw new Error('请选择一个固定意图文件');
                const input = await readIntent(selected.filePaths[0]);
                assertEnabled();
                const confirm = await dialog.showMessageBox({ type: 'warning', title: 'ROOT：核对独立发布记录',
                    message: '请由 ROOT 对照独立发布记录，核对计算 SHA256 及完整固定意图后确认。',
                    detail: '计算 SHA256（尚未经独立核对）：\n' + input.bodySha256 + '\n原始字节数：' + String(input.bodyBytes)
                        + '\n固定六字段：\n' + JSON.stringify(input.intent, null, 2)
                        + '\n本步仅绑定意图，不启用限额、不提交问答、不代表扣费。',
                    buttons: ['取消', '已对独立记录核对，绑定一次'], defaultId: 0, cancelId: 0, noLink: true });
                if (confirm.response !== 1)
                    return null;
                bindingAttempted = true;
                assertEnabled();
                const original = currentHost();
                if (original === undefined)
                    throw new Error('ROOT：当前 Host 尚未就绪');
                host = original;
                bound = Object.freeze({ state: 'bound', ...input });
                const execute = await original.bindRootAcceptanceOnce(bound.intent, attemptPath);
                assertEnabled();
                if (currentHost() !== original)
                    throw new Error('ROOT：原 Host 已变更，绑定结果未知');
                action = execute;
                return bound;
            }
            finally {
                busy = false;
            }
        },
        async execute(...args) {
            assertEnabled();
            if (args.length !== 0 || busy || executionConfirmed || bound === undefined || host === undefined || action === undefined) {
                throw new Error('ROOT：未完成本次绑定、正在操作或执行权已耗用');
            }
            busy = true;
            try {
                const confirm = await dialog.showMessageBox({ type: 'warning', title: '启用本次单问限额',
                    message: '确认按本次 ROOT 准入启用一次普通问答限额？',
                    detail: JSON.stringify(bound.intent, null, 2)
                        + '\n仅启用限额，不自动提交问答，不代表已发送模型或已扣费。'
                        + '\n确认后派发权即耗用；失败、未知或重启不得重试、换 ID 或重新装入。',
                    buttons: ['取消', '启用一次限额'], defaultId: 0, cancelId: 0, noLink: true });
                if (confirm.response !== 1)
                    return null;
                executionConfirmed = true;
                assertEnabled();
                if (currentHost() !== host)
                    throw new Error('ROOT：原 Host 已变更，拒绝派发');
                const result = await action();
                assertEnabled();
                if (currentHost() !== host)
                    throw new Error('ROOT：原 Host 已变更，激活结果未知');
                return result;
            }
            finally {
                busy = false;
            }
        },
    });
}
//# sourceMappingURL=membership-root-native.js.map