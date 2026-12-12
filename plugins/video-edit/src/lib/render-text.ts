import type { TextClip } from "@infinite-canvas/video-runtime/timeline";

// Preview and encoded overlays use the same font metrics, wrapping and anchor.
export function drawText(context: CanvasRenderingContext2D, clip: TextClip, width: number, height: number) {
    const { style } = clip;
    const scale = height / 1080;
    const size = style.fontSize * scale;
    context.save();
    context.font = `${size}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    context.textAlign = style.align;
    context.textBaseline = "middle";
    context.fillStyle = style.color;
    context.strokeStyle = style.stroke;
    context.lineWidth = style.strokeWidth * scale;
    context.lineJoin = "round";
    const maxWidth = Math.max(size, width * (style.align === "left" ? 1 - style.x : style.align === "right" ? style.x : 2 * Math.min(style.x, 1 - style.x)));
    const lines: string[] = [];
    for (const paragraph of clip.text.split("\n")) {
        let line = "";
        for (const char of paragraph) {
            if (line && context.measureText(line + char).width > maxWidth) { lines.push(line); line = ""; }
            line += char;
        }
        lines.push(line);
    }
    lines.forEach((line, index) => {
        const y = style.y * height + (index - (lines.length - 1) / 2) * size * 1.25;
        if (style.strokeWidth) context.strokeText(line, style.x * width, y);
        context.fillText(line, style.x * width, y);
    });
    context.restore();
}

export async function textOverlay(clip: TextClip, width: number, height: number): Promise<Blob> {
    await document.fonts.ready;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    drawText(canvas.getContext("2d")!, clip, width, height);
    return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("无法绘制字幕")), "image/png"));
}
