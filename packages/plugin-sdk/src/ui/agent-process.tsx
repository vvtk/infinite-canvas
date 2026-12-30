import type { AgentArtifact, ArtifactScope } from "@infinite-canvas/shared/agent-artifact";
import { Suspense, type ComponentType, useEffect, useRef, useState, type ReactNode } from "react";
import type { QuestionRecord } from "@infinite-canvas/shared/agent-runtime";
import { displayReferences } from "@infinite-canvas/shared/agent-references";
import { Check, Copy, ClipboardPaste, CircleHelp, ChevronDown, CircleAlert, CircleStop, LoaderCircle } from "lucide-react";
import { elapsedTime, nativeLabels, type AgentOperation, type AgentPart, type AgentRound } from "../agent-progress";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./collapsible";

export function QuestionHistory({ record }: { record: QuestionRecord }) {
    return <Collapsible className="min-w-0 text-[17px] leading-7">
        <CollapsibleTrigger className="group flex items-center gap-1.5 rounded-md text-left opacity-55 hover:opacity-80 focus-visible:outline-ring">
            <CircleHelp size={17} />已询问 {record.entries.length} 个问题{record.source && ` · ${record.source}`}
            <ChevronDown size={16} className="group-data-[state=open]:rotate-180" />
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-3.5 pt-3 whitespace-pre-wrap wrap-anywhere">
            {record.entries.map((entry, i) => "hidden" in entry
                ? <div key={i} className="opacity-50">敏感问题，回答已隐藏</div>
                : <div key={i} className="space-y-0.5"><div className="opacity-55">{entry.question}</div>
                    {entry.options?.map((option, index) => <div key={index} className={entry.selected === index ? "rounded-md bg-accent px-2 text-accent-foreground" : "px-2 opacity-65"}>
                        {entry.selected === index && <Check className="mr-1 inline size-4" aria-label="已选择" />}{option.label}
                        {option.description && <div className="text-sm opacity-75">{option.description}</div>}
                    </div>)}
                    <div>{entry.answer === undefined ? "已跳过" : `${entry.selected === undefined ? "你的回答" : "你的选择"}：${entry.answer}`}</div></div>)}
        </CollapsibleContent>
    </Collapsible>;
}

export function AgentElapsed({ startedAt, endedAt }: Pick<AgentRound, "startedAt" | "endedAt">) {
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        if (endedAt !== undefined) return;
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [startedAt, endedAt]);
    return <span className="tabular-nums">{elapsedTime((endedAt ?? now) - startedAt)}</span>;
}

export function AgentProcess({ round, running, children }: { round: AgentRound; running: boolean; children: ReactNode }) {
    const title = running ? "正在处理" : round.outcome === "done" ? "已处理" : round.outcome === "paused" ? "待确认" : round.outcome === "failed" ? "处理失败" : "已停止";
    return <Collapsible key={title} defaultOpen={running || round.outcome !== "done"} className="min-w-0 text-sm">
        <CollapsibleTrigger className="group flex w-full items-center gap-1 border-b border-border/60 py-2 text-left text-muted-foreground hover:text-foreground focus-visible:outline-ring">
            {title}{(running || round.endedAt !== undefined) && <AgentElapsed {...round} />}
            <ChevronDown aria-hidden className="ml-auto size-4 group-data-[state=open]:rotate-180" />
        </CollapsibleTrigger>
        <CollapsibleContent className="min-w-0 space-y-3 pt-3">{children}</CollapsibleContent>
    </Collapsible>;
}

// 仅展示可以公开的业务字段，不将命令、文件内容、请求头或模型上下文直接打印出来。
const fields = new Set(["status", "ok", "exitCode", "count", "width", "height", "mode", "unit", "lineCount", "entityCount", "fileName", "saved", "savedToNode", "loaded", "segments", "meshes", "triangles", "nodeType", "error", "summary"]);
function details(value: unknown) {
    if (typeof value === "string") {
        try { value = JSON.parse(value); } catch { return; }
    }
    if (!value || typeof value !== "object") return;
    const payload = "result" in value && value.result && typeof value.result === "object" ? value.result : value;
    const entries = Object.entries(payload).filter(([key, field]) => fields.has(key) && (typeof field === "number" || typeof field === "boolean" ||
        typeof field === "string" && !/(?:bearer|api[_-]?key|password|secret|token|sk-|https?:|data:|[A-Z]:\\)/i.test(field)));
    if (entries.length) return JSON.stringify(Object.fromEntries(entries), null, 2);
}

