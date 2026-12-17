import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { emptySystemChannel, generationOptionCategories, systemModelKeys, systemModelCapabilities } from "../../shared/system-channel.js";
import { transaction } from "./db.js";
import { audit, fail } from "./management.js";
import type { Session } from "./auth.js";

const numeric = z.string().refine(value => value.trim() !== "" && Number.isFinite(Number(value)));
const generationOptionsShape = Object.fromEntries(generationOptionCategories.map(category => [category, z.array(z.object({ value: z.string().trim().min(1), label: z.string(), enabled: z.boolean() }).strict()).optional()]));
const generationOptionsSchema = z.object(generationOptionsShape).strict().superRefine((options, ctx) => {
    for (const category of generationOptionCategories) {
        const entries = options[category];
        if (!entries) continue;
        if (new Set(entries.map(option => option.value)).size !== entries.length) ctx.addIssue({ code: "custom", path: [category], message: "选项值不能重复" });
        if (!entries.some(option => option.enabled)) ctx.addIssue({ code: "custom", path: [category], message: "每个已配置分类至少启用一个选项" });
    }
});
export const systemPreferencesSchema = z.object({
    imageModel: z.string(), videoModel: z.string(), textModel: z.string(), audioModel: z.string(),
    layerSplitModel: z.string().default(""),
    quality: z.string().trim().min(1), size: z.string().trim().min(1), background: z.string(),
    count: numeric.refine(value => Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 15),
    canvasImageCount: numeric.refine(value => Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 15),
    videoSeconds: numeric.refine(value => Number(value) >= 4 && Number(value) <= 30), vquality: z.string().trim().min(1),
    videoGenerateAudio: z.enum(["true", "false"]), videoWatermark: z.enum(["true", "false"]), videoMode: z.enum(["frames", "reference"]),
    audioVoice: z.string().trim().min(1), audioFormat: z.string().trim().min(1),
    audioSpeed: numeric.refine(value => Number(value) >= 0.25 && Number(value) <= 4), audioInstructions: z.string(),
    reasoningEffort: z.enum(["auto", "low", "medium", "high", "xhigh"]), nodeRegenerateBehavior: z.enum(["new-node", "overwrite", "append"]),
    streamText: z.boolean(), returnBase64: z.boolean(), imageSystemPrompt: z.string(), videoSystemPrompt: z.string(), textSystemPrompt: z.string(),
    generationOptions: generationOptionsSchema.optional(),
    systemPrompt: z.string().optional(),
}).strict();
export const systemChannelSchema = z.object({
    codexModels: z.array(z.string().min(1)).default([]), defaultCodexModel: z.string().default(""),
    models: z.array(z.object({ name: z.string().trim().min(1), capability: z.enum(["image", "video", "text", "audio"]), script: z.string().optional(), scriptName: z.string().optional() }).strict()),
    enabledModels: z.array(z.string().trim().min(1)), defaults: systemPreferencesSchema,
}).strict().superRefine((data, ctx) => {
    const allowed = new Set(data.codexModels);
    if (allowed.size !== data.codexModels.length || data.codexModels.some(name => !data.enabledModels.includes(name) || !data.models.some(model => model.name === name && model.capability === "text")) || (data.defaultCodexModel && !allowed.has(data.defaultCodexModel))) {
        ctx.addIssue({ code: "custom", message: "Codex 只允许已开放的文本模型，默认模型必须在允许列表内" });
    }
    const names = new Set(data.models.map(model => model.name));
    if (names.size !== data.models.length || new Set(data.enabledModels).size !== data.enabledModels.length || data.enabledModels.some(name => !names.has(name))) ctx.addIssue({ code: "custom", message: "模型不能重复，开放模型必须存在于目录中" });
    for (const key of systemModelKeys) if (data.defaults[key] && !data.models.some(model => model.name === data.defaults[key] && data.enabledModels.includes(model.name) && model.capability === systemModelCapabilities[key])) ctx.addIssue({ code: "custom", path: ["defaults", key], message: "默认模型必须已开放且能力匹配" });
});

export async function systemChannelRoutes(app: FastifyInstance, pool: Pool, requireSuperAdmin: (request: FastifyRequest) => Promise<Session>, requireSession: (request: FastifyRequest) => Promise<Session>) {
    await pool.query("INSERT INTO canvas_system_channel(id,data) VALUES(true,$1) ON CONFLICT DO NOTHING", [JSON.stringify(emptySystemChannel)]);
    const read = async () => {
        const row = (await pool.query("SELECT data,revision FROM canvas_system_channel WHERE id=true")).rows[0];
        return { data: systemChannelSchema.parse(row.data), revision: Number(row.revision) };
    };
    app.get("/api/admin/system-channel", async request => { await requireSuperAdmin(request); return read(); });
    app.patch("/api/admin/system-channel", async request => {
        const actor = await requireSuperAdmin(request);
        const { data, revision } = z.object({ data: systemChannelSchema, revision: z.number().int().positive() }).strict().parse(request.body);
        await transaction(pool, async db => {
            if (!(await db.query("UPDATE canvas_system_channel SET data=$1,revision=revision+1 WHERE id=true AND revision=$2", [JSON.stringify(data), revision])).rowCount) fail(409, "系统渠道已被修改，请刷新后重试");
            await audit(db, actor.userId, "system-channel.update", "system-channel", { models: data.models.map(({ name, capability }) => ({ name, capability })), enabledModels: data.enabledModels });
        });
        return { success: true };
    });
    app.get("/api/system-channel", async request => {
        await requireSession(request);
        const { data, revision } = await read();
        return { data: { ...data, models: data.models.filter(model => data.enabledModels.includes(model.name)) }, revision };
    });
}
