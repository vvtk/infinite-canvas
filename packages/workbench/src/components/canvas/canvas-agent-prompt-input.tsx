import { useAgentStatus } from "@infinite-canvas/plugin-sdk/ui/agent-panel";
import { useGoalMenu } from "@workbench/components/agent/use-goal-menu";
import { CodexConfirmation } from "@workbench/components/agent/codex-confirmation";
import { runKey, useAgentRuns } from "@workbench/stores/use-agent-runs";
import { agentCommands } from "@workbench/components/agent/slash-commands";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useMemo } from "react";
import type { CanvasAgentPromptInputProps } from "@infinite-canvas/plugin-sdk";
import { parseComposerTokens } from "@infinite-canvas/shared/canvas/config-references";
import { CanvasPromptChipInput, type PromptChipReference } from "./canvas-prompt-chip-input";

export function CanvasAgentPromptInput({ commands, value, references, onChange, onSend, readOnly, compact, signal }: CanvasAgentPromptInputProps) {
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    const candidates = useMemo(() => references.map((reference): PromptChipReference => ({
        id: reference.id,
        nodeId: reference.id,
        kind: reference.kind,
        label: reference.title,
        title: reference.title,
        subtitle: reference.subtitle,
        promptToken: reference.token,
        storageKey: reference.image?.storageKey,
        sourceUrl: reference.image?.url,
        imageUrl: reference.image?.url,
        signal,
        active: true,
    })), [references, signal]);
    const displayed = useMemo(() => {
        const known = new Set(candidates.map(candidate => candidate.id));
        const missing = new Map<string, PromptChipReference>();
        for (const token of parseComposerTokens(value)) {
            if (token.type !== "reference" || known.has(token.nodeId)) continue;
            missing.set(token.nodeId, {
                id: token.nodeId, nodeId: token.nodeId, promptToken: token.value, kind: "file",
                label: "失效引用", title: "引用已断开或素材已移除", signal, active: false, unavailable: true,
            });
        }
        return missing.size ? [...candidates, ...missing.values()] : candidates;
    }, [candidates, signal, value]);
    const node = commands?.node;
    const sessionKey = node?.threadId && node.nodeId ? runKey({ projectId: node.canvasId, nodeId: node.nodeId, threadId: node.threadId }) : undefined;
    const { codexMode, goalLine } = useGoalMenu(sessionKey ?? "", commands?.codexMode, theme);
    const { statusDialog, openStatus } = useAgentStatus(sessionKey ?? "", commands?.snapshot, theme);
    const pending = useAgentRuns(state => sessionKey ? state.live[sessionKey]?.pendingPlan : undefined);
    return <>
        {statusDialog}
        {pending && <CodexConfirmation floating key={sessionKey} pending={pending} theme={theme} />}
        {!pending && goalLine}
        <CanvasPromptChipInput slash={{ theme, scope: commands?.node && { canvasId: commands.node.canvasId, node: commands.node, groupId: commands.groupId, model: commands.textModel }, items: () => agentCommands({ ...commands, codexMode, openStatus }) }} value={value} references={displayed} onChange={onChange} onSubmit={onSend} readOnly={readOnly}
            ariaLabel="聊天内容" placeholder="输入提示词，按 @ 引用已连接的素材或组"
            className={compact
                ? "block h-20 w-full box-border thin-scrollbar overscroll-contain rounded-xl border border-transparent px-3 py-2 text-sm leading-5 focus-within:border-[var(--agent-input-border)]"
                : "agent-chat-input min-h-20 w-full rounded-xl px-3 py-2 text-sm leading-5"} />
    </>;
}
