import { Fragment as _Fragment, jsx as _jsx } from "react/jsx-runtime";
function ChatView(props) {
    return _jsx(_Fragment, { children: props.renderSlot('conversation.session', { view: 'chat' }) });
}
/**
 * Display a real retained session using the existing model, role and send flow.
 * @param props - framework session hooks and conversation factory renderer.
 * @returns the shared embedded conversation.
 */
export function AIConversation({ sessionId, useSession, useConversation, useSessions, renderFactorySlot }) {
    const session = useSession(value => value);
    const conversation = useConversation(value => value);
    const summaryBlank = useSessions(state => state.byId[sessionId]?.blank);
    const active = conversation.activeTargets.size > 0 || (!session.blank && !session.awaitingFirstTurn) || session.running;
    const blank = !active && !session.promptAttempted;
    const settling = blank && session.openState === 'loading' && summaryBlank !== true;
    const hero = blank && (session.openState === 'open' || summaryBlank === true);
    return renderFactorySlot('conversation.content', {
        variant: 'embedded', phase: settling ? 'settling' : hero ? 'hero' : 'active', hero,
    }, { slots: { views: ChatView } });
}
//# sourceMappingURL=AIConversation.js.map