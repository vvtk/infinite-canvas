import { isPreparing } from "../plugins/progress.js";
import { fingerprint, nativeOpening, nativePreparation, prepareMacBlank, prepareNativeCopy } from "../native-preparation.js";
import { nativeTrace, nativeFailure, nativePending } from "../native-operation.js";
import { createReadStream } from "node:fs";
import { randomUUID } from "node:crypto";
import { copyFile, constants, lstat, mkdir, open, realpath } from "node:fs/promises";
import { basename, extname, join, relative } from "node:path";
import { waitForLock } from "fs-native-extensions";
import type { Express } from "express";
import { z } from "zod";
import { cadApproval, cadInputs, cadOrigin, type CadAction, type CadDrawing, type CadOperation } from "@infinite-canvas/shared/autocad";
import type { NativeFileSession } from "@infinite-canvas/shared/agent-runtime";
import type { FsStorage } from "../storage/fs-storage.js";
import { readDiskJson, writeDiskJson } from "../storage/records.js";
import { requestSignal } from "../server/request-signal.js";
import { AutoCadMissing, CadClient } from "./client.js";
import { cadRoot, CadError } from "./install.js";

const request = z.object({
    operationId: z.string().uuid().optional(),
    attempt: z.number().int().min(1).max(3).optional(),
    allowInstall: z.boolean().optional(),
    targetSession: z.string().uuid().optional(),
    action: z.enum(["fork", "create", "prepare", "resume", "begin", "tool", "confirm", "snapshot", "viewport", "reveal", "export"]),
    session: z.string().regex(/^[\w-]+$/), lease: z.string().uuid(), drawing: z.string().uuid().optional(),
    origin: cadOrigin.optional(), source: z.enum(["auto", "blank", "pick"]).optional(), existing: z.boolean().optional(), op: z.string().optional(), input: z.unknown().optional(), approval: z.string().uuid().optional(),
}).strict();
type Binding = CadDrawing & { session: string; project?: string; relative: string; dxf?: { name: string; storageKey: string } };
const unavailable = () => new CadError("图纸或项目归属已改变，请重新打开工作副本", "switched");
function ask<T>(signal: AbortSignal, action: string, fields = {}) {
    signal.throwIfAborted();
    return new Promise<T>((resolve, reject) => {
        const id = randomUUID();
        function cleanup() { process.off("message", receive); signal.removeEventListener("abort", cancel); }
        function cancel() { cleanup(); reject(new CadError("已取消")); }
        function receive(data: any) {
            if (data?.type !== "cad-dialog-result" || data.id !== id) return;
            cleanup(); resolve(data.value);
        }
        process.on("message", receive);
        signal.addEventListener("abort", cancel, { once: true });
        process.send!({ type: "cad-dialog", id, action, ...fields });
    });
}
async function verified(path: string) {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.nlink !== 1 || !stat.size || relative(path, await realpath(path))) throw unavailable();
    return stat;
}
async function checkDwg(path: string) {
    const stat = await verified(path);
    const file = await open(path, "r");
    try {
        const { buffer } = await file.read(Buffer.alloc(6), 0, 6, 0);
        if (!/^AC\d{4}$/.test(buffer.toString())) throw new CadError("未能验证保存的 DWG 文件");
    } finally { await file.close(); }
    return stat.size;
}

