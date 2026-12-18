import { displayReferences } from "@infinite-canvas/shared/agent-references";
import { useEffect, useState } from "react";
import type { AgentSessionBinding } from "@infinite-canvas/shared/agent-runtime";
import { canResumeAgent } from "@workbench/services/agent/runtime";

export function useMissingSession(sessionId: string, binding: AgentSessionBinding, running: boolean) {
    const [missing, setMissing] = useState<string>();
    // 首轮绑定会早于原生会话文件创建，等本轮结束再检查能否恢复。
    const native = !running && binding.engineId === "codex" && binding.nativeThreadId;
    useEffect(() => {
        if (!native) return;
        const controller = new AbortController();
        void canResumeAgent(binding, sessionId, controller.signal).then(available => {
            if (!controller.signal.aborted) setMissing(available ? undefined : native);
        });
        return () => controller.abort();
    }, [binding, native, sessionId]);
    return !!native && native === missing;
}
export function transcript(items: { role: string; text?: string }[]) {
    return items.filter(item => item.text && ["user", "assistant"].includes(item.role))
        .map(item => `${item.role === "user" ? "用户" : "助手"}：${displayReferences(item.text ?? "")}`).join("\n\n");
}
