import { projectDirectories } from "@workbench/services/agent/directories";
import { create } from "zustand";
import { nanoid } from "nanoid";
import { creativeProjectSchema, projectMemberSchema, type CreativeProject, type ProjectMember, type ProjectMemberKey } from "@infinite-canvas/shared/creative-project";
import { storage } from "@workbench/services/storage/runtime";

export function projectStorage() {
    if (!storage.creative) throw new Error("当前存储不支持项目");
    return storage.creative;
}

type ProjectState = {
    projects: CreativeProject[];
    members: Partial<Record<ProjectMemberKey, ProjectMember>>;
    ready: boolean;
    error: boolean;
};
export const useCreativeProjects = create<ProjectState>(() => ({ projects: [], members: {}, ready: false, error: false }));
const store = useCreativeProjects;
let loading: Promise<void> | undefined;
function sorted(projects: CreativeProject[], members: ProjectState["members"]) {
    const activity = new Map(projects.map(p => [p.id, p.updatedAt]));
    for (const row of Object.values(members)) if (row) activity.set(row.creativeProjectId, Math.max(activity.get(row.creativeProjectId) ?? 0, row.updatedAt));
    return projects.sort((a, b) => Number(b.pinned) - Number(a.pinned) || activity.get(b.id)! - activity.get(a.id)!);
}
export function loadProjects() {
    if (!storage.creative) return Promise.resolve();
    return loading ??= (async () => {
        const db = projectStorage();
        const projects: CreativeProject[] = [], members: ProjectState["members"] = {};
        await Promise.all([
            db.creativeProjects.iterate((value, key) => {
                const project = creativeProjectSchema.parse(value);
                if (key !== project.id) throw new Error("项目编号不匹配");
                projects.push(project);
            }),
            db.creativeProjectMembers.iterate((value, key) => {
                if (/^(canvas|session|asset):/.test(key)) members[key as ProjectMemberKey] = projectMemberSchema.parse(value);
            }),
        ]);
        store.setState({ projects: sorted(projects, members), members, ready: true, error: false });
    })().catch(error => {
        loading = undefined;
        store.setState({ error: true });
        throw error;
    });
}

export function ownerOf(key: ProjectMemberKey, state = store.getState()) {
    const id = state.members[key]?.creativeProjectId;
    return id ? state.projects.find(p => p.id === id) : undefined;
}

// 归属和项目删除串行提交，只有持久化成功后才更新选择器和请求上下文。
let pending = Promise.resolve();
export function projectWrite<T>(action: () => Promise<T>) {
    const task = pending.then(loadProjects).then(action);
    pending = task.then(() => {}, () => {});
    return task;
}
export function saveProject(patch: Partial<CreativeProject> & { id?: string }) {
    return projectWrite(async () => {
        const { projects, members } = store.getState();
        const current = projects.find(p => p.id === patch.id);
        if (patch.id && !current) throw new Error("项目已删除");
        const { useAssetStore, flushAssetWrites } = await import("./use-asset-store");
        const library = useAssetStore.getState();
        const name = (patch.name ?? current?.name ?? "").trim();
        if (!name) throw new Error("请输入项目名称");
        const defaultFolder = current?.defaultFolder ?? library.addFolder(name, null);
        const project = creativeProjectSchema.parse({
            id: nanoid(), description: "", pinned: false, archived: false, memory: true, autoRecord: true, searchHistory: true,
            folders: [], ...current, ...patch, defaultFolder, name, updatedAt: Date.now(),
        });
        const rename = current && name !== current.name && library.folders.find(f => f.id === defaultFolder)?.name === current.name;
        try {
            if (rename) library.updateFolder(defaultFolder, { name });
            await flushAssetWrites();
            await projectStorage().creativeProjects.setItem(project.id, project);
        } catch (error) {
            if (!current) library.removeFolder(defaultFolder);
            else if (rename) library.updateFolder(defaultFolder, { name: current.name });
            throw error;
        }
        store.setState({ projects: sorted([...projects.filter(p => p.id !== project.id), project], members) });
        return project;
    });
}
// 活动排序单独写回，不让时间戳保存失败影响已完成的创作。
export function markProjectActive(id: string) {
    const updatedAt = Date.now();
    void projectWrite(async () => {
        const { projects, members } = store.getState();
        const current = projects.find(p => p.id === id);
        if (!current || current.updatedAt >= updatedAt) return;
        const next = await projectStorage().creativeProjects.setItem(id, { ...current, updatedAt });
        store.setState({ projects: sorted(projects.map(p => p.id === id ? next : p), members) });
    }).catch(error => console.error("[projects] update activity", error));
}

// 页面切换时仍可能有生成任务收尾。所有移动入口共用同一份运行状态。
export const useProjectRuns = create<Partial<Record<ProjectMemberKey, number>>>(() => ({}));
export function beginProjectRun(key: ProjectMemberKey) {
    const project = ownerOf(key);
    if (project && !useProjectRuns.getState()[key]) markProjectActive(project.id);
    useProjectRuns.setState(state => ({ [key]: (state[key] ?? 0) + 1 }));
    return () => useProjectRuns.setState(state => {
        const next = { ...state };
        const count = (state[key] ?? 0) - 1;
        if (count > 0) next[key] = count;
        else delete next[key];
        return next;
    }, true);
}
export function assignProject(key: ProjectMemberKey, id?: string) {
    return projectWrite(async () => {
        if (useProjectRuns.getState()[key]) throw new Error("请先停止当前任务");
        const state = store.getState();
        if (id && !state.projects.some(p => p.id === id && (!p.archived || ownerOf(key)?.id === id))) throw new Error("项目不可用");
        const members = { ...state.members };
        const { creativeProjectMembers: db, projectConversationIndex } = projectStorage();
        const oldId = members[key]?.creativeProjectId;
        if (oldId && oldId !== id && !key.startsWith("asset:")) await projectConversationIndex.removeItem(oldId);
        if (id) members[key] = await db.setItem(key, { creativeProjectId: id, updatedAt: Date.now() });
        else {
            await db.removeItem(key);
            delete members[key];
        }
        store.setState({ members, projects: sorted([...state.projects], members) });
    });
}
export function deleteProject(id: string) {
    return projectWrite(async () => {
        const db = projectStorage(), state = store.getState();
        if (Object.keys(useProjectRuns.getState()).some(key => ownerOf(key as ProjectMemberKey)?.id === id)) throw new Error("请先停止项目中的任务");
        if (storage.kind === "server") await projectDirectories.request("detach", id);
        const members = { ...state.members };
        for (const collection of [db.projectMemories, db.projectMemoryRevisions, db.projectConversationIndex, db.creativeProjectMembers]) {
            const keys: string[] = [];
            await collection.iterate<{ creativeProjectId: string }, void>((row, key) => { if (row.creativeProjectId === id) keys.push(key); });
            for (const key of keys) {
                await collection.removeItem(key);
                if (collection === db.creativeProjectMembers) delete members[key as ProjectMemberKey];
            }
        }
        await db.creativeProjects.removeItem(id);
        store.setState({ members, projects: state.projects.filter(p => p.id !== id) });
    });
}
