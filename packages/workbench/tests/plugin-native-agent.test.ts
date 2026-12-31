import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { nativeOriginal, upstreamAttachments, type CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import type { CanvasDocument } from "@infinite-canvas/shared/canvas/schema/canvas";
import { imageNodeDefaultSize, nodeResourceSchema } from "@infinite-canvas/plugin-sdk/builtin";
import autocad from "../../../plugins/autocad/src/plugin";
import sketchup from "../../../plugins/sketchup/src/plugin";
import { initializeStorage } from "../src/services/storage/runtime";
import { createMemoryStorage } from "./helpers/storage";

const storage = createMemoryStorage();
initializeStorage(storage);
Object.assign(globalThis, { window: { localStorage: { getItem: () => null, setItem() {} }, canvasDesktop: { autocad: true, sketchup: true }, setTimeout, clearTimeout } });
const { CanvasSession } = await import("../src/lib/canvas/canvas-session");
const { registerCanvas } = await import("../src/lib/canvas/live-sessions");
const { useCanvasStore } = await import("../src/stores/canvas/use-canvas-store");
const { activatePlugin, agentCallers, deactivatePlugin, getPluginContext, getPluginNodeContext, setPluginCanvas } = await import("../src/lib/plugins/runtime");
const { artifactTools } = await import("../src/services/agent/artifacts");
const { delegationCard } = await import("../src/lib/agent/professional-agents");
const { createCanvasTools } = await import("../src/lib/agent/canvas-tools");
const { readNodeResource, getNodeDefinition, resolveNodeTools } = await import("../src/lib/canvas/node-registry");
const { engines, useApprovals } = await import("../src/services/agent/runtime");
const { LocalAgentError } = await import("../src/services/agent/local");
const { startCadRound } = await import("../src/pages/create/cad-tools");
const { useSketchupConnections } = await import("../src/services/create/sketchup");
const { setEngineOptions } = await import("../src/stores/use-agent-engine");
const { chatKey } = await import("../src/stores/use-agent-runs");
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

// 只替换本机租约的 HTTP 边界、图像解码和模型，执行真实插件命令、原生工具、画布事务及存储。
Object.assign(storage, { kind: "server" });
Object.assign(navigator, { locks: { request: async (_key: string, _options: unknown, run: () => Promise<void>) => run() } });
Object.assign(globalThis, {
    FileReader: class {
        result = "";
        onload?: () => void;
        async readAsDataURL(blob: Blob) {
            this.result = `data:${blob.type};base64,${Buffer.from(await blob.arrayBuffer()).toString("base64")}`;
            this.onload?.();
        }
    },
    Image: class {
        naturalWidth = 1; naturalHeight = 1;
        onload?: () => void;
        set src(_: string) { this.onload?.(); }
    },
    createImageBitmap: async () => ({ width: 1, height: 1, close() {} }),
    document: { createElement: () => ({ getContext: () => null }) },
});
await setEngineOptions({ engine: "codex" });
await useCanvasStore.getState().load();

const camera = { scene_name: "次卧", eye: [8500, 4050, 1400], target: [10150, 2120, 800], aspect_ratio: 16 / 9 };
// 这两组用例模拟已确认的委派/取景流程；拒绝审批由独立用例验证。
function acceptReview(t: TestContext) {
    const unsubscribe = useApprovals.subscribe(({ requests }) => {
        for (const request of requests) queueMicrotask(() => request.decide(true));
    });
    t.after(unsubscribe);
}
function mockReviewCanvas(t: TestContext) {
    let id = "";
    t.mock.method(globalThis, "createImageBitmap", async () => ({ width: 400, height: 225, close() {} }));
    t.mock.method(document, "createElement", () => ({
        getContext: () => ({ drawImage() {}, fillRect() {}, fillText(label: string) { id = label.slice(3); } }),
        toBlob: (done: BlobCallback, type: string, quality: number) => done(type === "image/png"
            ? new Blob([Buffer.from(png, "base64")], { type }) : quality === 0.85 ? new Blob(["webp"], { type }) : null),
    }));
    return () => id;
}

for (const [app, plugin, type, ext] of [["autocad", autocad, "autocad:drawing", "dwg"], ["sketchup", sketchup, "sketchup:model", "skp"]] as const) {
    test(`${app} 后台委派绑定副本，确认保存后输出工程附件与预览，失败不误用历史结果`, async t => {
        acceptReview(t);
        const cad = app === "autocad";
        const key = cad ? "drawing" : "model";
        const store = useCanvasStore.getState();
        const node = (id: string, type: string) => ({ id, type, title: id, ...imageNodeDefaultSize, position: { x: 0, y: 0 } });
        const projectId = store.importProject({ nodes: [node("target", type), node("out", "image"), { ...node("text", "text"), metadata: { content: "墙高 3000 mm" } }],
            connections: [{ id: "in", fromNodeId: "text", toNodeId: "target" }, { id: "edge", fromNodeId: "target", toNodeId: "out" }] });
        await store.flush(projectId);
        const canvas = new CanvasSession({ project: store.openProject(projectId)!, store });
        const release = registerCanvas(canvas, () => {});
        setPluginCanvas(canvas);
        t.after(async () => { setPluginCanvas(null); release(); await canvas.close(); await deactivatePlugin(app); });
        await activatePlugin({ name: `canvas-plugin-${app}`, version: "1.0.0", infiniteCanvas: { id: app, name: app, client: "client.js" } });
        await plugin.setup!(getPluginContext(app)!);
        assert.equal(getNodeDefinition(type)?.hasSourceHandle, true);
        const target = () => canvas.getSnapshot().nodes.find(n => n.id === "target")!;
        assert.equal(readNodeResource(target()), null);
        const parent = new AbortController();
        const progress: string[] = [];
        const filenames = ["客厅.png", "餐厅.png", "厨房.png", "主卧.png", "次卧.png"];
        const delivery = artifactTools({ canvasId: projectId, threadId: "parent" }, "turn", parent.signal, [], () => {});
        agentCallers.set(parent.signal, { threadId: "parent", report(id) { progress.push(id); }, deliver(id, files) {
            assert.equal(id, command);
            delivery.accept(files);
        } });
        const waiting = new Set<string>();
        const tools = await createCanvasTools(projectId, parent.signal, waiting);
        const run = (name: string, input: object, abortSignal?: AbortSignal) => tools[name].execute!(input, { messages: [], toolCallId: name, abortSignal }) as Promise<{
            ok: boolean; stopDelegation?: boolean; result: { status: string; summary: string; fileName?: string }; error?: { code: string };
        }>;
        const command = `plugin_call_${app}_delegate`;
        const delegate = (abort?: AbortSignal) => run(command, { nodeId: "target", prompt: "按参考绘制" }, abort);
        const file = { id: crypto.randomUUID(), name: `工作副本.${ext}`, origin: { canvasId: projectId, nodeId: "target" } };
        const readId = mockReviewCanvas(t);
        const nativeId = crypto.randomUUID();
        let mode = "draw";
        let connectionError = "";
        const calls: string[] = [];
        let threadId = "";
        let retryDrawId: string | undefined;
        let unavailable = 0;
        let failCapture = false;
        t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
            const request = JSON.parse(String(init.body));
            if (url === "/api/agent/vision-diagnostics") return new Response(null, { status: 204 });
            if (url === `/api/agent/${app}/lock`) return new Response(new ReadableStream({ start(controller) {
                controller.enqueue(new TextEncoder().encode("lease\n正在检查扩展\n"));
                init.signal?.addEventListener("abort", () => controller.close(), { once: true });
            } }));
            assert.equal(url, `/api/agent/${app}`);
            calls.push(request.op ?? request.action);
            if (request.action === "prepare") {
                assert.equal(request.source, "auto");
                assert.ok(request.operationId);
                assert.deepEqual(request.origin, file.origin);
                threadId = request.session;
                return Response.json({ [key]: file, screenshot: true });
            }
            assert.equal(request.session, threadId);
            assert.equal(request[key], file.id);
            if (request.action === "begin" && unavailable > 0) {
                unavailable--;
                return Response.json({ code: "connection", retryable: true, message: "连接中断" }, { status: 503 });
            }
            if (request.action === "begin" && connectionError) return Response.json({ message: connectionError }, { status: 400 });
            if (request.action === "begin" || request.action === "resume") return Response.json({ [key]: file, screenshot: mode !== "unsupported" });
            if (request.op === "preview_camera") {
                assert.deepEqual(request.input, camera);
                return Response.json({ value: { candidate_id: nativeId, scene_name: camera.scene_name, png_base64: png } });
            }
            if (request.op === "confirm_camera") {
                assert.deepEqual(request.input, { candidate_id: nativeId });
                assert.ok(request.operationId);
                return Response.json({ bytes: 128, value: { scene_name: camera.scene_name } });
            }
            if (request.op === "eval_ruby") {
                return mode === "script-error" ? Response.json({ code: "script", message: "SketchUp Ruby 执行失败：场景不支持 page.camera=。" }, { status: 422 })
                    : Response.json({ code: "pending", message: "待核实：请核实未保存的修改后重新连接。" }, { status: 400 });
            }
            if (mode === "retry" && request.op === "draw") {
                assert.ok(request.operationId);
                if (retryDrawId) {
                    assert.equal(request.operationId, retryDrawId);
                    return Response.json({});
                }
                retryDrawId = request.operationId;
                return Response.json({ message: "模拟 AutoCAD 忙", code: "busy", retryable: true, outcome: "not_started" }, { status: 400 });
            }
            if (request.action === "snapshot") {
                if (mode === "fail") return Response.json({}, { status: 400 });
                const storageKey = `file:${crypto.randomUUID()}`;
                await storage.media.setItem(storageKey, new Blob(["工程原件的二进制"]));
                if (cad && mode === "no-preview") {
                    await storage.media.setItem("file:source", new Blob(["DXF"]));
                    return Response.json({ storageKey, dxf: { name: "底图.dxf", storageKey: "file:source" } });
                }
                return Response.json({ storageKey });
            }
            if (request.action === "viewport" || request.op === "get_viewport_screenshot") {
                if (!cad) assert.equal(request.input.export_name, undefined);
                if (request.input?.scene_name) {
                    assert.deepEqual(request.input, { scene_name: camera.scene_name, max_size: 1920 });
                    if (mode === "frame-fail") return Response.json({ message: "图片交付中断" }, { status: 400 });
                    return Response.json({ value: { png_base64: png, width: 1920, height: 1080 } });
                }
                if (failCapture) {
                    failCapture = false;
                    return Response.json({ code: "connection", retryable: true }, { status: 503 });
                }
                if (mode === "no-preview") return Response.json({}, { status: 400 });
                return Response.json({ value: cad ? png : { png_base64: png } });
            }
            return Response.json({ bytes: request.op === "save" ? 128 : undefined });
        });
        const started = Promise.withResolvers<AbortSignal>();
        const send: typeof engines.codex.runtime.send = async (session, scenario) => {
            if (session.member === `canvas:${projectId}`) {
                const call = { toolName: command, toolCallId: command, input: { nodeId: "target", prompt: "按参考绘制" } };
                scenario.onAgentEvent?.({ type: "start-step" });
                scenario.onAgentEvent?.({ type: "tool-call", ...call });
                const output = await scenario.tools![command].execute!(call.input, { toolCallId: command, messages: [] });
                scenario.onAgentEvent?.({ type: "tool-result", ...call, output });
                assert.notEqual(scenario.stopAfterTool?.(output), true);
                assert.notEqual(await scenario.stopWhen?.({ steps: [{ toolResults: [{ output }] }] } as never), true);
                return { messages: [], text: "" };
            }
            threadId ||= session.id;
            assert.equal(session.id, threadId);
            if (!connectionError) assert.equal(session.approvalId, chatKey(projectId, "parent"));
            assert.match(String(scenario.messages.at(-1)?.content), /按参考绘制[\s\S]*墙高 3000/);
            if (mode === "cancel") {
                started.resolve(scenario.signal);
                await new Promise(resolve => scenario.signal.addEventListener("abort", resolve));
                scenario.signal.throwIfAborted();
            }
            scenario.onAgentEvent?.({ type: "start-step" });
            if (mode === "check" || connectionError) {
                const tool = cad ? "autocad_inspect" : "sketchup_get_model_info";
                const result = await scenario.tools![tool].execute!(cad ? { kind: "drawing" } : {}, { toolCallId: tool, messages: [] });
                assert.notEqual((result as { stop?: boolean }).stop, true);
            } else if (mode === "answer") {
                const input = scenario.mapAgentStepMessages!(scenario.messages, true).at(-1)!.content;
                assert.ok(Array.isArray(input) && input.some(part => part.type === "file" && part.mediaType === "image/png"));
                assert.match(JSON.stringify(input), /工作副本/);
                assert.doesNotMatch(JSON.stringify(input), /工程原件的二进制/);
            } else if (mode === "script-error" || mode === "pending") {
                const result = await scenario.tools!.sketchup_eval_ruby.execute!({ code: "page.camera = cam" }, { toolCallId: "ruby", messages: [] });
                assert.notEqual((result as { stop?: boolean }).stop, true);
            } else if (mode === "framing" || mode === "frame-fail") {
                if (mode === "frame-fail") {
                    await scenario.tools!.sketchup_get_viewport_screenshot.execute!({ export_name: "已完成.png" }, { toolCallId: "prior", messages: [] });
                }
                const preview = scenario.tools!.sketchup_preview_camera;
                const toolCallId = "shot";
                const output = await preview.execute!(camera, { toolCallId, messages: [] });
                assert.doesNotMatch(JSON.stringify(output), /png_base64|iVBOR|candidate_id/);
                assert.ok(!JSON.stringify(output).includes(nativeId));
                assert.match(readId(), /^\d{6}$/);
                const rendered = await preview.toModelOutput!({ input: camera, output, toolCallId });
                assert.deepEqual(rendered, { type: "content", value: [{ type: "file", mediaType: "image/png", data: { type: "data", data: Uint8Array.from(Buffer.from(png, "base64")) } }] });
                const step = (attach: boolean) => JSON.stringify(scenario.mapAgentStepMessages!(scenario.messages, attach).at(-1));
                assert.match(step(true), /当前 SketchUp 试拍（不是参考图）/);
                assert.doesNotMatch(step(false), /试拍|"type":"file"/);
                const result = await scenario.tools!.sketchup_confirm_camera.execute!({
                    candidate_id: readId(), review: "床头与左窗完整，无遮挡", export_name: `${mode}.png`, max_size: 1920,
                }, { toolCallId: "confirm", messages: [] }) as { ok: boolean; width?: number; stop?: boolean };
                assert.equal(result.ok, mode === "framing");
                if (result.ok) assert.equal(result.width, 1920);
                else assert.notEqual(result.stop, true);
                assert.doesNotMatch(step(true), /当前 SketchUp 试拍/);
            } else if (mode === "export") {
                const capture = scenario.tools!.sketchup_get_viewport_screenshot;
                for (const name of ["../bad.png", "bad.skp", ...filenames]) {
                    const receipt = await capture.execute!({ view_preset: "current", export_name: name }, { toolCallId: name, messages: [] }) as { ok: boolean; exported?: string };
                    assert.equal(receipt.ok, filenames.includes(name));
                    if (receipt.ok) assert.equal(receipt.exported, name);
                    assert.doesNotMatch(JSON.stringify(receipt), /png_base64|iVBOR/);
                }
            } else if (mode === "capture") {
                const capture = scenario.tools!.sketchup_get_viewport_screenshot;
                await capture.execute!({ view_preset: "current" }, { toolCallId: "capture", messages: [] });
                const input = scenario.mapAgentStepMessages!(scenario.messages, true).at(-1)!.content;
                assert.match(JSON.stringify(input), /SketchUp 当前视口/);
            } else {
                const tool = cad ? "autocad_draw" : "sketchup_create_component";
                const input = cad ? { entities: [{ kind: "line", start: [0, 0], end: [3000, 0] }] }
                    : { type: "cube", position: [0, 0, 0], dimensions: [2000, 200, 3000] };
                const result = await scenario.tools![tool].execute!(input, { toolCallId: tool, messages: [] });
                assert.equal((result as { ok: boolean }).ok, true);
            }
            scenario.onAgentEvent?.({ type: "text-delta", text: "已处理" });
            return { messages: [], text: "已处理" };
        };
        t.mock.method(engines.codex.runtime, "send", send);
        assert.equal((await run(command, { nodeId: "out", prompt: "错误类型" })).result.status, "failed");
        assert.equal(waiting.size, 0);
        canvas.transact([
            { type: "add_node", node: { ...node("missing", type), metadata: { mediaKind: "image", storageKey: "image:preview-only" } } },
            { type: "connect_nodes", connection: { id: "missing-edge", fromNodeId: "missing", toNodeId: "target" } },
        ], { source: { kind: "system" } });
        assert.match((await delegate()).result.summary, /节点尚未保存工程文件/);
        assert.equal(readNodeResource(canvas.getSnapshot().nodes.find(n => n.id === "missing")!)?.attachment, undefined);
        canvas.transact([{ type: "delete_node", ids: ["missing"] }], { source: { kind: "system" } });
        assert.deepEqual(calls, []);
        const saved = await delegate();
        assert.equal(saved.result.status, "saved", JSON.stringify(saved));
        assert.equal(saved.result.fileName, file.name);
        assert.equal(saved.stopDelegation, undefined);
        assert.ok(progress.includes(command));
        assert.deepEqual(calls, ["prepare", cad ? "draw" : "create_component", "save", "snapshot", cad ? "viewport" : "get_viewport_screenshot"]);
        if (cad) {
            mode = "retry";
            const beforeRetry = calls.length;
            const retried = await delegate();
            assert.equal(retried.result.status, "saved", JSON.stringify(retried));
            assert.deepEqual(calls.slice(beforeRetry), ["begin", "draw", "begin", "draw", "save", "snapshot", "viewport"]);
        }
        mode = "answer";
        const states: string[] = [];
        const connections = cad ? (await import("../src/services/create/autocad")).useCadConnections : useSketchupConnections;
        const unsubscribe = connections.subscribe(state => states.push(state[threadId]));
        const startConnect = calls.length;
        assert.equal((await delegate()).result.status, "answered");
        assert.equal(calls.length, startConnect, "纯咨询不启动软件");
        mode = "check";
        unavailable = 1;
        assert.equal((await delegate()).result.status, "answered");
        unavailable = 3;
        assert.match((await delegate()).result.summary, /已尝试 3 次/);
        unsubscribe();
        assert.deepEqual(calls.slice(startConnect), ["begin", "begin", cad ? "inspect" : "get_model_info", "begin", "begin", "begin"]);
        assert.ok(states.includes("正在恢复连接（2/3）") && states.includes("正在恢复连接（3/3）"));
        assert.ok(states.includes("正在恢复连接（2/3）：正在检查扩展"));
        assert.equal(states.at(-1), "自动恢复未成功");
        const first = nativeOriginal(target())!;
        const preview = target().metadata!.storageKey!;
        assert.ok(await storage.images.getItem(preview));
        const persisted = (await storage.projects.getItem<CanvasDocument>(projectId))!.nodes.find(n => n.id === "target")!;
        assert.equal(persisted.metadata?.storageKey, preview);
        assert.deepEqual(nativeOriginal(persisted), first);
        assert.deepEqual(upstreamAttachments([target()]).map(a => a.storageKey), [first.storageKey, preview]);
        const { signal, contributionId, ...resource } = readNodeResource(target(), "execute")!;
        assert.deepEqual(nodeResourceSchema.parse(resource), { kind: "image", storageKey: preview, attachment: first });
        mode = "answer";
        assert.equal((await delegate()).result.status, "answered");
        assert.equal((await run("canvas_apply_ops", { ops: [{ type: "run_generation", nodeId: "out" }] })).error?.code, "UPSTREAM_NOT_SAVED");
        assert.equal((await run("canvas_create_generation_flow", { mode: "image", prompt: "渲染", referenceNodeIds: ["target"] })).error?.code, "UPSTREAM_NOT_SAVED");
        mode = "fail";
        const deliveryFailure = await delegate();
        assert.equal(deliveryFailure.result.status, "save_failed");
        assert.equal(deliveryFailure.stopDelegation, undefined);
        assert.deepEqual(nativeOriginal(target()), first);
        const recovery = calls.length;
        mode = "draw";
        failCapture = true;
        const redelivery = await run(command, { nodeId: "target", prompt: "仅补交附件", resume: true });
        assert.equal(redelivery.result.status, "saved", JSON.stringify(redelivery));
        const viewport = cad ? "viewport" : "get_viewport_screenshot";
        assert.deepEqual(calls.slice(recovery), ["begin", "snapshot", viewport, "begin", viewport]);
        mode = cad ? "no-preview" : "unsupported";
        const partial = await delegate();
        assert.equal(partial.result.status, "saved");
        assert.match(partial.result.summary, cad ? /预览生成失败/ : /当前版本不支持预览/);
        assert.notEqual(nativeOriginal(target())?.storageKey, first.storageKey);
        assert.equal(readNodeResource(target()), null);
        assert.deepEqual(upstreamAttachments([target()]).map(a => a.name), cad ? [file.name, "底图.dxf"] : [file.name]);
        assert.equal(waiting.has("target"), false);
        mode = "draw";
        const { ctx } = getPluginNodeContext(type, canvas);
        const toolbar = () => resolveNodeTools({ node: target(), scope: ctx.scope, plugin: ctx } as CanvasNodeContext);
        assert.ok(toolbar().some(tool => tool.label === "导出工程文件"));
        assert.equal(toolbar().some(tool => tool.label === "导出原始 DXF"), cad);
        assert.ok(!toolbar().some(tool => tool.label === "导出效果图"));
        await toolbar().find(tool => tool.label === "刷新预览")!.onClick();
        assert.ok(toolbar().some(tool => tool.label === "导出效果图"));
        assert.ok(readNodeResource(target())?.storageKey);
        assert.equal(target().metadata?.nativePreviewError, undefined);
        if (!cad) {
            const before = target().metadata?.storageKey;
            const original = nativeOriginal(target());
            const { useAgentStore } = await import("../src/stores/use-agent-store");
            const { useAgentChatStore } = await import("../src/stores/use-agent-chat-store");
            const { sendAgentMessage } = await import("../src/services/api/agent-chat");
            const snapshot = { ...canvas.getSnapshot(), projectId, title: "测试", selectedNodeIds: ["target"] };
            useAgentStore.getState().setCanvasContext({ signal: parent.signal, snapshot, applyOps: async () => snapshot });
            t.after(() => useAgentStore.getState().setCanvasContext(null));
            for (connectionError of ["扩展已安装。请保存工作并重启 SketchUp。", "检测到多个 SketchUp 实例，无法确认目标。"]) {
                const beforeError = calls.length;
                await sendAgentMessage(projectId, "按参考绘制");
                const items = useAgentChatStore.getState().threads.find(t => t.projectId === projectId)!.items;
                assert.equal(items.findLast(item => item.role === "user")?.round?.outcome, "failed");
                assert.equal(items.at(-1)?.role, "tool", JSON.stringify(items.at(-1)));
                assert.equal(delegationCard(items.at(-1)!)?.notice, connectionError);
                assert.deepEqual(calls.slice(beforeError), ["begin"]);
                assert.deepEqual(nativeOriginal(target()), original);
            }
            connectionError = "";
            mode = "capture";
            failCapture = true;
            const captureStart = calls.length;
            assert.equal((await delegate()).result.status, "answered");
            assert.notEqual(target().metadata?.storageKey, before);
            assert.deepEqual(calls.slice(captureStart), ["begin", "get_viewport_screenshot", "begin", "get_viewport_screenshot"]);
            assert.deepEqual(nativeOriginal(target()), original);
            mode = "export";
            const start = calls.length;
            const exported = await delegate();
            assert.equal(exported.result.status, "answered", JSON.stringify(exported));
            const list = await delivery.tools.artifact_list.execute!({}, { messages: [], toolCallId: "list" }) as { files: { id: string; name: string; sourceNodeId: string }[] };
            assert.deepEqual(list.files.map(item => item.name), filenames);
            for (const item of list.files) {
                assert.equal(item.sourceNodeId, "target");
                assert.equal(Buffer.from(await (await delivery.get(item.id)).arrayBuffer()).toString("base64"), png);
            }
            assert.deepEqual(calls.slice(start), ["begin", ...filenames.map(() => "get_viewport_screenshot")]);
            assert.deepEqual(nativeOriginal(target()), original);
            const count = canvas.getSnapshot().nodes.length;
            for (mode of ["framing", "frame-fail"]) {
                const start = calls.length;
                const shot = await delegate();
                assert.equal(shot.result.status, mode === "framing" ? "saved" : "save_failed", JSON.stringify(shot));
                assert.deepEqual(calls.slice(start), ["begin", ...mode === "frame-fail" ? ["get_viewport_screenshot"] : [], "preview_camera", "confirm_camera", "snapshot", "get_viewport_screenshot", "get_viewport_screenshot"]);
                assert.equal(useApprovals.getState().requests.length, 0);
            }
            const partialFiles = await delivery.tools.artifact_list.execute!({}, { messages: [], toolCallId: "partial" }) as typeof list;
            assert.deepEqual(partialFiles.files.map(item => item.name), [...filenames, "framing.png", "已完成.png"]);
            const savedCopy = nativeOriginal(target());
            const resumeAt = calls.length;
            mode = "resume";
            const recovered = await run(command, { nodeId: "target", prompt: "补交次卧", resume: true });
            assert.equal(recovered.result.status, "answered", JSON.stringify(recovered));
            assert.deepEqual(calls.slice(resumeAt), ["begin", "get_viewport_screenshot"]);
            assert.deepEqual(nativeOriginal(target()), savedCopy);
            assert.equal(canvas.getSnapshot().nodes.length, count);
            const attachments = await delivery.tools.artifact_list.execute!({}, { messages: [], toolCallId: "photos" }) as typeof list;
            assert.deepEqual(attachments.files.map(item => item.name), [...filenames, "framing.png", "已完成.png", "frame-fail.png"]);
            for (mode of ["script-error", "pending"]) {
                const beforeError = calls.length;
                const failed = await delegate();
                assert.equal(failed.result.status, "failed");
                assert.equal(failed.stopDelegation, undefined);
                assert.match(failed.result.summary, mode === "script-error" ? /page.camera=/ : /未保存的修改/);
                assert.equal(useSketchupConnections.getState()[threadId], mode === "script-error" ? "工作副本就绪" : "部分操作未确认");
                assert.deepEqual(calls.slice(beforeError), ["begin", "eval_ruby"]);
            }
        }
        mode = "cancel";
        const stop = new AbortController();
        const pending = delegate(stop.signal);
        const child = await started.promise;
        const queued = new AbortController();
        const second = delegate(queued.signal);
        queued.abort();
        assert.equal((await second).ok, false);
        assert.equal(child.aborted, false);
        stop.abort();
        assert.equal((await pending).ok, false);
        assert.equal(child.aborted, true);
        assert.equal(parent.signal.aborted, false);
        assert.equal(calls.filter(action => action === "prepare").length, 1);
    });

}

