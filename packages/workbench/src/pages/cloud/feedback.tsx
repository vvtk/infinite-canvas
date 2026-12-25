import { useEffect, useState } from "react";
import { Download, Eye, RefreshCw } from "lucide-react";
import { Badge } from "@infinite-canvas/plugin-sdk/ui/badge";
import { Dialog, DialogContent, DialogTitle } from "@infinite-canvas/plugin-sdk/ui/dialog";
import { feedbackStatuses, feedbackTypes, type DiagnosticSummary, type FeedbackStatus, type FeedbackType } from "@infinite-canvas/shared/feedback";
import { adminRequest, queryPath } from "../../services/cloud/admin";
import { AdminDrawer, AdminTable } from "./admin-controls";
import { Button, Status, fieldClass, useAction, useCloudQuery } from "./ui";

type Feedback = {
    id: string; createdAt: string; userId: string; userName: string;
    title: string; type: FeedbackType; status: FeedbackStatus; diagnostics: DiagnosticSummary | null;
};
type Row = Feedback & { imageCount: number; expired: boolean };
type Attachment = { id: string; mime: string; expired: boolean; expiresAt: string };
type Detail = Feedback & { description: string; contact: string; version: string; platform: string; arch: string; attachments: Attachment[] };

function diagnosticLabel(logs: DiagnosticSummary | null) {
    if (!logs) return "—";
    if (!logs.count) return logs.incomplete ? "读取失败" : "无记录";
    return `${logs.count} 条${logs.incomplete ? " · 部分读取" : ""}${logs.truncated ? " · 已截取" : ""}`;
}

export function FeedbackPage() {
    const [type, setType] = useState("");
    const [status, setStatus] = useState("");
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    const [selected, setSelected] = useState<string>();
    const query = useCloudQuery<{ items: Row[]; total: number }>(queryPath("/admin/feedback", {
        type: type || undefined, status: status || undefined, page, pageSize,
    }));
    const total = query.data?.total;
    useEffect(() => {
        if (total !== undefined && page > 1 && (page - 1) * pageSize >= total) setPage(Math.max(1, Math.ceil(total / pageSize)));
    }, [page, pageSize, total]);

    return <section className="space-y-4 rounded-2xl bg-card p-5">
        <div className="flex flex-wrap items-center gap-3">
            <h1 className="mr-auto font-semibold">需求反馈</h1>
            <select className={`${fieldClass} !w-auto`} aria-label="反馈类型" value={type} onChange={event => { setType(event.target.value); setPage(1); }}>
                <option value="">全部类型</option>
                {feedbackTypes.map(value => <option key={value}>{value}</option>)}
            </select>
            <select className={`${fieldClass} !w-auto`} aria-label="处理状态" value={status} onChange={event => { setStatus(event.target.value); setPage(1); }}>
                <option value="">全部状态</option>
                {feedbackStatuses.map(value => <option key={value}>{value}</option>)}
            </select>
            <Button variant="ghost" size="icon" onClick={query.refresh} aria-label="刷新反馈"><RefreshCw /></Button>
        </div>
        <Status {...query} />
        {total === 0 ? <p className="py-12 text-center text-sm text-muted-foreground">暂无符合条件的反馈</p> : null}
        {!!total && <AdminTable items={query.data?.items ?? []} rowKey={row => row.id} minWidth="min-w-[960px]" pagination={{
            current: page, pageSize, total, onChange: (next, size) => { setPage(size === pageSize ? next : 1); setPageSize(size); },
        }} columns={[
            { title: "提交时间", render: (_, row) => new Date(row.createdAt).toLocaleString() },
            { title: "用户", render: (_, row) => <span title={row.userId}>{row.userName}</span> },
            { title: "反馈类型", render: (_, row) => row.type },
            { title: "标题", render: (_, row) => <div className="max-w-72 truncate" title={row.title}>{row.title}</div> },
            { title: "截图", render: (_, row) => row.imageCount ? `${row.imageCount} 张${row.expired ? " · 已过期" : ""}` : "—" },
            { title: "日志", render: (_, row) => row.expired && row.diagnostics?.count ? "已过期" : diagnosticLabel(row.diagnostics) },
            { title: "状态", render: (_, row) => <Badge variant={row.status === "待处理" ? "default" : "secondary"}>{row.status}</Badge> },
            { title: "操作", render: (_, row) => <Button variant="ghost" size="sm" onClick={() => setSelected(row.id)}><Eye />详情</Button> },
        ]} />}
        <AdminDrawer wide title="反馈详情" open={!!selected} onClose={() => setSelected(undefined)}>
            {selected && <FeedbackDetails key={selected} id={selected} refresh={query.refresh} />}
        </AdminDrawer>
    </section>;
}

