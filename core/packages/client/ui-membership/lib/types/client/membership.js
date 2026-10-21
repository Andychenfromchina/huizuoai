import { defineStore } from '@deepseek-ai/dsh-client-store';
/** Viewing state only. Authoritative identity and ledger data are not retained here. */
export function createMembershipViewStore() {
    return defineStore({
        init: () => ({ page: null, eventId: null, owner: null }),
        actions: {
            open: (draft, page, owner, eventId = null) => {
                draft.page = page;
                draft.owner = owner;
                draft.eventId = eventId;
            },
            close: draft => { draft.page = null; draft.owner = null; draft.eventId = null; },
        },
    });
}
//# sourceMappingURL=membership.js.map