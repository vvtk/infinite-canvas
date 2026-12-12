import type { TextClip, TextStyle } from "@infinite-canvas/video-runtime/timeline";

const families = {
    默认字体: '', 思源黑体: '"思源黑体", "Source Han Sans SC", ', 思源宋体: '"思源宋体", "Source Han Serif SC", "Songti SC", SimSun, ',
    "HarmonyOS Sans": '"HarmonyOS Sans", "HarmonyOS Sans SC", ', MiSans: 'MiSans, ', 宋体: 'SimSun, "Songti SC", ', 黑体: 'SimHei, "Heiti SC", ',
    微软雅黑: '"Microsoft YaHei", ', 苹方: '"PingFang SC", ', "Noto Sans SC": '"Noto Sans SC", ', "Noto Serif SC": '"Noto Serif SC", ',
    Arial: 'Arial, ', Helvetica: 'Helvetica, ', "Times New Roman": '"Times New Roman", ', "Courier New": '"Courier New", ',
};
export const fontStack = (family: TextStyle["fontFamily"]) => `${families[family]}"Microsoft YaHei", "PingFang SC", sans-serif`;

// Measure once in output pixels. HTML and PNG use identical line breaks and anchors.
export function layoutText(context: Pick<CanvasRenderingContext2D, "font" | "measureText">, clip: TextClip, width: number, height: number) {
    const { style } = clip;
    const size = style.fontSize * height / 1080;
    const stroke = style.strokeWidth * height / 1080;
    const font = `${style.italic ? "italic " : ""}${style.bold ? 700 : 400} ${size}px ${fontStack(style.fontFamily)}`;
    context.font = font;
    const padding = stroke / 2 + size * (style.italic ? 0.18 : 0.06);
    const lines: string[] = [];
    for (const paragraph of clip.text.split("\n")) {
        let line = "";
        for (const char of paragraph) {
            if (line && context.measureText(line + char).width + 2 * padding > width) {
                lines.push(line);
                line = "";
            }
            line += char;
        }
        lines.push(line);
    }
    const widths = lines.map(line => context.measureText(line).width);
    const lineHeight = size * 1.25;
    const boxWidth = Math.max(size, ...widths) + padding * 2;
    const boxHeight = lines.length * lineHeight + stroke;
    const fit = Math.min(1, width / boxWidth, height / boxHeight);
    const align = style.align === "left" ? 0 : style.align === "right" ? 1 : 0.5;
    const anchor = padding + (boxWidth - 2 * padding) * align;
    const left = Math.max(0, Math.min(width - boxWidth * fit, style.x * width - anchor * fit));
    const top = Math.max(0, Math.min(height - boxHeight * fit, style.y * height - boxHeight * fit / 2));
    return { font, stroke, padding, lineHeight, boxWidth, boxHeight, left, top, fit, anchor, underline: size / 16,
        lines: lines.map((text, i) => ({ text, width: widths[i], x: anchor - align * widths[i], y: stroke / 2 + i * lineHeight })) };
}

export function drawText(context: CanvasRenderingContext2D, clip: TextClip, width: number, height: number) {
    context.save();
    const box = layoutText(context, clip, width, height);
    context.translate(box.left, box.top);
    context.scale(box.fit, box.fit);
    context.textAlign = "left";
    context.textBaseline = "middle";
    context.fillStyle = clip.style.color;
    context.strokeStyle = clip.style.stroke;
    context.lineWidth = box.stroke;
    context.lineJoin = "round";
    for (const line of box.lines) {
        const y = line.y + box.lineHeight / 2;
        if (box.stroke) context.strokeText(line.text, line.x, y);
        context.fillText(line.text, line.x, y);
        if (clip.style.underline) context.fillRect(line.x, line.y + box.lineHeight - box.underline, line.width, box.underline);
    }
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
