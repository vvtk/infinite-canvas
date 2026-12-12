import { useEffect, useState, type InputHTMLAttributes } from "react";
import { clipDuration, visualSegments, type Timeline, type TextClip, type MediaClip, type AudioClip } from "@infinite-canvas/video-runtime/timeline";
import { readTimeline } from "../lib/timeline";
import { useEditor, useTransport } from "./editor-context";

function CommitInput({ label, value, onCommit, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> & { label: string; value: string | number; onCommit(value: string): void }) {
    const [draft, setDraft] = useState(String(value));
    useEffect(() => setDraft(String(value)), [value]);
    return <label>{label}<input {...props} value={draft} onChange={event => setDraft(event.target.value)} onBlur={() => {
        if (draft !== String(value)) onCommit(draft);
        setDraft(String(value));
    }} onKeyDown={event => {
        if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
        if (event.key === "Escape") { event.stopPropagation(); setDraft(String(value)); }
    }} /></label>;
}

export function ClipInspector() {
    const { timeline, session, report } = useEditor();
    const selected = useTransport(value => value.selected);
    const busy = useTransport(value => value.busy);
    const visual = visualSegments(timeline).find(item => item.clip.id === selected);
    const audio = timeline.audio.find(clip => clip.id === selected);
    const text = timeline.text.find(clip => clip.id === selected);
    const clip = visual?.clip ?? audio ?? text;
    const [draftText, setDraftText] = useState("");
    useEffect(() => setDraftText(text?.text ?? ""), [text?.id, text?.text]);
    if (!clip) return null;
    const asset = timeline.assets.find(item => item.id === ("assetId" in clip ? clip.assetId : ""));
    const start = visual?.start ?? (audio ?? text)!.start;
    const duration = text ? text.duration : clipDuration(visual?.clip ?? audio!);
    const commit = (patch: Partial<MediaClip & AudioClip & TextClip>) => {
        if (busy) return;
        const current = session.getSnapshot().timeline;
        const replace = <T extends { id: string }>(clips: T[]) => clips.map(item => item.id === selected ? { ...item, ...patch } : item);
        const next: Timeline = { ...current, visual: replace(current.visual), audio: replace(current.audio), text: replace(current.text) };
        try { session.commit(readTimeline(next)); } catch { report(new Error("请输入有效的片段区间或样式，时间不能超出素材范围")); }
    };
    const number = (label: string, value: number, action: (value: number) => void, props: InputHTMLAttributes<HTMLInputElement> = {}) => <CommitInput key={label} type="number" step="0.001" min={0} {...props} label={label} value={value} disabled={busy} onCommit={value => { if (value.trim() && Number.isFinite(Number(value))) action(Number(value)); else report(new Error("请输入有效数字")); }} />;
    return <fieldset disabled={busy} className="ve-inspector" aria-label="片段属性">
        <span className="ve-muted">{text ? text.subtitle ? "字幕" : "文本" : asset?.name}</span>
        {!visual && number("起点（秒）", start, value => commit({ start: value }))}
        {number("时长（秒）", duration, value => text ? commit({ duration: value }) : commit({ out: (clip as MediaClip).in + value }))}
        {!text && <>
            {number("素材入点", (clip as MediaClip).in, value => commit({ in: value }))}
            {number("音量", (clip as MediaClip).volume, value => commit({ volume: value }), { min: 0, max: 1, step: 0.05 })}
            <label><input type="checkbox" checked={(clip as MediaClip).muted} onChange={event => commit({ muted: event.target.checked })} />静音</label>
        </>}
        {text && <>
            <label>内容<textarea rows={2} value={draftText} onChange={event => setDraftText(event.target.value)} onBlur={() => { if (draftText !== text.text) commit({ text: draftText }); }} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setDraftText(text.text); } }} /></label>
            <label><input type="checkbox" checked={text.subtitle} onChange={event => commit({ subtitle: event.target.checked })} />字幕</label>
            {number("字号", text.style.fontSize, value => commit({ style: { ...text.style, fontSize: value } }), { step: 1 })}
            {number("X %", text.style.x * 100, value => commit({ style: { ...text.style, x: value / 100 } }), { max: 100, step: 1 })}
            {number("Y %", text.style.y * 100, value => commit({ style: { ...text.style, y: value / 100 } }), { max: 100, step: 1 })}
            <CommitInput type="color" label="颜色" value={text.style.color} onCommit={value => commit({ style: { ...text.style, color: value } })} />
            <CommitInput type="color" label="描边" value={text.style.stroke} onCommit={value => commit({ style: { ...text.style, stroke: value } })} />
            {number("描边宽度", text.style.strokeWidth, value => commit({ style: { ...text.style, strokeWidth: value } }), { step: 1 })}
            <label>对齐<select value={text.style.align} onChange={event => commit({ style: { ...text.style, align: event.target.value as TextClip["style"]["align"] } })}>{[["left", "左对齐"], ["center", "居中"], ["right", "右对齐"]].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        </>}
    </fieldset>;
}
