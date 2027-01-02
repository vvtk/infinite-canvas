import { createPortal } from "react-dom";
import { attachCanvas, liveCanvas, registerCanvas, retainCanvas, useLiveCanvases } from "@workbench/lib/canvas/live-sessions";
import { isCanvasShortcut, isCanvasShortcutInput } from "@workbench/lib/canvas/keyboard-shortcuts";
import { useCanvasShortcutStore } from "@workbench/stores/canvas/use-canvas-shortcut-store";
import { isGenerationPanelPinned } from "@workbench/lib/canvas/canvas-generation-placement";
import { useCanvasPreferencesStore } from "@workbench/stores/use-canvas-preferences-store";
import { WORKFLOW_DRAG_TYPE } from "@workbench/lib/canvas/tutorial-workflow";
import { prepareCanvasTutorialInsert } from "@workbench/lib/canvas/tutorial-library";
import { CANVAS_ASSET_DRAG_TYPE, parseCanvasAssetDrag, resolveCanvasAssetDrag } from "@workbench/lib/canvas/canvas-asset-transfer";
import { models } from "@workbench/services/api/models/runtime";
import { registerCloudCanvasSession } from "@workbench/features/cloud-data/apply-lifecycle";
import { PluginPanels } from "@workbench/components/plugins/plugin-contributions";
import { canvasToolError } from "@infinite-canvas/shared/canvas/tools/errors";
import { artifactMediaInput, useArtifactImport } from "@workbench/stores/use-artifact-import";
import { pluginProjectBinding, setPluginCanvas } from "@workbench/lib/plugins/runtime";
import { usePluginStore } from "@workbench/stores/use-plugin-store";
import { getPluginErrorMessage, PluginError } from "@infinite-canvas/shared/plugins";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type SetStateAction } from "react";
import type { DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { useNavigate, useParams, useSearchParams, useLocation } from "react-router-dom";
import { Group, LoaderCircle, Video } from "lucide-react";
import { saveAs } from "file-saver";

import { useConfigStore } from "@workbench/stores/use-config-store";
import { nanoid } from "nanoid";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog } from "radix-ui";
import { CanvasDialog } from "@workbench/components/canvas/canvas-dialog";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { ActiveConnectionPath, ConnectionPath } from "@workbench/components/canvas/canvas-connections";
import { CanvasNodeContextMenu } from "@workbench/components/canvas/canvas-context-menu";
import { CanvasNodeHoverToolbar, CanvasNodeInfoModal } from "@workbench/components/canvas/canvas-node-hover-toolbar";
import { CanvasSelectionToolbar } from "@workbench/components/canvas/canvas-selection-toolbar";
import { InfiniteCanvas } from "@workbench/components/canvas/infinite-canvas";
import { Minimap } from "@workbench/components/canvas/canvas-mini-map";
import { CanvasNode } from "@workbench/components/canvas/canvas-node";
import { CanvasToolbar } from "@workbench/components/canvas/canvas-toolbar";
import { CanvasSidePanel } from "@workbench/components/canvas/canvas-side-panel";
import { CanvasHoverPreview } from "@workbench/components/canvas/canvas-hover-preview";
import { CanvasChrome } from "@workbench/components/canvas/canvas-chrome";
import { ownerOf } from "@workbench/stores/use-creative-project-store";
import { useCanvasStore, type CanvasProject } from "@workbench/stores/canvas/use-canvas-store";
import { useCanvasProjectActions } from "@workbench/hooks/use-canvas-project-actions";
import { restoreWebImageWrites } from "@workbench/lib/canvas/web-image-writes";
import { NodeAgents } from "@workbench/lib/canvas/node-agents";
import { CanvasSession, type CanvasSessionSnapshot } from "@workbench/lib/canvas/canvas-session";
import { nodeOpenPanel, canvasApply, canvasUndo, canvasRedo, canvasSelect, canvasViewport, canvasFocusNode, canvasDeleteNodes, canvasGroupNodes, canvasUngroupNodes, commands, nodePreviewImage, canvasImportMedia, canvasInsertAsset } from "@infinite-canvas/plugin-sdk/builtin";
import type { CommandContext, PluginCommand, ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { executeCommand } from "@workbench/lib/plugins/commands";
import { registerChangedCanvasAssets } from "@workbench/lib/canvas/register-canvas-asset";
import { builtinPlugin, pluginRegistry, workspaceBinding } from "@workbench/lib/plugins/registry";
import { readImageBlob } from "@workbench/services/image-storage";
import { createImagePackZip, getImagePack } from "@workbench/lib/canvas/image-pack";
import { readMediaBlob } from "@workbench/services/file-storage";
import { readVideoPlayhead } from "@workbench/components/media-player";
import type { CanvasDocumentOp } from "@infinite-canvas/shared/canvas/ops/apply";
import { useAgentBridge } from "@workbench/pages/canvas/hooks/use-agent-bridge";
import { createNodePanelSelection, usePluginHost, type OpenNodePanel } from "@workbench/pages/canvas/hooks/use-plugin-host";
import { useNodeGeneration } from "@workbench/pages/canvas/hooks/use-node-generation";
import { useImageNodeEdits } from "@workbench/components/canvas/use-image-node-edits";
import { useImageLayerEditor } from "@workbench/components/canvas/use-image-layer-editor";
import { useImageNodeActions } from "@workbench/pages/canvas/hooks/use-image-node-actions";
import { useMediaPicker } from "@workbench/pages/canvas/hooks/use-media-picker";
import { useCanvasView } from "@workbench/pages/canvas/hooks/use-canvas-view";
import { CanvasVideoTools } from "@workbench/components/canvas/canvas-video-tools";
import { useVideoTools } from "@workbench/pages/canvas/hooks/use-video-tools";
import { useCanvasVideoToolStore } from "@workbench/stores/canvas/use-canvas-video-tool-store";
import { reconcileVideoTrimJobs } from "@workbench/stores/canvas/use-video-trim-job-store";
import { useVideoFrameCapture } from "@workbench/pages/canvas/hooks/use-video-frame-capture";
import { useNodeInfo } from "@workbench/pages/canvas/hooks/use-node-info";
import { useCanvasClearConfirmation } from "@workbench/pages/canvas/hooks/use-canvas-clear-confirmation";
import { useCanvasProjectExport } from "@workbench/pages/canvas/hooks/use-canvas-project-export";
import { useCanvasProjectMenu } from "@workbench/pages/canvas/hooks/use-canvas-project-menu";
import { canvasMediaFileType, registerCanvasMediaImport } from "@workbench/lib/canvas/media-import";
import { registerCanvasAssetInsert } from "@workbench/lib/canvas/asset-insert";
import { registerCanvasNodeActions } from "@workbench/lib/canvas/node-actions";
import { registerCanvasNodeMenus } from "@workbench/lib/canvas/node-menus";
import { registerCanvasNodeCreation } from "@workbench/lib/canvas/node-creation";
import { registerCanvasCreationMenus } from "@workbench/lib/canvas/node-creation-menus";
import { bindHostActions, hostActions } from "@workbench/lib/canvas/host-actions";
import { registerCanvasClipboard } from "@workbench/lib/canvas/clipboard";
import { registerCanvasClear } from "@workbench/lib/canvas/canvas-clear";
import { registerCanvasViewCommands } from "@workbench/lib/canvas/canvas-view-commands";
import { getNodeMediaResource, isCanvasReferenceNode } from "@workbench/lib/canvas/canvas-resource-references";
import { getCanvasReferenceNodes } from "@infinite-canvas/shared/canvas/reference-nodes";
import { canvasNeighbors } from "@workbench/lib/canvas/graph-index";
import { videoReferenceLimitMessage } from "@workbench/lib/canvas/video-reference-limit";
import { canGroupSelectedNodes, canUngroupSelectedNodes, findContainingGroupId, findGroupDropTarget, snapNodesIntoGroup } from "@infinite-canvas/shared/canvas/ops/groups";
import { getConnectionTargetAnchor, normalizeConnection } from "@workbench/lib/canvas/canvas-node-geometry";
import {
    audioExtension,
    imageExtension,
    resetInterruptedGeneration,
} from "@workbench/lib/canvas/canvas-generation-helpers";
import { getNodeDefinition, useNodeRegistryVersion } from "@workbench/lib/canvas/node-registry";
import { registerBuiltinNodes } from "@workbench/components/canvas/nodes/builtin-nodes";
import { CanvasRefreshShell } from "@workbench/components/canvas/canvas-refresh-shell";
import { ConnectionCreateMenu, NodeCreateMenu, type PendingConnectionCreate } from "@workbench/components/canvas/canvas-create-menus";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata, type Position } from "@infinite-canvas/shared/canvas/schema/canvas";
import { type ConnectionHandle, type ContextMenuState, type SelectionBox, type ViewportTransform } from "@workbench/types/canvas";
import { pasteSystemClipboard } from "./clipboard";
import { CanvasImagePreview, previewSlots, type ImagePreviewRecord } from "./canvas-image-preview";

// Register built-in nodes in the shared registry once when the module loads.
registerBuiltinNodes();

type ConnectionDropTarget = {
    nodeId: string | null;
    isNearNode: boolean;
};

const CONNECTION_HANDLE_HIT_RADIUS = 40;
const CONNECTION_NODE_HIT_PADDING = 32;

