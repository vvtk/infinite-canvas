import { z } from "zod";

export const artifactScopeSchema = z.object({
    threadId: z.string().min(1), canvasId: z.string().min(1).optional(),
    nodeId: z.string().min(1).optional(), pluginId: z.enum(["cadcraft", "sketchup-viewer", "sketchup"]).optional(),
}).strict().refine(s => !!s.nodeId === !!s.pluginId && (!s.nodeId || !!s.canvasId));
export type ArtifactScope = z.infer<typeof artifactScopeSchema>;
export const artifactName = z.string().min(1).refine(name => !/^[. ]|[. ]$|[<>:"/\\|?*\x00-\x1f]/.test(name) && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name));
export const agentArtifactSchema = z.object({
    id: z.string().min(1), name: artifactName, mime: z.string(), bytes: z.number().int().nonnegative(),
    storageKey: z.string().regex(/^artifact:[a-zA-Z0-9_-]+$/), digest: z.string().regex(/^[a-f0-9]{64}$/), createdAt: z.number(),
    purpose: z.enum(["source", "preview", "result", "package"]), scope: artifactScopeSchema, messageId: z.string().min(1),
    // 不保存磁盘路径。仅在原项目本机使用的目录定位凭据由服务端管理。
    location: z.string().uuid().optional(),
}).strict();
export type AgentArtifact = z.infer<typeof agentArtifactSchema>;

const mime: Record<string, string> = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", svg: "image/svg+xml",
    mp4: "video/mp4", webm: "video/webm", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4",
    pdf: "application/pdf", glb: "model/gltf-binary", dxf: "image/vnd.dxf", skp: "application/vnd.sketchup.skp", zip: "application/zip",
};
export function artifactMime(name: string) {
    const ext = name.split(".").pop()?.toLowerCase() ?? "";
    return Object.hasOwn(mime, ext) ? mime[ext] : "application/octet-stream";
}
