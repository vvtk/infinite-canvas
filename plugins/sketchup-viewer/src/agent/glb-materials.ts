type Material = {
    name?: string;
    alphaMode?: "OPAQUE" | "MASK" | "BLEND";
    pbrMetallicRoughness?: { baseColorFactor?: [number, number, number, number] };
};
type Document = {
    materials?: Material[];
    meshes?: { name?: string; primitives: { material?: number }[] }[];
    nodes?: { name?: string; mesh?: number }[];
};

const jsonChunkType = 0x4e4f534a;

function readDocument(bytes: ArrayBuffer) {
    const header = new DataView(bytes);
    if (bytes.byteLength < 20 || header.getUint32(0, true) !== 0x46546c67 ||
        header.getUint32(4, true) !== 2 || header.getUint32(8, true) !== bytes.byteLength || header.getUint32(16, true) !== jsonChunkType) {
        throw new Error("无法读取 GLB 2.0 的材质数据。");
    }
    const jsonLength = header.getUint32(12, true);
    const end = 20 + jsonLength;
    if (!jsonLength || jsonLength % 4 !== 0 || end > bytes.byteLength) throw new Error("GLB 的 JSON 数据不完整。");
    const json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes, 20, jsonLength))) as Document;
    return { json, end };
}

export function inspectGlbMaterials(bytes: ArrayBuffer) {
    const { json } = readDocument(bytes);
    const meshNodes = new Map<number, string[]>();
    for (const [index, node] of (json.nodes ?? []).entries()) {
        if (node.mesh === undefined) continue;
        const nodes = meshNodes.get(node.mesh) ?? [];
        nodes.push(node.name || `节点 ${index}`);
        meshNodes.set(node.mesh, nodes);
    }
    const usedBy = new Map<number, { mesh: string; nodes: string[] }[]>();
    for (const [index, mesh] of (json.meshes ?? []).entries()) {
        for (const materialId of new Set(mesh.primitives.map(primitive => primitive.material))) {
            if (materialId === undefined) continue;
            const uses = usedBy.get(materialId) ?? [];
            uses.push({ mesh: mesh.name || `网格 ${index}`, nodes: meshNodes.get(index) ?? [] });
            usedBy.set(materialId, uses);
        }
    }
    return (json.materials ?? []).map((material, id) => ({
        id, name: material.name || `材质 ${id}`,
        opacity: material.pbrMetallicRoughness?.baseColorFactor?.[3] ?? 1,
        alphaMode: material.alphaMode ?? "OPAQUE", usedBy: usedBy.get(id) ?? [],
    }));
}

export function editGlbOpacity(bytes: ArrayBuffer, changes: { id: number; opacity: number }[]) {
    const { json, end } = readDocument(bytes);
    const seen = new Set<number>();
    for (const { id, opacity } of changes) {
        const material = json.materials?.[id];
        if (!material || seen.has(id)) throw new Error(`材质 ID ${id} 不存在或重复。`);
        seen.add(id);
        const pbr = material.pbrMetallicRoughness ??= {};
        const color = pbr.baseColorFactor ??= [1, 1, 1, 1];
        color[3] = opacity;
        // Keep cutout or transparent textures active when their opacity multiplier is restored to 1.
        if (opacity < 1) material.alphaMode = "BLEND";
    }
    const encoded = new TextEncoder().encode(JSON.stringify(json));
    const jsonLength = Math.ceil(encoded.length / 4) * 4;
    const output = new Uint8Array(20 + jsonLength + bytes.byteLength - end);
    output.set(new Uint8Array(bytes, 0, 20));
    const header = new DataView(output.buffer);
    header.setUint32(8, output.length, true);
    header.setUint32(12, jsonLength, true);
    output.set(encoded, 20);
    output.fill(0x20, 20 + encoded.length, 20 + jsonLength);
    // Keep BIN and any further chunks byte-for-byte, including the geometry and textures.
    output.set(new Uint8Array(bytes, end), 20 + jsonLength);
    return output.buffer;
}
