import { jsx as _jsx } from "react/jsx-runtime";
import { HuizuoLogo } from '@deepseek-ai/dsh-client-ui-sidebar/client';
/**
 * Render the official mark with the presentation requested by its host surface.
 * @param props - Host-supplied mark presentation.
 * @returns the original 汇作AI mark.
 */
export function OfficialBrandMark({ size }) {
    return _jsx(HuizuoLogo, { size: size });
}
/**
 * Render the official name artwork without its independently slotted mark.
 * @returns the official name wordmark.
 */
export function OfficialBrandName() {
    return _jsx("span", { children: "\u6C47\u4F5CAI" });
}
//# sourceMappingURL=Brand.js.map