import { toast } from "sonner";
import { registerPublicCanvasAssetReader, resolveCanvasAssetDrag } from "@workbench/lib/canvas/canvas-asset-transfer";
import { prepareTutorialWorkflow, workflowMediaUrl } from "@workbench/lib/canvas/tutorial-workflow";
import { encodeGroupModel, resolveModelForCapability, useConfigStore } from "@workbench/stores/use-config-store";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { fetchLibraryItem } from "./cloud/admin";
import { assertCloudSession, type CloudWebAdapter } from "./cloud/runtime";

export function cloudLibraryActions(navigate: (path: string) => void, signal: AbortSignal) {
    const release = registerPublicCanvasAssetReader(async (id, taskSignal) => {
        const { data } = await fetchLibraryItem("assets", id, AbortSignal.any([signal, taskSignal]));
        if (data.assetKind === "text") return { kind: "text", title: data.title, content: data.content ?? "" };
        if ((data.assetKind !== "image" && data.assetKind !== "video") || !data.mediaId) throw new Error("公共素材缺少原件");
        return { kind: data.assetKind, title: data.title, url: workflowMediaUrl(data.mediaId), width: data.width ?? 0,
            height: data.height ?? 0, bytes: data.bytes ?? 0, mimeType: data.mimeType ?? "" };
    });
    signal.addEventListener("abort", release, { once: true });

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
            const config = useConfigStore.getState().config;
            const graph = await prepareTutorialWorkflow(item.data.workflow, async (file, requestSignal) => {
                const response = await fetch(workflowMediaUrl(file.mediaId), { credentials: "same-origin", cache: "no-store", signal: requestSignal });
                if (!response.ok) throw new Error(`教程媒体下载失败（${response.status}）`);
                return response.blob();
            }, ({ name, capability }) => {
                for (const channel of config.channels) for (const group of channel.groups) {
                    if (group.models.some((model) => model.name === name && model.capability === capability)) return encodeGroupModel(group.id, name);
                }
                return resolveModelForCapability(config, undefined, capability);
            }, { x: 0, y: 0 }, signal);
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