async function cameraRound(t: TestContext, codex = false, screenshot = true) {
    const { startSketchupRound } = await import("../src/pages/create/sketchup-tools");
    const controller = new AbortController();
    const readId = mockReviewCanvas(t);
    const calls: string[] = [];
    const lease = { async request(_: string, { op, input }: { op: string; input: typeof camera }) {
        calls.push(op);
        if (op === "preview_camera") return { value: { scene_name: input.scene_name, candidate_id: crypto.randomUUID(), png_base64: input.scene_name === "坏图" ? "invalid" : png } };
        return { value: { scene_name: camera.scene_name, png_base64: png }, bytes: 64 };
    } };
    const round = startSketchupRound({ controller, key: "shot", threadId: "shot" } as never,
        { tools: {}, current: { file: { id: "model" }, screenshot, lease }, check() {} } as never,
        () => { calls.push("saved"); }, () => { calls.push("delivered"); }, "shot", codex);
    const invoke = (op: string, input: object) => round.tools[`sketchup_${op}`].execute!(input, { toolCallId: op, messages: [] }) as Promise<{
        ok: boolean; attempt?: number; skipped?: boolean | string; stop?: boolean; error?: string;
    }>;
    const preview = (input: object = {}) => invoke("preview_camera", { ...camera, ...input });
    const confirm = (input: object = {}) => invoke("confirm_camera", { candidate_id: readId(), review: "右侧仍有门框", export_name: "次卧.png", ...input });
    return { round, calls, invoke, preview, confirm, readId, controller };
}

