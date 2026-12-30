import { setTimeout as delay } from "node:timers/promises";
import { sketchupReadOnly, type SketchupOperation } from "@infinite-canvas/shared/sketchup";
import { nativeMcpStatus } from "../python-bridge.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { SketchupError, type runtime, bridge } from "./install.js";

const failures: Record<string, string> = {
    unsaved: "当前文件有未保存修改，请先保存，再在原对话继续。",
    permission: "SketchUp 工作副本不可写，请检查文件权限。",
    parameters: "SketchUp 参数无效，请核对实体、视角和工具参数。",
    authentication: "SketchUp 扩展认证或版本不匹配，请检查扩展并重启 SketchUp。",
    connection: "SketchUp 扩展连接中断，请检查扩展、端口和软件状态。",
    open_rejected: "SketchUp 未能打开工作副本，请检查文件和软件状态。",
    awaiting_target_activation: "工作副本尚未激活，请切换到对应的 SketchUp 模型窗口后继续。",
    wrong_document: "当前模型不是目标工作副本，请检查已打开的模型。",
    instance_changed: "SketchUp 实例已改变，请重新确认连接。",
    switched: "活动模型或实例已改变，请检查工作副本后在原对话继续。",
    busy: "SketchUp 有未保存的修改或正忙，请先在软件中处理。",
    save: "无法确认 SKP 已保存，请检查模型和写入权限。",
    template: "无法读取 SketchUp 默认模板，请在软件中选择可用的模型模板。",
    image_size: "PNG 超过 32 MiB，请减小导出尺寸，不会自动降级。",
    version: "当前 SketchUp 版本不支持此操作。",
    operation: "SketchUp 未确认操作完成，请核实模型。",
};
const cameraErrors: Record<string, string> = {
    stale: "试拍已失效，模型、视口或场景可能已改变，请重新核实并试拍。",
    scene: "请核对场景名：更新时指定已有场景，新建时不能重名。",
    direction: "相机位置与目标点不能重合，上方向不能为零或平行于视线。",
    lens: "请核对水平视场角、等效焦距、画幅或正交高度，不要混用镜头参数。",
    camera: "请检查相机坐标及参数，当前视口不支持此机位。",
};
export class SketchupClient {
    private client?: Client;
    private instance?: string;
    readonly mcp = nativeMcpStatus("sketchup", bridge);
    async connect(launch: Awaited<ReturnType<typeof runtime>>["launch"], pid: number, signal: AbortSignal) {
        await this.close();
        this.mcp.set("connecting");
        const client = this.client = new Client({ name: "infinite-canvas-sketchup", version: "1" });
        client.onclose = () => {
            if (client !== this.client) return;
            this.client = undefined;
            this.mcp.set("error");
        };
        const env: Record<string, string> = {};
        for (const key of ["ProgramData", "ALLUSERSPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "TEMP", "TMP"]) {
            if (process.env[key]) env[key] = process.env[key]!;
        }
        try {
            await client.connect(new StdioClientTransport({ ...launch, env, stderr: "ignore" }), { signal, timeout: 120_000 });
            const tools = await client.listTools({}, { signal, timeout: 120_000 });
            if (!tools.tools.some(t => t.name === "canvas_sketchup")) throw new SketchupError(failures.authentication, "extension");
            const ready = await this.call("ready", "", { pid }, signal);
            if (ready?.pid !== pid || typeof ready.instance !== "string" || !ready.instance) {
                throw new SketchupError(failures.instance_changed, "instance_changed", false, true, { step: "instance" });
            }
            if (ready.version !== "0.5.0") throw new SketchupError(failures.authentication, "extension", false, true, { step: "extension_version" });
            if (ready.guard !== 9) throw new SketchupError("请保存工作并重启 SketchUp，加载更新后的「无限画布 SketchUp」扩展。", "extension", false, true, { step: "extension_version" });
            this.instance = ready.instance;
            return ready;
        } catch (error) {
            await this.close(!signal.aborted || signal.reason?.name === "TimeoutError");
            if (error instanceof SketchupError && error.diagnostic) throw error;
            const known = error instanceof SketchupError ? error : undefined;
            const message = known && known.code !== "connection" ? known.message
                : "SketchUp 扩展握手失败，请检查启动弹窗和扩展状态，保存工作并重启 SketchUp。";
            throw new SketchupError(message, known?.code ?? "connection", known?.retryable ?? true, true, { step: "extension_handshake" });
        }
    }
    async call(op: string, target: string, data: unknown, signal: AbortSignal, ticket?: string) {
        const client = this.client;
        if (!client || signal.aborted) throw new SketchupError("SketchUp 连接已中断", "connection", true, true);
        const timeout = op === "ready" ? 120_000 : ["open_request", "open", "new", "save", "confirm_camera"].includes(op) ? 300_000 : 60_000;
        try {
            signal.throwIfAborted();
            const result = await client.callTool({ name: "canvas_sketchup", arguments: { op, target, ticket, data: op === "ready" ? data : { ...data as object, instance: this.instance } } }, undefined, { signal, timeout });
            const first = Array.isArray(result.content) && result.content[0];
            const canRepeat = op === "active" || op === "open" || op === "ready" || sketchupReadOnly.has(op as SketchupOperation);
            if (result.isError || first?.type !== "text") throw new SketchupError(failures.operation, "operation", canRepeat);
            const reply = JSON.parse(first.text);
            if (op === "eval_ruby" && reply?.error === "ruby") {
                const reason = reply.kind === "page_camera" ? "场景不支持 page.camera=，请先设置当前视口相机，再调用 page.update(PAGE_USE_CAMERA)"
                    : reply.kind === "NoMethodError" ? "调用了不存在的方法 (NoMethodError)"
                    : reply.kind === "SyntaxError" ? "语法错误 (SyntaxError)"
                    : reply.kind === "ArgumentError" ? "参数错误 (ArgumentError)" : "请检查脚本和模型状态";
                const line = Number.isSafeInteger(reply.line) && reply.line > 0 ? `第 ${reply.line} 行` : "";
                const hint = reply.hint === "arity" ? "请检查方法的参数个数。"
                    : reply.hint === "vector" ? "请传入向量；Vector3d 的 * 是叉积，不用于数乘。"
                    : reply.hint === "point" ? "请检查三维点的坐标和单位。" : "";
                const rubyError = `SketchUp Ruby 执行失败${line}：${reason}。${hint}`;
                if (reply.modified !== false) throw new SketchupError(`${rubyError}请核实模型修改后在原对话继续。`);
                return { rubyError };
            }
            if (reply?.ok !== true) {
                const code = Object.hasOwn(failures, reply?.error) ? reply.error : "operation";
                if (code === "parameters" && Object.hasOwn(cameraErrors, reply.field)) {
                    throw new SketchupError(cameraErrors[reply.field], code, false, reply.not_started === true);
                }
                const transient = process.platform === "darwin" && (op === "open_request" || op === "open_status")
                    ? code === "connection" && reply.not_started === true : code === "switched" || code === "connection" || code === "busy" || code === "operation" && canRepeat;
                throw new SketchupError(failures[code], code, transient, reply?.not_started === true);
            }
            return reply.value;
        } catch (error) {
            if (error instanceof SketchupError && error.code === "parameters") throw error;
            await this.close(!signal.aborted || signal.reason?.name === "TimeoutError");
            if (error instanceof SketchupError) throw error;
            throw new SketchupError(op === "ready" ? "SketchUp 启动超时，请启用无限画布扩展、处理弹窗并重启软件。" : "SketchUp 操作超时或中断。", "connection", op !== "open_request" && op !== "open_status");
        }
    }
    async close(failed = false) {
        const client = this.client;
        if (!client) return;
        this.client = undefined;
        this.mcp.set(failed ? "error" : "stopped");
        await client.close().catch(() => {});
    }
}

// Return to SketchUp’s UI loop between calls. Only the final, ticketed new may edit the model.
export async function openMacModel(client: Pick<SketchupClient, "call">, target: string,
    request: { operationId: string; pid: number; blank: boolean }, resume: boolean, signal: AbortSignal, status: (text: string) => void, onOpen?: (dispatched: boolean) => void) {
    const budget = AbortSignal.any([signal, AbortSignal.timeout(300_000)]);
    budget.throwIfAborted();
    let state = resume ? undefined : await client.call("open_request", target, request, budget);
    if (!resume && !["accepted", "waiting", "wrong_document", "bound", "active"].includes(state?.state)) throw new SketchupError(failures.operation);
    if (state) onOpen?.(state.dispatched === true);
    const wait = AbortSignal.any([budget, AbortSignal.timeout(10_000)]);
    try {
        if (state?.state !== "bound" && state?.state !== "active") status("正在等待 SketchUp 激活工作副本");
        while (state?.state !== "bound" && state?.state !== "active") {
            if (state) await delay(250, undefined, { signal: wait });
            wait.throwIfAborted();
            state = await client.call("open_status", target, request, wait);
            wait.throwIfAborted();
            if (!["waiting", "wrong_document", "bound", "active"].includes(state?.state)) throw new SketchupError(failures.operation);
            onOpen?.(state.dispatched === true);
        }
    } catch (error) {
        signal.throwIfAborted();
        if (!wait.aborted) {
            if (error instanceof SketchupError && error.notStarted) throw new SketchupError(error.message, error.code);
            throw error;
        }
        const code = state?.state === "wrong_document" ? "wrong_document" : "awaiting_target_activation";
        throw new SketchupError(failures[code], code);
    }
    budget.throwIfAborted();
    status("正在确认 SketchUp 模型身份");
    if (request.blank ? state.state !== "active" || !/^[a-f0-9]{64}$/.test(state.templateDigest) : state.state !== "bound") {
        throw new SketchupError(failures.wrong_document, "wrong_document");
    }
    return { templateDigest: state.templateDigest as string | undefined, budget };
}
