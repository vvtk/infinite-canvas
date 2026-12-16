import { Download, FileText, Image as ImageIcon, Music2, Plus, Puzzle, ScanLine, Video } from "lucide-react";
import { saveAs } from "file-saver";
import { ReferenceCard } from "@infinite-canvas/plugin-sdk/ui/reference-card";
import { toast } from "sonner";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { hostActions } from "@workbench/lib/canvas/host-actions";
import { canvasThemes } from "@workbench/lib/canvas-theme";
import { MediaPlayer } from "@workbench/components/media-player";
import { readNodeResource, useNodeRegistryVersion } from "@workbench/lib/canvas/node-registry";
import { getCanvasReferenceNodes } from "@infinite-canvas/shared/canvas/reference-nodes";
import { getImagePreviewRevision, loadImagePreview, previewUrlFor, subscribeImagePreviews } from "@workbench/services/image-storage";
import { readMediaBlob } from "@workbench/services/file-storage";
import { useCanvasPreferencesStore } from "@workbench/stores/use-canvas-preferences-store";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import type { ReadonlyCanvasConnection, ReadonlyCanvasNode } from "@infinite-canvas/plugin-sdk";
import { nodePreviewImage } from "@infinite-canvas/plugin-sdk/builtin";
import { PluginError, getPluginErrorMessage } from "@infinite-canvas/shared/plugins";
import { executeCommand } from "@workbench/lib/plugins/commands";
import type { ScopeBinding } from "@infinite-canvas/plugin-sdk/runtime";

export function CanvasNodeReferenceBar({ nodeId, scope, nodes, connections, connectedNodes, onRemove, onStartSelection }: { nodeId: string; scope: ScopeBinding; nodes: readonly ReadonlyCanvasNode[]; connections: readonly ReadonlyCanvasConnection[]; connectedNodes: readonly ReadonlyCanvasNode[]; onRemove: (nodeId: string) => void; onStartSelection?: (nodeId: string) => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    useNodeRegistryVersion((state) => state.version);
    const showCanvasReferencePicker = useCanvasPreferencesStore(state => state.showCanvasReferencePicker);
    const [uploading, setUploading] = useState(false);
    const uploadInput = useRef<HTMLInputElement>(null);
    const references = getCanvasReferenceNodes(connectedNodes, nodes, nodeId, connections).filter(node => readNodeResource(node, "render", scope));
    return (
        <div className="mb-2">
            <div data-canvas-panel-heading className="mb-1.5 pr-6 text-[11px] font-medium" style={{ color: theme.node.muted }}>参考内容{references.length ? ` · ${references.length}` : ""}</div>
            <div className="thin-scrollbar flex min-h-12 gap-2 overflow-x-auto pb-1">
                {references.map(node => <ReferenceItem key={node.id} node={node} scope={scope} onRemove={() => onRemove(node.id)} />)}
                <button type="button" className="grid size-12 shrink-0 place-items-center rounded-xl border bg-transparent transition hover:opacity-70" style={{ borderColor: theme.toolbar.border, color: theme.node.muted }} disabled={uploading} aria-label={uploading ? "上传中" : "上传参考"} title={uploading ? "上传中" : "上传参考"} onClick={() => uploadInput.current?.click()}><Plus className="size-4" /></button>
                <input ref={uploadInput} type="file" multiple accept="image/*,video/*,audio/*" className="hidden" onChange={(event) => {
                    const files = Array.from(event.target.files || []);
                    event.target.value = "";
                    if (!files.length || uploading) return;
                    setUploading(true);
                    void hostActions.nodeUploadReferences({ nodeId, files }, scope.signal).catch((error) => {
                        if (!scope.signal.aborted) toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error);
                    }).finally(() => setUploading(false));
                }} />
                {showCanvasReferencePicker && onStartSelection && <button type="button" className="grid size-12 shrink-0 place-items-center rounded-xl border bg-transparent transition hover:opacity-70" style={{ borderColor: theme.toolbar.border, color: theme.node.muted }} aria-label="从画布选择参考节点" title="从画布选择参考节点" onClick={() => onStartSelection?.(nodeId)}>
                    <ScanLine className="size-4" />
                </button>}
            </div>
        </div>
    );
}