test("SketchUp 不支持截图时报告未完成而不派发相机操作", async t => {
    const { preview, calls, round } = await cameraRound(t, false, false);
    assert.notEqual((await preview()).stop, true);
    assert.match((await round.finish())!, /不支持视口截图/);
    assert.deepEqual(calls, []);
});

test("SketchUp 系统 Agent 的实际请求仅携带最新试拍，调整再确认后移除图片", async t => {
    acceptReview(t);
    const { initializeModels } = await import("../src/services/api/models/runtime");
    const { initializeNetwork } = await import("../src/services/network/runtime");
    const { useThreads } = await import("../src/services/create/agent-logs");
    const { runCreateTurn } = await import("../src/pages/create/use-create-agent");
    const { defaultConfig } = await import("../src/stores/use-config-store");
    const readId = mockReviewCanvas(t);
    const id = crypto.randomUUID(), model = { id: crypto.randomUUID(), name: "取景.skp" };
    const previous = useThreads.getState().threads;
    useThreads.setState({ threads: [{ id, sketchup: model, title: model.name, createdAt: 1, updatedAt: 1, items: [], messages: [], binding: { engineId: "system", textModel: "group::writer" } }] });
    t.after(() => useThreads.setState({ threads: previous }));
    const ops: string[] = [];
    const diagnostics: unknown[] = [];
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
        if (url === "/api/agent/vision-diagnostics") {
            diagnostics.push(JSON.parse(String(init.body)));
            return new Response(null, { status: 500 }); // 诊断失败不得影响交付
        }
        if (url === "/api/agent/sketchup/lock") return new Response(new ReadableStream({ start(c) {
            c.enqueue(new TextEncoder().encode("lease\n"));
            init.signal?.addEventListener("abort", () => c.close(), { once: true });
        } }));
        assert.equal(url, "/api/agent/sketchup");
        const { op, action } = JSON.parse(String(init.body));
        ops.push(op ?? action);
        if (action === "begin") return Response.json({ model, screenshot: true });
        if (op === "preview_camera") return Response.json({ value: { scene_name: camera.scene_name, candidate_id: crypto.randomUUID(), png_base64: png } });
        if (op === "confirm_camera") return Response.json({ value: { scene_name: camera.scene_name }, bytes: 128 });
        return Response.json({ value: { png_base64: png } });
    });
    const unused = async () => { throw Error("不应调用生成工具"); };
    const requests: string[] = [];
    initializeNetwork({ kind: "server", url: url => url });
    initializeModels({ generateText: unused, generateImages: unused, generateAudio: unused, createVideoTask: unused, queryVideoTask: unused, searchWeb: unused,
        async fetchText(_, _protocol, _url, init) {
            const step = requests.length;
            requests.push(String(init!.body));
            const input = step === 0 ? camera : step === 1 ? { ...camera, eye: [8400, 4050, 1400], previous_id: readId(), review: "向左避开门框" }
                : { candidate_id: readId(), review: "床头不再被挡", export_name: "次卧.png" };
            const name = step < 2 ? "sketchup_preview_camera" : "sketchup_confirm_camera";
            const delta = step < 3 ? { tool_calls: [{ index: 0, id: `call-${step}`, type: "function", function: { name, arguments: JSON.stringify(input) } }] } : { content: "次卧已交付" };
            const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: `step-${step}`, object: "chat.completion.chunk", created: 1, model: "writer", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
            return new Response(chunk(delta, null) + chunk({}, step < 3 ? "tool_calls" : "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
        },
    });
    const result = await runCreateTurn(id, "调整次卧取景", { logs: [], references: [] }, { signal: new AbortController().signal, attachments: [] }, {
        ...defaultConfig, textModel: "group::writer", channels: [{ id: "channel", name: "测试", baseUrl: "https://model.invalid",
            groups: [{ id: "group", name: "测试", apiKey: "", hasApiKey: true, models: [{ name: "writer", capability: "text", scriptId: "openai-chat-text" }] }] }],
    });
    assert.equal(result?.artifacts?.[0].name, "次卧.png", JSON.stringify(result));
    assert.deepEqual(ops, ["begin", "preview_camera", "preview_camera", "confirm_camera", "get_viewport_screenshot"]);
    assert.deepEqual(requests.map(body => body.split("data:image/webp;base64,d2VicA==").length - 1), [0, 1, 1, 0]);
    const originalBytes = Buffer.from(png, "base64").length * 2;
    assert.deepEqual(diagnostics, [{ scope: "workbench-image-input", engine: "system", sources: { sketchup: 2 },
        sentImages: 2, originalBytes, copyBytes: 8, base64Bytes: 16, savedRatio: 1 - 8 / originalBytes,
        processed: 2, reused: 0, deduplicated: 0, failed: 0, tooLarge: false }]);
    assert.doesNotMatch(JSON.stringify(useThreads.getState().threads[0].messages), /iVBOR|sketchup_preview_camera/);
});