export default function CanvasPage() {
    const { id: projectId = "" } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const hydrated = useCanvasStore((state) => state.hydrated);
    const reloadVersion = useCanvasStore((state) => state.reloads[projectId] ?? 0);
    const deletionStatus = useCanvasStore((state) => state.projectDeletions[projectId]);
    const afterDelete = useRef<{ id: string; next?: string } | null>(null);
    const exists = useCanvasStore((state) => state.projects.some((project) => project.id === projectId));
    const { deleteProjects } = useCanvasProjectActions(`canvas-deletion:${projectId}`);
    const [opened, setOpened] = useState<{ project: CanvasProject; session: CanvasSession; reloadVersion: number } | null>(null);
    useEffect(() => {
        if (!hydrated || deletionStatus) return;
        const project = useCanvasStore.getState().openProject(projectId);
        if (!project) {
            const next = afterDelete.current?.id === projectId ? afterDelete.current.next : undefined;
            navigate(next && useCanvasStore.getState().openProject(next) ? `/canvas/${next}` : "/canvas", { replace: true });
            return;
        }
        afterDelete.current = null;
        const existing = liveCanvas(projectId);
        if (existing) {
            setOpened({ project, session: existing, reloadVersion });
            return retainCanvas(projectId);
        }
        const controller = new AbortController();
        let close: (() => void) | undefined;
        const nodeAgents = new NodeAgents(projectId);
        const open = (current: CanvasProject, recovered = current.nodes) => {
            const nodes = resetInterruptedGeneration(recovered, projectId, Boolean(models.tasks));
            const restored = { ...current, nodes };
            const changed = nodes.some((node, i) => node !== current.nodes[i]);
            if (changed) useCanvasStore.getState().updateProject(projectId, { nodes });
            const session = new CanvasSession({ project: restored, nodeAgents, store: useCanvasStore.getState() });
            if (changed && recovered !== current.nodes) void session.flush().then(() => {
                registerChangedCanvasAssets(projectId, current.nodes, recovered, "生成");
            }).catch((error) => console.error("画布图片恢复保存失败", error));
            const unregisterCloudSession = registerCloudCanvasSession(session);
            const unsubscribe = useCanvasStore.subscribe((state) => {
                if (!state.projectDeletions[projectId] || session.signal.aborted) return;
                if (useLiveCanvases.getState().entries.get(projectId)?.target) {
                    // 删除开始时侧栏会卸载，在归属解除前记下同组下一张画布。
                    const ownerId = ownerOf(`canvas:${projectId}`)?.id;
                    const available = state.projects.filter(p => !state.projectDeletions[p.id]).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
                    const next = available.find(p => ownerOf(`canvas:${p.id}`)?.id === ownerId) ?? available[0];
                    afterDelete.current = { id: projectId, next: next?.id };
                }
                void session.close().catch((error) => console.error("画布退出保存失败", error));
            });
            setOpened({ project: restored, session, reloadVersion });
            close = registerCanvas(session, () => { unregisterCloudSession(); unsubscribe(); });
        };
        const recover = async (current: CanvasProject) => {
            while (!controller.signal.aborted) {
                const recovered = await restoreWebImageWrites(projectId, current.nodes, controller.signal);
                const latest = useCanvasStore.getState().openProject(projectId);
                if (controller.signal.aborted || !latest) return;
                if (latest.nodes === current.nodes) { open(latest, recovered); return; }
                current = latest;
            }
        };
        void nodeAgents.recover().then(() => {
            const current = useCanvasStore.getState().openProject(projectId);
            if (controller.signal.aborted || nodeAgents.signal.aborted || !current) return;
            if (!models.tasks && current.nodes.some(node => node.metadata?.webImageWrites?.length)) return recover(current);
            open(current);
        }).catch(error => {
            if (!controller.signal.aborted) console.error("画布恢复失败", error);
        });
        return () => { controller.abort(); close?.(); };
    }, [deletionStatus, exists, hydrated, navigate, projectId, reloadVersion]);
    if (deletionStatus) return (
        <main className="flex h-full flex-col items-center justify-center gap-4 bg-background text-foreground">
            <p role="status">{deletionStatus === "pending" ? "正在删除画布…" : "画布尚未删除完成，请重试。"}</p>
            <div className="flex gap-2">
                {deletionStatus === "error" && <Button variant="outline" size="sm" className="text-destructive" onClick={() => void deleteProjects([projectId])}>重试删除</Button>}
                <Button variant="outline" size="sm" onClick={() => navigate("/canvas")}>返回画布列表</Button>
            </div>
        </main>
    );
    if (!exists || !opened || opened.project.id !== projectId || opened.reloadVersion !== reloadVersion) return <CanvasRefreshShell />;
    return <CanvasTarget key={opened.session.id} session={opened.session} />;
}

function CanvasTarget({ session }: { session: CanvasSession }) {
    const attach = useCallback((target: HTMLDivElement | null) => attachCanvas(session, target), [session]);
    return <div className="h-full min-w-0 flex-1" ref={attach} />;
}

// 只把当前画布视图挂到路由，后台仅保留执行生成和专业节点所需的宿主。
export function CanvasRuntimes() {
    const entries = useLiveCanvases(state => state.entries);
    return [...entries.values()].map(({ session, target }) => <LiveCanvas key={session.id} session={session} target={target} />);
}

function LiveCanvas({ session, target }: { session: CanvasSession; target?: HTMLElement }) {
    const project = useCanvasStore(state => state.projects.find(p => p.id === session.projectId));
    return project && <CanvasSessionView project={project} session={session} target={target} />;
}

type CanvasProps = { project: CanvasProject; session: CanvasSession; fitRequest?: number; target?: HTMLElement };
export function CanvasSessionView({ project, session, fitRequest, target }: CanvasProps) {
    const snapshot = useSyncExternalStore(session.subscribeView, session.getViewSnapshot);
    // 已保存的插件节点会在首次渲染时同步读取当前画布。
    const bound = usePluginStore(() => pluginProjectBinding?.signal === session.signal);
    const foreground = session.tutorial || !!target;
    useLayoutEffect(() => {
        if (foreground && !session.signal.aborted) return setPluginCanvas(session);
    }, [session, foreground]);
    return snapshot ? <CanvasRuntime project={project} session={session} snapshot={snapshot} fitRequest={fitRequest} target={target} foreground={foreground && bound} /> : null;
}

function useCanvasRuntime(session: CanvasSession, snapshot: CanvasSessionSnapshot, foreground: boolean) {
    const { nodes } = snapshot;
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    useNodeRegistryVersion(state => state.version);
    const commandOptions = useMemo(() => ({ session, scope: Object.freeze({ ...workspaceBinding, kind: "project" as const, projectId: session.projectId, signal: session.signal }), source: { kind: "ui" as const } }), [session]);
    const containerRef = useRef<HTMLDivElement>(null);
    const [imageSettingsOwner, setImageSettingsOwner] = useState<AbortSignal | null>(null);
    const [dialogPanel, setDialogPanel] = useState<OpenNodePanel | null>(null);
    const { setNodeId: setDialogNodeId, capture: capturePanel } = useMemo(() => createNodePanelSelection(session, setDialogPanel), [session]);
    const [expandedBatchNodeIds, setExpandedBatchNodeIds] = useState<Set<string>>(new Set());
    const [referencePickerNodeId, setReferencePickerNodeId] = useState<string | null>(null);
    const { stopConfirmation, setRunningNodeId, isGenerating, generationRequestsRef } = useNodeGeneration(session, { foreground, containerRef, setDialogNodeId, capturePanel, setReferencePickerNodeId, setExpandedBatchNodeIds });
    const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
    const plugins = usePluginHost({
        session,
        nodesById: nodeById,
        onMinimizeInline: id => session.setSelection({ nodeIds: [id], connectionId: null }, { kind: "ui" }),
        theme,
        dialogPanel: foreground ? dialogPanel : null,
        setDialogNodeId,
        isGenerating,
        expandedNodeIds: expandedBatchNodeIds,
        setExpandedNodeIds: setExpandedBatchNodeIds,
        onImageSettingsOpenChange: useCallback((owner: AbortSignal, open: boolean) => {
            if (open) { if (!owner.aborted) setImageSettingsOwner(owner); }
            else setImageSettingsOwner((current) => current === owner ? null : current);
        }, []),
    });
    useLayoutEffect(() => {
        if (!foreground) { setDialogNodeId(null); setReferencePickerNodeId(null); }
    }, [foreground, setDialogNodeId]);
    return { ...plugins, commandOptions, containerRef, imageSettingsOwner, dialogPanel, setDialogNodeId, expandedBatchNodeIds, setExpandedBatchNodeIds,
        referencePickerNodeId, setReferencePickerNodeId, stopConfirmation, setRunningNodeId, generationRequestsRef, nodeById };
}

function CanvasRuntime({ foreground, target, ...props }: CanvasProps & { snapshot: CanvasSessionSnapshot; foreground: boolean }) {
    const runtime = useCanvasRuntime(props.session, props.snapshot, foreground);
    const view = foreground ? <InfiniteCanvasPage {...props} runtime={runtime} /> : null;
    return <>{runtime.inlineEditors}{target ? createPortal(view, target) : view}</>;
}

