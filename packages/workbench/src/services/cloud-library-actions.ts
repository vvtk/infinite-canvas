import { toast } from "sonner";
import { resolveCanvasAssetDrag } from "@workbench/lib/canvas/canvas-asset-transfer";
import { registerPublicCanvasAssetLibrary } from "@workbench/lib/canvas/public-asset-library";
import { registerCanvasTutorialLibrary, type CanvasTutorialItem } from "@workbench/lib/canvas/tutorial-library";
import { prepareTutorialWorkflow, workflowMediaUrl, type TutorialWorkflow, type WorkflowModelResolver } from "@workbench/lib/canvas/tutorial-workflow";
import { encodeGroupModel, modelOptionName, selectableModelsByCapability, useConfigStore } from "@workbench/stores/use-config-store";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { fetchLibraryItem, type LibraryList } from "./cloud/admin";
import { initializeCloudWeb, assertCloudSession, cloudRequest, type CloudWebAdapter } from "./cloud/runtime";

async function readTutorialMedia(file: TutorialWorkflow["media"][number], signal: AbortSignal) {
    const response = await fetch(workflowMediaUrl(file.mediaId), { credentials: "same-origin", cache: "no-store", signal });
    if (!response.ok) throw new Error(`教程媒体下载失败（${response.status}）`);
    return response.blob();
}

export const resolveTutorialModel: WorkflowModelResolver = ({ name, capability }) => {
    const config = useConfigStore.getState().config;
    const matches = selectableModelsByCapability(config, capability).filter((model) => modelOptionName(model) === name);
    return matches.length === 1 ? matches[0] : encodeGroupModel("workflow-unresolved", name);
};

export function cloudLibraryActions(navigate: (path: string) => void, signal: AbortSignal, signedIn: boolean) {
    registerCanvasTutorialLibrary({
        signal,
        async list(page, requestSignal) {
            const result = await cloudRequest<LibraryList>(`/library/tutorials?page=${page}&pageSize=20`, undefined, "GET", requestSignal);
            const items = result.items.flatMap<CanvasTutorialItem>(({ id, data }) => {
                const base = { id, title: data.title, description: data.description, category: data.category };
                if (data.format === "workflow") return [{ ...base, format: data.format, nodeCount: data.workflowSummary?.nodeCount ?? 0 }];
                if (data.format === "markdown") return [{ ...base, format: data.format, content: data.content ?? "" }];
                if (data.format === "link") return [{ ...base, format: data.format, href: data.href ?? "" }];
                return [];
            });
            return { items, total: result.total };
        },
        async load(id, requestSignal) {
            return (await fetchLibraryItem("tutorials", id, requestSignal)).data.workflow;
        },
        readMedia: readTutorialMedia,
        resolveModel: resolveTutorialModel,
    });
    if (signedIn) registerPublicCanvasAssetLibrary({
        signal,
        async list(keyword, page, requestSignal) {
            const pageSize = 15;
            const params = new URLSearchParams({ keyword, page: String(page), pageSize: String(pageSize) });
            const result = await cloudRequest<LibraryList>(`/library/assets?${params}`, undefined, "GET", requestSignal);
            return { items: result.items.flatMap(({ id, data }) => data.assetKind ? [{
                id, kind: data.assetKind, title: data.title, description: data.description,
                coverUrl: /^\/api\/library\/media\/[\w-]+$/.test(data.coverUrl) ? data.coverUrl : undefined,
            }] : []), hasMore: page * pageSize < result.total };
        },
        async read(id, requestSignal) {
            const { data } = await fetchLibraryItem("assets", id, requestSignal);
            if (data.assetKind === "text") return { kind: "text", title: data.title, content: data.content ?? "" };
            if ((data.assetKind !== "image" && data.assetKind !== "video") || !data.mediaId) throw new Error("公共素材缺少原件");
            return { kind: data.assetKind, title: data.title, url: workflowMediaUrl(data.mediaId), width: data.width ?? 0,
                height: data.height ?? 0, bytes: data.bytes ?? 0, mimeType: data.mimeType ?? "" };
        },
    });

    return {
        async saveAsset(item) {
            await resolveCanvasAssetDrag({ source: "public", id: item.id }, signal);
            toast.success("已保存独立副本到资产");
        },
        async openWorkflow(item, intent) {
            if (intent === "preview") return;
            if (intent !== "copy" || !item.data.workflow) throw new Error("缺少可复制的教程流程");
            const ownership = assertCloudSession();
            const canvas = useCanvasStore.getState();
            if (!canvas.hydrated) throw new Error("画布空间正在加载，请稍后再试");
            const graph = await prepareTutorialWorkflow(item.data.workflow, readTutorialMedia, resolveTutorialModel, { x: 0, y: 0 }, signal);
            assertCloudSession(ownership);
            const id = canvas.importProject({ ...graph, title: item.data.title });
            await canvas.flush(id);
            signal.throwIfAborted();
            assertCloudSession(ownership);
            navigate(`/canvas/${encodeURIComponent(id)}`);
        },
        async usePrompt({ data }) {
            if (!data.prompt?.trim()) throw new Error("该条目没有提示词正文");
            const query = new URLSearchParams({ prompt: data.prompt, type: "image" });
            navigate(`/create?${query}`);
        },
        async saveSkill({ data }) {
            if (!data.name || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(data.name) || !data.instructions?.trim()) throw new Error("Skill 正文或标识无效");
            const markdown = `---\nname: ${data.name}\ndescription: ${JSON.stringify(data.description || data.title)}\n---\n\n${data.instructions}\n`;
            const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
            const link = document.createElement("a");
            link.href = url;
            link.download = "SKILL.md";
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        },
    } satisfies Pick<CloudWebAdapter, "saveAsset" | "saveSkill" | "usePrompt" | "openWorkflow">;
}

export function connectCloudLibrary(adapter: CloudWebAdapter, navigate: (path: string) => void, signal: AbortSignal) {
    const actions = cloudLibraryActions(navigate, signal, Boolean(adapter.getSession().userId));
    const stop = initializeCloudWeb({ ...adapter, ...actions });
    signal.addEventListener("abort", stop, { once: true });
}