test("SketchUp 试拍通过 Codex 动态工具的 inputImage 返回，文本中不包含图片和候选编号", async t => {
    const { round, controller, readId } = await cameraRound(t, true);
    let stream: ReadableStreamDefaultController<Uint8Array>;
    const event = (data: object) => stream.enqueue(new TextEncoder().encode(JSON.stringify(data) + "\n"));
    const replies: { success: boolean; contentItems: { type: string; text: string }[] }[] = [];
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
        if (url === "/api/agent/run") return new Response(new ReadableStream({ start(c) {
            stream = c;
            event({ type: "tool", name: "call_canvas_tool", args: { name: "sketchup_preview_camera", input: { ...camera, eye: "不要回显输入" } }, callId: "bad", id: "bad" });
        } }));
        assert.equal(url, "/api/agent/reply");
        replies.push(JSON.parse(String(init.body)).result);
        if (replies.length === 1) {
            event({ type: "tool", name: "call_canvas_tool", args: { name: "sketchup_preview_camera", input: camera }, callId: "shot", id: "tool" });
            return Response.json({});
        }
        event({ type: "completed" });
        stream.close();
        return Response.json({});
    });
    await engines.codex.runtime.send({ id: "shot", binding: { engineId: "codex", model: "test", groupId: "test" }, save() {} }, {
        capability: "text", messages: [{ role: "user", content: "试拍次卧" }], tools: round.tools, signal: controller.signal,
    });
    assert.equal(replies.length, 2);
    assert.equal(replies[0].success, false);
    const invalid = JSON.parse(replies[0].contentItems[0].text);
    assert.equal(invalid.outcome, "not_started");
    assert.match(invalid.error, /eye/);
    assert.doesNotMatch(invalid.error, /不要回显输入/);
    assert.ok(replies[1].success);
    const [text, image] = replies[1].contentItems;
    assert.equal(text.type, "inputText");
    assert.doesNotMatch(text.text, /png_base64|iVBOR|candidate_id/);
    assert.ok(!text.text.includes(readId()));
    assert.deepEqual(image, { type: "inputImage", imageUrl: "data:image/webp;base64,d2VicA==" });
});

