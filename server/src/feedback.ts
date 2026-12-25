import { randomUUID } from "node:crypto";
import { isUtf8 } from "node:buffer";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { feedbackLimits as limits, feedbackTypes, screenshotTypes } from "../../packages/shared/src/feedback.js";
import type { Session } from "./auth.js";
import { digest } from "./crypto.js";
import { transaction } from "./db.js";
import { fail } from "./management.js";

const text = z.string().trim().regex(/^[^\0]*$/);
const submission = z.object({
    submissionId: z.uuid(), type: z.enum(feedbackTypes), title: text.min(1).max(limits.title),
    description: text.min(1).max(limits.description), contact: text.max(limits.contact),
    version: text.regex(/^[\w.+-]+$/), platform: text.regex(/^[\w-]+$/), arch: text.regex(/^[\w-]+$/),
    images: z.array(z.object({ mime: z.enum(screenshotTypes), data: z.string() })).max(limits.images),
    diagnostics: z.object({ count: z.number().int().nonnegative(), truncated: z.boolean(), incomplete: z.boolean(), data: z.string() }).optional(),
}).strict();

function decode(data: string, max: number) {
    const bytes = Buffer.from(data, "base64");
    if (bytes.length > max) fail(413, "附件超出大小限制");
    if (!bytes.length || bytes.toString("base64") !== data) fail(400, "附件编码无效");
    return bytes;
}

// 校验文件签名，不依赖客户端提供的文件名或 MIME。
function imageType(bytes: Buffer) {
    if (bytes.toString("hex", 0, 16) === "89504e470d0a1a0a0000000d49484452" && bytes.subarray(-12).toString("hex") === "0000000049454e44ae426082") return "image/png";
    if (bytes.toString("hex", 0, 3) === "ffd8ff" && bytes.subarray(-2).toString("hex") === "ffd9") return "image/jpeg";
    if (bytes.toString("latin1", 0, 4) === "RIFF" && /^WEBPVP8[ LX]$/.test(bytes.toString("latin1", 8, 16)) && bytes.readUInt32LE(4) === bytes.length - 8) return "image/webp";
}

function attachments(input: z.infer<typeof submission>) {
    let total = 0;
    const files: { mime: string; bytes: Buffer }[] = input.images.map(({ mime, data }) => {
        const bytes = decode(data, limits.imageBytes);
        total += bytes.length;
        if (total > limits.totalImageBytes) fail(413, "截图合计不能超过 15 MiB");
        if (imageType(bytes) !== mime) fail(400, "截图内容与格式不符");
        return { mime, bytes };
    });
    const logs = input.diagnostics;
    if ((input.type === "问题反馈") !== !!logs) fail(400, "反馈类型与诊断信息不符");
    if (logs) {
        if (!!logs.count !== !!logs.data) fail(400, "诊断日志与记录数量不符");
        if (logs.data) {
            const bytes = decode(logs.data, limits.logBytes);
            if (!isUtf8(bytes) || bytes.includes(0)) fail(400, "诊断日志格式无效");
            files.push({ mime: "text/plain", bytes });
        }
    }
    return files;
}

// 只清空已到期的内容，元数据保留给后台显示；读取接口独立检查数据库时间。
function scheduleCleanup(app: FastifyInstance, pool: Pool) {
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    let pending: Promise<void> | undefined;
    async function clean() {
        clearTimeout(timer);
        await pool.query("UPDATE canvas_feedback_attachments SET content=NULL WHERE content IS NOT NULL AND expires_at<=now()");
        const { delay } = (await pool.query(`SELECT ceil(extract(epoch FROM min(expires_at)-now())*1000) AS delay
            FROM canvas_feedback_attachments WHERE content IS NOT NULL`)).rows[0];
        if (!stopped && delay !== null) {
            // 30 天超过 Node 单次计时器的最大延迟，按上限分段唤醒。
            timer = setTimeout(schedule, Math.min(Number(delay), 0x7fffffff));
            timer.unref();
        }
    }
    function schedule() {
        if (stopped) return;
        pending = (pending ?? Promise.resolve()).then(clean).catch(() => console.error("反馈附件到期清理失败"));
    }
    app.addHook("onReady", async () => { schedule(); await pending; });
    app.addHook("onClose", async () => { stopped = true; clearTimeout(timer); await pending; });
    return schedule;
}

type Guard = (request: FastifyRequest) => Promise<Session>;
export function feedbackRoutes(app: FastifyInstance, pool: Pool, requireSession: Guard) {
    const schedule = scheduleCleanup(app, pool);
    const owners = new WeakMap<FastifyRequest, string>();
    app.post("/api/feedback", {
        bodyLimit: 30 * 1024 ** 2,
        onRequest: async request => { owners.set(request, (await requireSession(request)).userId); },
    }, async request => {
        const userId = owners.get(request)!;
        const input = submission.parse(request.body);
        const files = attachments(input);
        const fingerprint = digest(JSON.stringify(input));
        const logs = input.diagnostics;
        const summary = logs && { count: logs.count, incomplete: logs.incomplete, truncated: logs.truncated };
        const result = await transaction(pool, async db => {
            const id = randomUUID();
            const inserted = await db.query(`INSERT INTO canvas_feedback
                (id,user_id,submission_id,fingerprint,type,title,description,contact,version,platform,arch,diagnostics)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (user_id,submission_id) DO NOTHING`,
                [id, userId, input.submissionId, fingerprint, input.type, input.title, input.description, input.contact,
                    input.version, input.platform, input.arch, summary]);
            if (!inserted.rowCount) {
                const previous = (await db.query("SELECT id,fingerprint FROM canvas_feedback WHERE user_id=$1 AND submission_id=$2", [userId, input.submissionId])).rows[0];
                if (previous.fingerprint !== fingerprint) fail(409, "反馈内容已变化，请重新提交");
                return { id: previous.id };
            }
            for (const [index, file] of files.entries()) {
                await db.query(`INSERT INTO canvas_feedback_attachments (id,feedback_id,position,mime,content,expires_at)
                    VALUES ($1,$2,$3,$4,$5,now()+$6*interval '24 hours')`, [randomUUID(), id, index, file.mime, file.bytes, limits.retentionDays]);
            }
            return { id };
        });
        if (files.length) schedule();
        return result;
    });
}
