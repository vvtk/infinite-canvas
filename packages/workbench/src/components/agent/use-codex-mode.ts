import type { AgentCommandControls } from "@infinite-canvas/plugin-sdk";
import { agentRun, useAgentRuns } from "@workbench/stores/use-agent-runs";

export function useCodexMode(key: string, control: AgentCommandControls["codexMode"]): AgentCommandControls["codexMode"] {
    const next = useAgentRuns(state => state.live[key]?.nextMode);
    if (!control) return;
    return {
        interaction: next ?? control.interaction,
        choose(value) {
            const run = agentRun(key);
            if (!run) return control.choose(value);
            // Wait for the last native binding write; never redirect a running turn to another mode.
            run.update({ nextMode: value });
            useAgentRuns.getState().live[key]?.pendingPlan?.decide({ action: "skip" });
            run.applyNextMode = () => control.choose(value);
        },
    };
}
