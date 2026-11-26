import type { CanvasImageGenerationSnapshot, CanvasMediaReference, CanvasNodeImage, CanvasNodeMetadata } from "../schema/canvas.js";

/** 主图字段始终一起写入；单图生成参数跟随主图，草稿 composerContent 保留。 */
export function canvasImagePrimaryMetadata(image: (Readonly<Omit<CanvasNodeImage, "generation">> & { generation?: Readonly<Omit<CanvasImageGenerationSnapshot, "references">> & { references: readonly Readonly<CanvasMediaReference>[] } }) | undefined): CanvasNodeMetadata {
    return {
        ...image?.generation,
        references: image?.generation?.references.map((ref) => ({ ...ref })),
        content: image?.content, storageKey: image?.storageKey,
        naturalWidth: image?.naturalWidth, naturalHeight: image?.naturalHeight,
        bytes: image?.bytes, mimeType: image?.mimeType, primaryImageId: image?.id,
        status: image?.status ?? "idle", errorDetails: image?.errorDetails,
    };
}
