export const modelFileAccept = ".skp,.glb,model/gltf-binary";
export const modelFormats = ["skp", "glb"] as const;
export type ModelFormat = typeof modelFormats[number];

export const isGlb = (name: string) => /\.glb$/i.test(name);
export const isModelFile = (name: string) => /\.(skp|glb)$/i.test(name);

export function modelDownload(name: string, format: ModelFormat) {
    const original = format === (isGlb(name) ? "glb" : "skp");
    return { original, name: original ? name : name.replace(/\.(skp|glb)$/i, `.${format}`) };
}
