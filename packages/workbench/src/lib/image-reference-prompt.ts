import { formatConfigReference, parseComposerTokens } from "@infinite-canvas/shared/canvas/config-references";
import type { ReferenceImage } from "@workbench/types/image";

export function imageReferenceLabel(index: number) {
    return `图片${index + 1}`;
}

export function buildImageReferencePromptText(prompt: string, references: ReferenceImage[]) {
    if (!references.length) return prompt;
    const labels = references.map((_, index) => imageReferenceLabel(index));
    return `参考图片编号：${labels.join("、")}。请按这些编号理解提示词中的图片引用。\n\n${prompt}`;
}

export function resolveImageMentions(text: string, images: readonly ReferenceImage[]) {
    return parseComposerTokens(text).map(token => {
        if (token.type === "text") return token.value;
        const index = images.findIndex(image => image.id === token.nodeId);
        if (index < 0) throw Error("引用的附件已移除，请删除失效引用或重新选择。");
        const doc = images[index].document;
        if (doc) return `@${doc.name}（附件 ID：${doc.id}）`;
        return `@${imageReferenceLabel(images.slice(0, index).filter(item => !item.document).length)}`;
    }).join("");
}

export function restoreImageMentions(text: string, images: readonly ReferenceImage[]) {
    return text.replace(/@图片(\d+)/g, (label, number) => {
        const image = images[Number(number) - 1];
        return image ? formatConfigReference(image.id) : label;
    });
}