export function AgentAction({ name, label, title, status, input, output, children, initiallyOpen }: Omit<AgentOperation, "id" | "input" | "output"> & { title?: string; input?: unknown; output?: unknown; children?: ReactNode; initiallyOpen?: boolean }) {
    const Icon = status === "running" ? LoaderCircle : status === "failed" ? CircleAlert : status === "stopped" ? CircleStop : Check;
    const action = label ?? nativeLabels[name] ?? "执行操作";
    const state = { running: "正在", done: "已", stopped: "已停止 · ", failed: "失败 · " }[status];
    const params = details(input), result = details(output);
    return <details open={initiallyOpen} className="group/action min-w-0 text-xs leading-6 text-muted-foreground">
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-sm text-left hover:text-foreground focus-visible:outline-ring">
            <Icon aria-hidden className={`size-3.5 shrink-0 ${status === "running" ? "motion-safe:animate-spin" : status === "failed" ? "text-destructive" : ""}`} />
            <span className="wrap-anywhere">{name === "codex_approval" ? (status === "running" ? "等待审批" : status === "done" ? "已批准" : status === "failed" ? "未批准" : "审批已停止") : title ?? `${state}${action}`}</span>
            <ChevronDown aria-hidden className="size-3.5 shrink-0 group-open/action:rotate-180" />
        </summary>
        {children}
        <div className="ml-1.5 max-h-64 overflow-auto border-l border-border pl-4">
            {params && <pre className="whitespace-pre-wrap wrap-anywhere">参数：{params}</pre>}
            {result && <pre className="whitespace-pre-wrap wrap-anywhere">结果：{result}</pre>}
            {!params && !result && <span>{action} · {{ running: "执行中", done: "已完成", failed: "未完成", stopped: "已停止" }[status]}</span>}
        </div>
    </details>;
}

export function AgentParts({ parts, renderText }: { parts: AgentPart[]; renderText?: (text: string) => ReactNode }) {
    return parts.map((part, index) => part.kind === "tool" ? <AgentAction key={`tool:${part.call.id}`} {...part.call} />
        : part.text.trim() && <div key={index} className="whitespace-pre-wrap wrap-anywhere leading-7">{renderText ? renderText(part.text) : part.text}</div>);
}

type MarkdownHost = {
    AgentMarkdown?: ComponentType<{ text: string; running: boolean; scope?: ArtifactScope }>;
    ArtifactList?: ComponentType<{ files: AgentArtifact[]; scope: ArtifactScope }>;
};

export function NodeAgentTurn({ artifacts, scope, round, parts = [], summary, running, labels }: {
    scope?: ArtifactScope; artifacts?: AgentArtifact[];
    round?: AgentRound; parts?: AgentPart[]; summary?: string; running: boolean; labels: Record<string, string>;
}) {
    const { AgentMarkdown: Markdown, ArtifactList } = (globalThis as { InfiniteCanvasRuntime?: MarkdownHost }).InfiniteCanvasRuntime ?? {};
    const renderAgentText = (text: string) => Markdown
        ? <Suspense fallback={text}><Markdown scope={scope} text={text} running={running} /></Suspense> : text;
    const tail = parts.at(-1);
    const liveAnswer = running && tail?.kind === "text" && tail.phase !== "commentary" ? tail.text : undefined;
    const process = liveAnswer !== undefined ? parts.slice(0, -1) : parts;
    const answer = liveAnswer ?? (round || !parts.some(part => part.kind === "text") ? summary : undefined);
    return <>
        {round && process.length > 0 ? <AgentProcess round={round} running={running}>
            <AgentParts parts={process} renderText={renderAgentText} />
        </AgentProcess> : !round && <AgentParts parts={parts.map(part => part.kind === "tool"
            ? { ...part, call: { ...part.call, label: labels[part.call.name] } } : part)} renderText={renderAgentText} />}
        {round?.questions?.map((record, i) => <QuestionHistory key={i} record={record} />)}
        {answer && <div className="whitespace-pre-wrap wrap-anywhere leading-7">{renderAgentText(answer)}</div>}
        {ArtifactList && scope && !!artifacts?.length && <Suspense fallback="正在读取交付文件…"><ArtifactList files={artifacts} scope={scope} /></Suspense>}
    </>;
}

export function useAgentFeed(visible: boolean, threadId?: string) {
    const ref = useRef<HTMLDivElement>(null);
    const follow = useRef(true);
    useEffect(() => { follow.current = true; }, [visible, threadId]);
    useEffect(() => {
        if (visible && follow.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
    });
    return { ref, onScroll() {
        const el = ref.current;
        if (el) follow.current = Math.ceil(el.scrollTop + el.clientHeight) >= el.scrollHeight;
    } };
}

export function Supplements({ items, insert }: { items: AgentRound["supplements"]; insert?(text: string): void }) {
    return items?.map(item => <p key={item.id} className="group/extra my-2 whitespace-pre-wrap break-words text-sm">
        <span className="text-xs text-muted-foreground">{item.unconfirmed ? "补充结果待核对" : "已补充到当前任务"} · </span>{displayReferences(item.text) || (item.documents?.length ? "" : "图片")}
        {item.documents?.map(doc => <span className="ml-1" key={doc.id}>{doc.name}</span>)}
        {item.text && <span className="ml-1 inline-flex gap-1 align-middle opacity-0 group-hover/extra:opacity-100 group-focus-within/extra:opacity-100">
            <button type="button" className="p-1" title="复制补充内容" aria-label="复制补充内容" onClick={() => void navigator.clipboard.writeText(displayReferences(item.text))}><Copy size={14}/></button>
            {insert && <button type="button" className="p-1" title="复制到输入框" aria-label="复制到输入框" onClick={() => insert(displayReferences(item.text))}><ClipboardPaste size={14}/></button>}
        </span>}
    </p>);
}
