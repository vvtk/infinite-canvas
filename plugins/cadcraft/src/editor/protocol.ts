import type { CadViewInput } from "./view";

export const mime = {
    dxf: "application/dxf", svg: "image/svg+xml", png: "image/png", pdf: "application/pdf",
} as const;
export type CadFormat = keyof typeof mime;
export type PreviewFormat = Exclude<CadFormat, "dxf">;
export type CadFile = { name: string; bytes: ArrayBuffer };
export type CadAction =
    | { type: "open"; file: CadFile }
    | { type: "new" }
    | { type: "save-dxf"; name: string }
    | { type: "theme"; theme: "light" | "dark" }
    | { type: "sidebars"; visible: boolean }
    | { type: "inspect"; entities?: boolean }
    | { type: "file"; format: CadFormat }
    | { type: "get-view" }
    | { type: "set-view"; view: CadViewInput }
    | { type: "capture-view" }
    | { type: "thumbnail" };
export type CadEvent =
    | { type: "ready" }
    | { type: "failed"; error: string }
    | { type: "dirty"; dirty: boolean }
    | { type: "save"; file: CadFile }
    | { type: "reply"; id: string; value?: unknown; error?: string };

export function formatOf(name: string): CadFormat | undefined {
    const ext = name.split(".").at(-1)?.toLowerCase();
    return name.includes(".") && ext && Object.hasOwn(mime, ext) ? ext as CadFormat : undefined;
}

export function base64(bytes: ArrayBuffer) {
    const view = new Uint8Array(bytes);
    let text = "";
    for (let start = 0; start < view.length; start += 8192) text += String.fromCharCode(...view.subarray(start, start + 8192));
    return btoa(text);
}

export const fromBase64 = (data: string) => Uint8Array.from(atob(data), char => char.charCodeAt(0)).buffer;
export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
