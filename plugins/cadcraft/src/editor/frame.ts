import init, { register_cjk_font } from "cadcraft:bindings";
import { base64, errorText, fromBase64, type CadAction, type CadEvent } from "./protocol";
import { captureCadView, getCadView, setCadView } from "./view";

const canvas = document.querySelector<HTMLCanvasElement>("#cadcraft_canvas")!;
const api = () => (window as Window & { cadcraft: {
    execute(command: string, params?: unknown): Promise<unknown>;
    request(method: string, params?: unknown): Promise<unknown>;
} }).cadcraft;

let receiveSave: ((bytes: ArrayBuffer) => void) | undefined;

async function apply(action: CadAction) {
    switch (action.type) {
        case "open": {
            const result = await api().execute("open", { name: action.file.name, data: base64(action.file.bytes) }) as { index: number };
            for (let index = result.index - 1; index >= 0; index--) await api().execute("close", { index });
            return result;
        }
        case "save-dxf": {
            let bytes: ArrayBuffer | undefined;
            receiveSave = value => { bytes = value; };
            try {
                const result = await api().execute("saveas", { path: action.name }) as { warnings?: string[] };
                if (!bytes) throw new Error("CAD 未返回 DXF 文件");
                return { bytes, warnings: result.warnings };
            } finally {
                receiveSave = undefined;
            }
        }
        case "new":
            return api().execute("new", { template: "." });
        case "theme":
            return api().execute("ui.theme", { theme: action.theme });
        case "sidebars":
            return api().request("ui.set", { showToolsets: action.visible, showPalettes: action.visible });
        case "inspect":
            return api().request("drawing.inspect", { entities: action.entities ?? true });
        case "get-view":
            return getCadView(api());
        case "set-view":
            return setCadView(api(), action.view);
        case "capture-view":
            return captureCadView(api());
        case "file": {
            const result = await api().execute("document.bytes", { format: action.format }) as { data: string; warnings?: string[] };
            return { bytes: fromBase64(result.data), warnings: result.warnings };
        }
        case "thumbnail": {
            const result = await api().request("ui.render", { fit: false }) as { pngBase64: string };
            return { bytes: fromBase64(result.pngBase64) };
        }
    }
}

function connect(event: MessageEvent) {
    if (event.source !== parent || event.data?.type !== "cadcraft:connect" || !event.ports[0]) return;
    window.removeEventListener("message", connect);
    const port = event.ports[0];
    const send = (message: CadEvent, transfer: Transferable[] = []) => port.postMessage(message, transfer);
    canvas.addEventListener("cadcraft:dirty", event => send({ type: "dirty", dirty: (event as CustomEvent).detail.dirty }));
    canvas.addEventListener("cadcraft:save", event => {
        const { name, bytes } = (event as CustomEvent).detail;
        if (typeof name !== "string" || !(bytes instanceof ArrayBuffer)) return;
        if (receiveSave && /\.dxf$/i.test(name)) receiveSave(bytes);
        else send({ type: "save", file: { name, bytes } }, [bytes]);
    });
    let failed = false;
    canvas.addEventListener("cadcraft:failed", event => {
        failed = true;
        send({ type: "failed", error: String((event as CustomEvent).detail.error) });
    });

    port.onmessage = async ({ data }: MessageEvent<{ id: string; action: CadAction }>) => {
        if (!data?.id || !data.action) return;
        try {
            const value = await apply(data.action);
            const bytes = (value as { bytes?: unknown } | null)?.bytes;
            send({ type: "reply", id: data.id, value }, bytes instanceof ArrayBuffer ? [bytes] : []);
        } catch (error) {
            send({ type: "reply", id: data.id, error: errorText(error) });
        }
    };
    const started = new Promise<void>(resolve => canvas.addEventListener("cadcraft:ready", () => resolve(), { once: true }));
    void init({ module_or_path: event.data.wasm })
        .then(() => {
            register_cjk_font(new Uint8Array(event.data.font));
            return started;
        })
        .then(() => {
            // 窗口隐藏时 WASM 可能已启动，但引擎要等画布首次布局后才能处理命令。
            const observer = new ResizeObserver(([{ contentRect }]) => {
                if (!contentRect.width || !contentRect.height) return;
                observer.disconnect();
                requestAnimationFrame(() => {
                    if (!failed) send({ type: "ready" });
                });
            });
            observer.observe(canvas);
        })
        .catch(error => send({ type: "failed", error: errorText(error) }));
}
window.addEventListener("message", connect);
