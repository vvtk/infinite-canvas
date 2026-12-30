export const CANVAS_IMAGE_PREVIEW_MAX_EDGE = 768;

export function getThumbnailDimensions(width: number, height: number, maxEdge = CANVAS_IMAGE_PREVIEW_MAX_EDGE) {
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export async function createImageThumbnail(blob: Blob, maxEdge = CANVAS_IMAGE_PREVIEW_MAX_EDGE, mimeType = "image/webp", quality = 0.86, keepSmallerOriginal = false) {
    const bitmap = await createImageBitmap(blob);
    const { width, height } = getThumbnailDimensions(bitmap.width, bitmap.height, maxEdge);
    const fits = width === bitmap.width && height === bitmap.height;
    const canvas = document.createElement("canvas");
    try {
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (!context) return undefined;
        context.drawImage(bitmap, 0, 0, width, height);
    } finally { bitmap.close(); }
    const result = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mimeType, quality));
    if (!result) return undefined;
    if (keepSmallerOriginal) {
        if (!result.size || result.type !== mimeType) return undefined;
        if (fits && blob.size < result.size && ["image/png", "image/jpeg", "image/webp"].includes(blob.type)) return blob;
    }
    return result;
}
