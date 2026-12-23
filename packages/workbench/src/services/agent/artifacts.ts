import { tool, zodSchema, type ToolSet } from "ai";
import { z } from "zod";
import { zip } from "fflate";
import { artifactMime, artifactName, type AgentArtifact, type ArtifactScope } from "@infinite-canvas/shared/agent-artifact";
import { blobSha256 } from "@infinite-canvas/shared/utils/sha256";
import { storage } from "@workbench/services/storage/runtime";
import { localRequest, LocalAgentError } from "./local";

export const deliveryInstruction = "生成文件时交付本轮真实成品、已有预览和可编辑原件。文本和代码用 artifact_create，项目内文件用 artifact_register 逐个登记；节点保存的原件由宿主自动交付。原生 SketchUp 导出的 PNG 已自动登记，用 artifact_list 核对；其他未登记的本地图片用 artifact_register 逐张登记实际文件，缺少工具时说明无法登记。禁止用命令行打印、复制或转述图片 Base64、dataURL 作为工具参数。不要交付临时文件、凭据或内部脚本，不编造路径、下载链接或格式，禁止输出磁盘路径。可用 artifact_list 核对，失败时如实说明。仅在用户要求时转换格式或打包，不触发下载。";
export async function localFile(scope: ArtifactScope, source: string, signal: AbortSignal) {
    const response = await localRequest("artifact", { scope, source }, signal);
    const name = artifactName.parse(decodeURIComponent(response.headers.get("X-Artifact-Name") ?? ""));
    return { file: new File([await response.blob()], name, { type: artifactMime(name) }), location: response.headers.get("X-Artifact-Location") ?? undefined };
}
export async function readArtifact(item: AgentArtifact) {
    const blob = await storage.media.getItem<Blob>(item.storageKey);
    if (!blob || blob.size !== item.bytes || await blobSha256(blob) !== item.digest) throw Error("本机缺少此版本的文件或文件已损坏");
    return new File([blob], item.name, { type: artifactMime(item.name) });
}
export async function saveArtifact(scope: ArtifactScope, messageId: string, file: File, purpose: AgentArtifact["purpose"], location?: string): Promise<AgentArtifact> {
    const name = artifactName.parse(file.name);
    const id = crypto.randomUUID(), storageKey = `artifact:${id}`;
    const item = { id, storageKey, name, purpose, scope, messageId, ...(location && { location }), createdAt: Date.now(), bytes: file.size, mime: artifactMime(name), digest: await blobSha256(file) };
    // 原件始终作为二进制附件存储，绝不将 HTML/脚本作为同源网页提供。
    await storage.media.setItem(storageKey, new Blob([file], { type: "application/octet-stream" }));
    await readArtifact(item);
    return item;
}
export async function packageFiles(files: File[], name = "交付文件.zip") {
    const entries: Record<string, Uint8Array> = Object.create(null);
    const used = new Set<string>();
    for (const file of files) {
        let target = artifactName.parse(file.name);
        const split = target.lastIndexOf(".");
        for (let i = 2; used.has(target.toLowerCase()); i++) {
            target = split < 0 ? `${file.name} (${i})` : `${file.name.slice(0, split)} (${i})${file.name.slice(split)}`;
        }
        used.add(target.toLowerCase());
        entries[target] = new Uint8Array(await file.arrayBuffer());
    }
    return new Promise<File>((resolve, reject) => zip(entries, (err, bytes) => err ? reject(err) : resolve(new File([new Uint8Array(bytes)], name, { type: "application/zip" }))));
}
export async function exportSkp(file: File, signal: AbortSignal) {
    const { pluginRegistry } = await import("@workbench/lib/plugins/registry");
    const { nodes } = await import("@infinite-canvas/plugin-sdk/builtin");
    const entry = pluginRegistry.getSnapshot(nodes).find(row => row.pluginId === "sketchup-viewer" && row.value.type === "sketchup-viewer:model");
    const convert = entry?.value.exportSkp;
    if (!entry || !convert || !/\.glb$/i.test(file.name)) throw Error("需要 GLB 原件和已启用的 SketchUp 导出功能");
    return pluginRegistry.track(entry, () => convert(file, AbortSignal.any([signal, entry.signal])));
}

