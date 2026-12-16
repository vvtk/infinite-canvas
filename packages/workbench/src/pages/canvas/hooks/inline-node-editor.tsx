import { useLayoutEffect, useRef, useState } from "react";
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
            uploadReferences: async (files) => uploadCanvasReferences(node.id, files, hostContext(resolveCanvasScope(ctx.scope, ctx.scope), ctx.scope.signal), true),
            PromptInput: CanvasAgentPromptInput, PromptLibrary: CanvasPromptLibrary, target: visible ? null : record.target, active: record.active, visible, container, activate, minimize }} />
    </dialog>, document.body);
}
