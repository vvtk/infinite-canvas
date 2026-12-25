import { FileText, LoaderCircle, Plus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";
import { feedbackLimits as limits, feedbackTypes, screenshotTypes, type FeedbackDiagnostics, type FeedbackSubmission, type FeedbackType } from "@infinite-canvas/shared/feedback";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { APP_VERSION } from "@workbench/constant/env";
import { cloudRequest, CloudError } from "@workbench/features/llmroam/api";
import { getSession, loginAccount, useUserStore } from "@workbench/features/llmroam/session";
import { formatBytes } from "@workbench/lib/image-utils";
import { blobToDataUrl } from "@workbench/services/image-storage";

type Screenshot = { url: string; size: number; mime: string };
const required = <span className="mr-1 text-destructive" aria-hidden>*</span>;
const counter = "pointer-events-none absolute right-3 text-xs tabular-nums text-muted-foreground";

export function DesktopFeedback({ onClose, returnFocus }: { onClose: () => void; returnFocus: () => void }) {
    const user = useUserStore(state => state.user);
    const [type, setType] = useState<FeedbackType | "">("");
    const [title, setTitle] = useState("");
    const [description, setDescription] = useState("");
    const [contact, setContact] = useState("");
    const [images, setImages] = useState<Screenshot[]>([]);
    const [logs, setLogs] = useState<FeedbackDiagnostics>();
    const logFile = useMemo(() => logs?.text ? new Blob([logs.text]) : null, [logs]);
    const [preview, setPreview] = useState<string>();
    const [error, setError] = useState("");
    const [reading, setReading] = useState(false);
    const [sending, setSending] = useState(false);
    const picker = useRef<HTMLInputElement>(null);
    const submissionId = useRef("");
    const problem = type === "问题反馈";
    const waiting = problem && !logs;
    const changed = () => { submissionId.current = ""; setError(""); };

    useEffect(() => {
        if (!problem) return;
        const controller = new AbortController();
        fetch("/api/desktop/feedback/diagnostics", { signal: controller.signal, cache: "no-store" }).then(async response => {
            if (!response.ok) throw new Error();
            const result: FeedbackDiagnostics = await response.json();
            if (!controller.signal.aborted) setLogs(result);
        }).catch(() => {
            if (!controller.signal.aborted) setLogs({ count: 0, text: "", incomplete: true, truncated: false });
        });
        return () => controller.abort();
    }, [problem]);

    async function addImages(files: File[]) {
        if (sending || !files.length) return;
        if (reading) return setError("正在读取截图，请稍后再添加");
        if (images.length + files.length > limits.images) return setError("最多添加 6 张截图");
        if (files.some(file => !screenshotTypes.some(mime => mime === file.type))) return setError("请选择 PNG、JPEG 或 WebP 图片");
        if (files.some(file => file.size > limits.imageBytes)) return setError("每张截图不能超过 5 MiB");
        if ([...images, ...files].reduce((sum, file) => sum + file.size, 0) > limits.totalImageBytes) return setError("截图合计不能超过 15 MiB");
        setReading(true);
        try {
            const added: Screenshot[] = [];
            for (const file of files) {
                const bitmap = await createImageBitmap(file);
                bitmap.close();
                added.push({ url: await blobToDataUrl(file), size: file.size, mime: file.type });
            }
            changed();
            setImages(current => [...current, ...added]);
        } catch { setError("截图无法读取，本次选择的图片未添加，请检查图片是否损坏"); }
        finally { setReading(false); }
    }

    async function submit(event: FormEvent) {
        event.preventDefault();
        if (sending || reading || waiting) return;
        if (!user) return loginAccount();
        if (!type || !title.trim() || !description.trim()) return setError("请选择反馈类型，并填写标题和详细说明");
        const session = getSession();
        setSending(true);
        setError("");
        try {
            const { platform, arch } = window.canvasDesktop!;
            const payload: FeedbackSubmission = {
                submissionId: submissionId.current ||= crypto.randomUUID(), type, title, description, contact,
                version: APP_VERSION, platform, arch,
                images: images.map(image => ({ mime: image.mime, data: image.url.split(",")[1] })),
            };
            if (problem && logs) {
                const { count, incomplete, truncated } = logs;
                payload.diagnostics = { count, incomplete, truncated, data: logFile ? (await blobToDataUrl(logFile)).split(",")[1] : "" };
            }
            if (session.userId !== user.id || getSession().key !== session.key) return setError("账号已变化，请重新确认后提交");
            const result = await cloudRequest<{ id: string }>("/feedback", payload);
            if (!result?.id) throw new Error();
            toast.success("反馈提交成功，感谢你的反馈", workbenchMessageOptions.success);
            onClose();
        } catch (cause) {
            setError(cause instanceof CloudError ? cause.message : "未能确认提交结果，请检查登录状态和网络后重试");
        } finally { setSending(false); }
    }

    return <Dialog open onOpenChange={open => { if (!open && !sending) onClose(); }}>
        <DialogContent data-canvas-shortcuts-ignore data-canvas-no-zoom aria-busy={sending}
            className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden rounded-2xl p-0 text-foreground sm:max-w-[45rem] [-webkit-app-region:no-drag] aria-busy:[&>button]:hidden"
            onCloseAutoFocus={event => { event.preventDefault(); returnFocus(); }}
            onPointerDownOutside={event => event.preventDefault()}
            onDragOver={event => { event.preventDefault(); event.stopPropagation(); }}
            onDrop={event => { event.preventDefault(); event.stopPropagation(); void addImages(Array.from(event.dataTransfer.files)); }}
            onPaste={event => {
                event.stopPropagation();
                if (!event.clipboardData.files.length) return;
                event.preventDefault();
                void addImages(Array.from(event.clipboardData.files));
            }}>
            <DialogTitle className="px-12 py-4 text-center">提交反馈</DialogTitle>
            <DialogDescription className="sr-only">向平台管理员提交产品建议、功能需求、问题反馈或其他意见。</DialogDescription>
            <form className="flex min-h-0 flex-1 flex-col text-sm" noValidate onSubmit={submit} onChange={event => { if (event.target !== picker.current) changed(); }}>
                <fieldset disabled={sending} className="min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto px-6 py-3">
                    <div className="grid gap-2">
                        <label htmlFor="feedback-type">{required}反馈类型</label>
                        <Select value={type} disabled={sending} required onValueChange={value => {
                            if (value === type) return;
                            changed(); setLogs(undefined); setType(value as FeedbackType);
                        }}>
                            <SelectTrigger id="feedback-type" className="w-full data-[size=default]:h-9"><SelectValue placeholder="请选择反馈类型" /></SelectTrigger>
                            <SelectContent data-canvas-shortcuts-ignore className="w-[var(--radix-select-trigger-width)]">
                                {feedbackTypes.map(option => <SelectItem key={option} value={option}>{option}</SelectItem>)}
                            </SelectContent>
                        </Select>
                    </div>
                    <div className="grid gap-2">
                        <label htmlFor="feedback-title">{required}标题</label>
                        <div className="relative flex items-center">
                            <Input id="feedback-title" required value={title} onChange={event => setTitle(event.target.value)} maxLength={limits.title} placeholder="一句话概括你的需求或问题" className="h-9 pr-16" />
                            <span className={counter}>{title.length}/{limits.title}</span>
                        </div>
                    </div>
                    <div className="grid gap-2">
                        <label htmlFor="feedback-description">{required}详细说明</label>
                        <div className="relative">
                            <Textarea id="feedback-description" required className="field-sizing-fixed min-h-28 resize-y pb-7" value={description} maxLength={limits.description}
                                placeholder={problem ? "请描述操作步骤、实际结果和期望结果，方便我们复现问题" : "请描述背景、痛点或期望效果，便于平台评估"} onChange={event => setDescription(event.target.value)} />
                            <span className={`${counter} bottom-2`}>{description.length}/{limits.description}</span>
                        </div>
                    </div>
                    <div className="grid gap-2">
                        <label htmlFor="feedback-contact">联系方式（选填）</label>
                        <Input id="feedback-contact" className="h-9" value={contact} maxLength={limits.contact} onChange={event => setContact(event.target.value)} placeholder="邮箱或手机号，仅平台管理员可见" />
                    </div>
                    <div className="space-y-2">
                        <p>截图（选填）<span className="text-xs text-muted-foreground">最多 6 张，每张 5 MiB，合计 15 MiB</span></p>
                        <input hidden ref={picker} type="file" accept={screenshotTypes.join(",")} multiple onChange={event => {
                            void addImages(Array.from(event.target.files ?? [])); event.target.value = "";
                        }} />
                        <div className="flex flex-wrap gap-2">
                            {images.map((image, index) => <div key={index} className="relative size-20 rounded-lg border">
                                <button type="button" className="size-full rounded-lg" aria-label={`放大截图 ${index + 1}`} onClick={() => setPreview(image.url)}>
                                    <img alt={`截图 ${index + 1}`} src={image.url} className="size-full rounded-lg object-contain" />
                                </button>
                                <Button type="button" size="icon-xs" variant="secondary" className="absolute -top-1 -right-1 rounded-full" aria-label={`移除截图 ${index + 1}`}
                                    onClick={() => { changed(); setImages(images.filter((_, i) => i !== index)); }}><X /></Button>
                            </div>)}
                            {images.length < limits.images && <button type="button" disabled={reading} onClick={() => picker.current?.click()} aria-label="添加截图"
                                className="grid size-20 place-items-center rounded-lg border border-dashed border-input bg-muted/40 text-muted-foreground hover:bg-accent hover:text-foreground">
                                {reading ? <LoaderCircle className="size-4 animate-spin" /> : <Plus className="size-5" />}
                            </button>}
                        </div>
                        <p className="text-xs text-muted-foreground">支持选择、拖拽或粘贴 PNG、JPEG、WebP。附件保留 30 天。</p>
                    </div>
                    {problem && <section className="space-y-2 rounded-lg bg-muted/50 p-3" aria-live="polite">
                        <div className="flex items-center gap-2"><FileText className="size-4" />诊断日志
                            {!!logs?.count && <Button type="button" size="xs" variant="link" className="ml-auto" onClick={() => setPreview("logs")}>查看日志</Button>}
                        </div>
                        <p>{!logs ? "正在本机读取最近 7 天的诊断日志…" : logs.count ? `已收集最近 7 天的诊断日志 · ${logs.count} 条 · ${formatBytes(logFile?.size ?? 0)}`
                            : logs.incomplete ? "诊断日志读取失败，仍可提交反馈" : "最近 7 天没有诊断日志，仍可提交反馈"}</p>
                        {!!logs?.count && logs.incomplete && <p>部分日志无法读取或解析，已跳过。</p>}
                        {logs?.truncated && <p>日志超过 2 MiB，已截取最新完整记录。</p>}
                        <p className="text-xs leading-relaxed text-muted-foreground">提交问题反馈时将自动附带脱敏后的诊断日志，仅供平台管理员排查问题，附件保留 30 天。</p>
                    </section>}
                </fieldset>
                <div className="flex flex-wrap items-center justify-end gap-3 px-6 py-4">
                    {error && <p role="alert" className="w-full text-destructive">{error}</p>}
                    <span className="mr-auto min-w-0 truncate text-xs text-muted-foreground">{user ? `提交账号：${user.displayName || user.username}` : "登录后即可提交，已填写的内容会保留"}</span>
                    <Button type="button" variant="secondary" disabled={sending} onClick={onClose}>取消</Button>
                    <Button type="submit" disabled={sending || reading || waiting}>{sending ? "正在提交…" : user ? "提交反馈" : "登录"}</Button>
                </div>
            </form>
        </DialogContent>
        {preview && <Dialog open onOpenChange={open => { if (!open) setPreview(undefined); }}>
            <DialogContent data-canvas-shortcuts-ignore data-canvas-no-zoom aria-describedby={undefined} className="max-h-[90dvh] sm:max-w-4xl [-webkit-app-region:no-drag]">
                <DialogTitle>{preview === "logs" ? "诊断日志（已脱敏）" : "截图预览"}</DialogTitle>
                {preview === "logs" ? <pre className="max-h-[70dvh] overflow-auto text-xs select-text">{logs?.text}</pre>
                    : <img src={preview} alt="反馈截图" className="max-h-[70dvh] w-full object-contain" />}
            </DialogContent>
        </Dialog>}
    </Dialog>;
}
