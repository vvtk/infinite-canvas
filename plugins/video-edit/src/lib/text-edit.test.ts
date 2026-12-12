import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultTextStyle } from "@infinite-canvas/video-runtime/timeline";
import { addText, applyTextStyle, editText, emptyTimeline, ignoreEditShortcut, importSrt, readTimeline, textRows } from "./timeline.ts";
import { drawText, layoutText } from "./render-text.ts";
import { TimelineSession } from "./session.ts";

test("已有文字和新导入的 SRT 采用同一组默认字体选项", () => {
    const timeline = addText(emptyTimeline(), 0);
    const { x, y, fontSize, color, stroke, strokeWidth, align } = defaultTextStyle;
    const legacy = { ...timeline.text[0], style: { x, y, fontSize, color, stroke, strokeWidth, align } };
    assert.deepEqual(readTimeline({ ...timeline, text: [legacy] }).text[0].style, defaultTextStyle);
    assert.deepEqual(importSrt("1\n00:00:00,000 --> 00:00:03,000\n字幕\n")[0].style, defaultTextStyle);
});

test("文字编辑、应用全部分别撤销重做，不覆盖其他字幕的位置与区间", async () => {
    const source = addText(emptyTimeline(), 1);
    source.text.push(...importSrt("1\n00:00:05,000 --> 00:00:06,000\n第二段\n"));
    const id = source.text[0].id;
    const session = new TimelineSession(source, async () => {}, new AbortController().signal);
    const changed = editText(source, id, { text: "中文\n换行", style: { x: 0.2, y: 0.4, fontFamily: "思源宋体", bold: true, italic: true, underline: true, align: "right", color: "#cdecaf", stroke: "#ffaacc", strokeWidth: 4, fontSize: 60 } });
    session.commit(changed);
    session.commit(applyTextStyle(changed, id));
    const all = session.getSnapshot().timeline;
    assert.deepEqual(all.text[1], { ...source.text[1], style: { ...changed.text[0].style, x: 0.5, y: 0.85 } });
    session.undo();
    assert.deepEqual(session.getSnapshot().timeline, changed);
    session.undo();
    assert.deepEqual(session.getSnapshot().timeline, source);
    session.redo();
    session.redo();
    assert.deepEqual(session.getSnapshot().timeline, all);
    await session.flush();
});

test("中文换行、字体、对齐、描边和下划线使用预览的排版坐标绘制 PNG", () => {
    for (const align of ["left", "center", "right"] as const) {
        const recorded: unknown[][] = [];
        const context = {
            font: "", measureText: (text: string) => ({ width: text.length * 48 }), save() {}, restore() {},
            translate: (...args: number[]) => recorded.push(args), scale: (...args: number[]) => recorded.push(args),
            strokeText: (...args: unknown[]) => recorded.push(args), fillText: (...args: unknown[]) => recorded.push(args), fillRect: (...args: number[]) => recorded.push(args),
        } as unknown as CanvasRenderingContext2D;
        const clip = addText(emptyTimeline(), 0).text[0];
        clip.text = "中文换行\n好";
        Object.assign(clip.style, { x: 1, y: 1, align, bold: true, italic: true, underline: true, fontFamily: "思源黑体" });
        const box = layoutText(context, clip, 176, 1080);
        assert.deepEqual(box.lines.map(line => line.text), ["中文换", "行", "好"]);
        assert.match(box.font, /italic 700 48px .*思源黑体/);
        assert.equal(box.lines[1].x - box.lines[0].x, align === "left" ? 0 : align === "center" ? 48 : 96);
        assert.ok(box.left >= 0 && box.left + box.boxWidth * box.fit <= 176 && box.top + box.boxHeight * box.fit <= 1080);
        drawText(context, clip, 176, 1080);
        assert.deepEqual(recorded, [[box.left, box.top], [box.fit, box.fit], ...box.lines.flatMap(line => [
            [line.text, line.x, line.y + 30], [line.text, line.x, line.y + 30], [line.x, line.y + 57, line.width, 3],
        ])]);
    }
});

test("相邻字幕在同一行，时间重叠时另开一行，不更改绘制次序", () => {
    const { text } = addText(addText(addText(emptyTimeline(), 3), 0), 2);
    assert.deepEqual(textRows(text).map(row => row.map(clip => clip.start)), [[0, 3], [2]]);
    assert.deepEqual(text.map(clip => clip.start), [3, 0, 2]);
});

test("文字输入、样式字段和输入法组合期间隔离剪辑快捷键", () => {
    const target = (tag: string) => ({ closest: (selector: string) => selector.split(",").includes(tag) ? {} as Element : null }) as Pick<Element, "closest">;
    for (const tag of ["input", "select", "textarea", "[contenteditable=true]"]) assert.ok(ignoreEditShortcut(target(tag), false));
    assert.ok(ignoreEditShortcut(target("div"), true));
    assert.equal(ignoreEditShortcut(target("div"), false), false);
});