function InfiniteCanvasPage({ project, session, snapshot, fitRequest, runtime }: CanvasProps & { snapshot: CanvasSessionSnapshot; runtime: ReturnType<typeof useCanvasRuntime> }) {
    const { pluginHost, renderPluginPanel, buildNodeToolbarItems, commandOptions, containerRef, imageSettingsOwner, dialogPanel, setDialogNodeId,
        expandedBatchNodeIds, setExpandedBatchNodeIds, referencePickerNodeId, setReferencePickerNodeId, stopConfirmation, setRunningNodeId, generationRequestsRef, nodeById } = runtime;
    const commitCanvas = useCallback((ops: CanvasDocumentOp[], nodeIds?: string[]) => {
        const pending = executeCommand(canvasApply, { ops, ...(nodeIds ? { selection: { nodeIds, connectionId: null } } : {}) }, commandOptions);
        void pending.catch((error) => { if (!session.signal.aborted) void toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error); });
        return pending;
    }, [commandOptions, session]);

    // Subscribe to the registry version so plugin registration changes rerender the canvas.
    const nodeRegistryVersion = useNodeRegistryVersion((state) => state.version);
    const projectId = project.id;
    const hasCanvasClipboard = useRef(false);
    const previewRef = useRef<ReturnType<CanvasSession["beginPreview"]> | null>(null);
    const rafRef = useRef<number | null>(null);
    const nodeDraggingRef = useRef(false);
    const dragRef = useRef<{
        isDraggingNode: boolean;
        hasMoved: boolean;
        startX: number;
        startY: number;
        // Keyed by node id so drag frames look positions up in O(1) instead of scanning the array per node.
        initialSelectedNodes: Map<string, { x: number; y: number }>;
        movedIds: Set<string>;
    }>({
        isDraggingNode: false,
        hasMoved: false,
        startX: 0,
        startY: 0,
        initialSelectedNodes: new Map(),
        movedIds: new Set(),
    });

    const currentProject = useCanvasStore((state) => state.projects.find((project) => project.id === projectId)) ?? project;
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const alwaysShowPanels = useCanvasPreferencesStore(state => state.alwaysShowPanels);
    const { nodes, connections, viewport } = snapshot;
    const setNodes = useCallback((value: SetStateAction<CanvasNodeData[]>) => {
        const document = session.getSnapshot();
        void commitCanvas([{ type: "replace_graph", graph: { nodes: typeof value === "function" ? value(document.nodes) : value, connections: document.connections } }]);
    }, [commitCanvas, session]);
    const setViewport = useCallback((value: SetStateAction<ViewportTransform>) => {
        void executeCommand(canvasViewport, typeof value === "function" ? value(session.getSnapshot().viewport) : value, commandOptions).catch((error) => { if (!session.signal.aborted) void toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error); });
    }, [commandOptions, session]);
    const [size, setSize] = useState({ width: 1200, height: 720 });
    const selectedNodeIds = useMemo(() => new Set(snapshot.selection.nodeIds), [snapshot.selection.nodeIds]);
    const selectedConnectionId = snapshot.selection.connectionId;
    const setSelectedNodeIds = useCallback((value: SetStateAction<Set<string>>) => {
        const selection = session.getSnapshot().selection;
        const ids = typeof value === "function" ? value(new Set(selection.nodeIds)) : value;
        void executeCommand(canvasSelect, { ...selection, nodeIds: [...ids] }, commandOptions).catch((error) => { if (!session.signal.aborted) void toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error); });
    }, [commandOptions, session]);
    const setSelectedConnectionId = useCallback((value: SetStateAction<string | null>) => {
        const selection = session.getSnapshot().selection;
        void executeCommand(canvasSelect, { ...selection, connectionId: typeof value === "function" ? value(selection.connectionId) : value }, commandOptions).catch((error) => { if (!session.signal.aborted) void toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error); });
    }, [commandOptions, session]);
    const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
    const [connectingParams, setConnectingParams] = useState<ConnectionHandle | null>(null);
    const [connectionTargetNodeId, setConnectionTargetNodeId] = useState<string | null>(null);
    const [pendingConnectionCreate, setPendingConnectionCreate] = useState<PendingConnectionCreate | null>(null);
    const [mouseWorld, setMouseWorld] = useState<Position>({ x: 0, y: 0 });
    const [selectionBox, setSelectionBox] = useState<SelectionBox | null>(null);
    const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
    const { view, hoverNodeId, canvasTool, isMiniMapOpen } = useCanvasView(session, containerRef, setContextMenu);
    useLayoutEffect(() => view ? registerCanvasViewCommands(session, view) : undefined, [session, view]);
    const [nodeCreatePosition, setNodeCreatePosition] = useState<Position | null>(null);
    const nodeImageSettingsOpen = imageSettingsOwner !== null && !imageSettingsOwner.aborted;
    const videoTool = useCanvasVideoToolStore(state => state.tool);
    const videoToolOpen = videoTool?.sessionId === session.id;
    const dialogNodeId = dialogPanel?.nodeId;
    const nodeInfo = useNodeInfo(session);
    const clearConfirmation = useCanvasClearConfirmation(session);
    const [imagePreview, setImagePreview] = useState<ImagePreviewRecord | null>(null);
    const imagePreviewRef = useRef<ImagePreviewRecord | null>(null);
    const [isNodeDragging, setIsNodeDragging] = useState(false);
    const [isNodeResizing, setIsNodeResizing] = useState(false);
    const [dropTargetGroupId, setDropTargetGroupId] = useState<string | null>(null);
    const imageEditors = useImageNodeEdits(session, setDialogNodeId);
    const imageLayerEditor = useImageLayerEditor(session);
    useLayoutEffect(() => {
        reconcileVideoTrimJobs(session);
    }, [session]);
    useImageNodeActions(session);
    useLayoutEffect(() => registerCanvasMediaImport(session, generationRequestsRef.current), [session, generationRequestsRef]);
    useLayoutEffect(() => registerCanvasAssetInsert(session), [session]);
    useLayoutEffect(() => registerCanvasNodeActions(session, () => {
        setDialogNodeId(null);
        setContextMenu(null);
    }), [session]);
    useLayoutEffect(() => registerCanvasNodeMenus(session), [session]);
    useLayoutEffect(() => registerCanvasNodeCreation(session), [session]);
    useLayoutEffect(() => registerCanvasClipboard(session, (available) => { hasCanvasClipboard.current = available; }), [session]);
    useLayoutEffect(() => session.on("document.committed", () => {
        const currentSnapshot = session.getSnapshot();
        const ids = new Set(currentSnapshot.nodes.map((node) => node.id));
        for (const setTarget of [setHoveredNodeId, setDialogNodeId, setReferencePickerNodeId, setRunningNodeId]) {
            setTarget((current) => current && !ids.has(current) ? null : current);
        }
        setExpandedBatchNodeIds((current) => [...current].some((id) => !ids.has(id)) ? new Set([...current].filter((id) => ids.has(id))) : current);
        setContextMenu((current) => {
            if (current?.type === "node" && !ids.has(current.nodeId)) return null;
            if (current?.type === "connection" && !currentSnapshot.connections.some((edge) => edge.id === current.connectionId)) return null;
            return current;
        });
    }), [session, setRunningNodeId]);

    const nodesRef = useMemo(() => ({ get current() { return session.getSnapshot().nodes; } }), [session]);

    useLayoutEffect(() => {
        const reads = new Set<() => void>();
        const resolve = ({ nodeId, slotId }: { nodeId: string; slotId?: string }, context: CommandContext) => {
            context.signal.throwIfAborted();
            if (session.signal.aborted || context.canvas?.projectId !== session.projectId) throw new PluginError("PLUGIN_PROJECT_CHANGED");
            const node = context.canvas.getNodes().find((item) => item.id === nodeId);
            if (!node) throw new PluginError("PLUGIN_NOT_FOUND");
            const media = getNodeMediaResource(node, slotId, context.scope, "execute");
            if (!media) throw new PluginError("PLUGIN_NOT_FOUND");
            media.signal.throwIfAborted();
            return { node, media };
        };
        const capture = (input: { nodeId: string; slotId?: string }, context: CommandContext, valid?: (node: ReadonlyCanvasNode) => boolean) => {
            const { node, media } = resolve(input, context);
            const controller = new AbortController();
            const signal = AbortSignal.any([context.signal, session.signal, media.signal, controller.signal]);
            signal.throwIfAborted();
            const check = () => {
                if (signal.aborted) return;
                try {
                    const { node, media: current } = resolve(input, context);
                    if (current.signal !== media.signal || current.kind !== media.kind || current.storageKey !== media.storageKey || current.url !== media.url || (valid && !valid(node))) controller.abort(new PluginError("PLUGIN_NOT_FOUND"));
                } catch (error) { controller.abort(error); }
            };
            const unsubscribe = session.subscribe(check);
            const unsubscribeRegistry = pluginRegistry.subscribeAll(check);
            const release = () => { unsubscribe(); unsubscribeRegistry(); signal.removeEventListener("abort", release); reads.delete(close); };
            const close = () => { release(); controller.abort(new PluginError("PLUGIN_SCOPE_CLOSED")); };
            signal.addEventListener("abort", release, { once: true });
            reads.add(close);
            return { node, media, signal, close };
        };
        const contributions: PluginCommand<{ nodeId: string; slotId?: string }, void>[] = [
            { command: nodePreviewImage, title: "预览图片", enabled: (input, context) => resolve(input, context).media.kind === "image", run: (input, context) => {
                const access = capture(input, context, (node): boolean => {
                    if (!slots) return true;
                    const current = new Map(previewSlots(node)?.map(image => [image.id, image]));
                    return slots.every(image => {
                        const next = current.get(image.id);
                        return next && next.storageKey === image.storageKey && next.content === image.content;
                    });
                });
                const slots = previewSlots(access.node);
                if (access.media.kind !== "image" || slots?.length === 0) { access.close(); throw new PluginError("PLUGIN_NOT_FOUND"); }
                let closed = false;
                const record: ImagePreviewRecord = {
                    id: nanoid(), title: access.node.title || "图片", signal: access.signal,
                    items: slots?.map(image => ({ storageKey: image.storageKey, url: image.content })) ?? [access.media],
                    start: Math.max(0, slots?.findIndex(image => image.id === input.slotId) ?? 0),
                    close: () => {
                        if (closed) return;
                        closed = true;
                        access.signal.removeEventListener("abort", record.close);
                        access.close();
                        if (imagePreviewRef.current === record) { imagePreviewRef.current = null; setImagePreview(null); }
                    },
                };
                const previous = imagePreviewRef.current;
                imagePreviewRef.current = record;
                previous?.close();
                access.signal.addEventListener("abort", record.close, { once: true });
                setImagePreview(record);
            } },
        ];
        const downloads = new Set<string>();
        const disposers: (() => void)[] = [bindHostActions(session, { nodeDownloadResource: async (input, context) => {
            const access = capture(input, context);
            const key = `${input.nodeId}:${input.slotId ?? access.node.metadata?.primaryImageId ?? ""}`;
            if (downloads.has(key)) { access.close(); return; }
            downloads.add(key);
            try {
                const { node, media, signal } = access;
                const pack = media.kind === "image" ? getImagePack(node, input.slotId) : undefined;
                if (pack) {
                    const zip = await createImagePackZip(pack, signal, node.title || "图片包");
                    signal.throwIfAborted();
                    saveAs(zip, `canvas-image-${node.id}-${input.slotId ?? node.metadata?.primaryImageId ?? "pack"}.zip`);
                    return;
                }
                const blob = media.kind === "image" ? await readImageBlob(media.storageKey, media.url, { signal }) : await readMediaBlob(media.storageKey, media.url, { signal });
                signal.throwIfAborted();
                const extension = media.kind === "video" ? "mp4" : media.kind === "audio" ? audioExtension(blob.type || node.metadata?.mimeType) : imageExtension(blob.type);
                saveAs(blob, `canvas-${media.kind}-${node.id}${input.slotId !== undefined ? `-${input.slotId}` : ""}.${extension}`);
            } finally { downloads.delete(key); access.close(); }
        } })];
        const release = () => { for (const dispose of disposers) dispose(); for (const close of [...reads]) close(); imagePreviewRef.current?.close(); };
        try { for (const value of contributions) disposers.push(builtinPlugin.extensions.contribute(commands, { id: value.command.id, value })); }
        catch (error) { release(); throw error; }
        return release;
    }, [session]);

    const connectionsRef = useMemo(() => ({ get current() { return session.getSnapshot().connections; } }), [session]);
    const selectedNodeIdsRef = useMemo(() => ({ get current() { return new Set(session.getSnapshot().selection.nodeIds); } }), [session]);
    const viewportRef = useMemo(() => ({ get current() { return session.getSnapshot().viewport; } }), [session]);
    const connectingParamsRef = useRef(connectingParams);
    const connectionTargetNodeIdRef = useRef(connectionTargetNodeId);
    const selectionBoxRef = useRef(selectionBox);
    const pendingConnectionCreateRef = useRef(pendingConnectionCreate);
    useLayoutEffect(() => {
        connectingParamsRef.current = connectingParams;
        connectionTargetNodeIdRef.current = connectionTargetNodeId;
        pendingConnectionCreateRef.current = pendingConnectionCreate;
    }, [connectingParams, connectionTargetNodeId, pendingConnectionCreate]);

    useLayoutEffect(() => {
        selectionBoxRef.current = selectionBox;
    }, [selectionBox]);

    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;

        const updateSize = () => {
            const rect = el.getBoundingClientRect();
            setSize({ width: rect.width, height: rect.height });
        };

        updateSize();
        const resizeObserver = new ResizeObserver(updateSize);
        resizeObserver.observe(el);
        return () => resizeObserver.disconnect();
    }, []);

    useLayoutEffect(() => {
        if (fitRequest === undefined || !containerRef.current || session.signal.aborted) return;
        const nodes = session.getSnapshot().nodes;
        if (!nodes.length) return;
        const { width, height } = containerRef.current.getBoundingClientRect();
        if (!width || !height) return;
        const bounds = nodes.reduce((box, { position, width, height }) => ({
            left: Math.min(box.left, position.x), top: Math.min(box.top, position.y),
            right: Math.max(box.right, position.x + width), bottom: Math.max(box.bottom, position.y + height),
        }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
        const k = Math.min(1, width * .8 / (bounds.right - bounds.left), height * .7 / (bounds.bottom - bounds.top));
        session.setViewport({ x: (width - (bounds.left + bounds.right) * k) / 2, y: (height - (bounds.top + bounds.bottom) * k) / 2, k }, { kind: "system" });
        void session.flush().catch(() => {});
    }, [fitRequest, session]);

    const screenToCanvas = useCallback((clientX: number, clientY: number) => {
        const rect = containerRef.current?.getBoundingClientRect();
        const currentViewport = viewportRef.current;
        const localX = clientX - (rect?.left || 0);
        const localY = clientY - (rect?.top || 0);

        return {
            x: (localX - currentViewport.x) / currentViewport.k,
            y: (localY - currentViewport.y) / currentViewport.k,
        };
    }, []);

    const getCanvasCenter = view?.getCenter;
    const pendingImport = useArtifactImport(state => state.pending);
    useEffect(() => {
        if (!getCanvasCenter || session.tutorial || pendingImport?.canvasId !== projectId || useArtifactImport.getState().pending !== pendingImport) return;
        useArtifactImport.setState({ pending: undefined });
        const { file } = pendingImport;
        const position = getCanvasCenter();
        void (async () => {
            const type = /\.dxf$/i.test(file.name) ? "cadcraft:drawing" : /\.(skp|glb)$/i.test(file.name) ? "sketchup-viewer:model" : undefined;
            const { createCanvasNode } = await import("@workbench/lib/canvas/canvas-node-factory");
            if (!type) {
                if (/^(image|video|audio)\//.test(file.type) && file.type !== "image/svg+xml") {
                    return executeCommand(canvasImportMedia, artifactMediaInput(pendingImport, session.getSnapshot().nodes, position), commandOptions);
                }
                const { uploadMediaFile } = await import("@workbench/services/file-storage");
                const { storageKey } = await uploadMediaFile(new Blob([file], { type: "application/octet-stream" }), "file", session.signal);
                session.signal.throwIfAborted();
                const node = createCanvasNode(CanvasNodeType.File, position, { attachments: [{ slot: file.name, storageKey }], status: "success" });
                node.title = file.name;
                return commitCanvas([{ type: "add_node", node }], [node.id]);
            }
            const stage = getNodeDefinition(type)?.stageImport;
            if (!stage) throw Error("请启用支持文件导入的专业插件");
            const node = createCanvasNode(type, position);
            const clear = stage(projectId, node.id, file, session.signal);
            try {
                await commitCanvas([{ type: "add_node", node }], [node.id]);
                await executeCommand(nodeOpenPanel, { nodeId: node.id }, commandOptions);
            } catch (error) { clear(); throw error; }
        })().catch(error => {
            const failure = canvasToolError(error);
            toast.error(failure.code === "SKETCHUP_SOURCE_INVALID" ? failure.message : "导入未完成，请检查文件和对应插件是否已启用");
        });
    }, [pendingImport, getCanvasCenter, commandOptions, commitCanvas, projectId, session]);

    useCanvasProjectMenu(session);
    useCanvasProjectExport(session);
    useMediaPicker(session, getCanvasCenter);
    useLayoutEffect(() => getCanvasCenter ? registerCanvasCreationMenus(session, getCanvasCenter) : undefined, [session, getCanvasCenter]);
    useVideoTools(session);
    useVideoFrameCapture(session, (nodeId, resource) => {
        session.signal.throwIfAborted();
        const video = containerRef.current && Array.from(containerRef.current.querySelectorAll<HTMLVideoElement>("video[data-canvas-video]")).find((item) => item.dataset.canvasVideo === nodeId);
        return readVideoPlayhead(video ?? null, projectId, nodeId, resource);
    });

    const setConnecting = useCallback((next: ConnectionHandle | null) => {
        connectingParamsRef.current = next;
        setConnectingParams(next);
        if (!next) {
            connectionTargetNodeIdRef.current = null;
            setConnectionTargetNodeId(null);
        }
    }, []);

    const connectNodes = useCallback(
        (current: ConnectionHandle, targetNodeId: string) => {
            if (current.nodeId === targetNodeId) return;

            const connection = normalizeConnection(current.nodeId, targetNodeId, nodesRef.current, current.handleType);
            if (!connection) {
                toast.warning("组只能作为连线的起点", workbenchMessageOptions.warning);
                return;
            }
            const { fromNodeId, toNodeId } = connection;
            const exists = connectionsRef.current.some((conn) => conn.fromNodeId === fromNodeId && conn.toNodeId === toNodeId);
            if (!exists) {
                void commitCanvas([{ type: "connect_nodes", connection: { id: nanoid(), fromNodeId, toNodeId } }]);
            }
            setContextMenu(null);
        },
        [commitCanvas],
    );

    const cancelPendingConnectionCreate = useCallback(() => {
        setPendingConnectionCreate(null);
        setConnecting(null);
    }, [setConnecting]);

    const getConnectionDropTarget = useCallback(
        (clientX: number, clientY: number, current: ConnectionHandle): ConnectionDropTarget => {
            const world = screenToCanvas(clientX, clientY);
            const scale = Math.max(viewportRef.current.k, 0.05);
            const padding = CONNECTION_NODE_HIT_PADDING / scale;
            const handleRadius = CONNECTION_HANDLE_HIT_RADIUS / scale;
            let isNearNode = false;
            let bestNodeId: string | null = null;
            let bestPriority = Number.POSITIVE_INFINITY;

            [...nodesRef.current]
                .reverse()
                .forEach((node) => {
                    const anchor = getConnectionTargetAnchor(node, current);
                    const dx = world.x - anchor.x;
                    const dy = world.y - anchor.y;
                    const hitsHandle = dx * dx + dy * dy <= handleRadius * handleRadius;
                    const hitsInside = world.x >= node.position.x && world.x <= node.position.x + node.width && world.y >= node.position.y && world.y <= node.position.y + node.height;
                    const hitsExpanded = world.x >= node.position.x - padding && world.x <= node.position.x + node.width + padding && world.y >= node.position.y - padding && world.y <= node.position.y + node.height + padding;

                    if (!hitsHandle && !hitsInside && !hitsExpanded) return;
                    isNearNode = true;
                    if (node.id === current.nodeId || !normalizeConnection(current.nodeId, node.id, nodesRef.current, current.handleType)) return;

                    const priority = hitsInside ? 0 : hitsHandle ? 1 : 2;
                    if (priority < bestPriority) {
                        bestNodeId = node.id;
                        bestPriority = priority;
                    }
                });

            return { nodeId: bestNodeId, isNearNode };
        },
        [screenToCanvas],
    );

    const viewBounds = useMemo(() => {
        const padding = 280;
        const rect = containerRef.current?.getBoundingClientRect();
        const width = rect?.width || size.width;
        const height = rect?.height || size.height;
        const left = -viewport.x / viewport.k - padding;
        const top = -viewport.y / viewport.k - padding;
        return { left, top, right: left + width / viewport.k + padding * 2, bottom: top + height / viewport.k + padding * 2 };
        // `nodes` keeps the container rect re-read on node changes, matching the previous behaviour when the container resizes without a size update.
    }, [nodes, size.height, size.width, viewport.k, viewport.x, viewport.y]);

    const visibleNodes = useMemo(
        () => nodes.filter((node) => node.position.x + node.width > viewBounds.left && node.position.x < viewBounds.right && node.position.y + node.height > viewBounds.top && node.position.y < viewBounds.bottom),
        [nodes, viewBounds],
    );


    // Connections are culled like nodes; a cubic curve stays inside its control-point hull, so endpoint bounds widened by the curvature is a safe test.
    const visibleConnections = useMemo(
        () =>
            connections.flatMap((connection) => {
                const from = nodeById.get(connection.fromNodeId);
                const to = nodeById.get(connection.toNodeId);
                if (!from || !to) return [];
                const startX = from.position.x + from.width;
                const startY = from.position.y + from.height / 2;
                const endX = to.position.x;
                const endY = to.position.y + to.height / 2;
                const curvature = Math.max(Math.abs(endX - startX) * 0.5, 50);
                const inView =
                    Math.max(startX + curvature, endX) > viewBounds.left && Math.min(startX, endX - curvature) < viewBounds.right && Math.max(startY, endY) > viewBounds.top && Math.min(startY, endY) < viewBounds.bottom;
                return inView ? [{ connection, from, to }] : [];
            }),
        [connections, nodeById, viewBounds],
    );
    // The toolbar follows a single selected node selected by click, creation, marquee, or keyboard.
    // It stays hidden for multi-selection and while isNodeDragging is true.
    const singleSelectedNodeId = selectedNodeIds.size === 1 ? Array.from(selectedNodeIds)[0] : null;
    const toolbarNode = singleSelectedNodeId ? nodeById.get(singleSelectedNodeId) || null : null;
    const hasSingleImageToolbar = toolbarNode?.type === CanvasNodeType.Image && toolbarNode.metadata?.status === "success" && toolbarNode.metadata.images?.length === 1;
    const panelNode = dialogNodeId ? nodeById.get(dialogNodeId) : undefined;
    const fullscreenNode = panelNode && getNodeDefinition(panelNode.type)?.panelPresentation === "fullscreen" ? panelNode : null;
    const infoNode = nodeInfo ? nodeById.get(nodeInfo.nodeId) || null : null;
    const hasMultipleSelectedNodes = selectedNodeIds.size > 1;
    const selectedNodes = useMemo(() => nodes.filter((node) => selectedNodeIds.has(node.id)), [nodes, selectedNodeIds]);
    const activeNodeId = hasMultipleSelectedNodes ? null : hoveredNodeId || (selectedNodeIds.size === 1 ? Array.from(selectedNodeIds)[0] : null);
    const relatedHighlight = useMemo(() => {
        const nodeIds = new Set<string>();
        const connectionIds = new Set<string>();

        if (!activeNodeId) return { nodeIds, connectionIds };

        const addNode = (nodeId: string) => {
            nodeIds.add(nodeId);
            if (nodeById.get(nodeId)?.type === CanvasNodeType.Group) nodes.forEach((node) => node.metadata?.groupId === nodeId && nodeIds.add(node.id));
        };
        addNode(activeNodeId);
        connections.forEach((connection) => {
            if (connection.fromNodeId !== activeNodeId && connection.toNodeId !== activeNodeId) return;
            connectionIds.add(connection.id);
            addNode(connection.fromNodeId);
            addNode(connection.toNodeId);
        });

        return { nodeIds, connectionIds };
    }, [activeNodeId, connections, nodeById, nodes]);

    const referenceConnectedNodeIds = useMemo(() => {
        if (!referencePickerNodeId) return null;
        const upstream = canvasNeighbors({ nodes, connections }, referencePickerNodeId, "upstream", "connection");
        return new Set([referencePickerNodeId, ...upstream.map(node => node.id), ...getCanvasReferenceNodes(upstream, nodes, referencePickerNodeId, connections).map(node => node.id)]);
    }, [nodes, connections, referencePickerNodeId]);
    useAgentBridge({
        session,
        title: currentProject?.title ?? project.title,
        setContextMenu,
    });

    const exitNodeReferenceSelection = useCallback(() => {
        if (!referencePickerNodeId) return;
        setSelectedNodeIds(new Set([referencePickerNodeId]));
        setDialogNodeId(referencePickerNodeId);
        setReferencePickerNodeId(null);
    }, [referencePickerNodeId]);

    const selectNodeReference = useCallback((fromNodeId: string) => {
        if (!referencePickerNodeId || referenceConnectedNodeIds?.has(fromNodeId)) return;
        const source = nodesRef.current.find((node) => node.id === fromNodeId);
        if (!source || !isCanvasReferenceNode(source, nodesRef.current)) return;
        const connection = { id: nanoid(), fromNodeId, toNodeId: referencePickerNodeId };
        const snapshot = session.getSnapshot();
        const message = videoReferenceLimitMessage({ ...snapshot, connections: [...snapshot.connections, connection] }, referencePickerNodeId, 0, commandOptions.scope);
        if (message) { toast.warning(message, workbenchMessageOptions.warning); return; }
        void commitCanvas([{ type: "connect_nodes", connection }]);
    }, [commitCanvas, nodesRef, referenceConnectedNodeIds, referencePickerNodeId, session, commandOptions.scope]);

    useEffect(() => {
        if (!referencePickerNodeId) return;
        const exit = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopImmediatePropagation();
            exitNodeReferenceSelection();
        };
        window.addEventListener("keydown", exit, true);
        return () => window.removeEventListener("keydown", exit, true);
    }, [exitNodeReferenceSelection, referencePickerNodeId]);

    const deselectCanvas = useCallback(() => {
        cancelPendingConnectionCreate();
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setContextMenu(null);
        setSelectionBox(null);
        setHoveredNodeId(null);
        setDialogNodeId(null);
    }, [cancelPendingConnectionCreate]);

    const onCleared = useCallback(() => {
        cancelPendingConnectionCreate();
        setContextMenu(null);
        setSelectionBox(null);
        setHoveredNodeId(null);
        setDialogNodeId(null);
        imagePreviewRef.current?.close();
        setRunningNodeId(null);
    }, [cancelPendingConnectionCreate, setRunningNodeId]);
    useLayoutEffect(() => registerCanvasClear(session, onCleared), [session, onCleared]);

    const copySelectedNodes = useCallback(async () => {
        const nodeIds = [...selectedNodeIdsRef.current];
        if (!nodeIds.length) return;
        try {
            await hostActions.canvasCopyToClipboard({ nodeIds });
        } catch (error) {
            if (!session.signal.aborted && !(error instanceof PluginError && error.code === "PLUGIN_SCOPE_CLOSED")) void toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error);
        }
    }, [commandOptions, session]);

    const pasteClipboard = useCallback(async () => {
        try {
            const position = getCanvasCenter!();
            if (hasCanvasClipboard.current) {
                const result = await hostActions.canvasPasteFromClipboard({ position });
                session.signal.throwIfAborted();
                setContextMenu(null);
                const first = result.nodes.find((node) => node.id === result.selection.nodeIds[0]);
                if (first?.type === CanvasNodeType.Group) setDialogNodeId(null);
                return;
            }
            const kind = await pasteSystemClipboard(session, commandOptions.scope, position);
            session.signal.throwIfAborted();
            if (kind === "text") {
                setContextMenu(null);
                void toast.success("已从剪切板添加文本", workbenchMessageOptions.success);
            } else if (kind === "image") void toast.success("已从剪切板添加图片", workbenchMessageOptions.success);
        } catch (error) {
            if (session.signal.aborted) return;
            console.error("[canvas] clipboard paste", error);
            void toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error);
        }
    }, [commandOptions, getCanvasCenter, session]);

    const focusNode = useCallback((nodeId: string) => {
        void executeCommand(canvasFocusNode, { nodeId }, commandOptions).catch((error) => {
            if (!session.signal.aborted && !(error instanceof PluginError && (error.code === "PLUGIN_INACTIVE" || error.code === "PLUGIN_NOT_FOUND"))) void toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error);
        });
    }, [commandOptions, session]);

    const undoCanvas = useCallback(() => {
        void executeCommand(canvasUndo, undefined, commandOptions).catch((error) => toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error));
        setContextMenu(null);
    }, [commandOptions]);

    const redoCanvas = useCallback(() => {
        void executeCommand(canvasRedo, undefined, commandOptions).catch((error) => toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error));
        setContextMenu(null);
    }, [commandOptions]);

    const handleCanvasMouseDown = useCallback(
        (event: ReactPointerEvent<HTMLDivElement>) => {
            setContextMenu(null);
            setNodeCreatePosition(null);
            setHoveredNodeId(null);
            setDialogNodeId(null);
            if (pendingConnectionCreateRef.current) cancelPendingConnectionCreate();
            if (event.button !== 0) return;

            const world = screenToCanvas(event.clientX, event.clientY);
            const nextSelectionBox = {
                startWorldX: world.x,
                startWorldY: world.y,
                currentWorldX: world.x,
                currentWorldY: world.y,
                additive: event.shiftKey,
                initialSelectedNodeIds: event.shiftKey ? Array.from(selectedNodeIdsRef.current) : [],
            };
            selectionBoxRef.current = nextSelectionBox;
            setSelectionBox(nextSelectionBox);
            if (!event.shiftKey) {
                setSelectedNodeIds(new Set());
            }

            setSelectedConnectionId(null);
        },
        [cancelPendingConnectionCreate, screenToCanvas],
    );

    // Selection-only logic shared by the bubbling drag entry point and outer capture handler.
    const selectNodeByEvent = useCallback((event: Pick<ReactMouseEvent, "shiftKey" | "metaKey" | "ctrlKey">, nodeId: string) => {
        const nextSelected = new Set(selectedNodeIdsRef.current);
        if (event.shiftKey || event.metaKey || event.ctrlKey) {
            if (nextSelected.has(nodeId)) nextSelected.delete(nodeId);
            else nextSelected.add(nodeId);
        } else if (!nextSelected.has(nodeId)) {
            nextSelected.clear();
            nextSelected.add(nodeId);
        }
        setSelectedNodeIds(nextSelected);
        return { nextSelected };
    }, []);

    // Capture-phase selection lets any inner element, including textarea or iframe, select the node and show its toolbar.
    // It only selects; body onMouseDown still starts dragging, so text selection inside editors does not drag the node.
    // Cache the capture result for the following bubbling drag handler to avoid applying shift-selection twice.
    const pendingSelectionRef = useRef<Set<string> | null>(null);
    const handleNodeSelectCapture = useCallback(
        (event: ReactMouseEvent, nodeId: string) => {
            if (event.button !== 0) return;
            setContextMenu(null);
            setHoveredNodeId(null);
            setSelectedConnectionId(null);
            const { nextSelected } = selectNodeByEvent(event, nodeId);
            pendingSelectionRef.current = nextSelected;
        },
        [selectNodeByEvent],
    );

    const handleNodeMouseDown = useCallback((event: ReactMouseEvent, nodeId: string) => {
        event.stopPropagation();
        // Capture already selected the node; this only starts dragging, with a fallback selection if capture did not run.
        const currentNodes = nodesRef.current;
        const nextSelected = pendingSelectionRef.current ?? selectNodeByEvent(event, nodeId).nextSelected;
        pendingSelectionRef.current = null;
        const dragIds = new Set(nextSelected);
        currentNodes.forEach((node) => {
            if (!nextSelected.has(node.id)) return;
            if (node.type === CanvasNodeType.Group) {
                currentNodes.forEach((child) => {
                    if (child.metadata?.groupId === node.id) dragIds.add(child.id);
                });
            }
        });
        const initialSelectedNodes = new Map(currentNodes.filter((node) => dragIds.has(node.id)).map((node): [string, { x: number; y: number }] => [node.id, { x: node.position.x, y: node.position.y }]));
        dragRef.current = {
            isDraggingNode: true,
            hasMoved: false,
            startX: event.clientX,
            startY: event.clientY,
            initialSelectedNodes,
            movedIds: new Set(initialSelectedNodes.keys()),
        };
        previewRef.current = session.beginPreview();
        nodeDraggingRef.current = true;
        setIsNodeDragging(true);
    }, []);

    const finishNodeDrag = useCallback((clientX?: number, clientY?: number) => {
        if (rafRef.current) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
        }
        if (!dragRef.current.isDraggingNode) return;

        const wasClick = !dragRef.current.hasMoved && dragRef.current.initialSelectedNodes.size === 1;
        const clickedNodeId = dragRef.current.initialSelectedNodes.keys().next().value;
        const currentViewport = viewportRef.current;
        const dx = clientX == null ? 0 : (clientX - dragRef.current.startX) / currentViewport.k;
        const dy = clientY == null ? 0 : (clientY - dragRef.current.startY) / currentViewport.k;
        const initialPositions = dragRef.current.initialSelectedNodes;
        const movedIds = dragRef.current.movedIds;

        nodeDraggingRef.current = false;
        setIsNodeDragging(false);
        setDropTargetGroupId(null);
        if (dragRef.current.hasMoved && clientX != null && clientY != null) {
            try {
                previewRef.current!.update((document) => {
                    const moved = document.nodes.map((node) => {
                        const initial = initialPositions.get(node.id);
                        return initial ? { ...node, position: { x: initial.x + dx, y: initial.y + dy } } : node;
                    });
                    const targetGroup = findGroupDropTarget(movedIds, moved);
                    if (targetGroup) return { ...document, nodes: snapNodesIntoGroup(movedIds, moved, targetGroup) };
                    return { ...document, nodes: moved.map((node) => {
                        if (!movedIds.has(node.id) || node.type === CanvasNodeType.Group) return node;
                        const groupId = findContainingGroupId(node, moved);
                        if (node.metadata?.groupId === groupId) return node;
                        return { ...node, metadata: { ...node.metadata, groupId } };
                    }) };
                });
                previewRef.current!.commit({ kind: "ui" });
            } catch (error) { if (!session.signal.aborted) console.error("[canvas] drag cancelled", error); }
        } else {
            try { previewRef.current?.cancel(); }
            catch (error) { if (!session.signal.aborted) console.error("[canvas] drag cancelled", error); }
        }
        previewRef.current = null;

        dragRef.current.isDraggingNode = false;
        dragRef.current.hasMoved = false;
        dragRef.current.initialSelectedNodes = new Map();
        dragRef.current.movedIds = new Set();
        if (wasClick && clickedNodeId) {
            const clickedNode = nodesRef.current.find((node) => node.id === clickedNodeId);
            const clickedDefinition = clickedNode ? getNodeDefinition(clickedNode.type) : undefined;
            if (clickedDefinition?.hidePanel || clickedDefinition?.panelPresentation === "fullscreen") {
                // Clicking a display-only plugin node selects it without opening a lower panel.
                setDialogNodeId((current) => (current === clickedNodeId ? current : null));
            } else if (clickedNode?.type !== CanvasNodeType.Group) {
                setDialogNodeId(clickedNodeId);
                if (useConfigStore.getState().config.autoFocusOnSelect) {
                    // Wait for the generation panel to render so centering accounts for it.
                    requestAnimationFrame(() => focusNode(clickedNodeId));
                }
            }
        }
    }, [focusNode]);

    const handleGlobalMouseMove = useCallback(
        (event: MouseEvent) => {
            const currentViewport = viewportRef.current;

            if (dragRef.current.isDraggingNode) {
                const dx = (event.clientX - dragRef.current.startX) / currentViewport.k;
                const dy = (event.clientY - dragRef.current.startY) / currentViewport.k;
                const initialPositions = dragRef.current.initialSelectedNodes;
                const movedIds = dragRef.current.movedIds;
                if (Math.abs(event.clientX - dragRef.current.startX) > 3 || Math.abs(event.clientY - dragRef.current.startY) > 3) {
                    dragRef.current.hasMoved = true;
                }

                // Drop-target detection and node updates both run once per frame; mousemove can fire far more often than the display refreshes.
                if (rafRef.current) cancelAnimationFrame(rafRef.current);
                rafRef.current = requestAnimationFrame(() => {
                    const previewNodes = nodesRef.current.map((node) => {
                        const initial = initialPositions.get(node.id);
                        return initial ? { ...node, position: { x: initial.x + dx, y: initial.y + dy } } : node;
                    });
                    setDropTargetGroupId(findGroupDropTarget(movedIds, previewNodes)?.id || null);
                    try { previewRef.current!.update((document) => ({ ...document, nodes:
                        document.nodes.map((node) => {
                            const initial = initialPositions.get(node.id);
                            return initial ? { ...node, position: { x: initial.x + dx, y: initial.y + dy } } : node;
                        }),
                    })); } catch (error) { console.error("[canvas] drag cancelled", error); }
                    rafRef.current = null;
                });
                return;
            }

            if (connectingParamsRef.current && !pendingConnectionCreateRef.current) {
                const dropTarget = getConnectionDropTarget(event.clientX, event.clientY, connectingParamsRef.current);
                connectionTargetNodeIdRef.current = dropTarget.nodeId;
                setConnectionTargetNodeId(dropTarget.nodeId);
                setMouseWorld(screenToCanvas(event.clientX, event.clientY));
            }
        },
        [finishNodeDrag, getConnectionDropTarget, screenToCanvas],
    );

    const handleGlobalPointerMove = useCallback(
        (event: PointerEvent) => {
            const currentSelection = selectionBoxRef.current;
            if (!currentSelection) return;

            if (event.buttons === 0) {
                selectionBoxRef.current = null;
                setSelectionBox(null);
                return;
            }

            const world = screenToCanvas(event.clientX, event.clientY);
            const rectX = Math.min(currentSelection.startWorldX, world.x);
            const rectY = Math.min(currentSelection.startWorldY, world.y);
            const rectW = Math.abs(world.x - currentSelection.startWorldX);
            const rectH = Math.abs(world.y - currentSelection.startWorldY);
            const nextSelected = new Set<string>(currentSelection.additive ? currentSelection.initialSelectedNodeIds : []);

            nodesRef.current
                .forEach((node) => {
                    const intersects = rectX < node.position.x + node.width && rectX + rectW > node.position.x && rectY < node.position.y + node.height && rectY + rectH > node.position.y;

                    if (intersects) nextSelected.add(node.id);
                });

            const nextSelectionBox = { ...currentSelection, currentWorldX: world.x, currentWorldY: world.y };
            selectionBoxRef.current = nextSelectionBox;
            setSelectionBox(nextSelectionBox);
            setSelectedNodeIds(nextSelected);
        },
        [screenToCanvas],
    );

    const handleGlobalMouseUp = useCallback(
        (event: MouseEvent) => {
            finishNodeDrag(event.clientX, event.clientY);

            selectionBoxRef.current = null;
            setSelectionBox(null);

            if (pendingConnectionCreateRef.current) return;

            const currentConnection = connectingParamsRef.current;
            if (currentConnection) {
                const dropTarget = getConnectionDropTarget(event.clientX, event.clientY, currentConnection);
                if (dropTarget.nodeId) {
                    connectNodes(currentConnection, dropTarget.nodeId);
                    setConnecting(null);
                } else if (dropTarget.isNearNode) {
                    setConnecting(null);
                } else {
                    setMouseWorld(screenToCanvas(event.clientX, event.clientY));
                    setPendingConnectionCreate({ connection: currentConnection, position: screenToCanvas(event.clientX, event.clientY) });
                }
            }
        },
        [connectNodes, finishNodeDrag, getConnectionDropTarget, screenToCanvas, setConnecting],
    );

    useEffect(() => {
        const handlePointerUp = (event: PointerEvent) => finishNodeDrag(event.clientX, event.clientY);
        const cancelNodeDrag = () => finishNodeDrag();
        window.addEventListener("mousemove", handleGlobalMouseMove);
        window.addEventListener("mouseup", handleGlobalMouseUp);
        window.addEventListener("pointerup", handlePointerUp);
        window.addEventListener("pointercancel", cancelNodeDrag);
        window.addEventListener("blur", cancelNodeDrag);
        window.addEventListener("pointermove", handleGlobalPointerMove);
        return () => {
            window.removeEventListener("mousemove", handleGlobalMouseMove);
            window.removeEventListener("mouseup", handleGlobalMouseUp);
            window.removeEventListener("pointerup", handlePointerUp);
            window.removeEventListener("pointercancel", cancelNodeDrag);
            window.removeEventListener("blur", cancelNodeDrag);
            window.removeEventListener("pointermove", handleGlobalPointerMove);
        };
    }, [finishNodeDrag, handleGlobalMouseMove, handleGlobalMouseUp, handleGlobalPointerMove]);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            const target = event.target instanceof Element ? event.target : null;
            if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement || target?.closest("[contenteditable='true'],[data-canvas-no-zoom],[data-canvas-shortcuts-ignore],[role='dialog'][aria-modal='true']")) return;

            if (event.defaultPrevented || session.signal.aborted || isCanvasShortcutInput(event) || document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]') || target?.closest("[role='menu'],[role='listbox']")) return;
            const bindings = useCanvasShortcutStore.getState().bindings;
            const isShortcut = (action: keyof typeof bindings) => isCanvasShortcut(event, bindings, action);
            if (isShortcut("copy") && window.getSelection()?.toString()) return;

            if (isShortcut("undo") || isShortcut("redo")) {
                event.preventDefault();
                if (isShortcut("redo")) redoCanvas();
                else undoCanvas();
                return;
            }

            if (isShortcut("selectAll")) {
                event.preventDefault();
                setSelectedNodeIds(new Set(nodesRef.current.map((node) => node.id)));
                setSelectedConnectionId(null);
                setContextMenu(null);
                setSelectionBox(null);
                return;
            }

            if (isShortcut("group") || isShortcut("ungroup")) {
                if (isShortcut("ungroup")) {
                    if (canUngroupSelectedNodes(selectedNodeIdsRef.current, nodesRef.current)) {
                        event.preventDefault();
                        void executeCommand(canvasUngroupNodes, { nodeIds: [...selectedNodeIdsRef.current] }, commandOptions).catch((error) => { if (!session.signal.aborted) void toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error); });
                    }
                    return;
                }
                if (canGroupSelectedNodes(selectedNodeIdsRef.current, nodesRef.current)) {
                    event.preventDefault();
                    void executeCommand(canvasGroupNodes, { nodeIds: [...selectedNodeIdsRef.current] }, commandOptions).catch((error) => { if (!session.signal.aborted) void toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error); });
                }
                return;
            }

            if (isShortcut("copy")) {
                event.preventDefault();
                void copySelectedNodes();
                return;
            }

            if (isShortcut("paste")) {
                event.preventDefault();
                if (!event.repeat) void pasteClipboard();
                return;
            }

            if (isShortcut("delete")) {
                event.preventDefault();
                if (selectedNodeIdsRef.current.size) {
                    void executeCommand(canvasDeleteNodes, { nodeIds: [...selectedNodeIdsRef.current] }, commandOptions).catch((error) => { if (!session.signal.aborted) void toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error); });
                } else if (selectedConnectionId) {
                    void executeCommand(canvasApply, { ops: [{ type: "delete_connections", ids: [selectedConnectionId] }] }, commandOptions).catch((error) => { if (!session.signal.aborted) void toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error); });
                }
            }

            if (isShortcut("escape")) {
                event.preventDefault();
                setSelectedNodeIds(new Set());
                setSelectedConnectionId(null);
                setContextMenu(null);
                setNodeCreatePosition(null);
                setSelectionBox(null);
                setConnecting(null);
                setHoveredNodeId(null);
                setDialogNodeId(null);
                nodeInfo?.close();
                setPendingConnectionCreate(null);
            }
        };

        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [commandOptions, copySelectedNodes, nodeInfo, pasteClipboard, redoCanvas, selectedConnectionId, session, setConnecting, undoCanvas]);

    const handleConnectStart = useCallback(
        (event: ReactMouseEvent, nodeId: string, handleType: "source" | "target") => {
            event.stopPropagation();
            setMouseWorld(screenToCanvas(event.clientX, event.clientY));
            setConnecting({ nodeId, handleType });
            connectionTargetNodeIdRef.current = null;
            setConnectionTargetNodeId(null);
            setSelectedConnectionId(null);
        },
        [screenToCanvas, setConnecting],
    );

    const handleNodeResize = useCallback((nodeId: string, width: number, height: number, position?: Position) => {
        try { previewRef.current!.update((document) => ({ ...document, nodes: document.nodes.map((node) => (node.id === nodeId ? { ...node, width, height, position: position || node.position } : node)) })); }
        catch (error) { console.error("[canvas] resize cancelled", error); }
    }, []);

    const handleNodeResizeStart = useCallback(() => {
        previewRef.current = session.beginPreview();
        setIsNodeResizing(true);
    }, []);
    const handleNodeResizeEnd = useCallback(() => {
        try { previewRef.current!.commit({ kind: "ui" }); }
        catch (error) { if (!session.signal.aborted) console.error("[canvas] resize cancelled", error); }
        previewRef.current = null;
        setIsNodeResizing(false);
    }, []);

    const handleNodeTitleChange = useCallback((nodeId: string, title: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, title } : node)));
    }, []);

    const handleNodePromptChange = useCallback((nodeId: string, prompt: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, prompt } } : node)));
    }, []);

    const handleDrop = useCallback(
        (event: ReactDragEvent<HTMLDivElement>) => {
            event.preventDefault();
            const tutorialId = event.dataTransfer.getData(WORKFLOW_DRAG_TYPE).trim();
            if (tutorialId && !session.tutorial) {
                const position = screenToCanvas(event.clientX, event.clientY);
                const notice = toast.loading("正在插入教程流程…");
                void prepareCanvasTutorialInsert(tutorialId, position, commandOptions.scope.signal)
                    .then((prepared) => executeCommand(canvasApply, prepared.transaction, { ...commandOptions, signal: prepared.signal }))
                    .catch((error) => { if (!commandOptions.scope.signal.aborted) toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error); })
                    .finally(() => { toast.dismiss(notice); });
                return;
            }
            const dragData = event.dataTransfer.getData(CANVAS_ASSET_DRAG_TYPE);
            if (dragData && !session.tutorial) {
                const drag = parseCanvasAssetDrag(dragData);
                if (!drag) return;
                const position = screenToCanvas(event.clientX, event.clientY);
                void resolveCanvasAssetDrag(drag, commandOptions.scope.signal)
                    .then((asset) => executeCommand(canvasInsertAsset, { asset, position }, commandOptions))
                    .catch((error) => { if (!commandOptions.scope.signal.aborted) toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error); });
                return;
            }
            const files = Array.from(event.dataTransfer.files).filter(canvasMediaFileType);
            if (!files.length) return;

            const position = screenToCanvas(event.clientX, event.clientY);
            const before = session.getSnapshot().nodes;
            const targetId = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-node-id]")?.dataset.nodeId : undefined;
            const targetType = canvasMediaFileType(files[0]);
            const target = before.find((node) => node.id === targetId && node.type === targetType);
            void executeCommand(canvasImportMedia, { files, position, nodeId: target?.id }, commandOptions).catch((error) => {
                if (!commandOptions.scope.signal.aborted) toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error);
            });
        },
        [commandOptions, screenToCanvas, session],
    );

    // Memoize every callback and render function passed to CanvasNode.
    // CanvasNode uses React.memo, but new prop references would invalidate it on every render and rerender every node
    // during click, hover, or viewport changes, which is especially expensive for Markdown. These useCallback values
    // and their memoized map/handler dependencies remain stable during interaction, so unchanged nodes do not rerender.
    const handleNodeHoverStart = useCallback((nodeId: string) => {
        if (nodeDraggingRef.current) return;
        setHoveredNodeId(nodeId);
    }, []);
    const handleNodeHoverEnd = useCallback((nodeId: string) => {
        setHoveredNodeId((current) => (current === nodeId ? null : current));
    }, []);
    const [params] = useSearchParams();
    const openedAgent = useRef("");
    const { key: locationKey } = useLocation();
    useEffect(() => {
        const nodeId = params.get("modelNode");
        if (!view || !nodeId || session.tutorial || openedAgent.current === locationKey) return;
        if (!session.getSnapshot().nodes.some(n => n.id === nodeId && n.type === "sketchup:model")) return;
        openedAgent.current = locationKey;
        setSelectedNodeIds(new Set([nodeId]));
        focusNode(nodeId);
    }, [view, params, locationKey, session, setSelectedNodeIds, focusNode]);
    useEffect(() => {
        const nodeId = params.get("agentNode"), thread = params.get("agentThread");
        if (!view || !nodeId || !thread || session.tutorial || openedAgent.current === locationKey) return;
        const node = session.getSnapshot().nodes.find(n => n.id === nodeId);
        if (node?.type !== "cadcraft:drawing" && node?.type !== "sketchup-viewer:model") return;
        openedAgent.current = locationKey;
        setSelectedNodeIds(new Set([nodeId]));
        void executeCommand(nodeOpenPanel, { nodeId }, commandOptions).catch(() => {
            if (!session.signal.aborted) toast.error("无法打开对应的 Agent，请检查插件是否已启用");
        });
    }, [view, params, locationKey, commandOptions, session, setSelectedNodeIds]);
    const handleNodeContextMenu = useCallback((event: ReactMouseEvent, nodeId: string) => {
        event.preventDefault();
        event.stopPropagation();
        setSelectedNodeIds((current) => (current.has(nodeId) ? current : new Set([nodeId])));
        setSelectedConnectionId(null);
        setContextMenu({ type: "node", x: event.clientX, y: event.clientY, nodeId });
    }, []);

    return (
        <main className="relative isolate flex h-full min-h-0 overflow-hidden" style={{ background: theme.canvas.background, color: theme.node.text }}>
            {view && !session.tutorial ? <CanvasSidePanel view={view} session={session} /> : null}
            <section className="relative min-w-0 flex-1 overflow-hidden">
                {view ? <CanvasChrome session={session} view={view} /> : null}

                <InfiniteCanvas
                    containerRef={containerRef}
                    viewport={viewport}
                    tool={canvasTool}
                    backgroundMode={currentProject.backgroundMode}
                    onViewportChange={(next) => {
                        setViewport(next);
                        setContextMenu(null);
                    }}
                    onCanvasMouseDown={(event) => {
                        if (!referencePickerNodeId) handleCanvasMouseDown(event);
                    }}
                    onCanvasDeselect={referencePickerNodeId ? undefined : deselectCanvas}
                    onCanvasContextMenu={(event) => {
                        event.preventDefault();
                        if (referencePickerNodeId) return;
                        setContextMenu(null);
                        setNodeCreatePosition(screenToCanvas(event.clientX, event.clientY));
                    }}
                    onDrop={handleDrop}
                >
                    <svg className="absolute left-0 top-0 h-[10000px] w-[10000px] overflow-visible" style={{ pointerEvents: "none", transform: "translateZ(0)", zIndex: 0 }}>
                        {visibleConnections.map(({ connection, from, to }) => (
                            <ConnectionPath
                                key={connection.id}
                                connection={connection}
                                from={from}
                                to={to}
                                active={selectedConnectionId === connection.id || relatedHighlight.connectionIds.has(connection.id)}
                                onSelect={() => {
                                    setSelectedConnectionId(connection.id);
                                    setSelectedNodeIds(new Set());
                                    setContextMenu(null);
                                }}
                                onContextMenu={(event) => {
                                    setSelectedConnectionId(connection.id);
                                    setSelectedNodeIds(new Set());
                                    setContextMenu({ type: "connection", x: event.clientX, y: event.clientY, connectionId: connection.id });
                                }}
                            />
                        ))}
                        {connectingParams ? <ActiveConnectionPath node={nodeById.get(connectingParams.nodeId)} handle={connectingParams} mouseWorld={mouseWorld} target={connectionTargetNodeId ? nodeById.get(connectionTargetNodeId) : undefined} /> : null}
                    </svg>

                    {visibleNodes.map((node) => (
                        <CanvasNode
                            key={node.id}
                            data={node}
                            scale={viewport.k}
                            isSelected={selectedNodeIds.has(node.id)}
                            isRelated={relatedHighlight.nodeIds.has(node.id)}
                            isFocusRelated={activeNodeId === node.id}
                            isConnectionTarget={connectionTargetNodeId === node.id}
                            isConnecting={Boolean(connectingParams)}
                            referenceSelectionState={!referenceConnectedNodeIds ? undefined : node.id === referencePickerNodeId ? "target" : referenceConnectedNodeIds.has(node.id) || !isCanvasReferenceNode(node, nodes) ? "disabled" : "available"}
                            showPanel={!videoToolOpen && !fullscreenNode && !isNodeResizing && (dialogNodeId === node.id || (singleSelectedNodeId === node.id && getNodeDefinition(node.type)?.inlinePanel) || isGenerationPanelPinned(node, alwaysShowPanels)) && !referencePickerNodeId && !selectionBox && !getNodeDefinition(node.type)?.hidePanel}
                            isGroupDropTarget={dropTargetGroupId === node.id}
                            pluginHost={pluginHost}
                            registryVersion={nodeRegistryVersion}
                            renderPanel={renderPluginPanel}
                            onMouseDown={handleNodeMouseDown}
                            onSelectCapture={handleNodeSelectCapture}
                            onHoverStart={handleNodeHoverStart}
                            onHoverEnd={handleNodeHoverEnd}
                            onConnectStart={handleConnectStart}
                            onResizeStart={handleNodeResizeStart}
                            onResize={handleNodeResize}
                            onResizeEnd={handleNodeResizeEnd}
                            onTitleChange={handleNodeTitleChange}
                            onSelectReference={referenceConnectedNodeIds ? selectNodeReference : undefined}
                            onContextMenu={handleNodeContextMenu}
                        />
                    ))}

                    {selectionBox ? (
                        <svg
                            className="pointer-events-none absolute z-[100] overflow-visible"
                            style={{
                                left: Math.min(selectionBox.startWorldX, selectionBox.currentWorldX),
                                top: Math.min(selectionBox.startWorldY, selectionBox.currentWorldY),
                                width: Math.abs(selectionBox.currentWorldX - selectionBox.startWorldX),
                                height: Math.abs(selectionBox.currentWorldY - selectionBox.startWorldY),
                            }}
                        >
                            <rect width="100%" height="100%" fill={theme.canvas.selectionFill} stroke={theme.canvas.selectionStroke} strokeOpacity={0.55} strokeWidth={1 / viewport.k} strokeDasharray={`${6 / viewport.k} ${4 / viewport.k}`} />
                        </svg>
                    ) : null}
                    {pendingConnectionCreate ? <ConnectionCreateMenu pending={pendingConnectionCreate} scale={viewport.k} onClose={cancelPendingConnectionCreate} /> : null}
                    {nodeCreatePosition ? (
                        <NodeCreateMenu
                            position={nodeCreatePosition}
                            scale={viewport.k}
                            onClose={() => setNodeCreatePosition(null)}
                        />
                    ) : null}
                </InfiniteCanvas>

                {referencePickerNodeId ? <button type="button" className="absolute left-1/2 top-4 z-[90] -translate-x-1/2 rounded-full border px-4 py-2 text-sm font-medium shadow-lg backdrop-blur" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }} onClick={exitNodeReferenceSelection}>从画布选择参考 · ESC 返回输入框</button> : null}

                <CanvasVideoTools session={session} viewport={viewport} viewportSize={size} />

                <CanvasHoverPreview node={hoverNodeId ? nodeById.get(hoverNodeId) ?? null : null} size={size} />

                <CanvasNodeHoverToolbar
                    node={isNodeDragging || isNodeResizing || nodeImageSettingsOpen || videoToolOpen || Boolean(referencePickerNodeId) || hasSingleImageToolbar || expandedBatchNodeIds.has(toolbarNode?.id || "") ? null : toolbarNode}
                    viewport={viewport}
                    extraTools={toolbarNode ? buildNodeToolbarItems(toolbarNode) : undefined}
                />

                {hasMultipleSelectedNodes && !selectionBox ? (
                    <CanvasSelectionToolbar
                        nodes={selectedNodes}
                        viewport={viewport}
                        showToolbar={!isNodeDragging && !isNodeResizing}
                    />
                ) : null}

                {fullscreenNode && !getNodeDefinition(fullscreenNode.type)?.inlinePanel && renderPluginPanel(fullscreenNode)}
                {!session.tutorial && <PluginPanels />}
                {view ? <CanvasToolbar session={session} view={view} /> : null}

                {isMiniMapOpen ? <Minimap nodes={nodes} viewport={viewport} viewportSize={size} onViewportChange={setViewport} /> : null}

                {contextMenu ? (
                    <CanvasNodeContextMenu
                        menu={contextMenu}
                        onClose={() => setContextMenu(null)}
                    />
                ) : null}

                {nodeInfo ? <CanvasNodeInfoModal node={infoNode} open={Boolean(infoNode)} onClose={nodeInfo.close} /> : null}

                {imageEditors}
                {imageLayerEditor}

                {imagePreview && <CanvasImagePreview key={imagePreview.id} preview={imagePreview} />}

                {stopConfirmation && <CanvasDialog key={stopConfirmation.id} title="停止生成？" description="当前生成请求会被中断，已经生成完成的内容会保留。" open onClose={stopConfirmation.cancel}>
                    <footer className="mt-3 flex justify-end gap-2">
                        <Button type="button" variant="outline" size="sm" data-cancel disabled={stopConfirmation.pending} onClick={stopConfirmation.cancel}>继续生成</Button>
                        <Button type="button" variant="destructive" size="sm" aria-busy={stopConfirmation.pending} disabled={stopConfirmation.pending} onClick={() => void stopConfirmation.accept()}>
                            {stopConfirmation.pending && <LoaderCircle className="size-4 animate-spin" />}停止
                        </Button>
                    </footer>
                </CanvasDialog>}

                <CanvasDialog title="清空画布？" description="这会删除当前画布上的所有节点和连线。" open={Boolean(clearConfirmation)} onClose={() => clearConfirmation?.close()}>
                    <footer className="mt-3 flex justify-end gap-2">
                        <Dialog.Close asChild><Button type="button" variant="outline" size="sm" data-cancel>取消</Button></Dialog.Close>
                        <Button type="button" variant="destructive" size="sm" disabled={clearConfirmation?.pending} aria-busy={clearConfirmation?.pending} onClick={() => {
                            if (!clearConfirmation) return;
                            void clearConfirmation.confirm().catch(error => {
                                if (!clearConfirmation.scope.signal.aborted) toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error);
                            });
                        }}>{clearConfirmation?.pending && <LoaderCircle className="size-4 animate-spin" />}清空</Button>
                    </footer>
                </CanvasDialog>

            </section>
        </main>
    );
}
