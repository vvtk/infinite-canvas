export const materials = {
    wood_table: { name: "浅色松木", tags: "浅色 木纹 木板 pine wood", tileMm: [1000, 1000], roughness: 0.55 },
    wood_table_001: { name: "深色漆面木纹", tags: "深色 棕红 木纹 木饰面 dark wood", tileMm: [1500, 1500], roughness: 0.4 },
    rough_linen: { name: "蓝色亚麻", tags: "布纹 布料 织物 软包 蓝色 linen fabric textile", tileMm: [271, 271], roughness: 0.95 },
    brown_leather: { name: "棕色皮革", tags: "棕色 皮纹 软包 沙发 leather", tileMm: [400, 400], roughness: 0.68 },
    marble_01: { name: "大理石瓷砖", tags: "石材 石纹 瓷砖 抛光 marble stone tile", tileMm: [1500, 1500], roughness: 0.3 },
    concrete_floor_01: { name: "粗面混凝土地面", tags: "水泥 地坪 混凝土 concrete cement", tileMm: [2000, 2000], roughness: 0.95 },
    blue_metal_plate: { name: "蓝色涂漆金属板", tags: "金属 钢板 工业 涂漆 metal steel", tileMm: [2500, 2500], roughness: 0.6 },
} as const;

export type MaterialId = keyof typeof materials;
export const materialIds = Object.keys(materials) as [MaterialId, ...MaterialId[]];

export function searchMaterials(query?: string) {
    const terms = query?.toLowerCase().split(/[\s,，、]+/).filter(Boolean) ?? [];
    return materialIds.flatMap(id => {
        const { name, tags, tileMm } = materials[id];
        const text = `${id} ${name} ${tags}`.toLowerCase();
        return terms.every(term => text.includes(term)) ? [{ id, name, tags, tileMm }] : [];
    });
}
