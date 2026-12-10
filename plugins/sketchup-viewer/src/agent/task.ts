import type { TextAgentToolResult } from "@infinite-canvas/plugin-sdk";
import { z } from "zod";
import type { ModelRecipe } from "./model-recipe";
import { summarizeOutput } from "./tool-trace";

const id = z.string().trim().min(1);
const operation = z.enum(["analysis", "read_dxf", "inspect_model", "probe_geometry", "inspect_materials", "edit_materials", "search_materials", "generate_glb", "convert_dxf_to_glb", "merge_models", "import_model", "get_view", "set_view", "capture_view"]);
export const planSchema = z.object({
    goal: id,
    steps: z.array(z.object({ id, title: id, expected: id, operation }).strict()).min(1),
}).strict();
export const analysisSchema = z.object({ stepId: id, evidence: id }).strict();
export const pauseSchema = z.object({ reason: id }).strict();
export const stepIdSchema = id;

type Plan = z.infer<typeof planSchema>;
type Operation = z.infer<typeof operation>;
type Artifact = { file: File; planar?: boolean; recipe?: ModelRecipe };
type ImportRetry = { stepId: string; artifactId: string };
export type TaskSnapshot = Plan & {
    completed: Record<string, string>;
    running?: string;
    reason?: string;
    paused?: boolean;
    retry?: ImportRetry;
    retrySave?: boolean;
    saving?: boolean;
    done: boolean;
};

type Result = TextAgentToolResult;
function fail(error: string): Result { return { ok: false, error }; }

