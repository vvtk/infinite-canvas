import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NodeAgentTurn } from "../src/ui/agent-process";
import { createAgentParts, elapsedTime, nodeProgress } from "../src/agent-progress";

test("过程说明和最终答复按消息分段，原生操作原位更新，业务操作不重复", () => {
    const trace = createAgentParts({ read: "读取图纸" });
    trace.onProgress({ type: "text", phase: "commentary", text: "我会先" });
    trace.onProgress({ type: "text", phase: "commentary", text: "检查。" });
    trace.onProgress({ type: "tool", name: "read", id: "a", status: "running" });
    trace.onTool({ name: "read", id: 1, status: "done", input: {} });
    trace.onProgress({ type: "tool", name: "codex_command", id: "1", status: "running" });
    const running = trace.snapshot();
    assert.equal(nodeProgress("生成中", running, "绘制"), "正在执行命令…");
    assert.equal(nodeProgress("正在保存到节点", running), "正在保存到节点");
    trace.onProgress({ type: "tool", name: "codex_command", id: "1", status: "done" });
    trace.onProgress({ type: "step" });
    trace.onProgress({ type: "text", phase: "final_answer", text: "完成" });
    trace.finish("完成");
    assert.deepEqual(trace.snapshot().map(part => part.kind === "text" ? part.text : part.call.status), ["我会先检查。", "done", "done"]);
    assert.equal(nodeProgress("生成中", running), "正在执行命令…");
    assert.equal(elapsedTime(73999), "1分13秒");
});

test("未标阶段的多条消息只移除最后答复，审批与停止状态来自实际事件", () => {
    const trace = createAgentParts({});
    trace.onProgress({ type: "text", text: "准备处理" });
    trace.onProgress({ type: "step" });
    trace.onProgress({ type: "text", text: "已处理" });
    trace.finish("已处理");
    assert.equal(nodeProgress("生成中", trace.snapshot()), "准备处理");
    trace.onProgress({ type: "tool", name: "codex_approval", id: "a", status: "running" });
    assert.equal(nodeProgress("生成中", trace.snapshot()), "等待审批");
    const last = trace.snapshot("stopped").at(-1);
    assert.ok(last?.kind === "tool" && last.call.status === "stopped");
});


test("节点时间线运行时展开且不输出命令或密钥，结束后只露出结果和耗时，简单回答无空过程", () => {
    const trace = createAgentParts({});
    trace.onProgress({ type: "text", phase: "commentary", text: "先核对图纸。" });
    trace.onTool({ id: 1, name: "codex_command", status: "running", input: { command: "private-command", token: "private-token" } });
    const live = renderToStaticMarkup(createElement(NodeAgentTurn, { running: true, round: { startedAt: Date.now() }, parts: trace.snapshot(), labels: {} }));
    assert.match(live, /正在处理/);
    assert.match(live, /先核对图纸。.*正在执行命令/s);
    assert.doesNotMatch(live, /private-/);
    const round = { startedAt: 1000, endedAt: 74000, outcome: "done" as const };
    const props = { running: false, round, labels: {}, summary: "图纸已保存。" };
    const saved = renderToStaticMarkup(createElement(NodeAgentTurn, { ...props, parts: trace.snapshot() }));
    assert.match(saved, /已处理.*1分13秒.*图纸已保存。/s);
    assert.doesNotMatch(saved, /先核对图纸/);
    const simple = renderToStaticMarkup(createElement(NodeAgentTurn, props));
    assert.match(simple, /图纸已保存/);
    assert.doesNotMatch(simple, /已处理|button/);
});

test("专业插件复用宿主 Markdown，交付卡片独立于已收起过程", () => {
    const host = globalThis as typeof globalThis & { InfiniteCanvasRuntime?: unknown };
    const previous = host.InfiniteCanvasRuntime;
    host.InfiniteCanvasRuntime = {
        AgentMarkdown: ({ text }: { text: string }) => createElement("strong", null, text),
        ArtifactList: ({ scope }: { scope: { threadId: string } }) => createElement("aside", null, scope.threadId),
    };
    try {
        const html = renderToStaticMarkup(createElement(NodeAgentTurn, {
            scope: { threadId: "文件归属" }, artifacts: [{} as never], summary: "最终答复", labels: {}, running: false,
            round: { startedAt: 1, endedAt: 2, outcome: "done" }, parts: [{ kind: "text", text: "过程说明" }],
        }));
        assert.match(html, /<strong>最终答复<\/strong>.*<aside>文件归属<\/aside>/);
        assert.doesNotMatch(html, /过程说明/);
    } finally { host.InfiniteCanvasRuntime = previous; }
});
