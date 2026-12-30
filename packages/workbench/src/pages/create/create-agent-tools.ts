import type { AutoGenerate } from "./agent-generation";
import { tool, zodSchema, type ToolSet } from "ai";
import { z } from "zod";
import { toolDescriptions, toolInputSchemas } from "@infinite-canvas/shared/canvas/tools/schemas";
import { agentAssetTool, runSiteTool, type ArtifactReader } from "@workbench/lib/agent/agent-site-tools";
import type { CreativeProject } from "@infinite-canvas/shared/creative-project";
import { assetsFor } from "@workbench/services/projects/assets";
import { readImageBlob } from "@workbench/services/image-storage";
import type { ReferenceImage } from "@workbench/types/image";
import { assetReference, describeAgentImage, referenceSource, type CreateAgentImage } from "./create-agent-images";

const siteSchemas = {
    canvas_list_models: toolInputSchemas.canvas_list_models,
    prompts_search: toolInputSchemas.prompts_search,
} as const;

const planStepSchema = z.object({
    title: z.string().min(1),
    status: z.enum(["pending", "in_progress", "completed"]),
});

const imageParams = {
    model: z.string().optional().describe("可选图片模型 ID，必须来自模型列表"),
    quality: z.string().optional().describe("图片质量，如 auto、low、medium、high"),
    ratio: z.string().optional().describe("宽高比，如 1:1、2:3、16:9"),
    scale: z.string().optional().describe("分辨率档位，如 1k、2k、4k、auto"),
    count: z.number().int().min(1).max(10).optional().describe("生成张数"),
};

const videoParams = {
    model: z.string().optional().describe("可选视频模型 ID，必须来自模型列表"),
    ratio: z.string().optional().describe("视频比例，如 16:9、9:16、1:1"),
    resolution: z.string().optional().describe("清晰度，如 720、1080"),
    seconds: z.number().optional().describe("视频时长（秒）"),
    generateAudio: z.boolean().optional().describe("是否生成声音"),
    watermark: z.boolean().optional().describe("是否加水印"),
    mode: z.enum(["frames", "reference"]).optional().describe("首尾帧或全能参考模式"),
};

const referenceIds = z.array(z.string().min(1)).optional().describe("按使用顺序填写会话图片 ID 或当前项目的图片资产 ID，可以混用。省略时使用当轮附图，空数组表示不用参考图。首尾帧按首帧、尾帧排列。");

const audioParams = {
    model: z.string().optional().describe("可选音频模型 ID，必须来自模型列表"),
    voice: z.string().optional().describe("音色值"),
    format: z.string().optional().describe("音频格式，如 mp3、wav"),
    speed: z.string().optional().describe("语速，如 1、1.25"),
};

export function isGenerationConfirmation(output: unknown): output is { status: "awaiting_confirmation"; referenceIds?: string[] } {
    return Boolean(output && typeof output === "object" && "status" in output && output.status === "awaiting_confirmation");
}