/** 仅挂在桌面凭证中间件之后。流连接持有整轮文件锁，刷新/退出/停止释放，不能跨会话借用。 */
export function mountAutoCad(app: Express, storage: FsStorage, cad = new CadClient(), root = cadRoot, mac = process.platform === "darwin") {
    type Owner = { id: string; session: string; signal: AbortSignal; busy?: Promise<void>; status: (text: string) => void; drawing?: string; pending?: { id: string; target: string; tool: CadAction; operationId: string } };
    let current: Owner | undefined;
    let queue = Promise.resolve();
    const mapping = (id: string) => join(storage.directory, "private", "autocad", `${id}.json`);
    process.once("disconnect", () => { void cad.close(); });
    app.post("/api/agent/autocad/lock", async (req, res) => {
        const session = req.body?.session;
        if (typeof session !== "string" || !/^[\w-]+$/.test(session)) return void res.sendStatus(400);
        const signal = requestSignal(res);
        // One native waiter per service: a queue of blocking locks can exhaust the fs worker pool.
        const previous = queue;
        let release!: () => void;
        queue = new Promise<void>(resolve => { release = resolve; });
        let file: Awaited<ReturnType<typeof open>> | undefined;
        try {
            await previous;
            if (signal.aborted) return;
            await mkdir(root, { recursive: true, mode: 0o700 });
            file = await open(join(root, "machine.lock"), "a+", 0o600);
            await waitForLock(file.fd);
            if (signal.aborted) return;
            const owner: Owner = { id: randomUUID(), session, signal, status: text => { if (!signal.aborted) res.write(`${text}\n`); } };
            current = owner;
            res.setHeader("Content-Type", "application/x-ndjson");
            res.write(`${owner.id}\n`);
            await new Promise<void>(done => signal.addEventListener("abort", () => done(), { once: true }));
            if (current === owner) current = undefined;
            await owner.busy;
        } finally {
            try { await file?.close(); } finally { release(); }
        }
    });
    app.post("/api/agent/autocad", async (req, res) => {
        const parsed = request.safeParse(req.body);
        const owner = current;
        if (!parsed.success) return void res.sendStatus(400);
        if (!owner || owner.id !== parsed.data.lease) return void res.status(409).json({
            message: "工作副本连接已释放。", stage: "lease", code: "connection", retryable: true, outcome: "not_started",
        });
        if (owner.busy || owner.session !== parsed.data.session) return void res.sendStatus(403);
        const { action, operationId, session, drawing, origin, op, input } = parsed.data;
        const allowInstall = parsed.data.allowInstall === true && (action === "begin" || action === "prepare");
        const trace = nativeTrace(storage.directory, "autocad", action, drawing, parsed.data.attempt);
        if (operationId) trace.operationId = operationId;
        let failure: ReturnType<typeof nativeFailure> | undefined;
        const signal = AbortSignal.any([requestSignal(res), owner.signal]);
        let release!: () => void;
        owner.busy = new Promise<void>(resolve => { release = resolve; });
        try {
            if (["create", "prepare", "begin", "resume"].includes(action) && isPreparing("autocad")) {
                throw new CadError("AutoCAD 连接组件正在安装，请安装完成后重试。", "installing");
            }
            if (owner.pending && action !== "confirm") throw unavailable();
            const creating = action === "create" || action === "prepare";
            if (action === "prepare" && owner.drawing) throw unavailable();
            if (creating && drawing || !creating && origin) throw unavailable();
            const binding = drawing ? await readDiskJson<Binding>(mapping(drawing)) : undefined;
            if (!creating && (!binding || binding.session !== session || binding.id !== drawing)) throw unavailable();
            const node = binding?.origin ?? origin;
            const where = () => storage.projectOperation(async folders => {
                const row = await storage.read<NativeFileSession>("agentRecords", session);
                const location = await folders.workingDirectory(`session:${session}`);
                if (action === "prepare") {
                    if (row?.value?.pendingOrigin?.canvasId !== node?.canvasId || row?.value?.pendingOrigin?.nodeId !== node?.nodeId) throw unavailable();
                    if (row?.value?.pendingFile !== "cad" || row.value.cad || row.value.sketchup) throw unavailable();
                } else if (creating ? !!row : row?.value?.cad?.id !== drawing || location.project !== binding?.project) throw unavailable();
                const origin = row?.value?.cad?.origin;
                if (!creating && (origin?.canvasId !== node?.canvasId || origin?.nodeId !== node?.nodeId)) throw unavailable();
                if (node) {
                    const board = await storage.read<{ nodes: { id: string; type: string }[] }>("projects", node.canvasId);
                    if (!board?.value?.nodes.some(n => n.id === node.nodeId && n.type === "autocad:drawing") ||
                        (await folders.workingDirectory(`canvas:${node.canvasId}`)).project !== location.project) throw unavailable();
                }
                return location;
            });
            const { cwd, project } = await where();
            if (relative(cwd, await realpath(cwd))) throw unavailable();
            const recheck = async () => {
                signal.throwIfAborted();
                const location = await where();
                if (location.cwd !== cwd || location.project !== project || relative(cwd, await realpath(cwd))) throw unavailable();
            };
            const context = { session, project, cwd, node, action: creating ? action : "open" };
            const opening = mac && (creating || action === "begin" || action === "resume")
                ? await nativeOpening(root, context, parsed.data, drawing) : undefined;
            const intent = opening?.row ?? parsed.data;
            if (opening) {
                trace.operationId = opening.row.operationId;
                trace.flags.editDispatched = false;
                if (opening.row.phase !== "prepared") {
                    trace.possibleDispatch = true;
                    trace.flags.openDispatched = true;
                    owner.status("正在恢复工作副本连接");
                }
            }
            const prep = creating ? await nativePreparation(root, intent, context) : undefined;
            const id = binding?.id ?? prep!.row.id;
            trace.model = id;
            const folder = join(cwd, "AutoCAD", id);
            if (creating) {
                await mkdir(join(cwd, "AutoCAD"), { recursive: true });
                if (relative(join(cwd, "AutoCAD"), await realpath(join(cwd, "AutoCAD")))) throw unavailable();
            }
            let stopped = false;
            let startup = signal;
            const connect = async (probe = false) => {
                trace.stage = "connect";
                owner.status("正在连接 AutoCAD");
                await cad.mcp.connect(signal, () => cad.connect(() => allowInstall ? Promise.resolve(true) : ask<boolean>(signal, "install"), signal));
                owner.status(opening ? "正在等待 AutoCAD 窗口激活" : "正在启动或连接 AutoCAD");
                const expectedPid = opening && opening.row.phase !== "prepared" ? opening.row.pid : undefined;
                if (probe) startup = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
                const pid = Number(await cad.call(probe ? "probe" : "launch", "", expectedPid ? { expectedPid } : {}, startup));
                if (probe && pid === 0) {
                    if (opening?.row.phase !== "prepared") throw new CadError("AutoCAD 实例已改变，请重新确认连接。", "instance_changed");
                    stopped = true;
                    return;
                }
                if (opening) {
                    if (!Number.isSafeInteger(pid) || pid <= 0 || expectedPid && pid !== expectedPid) {
                        throw new CadError("AutoCAD 实例已改变，请重新确认连接。", "instance_changed");
                    }
                    trace.flags.instanceMatched = true;
                    opening.row.pid = pid;
                    owner.status("正在检查 AutoCAD 弹窗");
                }
            };
            let connected = false;
            const source = await prep?.select(async () => {
                await connect(mac);
                connected = !stopped;
                if (stopped) return {};
                owner.status("正在识别当前文件");
                const current = JSON.parse(await cad.call("active", "", {}, signal));
                if (mac && !intent.existing && !current?.modified && !current?.path && current?.noDocument !== true) {
                    throw new CadError("无法确认当前图纸，请先保存或明确选择新建空白图纸。", "document_unknown");
                }
                return current;
            }, () => ask<string>(signal, "pick"));
            if (prep && opening?.row.phase === "prepared") await opening.save("prepared");
            const blank = creating && !source;
            if (source && !/\.(dwg|dxf)$/i.test(source)) throw new CadError("请选择 DWG 或 DXF 文件");
            const name = binding?.name ?? `${source ? basename(source, extname(source)) : "未命名"}-${id.slice(0, 8)}.dwg`;
            if (name !== basename(name) || !/\.dwg$/i.test(name)) throw unavailable();
            const target = join(folder, name);
            if (!creating) {
                if (relative(cwd, target) !== binding?.relative) throw unavailable();
                await verified(target);
            }
            const barrier = nativePending(root, id, session);
            const pending = await barrier.read();
            if (pending && ["snapshot", "fork", "export"].includes(action)) throw new CadError("部分操作未确认，暂不交付或复制工程文件。", "pending");
            if (action === "snapshot" || action === "viewport") {
                if (!drawing || owner.drawing !== drawing || !node) throw unavailable();
                await recheck();
                await checkDwg(target);
                if (action === "snapshot") {
                    const storageKey = `file:${randomUUID()}`;
                    await storage.saveAsset("media", storageKey, createReadStream(target, { signal }), "application/acad", session);
                    // 只附带选择文件时留在副本目录的原始 DXF，不把后续 DWG 编辑冒充为 DXF 导出。
                    let dxf = binding?.dxf;
                    if (dxf && !await storage.read("media", dxf.storageKey)) {
                        const source = join(folder, `${id}.dxf`);
                        try {
                            await verified(source);
                            await storage.saveAsset("media", dxf.storageKey, createReadStream(source, { signal }), "application/dxf", session);
                        } catch { dxf = undefined; }
                    }
                    await recheck();
                    return void res.json({ storageKey, dxf });
                }
                const png = await cad.call("viewport", target, {}, signal);
                const bytes = Buffer.from(png, "base64");
                if (bytes.toString("hex", 0, 16) !== "89504e470d0a1a0a0000000d49484452" ||
                    bytes.subarray(-12).toString("hex") !== "0000000049454e44ae426082") throw new CadError("AutoCAD 视口导出失败，请刷新预览。");
                await recheck();
                return void res.json({ value: png });
            }
            if (action === "fork") {
                const destination = parsed.data.targetSession;
                if (!destination || destination === session) throw unavailable();
                const validate = async () => {
                    await recheck();
                    const other = await storage.projectOperation(folders => folders.workingDirectory(`session:${destination}`));
                    if (other.cwd !== cwd || other.project !== project || await storage.read("agentRecords", destination)) throw unavailable();
                };
                await validate();
                const operation = join(storage.directory, "private", "autocad", `branch-${destination}.json`);
                const existing = await readDiskJson<{ source: string; drawing: CadDrawing; digest?: string }>(operation);
                if (existing) {
                    const copy = existing.drawing;
                    const record = await readDiskJson<Binding>(mapping(copy.id));
                    const file = join(cwd, "AutoCAD", copy.id, copy.name);
                    if (!existing.digest || existing.source !== drawing || copy.id === drawing || record?.session !== destination ||
                        record.id !== copy.id || record.name !== copy.name || record.project !== project || record.origin || record.relative !== relative(cwd, file)) throw unavailable();
                    const bytes = await checkDwg(file);
                    if (await fingerprint(file) !== existing.digest || await fingerprint(target) !== existing.digest) throw unavailable();
                    await validate();
                    return void res.json({ drawing: copy, bytes });
                }
                const before = await verified(target);
                await checkDwg(target);
                const digest = await fingerprint(target);
                const newId = randomUUID();
                const copy = { id: newId, name: `分支-${newId}.dwg` };
                const directory = join(cwd, "AutoCAD", newId);
                const file = join(directory, copy.name);
                await writeDiskJson(operation, { source: drawing, drawing: copy, state: "pending" });
                await mkdir(directory);
                if (relative(directory, await realpath(directory))) throw unavailable();
                await copyFile(target, file, constants.COPYFILE_EXCL);
                const bytes = await checkDwg(file);
                if (bytes !== before.size || await fingerprint(file) !== digest || await fingerprint(target) !== digest) throw unavailable();
                const after = await verified(target);
                if (after.ino !== before.ino || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw unavailable();
                await validate();
                await writeDiskJson(mapping(newId), { ...copy, session: destination, project, relative: relative(cwd, file) });
                await writeDiskJson(operation, { source: drawing, drawing: copy, digest });
                return void res.json({ drawing: copy, bytes });
            }
            if (action === "reveal") {
                await ask(signal, "reveal", { file: target });
                return void res.json({ ok: true });
            }
            if (action === "export") {
                const dest = await ask<string>(signal, "export", { name });
                if (!dest) return void res.json({ cancelled: true });
                if (!/\.dwg$/i.test(dest)) throw new CadError("另存文件需要使用 .dwg 扩展名");
                await recheck(); await checkDwg(target);
                await copyFile(target, dest, constants.COPYFILE_EXCL).catch(() => { throw new CadError("另存失败，请选择未占用的新文件名"); });
                return void res.json({ ok: true });
            }
            if (action === "tool" || action === "confirm") {
                if (!drawing || owner.drawing !== drawing) throw unavailable();
                let tool: CadAction;
                if (action === "confirm") {
                    const pending = owner.pending;
                    owner.pending = undefined;
                    if (!pending || pending.id !== parsed.data.approval || pending.target !== target || pending.operationId !== operationId) throw unavailable();
                    tool = pending.tool;
                } else {
                    if (owner.pending || !op || !Object.hasOwn(cadInputs, op)) throw unavailable();
                    tool = { op, input: cadInputs[op as CadOperation].parse(input) } as CadAction;
                    const approval = cadApproval(tool);
                    if (approval) {
                        if (!operationId) throw unavailable();
                        const { completed } = await barrier.lookup(operationId, tool.op, tool.input);
                        if (!completed) {
                            owner.pending = { id: randomUUID(), target, tool, operationId };
                            return void res.json({ approval: { ...approval, id: owner.pending.id, directory: name } });
                        }
                    }
                }
                await recheck(); await verified(target);
                trace.stage = tool.op;
                const write = tool.op !== "inspect" && tool.op !== "zoom";
                const dispatch = (ticket?: string) => cad.call(tool.op, target, tool.op === "edit" ? tool.input.change : tool.input, signal, ticket);
                const verify = async () => {
                    await recheck();
                    return tool.op === "save" ? checkDwg(target) : undefined;
                };
                if (write) {
                    const result = await barrier.perform(operationId, tool.op, tool.input, ticket => trace.edit(() => dispatch(ticket)), verify);
                    return void res.json({ ...result, pending: !!await barrier.read() });
                }
                const value = await dispatch();
                await verify();
                return void res.json({ value, pending: !!await barrier.read() });
            }
            if (!creating) await checkDwg(target);
            const macBlank = mac && blank && !!prep && !!opening;
            if (!connected && !(macBlank && stopped)) await connect(!!macBlank);
            await recheck();
            const dxf = source && /\.dxf$/i.test(source) ? join(folder, `${id}.dxf`) : undefined;
            if (macBlank) {
                if (!prep.row.copied) owner.status("正在创建空白 DWG 文件");
                await prepareMacBlank("dwg", target, prep, checkDwg, trace.flags);
                await recheck();
                if (opening.row.phase === "prepared") owner.status("正在打开 AutoCAD 工作副本");
                if (stopped) {
                    startup.throwIfAborted();
                    trace.flags.step = "file_launch";
                    await opening.save("sent");
                    trace.possibleDispatch = true;
                    try {
                        const pid = Number(await cad.call("launch", target, { withFile: true }, startup));
                        if (!Number.isSafeInteger(pid) || pid <= 0) throw unavailable();
                        opening.row.pid = pid;
                        trace.flags.instanceMatched = trace.flags.openDispatched = true;
                        await opening.save("sent");
                    } catch (error) {
                        if (error instanceof CadError && error.notStarted) await opening.save("prepared");
                        throw error;
                    }
                }
            } else if (prep && !prep.row.copied) {
                owner.status("正在创建工作副本");
                await prepareNativeCopy(dxf || target, source, dxf ? verified : checkDwg, trace.flags);
                if (node && dxf) prep.row.dxfKey = `file:${randomUUID()}`;
                prep.row.copied = true;
                trace.flags.step = "copy_commit";
                await prep.save();
                delete trace.flags.step;
            }
            if (relative(folder, await realpath(folder))) throw unavailable();
            const convert = (dxf || !mac && blank) && !(await barrier.lookup(intent.operationId!, "convert", {})).completed;
            if (!convert) await checkDwg(target);
            else {
                if (dxf) await verified(dxf);
                if (await lstat(target).catch(error => { if (error.code !== "ENOENT") throw error; })) throw unavailable();
            }
            trace.stage = "open";
            const resume = opening && opening.row.phase !== "prepared";
            const inputFile = { blank: convert && blank, dxf: convert ? dxf : undefined };
            signal.throwIfAborted();
            const budget = opening ? AbortSignal.any([signal, AbortSignal.timeout(300_000)]) : signal;
            if (!resume) await opening?.save("sent");
            let note: string;
            try {
                if (opening) {
                    owner.status(macBlank ? "正在等待目标文件激活" : "正在确认目标图纸");
                    trace.flags.step = resume ? "document_identity" : "open_request";
                    trace.possibleDispatch = true;
                }
                note = await cad.call("open", target, opening ? { ...inputFile, operationId: intent.operationId, resume, launched: stopped && !!macBlank } : inputFile,
                    budget, undefined, info => Object.assign(trace.flags, info));
                if (opening) {
                    trace.flags.targetMatched = true;
                    await opening.save("activated");
                }
            } catch (error) {
                if (opening && error instanceof CadError && error.notStarted) {
                    if (resume) throw new CadError(error.message, error.code, false, false, error.diagnostic);
                    await opening.save("prepared");
                }
                throw error;
            }
            budget.throwIfAborted();
            if (convert) {
                trace.stage = "convert";
                await barrier.perform(intent.operationId, "convert", {}, ticket => trace.edit(() => cad.call("convert", target, { dxf }, budget, ticket)), () => checkDwg(target));
            }
            await recheck();
            if (macBlank) {
                owner.status("正在确认文件身份");
                await prepareMacBlank("dwg", target, prep, checkDwg, trace.flags);
            } else await checkDwg(target);
            const cadDrawing: CadDrawing = { id, name, origin: node };
            if (creating) await writeDiskJson(mapping(id), {
                ...cadDrawing, project, session, relative: relative(cwd, target),
                dxf: node && dxf && source ? { name: basename(source), storageKey: prep!.row.dxfKey! } : undefined,
            });
            if (pending && !creating) {
                owner.status("正在核对上次操作");
                for (const kind of ["drawing", "layers", "entities"]) await cad.call("inspect", target, { kind }, signal);
                await recheck();
            }
            if (opening) trace.flags.step = "bound";
            await opening?.save("bound");
            if (opening && creating) owner.status("工作副本已就绪");
            owner.drawing = id;
            res.json({ drawing: cadDrawing, note, pending: !!await barrier.read() });
        } catch (error) {
            if (error instanceof AutoCadMissing && !signal.aborted) await ask(signal, "missing").catch(() => {});
            if (mac && !signal.aborted && error instanceof CadError &&
                (error.code === "automation" || error.code === "accessibility")) {
                await ask(signal, error.code).catch(() => {});
            }
            failure = nativeFailure(error, trace.stage, trace.possibleDispatch, trace.flags.openDispatched);
            res.status(failure.code === "script" || failure.code === "parameters" ? 422 : 400).json(failure);
        } finally {
            trace.finish(failure?.code ?? (signal.aborted ? "cancelled" : "ok"), failure?.outcome, failure?.diagnostic);
            owner.busy = undefined; release();
        }
    });
    return cad.mcp;
}
