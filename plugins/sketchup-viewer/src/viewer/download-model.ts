import { Mesh, type Material } from "three";
import { disposeModel, loadLocalGlb } from "@infinite-canvas/plugin-sdk/local-model";
import { modelDownload, type ModelFormat } from "./model-format";
import { exportSketchUp, readModel } from "./parse-model";
import { prepareSketchUp } from "./sketchup-export";
import type { SketchUpExport } from "./write-sketchup";

export async function downloadModel(name: string, original: Blob, format: ModelFormat, doc: Document, signal: AbortSignal,
    cached?: { glb?: ArrayBuffer; prepareSketchUp(): Promise<SketchUpExport> }) {
    const target = modelDownload(name, format);
    let blob = original;
    if (!target.original) {
        if (format === "glb") {
            const glb = cached?.glb ?? await readModel(original, name, signal);
            blob = new Blob([glb], { type: "model/gltf-binary" });
        } else {
            const model = cached ? await cached.prepareSketchUp() : await prepareSavedGlb(original, name, doc, signal);
            blob = new Blob([await exportSketchUp(model, signal)], { type: "application/octet-stream" });
        }
    }
    signal.throwIfAborted();
    const url = URL.createObjectURL(blob);
    try {
        const link = doc.createElement("a");
        link.href = url;
        link.download = target.name;
        link.click();
    } finally {
        setTimeout(() => URL.revokeObjectURL(url), 0);
    }
}

async function prepareSavedGlb(file: Blob, name: string, doc: Document, signal: AbortSignal) {
    const { scene } = await loadLocalGlb(await readModel(file, name, signal));
    try {
        signal.throwIfAborted();
        scene.updateMatrixWorld(true);
        const meshes = new Map<Mesh, Material | Material[]>();
        scene.traverse(object => { if (object instanceof Mesh) meshes.set(object, object.material); });
        return await prepareSketchUp(meshes, doc, signal);
    } finally {
        disposeModel(scene);
    }
}
