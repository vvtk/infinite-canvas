import { cadDiagnostic, type CadDiagnostic } from "../native-operation.js";
import { nativeMcpStatus } from "../python-bridge.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CadError, runtime, bridge } from "./install.js";

const deadlines: Record<string, number> = { probe: 120_000, launch: 120_000, open: 300_000, convert: 300_000, save: 300_000 };
const failures: Record<string, string> = {
    ambiguous: "检测到多个 AutoCAD 实例，无法唯一确定目标，请指定实例。",
    missing: "未检测到可自动化的 AutoCAD，请从 Autodesk 安装并激活完整版后重试。",
    unsaved: "当前文件有未保存修改，请先保存，再在原对话继续。",
    automation: "请在 macOS「隐私与安全性 → 自动化」中允许无限画布控制系统事件或 AutoCAD，授权后在原对话继续。",
    accessibility: "请在 macOS「隐私与安全性 → 辅助功能」中允许无限画布，授权后在原对话继续。",
    permission: process.platform === "win32" ? "请检查 AutoCAD 自动化和工作副本的读写权限。" : "请在 macOS 隐私与安全性中允许辅助功能和自动化，确认 AutoCAD 的脚本加载授权后在原对话继续。",
    read_only: "目标图纸为只读，请检查工作副本的写入权限。",
    open_rejected: "AutoCAD 未能打开工作副本，请检查图纸和软件状态。",
    instance_changed: "AutoCAD 实例已改变，请重新确认连接。",
    wrong_document: "当前图纸不是目标工作副本，请切换到目标图纸后继续。",
    switched: "活动图纸已改变或无法核实，请检查工作副本后在原对话继续。",
    dialog: "请先处理 AutoCAD 中的弹窗，再在原对话继续。",
    focus: "无法确认当前 AutoCAD 窗口，请将目标窗口切到前台后继续。",
    applescript: "AutoCAD 自动化脚本执行失败，请查看连接诊断。",
    lisp_load: "AutoCAD 加载 AutoLISP 失败或被取消。请检查命令行和安全加载提示，先核实图纸再继续，不要关闭安全加载。",
    busy: process.platform === "darwin" ? "AutoCAD 正在启动或暂时无响应，请检查软件状态后继续。" : "AutoCAD 正忙或有待处理的对话框，请先回到软件检查，再继续。",
    save: "未确认 DWG 已保存，请在 AutoCAD 检查图纸与写入权限。",
    operation: "AutoCAD 未确认操作完成，可能已部分执行。请先核实图纸。",
};

export class AutoCadMissing extends CadError {}

export class CadClient {
    constructor(private readonly mac = process.platform === "darwin") {}
    private client?: Client;
    readonly mcp = nativeMcpStatus("cad", bridge);
    async connect(confirm: () => Promise<boolean>, signal: AbortSignal) {
        if (this.client) return;
        const options = await runtime(confirm, signal);
        signal.throwIfAborted();
        const client = this.client = new Client({ name: "infinite-canvas-autocad", version: "1" });
        client.onclose = () => {
            if (client !== this.client) return;
            this.client = undefined;
            this.mcp.set("error");
        };
        // MCP 默认环境不含公共数据目录，COM 冷启动的 AutoCAD 许可代理会找不到本机服务地址。
        const env: Record<string, string> = {};
        if (process.platform === "win32") {
            if (process.env.ProgramData) env.ProgramData = process.env.ProgramData;
            if (process.env.ALLUSERSPROFILE) env.ALLUSERSPROFILE = process.env.ALLUSERSPROFILE;
        }
        const transport = new StdioClientTransport({ ...options, env, stderr: "ignore" });
        try {
            await client.connect(transport, { signal, timeout: deadlines.launch });
        } catch {
            await this.close(!signal.aborted);
            throw new CadError("AutoCAD 连接组件启动失败，请检查本机组件或重新安装", "connection", true);
        }
    }
    async call(op: string, target: string, input: unknown, signal: AbortSignal, ticket?: string, report?: (info: CadDiagnostic) => void) {
        if (!this.client || signal.aborted) throw new CadError("AutoCAD 连接已中断", "connection", true, true);
        const withFile = this.mac && op === "launch" && !!(input as { withFile?: boolean })?.withFile;
        try {
            const result = await this.client.callTool({ name: "canvas_cad", arguments: { op, target, ticket, input } }, undefined, { signal, timeout: deadlines[op] ?? 60_000 });
            const first = Array.isArray(result.content) && result.content[0];
            const canRepeat = this.mac ? !withFile && ["probe", "launch", "active", "inspect"].includes(op) : ["launch", "active", "open", "inspect", "viewport", "zoom"].includes(op);
            if (result.isError || first?.type !== "text") throw new CadError(failures.operation, "operation", canRepeat);
            const reply = JSON.parse(first.text);
            if (reply.error === "missing") throw new AutoCadMissing(failures.missing);
            if (!reply.ok) {
                const code = typeof reply.error === "string" && Object.hasOwn(failures, reply.error) ? reply.error : "operation";
                const diagnostic = cadDiagnostic.safeParse(reply).data;
                const notStarted = reply.not_started === true;
                const transient = this.mac ? code === "busy" && notStarted : code === "switched" || code === "busy" || (code === "operation" && canRepeat) || (code === "focus" && notStarted && diagnostic?.step !== "focus_wait");
                const number = diagnostic?.appleScriptNumber;
                const message = code === "busy" && diagnostic?.step === "permissions"
                    ? "未收到 macOS「系统事件」的权限检查结果。请检查系统授权弹窗，并在「隐私与安全性」中核对无限画布的自动化和辅助功能权限后重试。"
                    : code === "busy" && diagnostic?.step === "receipt"
                    ? "等待 AutoCAD 命令回执超时，请检查目标图纸、命令行和脚本加载提示，再在原对话继续。"
                    : code === "applescript" && number != null ? `AutoCAD 自动化脚本执行失败（诊断编号 ${number}）。` : failures[code];
                throw new CadError(message, code, transient, notStarted, diagnostic);
            }
            if (report) {
                const info = cadDiagnostic.safeParse(reply).data;
                if (info) report(info);
            }
            return reply.value as string;
        } catch (error) {
            await this.close(!signal.aborted);
            if (error instanceof CadError) throw error;
            // The MCP timer can win the race with the adapter's own deadline.
            if (this.mac && (signal.reason?.name === "TimeoutError" || !signal.aborted && error instanceof McpError && error.code === ErrorCode.RequestTimeout)) {
                if (op === "launch" || op === "probe") throw new CadError("AutoCAD 启动超时，请检查软件是否就绪。", "busy", false, !withFile, { step: "startup" });
                if (op === "open") throw new CadError("等待目标图纸激活超时，请切换到工作副本后继续。", "busy", false, false, { step: "document_wait" });
                throw new CadError("等待 AutoCAD 命令回执超时，请先核实当前图纸。", "busy", false, false, { step: "receipt" });
            }
            if ((op === "launch" || op === "probe") && this.mac) {
                throw new CadError("AutoCAD 启动超时或连接中断，请检查软件是否就绪。", "connection", !withFile, !withFile, { step: "startup" });
            }
            if (op === "open" && this.mac) {
                throw new CadError("未确认目标图纸已激活，请切换到工作副本后继续。", "connection", false, false, { step: "document_wait" });
            }
            throw new CadError("AutoCAD 操作超时或连接中断。", "connection", true);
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
