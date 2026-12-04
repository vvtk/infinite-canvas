import assert from "node:assert/strict";
import { test } from "node:test";
import type { CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import { attachCadSession, delegateCad, registerCadPanel } from "../src/agent/session";
import { runCadTask } from "../src/agent/task";
import type { CadRequest } from "../src/editor/bridge";

const line = { command: "line", params: { points: [[0, 0], [10, 20]] } };
const plan = { summary: "绘制线段", actions: [line, { command: "save" }, { command: "export", format: "pdf" }] };

type Runtime = Parameters<typeof runCadTask>[1];

function runtime(runAgent: Runtime["runAgent"], approvals = [true]) {
    const calls: string[] = [];
    const request: CadRequest = async <T,>(action: Parameters<CadRequest>[0]) => {
        calls.push(action.type === "execute" ? action.command : action.type);
        if (action.type === "execute") return { entityId: 42 } as T;
        return { layers: ["A"], width: 10, entities: calls.includes("line") ? [42] : [] } as T;
    };
    return {
        calls, request, runAgent,
        async confirm() { calls.push("confirm"); return approvals.shift() ?? false; },
        async save() { calls.push("save"); },
        async exportFile() { calls.push("export"); },
    } satisfies Runtime & { calls: string[] };
}

test("CAD Agent 读图后用实际尺寸绘图，分别审批两批操作，再读图验证", async () => {
    const signal = new AbortController().signal;
    const io = runtime(async ({ tools, history, references, model, reasoningEffort, onDelta }) => {
        assert.deepEqual(history, [{ role: "user", content: "上一次" }]);
        assert.deepEqual(references, [{ storageKey: "image:ref" }]);
        assert.equal(model, "text-model");
        assert.equal(reasoningEffort, "high");
        const drawing = await tools.cad_inspect.execute({}, signal);
        assert.deepEqual(drawing, { ok: true, result: { layers: ["A"], width: 10, entities: [] } });
        const { width } = drawing.result as { width: number };
        const result = await tools.cad_apply.execute({ summary: "按图纸宽度画线", actions: [{ command: "line", params: { points: [[0, 0], [width, 0]] } }] }, signal);
        assert.deepEqual(result, { ok: true, result: { completed: 1, results: [{ command: "line", details: { entityId: 42 } }] } });
        assert.deepEqual(await tools.cad_inspect.execute({}, signal), { ok: true, result: { layers: ["A"], width: 10, entities: [42] } });
        assert.equal((await tools.cad_apply.execute({ summary: "保存并导出", actions: plan.actions.slice(1) }, signal)).ok, true);
        onDelta?.("验证完成");
        return { text: "图纸已验证、保存并导出。" };
    }, [true, true]);
    const deltas: string[] = [];
    const result = await runCadTask({
        prompt: "按当前图纸宽度画线，保存并导出 PDF", history: [{ role: "user", content: "上一次" }],
        references: [{ storageKey: "image:ref" }], model: "text-model", reasoningEffort: "high", onDelta: text => deltas.push(text),
    }, io, signal);
    assert.deepEqual(io.calls, ["inspect", "confirm", "line", "inspect", "confirm", "save", "export"]);
    assert.deepEqual(result, { status: "applied", summary: "图纸已验证、保存并导出。", completed: 3 });
    assert.deepEqual(deltas, ["验证完成"]);
});

test("CAD Agent 只读和非法操作不触发审批，拒绝后阻断排队工具", async () => {
    const signal = new AbortController().signal;
    const readOnly = runtime(async ({ tools }) => {
        assert.equal((await tools.cad_inspect.execute({}, signal)).ok, true);
        assert.equal((await tools.cad_apply.execute({ ...plan, actions: [line, { command: "script", params: {} }] }, signal)).ok, false);
        return { text: "有一个图层" };
    });
    assert.equal((await runCadTask({ prompt: "概括" }, readOnly, signal)).status, "answered");
    assert.deepEqual(readOnly.calls, ["inspect"]);
    const denied = runtime(async ({ tools }) => {
        await tools.cad_apply.execute({ ...plan, actions: [line] }, signal);
        assert.deepEqual(await tools.cad_apply.execute(plan, signal), { ok: false, error: "用户未批准本批 CAD 操作。", result: { completed: 1 }, stop: true });
        assert.equal((await tools.cad_apply.execute(plan, signal)).ok, false);
        assert.equal((await tools.cad_inspect.execute({}, signal)).ok, false);
        return { text: "" };
    }, [true, false]);
    assert.deepEqual(await runCadTask({ prompt: "画线" }, denied, signal), { status: "rejected", summary: "用户未批准本批 CAD 操作。", completed: 1 });
    assert.deepEqual(denied.calls, ["confirm", "line", "confirm"]);
});

test("CAD Agent 报告批内失败步骤和实际完成数量，跳过剩余操作", async () => {
    const signal = new AbortController().signal;
    const io = runtime(async ({ tools }) => {
        const output = await tools.cad_apply.execute(plan, signal);
        assert.equal(output.ok, false);
        assert.deepEqual(output.result, { completed: 1, results: [{ command: "line", details: { entityId: 42 } }] });
        assert.equal((await tools.cad_apply.execute(plan, signal)).ok, false);
        return { text: "" };
    });
    io.save = async () => { io.calls.push("save"); throw new Error("写入失败"); };
    await assert.rejects(runCadTask({ prompt: "画线并保存" }, io, signal), /第 2 项 CAD 操作（save）失败，本轮已完成 1 项。写入失败/);
    assert.deepEqual(io.calls, ["confirm", "line", "save"]);
});

test("CAD Agent 在审批时停止或切换画布，迟到的批准不能写入", async () => {
    for (const reason of ["用户停止", "已切换画布"]) {
        const controller = new AbortController();
        const model = new AbortController();
        const io = runtime(async ({ tools }) => {
            await tools.cad_apply.execute(plan, model.signal);
            return { text: "" };
        });
        io.confirm = async () => { controller.abort(new Error(reason)); return true; };
        await assert.rejects(runCadTask({ prompt: "画线" }, io, controller.signal), { message: reason });
        assert.deepEqual(io.calls, []);
    }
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