export function createCreateAgentTools(
    images: CreateAgentImage[],
    viewImage: (reference: ReferenceImage, signal?: AbortSignal) => Promise<boolean>,
    defaultReferenceIds: string[],
    sessionId: string,
    currentProject?: () => CreativeProject,
    readArtifact?: ArtifactReader,
    generate?: AutoGenerate,
) {
    const references = new Map(images.map(({ reference }) => [reference.id, reference]));
    function projectImage(id: string): ReferenceImage | undefined {
        if (!currentProject) return;
        const asset = assetsFor(currentProject()).find(item => item.id === id);
        if (asset?.kind !== "image") return;
        return assetReference(asset);
    }
    function resolveImages(ids: string[]) {
        const selected = new Map<string, ReferenceImage>();
        const unknown: string[] = [];
        for (const id of ids) {
            const reference = references.get(id) ?? projectImage(id);
            const source = reference && referenceSource(reference);
            if (!reference || !source) unknown.push(id);
            else if (!selected.has(source)) selected.set(source, reference);
        }
        return { chosen: [...selected.values()], unknown };
    }
    function requestGeneration(kind: "image" | "video" | "audio", input: { prompt: string; model?: string; referenceIds?: string[] }, callId: string, signal?: AbortSignal) {
        const { chosen, unknown } = resolveImages(kind === "audio" ? [] : input.referenceIds ?? defaultReferenceIds);
        if (unknown.length) return { ok: false, error: "参考图不可用，请从会话图片或当前项目的图片资产中重新选择。", invalidReferenceIds: unknown };
        for (const ref of chosen) references.set(ref.id, ref);
        if (generate) return generate(kind, input, chosen, callId, signal).then(result => {
            for (const { reference } of images) references.set(reference.id, reference);
            return result;
        });
        return { ok: true, status: "awaiting_confirmation", kind, ...input, referenceIds: chosen.map(ref => ref.id), message: "已创建生成卡片，等待用户确认。" };
    }
    const tools: ToolSet = {
        send_images: tool({
            description: "将选中的会话图片或当前项目的图片直接发送到聊天中供用户查看、下载。仅发送已有图片，不生成新图。",
            inputSchema: zodSchema(z.object({ imageIds: z.array(z.string().min(1)).min(1).describe("按展示顺序填写会话图片 ID 或项目图片资产 ID") }).strict()),
            execute: async ({ imageIds }, { abortSignal }) => {
                const { chosen, unknown } = resolveImages(imageIds);
                if (unknown.length) return { ok: false, error: "图片不可用，请重新查找后再发送。", invalidImageIds: unknown };
                try {
                    for (const ref of chosen) await readImageBlob(ref.storageKey, ref.url || ref.dataUrl, { signal: abortSignal });
                } catch {
                    abortSignal?.throwIfAborted();
                    return { ok: false, error: "原图暂时无法读取，未发送图片。" };
                }
                currentProject?.();
                for (const ref of chosen) references.set(ref.id, ref);
                return { ok: true, imageIds: chosen.map(ref => ref.id) };
            },
        }),
        list_session_images: tool({
            description: "列出当前会话上传、助手发送和生成的图片的图片 ID、来源、时间及批次内序号。由新到旧排列，生成序号与页面一致。",
            inputSchema: zodSchema(z.object({})),
            execute: async () => ({ ok: true, images: images.map(describeAgentImage) }),
        }),
        view_session_image: tool({
            description: "按当前会话的图片 ID 查看实际图片。需要分析历史上传图或生成图时使用。",
            inputSchema: zodSchema(z.object({ imageId: z.string().min(1) })),
            execute: async ({ imageId }, { abortSignal }) => {
                const image = images.find(({ reference }) => reference.id === imageId);
                if (!image) return { ok: false, error: "找不到该图片，请用 list_session_images 核对编号。" };
                if (!await viewImage(image.reference, abortSignal)) return { ok: false, error: "原图无法读取，请让用户重新添加或改用其他图片。" };
                return { ok: true, image: describeAgentImage(image) };
            },
        }),
        generate_image: tool({
            description: generate ? "直接生成图片并返回结果，可能产生费用。按用户要求填写 prompt 和参数，不要重复提交。" : "准备一次图片生成：只创建待确认的生成卡片，不会立即生成。prompt 写清楚要生成的内容；可以按需求给出 quality、ratio、scale、count 作为卡片默认值（例如九宫格表情包用 1:1、9 张），用户仍可在卡片里修改模型和参数。判断出要生成什么时直接调用，不要为可调细节先追问用户。",
            inputSchema: zodSchema(z.object({ prompt: z.string().min(1), ...imageParams, referenceIds })),
            execute: async (input, { toolCallId, abortSignal }) => requestGeneration("image", input, toolCallId, abortSignal),
        }),
        generate_video: tool({
            description: generate ? "直接生成视频并返回结果，可能产生费用。按用户要求填写 prompt 和参数，不要重复提交。" : "准备一次视频生成：只创建待确认的生成卡片，不会立即生成。prompt 写清楚镜头、动作和氛围；可以按需求给出 ratio、resolution、seconds 等作为卡片默认值，用户仍可在卡片里修改模型和参数。",
            inputSchema: zodSchema(z.object({ prompt: z.string().min(1), ...videoParams, referenceIds })),
            execute: async (input, { toolCallId, abortSignal }) => requestGeneration("video", input, toolCallId, abortSignal),
        }),
        generate_audio: tool({
            description: generate ? "直接生成音频并返回结果，可能产生费用。按用户要求填写 prompt 和参数，不要重复提交。" : "准备一次音频生成：只创建待确认的生成卡片，不会立即生成。prompt 写清楚内容、语气和用途；可以按需求给出 voice、format、speed 作为卡片默认值，用户仍可在卡片里修改模型和参数。",
            inputSchema: zodSchema(z.object({ prompt: z.string().min(1), ...audioParams })),
            execute: async (input, { toolCallId, abortSignal }) => requestGeneration("audio", input, toolCallId, abortSignal),
        }),
        update_plan: tool({
            description: "为需要多个步骤的任务建立或更新执行清单。第一次调用时列出全部步骤并全部标为 pending，开始某一步时改为 in_progress，完成后改为 completed；每次调用都提交完整的步骤列表，不要遗漏还没完成的步骤。步骤控制在 2–8 个，简单的一步请求不要调用。",
            inputSchema: zodSchema(z.object({ steps: z.array(planStepSchema).min(1).max(12) })),
            execute: async ({ steps }) => ({ ok: true, steps, message: `任务计划已更新，共 ${steps.length} 项。` }),
        }),
        list_models: tool({
            description: toolDescriptions.canvas_list_models,
            inputSchema: zodSchema(siteSchemas.canvas_list_models),
            execute: async (input, { abortSignal }) => {
                try { return { ok: true, result: await runSiteTool("canvas_list_models", input as Record<string, unknown>, { signal: abortSignal }) }; }
                catch (error) {
                    if (abortSignal?.aborted) throw error;
                    console.error("[create-agent] list models", error);
                    return { ok: false, error: "暂时无法读取模型列表，请稍后重试。" };
                }
            },
        }),
        search_prompts: tool({
            description: toolDescriptions.prompts_search,
            inputSchema: zodSchema(siteSchemas.prompts_search),
            execute: async (input, { abortSignal }) => {
                try { return { ok: true, result: await runSiteTool("prompts_search", input as Record<string, unknown>, { signal: abortSignal }) }; }
                catch (error) {
                    if (abortSignal?.aborted) throw error;
                    console.error("[create-agent] search prompts", error);
                    return { ok: false, error: "提示词搜索没有完成，请稍后重试。" };
                }
            },
        }),
        add_asset: agentAssetTool(() => ({ sessionId }), readArtifact),
    };
    if (currentProject) tools.view_project_image = tool({
        description: "按 project_assets_search 返回的图片资产 ID 查看当前项目的原图。下一步可根据画面判断内容。",
        inputSchema: zodSchema(z.object({ assetId: z.string().min(1) }).strict()),
        execute: async ({ assetId }, { abortSignal }) => {
            const reference = projectImage(assetId);
            if (!reference || !referenceSource(reference)) return { ok: false, error: "当前项目中没有可用的该图片，请用 project_assets_search 重新查找。" };
            if (!await viewImage(reference, abortSignal)) return { ok: false, error: "原图无法读取，请换用其他可用图片。" };
            return { ok: true, id: assetId, name: reference.name };
        },
    });
    return { tools, references };
}