function ReferenceItem({ node, scope, onRemove }: { node: ReadonlyCanvasNode; scope: ScopeBinding; onRemove: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const resource = readNodeResource(node, "render", scope);
    const attachment = resource?.attachment;
    const thumbnail = resource?.kind === "image" ? previewUrlFor(resource.storageKey) : undefined;
    const [failed, setFailed] = useState<string>();
    const [downloading, setDownloading] = useState(false);
    useEffect(() => { if (resource?.kind === "image") void loadImagePreview(resource.storageKey); }, [resource?.kind, resource?.storageKey]);
    const Icon = resource?.kind === "image" ? ImageIcon : resource?.kind === "video" ? Video : resource?.kind === "audio" ? Music2 : resource?.kind === "text" ? FileText : Puzzle;
    async function downloadAttachment() {
        if (!resource || !attachment || downloading) return;
        const signal = AbortSignal.any([scope.signal, resource.signal]);
        setDownloading(true);
        try {
            const file = await readMediaBlob(attachment.storageKey, undefined, { signal });
            signal.throwIfAborted();
            saveAs(file, attachment.name);
        } catch {
            if (!signal.aborted) toast.error("无法下载原始模型，请检查模型文件是否仍在画布中", workbenchMessageOptions.error);
        } finally {
            setDownloading(false);
        }
    }

    return <ReferenceCard title={node.title} onRemove={onRemove} style={{ borderColor: theme.toolbar.border }}
        preview={signal => <ReferencePreview node={node} resource={resource} scope={scope} signal={signal} />}
        action={attachment && <button type="button" className="absolute bottom-0 right-0 grid size-5 place-items-center rounded-md border hover:opacity-80 disabled:opacity-50" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }} aria-label="下载原始模型" title={`下载原始模型 · ${attachment.name}`} disabled={downloading} onMouseDown={event => event.stopPropagation()} onClick={event => {
            event.stopPropagation();
            void downloadAttachment();
        }}><Download className="size-3" /></button>}>
        {thumbnail && thumbnail !== failed ? <img src={thumbnail} alt="" onError={() => setFailed(thumbnail)} className="size-full object-contain" /> : <Icon className="size-4 opacity-65" />}
    </ReferenceCard>;
}

function ReferencePreview({ node, resource, scope, signal }: { node: ReadonlyCanvasNode; resource: ReturnType<typeof readNodeResource>; scope: ScopeBinding; signal: AbortSignal }) {
    const [failed, setFailed] = useState<string>();
    const resourceSignal = resource?.signal;
    const playbackSignal = useMemo(() => resourceSignal ? AbortSignal.any([resourceSignal, scope.signal, signal]) : signal, [resourceSignal, scope.signal, signal]);
    const preview = resource?.kind === "image" ? previewUrlFor(resource.storageKey) : undefined;
    if (resource?.kind === "image") return <div className="w-72 space-y-2">
        {preview && preview !== failed ? <img src={preview} alt={node.title} onError={() => setFailed(preview)} className="max-h-52 w-full rounded-lg object-contain" /> : <div className="grid h-32 place-items-center"><ImageIcon className="size-6 opacity-50" /></div>}
        <button type="button" className="rounded-md px-2 py-1 text-xs hover:bg-black/5 dark:hover:bg-white/10" onClick={() => {
            void executeCommand(nodePreviewImage, { nodeId: node.id }, { scope, signal: resource.signal }).catch((error) => {
                if (!scope.signal.aborted && !resource.signal.aborted && !(error instanceof PluginError && ["PLUGIN_INACTIVE", "PLUGIN_SCOPE_CLOSED", "PLUGIN_PROJECT_CHANGED"].includes(error.code))) void toast.error(getPluginErrorMessage(error), workbenchMessageOptions.error);
            });
        }}>查看原图</button>
    </div>;
    if ((resource?.kind === "video" || resource?.kind === "audio") && (resource.storageKey || resource.url)) return <MediaPlayer source={{ kind: resource.kind, storageKey: resource.storageKey, url: resource.url, signal: playbackSignal }} className={resource.kind === "video" ? "max-h-52 w-72 rounded-lg" : "w-72"} />;
    return <div className="max-h-52 w-72 overflow-auto whitespace-pre-wrap text-sm">{resource?.text || node.title || "暂无内容"}</div>;
}