test("插件 Codex 保留合规小图，同轮重复查看画布图只交一次并记录去重", async t => {
    const { runAgent } = await import("../src/services/agent/runtime");
    const { tool, zodSchema } = await import("ai");
    const { z } = await import("zod");
    const key = "image:codex-preview";
    await storage.images.setItem(key, new Blob(["png"], { type: "image/png" }));
    t.after(() => storage.images.removeItem(key));
    mockReviewCanvas(t);
    const replies: unknown[][] = [];
    const reports: unknown[] = [];
    let stream: ReadableStreamDefaultController<Uint8Array>;
    const event = (value: object) => stream.enqueue(new TextEncoder().encode(JSON.stringify(value) + "\n"));
    const view = (id: string) => event({ type: "tool", name: "call_canvas_tool", args: { name: "canvas_view_image", input: {} }, callId: id, id });
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
        const request = JSON.parse(String(init.body));
        if (url === "/api/agent/vision-diagnostics") { reports.push(request); return Response.json({}); }
        if (url === "/api/agent/run") return new Response(new ReadableStream({ start(c) { stream = c; view("a"); } }));
        assert.equal(url, "/api/agent/reply");
        replies.push(request.result.contentItems);
        if (replies.length === 1) view("b");
        else { event({ type: "completed" }); stream.close(); }
        return Response.json({});
    });
    await runAgent({ id: "view", binding: { engineId: "codex", model: "test", groupId: "test" }, save() {} }, {
        capability: "text", messages: [{ role: "user", content: "查看两次" }], signal: new AbortController().signal,
        tools: { canvas_view_image: tool({ inputSchema: zodSchema(z.object({})), execute: async () => ({ ok: true }),
            toModelOutput: () => ({ type: "content", value: [{ type: "file", mediaType: "image/*", data: { type: "url", url: new URL(key) } }] }) }) },
    });
    assert.deepEqual(replies.map(items => items.length), [2, 1]);
    assert.deepEqual(replies[0][1], { type: "inputImage", imageUrl: "data:image/png;base64,cG5n" });
    assert.deepEqual(reports, [{ engine: "codex", scope: "workbench-image-input", sentImages: 1, sources: { canvas: 1 },
        originalBytes: 3, copyBytes: 3, base64Bytes: 4, savedRatio: 0, processed: 1, reused: 0, deduplicated: 1, failed: 0, tooLarge: false }]);
});

