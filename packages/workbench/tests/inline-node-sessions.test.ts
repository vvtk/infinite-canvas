import assert from "node:assert/strict";
import { test } from "node:test";
import { nodes } from "@infinite-canvas/plugin-sdk/builtin";
import type { CanvasNodeDefinition } from "@infinite-canvas/plugin-sdk";
import { createInlineNodeSessions } from "../src/pages/canvas/hooks/inline-node-sessions";

const definition: CanvasNodeDefinition = {
    type: "test:editor", title: "编辑器", icon: null, panelPresentation: "fullscreen", defaultSize: { width: 320, height: 200 }, inlinePanel: true,
};

test("宿主节点扩展点接受全屏节点的内联面板声明", () => {
    assert.equal(nodes.schema.parse(definition).inlinePanel, true);
});

test("画布锚点卸载、重挂及打开全屏共享同一节点会话", () => {
    const project = new AbortController();
    const sessions = createInlineNodeSessions(project.signal);
    const target = {} as HTMLElement;
    sessions.update("cad", definition, { target });
    const draft = sessions.getSnapshot().get("cad")!;
    assert.equal(draft.active, false);
    sessions.update("cad", definition, { active: true });
    sessions.update("cad", definition, { target: null });
    assert.equal(sessions.getSnapshot().get("cad")?.active, true);
    sessions.update("cad", definition, { target });
    const returned = sessions.getSnapshot().get("cad")!;
    assert.equal(returned.signal, draft.signal);
    assert.equal(returned.version, draft.version);
    assert.equal(returned.target, target);
    assert.equal(returned.signal.aborted, false);
});

test("结束、删除或替换的会话取消，旧回执不能关闭新会话", () => {
    const project = new AbortController();
    const sessions = createInlineNodeSessions(project.signal);
    sessions.update("cad", definition, { active: true });
    sessions.update("sketchup", definition, { active: true });
    const cad = sessions.getSnapshot().get("cad")!;
    const sketchup = sessions.getSnapshot().get("sketchup")!;
    sessions.remove("cad", cad.signal);
    assert.equal(cad.signal.aborted, true);
    assert.equal(sketchup.signal.aborted, false);
    sessions.update("cad", definition, { active: true });
    const reopened = sessions.getSnapshot().get("cad")!;
    sessions.remove("cad", cad.signal);
    assert.equal(sessions.getSnapshot().get("cad"), reopened);
    sessions.update("sketchup", { ...definition }, { active: true });
    const replaced = sessions.getSnapshot().get("sketchup")!;
    assert.equal(sketchup.signal.aborted, true);
    project.abort();
    assert.equal(reopened.signal.aborted, true);
    assert.equal(replaced.signal.aborted, true);
    sessions.update("new", definition, { active: true });
    assert.equal(sessions.getSnapshot().has("new"), false);
});

test("无锚点的委派后台激活，只发送一次，等待回执后在原会话续做", async () => {
    const project = new AbortController();
    const sessions = createInlineNodeSessions(project.signal);
    const input = { nodeId: "cad", prompt: "描图" };
    const pending = sessions.delegate(definition, input, project.signal);
    const record = sessions.getSnapshot().get("cad")!;
    assert.equal(record.active, true);
    assert.equal(record.target, null);
    const manual = record.enqueue(project.signal);
    const queued = sessions.delegate(definition, input, project.signal, "delegate:second");
    const last = record.enqueue(project.signal);
    let calls = 0;
    record.delegation!.start(async request => {
        assert.deepEqual(request, input);
        calls++;
        return { status: "paused", summary: "缺少定标尺寸" };
    });
    record.delegation!.start(async () => { calls++; return { status: "answered", summary: "重复" }; });
    assert.equal((await pending).status, "paused");
    assert.equal(calls, 1);
    await manual.wait();
    assert.equal(sessions.getSnapshot().get("cad")?.delegation, undefined);
    const waitForJob = () => new Promise<void>(resolve => {
        if (sessions.getSnapshot().get("cad")?.delegation) return resolve();
        const unsubscribe = sessions.subscribe(() => {
            if (!sessions.getSnapshot().get("cad")?.delegation) return;
            unsubscribe();
            resolve();
        });
    });
    manual.release();
    await waitForJob();
    sessions.getSnapshot().get("cad")!.delegation!.start(async (_, __, threadId) => {
        assert.equal(threadId, "delegate:second");
        return { status: "saved", summary: "第二个会话" };
    });
    assert.equal((await queued).summary, "第二个会话");
    await last.wait();
    last.release();
    const resume = sessions.delegate(definition, { ...input, resume: true, prompt: "宽 6400 毫米" }, project.signal);
    await waitForJob();
    const next = sessions.getSnapshot().get("cad")!;
    assert.equal(next.signal, record.signal);
    next.delegation!.start(async request => {
        assert.equal(request.resume, true);
        return { status: "saved", summary: request.prompt, fileName: "平面.dxf" };
    });
    assert.equal((await resume).fileName, "平面.dxf");
    assert.equal(sessions.getSnapshot().get("cad")?.delegation, undefined);
});

test("加载时停止、加载失败、删除节点和销毁项目均解除委派等待", async () => {
    const project = new AbortController();
    const sessions = createInlineNodeSessions(project.signal);
    const input = { nodeId: "model", prompt: "建模" };
    const caller = new AbortController();
    const cancelled = sessions.delegate(definition, input, caller.signal);
    const old = sessions.getSnapshot().get("model")!.delegation!;
    caller.abort();
    await assert.rejects(cancelled, { name: "AbortError" });
    const failed = sessions.delegate(definition, input, project.signal);
    old.start(async () => assert.fail("已取消的委派不应执行"));
    sessions.getSnapshot().get("model")!.delegation!.fail("查看器加载失败");
    assert.equal((await failed).status, "failed");
    for (const remove of [true, false]) {
        const pending = sessions.delegate(definition, input, project.signal);
        const record = sessions.getSnapshot().get("model")!;
        let active: AbortSignal | undefined;
        record.delegation!.start(async (_, signal) => {
            active = signal;
            await new Promise(resolve => signal.addEventListener("abort", resolve));
            return { status: "saved", summary: "迟到的回执" };
        });
        if (remove) sessions.remove("model", record.signal);
        else project.abort();
        await assert.rejects(pending, { name: "AbortError" });
        assert.ok(active?.aborted);
    }
});
