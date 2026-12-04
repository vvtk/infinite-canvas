declare module "cadcraft:document" {
    const html: string;
    export default html;
}
declare module "cadcraft:wasm" {
    const url: string;
    export default url;
}
declare module "cadcraft:bindings" {
    export default function init(options: { module_or_path: ArrayBuffer }): Promise<unknown>;
}