test("插件模型协议均使用视觉副本，HTTP 413 不自动重发，编码失败不调用模型", async t => {
    const runtime = await import("../src/services/api/models/runtime");
    const unused = async () => { throw Error("不应调用其他模型"); };
    if (!runtime.models) runtime.initializeModels({ generateText: unused, generateImages: unused, generateAudio: unused, createVideoTask: unused, queryVideoTask: unused, searchWeb: unused, fetchText: unused });
    const { models } = runtime;
    const { defaultConfig, resolveModelRequestConfig } = await import("../src/stores/use-config-store");
    mockReviewCanvas(t);
    const bodies: string[] = [];
    t.mock.method(models, "fetchText", async (_config, _protocol, _url, init: RequestInit) => {
        bodies.push(String(init.body));
        return new Response("<html>Payload Too Large</html>", { status: 413 });
    });
    const model = "group::writer";
    await storage.images.setItem("image:test-protocol", new Blob([Buffer.from(png, "base64")], { type: "image/png" }));
    t.after(() => storage.images.removeItem("image:test-protocol"));
    const { runAgent } = await import("../src/services/agent/runtime");
    const { agentVisionSchema } = await import("@infinite-canvas/shared/agent-runtime");
    const reports: unknown[] = [];
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
        if (url === "/api/agent/vision-diagnostics") reports.push(JSON.parse(String(init.body)));
        return new Response(null, { status: 204 });
    });
    const send = (scriptId: string) => runAgent({ id: "vision", binding: { engineId: "system", textModel: model }, save() {} }, {
        capability: "text", tools: {}, signal: new AbortController().signal,
        config: resolveModelRequestConfig({ ...defaultConfig, textModel: model, channels: [{ id: "channel", name: "测试", baseUrl: "https://model.invalid",
            groups: [{ id: "group", name: "组", apiKey: "test", models: [{ name: "writer", capability: "text", scriptId }] }],
        }] }, model),
        messages: [
            { role: "user", content: [{ type: "text", text: "查看" }, { type: "file", data: png, mediaType: "image/png" }] },
            { role: "assistant", content: [{ type: "tool-call", toolCallId: "call-1", toolName: "canvas_view_image", input: {} }] },
            { role: "tool", content: [{ type: "tool-result", toolName: "canvas_view_image", toolCallId: "call-1",
                output: { type: "content", value: [{ type: "file", mediaType: "image/*", data: { type: "url", url: new URL("image:test-protocol") } }] } }] },
        ],
    });
    for (const script of ["openai-text", "openai-chat-text", "anthropic-text", "gemini-text"]) {
        await assert.rejects(send(script), /413.*减少附图.*压缩上下文.*新建对话/);
        assert.match(bodies.at(-1)!, /image\/webp/);
        assert.equal(bodies.at(-1)!.split("d2VicA==").length - 1, 2);
        assert.doesNotMatch(bodies.at(-1)!, /iVBORw0/);
    }
    t.mock.method(document, "createElement", () => ({ getContext: () => null }));
    await assert.rejects(send("openai-text"), /图片读取或压缩失败/);
    assert.equal(bodies.length, 4);
    const stats = reports.map(item => agentVisionSchema.parse(item));
    assert.equal(stats.length, 5);
    assert.ok(stats.slice(0, 4).every(item => item.tooLarge && item.sentImages === 2 && item.sources.canvas === 1));
    assert.equal(stats[4].failed, 1);
    assert.equal(stats[4].sentImages, 0);
    assert.equal(stats[4].tooLarge, false);
    assert.ok(!agentVisionSchema.safeParse({ ...stats[0], text: "敏感正文" }).success);
});

