import { useEffect, useState } from "react";
import type { AgentSessionBinding } from "@infinite-canvas/shared/agent-runtime";
import { localRequest } from "@workbench/services/agent/local";

export function useMissingSession(sessionId: string, binding: AgentSessionBinding) {
    const [missing, setMissing] = useState<string>();
    const native = "nativeThreadId" in binding && binding.nativeThreadId;
    useEffect(() => {
        if (!native) return;
        const controller = new AbortController();
        void localRequest("session", { sessionId, binding }, controller.signal).then(result => result.json()).then(({ available }) => {
            if (!controller.signal.aborted) setMissing(available ? undefined : native);
        }).catch(() => { if (!controller.signal.aborted) setMissing(native); });
        return () => controller.abort();
    }, [native, sessionId]);
    return !!native && native === missing;
}
export function transcript(items: { role: string; text?: string }[]) {
    return items.filter(item => item.text && ["user", "assistant"].includes(item.role))
        .map(item => `${item.role === "user" ? "用户" : "助手"}：${item.text}`).join("\n\n");
}
