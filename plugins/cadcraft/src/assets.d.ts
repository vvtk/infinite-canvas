declare module "cadcraft:document" {
    const html: string;
    export default html;
}
declare module "cadcraft:wasm" {
    const url: string;
    export default url;
}
declare module "cadcraft:ezdxf-worker" {
    const source: string;
    export default source;
}
declare module "cadcraft:ezdxf-wheel" {
    const url: string;
    export default url;
}
declare module "cadcraft:cjk-font" {
    const url: string;
    export default url;
}
declare module "cadcraft:bindings" {
    export function register_cjk_font(bytes: Uint8Array): void;
    export default function init(options: { module_or_path: ArrayBuffer }): Promise<unknown>;
}
