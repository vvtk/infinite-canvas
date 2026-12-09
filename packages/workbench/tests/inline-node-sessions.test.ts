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
