import { z } from "zod";
import { sketchupInputs } from "@infinite-canvas/shared/sketchup";
import { artifactName } from "@infinite-canvas/shared/agent-artifact";
import { LocalAgentError } from "@workbench/services/agent/local";

const pngName = artifactName.refine(name => /\.png$/i.test(name));
const review = z.string().trim().min(1);
export const captureInput = sketchupInputs.get_viewport_screenshot.extend({ export_name: pngName.optional() });
// Count semantically invalid camera parameters as attempts too; validate strictly before dispatch.
export const previewInput = sketchupInputs.preview_camera.extend({
    eye: z.array(z.number()), target: z.array(z.number()), up: z.array(z.number()).optional(),
    aspect_ratio: z.number().optional(), horizontal_fov: z.number().optional(), focal_length_mm: z.number().optional(), height_mm: z.number().optional(),
    previous_id: z.string().optional(), review: review.optional(),
});
export const confirmInput = z.object({
    candidate_id: z.string(), review, skip: z.boolean().optional(), manual_review: z.boolean().optional(),
    export_name: pngName.optional(), max_size: captureInput.shape.max_size,
}).strict();

// Only the visual input carries this short ID. A text-only response or a parallel tool call
// cannot confirm a candidate by copying metadata. Keep the strip out of the exported PNG.
async function reviewImage(png: string, id: string) {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), c => c.charCodeAt(0))], { type: "image/png" }));
    try {
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(image.width, 180);
        canvas.height = image.height + 36;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw Error();
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, 0, 0);
        ctx.fillStyle = "black";
        ctx.font = "bold 24px monospace";
        ctx.fillText(`ID ${id}`, 10, image.height + 26);
        return canvas.toDataURL("image/png").split(",")[1];
    } finally { image.close(); }
}

export const visionError = "未能核实最新试拍图，请检查截图连接或切换支持图片输入的模型；该机位未保存。";
const invalid = (message: string) => ({ ok: false as const, error: message });
export function framingSession() {
    const done = new Set<string>();
    const issued = new Set<string>();
    const exports = new Set<string>();
    const skipped: string[] = [];
    let current: { name: string; attempt: number } | undefined;
    let shot: { id: string; nativeId: string; png: string; image: string; callId: string } | undefined;
    function finish(reason?: string) {
        if (!current) return;
        done.add(current.name);
        if (reason) skipped.push(`${current.name}：${reason}`);
        current = undefined;
        shot = undefined;
    }
    function retry(error: string) {
        shot = undefined;
        if (current?.attempt === 3) {
            finish(error);
            return { ok: false as const, skipped: true, error: `${error} 已用完三次试拍，请继续下一机位。` };
        }
        return { ok: false as const, correctable: true, error, attempt: current?.attempt };
    }
    return {
        get current() { return current; },
        get shot() { return shot; },
        get skipped() { return skipped; },
        retry,
        preview(input: unknown) {
            const parsed = previewInput.safeParse(input);
            if (!parsed.success) return invalid("请核对场景名、相机坐标及镜头参数。");
            const { scene_name, previous_id, review, ...camera } = parsed.data;
            if (done.has(scene_name)) return invalid("该机位本轮已处理，请继续下一机位。");
            if (current && current.name !== scene_name) return invalid(`请先完成当前机位「${current.name}」。`);
            if (shot && (shot.id !== previous_id || !review)) return invalid("调整前须看最新试拍，填写图下方的 previous_id 和具体问题 review。");
            current ??= { name: scene_name, attempt: 0 };
            if (current.attempt === 3) return invalid("已试拍三次，请根据最新图片确认，仍不满意则用 skip=true 跳过。");
            shot = undefined;
            current.attempt++;
            const checked = sketchupInputs.preview_camera.safeParse({ scene_name, ...camera });
            if (!checked.success) return retry(`相机参数 ${checked.error.issues[0].path.join(".")} 无效，请修正后再试。`);
            return { ok: true as const, input: checked.data };
        },
        async receive(value: unknown, callId: string) {
            const { png_base64, candidate_id, ...metadata } = (value ?? {}) as { png_base64: string; candidate_id: string; scene_name: string };
            if (!current || metadata.scene_name !== current.name || !candidate_id || !png_base64?.startsWith("iVBORw0KGgo")) throw new LocalAgentError(visionError);
            let id: string;
            do { id = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0"); } while (issued.has(id));
            issued.add(id);
            const image = await reviewImage(png_base64, id).catch(() => undefined);
            if (!image) throw new LocalAgentError(visionError);
            shot = { id, nativeId: candidate_id, png: png_base64, image, callId };
            return { ok: true, value: metadata, attempt: current.attempt, next: "看图后读取底部六位 ID。满意则确认；不满意则调整，第三次仍不满意用 skip=true。看不到图立即停止。" };
        },
        confirm(input: unknown) {
            const parsed = confirmInput.safeParse(input);
            if (!parsed.success) return invalid("请核对视觉判断、PNG 文件名和长边（64–4096）。");
            if (!current || !shot || parsed.data.candidate_id !== shot.id) return invalid(visionError);
            const { skip, review, export_name } = parsed.data;
            if (skip) {
                if (current.attempt < 3) return invalid("请先根据具体问题调整后再试拍。");
                const name = current.name;
                finish(review);
                return { ok: true as const, skipped: name, reason: review };
            }
            if (!export_name || exports.has(export_name.toLowerCase())) return invalid("每个机位请使用不同的 PNG 文件名。");
            return { ok: true as const, shot, name: current.name, ...parsed.data, export_name };
        },
        saved(name: string) { exports.add(name.toLowerCase()); finish(); },
    };
}