test("SketchUp 只接受最新试拍，拒绝并行确认、越过当前机位、重复写入和超限导出", async t => {
    const { round, calls, invoke, preview, confirm, readId } = await cameraRound(t);
    const [first, parallel] = await Promise.all([preview(), confirm()]);
    assert.equal(first.attempt, 1);
    assert.match(parallel.error!, /单独试拍/);
    assert.equal(Buffer.from(round.preview!).toString("base64"), png);
    const output = await round.tools.sketchup_preview_camera.toModelOutput!({ toolCallId: "preview_camera", input: camera, output: first });
    assert.equal(output.type, "json"); // 系统 Agent 只从下一步用户消息取图
    const previous_id = readId();
    assert.equal((await preview({ scene_name: "客厅" })).ok, false);
    assert.equal((await invoke("eval_ruby", { code: "model.save" })).ok, false);
    assert.equal((await confirm({ skip: true })).ok, false);
    assert.equal((await preview({ previous_id, review: "靠左避开门框", eye: [8400, 4050, 1400] })).attempt, 2);
    assert.equal((await confirm({ candidate_id: previous_id })).ok, false);
    for (const max_size of [63, 4097]) assert.equal((await confirm({ max_size })).ok, false);
    assert.deepEqual(calls, ["preview_camera", "preview_camera"]);
    assert.equal((await confirm({ review: "门框已移出画面", max_size: 3840 })).ok, true);
    assert.equal((await confirm()).ok, false);
    assert.equal(round.preview, undefined);
    await round.finish();
    assert.deepEqual(calls.slice(2), ["confirm_camera", "saved", "get_viewport_screenshot", "delivered"]);
});

test("SketchUp 每机位含首次最多三次，参数错误与遮挡分别记录跳过原因，继续下一机位", async t => {
    const { round, calls, preview, confirm, readId } = await cameraRound(t);
    for (const attempt of [1, 2, 3]) {
        const result = await preview({ scene_name: "主卧", eye: [0] });
        assert.equal(result.skipped === true, attempt === 3);
    }
    assert.equal((await preview({ scene_name: "主卧" })).ok, false);
    for (const attempt of [1, 2, 3]) {
        assert.equal((await preview({ previous_id: readId(), review: "避开门框", eye: [8500 + attempt * 50, 4050, 1400] })).attempt, attempt);
    }
    assert.equal((await preview({ previous_id: readId(), review: "再试" })).ok, false);
    assert.equal((await confirm({ skip: true })).skipped, "次卧");
    assert.match(round.skipped[0], /主卧.*eye/);
    assert.match(round.skipped[1], /次卧.*门框/);
    assert.equal((await preview({ scene_name: "客厅" })).attempt, 1);
    assert.deepEqual(calls, Array(4).fill("preview_camera"));
    assert.match((await round.finish())!, /支持图片输入/);
});

test("SketchUp 仅显式人工确认才请求审批，拒绝不落盘", async t => {
    const { round, calls, preview, confirm } = await cameraRound(t);
    await preview();
    const pending = confirm({ manual_review: true });
    await new Promise(resolve => setImmediate(resolve));
    const request = useApprovals.getState().requests[0];
    assert.equal(request.previewPng, png);
    request.decide(false);
    assert.equal((await pending).stop, true);
    assert.match((await round.finish())!, /已取消/);
    assert.deepEqual(calls, ["preview_camera"]);
});

test("SketchUp 传图失败及用户停止后不再派发", async t => {
    const { round, calls, preview, confirm, controller } = await cameraRound(t);
    assert.equal((await preview({ scene_name: "坏图" })).stop, true);
    assert.equal((await confirm()).stop, true);
    assert.match((await round.finish())!, /支持图片输入/);
    controller.abort();
    await assert.rejects(preview(), { name: "AbortError" });
    assert.deepEqual(calls, ["preview_camera"]);
});

test("原生插件可修正明确的 Ruby 错误，取消后不进入下一次重连", async () => {
    const { startSketchupRound } = await import("../src/pages/create/sketchup-tools");
    const { nativeRetry } = await import("../src/services/create/native-file");
    const controller = new AbortController();
    const calls: string[] = [];
    const lease = { async request(_: string, { op }: { op: string }) {
        calls.push(op);
        if (calls.length === 1) throw Object.assign(new LocalAgentError("参数错误"), { code: "script" });
        return { bytes: op === "save" ? 64 : undefined };
    } };
    const round = startSketchupRound({ controller, threadId: "ruby" } as never,
        { tools: {}, current: { file: { id: "model" }, lease }, check() {} } as never, () => {}, () => {});
    const invoke = (code: string) => round.tools.sketchup_eval_ruby.execute!({ code }, { toolCallId: code, messages: [] });
    assert.partialDeepStrictEqual(await invoke("bad"), { ok: false, error: "参数错误", correctable: true });
    assert.equal((await invoke("corrected") as { ok: boolean }).ok, true);
    await round.finish();
    assert.deepEqual(calls, ["eval_ruby", "eval_ruby", "save"]);
    let attempts = 0;
    await assert.rejects(nativeRetry(controller.signal, async () => {
        attempts++;
        controller.abort();
        throw Object.assign(new LocalAgentError("断线"), { retryable: true });
    }), { name: "AbortError" });
    assert.equal(attempts, 1);
});

test("AutoCAD 工具失败后最多自动重连重试 3 次", async () => {
    const controller = new AbortController();
    let calls = 0;
    let reconnects = 0;
    const createLease = () => ({ request: async () => { calls++; throw Object.assign(new LocalAgentError("模拟连接中断"), { retryable: true }); }, close() {} });
    let current = { lease: createLease(), file: { id: "drawing" } };
    const connection = {
        tools: {},
        get current() { return current; },
        async reconnect() { reconnects++; current = { lease: createLease(), file: { id: "drawing" } }; },
        close() {},
        check() {},
    } as never;
    const run = { threadId: "session", key: "session", controller } as never;
    const round = startCadRound(run, connection, async () => {});
    const result = await round.tools.autocad_inspect.execute!({}, { toolCallId: "inspect", messages: [] });
    assert.notEqual((result as { stop?: boolean }).stop, true);
    assert.equal(calls, 3);
    assert.equal(reconnects, 2);
});

test("AutoCAD 审批操作重连后沿用授权并重新确认", async () => {
    const controller = new AbortController();
    let toolCalls = 0;
    let confirmCalls = 0;
    let reconnects = 0;
    const createLease = () => ({
        request: async (action: string) => {
            if (action === "tool") {
                toolCalls++;
                return { approval: { id: "approval-" + toolCalls, title: "执行 AutoCAD 原生命令", detail: "(princ)", directory: "drawing.dwg" } };
            }
            confirmCalls++;
            if (confirmCalls === 1) throw Object.assign(new LocalAgentError("模拟派发前连接中断"), { retryable: true, outcome: "not_started" });
            return { value: "ok" };
        },
        close() {},
    });
    let current = { lease: createLease(), file: { id: "drawing" } };
    const connection = {
        tools: {},
        get current() { return current; },
        async reconnect() { reconnects++; current = { lease: createLease(), file: { id: "drawing" } }; },
        close() {},
        check() {},
    } as never;
    const run = { threadId: "session", key: "session", controller } as never;
    const round = startCadRound(run, connection, async () => {});
    const pending = round.tools.autocad_native.execute!({ kind: "command", code: "_.line\n0,0\n1,1\n" }, { toolCallId: "native", messages: [] });
    let request;
    for (let i = 0; i < 20 && !request; i++) {
        request = useApprovals.getState().requests[0];
        if (!request) await new Promise(resolve => setTimeout(resolve, 0));
    }
    assert.ok(request);
    request.decide(true);
    const result = await pending;
    assert.equal((result as { ok: boolean }).ok, true);
    assert.equal(toolCalls, 2);
    assert.equal(confirmCalls, 2);
    assert.equal(reconnects, 1);
    assert.equal(useApprovals.getState().requests.length, 0);
    const rejected = round.tools.autocad_native.execute!({ kind: "command", code: "_.line" }, { toolCallId: "deny", messages: [] });
    await new Promise(resolve => setTimeout(resolve, 0));
    useApprovals.getState().requests[0].decide(false);
    assert.equal((await rejected as { stop: boolean }).stop, true);
    assert.equal(confirmCalls, 2);
    assert.equal(reconnects, 1);
});

