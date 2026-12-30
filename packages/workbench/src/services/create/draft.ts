import type { ReferenceImage } from "@workbench/types/image";
import type { CreateMode } from "@workbench/services/create/logs";

export type PendingCreateDraft = {
    type: CreateMode;
    agentSessionId?: string;
    creativeProjectId?: string;
    nativeModel?: string;
    interaction?: import("@infinite-canvas/shared/agent-runtime").CodexSessionMode;
    prompt?: string;
    references: ReferenceImage[];
};

let pending: PendingCreateDraft | undefined;

export function stageCreateDraft(draft: PendingCreateDraft) {
    pending = draft;
}

export function takeCreateDraft() {
    const current = pending;
    pending = undefined;
    return current;
}
