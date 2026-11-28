import { useEffect, useRef, useState } from "react";
import { Navigate, useBeforeUnload, useBlocker, useLocation, useNavigate, useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Download, Save, Settings2, Upload } from "lucide-react";
import { saveAs } from "file-saver";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Switch } from "@infinite-canvas/plugin-sdk/ui/switch";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";
import type { WorkArchive } from "@infinite-canvas/shared/work-archive";
import { adminRequest, fetchAdminTutorial, uploadPublicFile, type LibraryItem } from "@workbench/services/cloud/admin";
import { cloudSessionKey, useCloudSession } from "@workbench/services/cloud/runtime";
import { graphFromArchive, graphFromWorkflow, readTutorialArchive, saveTutorial, workflowFromGraph } from "@workbench/services/cloud/tutorial-workflow-editor";
import type { CanvasGraph } from "@infinite-canvas/shared/canvas/schema/canvas";
import { storage } from "@workbench/services/storage/runtime";
import { AdminConfirm } from "@workbench/pages/cloud/admin-controls";
import { Button, Field, Input, fieldClass } from "@workbench/pages/cloud/ui";
import { resetWorkflowDraftNodes } from "@workbench/lib/canvas/tutorial-workflow";
import { CanvasSessionView } from "./project";
import { newWorkflowDraft, openWorkflowDraft, workflowDraftKey, type WorkflowDetails, type WorkflowDraft } from "./workflow-draft";

const adminPath = "/admin/tutorials";
const errorMessage = (error: unknown) => error instanceof Error ? error.message : "操作失败";
const errorStatus = (error: unknown) => typeof error === "object" && error && "status" in error ? error.status : undefined;

async function draftFromTutorial(item: LibraryItem | undefined, signal: AbortSignal) {
    const source = item?.data.workflow ? await graphFromWorkflow(item.data.workflow, signal) : undefined;
    return newWorkflowDraft(source?.graph ?? { nodes: [], connections: [] }, source?.media ?? [], item);
}

export default function CanvasWorkflowPage() {
    const session = useCloudSession();
    const { id } = useParams<{ id: string }>();
    if (!session?.userId || !session.admin) return <Navigate to="/" replace />;
    return <WorkflowEditor key={JSON.stringify([cloudSessionKey(), id])} userId={session.userId} id={id} />;
}

