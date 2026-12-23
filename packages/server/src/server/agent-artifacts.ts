import { randomUUID } from "node:crypto";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Express } from "express";
import { z } from "zod";
import { artifactName, artifactScopeSchema, type ArtifactScope } from "@infinite-canvas/shared/agent-artifact";
import { readDiskJson, writeDiskJson } from "../storage/records.js";
import type { FsStorage } from "../storage/fs-storage.js";

async function owner(storage: FsStorage, scope: ArtifactScope) {
    const { threadId, canvasId, nodeId, pluginId } = scope;
    // 原生 SketchUp 截图由工作台直接交付，不授予按路径读取项目文件的权限。
    if (pluginId === "sketchup") return;
    if (pluginId) {
        const key = `${pluginId === "cadcraft" ? "agent-history" : "sketchup-agent-history"}:${JSON.stringify([canvasId, nodeId])}`;
        const history = await storage.read<{ threads: { id: string }[] }>(`plugin:${pluginId}`, key);
        const project = await storage.read<{ nodes: { id: string; type: string }[] }>("projects", canvasId!);
        if (!history?.value?.threads.some(t => t.id === threadId) || !project?.value?.nodes.some(n => n.id === nodeId && n.type === (pluginId === "cadcraft" ? "cadcraft:drawing" : "sketchup-viewer:model"))) return;
    } else {
        const thread = await storage.read<{ id: string; projectId?: string }>(canvasId ? "chats" : "agentRecords", threadId);
        if (thread?.value?.id !== threadId || thread.value.projectId !== canvasId) return;
    }
    return canvasId ? `canvas:${canvasId}` : `session:${threadId}`;
}

// 只读真实项目内的常规成果。拒绝链接、联接、硬链接、设备路径、隐藏目录与凭据。
export async function projectFile(root: string, input: string) {
    const source = /^file:/i.test(input) ? fileURLToPath(input) : input;
    if (/^(?:\\\\|\/\/)|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(source)) throw Error();
    const base = await realpath(root);
    if (path.relative(root, base)) throw Error();
    const file = path.resolve(base, source);
    const relative = path.relative(base, file);
    const parts = relative.split(path.sep);
    if (!relative || path.isAbsolute(relative) || parts.some(p => !artifactName.safeParse(p).success || /(?:^|[_. -])(?:private|passwords?|secrets?|credentials?|tokens?|api[-_]?keys?|id_rsa|id_ed25519|ssh|config|settings|node_modules)(?:[_. -]|$)/i.test(p))) throw Error();
    if (!/\.(?:png|jpe?g|gif|webp|avif|svg|mp4|webm|mp3|wav|ogg|m4a|pdf|glb|skp|dxf|dwg|obj|stl|fbx|gltf|blend|psd|ai|docx?|xlsx?|pptx?|zip|csv|txt|md|json|xml|py|[jt]sx?|css|html?|sql|rs|go|java|cpp|c|h)$/i.test(file)) throw Error();
    let current = base;
    for (const part of parts) {
        current = path.join(current, part);
        if ((await lstat(current)).isSymbolicLink()) throw Error();
    }
    if (path.relative(file, await realpath(file))) throw Error();
    const info = await lstat(file);
    if (!info.isFile() || info.nlink !== 1) throw Error();
    const handle = await open(file, "r");
    try {
        const actual = await handle.stat();
        if (actual.ino !== info.ino || actual.dev !== info.dev || actual.nlink !== 1 || path.relative(file, await realpath(file))) throw Error();
        return { file, bytes: await handle.readFile() };
    } finally { await handle.close(); }
}

export function mountArtifacts(app: Express, storage: FsStorage, reveal: (directory: string) => Promise<void>) {
    const index = path.join(storage.directory, "private", "agent-locations.json");
    type Location = { id: string; member: string; project: string; relative: string };
    app.post("/api/agent/artifact", async (req, res) => {
        try {
            const { scope, source, location } = z.object({ scope: artifactScopeSchema, source: z.string().min(1).optional(), location: z.string().uuid().optional() }).strict().parse(req.body);
            if (!!source === !!location) throw Error();
            const result = await storage.projectOperation(async folders => {
                const member = await owner(storage, scope);
                if (!member) throw Error();
                const { cwd, project } = await folders.workingDirectory(member);
                if (!project) return;
                // 定位记录只留在工作区私有目录；重启或项目迁移后仍要重新核验归属与真实路径。
                const locations = await readDiskJson<Location[]>(index) ?? [];
                if (location) {
                    const saved = locations.find(row => row.id === location && row.member === member && row.project === project);
                    if (!saved) throw Error();
                    return { ...await projectFile(cwd, saved.relative), id: location };
                }
                const result = await projectFile(cwd, source!);
                const relative = path.relative(cwd, result.file);
                const saved = locations.find(row => row.member === member && row.project === project && row.relative === relative);
                const id = saved?.id ?? randomUUID();
                if (!saved) await writeDiskJson(index, [...locations, { id, member, project, relative }]);
                return { ...result, id };
            });
            if (!result) return void res.status(403).json({ message: "共享目录需要手动选择文件" });
            if (location) {
                await reveal(path.dirname(result.file));
                return void res.json({ ok: true });
            }
            res.setHeader("X-Artifact-Location", result.id);
            res.setHeader("X-Artifact-Name", encodeURIComponent(path.basename(result.file)));
            res.setHeader("Content-Disposition", "attachment");
            res.type("application/octet-stream").send(result.bytes);
        } catch { res.status(403).json({ message: "文件不存在或不在当前会话授权范围内" }); }
    });
}
