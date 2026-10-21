import { jsx as _jsx } from "react/jsx-runtime";
import { IconEditOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import { diffCardModel } from "../models/diff-card-model.js";
import { toolRowModel, toolTitleKey } from "../models/tool-call-model.js";
import { ToolRow } from "../components/ToolRow.js";
import { PreparingToolRow } from "../components/PreparingToolRow.js";
import { CONVERSATION_NS as NS } from "../../locale.js";
const FILE_MUTATION_ICON = _jsx(IconEditOutlineRegular, { size: 14 });
/**
 * Lets users expand an applied file diff and open the reported path.
 */
export function FileMutationRow(props) {
    return props.phase === 'preparing'
        ? _jsx(PreparingFileMutationRow, { ...props })
        : _jsx(StartedFileMutationRow, { ...props });
}
function PreparingFileMutationRow({ toolName, useDisclosure, useToolCallArgumentsPartial, t }) {
    const raw = useToolCallArgumentsPartial();
    return _jsx(PreparingToolRow, { toolName: toolName, useDisclosure: useDisclosure, icon: FILE_MUTATION_ICON, title: t(toolTitleKey(toolName)), t: t, summary: t('tool.preparing.content', { kilobytes: Math.ceil(raw.length / 1024) }) });
}
function StartedFileMutationRow({ toolName, block, cwd, home, openFile, inspect, useDisclosure, t }) {
    const model = toolRowModel(toolName, block, cwd, home);
    const diff = diffCardModel(block);
    return (_jsx(ToolRow, { useDisclosure: useDisclosure, t: t, variant: model.variant, toolName: toolName, icon: FILE_MUTATION_ICON, title: t(model.titleKey), summary: model.summary, output: model.output, errorSummary: model.errorSummary, diff: diff, state: model.state, filePath: model.filePath, onOpenFile: openFile, inspect: inspect }));
}
/** Registers the edit and write conversation rows. */
export const fileMutationToolview = {
    name: 'file-mutation-toolview',
    inject: ['slots'],
    apply(ctx) {
        ctx.slots.inject('tool.call.toolview', function* () {
            yield ctx.slots.register({ name: 'tool.call.toolview', key: 'edit', locale: NS }, FileMutationRow);
            yield ctx.slots.register({ name: 'tool.call.toolview', key: 'write', locale: NS }, FileMutationRow);
        });
    },
};
//# sourceMappingURL=file-mutation-row.js.map