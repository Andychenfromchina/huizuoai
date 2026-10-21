/**
 * The browse picking occupant (package-internal; the `./client` surface
 * exposes only the Loader exports). Same-package tests exercise it directly
 * through this module.
 */
import { createElement, useCallback } from 'react';
import { DirectoryBrowser } from "./DirectoryBrowser.js";
/**
 * Flow occupant: adapts the hole's owner conversation onto the browser
 * dialog — a confirmed directory is the picked path, dismissal is the
 * cancellation. Browse failures (unreadable targets, create conflicts) stay
 * inside the dialog's own alert surfaces, so the owner's `onError` arm is
 * never driven by this occupant.
 * @param props - owner conversation plus the injected browse face.
 * @returns the dialog element (renders nothing while closed).
 */
export function BrowseDirectoryFlow(props) {
    const { isCurrent } = props;
    const listDirectory = useCallback(async (path, signal) => {
        if (!isCurrent())
            throw new DOMException('Directory interaction expired', 'AbortError');
        try {
            const result = await props.listDirectory(path, signal);
            if (!isCurrent())
                throw new DOMException('Directory interaction expired', 'AbortError');
            return result;
        }
        catch (error) {
            if (!isCurrent())
                throw new DOMException('Directory interaction expired', 'AbortError');
            throw error;
        }
    }, [isCurrent, props.listDirectory]);
    const createDirectory = useCallback(async (path, name) => {
        if (!isCurrent())
            throw new DOMException('Directory interaction expired', 'AbortError');
        try {
            const result = await props.createDirectory(path, name);
            if (!isCurrent())
                throw new DOMException('Directory interaction expired', 'AbortError');
            return result;
        }
        catch (error) {
            if (!isCurrent())
                throw new DOMException('Directory interaction expired', 'AbortError');
            throw error;
        }
    }, [isCurrent, props.createDirectory]);
    return createElement(DirectoryBrowser, {
        open: props.open,
        busy: props.busy,
        listDirectory,
        createDirectory,
        t: props.t,
        onOpen: props.onPicked,
        onClose: props.onCancel,
    });
}
//# sourceMappingURL=flow.js.map