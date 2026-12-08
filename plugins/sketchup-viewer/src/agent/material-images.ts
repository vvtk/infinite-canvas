import { RepeatWrapping, SRGBColorSpace, Texture } from "three";
import type { MaterialId } from "./material-library";
import woodTable from "./materials/wood_table.jpg";
import darkWood from "./materials/wood_table_001.jpg";
import linen from "./materials/rough_linen.jpg";
import leather from "./materials/brown_leather.jpg";
import marble from "./materials/marble_01.jpg";
import concrete from "./materials/concrete_floor_01.jpg";
import metal from "./materials/blue_metal_plate.jpg";

const images = {
    wood_table: woodTable,
    wood_table_001: darkWood,
    rough_linen: linen,
    brown_leather: leather,
    marble_01: marble,
    concrete_floor_01: concrete,
    blue_metal_plate: metal,
} satisfies Record<MaterialId, string>;

export async function loadRecipeTextures(ids: Iterable<MaterialId>) {
    const textures = new Map<MaterialId, Texture>();
    try {
        for (const id of new Set(ids)) {
            const bytes = Uint8Array.from(atob(images[id]), char => char.charCodeAt(0));
            const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
            const texture = new Texture(bitmap);
            texture.name = id;
            texture.colorSpace = SRGBColorSpace;
            texture.wrapS = texture.wrapT = RepeatWrapping;
            texture.flipY = false;
            texture.userData.mimeType = "image/jpeg";
            textures.set(id, texture);
        }
        return textures;
    } catch (error) {
        for (const texture of textures.values()) {
            texture.image.close();
            texture.dispose();
        }
        throw error;
    }
}
