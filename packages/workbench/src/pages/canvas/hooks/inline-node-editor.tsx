import { documentMime } from "@infinite-canvas/shared/agent-document";
import { createBranch } from "@workbench/services/agent/branch";
import { useMessageQueue, verifyQueue, queueChoice } from "@workbench/components/agent/use-message-queue";
import { messageQueue } from "@workbench/stores/use-agent-queue";
import { ownerOf } from "@workbench/stores/use-creative-project-store";
import { storage } from "@workbench/services/storage/runtime";
import type { AgentSessionBinding } from "@infinite-canvas/shared/agent-runtime";
import { getAgentReferenceNodes, upstreamAttachments, formatAttachmentContext, formatAgentTextReferences, type NodeQueueDraft } from "@infinite-canvas/plugin-sdk";
import { AgentPermissionField } from "@workbench/components/agent/agent-permission-field";
import { prepareReferences } from "@workbench/services/agent/references";
import { CodexQuestions, QuestionWaiting } from "@workbench/components/agent/codex-questions";
import { AgentApprovals, pluginApprovalHostId } from "@workbench/components/agent/agent-approvals";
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
    const approvals = shown && <AgentApprovals session={shown} nodeTitle={node.title} />;
    const approvalHost = !visible && record.target && shown && document.getElementById(pluginApprovalHostId);
    const Panel = record.definition.Panel;
    if (!binding || !Panel) return null;
    const ctx = buildNodeContext({ ...host, closePanel: end }, node, theme, host.canvas.getSnapshot().viewport.k, false, binding);
    // A closed dialog remains laid out so the CAD iframe and SketchUp viewport can still run.
    const pluginId = ctx.plugin.id;
    const bindings = storage.pluginData(pluginId);
    const bindingKey = (id: string) => `agent-binding:${JSON.stringify([projectId, node.id, id])}`;
    const validateReferences = (message: NodeQueueDraft) => {
        const { nodes, connections } = ctx.getSnapshot();
        const linked = getAgentReferenceNodes(ctx.getUpstream(), nodes, node.id, connections);
        const files = upstreamAttachments(linked);
        if (message.textReferences.some(t => !linked.some(n => n.id === t.id && n.type === "text")) ||
            message.attachments.some(a => a.source === "upstream" && !files.some(f => f.nodeId === a.nodeId && f.storageKey === a.storageKey && f.mimeType === a.mimeType))) {
            throw Error("部分引用已失效，请编辑后继续。");
        }
    };
    const queueFor = (id: string) => messageQueue(runKey(target(id)));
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
                permission: (id, busy) => <AgentPermissionField key={id} session={runKey(target(id))} busy={busy} />,
                enqueue: record.enqueue,
                useQueue(input) {
                    const { id, model, session, draft, clear, restore, disabled } = input;
                    const groupId = session?.codex?.groupId;
                    const selection = queueChoice(groupId ? { engineId: "codex", model, groupId, effort: session?.codex?.effort } : { engineId: "system" }, model);
                    return useMessageQueue(runKey(target(id)), { surface: "node", canvasId: projectId, nodeId: node.id, pluginId,
                        sessionId: id, projectId: ownerOf(`canvas:${projectId}`)?.id }, selection, async (item, saved) => {
                        const current = await bindings.getItem<AgentSessionBinding>(bindingKey(id));
                        if (ctx.scope.signal.aborted || !current || ctx.getNode(node.id)?.type !== node.type || item.target.surface !== "node" || item.target.sessionId !== id || item.target.nodeId !== node.id ||
                            item.target.canvasId !== projectId || item.target.pluginId !== pluginId) throw Error("请返回原项目核对节点和对话。");
                        verifyQueue(item, current);
                        const message = item.draft as NodeQueueDraft;
                        validateReferences(message);
                        try {
                            for (const file of message.attachments) {
                                if (file.source === "current") continue;
                                if (documentMime(file.name)) {
                                    await ctx.media.read(file.storageKey, undefined, ctx.scope.signal);
                                    continue;
                                }
                                if (file.source === "upload" && file.storageKey && !await ctx.plugin.files.read(file.storageKey)) throw Error();
                                if (file.mimeType.startsWith("image/")) await ctx.images.read(file.modelStorageKey ?? file.storageKey, undefined, ctx.scope.signal);
                                else if (file.source === "upstream") await ctx.media.read(file.storageKey, undefined, ctx.scope.signal);
                            }
                        } catch { throw Error("部分附件已失效，请编辑后继续。"); }
                        validateReferences(message);
                        await input.send(message, item.selection.engine === "system" ? item.selection.textModel : item.selection.model, { id: item.id, saved });
                    }, { clear, draft, disabled, recorded: input.recorded, restore: value => restore(value as NodeQueueDraft),
                        steerText(draft) {
                            const message = draft as NodeQueueDraft;
                            validateReferences(message);
                            const original = input.activeReferences?.();
                            const denied = Error("当前内容需要新的授权，请改为排队发送。");
                            const files = message.attachments.filter(a => !a.mimeType.startsWith("image/") && !documentMime(a.name)).map(a => {
                                const match = original?.attachments.find(f => f.storageKey === a.storageKey && f.nodeId === a.nodeId && f.mimeType === a.mimeType);
                                if (!match) throw denied;
                                return match;
                            });
                            if (message.textReferences.some(t => !original?.textReferences.some(r => r.id === t.id && r.text === t.text))) throw denied;
                            return message.text + formatAgentTextReferences(message.textReferences) + formatAttachmentContext("当前任务已有附件", files);
                        }, snapshot() {
                            const value = input.snapshot();
                            if (!value) return null;
                            if (value.attachments.some(a => !a.modelStorageKey && !a.storageKey)) throw Error("请等待附件保存完成或重新选择引用。");
                            return { text: value.text, mentionDraft: value.mentionDraft, textReferences: value.textReferences, attachments: value.attachments.map(({ url, ...file }) => file) };
                    } });
                },
                async removeQueue(id) {
                    const queue = queueFor(id);
                    await queue.load();
                    if (queue.state.items.length && !window.confirm("删除会话将移除未发送的消息，确定继续？")) return false;
                    await queue.clear();
                    return true;
                },
                async branch(input) {
                    const { id, roundId, position, title, native } = input;
                    if (id.startsWith("delegate:")) return;
                    const binding = await bindings.getItem<AgentSessionBinding>(bindingKey(id));
                    if (!binding) return;
                    await createBranch({ key: runKey(target(id)), sessionId: id, title, roundId, position, native, canvasId: projectId, nodeId: node.id,
                        binding, session: next => `plugin:${pluginId}:${bindingKey(next)}`, valid: () => !ctx.scope.signal.aborted && input.valid(),
                        async save(next, value, origin) {
                            await bindings.setItem(bindingKey(next), value);
                            await input.save(next, origin);
                        } });
                },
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
                start: (id, controller, delegated, dispatchId) => {
                    const parent = delegated && id.startsWith("delegate:") ? runKey({ projectId, threadId: id.slice("delegate:".length) }) : undefined;
                    const run = startAgentRun({ ...target(id), delegated }, node.title, controller, parent);
                    const head = queueFor(id).state.items[0];
                    if (!delegated && head?.state === "dispatching" && dispatchId === head.id) run.selection = head.selection;
                    return { ...run, round(roundId) { run.roundId = roundId; return run.supplements; },
                        onSupplements(save) { run.saveSupplements = save; },
                        onQuestions(record) { run.recordQuestions = record; }, onProposalAccepted(accept) { run.acceptDraft = accept; }, prepare: (text, model, groupId, descriptions) => prepareReferences(run, text, {
                        canvasId: projectId, model, groupId, node: { canvasId: projectId, descriptions, labels: {} },
                    }) };
                },
            },
            uploadReferences: async (files) => uploadCanvasReferences(node.id, files, hostContext(resolveCanvasScope(ctx.scope, ctx.scope), ctx.scope.signal), true),
            PromptInput: CanvasAgentPromptInput, PromptLibrary: CanvasPromptLibrary, target: visible ? null : record.target, active: record.active, visible, container, activate, minimize }} />
        {visible ? <aside className="fixed right-4 bottom-4 z-[1200] max-h-[85dvh] w-[min(380px,90vw)] overflow-auto overscroll-contain empty:hidden">
            {approvals}
        </aside> : approvalHost && createPortal(approvals, approvalHost)}
    </dialog>, document.body);
}
