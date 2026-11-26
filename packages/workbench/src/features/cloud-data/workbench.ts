import { beginCloudRecordApply, closeCloudCanvasSessions, flushCloudCanvasSessions, isCloudRecordApplying } from "./apply-lifecycle";
import type { CloudRecord } from "./records";

/** 延迟加载 store：允许入口先导入 facade、选择 namespace，再初始化工作台。 */
export function createWorkbenchCloudDataBindings() {
    const modules = () => Promise.all([
        import("@workbench/stores/canvas/use-canvas-store"),
        import("@workbench/stores/use-asset-store"),
        import("@workbench/services/generation-records"),
        import("@workbench/services/storage/runtime"),
    ]);
    async function flushLocal() {
        const [canvas, assets, generation] = await modules();
        if (!canvas.useCanvasStore.getState().hydrated || canvas.useCanvasStore.getState().loadError || !assets.useAssetStore.getState().hydrated || assets.useAssetStore.getState().loadError) throw new Error("业务数据尚未完整加载，请稍后同步");
        await flushCloudCanvasSessions();
        await Promise.all([canvas.useCanvasStore.getState().flush(), assets.flushAssetWrites(), generation.flushGenerationRecordWrites()]);
        if (Object.keys(canvas.useCanvasStore.getState().projectDeletions).length) throw new Error("项目删除尚未完成，请完成删除后同步");
    }
    async function onApplied(record?: CloudRecord) {
        const [canvas, assets] = await modules();
        if (!record || record.domain === "assets") await assets.reloadAssetsFromStorage();
        if (record?.domain === "canvas" && !isCloudRecordApplying("canvas", record.id)) await canvas.useCanvasStore.getState().reloadProject(record.id);
        if (!record) {
            // 导入只新增记录；刷新列表前先终止旧实时图，不能让退出保存反写旧图。
            await closeCloudCanvasSessions();
            await canvas.useCanvasStore.getState().flush();
            await canvas.useCanvasStore.getState().load();
            for (const project of canvas.useCanvasStore.getState().projects) await canvas.useCanvasStore.getState().reloadProject(project.id);
        }
        const { notifyCreateSessionsChanged } = await import("@workbench/lib/create-sessions-events");
        notifyCreateSessionsChanged();
    }
    async function withApply(record: CloudRecord, apply: () => Promise<boolean>) {
        const [canvas, assets, generation, runtime] = await modules();
        if (record.domain === "canvas" && canvas.useCanvasStore.getState().projectDeletions[record.id]) return false;
        if (record.domain === "image-workbench" || record.domain === "video-workbench") {
            const store = record.domain === "image-workbench" ? runtime.storage.imageRecords : runtime.storage.videoRecords;
            const local = await store.getItem<{ status: string }>(record.id);
            if (generation.submittingRecords.has(record.id) || local?.status === "pending") return false;
        }
        // close() 同步中止实时图，再等待它最后一次已接受的保存；偏好不会替换业务图。
        const closing = record.domain === "canvas" ? closeCloudCanvasSessions(record.id) : Promise.resolve();
        const release = beginCloudRecordApply(record.domain, record.id);
        try {
            await closing;
            await Promise.all([canvas.useCanvasStore.getState().flush(), assets.flushAssetWrites(), generation.flushGenerationRecordWrites()]);
            return await apply();
        } finally {
            release();
            // 即使最终重读检测到本地编辑而拒绝应用，也重建刚刚关闭的画布会话。
            if (record.domain === "canvas") await canvas.useCanvasStore.getState().reloadProject(record.id);
        }
    }
    return { flushLocal, onApplied, withApply, onImported: async () => { await flushLocal(); await onApplied(); } };
}