export function createSketchupTask(onChange: () => void, saveArtifact?: (file: File, signal: AbortSignal) => Promise<void>) {
    const artifacts = new Map<string, Artifact>();
    const receipts = new Map<string, ReturnType<typeof summarizeOutput>>();
    let state: TaskSnapshot | undefined;
    let imported: string | undefined;
    let pausedThisRun = false;
    const next = () => state?.steps.find(step => !Object.hasOwn(state!.completed, step.id));
    const publish = (updated: TaskSnapshot) => { state = updated; onChange(); };

    async function saveFinal(signal: AbortSignal): Promise<Result> {
        if (!state || !state.retrySave || state.saving || !imported || !saveArtifact) return fail("没有可保存的 GLB 产物。");
        const file = artifacts.get(imported)!.file;
        publish({ ...state, saving: true, reason: undefined });
        try {
            signal.throwIfAborted();
            await saveArtifact(file, signal);
        } catch (error) {
            const reason = signal.aborted ? "任务已停止。" : `保存到节点失败：${error instanceof Error ? error.message : String(error)}`;
            publish({ ...state, saving: false, reason });
            signal.throwIfAborted();
            return fail(reason);
        }
        publish({ ...state, saving: false, retrySave: undefined, done: true });
        return { ok: true, result: { savedToNode: true } };
    }

    return {
        saveFinal,
        snapshot: () => state,
        blocked: () => pausedThisRun,
        begin() { pausedThisRun = false; },
        end(reason: string) {
            if (state && !state.done && !state.reason) publish({ ...state, reason });
        },
        describe() {
            const progress = state && !state.done
                ? `\n当前未完成任务：${JSON.stringify(state)}\n已完成步骤的工具回执：${JSON.stringify(Object.fromEntries(receipts))}` : "";
            const available = [...artifacts].map(([artifactId, { file, recipe }]) => ({
                artifactId, name: file.name, ...(recipe ? { partIds: recipe.parts.map(({ id }) => id) } : {}),
            }));
            return progress + (available.length ? `\n本对话可用生成产物：${JSON.stringify(available)}` : "");
        },
        plan(input: Plan): Result {
            if (state?.retrySave) return fail("最终 GLB 已验收，请重试保存到节点。");
            if (state?.running || pausedThisRun) return fail("当前步骤尚未结束，暂不能修改计划。");
            if (new Set(input.steps.map(step => step.id)).size !== input.steps.length) return fail("计划步骤 ID 不能重复。");
            const lastBuild = input.steps.findLastIndex(step => step.operation === "generate_glb" || step.operation === "convert_dxf_to_glb" || step.operation === "edit_materials" || step.operation === "merge_models");
            if (lastBuild < 0 || input.steps.findLastIndex(step => step.operation === "import_model") <= lastBuild) {
                return fail("计划需包含生成或修改 GLB 的步骤，以及使用该产物的导入步骤。");
            }
            const prior = state?.done ? undefined : state;
            if (prior && prior.steps.some((step, index) => Object.hasOwn(prior.completed, step.id) && (
                JSON.stringify(input.steps[index]) !== JSON.stringify(step)))) {
                return fail("修订计划时必须保留已完成步骤的顺序、内容和验收条件。");
            }
            if (!prior) {
                imported = undefined;
                receipts.clear();
            }
            const completed = prior?.completed ?? {};
            const complete = Boolean(imported) && Object.keys(completed).length === input.steps.length;
            if (complete && saveArtifact) return fail("计划须保留待执行步骤，由最后一步触发保存。");
            publish({ ...input, completed, done: complete });
            return { ok: true, result: { goal: input.goal, nextStepId: next()?.id ?? null } };
        },
        pause(reason: string): Result {
            if (!state || state.done || state.running || state.retrySave) return fail("当前没有可暂停的任务。");
            pausedThisRun = true;
            publish({ ...state, reason, paused: true });
            return { ok: true, result: { reason, nextStepId: next()?.id ?? null } };
        },
        artifact(artifactId: string) {
            const artifact = artifacts.get(artifactId);
            if (!artifact) throw new Error("此生成产物不在当前任务及查看器会话中。");
            return artifact;
        },
        store(artifact: Artifact) {
            const artifactId = crypto.randomUUID();
            artifacts.set(artifactId, artifact);
            return artifactId;
        },
        async step(stepId: string | undefined, operation: Operation, signal: AbortSignal, work: () => Promise<Result>, receipt?: string, artifactId?: string): Promise<Result> {
            signal.throwIfAborted();
            if (pausedThisRun) return fail("任务已暂停，请等待用户补充后再继续。");
            if (state?.retrySave) return fail("最终 GLB 已验收，请重试保存到节点。");
            if (state?.running) return fail("请等待当前任务步骤执行完毕。");
            if (!stepId) return work();
            const current = next();
            if (!state || !current || current.id !== stepId || current.operation !== operation) {
                return fail(current ? `当前步骤为 ${current.id}，对应操作为 ${current.operation}。` : "请先登记有效的任务计划。");
            }
            if (operation === "import_model" && (!artifactId || !artifacts.has(artifactId) ||
                ![...receipts.values()].some(result => result.artifactId === artifactId))) {
                return fail("任务导入步骤必须使用当前任务生成的产物 ID。");
            }
            publish({ ...state, reason: undefined, paused: undefined, retry: undefined, running: stepId });
            let result: Result;
            try {
                result = await work();
                signal.throwIfAborted();
            } catch (error) {
                result = fail(signal.aborted ? "任务已停止。" : error instanceof Error ? error.message : String(error));
            }
            const settled = { ...state!, running: undefined };
            if (!result.ok) {
                publish({ ...settled, reason: result.error, ...(artifactId && operation === "import_model" ? { retry: { stepId, artifactId } } : {}) });
                signal.throwIfAborted();
                return result;
            }
            if (operation === "import_model") imported = artifactId;
            receipts.set(stepId, summarizeOutput(result));
            const completed = { ...settled.completed, [stepId]: receipt ?? "工具执行成功" };
            const complete = Object.keys(completed).length === settled.steps.length && Boolean(imported);
            const retrySave = complete && Boolean(saveArtifact);
            publish({ ...settled, completed, done: complete && !retrySave, retrySave: retrySave || undefined });
            if (!retrySave) return result;
            const saved = await saveFinal(signal);
            if (!saved.ok) return { ...saved, result: result.result };
            const details = result.result;
            return { ok: true, result: details && typeof details === "object" && !Array.isArray(details)
                ? { ...details, savedToNode: true } : { result: details, savedToNode: true } };
        },
    };
}

export type SketchupTask = ReturnType<typeof createSketchupTask>;
