import { jsx as _jsx } from "react/jsx-runtime";
/** One retained Markdown renderer over the document owner's accumulated text. */
import { useMemo } from 'react';
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives';
import { markdownImageUrl } from "./path-images.js";
import css from './MarkdownBody.module.css';
/**
 * Render one accumulated document; EOF completes the primitive's full parse.
 * @param props - owner-loaded contents and localized primitive labels.
 * @returns Markdown content, or nothing for a non-text delivery.
 */
export function MarkdownBody({ content, resourceAddress, useResource, t }) {
    const absolutePath = useResource(resourceAddress).value?.absolutePath;
    const pathImages = useMemo(() => ({
        resolve: value => markdownImageUrl(document.baseURI, absolutePath, value),
    }), [absolutePath]);
    const copyLabel = t('code.copy');
    const copiedLabel = t('code.copied');
    const footnotes = t('footnotes');
    const codeLabel = t('codeBlock.title');
    const wrapLabel = t('codeBlock.wrap');
    const unwrapLabel = t('codeBlock.unwrap');
    const labels = useMemo(() => ({
        code: { copyLabel, copiedLabel, toolbarLabels: { codeLabel, wrapLabel, unwrapLabel } }, footnotes,
    }), [copyLabel, copiedLabel, footnotes, codeLabel, wrapLabel, unwrapLabel]);
    if (content.kind !== 'text')
        return null;
    return (_jsx("div", { className: css.document, "data-document-markdown": true, children: _jsx(MarkdownText, { text: content.text, streaming: !content.eof, labels: labels, pathImages: pathImages }) }));
}
//# sourceMappingURL=MarkdownBody.js.map