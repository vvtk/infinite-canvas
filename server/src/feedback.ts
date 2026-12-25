import { randomUUID } from "node:crypto";
import { isUtf8 } from "node:buffer";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { feedbackLimits as limits, feedbackStatuses, feedbackTypes, screenshotTypes } from "../../packages/shared/src/feedback.js";
import type { Session } from "./auth.js";
import { digest } from "./crypto.js";
import { transaction } from "./db.js";
import { audit, fail } from "./management.js";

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
    let failed = false;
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
        failed = false;
        pending = (pending ?? Promise.resolve()).then(clean).catch(() => {
            failed = true;
            console.error("反馈附件到期清理失败");
        });
    }
    // 数据库暂时不可用时，下一次请求恢复调度；过期校验始终由读取 SQL 执行。
    app.addHook("onRequest", async () => { if (failed) schedule(); });
    app.addHook("onReady", async () => { schedule(); await pending; });
    app.addHook("onClose", async () => { stopped = true; clearTimeout(timer); await pending; });
    return schedule;
}

type Guard = (request: FastifyRequest) => Promise<Session>;
export function feedbackRoutes(app: FastifyInstance, pool: Pool, requireSession: Guard, requireAdmin: Guard) {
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

    const params = z.object({ id: z.uuid() });
    const columns = `f.id, f.created_at AS "createdAt", f.user_id AS "userId",
        COALESCE(NULLIF(u.profile->>'displayName',''), NULLIF(u.profile->>'username',''), f.user_id) AS "userName",
        f.type, f.title, f.status, f.diagnostics`;
    app.get("/api/admin/feedback", async request => {
        await requireAdmin(request);
        const filter = z.object({
            type: z.enum(feedbackTypes).optional(), status: z.enum(feedbackStatuses).optional(),
            page: z.coerce.number().int().positive().default(1), pageSize: z.coerce.number().int().positive().default(10),
        }).parse(request.query);
        const where = `WHERE ($1::text IS NULL OR f.type=$1) AND ($2::text IS NULL OR f.status=$2)`;
        const values = [filter.type, filter.status];
        const [list, count] = await Promise.all([
            pool.query(`SELECT ${columns},
                (SELECT count(*)::int FROM canvas_feedback_attachments a WHERE a.feedback_id=f.id AND a.mime <> 'text/plain') AS "imageCount",
                EXISTS(SELECT 1 FROM canvas_feedback_attachments a WHERE a.feedback_id=f.id AND a.expires_at<=now()) AS expired
                FROM canvas_feedback f JOIN canvas_users u ON u.id=f.user_id ${where}
                ORDER BY f.created_at DESC, f.id DESC LIMIT $3 OFFSET $4`, [...values, filter.pageSize, (filter.page-1)*filter.pageSize]),
            pool.query(`SELECT count(*)::int AS total FROM canvas_feedback f ${where}`, values),
        ]);
        return { items: list.rows, total: count.rows[0].total };
    });
    app.get("/api/admin/feedback/:id", async request => {
        await requireAdmin(request);
        const { id } = params.parse(request.params);
        const item = (await pool.query(`SELECT ${columns}, f.description, f.contact, f.version, f.platform, f.arch
            FROM canvas_feedback f JOIN canvas_users u ON u.id=f.user_id WHERE f.id=$1`, [id])).rows[0];
        if (!item) fail(404, "反馈不存在");
        const attachments = await pool.query(`SELECT id, mime, expires_at AS "expiresAt", expires_at<=now() OR content IS NULL AS expired
            FROM canvas_feedback_attachments WHERE feedback_id=$1 ORDER BY position`, [id]);
        return { ...item, attachments: attachments.rows };
    });
    app.get("/api/admin/feedback/:id/attachments/:attachmentId", async (request, reply) => {
        await requireAdmin(request);
        const { id, attachmentId } = params.extend({ attachmentId: z.uuid() }).parse(request.params);
        const file = (await pool.query(`SELECT mime, content FROM canvas_feedback_attachments
            WHERE feedback_id=$1 AND id=$2 AND expires_at>now() AND content IS NOT NULL`, [id, attachmentId])).rows[0];
        if (!file) fail(404, "附件不存在或已过期");
        if (file.mime === "text/plain" && (request.query as { preview?: string }).preview === "1") {
            return { text: file.content.toString("utf8") };
        }
        return reply.header("Cross-Origin-Resource-Policy", "same-origin").header("Content-Security-Policy", "default-src 'none'; sandbox").type(file.mime).send(file.content);
    });
    app.patch("/api/admin/feedback/:id", async request => {
        const actor = await requireAdmin(request);
        const { id } = params.parse(request.params);
        const { status } = z.object({ status: z.enum(feedbackStatuses) }).parse(request.body);
        await transaction(pool, async db => {
            const item = (await db.query("SELECT status FROM canvas_feedback WHERE id=$1 FOR UPDATE", [id])).rows[0];
            if (!item) fail(404, "反馈不存在");
            if (item.status === status) return;
            await db.query("UPDATE canvas_feedback SET status=$2 WHERE id=$1", [id, status]);
            await audit(db, actor.userId, "feedback.status", id, { from: item.status, to: status });
        });
        return { status };
    });
}
