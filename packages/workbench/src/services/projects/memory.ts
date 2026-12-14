import { nanoid } from "nanoid";
import { create } from "zustand";
import { memorySchema, type ProjectMemory, type MemorySource } from "@infinite-canvas/shared/creative-project";
import { markProjectActive, projectStorage, projectWrite, useCreativeProjects } from "@workbench/stores/use-creative-project-store";

export const useMemoryVersion = create<number>(() => 0);
function changed(id: string) {
    useMemoryVersion.setState(n => n + 1);
    markProjectActive(id);
}
export async function readMemories(creativeProjectId: string, versionsOf?: string) {
    const db = projectStorage();
    const collection = versionsOf ? db.projectMemoryRevisions : db.projectMemories;
    const items: ProjectMemory[] = [];
    await collection.iterate<ProjectMemory, void>(value => {
        if (value.creativeProjectId === creativeProjectId && (!versionsOf || value.id === versionsOf)) items.push(memorySchema.parse(value));
    });
    return items.sort((a, b) => (versionsOf ? 0 : Number(b.pinned) - Number(a.pinned)) || b.updatedAt - a.updatedAt);
}
export function sourcePath(source: MemorySource) {
    if (source.canvasId) {
        const params = new URLSearchParams();
        if (source.nodeId) params.set("agentNode", source.nodeId);
        if (source.threadId) params.set(source.nodeId ? "agentThread" : "thread", source.threadId);
        return `/canvas/${encodeURIComponent(source.canvasId)}?${params}`;
    }
    return source.sessionId ? `/create?session=${encodeURIComponent(source.sessionId)}` : "";
}

type Change = Partial<Omit<ProjectMemory, "id" | "creativeProjectId" | "updatedAt">>;
export function changeMemory(creativeProjectId: string, previous: ProjectMemory | undefined, patch: Change | null, guard?: () => void) {
    return projectWrite(async () => {
        const project = useCreativeProjects.getState().projects.find(p => p.id === creativeProjectId);
        if (!project || (guard && (!project.memory || !project.autoRecord))) throw new Error("项目记忆不可写");
        const db = projectStorage();
        const id = previous?.id ?? nanoid();
        const current = await db.projectMemories.getItem<ProjectMemory>(id);
        if (current?.updatedAt !== previous?.updatedAt || (current && current.creativeProjectId !== creativeProjectId) || (guard && current?.locked)) throw new Error("记忆已变更或被锁定");
        guard?.();
        if (!patch) {
            const keys: string[] = [];
            await db.projectMemoryRevisions.iterate<ProjectMemory, void>((row, key) => { if (row.id === id && row.creativeProjectId === creativeProjectId) keys.push(key); });
            guard?.();
            await db.projectMemories.removeItem(id);
            changed(creativeProjectId);
            for (const key of keys) await db.projectMemoryRevisions.removeItem(key);
            return;
        }
        const next = memorySchema.parse({ pinned: false, locked: false, source: { agent: "手动添加" }, ...current, ...patch,
            id, creativeProjectId, updatedAt: Math.max(Date.now(), (current?.updatedAt ?? 0) + 1) });
        if (current) await db.projectMemoryRevisions.setItem(`${id}:${current.updatedAt}`, current);
        guard?.();
        await db.projectMemories.setItem(id, next);
        changed(creativeProjectId);
        return next;
    });
}