export const projectImagePrompt = "用户要求使用项目资产时，用 project_assets_search 搜索，空关键词可列出资产。需要辨认画面时用 view_project_image 查看候选图片，等看到画面再判断，不凭文件名或时间猜测。图片资产 ID 可直接按顺序写入图片或视频卡片的 referenceIds，无需重新上传。";

export const createAgentSystemPrompt = (automatic = false) => `你是创作页的创作助手。用户要求发给我、找图给我看、展示或对比图片时，先确定目标图片，再调用 send_images 按顺序发送选中的图片。查看工具仅供你分析，只有 send_images 成功才可声称已发图，不能用文件名、ID 或表格代替发图。不展示无关候选图。用户只要求生成时直接调用对应工具。用户随消息附带的图片可直接查看。用 list_session_images 查找当前会话之前上传和生成的图片，需要了解其实际内容时用 view_session_image。用户只要求分析或描述图片时，直接根据图片回答。用户要求生成时，先判断要图片、视频还是音频，再调用对应工具：generate_image、generate_video、generate_audio。${automatic ? "工具将直接提交并等待结果，可能产生费用。仅执行用户要求的生成，不需要请用户批准。成功后继续后续步骤；失败或结果未知时向用户说明，不重试。" : "这些工具只创建待确认的生成卡片，不会立即生成；调用时可按需求给出参数作为卡片默认值（图片 quality/ratio/scale/count，视频 ratio/resolution/seconds，音频 voice/format/speed），用户仍可在卡片里修改。调用后请用户确认卡片里的模型和参数，不要声称已经生成或已经提交。能判断出要生成什么时，立即调用对应工具创建卡片，不要先追问再创建——卡片本身就是确认步骤，用户确认并生成完成后会自动继续执行后续步骤，不要要求用户再发消息催你继续。风格、数量、比例、分辨率、参考图等细节都能在卡片里调整，不要为这些可调项反问用户；只有连要画什么或生成什么都不清楚时，才简短追问一句。"}遇到需要多个步骤完成的任务，先用 update_plan 列出步骤；之后每开始或完成一个步骤就再次调用 update_plan 提交完整的步骤列表，让新的规划卡片出现在当前进度位置，不要回头改写之前的规划。还没完成的步骤不要标成 completed。${automatic ? "" : "生成卡片等待确认期间直接结束本次回复，用户确认或拒绝后会自动继续。"}用户要求用会话里的历史图片时，先确认其 ID，再通过 referenceIds 按用户指定的顺序写入图片或视频卡片。用户只想用某一张时只选该图；首尾帧依次填写首帧、尾帧。省略 referenceIds 则使用当轮附图，明确不用图时传空数组。参考图 ID 无效时查询并重新选择。需要模型列表用 list_models，需要现成提示词用 search_prompts 搜索，需要保存素材用 add_asset，已交付图片使用 artifact_list 返回的 id 作为 artifactId，不要传图片编码。工具生成的内容会自动出现在创作记录中，不要编造没有返回的结果或链接。工具失败时说明下一步建议，不要暴露密钥和内部错误。用中文回答，保持简洁。`;
