import { jsx as _jsx } from "react/jsx-runtime";
import { useEffect, useState } from 'react';
import css from './CurrentVersionRow.module.css';
/**
 * Render the version embedded by the client build; partial builds without metadata omit the row.
 * @param props - runtime share and localized copy.
 * @returns the current release label, or nothing when build metadata is absent.
 */
export function CurrentVersionRow({ t }) {
    const version = process.env.DSH_CLIENT_VERSION;
    const [buildNumber, setBuildNumber] = useState();
    useEffect(() => {
        let live = true;
        const carrier = globalThis.dshDesktop;
        if (carrier?.protocolVersion === 1)
            void carrier.runtimeIdentity?.read().then(identity => {
                if (live && identity.status === 'recorded' && typeof identity.buildNumber === 'string'
                    && /^\d{1,20}$/u.test(identity.buildNumber))
                    setBuildNumber(identity.buildNumber);
            }).catch(() => { });
        return () => { live = false; };
    }, []);
    if (version === undefined)
        return null;
    return _jsx("div", { className: css.row, children: t('general.currentVersion', {
            version: buildNumber === undefined ? version : `${version}-${buildNumber}`,
        }) });
}
//# sourceMappingURL=CurrentVersionRow.js.map