import { z } from "zod";
import { fromBase64 } from "./protocol";

const point = z.tuple([z.number().finite(), z.number().finite()]);
export const cadViewInput = z.discriminatedUnion("action", [
    z.object({ action: z.literal("fit") }).strict(),
    z.object({ action: z.literal("pan"), delta: point }).strict(),
    z.object({ action: z.literal("center"), center: point, height: z.number().finite().positive().optional() }).strict(),
    z.object({ action: z.literal("zoom"), factor: z.number().finite().positive() }).strict(),
    z.object({ action: z.literal("window"), min: point, max: point }).strict(),
]);
export type CadViewInput = z.infer<typeof cadViewInput>;
export type CadView = {
    center: [number, number];
    height: number;
    twist: number;
    viewportPx: [number, number];
    extents: [[number, number], [number, number]] | null;
    space: string;
};
type CadApi = {
    execute(command: string, params?: unknown): Promise<unknown>;
    request(method: string, params?: unknown): Promise<unknown>;
};

export async function getCadView(api: CadApi): Promise<CadView> {
    const view = await api.execute("view.get") as Omit<CadView, "extents" | "space">;
    const drawing = await api.request("drawing.inspect", { entities: false }) as Pick<CadView, "extents" | "space">;
    return { center: view.center, height: view.height, twist: view.twist, viewportPx: view.viewportPx, extents: drawing.extents, space: drawing.space };
}

export async function setCadView(api: CadApi, value: CadViewInput): Promise<CadView> {
    const input = cadViewInput.parse(value);
    switch (input.action) {
        case "fit":
            await api.execute("zoom.extents");
            break;
        case "pan":
            // 引擎的 delta 表示图形拖动方向，Agent 使用视图中心的偏移。
            await api.execute("pan", { delta: input.delta.map(value => -value) });
            break;
        case "center": {
            const height = input.height ?? (await api.execute("view.get") as CadView).height;
            await api.execute("view.set", { center: input.center, height });
            break;
        }
        case "zoom":
            await api.execute("zoom", { mode: "scale", factor: input.factor });
            break;
        case "window":
            if (input.min.some((min, axis) => min >= input.max[axis])) throw new Error("取景范围的最小坐标必须小于最大坐标。");
            await api.execute("zoom", { mode: "window", p1: input.min, p2: input.max });
            break;
    }
    return getCadView(api);
}

export async function captureCadView(api: CadApi) {
    const view = await api.execute("view.get") as CadView;
    const [width, height] = view.viewportPx.map(Math.round);
    if (![width, height].every(size => Number.isFinite(size) && size > 0)) throw new Error("CAD 绘图区尚未就绪，请稍后截图。");
    const { theme } = await api.request("ui.inspect") as { theme: string };
    const image = await api.request("ui.render", { fit: false, width, height, background: theme === "light" ? "white" : "dark" }) as {
        pngBase64: string; width: number; height: number;
    };
    return { bytes: fromBase64(image.pngBase64), width: image.width, height: image.height };
}