test("原生插件宿主按副本核实写入，回执丢失不重放，未开始才补发", async t => {
    const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { nativePending, NativeError } = await import("../../server/src/native-operation");
    const root = await mkdtemp(join(tmpdir(), "native-host-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const store = nativePending(root, "file", "session");
    let writes = 0;
    const write = async () => ++writes;
    const verify = async () => 128;
    const lost = new NativeError("断线", "connection", true);
    const id = crypto.randomUUID();
    const input = { code: "script" };
    await store.perform(id, "native", input, write, verify);
    const restarted = nativePending(root, "file", "session");
    assert.deepEqual(await restarted.perform(id, "native", input, write, verify), { value: 1, bytes: 128 });
    await assert.rejects(restarted.perform(id, "native", {}, write, verify), { code: "invalid" });
    const next = crypto.randomUUID();
    await assert.rejects(store.perform(next, "save", {}, async () => { throw new NativeError("忙", "busy", true, true); }, verify));
    assert.equal(await store.read(), null);
    await restarted.perform(next, "save", {}, write, verify);
    assert.equal(writes, 2);
    const bridge = crypto.randomUUID();
    await assert.rejects(store.perform(bridge, "draw", {}, async ticket => {
        await mkdir(join(root, "acks"));
        await writeFile(join(root, "acks", `${ticket}.json`), JSON.stringify({ outcome: "completed", value: "handle" }));
        throw lost;
    }, verify), { code: "receipt" });
    assert.equal((await restarted.perform(bridge, "draw", {}, write, verify)).value, "handle");
    const partial = crypto.randomUUID();
    await assert.rejects(store.perform(partial, "eval_ruby", input, async () => { throw lost; }, verify), { code: "pending" });
    assert.equal((await restarted.read())?.operation, "eval_ruby");
    assert.equal(await nativePending(root, "other", "session").read(), null);
    await assert.rejects(restarted.perform(partial, "eval_ruby", input, write, verify), { code: "pending" });
    assert.equal(writes, 2);
});

for (const mode of ["cad", "sketchup"] as const) {
    test(`${mode} 并发准备共用请求，断线三次内复用选择，取消不改走新建`, async t => {
        const { nativeFileTools } = await import("../src/pages/create/native-file-tools");
        const run = { controller: new AbortController(), status() {} } as never;
        const thread = { id: crypto.randomUUID(), pendingFile: mode } as never;
        const requests: { operationId: string; source: string; existing: boolean; attempt: number }[] = [];
        let binds = 0;
        let cancel = false, blocked = "";
        t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
            if (url.endsWith("/lock")) return new Response(new ReadableStream({ start(c) {
                c.enqueue(new TextEncoder().encode("lease\n"));
                init.signal?.addEventListener("abort", () => c.close(), { once: true });
            } }));
            const body = JSON.parse(String(init.body));
            requests.push(body);
            if (blocked) return Response.json({ code: blocked, message: "请检查软件", retryable: false }, { status: 400 });
            if (cancel) return Response.json({ cancelled: true });
            if (body.attempt < 3) return Response.json({ code: "connection", retryable: true }, { status: 503 });
            return Response.json({ [mode === "cad" ? "drawing" : "model"]: { id: body.drawing ?? body.model ?? crypto.randomUUID(), name: "副本" } });
        });
        const first = await nativeFileTools(run, thread, async () => { binds++; });
        const [a, b] = await Promise.all([first.ensure({ source: "auto", existing: true }), first.ensure()]);
        assert.equal(a, b);
        assert.equal(binds, 1);
        assert.equal(new Set(requests.map(r => r.operationId)).size, 1);
        assert.deepEqual(requests.map(r => r.attempt), [1, 2, 3]);
        assert.ok(requests.every(r => r.source === "auto" && r.existing && r.operationId));
        requests.length = 0;
        const [recovered, joined] = await Promise.all([first.reconnect(3), first.ensure()]);
        assert.equal(recovered, joined);
        assert.equal(binds, 1);
        assert.deepEqual(requests.map(r => r.attempt), [3]);
        first.close();
        cancel = true;
        const second = await nativeFileTools(run, thread, async () => assert.fail());
        await assert.rejects(second.ensure({ source: "pick" }), { code: "cancelled" });
        await assert.rejects(second.ensure({ source: "blank" }), { code: "cancelled" });
        assert.equal(second.problem().stop, true);
        assert.equal(requests.length, 2);
        second.close();
        for (const code of ["instance_changed", "wrong_document", ...(mode === "cad" ? ["dialog", "lisp_load", "focus", "read_only"] : ["awaiting_target_activation", "open_rejected"])]) {
            blocked = code;
            const before = requests.length;
            const third = await nativeFileTools(run, thread, async () => assert.fail());
            await assert.rejects(third.ensure(), { code });
            await assert.rejects(third.ensure(), { code });
            assert.equal(third.problem().stop, true);
            assert.equal(requests.length, before + 1);
            third.close();
        }
    });
}

test("AutoCAD 参数错误后可修正并继续，保存断线只恢复同一保存操作", async () => {
    const calls: string[] = [], saves = new Set<string>();
    const lease = { async request(_: string, data: { op: string; operationId: string }) {
        calls.push(data.op);
        if (calls.length === 1) throw Object.assign(new LocalAgentError("图层名不合法"), { code: "parameters" });
        if (data.op === "save") {
            saves.add(data.operationId);
            if (calls.length === 3) throw Object.assign(new LocalAgentError("已取得回执"), { code: "receipt", retryable: true, outcome: "completed" });
            return { bytes: 128 };
        }
        return {};
    } };
    const saved: (number | undefined)[] = [];
    const round = startCadRound({ controller: new AbortController() } as never,
        { tools: {}, current: { file: { id: "drawing" }, lease }, check() {}, async reconnect() {} } as never, bytes => { saved.push(bytes); });
    const layer = (name: string) => round.tools.autocad_layer.execute!({ name }, { toolCallId: name, messages: [] });
    assert.partialDeepStrictEqual(await layer("bad"), { ok: false, correctable: true });
    assert.partialDeepStrictEqual(await layer("墙"), { ok: true });
    assert.equal(await round.finish(), undefined);
    assert.deepEqual(calls, ["layer", "layer", "save", "save"]);
    assert.equal(saves.size, 1);
    assert.deepEqual(saved, [undefined, 128]);
});
