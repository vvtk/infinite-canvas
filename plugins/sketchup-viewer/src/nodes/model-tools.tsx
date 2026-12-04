import { ChevronDown, Download, FolderOpen, Pencil } from "lucide-react";
import type { NodeToolContribution, PluginMenu, PluginMenuItemContentProps } from "@infinite-canvas/plugin-sdk";
import { DropdownMenu } from "radix-ui";
import { useRef, useState } from "react";
import { modelFormats, type ModelFormat } from "../viewer/model-format";
import { chooseModelImport } from "./model-import";
import { savedModel, sketchupType } from "./model-resource";
import "./model-tools.css";

export const openSketchUp: NodeToolContribution = {
    resolve(ctx) {
        if (ctx.node.type !== sketchupType) return null;
        return { title: "打开编辑", label: "打开编辑", icon: <Pencil />, run: ctx.openPanel };
    },
};

export const importSketchUp: NodeToolContribution = {
    resolve(ctx) {
        if (ctx.node.type !== sketchupType) return null;
        return { title: "导入模型", label: "导入模型", icon: <FolderOpen />, run: () => chooseModelImport(ctx) };
    },
};

function DownloadSketchUp({ canvas, ctx, target, theme }: PluginMenuItemContentProps) {
    const trigger = useRef<HTMLButtonElement>(null);
    const busyLock = useRef(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    if (target.location !== "canvas.nodeToolbar") return null;
    const model = savedModel(canvas.getNodes().find(node => node.id === target.nodeId));

    async function download(format: ModelFormat) {
        const doc = trigger.current?.ownerDocument;
        const signal = canvas.signal;
        if (!model || !doc || signal.aborted || busyLock.current) return;
        busyLock.current = true;
        setBusy(true);
        setError("");
        try {
            const { downloadModel } = await import("../viewer/download-model");
            const file = await ctx.media.read(model.storageKey, undefined, signal);
            await downloadModel(model.name, file, format, doc, signal);
        } catch (error) {
            if (!signal.aborted) setError(error instanceof Error ? error.message : "模型下载失败，请重试");
        } finally {
            busyLock.current = false;
            if (!signal.aborted) setBusy(false);
        }
    }

    return <div className="relative inline-flex" aria-busy={busy}>
        <DropdownMenu.Root modal={false}>
            <DropdownMenu.Trigger asChild>
                <button ref={trigger} type="button" disabled={!model} data-canvas-no-zoom
                    className="mx-1 inline-flex h-9 items-center gap-2 whitespace-nowrap rounded-lg px-2.5 text-[15px] hover:bg-black/5 disabled:opacity-40 dark:hover:bg-white/10"
                    title={model ? undefined : "请先导入模型"} style={{ color: theme.toolbar.item }}>
                    <Download size={16} />{busy ? "正在导出…" : "下载模型"}<ChevronDown size={14} />
                </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="start" sideOffset={2} className="sketchup-node-download-menu z-[1100] min-w-32 rounded-lg border border-border bg-popover p-1 text-sm text-popover-foreground shadow-lg" data-canvas-no-zoom>
                {modelFormats.map(format => <DropdownMenu.Item key={format} disabled={busy} onSelect={() => void download(format)}
                    className="cursor-pointer rounded-md px-3 py-1.5 outline-none">
                    下载 .{format}
                </DropdownMenu.Item>)}
            </DropdownMenu.Content>
        </DropdownMenu.Root>
        {error && <p role="alert" className="sketchup-node-download-error z-[1100] m-0 rounded-lg border border-border bg-popover px-2 py-1 text-xs text-destructive shadow-lg">{error}</p>}
    </div>;
}

export const sketchUpDownloads: PluginMenu = {
    id: "sketchup-viewer:download",
    locations: ["canvas.nodeToolbar"],
    transform({ items }) {
        const index = items.findIndex(item => item.id === "sketchup-viewer:import");
        if (index === -1) return items;
        return [...items.slice(0, index + 1), { id: "sketchup-viewer:download-model", type: "content", title: "下载模型", Content: DownloadSketchUp }, ...items.slice(index + 1)];
    },
};
