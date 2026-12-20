import type { AgentCommandControls } from "@infinite-canvas/plugin-sdk";
import type { CodexBinding } from "@infinite-canvas/shared/agent-runtime";
import { controlGoal } from "@workbench/services/agent/runtime";
import { messageQueue } from "@workbench/stores/use-agent-queue";
import { agentRun, useAgentRuns } from "@workbench/stores/use-agent-runs";

export function useCodexMode(key: string, sessionId: string, binding: CodexBinding | undefined, control: AgentCommandControls["codexMode"]): AgentCommandControls["codexMode"] {
    const next = useAgentRuns(state => state.live[key]?.nextMode);
    if (!control) return;
    return {
        ...control,
        async endGoal() {
            if (!binding || agentRun(key)) return;
            if (binding.interaction?.mode === "goal" && binding.interaction.execution === "native") {
                const result = await controlGoal(binding, sessionId, "clear");
                if (result.status !== null) throw Error("目标结束状态未确认");
            }
            if (agentRun(key)) return;
            messageQueue(key).finish("paused");
            control.choose({ mode: "none" });
        },
        interaction: next ?? control.interaction,
        choose(value) {
            const run = agentRun(key);
            if (!run) return control.choose(value);
            // Wait for the last native binding write; never redirect a running turn to another mode.
            run.update({ nextMode: value });
            if (useAgentRuns.getState().live[key]?.pendingPlan) return;
            run.applyNextMode = () => control.choose(value);
        },
    };
}