function WorkflowEditor({ userId, id }: { userId: string; id?: string }) {
    const navigate = useNavigate();
    const location = useLocation();
    const client = useQueryClient();
    const handoff = useRef((location.state as { workflow?: WorkflowDetails } | null)?.workflow);
    const [opened, setOpened] = useState<{ editor: ReturnType<typeof openWorkflowDraft>; project: WorkflowDraft["project"]; signal: AbortSignal }>();
    const [error, setError] = useState("");
    const [localError, setLocalError] = useState("");
    const [conflict, setConflict] = useState(false);
    const [dirty, setDirty] = useState(false);
    const [title, setTitle] = useState("");
    const [busy, setBusy] = useState(false);
    const [reload, setReload] = useState(0);
    const replacement = useRef<WorkflowDraft>(undefined);
    const [fitRequest, requestFit] = useState<number>();
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [importOpen, setImportOpen] = useState(false);
    const [archive, setArchive] = useState<WorkArchive>();
    const [jsonFile, setJsonFile] = useState<File>();
    const [documentId, setDocumentId] = useState("");
    const [resetOpen, setResetOpen] = useState(false);
    const allowLeave = useRef(false);
    const pending = useRef(false);
    const draftKey = workflowDraftKey(userId, id);
    const blocker = useBlocker(({ currentLocation, nextLocation }) => !allowLeave.current && (dirty || pending.current) && currentLocation.pathname !== nextLocation.pathname);
    useBeforeUnload(event => {
        if (allowLeave.current || !dirty && !pending.current) return;
        event.preventDefault();
        event.returnValue = "";
    });

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        let editor: ReturnType<typeof openWorkflowDraft> | undefined;
        setError("");
        setConflict(false);
        setLocalError("");
        const notify = (draft: WorkflowDraft, failure?: string) => {
            setDirty(draft.dirty);
            setTitle(draft.data.title);
            setLocalError(failure ?? "");
        };
        void (async () => {
            let draft = replacement.current;
            if (!draft) {
                const permission = await adminRequest<{ userId: string }>("/session", undefined, "GET", signal);
                if (permission.userId !== userId) throw new Error("当前管理员账号已变化，请重新打开编辑页");
                const [item, cached] = await Promise.all([
                    id ? fetchAdminTutorial(id, signal) : undefined,
                    storage.preferences.getItem<WorkflowDraft>(draftKey),
                ]);
                signal.throwIfAborted();
                if (item && item.data.format !== "workflow" && !handoff.current && !cached?.dirty) throw new Error("这条教程尚未设置为节点流程，请从教程表单进入");
                if (cached?.dirty) {
                    draft = { ...cached, project: { ...cached.project, nodes: resetWorkflowDraftNodes(cached.project.nodes) } };
                    if (item && cached.base?.revision !== item.revision) setConflict(true);
                } else {
                    draft = await draftFromTutorial(item, signal);
                }
            }
            signal.throwIfAborted();
            const restoringDraft = draft.dirty;
            const transferred = handoff.current;
            if (transferred) draft = { ...draft, ...transferred, dirty: true };
            editor = openWorkflowDraft(draftKey, draft, signal, notify);
            notify(draft);
            if (transferred) {
                await editor.write(draft).catch(() => {});
                signal.throwIfAborted();
                handoff.current = undefined;
                void navigate(location.pathname, { replace: true, state: null });
            }
            requestFit(restoringDraft ? undefined : 0);
            setOpened({ editor, project: draft.project, signal });
            replacement.current = undefined;
        })().catch(reason => {
            if (signal.aborted) return;
            if ([401, 403].includes(Number(errorStatus(reason)))) void navigate("/", { replace: true });
            else setError(errorMessage(reason));
        });
        return () => {
            controller.abort();
            void editor?.session.close().catch(() => {});
        };
    }, [draftKey, id, location.pathname, navigate, reload, userId]);

    async function run(action: () => Promise<void>) {
        if (!opened || pending.current) return;
        pending.current = true;
        setBusy(true);
        setError("");
        try { await action(); }
        catch (reason) {
            if (opened.signal.aborted) return;
            if (errorStatus(reason) === 409) setConflict(true);
            setError(errorMessage(reason));
        } finally {
            pending.current = false;
            setBusy(false);
        }
    }

    if (!opened) return <div className="grid h-dvh place-items-center bg-background text-foreground"><div className="space-y-3 text-center">
        {error ? <><p role="alert" className="text-destructive">{error}</p><Button variant="outline" onClick={() => setReload(value => value + 1)}>重试</Button> <Button variant="ghost" onClick={() => void navigate(adminPath)}>返回教程管理</Button></> : <p role="status" className="text-muted-foreground">正在读取教程流程…</p>}
    </div></div>;

    const { editor, project, signal } = opened;
    const applyImport = async (graph: CanvasGraph, media: WorkflowDraft["media"], suggestedTitle?: string) => {
        signal.throwIfAborted();
        editor.session.transact([{ type: "replace_graph", graph }], { source: { kind: "ui" }, selection: { nodeIds: [], connectionId: null } });
        const known = new Map([...editor.draft.media, ...media].map(item => [item.storageKey, item]));
        await editor.write({ ...editor.draft, media: [...known.values()], data: { ...editor.draft.data, title: editor.draft.data.title || suggestedTitle || "" } });
        await editor.session.flush();
        requestFit(value => (value ?? 0) + 1);
        setImportOpen(false);
        setArchive(undefined);
        toast.success("流程已导入");
    };
    const readFile = (file: File) => run(async () => {
        setArchive(undefined);
        setJsonFile(undefined);
        if (file.name.toLowerCase().endsWith(".json")) {
            setJsonFile(file);
            return;
        }
        const next = await readTutorialArchive(file);
        signal.throwIfAborted();
        const entry = next.entries.find(item => item.kind === "canvas");
        setDocumentId(entry?.kind === "canvas" ? entry.document.id : "");
        setArchive(next);
    });
    const save = () => run(async () => {
        const { data, published, position, media, base } = editor.draft;
        if (!data.title.trim()) { setSettingsOpen(true); throw new Error("请输入教程标题"); }
        if (!Number.isFinite(position)) throw new Error("请输入有效的排序值");
        const revision = editor.session.getSnapshot().revision;
        const workflow = await workflowFromGraph(editor.draft.project, media, signal, true);
        if (editor.session.getSnapshot().revision !== revision) throw new Error("流程在保存过程中发生变化，请重新保存");
        await saveTutorial({ ...data, title: data.title.trim(), format: "workflow", workflow }, published, position, base, signal);
        allowLeave.current = true;
        try { await editor.remove(); }
        catch { toast.error("教程已保存，浏览器草稿清理失败"); }
        for (const queryKey of [["admin", "library", "tutorials"], ["library"], ["side-panel-tutorials"]]) void client.invalidateQueries({ queryKey });
        toast.success("教程流程已保存");
        await navigate(adminPath, { replace: true });
    });

    return <div className="flex h-dvh min-h-0 flex-col overflow-hidden bg-background text-foreground">
        <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void navigate(adminPath)}><ArrowLeft />返回教程管理</Button>
            <div className="min-w-24 flex-1 truncate px-2 text-sm font-medium">{title || "新教程流程"}{dirty && <span className="ml-2 font-normal text-muted-foreground">未保存</span>}</div>
            <Dialog open={importOpen} onOpenChange={open => { if (!pending.current) { setImportOpen(open); setArchive(undefined); setJsonFile(undefined); setError(""); } }}>
                <DialogTrigger asChild><Button variant="ghost" size="sm" disabled={busy}><Upload />导入</Button></DialogTrigger>
                <DialogContent data-canvas-shortcuts-ignore>
                    <DialogTitle>导入节点流程</DialogTitle>
                    <DialogDescription>导入会替换当前画布{dirty ? "，包括未保存的节点和连线" : ""}。新增媒体随流程保存上传。</DialogDescription>
                    <Field label="流程 JSON 或 v1 画布 ZIP"><Input type="file" accept=".json,.zip,application/json,application/zip" disabled={busy} onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void readFile(file); }} /></Field>
                    {jsonFile && <Button type="button" disabled={busy} onClick={() => void run(async () => {
                        const result = await graphFromWorkflow(JSON.parse(await jsonFile.text()), signal, editor.draft.media);
                        await applyImport(result.graph, result.media);
                        setJsonFile(undefined);
                    })}>替换为所选流程</Button>}
                    {archive && <>
                        <Field label="画布"><select className={fieldClass} value={documentId} disabled={busy} onChange={event => setDocumentId(event.target.value)}>{archive.entries.flatMap(entry => entry.kind === "canvas" ? [<option key={entry.document.id} value={entry.document.id}>{entry.document.title || "未命名画布"}</option>] : [])}</select></Field>
                        <Button type="button" disabled={busy || !documentId} onClick={() => void run(async () => {
                            const result = await graphFromArchive(archive, documentId, signal);
                            await applyImport(result.graph, [], result.title);
                        })}>替换为所选画布</Button>
                    </>}
                    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                </DialogContent>
            </Dialog>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void run(async () => {
                const workflow = await workflowFromGraph(editor.draft.project, editor.draft.media, signal, false);
                saveAs(new Blob([JSON.stringify(workflow, null, 2)], { type: "application/json" }), "tutorial-workflow.json");
            })}><Download />导出 JSON</Button>
            <Dialog open={settingsOpen} onOpenChange={open => { if (!pending.current) setSettingsOpen(open); }}>
                <DialogTrigger asChild><Button variant="ghost" size="sm" disabled={busy}><Settings2 />教程设置</Button></DialogTrigger>
                <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" data-canvas-shortcuts-ignore>
                    <DialogTitle>教程设置</DialogTitle>
                    <DialogDescription>这些设置随流程保存，可在教程管理查看。</DialogDescription>
                    {settingsOpen && <SettingsForm initial={editor.draft} signal={signal} onSave={details => {
                        void editor.write({ ...editor.draft, ...details, dirty: true });
                        setSettingsOpen(false);
                    }} />}
                </DialogContent>
            </Dialog>
            <Button size="sm" disabled={busy || conflict} onClick={() => void save()}><Save />{busy ? "处理中…" : "保存并返回"}</Button>
        </header>
        {conflict && <div className="flex items-center gap-3 border-b px-4 py-2 text-sm" role="alert">后台教程已更新，当前草稿仍保留。<Button variant="outline" size="sm" disabled={busy} onClick={() => setResetOpen(true)}>重新读取</Button></div>}
        {!importOpen && error && <p role="alert" className="px-4 py-2 text-sm text-destructive">{error}</p>}
        {localError && <p role="alert" className="px-4 py-2 text-sm text-destructive">{localError}</p>}
        <div className="relative min-h-0 flex-1" inert={busy || undefined}>
            <div className="absolute inset-0"><CanvasSessionView key={editor.session.id} session={editor.session} project={project} fitRequest={fitRequest} /></div>
        </div>
        <AdminConfirm title="离开流程编辑？" description="浏览器草稿会保留。" open={blocker.state === "blocked"} busy={busy} onClose={() => blocker.reset?.()} onConfirm={async () => {
            try { await editor.session.flush(); blocker.proceed?.(); }
            catch { blocker.reset?.(); setError("浏览器草稿保存失败，当前内容仍保留在编辑页"); }
        }} />
        <AdminConfirm title="重新读取后台教程？" description="当前浏览器草稿将被替换。" open={resetOpen} busy={busy} onClose={() => setResetOpen(false)} onConfirm={() => run(async () => {
            setResetOpen(false);
            const item = id ? await fetchAdminTutorial(id, signal) : undefined;
            const draft = await draftFromTutorial(item, signal);
            signal.throwIfAborted();
            await editor.remove();
            signal.throwIfAborted();
            replacement.current = draft;
            setOpened(undefined);
            setReload(value => value + 1);
        })} />
    </div>;
}