function FeedbackDetails({ id, refresh }: { id: string; refresh: () => void }) {
    const detail = useCloudQuery<Detail>(`/admin/feedback/${id}`);
    const { busy, run } = useAction(() => { detail.refresh(); refresh(); });
    const [preview, setPreview] = useState<Attachment>();
    const item = detail.data;
    if (!item) return <Status {...detail} />;
    const images = item.attachments.filter(file => file.mime !== "text/plain");
    const log = item.attachments.find(file => file.mime === "text/plain");
    const url = (file: Attachment) => `/api/admin/feedback/${id}/attachments/${file.id}`;
    const attachment = item.attachments[0];
    const platform = item.platform === "darwin" ? "macOS" : item.platform === "win32" ? "Windows" : item.platform;
    return <div className="space-y-5 text-sm break-words">
        <Status {...detail} />
        <div className="flex items-center justify-between gap-3">
            <Badge variant="secondary">{item.type}</Badge>
            <label className="flex items-center gap-2">处理状态
                <select className={`${fieldClass} !w-auto`} value={item.status} disabled={busy || detail.loading}
                    onChange={event => { const status = event.target.value; void run(() => adminRequest(`/feedback/${id}`, { status }, "PATCH")); }}>
                    {feedbackStatuses.map(value => <option key={value}>{value}</option>)}
                </select>
            </label>
        </div>
        <section className="space-y-2">
            <h2 className="text-base font-semibold">{item.title}</h2>
            <p className="text-muted-foreground" title={item.userId}>{item.userName} · {new Date(item.createdAt).toLocaleString()}</p>
            <p className="text-xs text-muted-foreground">桌面版 {item.version} · {platform} {item.arch}</p>
        </section>
        <p className="rounded-xl bg-muted p-4 whitespace-pre-wrap select-text">{item.description}</p>
        <p className="select-text">联系方式：{item.contact || "未填写"}</p>
        {attachment && <p className="text-xs text-muted-foreground">{attachment.expired ? "附件已过期" : `附件保留至 ${new Date(attachment.expiresAt).toLocaleString()}`}</p>}
        {!!images.length && <section className="space-y-2">
            <h3 className="font-medium">截图（{images.length}）</h3>
            {!attachment.expired && <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {images.map((file, index) => <div key={file.id} className="rounded-lg border p-1">
                    <button type="button" className="block w-full" onClick={() => setPreview(file)} aria-label={`放大截图 ${index + 1}`}>
                        <img alt={`反馈截图 ${index + 1}`} src={url(file)} className="h-28 w-full rounded object-contain" />
                    </button>
                    <Button variant="ghost" size="sm" asChild><a href={url(file)} download={`截图-${index + 1}.${file.mime.split("/")[1]}`}><Download />下载截图</a></Button>
                </div>)}
            </div>}
        </section>}
        {item.diagnostics && <section className="space-y-2">
            <h3 className="font-medium">诊断日志 · {diagnosticLabel(item.diagnostics)}</h3>
            {log && !log.expired && <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={() => setPreview(log)}><Eye />查看日志</Button>
                <Button variant="ghost" size="sm" asChild><a href={url(log)} download={`反馈诊断-${id}.txt`}><Download />下载日志</a></Button>
            </div>}
        </section>}
        {preview && <Dialog open onOpenChange={open => { if (!open) setPreview(undefined); }}>
            <DialogContent aria-describedby={undefined} className="max-h-[90dvh] sm:max-w-4xl">
                <DialogTitle>{preview.mime === "text/plain" ? "诊断日志" : "截图预览"}</DialogTitle>
                {preview.mime === "text/plain" ? <LogPreview feedbackId={id} attachmentId={preview.id} />
                    : <img className="max-h-[70dvh] w-full object-contain" src={url(preview)} alt="反馈截图" />}
            </DialogContent>
        </Dialog>}
    </div>;
}

function LogPreview({ feedbackId, attachmentId }: { feedbackId: string; attachmentId: string }) {
    const query = useCloudQuery<{ text: string }>(`/admin/feedback/${feedbackId}/attachments/${attachmentId}?preview=1`);
    return query.data ? <pre className="max-h-[70dvh] overflow-auto text-xs select-text">{query.data.text}</pre> : <Status {...query} />;
}
