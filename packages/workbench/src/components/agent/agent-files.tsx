import { createContext, useContext, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Download, FileText, FolderOpen, LoaderCircle, Plus, ZoomIn } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import type { AgentArtifact, ArtifactScope } from "@infinite-canvas/shared/agent-artifact";
import { exportSkp, localFile, packageFiles, readArtifact } from "@workbench/services/agent/artifacts";
import { localRequest } from "@workbench/services/agent/local";
import { requestArtifactImport } from "@workbench/stores/use-artifact-import";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";

export const ArtifactContext = createContext<ArtifactScope | undefined>(undefined);
function download(file: File) {
    const url = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.download = file.name;
    a.href = url;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
}
async function inlineImage(source: string) {
    if (!/^data:image\/(png|jpeg|gif|webp|avif);base64,/i.test(source)) throw Error("不支持的内嵌图片");
    const blob = await (await fetch(source)).blob();
    const bitmap = await createImageBitmap(blob);
    bitmap.close();
    return { file: new File([blob], `图片.${blob.type.slice(6)}`, { type: blob.type }) };
}
type Loaded = { file: File; location?: string; sourceScope?: ArtifactScope };
const managedFiles = new Map<string, File>();
function useObjectURL(file?: File) {
    const [url, setUrl] = useState<string>();
    useEffect(() => {
        if (!file) return;
        const value = URL.createObjectURL(file);
        setUrl(value);
        managedFiles.set(value, file);
        return () => { managedFiles.delete(value); URL.revokeObjectURL(value); };
    }, [file]);
    return url;
}
function FileActions({ file, location, scope, sourceScope, preview }: Loaded & { scope: ArtifactScope; preview?: File }) {
    const [dialog, show] = useState<"preview" | "canvas">();
    const [busy, setBusy] = useState(false);
    const navigate = useNavigate();
    const projects = useCanvasStore(state => dialog === "canvas" ? state.projects : undefined);
    const image = /^image\/(?!vnd)/.test(file.type), video = file.type.startsWith("video/"), audio = file.type.startsWith("audio/");
    const model = /\.(dxf|glb|skp)$/i.test(file.name);
    const pdf = file.type === "application/pdf";
    const text = /\.(txt|md|csv|json|xml|[jt]sx?|html?|css|py|sql|rs|java|go|c|cpp|h|yaml|yml|toml|sh|ps1|r|rb|vue|tsv)$/i.test(file.name);
    const [content, setContent] = useState<string>();
    useEffect(() => {
        if (!text || dialog !== "preview") return;
        let active = true;
        void file.text().then(value => { if (active) setContent(value); }, () => { if (active) setContent("无法预览，请下载原件查看"); });
        return () => { active = false; };
    }, [file, text, dialog]);
    const url = useObjectURL(image || video || audio || pdf ? file : undefined);
    const previewUrl = useObjectURL(preview);
    const [broken, setBroken] = useState(false);
    function insert(canvasId: string) {
        show(undefined);
        requestArtifactImport(canvasId, file, sourceScope);
        if (!scope.canvasId) navigate(`/canvas/${canvasId}`);
    }
    async function convert() {
        setBusy(true);
        try { download(await exportSkp(file, new AbortController().signal)); }
        catch (error) { toast.error(error instanceof Error ? error.message : "SKP 导出失败，原 GLB 仍可下载"); }
        finally { setBusy(false); }
    }
    return <span className="my-2 block min-w-0 rounded-xl border border-border p-2 text-sm text-foreground">
        {url && image && !broken && <button type="button" className="block w-full cursor-zoom-in" onClick={() => show("preview")}><img src={url} loading="lazy" alt={file.name} className="m-auto max-h-64 rounded-lg object-contain" onError={() => setBroken(true)} /></button>}
        {url && video && <video className="max-h-64 w-full rounded-lg" controls preload="metadata" src={url} onError={() => setBroken(true)} />}
        {url && audio && <audio className="w-full" controls preload="metadata" src={url} onError={() => setBroken(true)} />}
        {broken && <span className="text-xs text-muted-foreground">无法预览，请下载原件查看</span>}
        <span className="flex items-center gap-2 px-1 py-1.5"><FileText className="size-4 shrink-0"/><span className="truncate font-medium" title={file.name}>{file.name}</span>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{file.size < 1024 ? `${file.size} B` : file.size < 1048576 ? `${(file.size / 1024).toFixed(1)} KB` : `${(file.size / 1048576).toFixed(1)} MB`}</span></span>
        <span className="flex flex-wrap items-center gap-1">
            {((image && !broken) || pdf || text || preview) && <Button type="button" size="xs" variant="ghost" onClick={() => show("preview")}><ZoomIn />预览</Button>}
            <Button type="button" size="xs" variant="ghost" onClick={() => download(file)}><Download />下载</Button>
            {/\.glb$/i.test(file.name) && <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={convert}>{busy ? "正在导出…" : "导出 SKP"}</Button>}
            <Button type="button" size="xs" variant="ghost" onClick={() => scope.canvasId ? insert(scope.canvasId) : show("canvas")}><Plus />{model ? "添加到画布并编辑" : "添加到画布"}</Button>
            {location && window.canvasDesktop && <Button type="button" size="xs" variant="ghost" title="打开所在文件夹" aria-label="打开所在文件夹" onClick={() => void localRequest("artifact", { scope, location }).catch(() => toast.error("原文件位置不可用"))}><FolderOpen /></Button>}
        </span>
        <Dialog open={!!dialog} onOpenChange={open => { if (!open) show(undefined); }}><DialogContent className="max-h-[90vh] overflow-auto sm:max-w-3xl" aria-describedby={undefined}>
            <DialogTitle className="wrap-anywhere">{dialog === "canvas" ? "选择画布" : file.name}</DialogTitle>
            {dialog === "canvas" ? <><Button variant="outline" onClick={() => insert(useCanvasStore.getState().createProject())}>新建画布</Button>
                {projects?.map(p => <Button key={p.id} variant="ghost" onClick={() => insert(p.id)}>{p.title}</Button>)}</>
                : text ? <pre className="max-h-[70vh] overflow-auto whitespace-pre-wrap wrap-anywhere text-sm">{content ?? "正在读取…"}</pre>
                : pdf ? <><iframe title={file.name} sandbox="" className="h-[65vh] w-full" src={url} /><Button variant="outline" onClick={() => download(file)}>无法预览？下载 PDF</Button></>
                : <img src={previewUrl ?? url} className="max-h-[75vh] w-full object-contain" alt={file.name} />}
        </DialogContent></Dialog>
    </span>;
}