function SettingsForm({ initial, signal, onSave }: { initial: WorkflowDetails; signal: AbortSignal; onSave: (details: WorkflowDetails) => void }) {
    const [data, setData] = useState(initial.data);
    const [tags, setTags] = useState(data.tags.join("，"));
    const [published, setPublished] = useState(initial.published);
    const [position, setPosition] = useState(initial.position);
    const [uploading, setUploading] = useState(false);
    const change = (key: "title" | "description" | "coverUrl" | "category", value: string) => setData(current => ({ ...current, [key]: value }));
    return <form className="space-y-4" onSubmit={event => {
        event.preventDefault();
        if (!uploading && Number.isFinite(position)) onSave({ data: { ...data, tags: tags.split(/[,，\n]/).map(tag => tag.trim()).filter(Boolean) }, position, published });
    }}>
        <Field label="标题"><Input value={data.title} onChange={event => change("title", event.target.value)} /></Field>
        <Field label="说明"><Textarea rows={2} value={data.description} onChange={event => change("description", event.target.value)} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
            <Field label="分类"><Input value={data.category} onChange={event => change("category", event.target.value)} /></Field>
            <Field label="标签"><Input value={tags} onChange={event => setTags(event.target.value)} placeholder="以逗号分隔" /></Field>
        </div>
        <Field label="封面地址"><Input value={data.coverUrl} onChange={event => change("coverUrl", event.target.value)} /></Field>
        <Field label="上传封面"><Input type="file" accept="image/*" disabled={uploading} onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (!file) return;
            setUploading(true);
            void uploadPublicFile(file, signal).then(result => change("coverUrl", result.url)).catch(error => {
                if (!signal.aborted) toast.error(errorMessage(error));
            }).finally(() => setUploading(false));
        }} /></Field>
        <div className="grid items-center gap-4 sm:grid-cols-2">
            <Field label="排序"><Input type="number" required value={Number.isNaN(position) ? "" : position} onChange={event => setPosition(event.target.valueAsNumber)} /></Field>
            <label className="flex items-center gap-2 text-sm"><Switch checked={published} onCheckedChange={setPublished} />发布到公共库</label>
        </div>
        <div className="flex justify-end"><Button disabled={uploading}>应用设置</Button></div>
    </form>;
}
