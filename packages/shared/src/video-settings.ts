import { z } from "zod";

/** 视频调用脚本首行的 @videoSettings JSON 声明；未声明的项目沿用宿主设置。 */
export const videoScriptSettingsSchema = z.object({
    resolutions: z.array(z.string().regex(/^[1-9]\d*p$/)).nonempty().optional(),
    ratios: z.array(z.string().regex(/^(?:auto|[1-9]\d*:[1-9]\d*)$/)).nonempty().optional(),
    maxSeconds: z.number().int().min(4).max(30).optional(),
    maxImages: z.number().int().nonnegative().optional(),
    maxVideos: z.number().int().nonnegative().optional(),
    modes: z.array(z.enum(["frames", "reference"])).nonempty().optional(),
    customResolution: z.boolean().optional(),
    customSize: z.boolean().optional(),
});

export type VideoScriptSettings = z.infer<typeof videoScriptSettingsSchema>;