export function LinkedFile({ source }: { source: string }) {
    const scope = useContext(ArtifactContext);
    const [loaded, setLoaded] = useState<Loaded>();
    const [error, setError] = useState("");
    const inline = /^(?:data:|blob:)/i.test(source);
    const name = inline ? "内嵌图片" : source.split(/[\\/]/).pop();
    const { canvasId, threadId, pluginId, nodeId } = scope ?? {};
    useEffect(() => {
        if (!threadId) return;
        const controller = new AbortController();
        setLoaded(undefined); setError("");
        const managed = managedFiles.get(source);
        const sourceScope = { canvasId, threadId, pluginId, nodeId };
        const task = managed ? Promise.resolve({ file: managed }) : inline ? inlineImage(source)
            : localFile(sourceScope, source, controller.signal).then(result => ({ ...result, sourceScope }));
        task.then(result => { if (!controller.signal.aborted) setLoaded(result); }, reason => {
            if (!controller.signal.aborted) setError(inline ? "图片格式无效" : reason.message === "共享目录需要手动选择文件" ? reason.message : "文件不存在或不在当前项目授权目录");
        });
        return () => controller.abort();
    }, [canvasId, threadId, pluginId, nodeId, source, inline]);
    if (!scope) return <span>{name} · 未绑定对话</span>;
    if (loaded) return <span>{!inline && <span className="text-xs text-muted-foreground">当前磁盘文件 · 非历史快照</span>}<FileActions {...loaded} scope={scope} /></span>;
    if (!error) return <span role="status">正在核对 {name}…</span>;
    return <span className="wrap-anywhere text-sm text-muted-foreground">{name} · {error}
        {!inline && <Button type="button" size="xs" variant="ghost" onClick={() => {
            const picker = document.createElement("input"); picker.type = "file";
            picker.onchange = () => { const file = picker.files?.[0]; if (file?.name === name) setLoaded({ file }); else toast.error("请选择链接对应的同名文件"); };
            picker.click();
        }}>选择文件</Button>}
    </span>;
}

export function ArtifactList({ files, scope }: { files: AgentArtifact[]; scope: ArtifactScope }) {
    const [loaded, setLoaded] = useState<Map<string, File | null>>(new Map());
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        let disposed = false;
        for (const item of files) {
            if (loaded.has(item.id)) continue;
            void readArtifact(item).catch(() => null).then(file => {
                if (!disposed) setLoaded(state => new Map(state).set(item.id, file));
            });
        }
        return () => { disposed = true; };
    }, [files]);
    async function all() {
        setBusy(true);
        try { download(await packageFiles(await Promise.all(files.map(f => loaded.get(f.id) ?? readArtifact(f))))); }
        catch { toast.error("存在缺失文件或打包失败，请单独下载可用原件"); }
        finally { setBusy(false); }
    }
    return <div className="min-w-0 text-sm"><span className="font-medium">交付文件</span>
        {files.map(item => {
            const file = loaded.get(item.id);
            const preview = item.purpose === "source" && item.scope.nodeId ? files.find(p => p.messageId === item.messageId && p.scope.nodeId === item.scope.nodeId && p.purpose === "preview" && p.mime.startsWith("image/")) : undefined;
            return file ? <FileActions key={item.id} file={file} scope={scope} sourceScope={item.scope} location={item.location} preview={preview ? loaded.get(preview.id) ?? undefined : undefined} />
                : <p key={item.id} role="status" className="wrap-anywhere py-1 text-xs text-muted-foreground">{item.name} · {file === null ? "本机文件缺失或已损坏" : "正在读取…"}</p>;
        })}
        {files.length > 1 && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={all}>{busy ? <LoaderCircle className="animate-spin" /> : <Download />}下载全部 ZIP</Button>}
    </div>;
}
