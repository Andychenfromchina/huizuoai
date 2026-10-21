import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, IconFolderCloseRegular, IconPlusOutlineRegular, Menu, Modal, } from '@deepseek-ai/dsh-client-ui-primitives';
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace';
import css from './WorkspacePicker.module.css';
const ADD_WORKSPACE = '::add-workspace';
/**
 * Render the pick menu plus the adoption error dialog.
 * @param props - owner-controlled flow props.
 * @returns menu + dialog elements.
 */
export function WorkspacePickFlow(props) {
    const access = props.useDirectoryAccess(value => value);
    // Consume an open gesture once. A generation change cannot reopen it after recovery.
    const request = useRef(null);
    if (!props.open)
        request.current = null;
    else if (request.current === null)
        request.current = access.generation;
    const open = props.open && request.current === access.generation && access.allowed;
    useLayoutEffect(() => {
        if (props.open && !open)
            props.onClose();
    }, [props.open, open, props.onClose]);
    return access.allowed
        ? _jsx(WorkspacePickInteraction, { ...props, open: open, access: access }, access.generation)
        : null;
}
/** Only directory-local state is discarded when owner access changes. */
function WorkspacePickInteraction({ t, open, anchorRef, useWorkspaces, createWorkspace, useDirectoryFlow, getDirectoryAccess, access, renderDirectoryFlow, onPick, onClose, addOnly = false, onBusyChange, side = 'bottom', selectedId, }) {
    const mounted = useRef(true);
    const interaction = useRef({ id: 0, open: false, pending: false });
    useLayoutEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; interaction.current.id++; };
    }, []);
    const current = useCallback(() => {
        const latest = getDirectoryAccess();
        return mounted.current && latest.allowed && access.allowed
            && latest.generation === access.generation && latest.ownerKey === access.ownerKey;
    }, [access, getDirectoryAccess]);
    const workspaceSnapshot = useWorkspaces(state => state);
    const workspaces = workspaceSnapshot.items;
    const getAnchorRect = useCallback(() => anchorRef?.current?.getBoundingClientRect() ?? null, [anchorRef]);
    const [errorOpen, setErrorOpen] = useState(false);
    const [modalError, setModalError] = useState(null);
    const [flowOpen, setFlowOpen] = useState(false);
    const [pickingFolder, setPickingFolder] = useState(false);
    // One picking interaction at a time: while the flow is open (native chooser
    // pending, browse dialog up) or its pick is being adopted, every other
    // menu action stays disabled — a late outcome must not race a concurrent
    // selection or adoption.
    const flowBusy = flowOpen || pickingFolder;
    useEffect(() => {
        onBusyChange?.(flowBusy);
        return () => { onBusyChange?.(false); };
    }, [flowBusy, onBusyChange]);
    // The occupied hole gates the picking affordance: with no composed flow the
    // entry simply is not there (the seam's documented no-flow default). The
    // framework-bound hook keeps occupancy live: flow plugins activate (and
    // HMR-reload) independently of this menu's renders.
    const flowAvailable = useDirectoryFlow(occupied => occupied);
    // An occupant that unloads mid-interaction leaves nobody to cancel: an
    // open flow over an empty hole withdraws so the menu actions come back.
    // flowOpen is a dependency because the flow can also OPEN over an already
    // empty hole (Choose again after the occupant unloaded with the error
    // dialog up) — that transition must snap back too, not just occupancy loss.
    useEffect(() => {
        if (flowOpen && !flowAvailable) {
            interaction.current = { id: interaction.current.id + 1, open: false, pending: false };
            setFlowOpen(false);
            setPickingFolder(false);
        }
    }, [flowOpen, flowAvailable]);
    const addEntries = flowAvailable
        ? [{ id: ADD_WORKSPACE, label: t('menu.addWorkspace'), icon: _jsx(IconPlusOutlineRegular, { size: 16 }), disabled: flowBusy }]
        : [];
    // With workspaces listed, the add action pins below the scroll region
    // (divider + always visible); otherwise it IS the menu.
    const pinAdd = !addOnly && workspaces.length > 0;
    const items = pinAdd
        ? workspaces.map(workspace => ({
            id: workspace.workspaceId,
            label: workspaceDisplayTitle(workspace.title, t('workspace.defaultName')),
            icon: _jsx(IconFolderCloseRegular, { size: 16 }),
            disabled: flowBusy,
        }))
        : addEntries;
    // Nothing listed and nothing to add with (a composition that mounts this
    // package without any directory-picker): an empty popover would claim a
    // choice that does not exist, so the anchor gesture shows nothing at all.
    const menuIsEmpty = items.length === 0;
    const closeModal = () => {
        if (!current())
            return;
        setErrorOpen(false);
        setModalError(null);
    };
    const openDirectoryFlow = useCallback(() => {
        if (!current() || interaction.current.open || interaction.current.pending)
            return;
        interaction.current = { id: interaction.current.id + 1, open: true, pending: false };
        onClose();
        setErrorOpen(false);
        setModalError(null);
        setFlowOpen(true);
    }, [onClose, current]);
    // A menu exists to disambiguate between targets. With no workspaces listed
    // and the add action the only entry left, the anchor gesture IS that action:
    // a one-row popover would cost a click and offer nothing to choose between.
    // The owner's open request is consumed the same way selecting the entry
    // would consume it (close the popover, raise the flow). An empty list is
    // only final once the baseline lands — until then the menu stays up with its
    // loading status instead of jumping into a flow the arriving list would have
    // made unnecessary; the add-only surface lists nothing and never waits.
    const listSettled = addOnly || (workspaceSnapshot.phase === 'ready' && workspaceSnapshot.state === 'idle');
    const readStatus = workspaceSnapshot.state === 'error' ? 'picker.failed'
        : workspaceSnapshot.state === 'loading' || workspaceSnapshot.phase === 'pending'
            ? workspaceSnapshot.phase === 'ready' ? 'picker.refreshing' : 'picker.loading'
            : null;
    const addIsTheOnlyEntry = !pinAdd && listSettled && addEntries.length === 1;
    // `flowBusy` gates this exactly as it disables the equivalent menu entry: a
    // pick still being adopted owns the surface until it settles.
    useEffect(() => {
        if (open && addIsTheOnlyEntry && !flowBusy)
            openDirectoryFlow();
    }, [open, addIsTheOnlyEntry, flowBusy, openDirectoryFlow]);
    // Every callback belongs to this opening, including late native-picker outcomes.
    const attempt = interaction.current.id;
    const active = useCallback(() => current() && interaction.current.id === attempt && interaction.current.open, [current, attempt]);
    const flowOwner = {
        isCurrent: active,
        open: flowOpen,
        busy: pickingFolder,
        onPicked: (path) => {
            if (!active() || interaction.current.pending)
                return;
            interaction.current.pending = true;
            setPickingFolder(true);
            void (async () => {
                try {
                    if (!active())
                        return;
                    const workspace = await createWorkspace({ path });
                    if (!active())
                        return;
                    setFlowOpen(false);
                    onPick(workspace.workspaceId);
                }
                catch (reason) {
                    if (!active())
                        return;
                    setModalError(reason instanceof Error ? reason.message : String(reason));
                    setFlowOpen(false);
                    setErrorOpen(true);
                }
                finally {
                    if (active()) {
                        interaction.current.open = false;
                        interaction.current.pending = false;
                        setPickingFolder(false);
                    }
                }
            })();
        },
        onCancel: () => {
            if (!active() || interaction.current.pending)
                return;
            interaction.current = { id: attempt + 1, open: false, pending: false };
            setFlowOpen(false);
        },
        onError: (message) => {
            if (!active() || interaction.current.pending)
                return;
            interaction.current = { id: attempt + 1, open: false, pending: false };
            setFlowOpen(false);
            setModalError(message);
            setErrorOpen(true);
        },
    };
    const handleSelect = (id) => {
        if (!current() || interaction.current.open || interaction.current.pending)
            return;
        if (id === ADD_WORKSPACE) {
            openDirectoryFlow();
            return;
        }
        onPick(id);
    };
    return (_jsxs(_Fragment, { children: [_jsx(Menu, { open: open && !addIsTheOnlyEntry && !menuIsEmpty, anchor: null, items: items, ...pinAdd ? { footer: addEntries } : {}, selectedId: selectedId, onSelect: handleSelect, onClose: onClose, side: side, portal: true, getAnchorRect: getAnchorRect }), open && !addOnly && readStatus !== null && _jsx("div", { className: css.menuStatus, role: "status", children: t(readStatus) }), renderDirectoryFlow(flowOwner), _jsx(Modal, { open: errorOpen, onClose: closeModal, closeLabel: t('close'), title: t('folderError.title'), footer: (_jsxs(_Fragment, { children: [_jsx(Button, { variant: "outline", className: css.modalAction, onClick: closeModal, children: t('cancel') }), _jsx(Button, { variant: "primary", className: css.modalAction, disabled: !flowAvailable, onClick: openDirectoryFlow, children: t('folderError.retry') })] })), children: _jsx("div", { className: css.modalError, role: "alert", children: modalError }) })] }));
}
/**
 * The conversation empty-state registration: adapts the owner share to the
 * core flow (all state and semantics live in the flow / the owner).
 * @param props - empty-state slot props (owner share + injected creation callback).
 * @returns the flow element.
 */
export function WorkspacePicker({ open, anchorRef, useWorkspaces, selectedId, onPick, onClose, createWorkspace, useDirectoryFlow, useDirectoryAccess, getDirectoryAccess, renderSlot, t, }) {
    return (_jsx(WorkspacePickFlow, { t: t, open: open, anchorRef: anchorRef, useWorkspaces: useWorkspaces, createWorkspace: createWorkspace, useDirectoryFlow: useDirectoryFlow, useDirectoryAccess: useDirectoryAccess, getDirectoryAccess: getDirectoryAccess, renderDirectoryFlow: owner => renderSlot('conversation.hero.workspace.directoryFlow', owner), selectedId: selectedId, onPick: onPick, onClose: onClose }));
}
//# sourceMappingURL=WorkspacePicker.js.map