import assert from "node:assert/strict";
import { test } from "node:test";
import type { CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import { attachCadSession, delegateCad, registerCadPanel } from "../src/agent/session";
import { runCadTask } from "../src/agent/task";
import type { CadRequest } from "../src/editor/bridge";

const line = { command: "line", params: { points: [[0, 0], [10, 20]] } };
const plan = { summary: "绘制线段", actions: [line, { command: "save" }, { command: "export", format: "pdf" }] };

function runtime(plan: unknown, approved: boolean) {
    const calls: string[] = [];
    const request: CadRequest = async <T,>(action: Parameters<CadRequest>[0]) => {
        calls.push(action.type);
        return { layers: ["A"] } as T;
    };
    return {
        calls, request,
        async generate(input: Parameters<Parameters<typeof runCadTask>[1]["generate"]>[0]) {
            assert.match(input.prompt, /"layers":\["A"\]/);
            calls.push("model");
            return { text: `\`\`\`json\n${JSON.stringify(plan)}\n\`\`\`` };
        },
        async confirm() { calls.push("confirm"); return approved; },
        async save() { calls.push("save"); },
        async exportFile() { calls.push("export"); },
    };
}

test("CAD 子 Agent 先读取图纸，确认后按顺序绘图、保存和导出", async () => {
    const io = runtime(plan, true);
    const result = await runCadTask({ prompt: "画线" }, io, new AbortController().signal);
    assert.deepEqual(io.calls, ["inspect", "model", "confirm", "execute", "save", "export"]);
    assert.deepEqual(result, { status: "applied", summary: plan.summary, completed: 3 });
});

test("CAD 子 Agent 只读、拒绝、非法指令与取消都不写图纸", async () => {
    const caller = new AbortController();
    const readonly = runtime({ summary: "有一个图层", actions: [] }, false);
    assert.equal((await runCadTask({ prompt: "概括" }, readonly, caller.signal)).status, "answered");
    assert.deepEqual(readonly.calls, ["inspect", "model"]);
    const denied = runtime(plan, false);
    assert.equal((await runCadTask({ prompt: "画线" }, denied, caller.signal)).status, "rejected");
    assert.deepEqual(denied.calls, ["inspect", "model", "confirm"]);
    const invalid = runtime({ ...plan, actions: [{ command: "script", params: {} }] }, true);
    await assert.rejects(runCadTask({ prompt: "画线" }, invalid, caller.signal), /可执行/);
    assert.deepEqual(invalid.calls, ["inspect", "model"]);
    const cancelled = runtime(plan, true);
    cancelled.confirm = async () => { caller.abort(new Error("已取消")); return true; };
    await assert.rejects(runCadTask({ prompt: "画线" }, cancelled, caller.signal), /已取消/);
    assert.deepEqual(cancelled.calls, ["inspect", "model"]);
});

test("画布委派仅唤起相同项目的 CAD 节点并等待结果", async () => {
    const owner = new AbortController();
    const scope = { kind: "project", projectId: "project-1", signal: owner.signal } as const;
    const other = attachCadSession({ node: { id: "cad-a" }, scope: { ...scope, projectId: "project-2" } } as CanvasNodeContext,
        async () => { throw new Error("不应调用其他画布"); });
    let release: (() => void) | undefined;
    const unregister = registerCadPanel(async (nodeId, binding) => {
        assert.equal(nodeId, "cad-a");
        assert.equal(binding.projectId, "project-1");
        release = attachCadSession({ node: { id: nodeId }, scope } as CanvasNodeContext, async prompt => ({ status: "answered", summary: prompt, completed: 0 }));
    });
    try {
        assert.deepEqual(await delegateCad("cad-a", "读取图纸", scope, owner.signal), { status: "answered", summary: "读取图纸", completed: 0 });
    } finally { other(); release?.(); unregister(); owner.abort(); }
});

test("打开图纸期间取消委派可清除等待，并允许重新委派", async () => {
    const project = new AbortController();
    const caller = new AbortController();
    const scope = { kind: "project", projectId: "project-cancel", signal: project.signal } as const;
    let launches = 0;
    let release: (() => void) | undefined;
    const unregister = registerCadPanel(async nodeId => {
        if (++launches === 2) {
            release = attachCadSession({ node: { id: nodeId }, scope } as CanvasNodeContext,
                async prompt => ({ status: "answered", summary: prompt, completed: 0 }));
        }
    });
    try {
        const pending = delegateCad("cad-a", "首次委派", scope, caller.signal);
        caller.abort(new Error("已停止委派"));
        await assert.rejects(pending, /已停止委派/);
        assert.equal((await delegateCad("cad-a", "重新委派", scope, project.signal)).summary, "重新委派");
    } finally { release?.(); unregister(); project.abort(); }
});
