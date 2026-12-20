import { prepareReferences } from "@workbench/services/agent/references";
import { CodexQuestions, QuestionWaiting } from "@workbench/components/agent/codex-questions";
import { AgentApprovals } from "@workbench/components/agent/agent-approvals";
import { useAgentEngine } from "@workbench/stores/use-agent-engine";
import { useConfigStore } from "@workbench/stores/use-config-store";
import { useLocation, useSearchParams } from "react-router-dom";
import { retainCanvas } from "@workbench/lib/canvas/live-sessions";
import { agentRun, stopAgentRun, runKey, showAgent, startAgentRun, useAgentRuns } from "@workbench/stores/use-agent-runs";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CanvasPluginHost, CanvasTheme } from "@infinite-canvas/plugin-sdk";
import type { CanvasNodeData } from "@infinite-canvas/shared/canvas/schema/canvas";
import { usePluginViewScope } from "@workbench/hooks/use-plugin-view-scope";
import { buildNodeContext } from "@workbench/lib/canvas/plugin-node-context";
import { hostContext } from "@workbench/lib/canvas/host-actions";
import { uploadCanvasReferences } from "@workbench/lib/canvas/manual-references";
import { resolveCanvasScope } from "@workbench/lib/plugins/runtime";
import { CanvasAgentPromptInput } from "@workbench/components/canvas/canvas-agent-prompt-input";
import { CanvasPromptLibrary } from "@workbench/components/canvas/canvas-prompt-library";
import type { InlineNodeSession } from "./inline-node-sessions";

function subscribeAgentSettings(refresh: () => void) {
    const engine = useAgentEngine.subscribe((next, prev) => {
        if (next.settings !== prev.settings || next.status?.cloud !== prev.status?.cloud) refresh();
    });
    const channels = useConfigStore.subscribe((next, prev) => {
        if (next.config.channels !== prev.config.channels) refresh();
    });
    return () => { engine(); channels(); };
}

export function InlineNodeEditor({ node, record, visible, host, theme, activate, minimize, end }: {
    node: CanvasNodeData;
    record: InlineNodeSession;
    visible: boolean;
    host: CanvasPluginHost;
    theme: CanvasTheme;
    activate(): void;
    minimize(): void;
    end(): void;
}) {
    const binding = usePluginViewScope(`inline-node:${node.id}`, host.canvas.projectId, record.signal);
    const [container, setContainer] = useState<HTMLDialogElement | null>(null);
    const opener = useRef<HTMLElement | null>(null);
    useLayoutEffect(() => {
        if (!visible || !container) return;
        opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        container.showModal();
        return () => {
            container.close();
            const target = opener.current;
            if (target?.isConnected && target !== document.body) {
                target.focus({ preventScroll: true });
                if (document.activeElement === target) return;
            }
            requestAnimationFrame(() => document.getElementById(`node-agent-open-${node.id}`)?.focus({ preventScroll: true }));
        };
    }, [container, node.id, visible]);
    const { key } = useLocation();
    const [params] = useSearchParams();
    const threadId = visible && params.get("agentNode") === node.id && params.get("agentThread");
    const statuses = useAgentRuns(state => state.statuses);
    const projectId = host.canvas.projectId;
    const target = (threadId: string) => ({ projectId, nodeId: node.id, threadId });
    const [shown, setShown] = useState<string>();
    const show = useCallback((id: string) => {
        const owner = runKey({ projectId, nodeId: node.id, threadId: id });
        const hide = showAgent(owner);
        setShown(owner);
        return () => { hide(); setShown(undefined); };
    }, [projectId, node.id]);
    const questions = useAgentRuns(state => shown ? state.live[shown]?.pendingQuestions?.[0] : undefined);
    const snapshot = useAgentRuns(state => shown ? state.snapshots[shown]?.value : undefined);
    const goal = useAgentRuns(state => shown ? state.live[shown]?.goal : undefined);
    const owner = useAgentRuns(state => shown ? state.runs[shown] : undefined);
    const approvals = shown && <aside className="fixed right-4 bottom-4 z-[1200] max-h-[85dvh] w-[min(380px,90vw)] overflow-auto empty:hidden">
        <AgentApprovals session={shown} />
    </aside>;
    const Panel = record.definition.Panel;
    if (!binding || !Panel) return null;
    const ctx = buildNodeContext({ ...host, closePanel: end }, node, theme, host.canvas.getSnapshot().viewport.k, false, binding);
    // A closed dialog remains laid out so the CAD iframe and SketchUp viewport can still run.
    return createPortal(<dialog ref={setContainer} role="dialog" inert={!visible} aria-hidden={!visible || undefined} aria-label={record.definition.title}
        data-canvas-shortcuts-ignore data-canvas-no-zoom
        className="fixed inset-0 m-0 block h-dvh max-h-none w-full max-w-none overflow-hidden border-0 bg-background p-0 text-foreground outline-none"
        style={{ top: "var(--workbench-titlebar-height, 0px)", height: "calc(100dvh - var(--workbench-titlebar-height, 0px))", display: "block", opacity: visible ? 1 : 0, pointerEvents: visible ? undefined : "none", zIndex: visible ? undefined : -1 }}
        onCancel={event => { event.preventDefault(); event.stopPropagation(); minimize(); }}
        onPointerDown={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
        onClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
        <Panel ctx={ctx} onClose={end} inline={{
            delegation: record.delegation,
            subscribeAgentSettings,
            agentRuns: {
                enqueue: record.enqueue,
                requested: threadId ? { key, threadId } : undefined,
                hold: () => retainCanvas(projectId),
                show,
                questions: id => questions && owner?.key === runKey(target(id)) ? {
                    waiting: <QuestionWaiting stop={() => void stopAgentRun(owner)} />,
                    card: <CodexQuestions pending={questions} theme={theme} />,
                } : undefined,
                stop: id => void stopAgentRun(agentRun(runKey(target(id)))),
                status: id => statuses[runKey(target(id))],
                snapshot: id => {
                    const key = runKey(target(id));
                    if (shown !== key) return useAgentRuns.getState().snapshots[key]?.value;
                    return snapshot && goal ? { ...snapshot, goal } : snapshot;
                },
                start: (id, controller, delegated) => {
                    const run = startAgentRun({ ...target(id), delegated }, node.title, controller);
                    return { ...run, onQuestions(record) { run.recordQuestions = record; }, onProposalAccepted(accept) { run.acceptDraft = accept; }, prepare: (text, model, groupId, descriptions) => prepareReferences(run, text, {
                        canvasId: projectId, model, groupId, node: { canvasId: projectId, descriptions, labels: {} },
                    }) };
                },
            },
            uploadReferences: async (files) => uploadCanvasReferences(node.id, files, hostContext(resolveCanvasScope(ctx.scope, ctx.scope), ctx.scope.signal), true),
            PromptInput: CanvasAgentPromptInput, PromptLibrary: CanvasPromptLibrary, target: visible ? null : record.target, active: record.active, visible, container, activate, minimize }} />
        {visible ? approvals : record.target && createPortal(approvals, document.body)}
    </dialog>, document.body);
}