const sketchupSource = (scope?: ArtifactScope) => scope?.pluginId === "sketchup-viewer" || scope?.pluginId === "sketchup" ? scope.nodeId : undefined;
const receipt = ({ id, name, bytes, mime, purpose, scope }: AgentArtifact) => ({
    id, name, bytes, mime, purpose, sourceNodeId: sketchupSource(scope),
});
export function artifactTools(scope: ArtifactScope, messageId: string, signal: AbortSignal, history: AgentArtifact[], publish: (files: AgentArtifact[]) => void, stopped = () => false) {
    const known = new Map(history.map(f => [f.id, f]));
    const current: AgentArtifact[] = [];
    // 同一素材可来自多个模型，关联只属于本轮对话，不写到共享素材上。
    const sources = new Map<string, Map<string | undefined, AgentArtifact | undefined>>();
    function recordAsset(assetId: string, artifactId?: string) {
        const item = artifactId ? known.get(artifactId) : undefined;
        const entries = sources.get(assetId) ?? new Map();
        entries.set(sketchupSource(item?.scope), item);
        sources.set(assetId, entries);
    }
    function assetSource(assetId: string, artifactId?: string): AgentArtifact | undefined {
        check();
        if (artifactId !== undefined) {
            const item = known.get(artifactId);
            if (!item?.mime.startsWith("image/")) throw Error("ARTIFACT_IMAGE_MISMATCH");
            return item;
        }
        const entries = sources.get(assetId);
        if (entries && entries.size > 1) throw Error("ARTIFACT_SOURCE_AMBIGUOUS");
        return entries?.values().next().value;
    }
    function check() {
        signal.throwIfAborted();
        if (stopped()) throw Error("任务已结束");
    }
    function accept(files: AgentArtifact[]) {
        check();
        for (const item of files) {
            if (current.some(f => f.id === item.id || f.scope.nodeId === item.scope.nodeId && f.name === item.name && f.digest === item.digest)) continue;
            known.set(item.id, item);
            current.push(item);
        }
        publish([...current]);
    }
    async function deliver(get: () => Promise<{ file: File; location?: string }>, purpose: AgentArtifact["purpose"]) {
        try {
            check();
            const { file, location } = await get();
            check();
            const digest = await blobSha256(file);
            const existing = () => current.find(f => f.scope.nodeId === scope.nodeId && f.name === file.name && f.digest === digest);
            const item = existing() ?? await saveArtifact(scope, messageId, file, purpose, location);
            accept([item]);
            return { ok: true, status: "delivered", ...receipt(existing()!) };
        } catch (error) {
            signal.throwIfAborted();
            return { ok: false, error: error instanceof LocalAgentError ? error.message : "未能交付，请核对文件、格式和存储状态，保留已有成果。" };
        }
    }
    async function get(id: string) {
        check();
        const file = known.get(id);
        if (!file) throw Error("无此文件");
        return readArtifact(file);
    }
    const tools: ToolSet = {
        artifact_create: tool({ description: "创建并交付 UTF-8 文本、代码或数据源文件，不支持二进制。", inputSchema: zodSchema(z.object({ name: artifactName.refine(name => /\.(txt|md|csv|json|xml|[jt]sx?|html?|css|py|sql|rs|java|go|c|cpp|h|svg|yaml|yml|toml|sh|ps1|r|rb|vue|tsv)$/i.test(name)), content: z.string() })),
            execute: ({name, content}) => deliver(async () => {
                if (/\.json$/i.test(name)) JSON.parse(content);
                return { file: new File([content], name) };
            }, "source") }),
        artifact_list: tool({ description: "列出本对话交付过的文件及其 ID。", inputSchema: zodSchema(z.object({})), execute: async () => ({ ok: true, files: [...known.values()].map(receipt) }) }),
        artifact_export: tool({ description: "按用户要求将已交付 GLB 转为可编辑 SKP。", inputSchema: zodSchema(z.object({ id: z.string(), format: z.literal("skp") })),
            execute: ({id}) => deliver(async () => ({ file: await exportSkp(await get(id), signal) }), "source") }),
        artifact_package: tool({ description: "将本对话指定文件打包为 ZIP。", inputSchema: zodSchema(z.object({ ids: z.array(z.string()).min(1) })),
            execute: ({ids}) => deliver(async () => ({ file: await packageFiles(await Promise.all([...new Set(ids)].map(get))) }), "package") }),
    };
    if (storage.kind === "server") tools.artifact_register = tool({ description: "登记本次任务生成的项目文件，传项目相对路径。", inputSchema: zodSchema(z.object({ path: z.string().min(1), purpose: z.enum(["result", "source", "preview"]) })),
        execute: ({path, purpose}) => deliver(() => localFile(scope, path, signal), purpose) });
    return { tools, accept, get, recordAsset, assetSource };
}

export type CanvasDelivery = Pick<ReturnType<typeof artifactTools>, "get" | "recordAsset" | "assetSource">;
