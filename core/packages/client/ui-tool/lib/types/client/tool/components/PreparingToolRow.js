import { jsx as _jsx } from "react/jsx-runtime";
import { classifyTool } from "../models/tool-call-model.js";
import { ToolRow } from "./ToolRow.js";
/**
 * Render a non-expandable tool prefix with an optional preparation summary.
 * @param props - tool prefix and locale.
 * @returns the preparation row.
 */
export function PreparingToolRow({ toolName, useDisclosure, icon, title, summary = '', t }) {
    return _jsx(ToolRow, { useDisclosure: useDisclosure, t: t, variant: classifyTool(toolName), toolName: toolName, icon: icon, title: title, summary: summary, state: "preparing" });
}
//# sourceMappingURL=PreparingToolRow.js.map