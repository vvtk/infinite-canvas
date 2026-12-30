import { createHash, randomUUID } from "node:crypto";
import { mkdir, rm, realpath, rename, copyFile, lstat, stat, readdir } from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { creativeProjectSchema, type CreativeProject } from "@infinite-canvas/shared/creative-project";
import { archiveResources } from "@infinite-canvas/shared/work-archive";
import { messageDocuments, type DocumentMessage } from "@infinite-canvas/shared/agent-document";
import { archiveThreadSchema, chatImageKeys } from "@infinite-canvas/shared/chat";
import { canvasDocumentSchema } from "@infinite-canvas/shared/canvas/schema/canvas";
import { assetLibrarySchema, applyAssetEdits, assetResources, generationResources, portableGenerationRecord } from "@infinite-canvas/shared/sync-records";
import { collectStringValues } from "@infinite-canvas/shared/resource-references";
import type { StorageRecord } from "@infinite-canvas/shared/storage-data";
import { readDiskJson, writeDiskJson } from "./records.js";
import type { FsStorage } from "./fs-storage.js";

const sections: Record<string,string> = { creativeProjects: "project", creativeProjectMembers: "indexes", projects: "canvases", chats: "conversations", agentRecords: "conversations", projectMemories: "memories", projectMemoryRevisions: "memories", projectConversationIndex: "indexes", imageRecords: "records", videoRecords: "records", audioRecords: "records" };
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const keyOf = (c: string, k: string) => JSON.stringify([c, k]);
const directory = (folder: string) => path.join(folder, ".canvas");
const file = (folder: string, c: string, k: string) => path.join(directory(folder), c === "creativeProjects" ? "project.json" : `${sections[c] ?? "plugins"}/${hash(keyOf(c,k))}.json`);
type Entry = [string, string];
type Index = { id: string; entries: Entry[]; files: [string,string,string,string][] };
type Local = { entries?: Record<string,Entry[]>; projects?: Record<string,CreativeProject>; folders: Record<string,string>; fallback: string; parent: string };
const indexFile = (folder: string) => path.join(directory(folder), "indexes", "contents.json");
function assetFile(folder: string, collection: string, key: string, mime: string) {
    const section = collection.startsWith("plugin-files:") ? "files" : mime.startsWith("image/") ? "images"
        : mime.startsWith("video/") ? "videos" : mime.startsWith("audio/") ? "audio" : "files";
    return path.join(directory(folder), "assets", section, hash(keyOf(collection,key)));
}
async function copyAsset(folder: string, source: string, c: string, key: string, mime: string): Promise<Index["files"][number]> {
    const target = assetFile(folder,c,key,mime);
    await mkdir(path.dirname(target), { recursive: true });
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
        await copyFile(source,temporary,1);
        const sha = await checksum(temporary);
        if (sha !== await checksum(source)) throw Error("项目素材校验失败");
        await rename(temporary,target);
        return [c,key,mime,sha];
    } finally { await rm(temporary, { force: true }); }
}
function verifyReferences(index: Index, rows: StorageRecord[], library: unknown) {
    const { state } = assetLibrarySchema.parse(library);
    const files = new Set(index.files.map(([c,k]) => keyOf(c,k)));
    const required = state.assets.flatMap(assetResources).map(ref => keyOf(ref.collection,ref.key));
    for (const [at,[c,k]] of index.entries.entries()) {
        const { key, value } = rows[at];
        if (key !== k || !value) throw Error("项目记录校验失败");
        if (c === "projects") {
            const document = canvasDocumentSchema.parse(value);
            if (document.id !== k) throw Error("画布编号不匹配");
            for (const ref of archiveResources({ kind: "canvas", document, threads: [] }).values()) {
                required.push(keyOf(ref.collection === "plugin-files" ? `plugin-files:${ref.owner}` : ref.collection, ref.key));
            }
        } else if (c === "chats") {
            const thread = archiveThreadSchema.parse(value);
            if (thread.id !== k) throw Error("聊天编号不匹配");
            for (const doc of thread.items.flatMap(messageDocuments)) required.push(keyOf("media", doc.storageKey));
            for (const image of chatImageKeys(thread)) required.push(keyOf("images",image));
        } else if (["imageRecords", "videoRecords", "audioRecords"].includes(c)) {
            const kind = c === "imageRecords" ? "image" : c === "audioRecords" ? "audio" : "video";
            for (const ref of generationResources(kind,portableGenerationRecord(kind,value))) required.push(keyOf(ref.collection,ref.key));
        } else if (c === "agentRecords") {
            const items = (value as { items?: (DocumentMessage & { references?: {storageKey?: string}[] })[] }).items;
            for (const doc of (items ?? []).flatMap(messageDocuments)) required.push(keyOf("media", doc.storageKey));
            for (const item of items ?? []) for (const ref of item.references ?? []) if (ref.storageKey) required.push(keyOf("images",ref.storageKey));
        }
    }
    if (required.some(key => !files.has(key))) throw Error("项目缺少引用素材，请恢复原件后重试");
}
async function checksum(filename: string) {
    const digest = createHash("sha256");
    for await (const chunk of createReadStream(filename)) digest.update(chunk);
    return digest.digest("hex");
}
async function validFile(folder: string, filename: string) {
    if (await realpath(filename) !== path.resolve(filename) || !(await lstat(filename)).isFile() || !filename.startsWith(directory(folder) + path.sep)) throw Error("项目文件无效");
}
async function copyWorkFiles(source: string, target: string) {
    const relative = path.relative(source,target);
    if (!relative || relative === ".." || !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative)) throw Error("请选择原项目之外的目录");
    async function copy(from: string, to: string) {
        for (const item of await readdir(from,{withFileTypes:true})) {
            if (from === source && item.name === ".canvas") continue;
            const original = path.join(from,item.name), dest = path.join(to,item.name);
            if (item.isDirectory()) {
                await mkdir(dest);
                await copy(original,dest);
            } else if (item.isFile()) {
                await copyFile(original,dest,1);
                if (await checksum(original) !== await checksum(dest)) throw Error("工作文件校验失败");
            } else throw Error("项目包含链接或特殊文件，请手动复制后重新定位");
        }
    }
    await copy(source,target);
}
export class ProjectFolders {
    private indexes = new Map<string,Index>();
    private owners = new Map<string,string>();
    private configFile: string;
    local: Local;
    constructor(private storage: FsStorage) {
        this.configFile = path.join(storage.directory, "private", "project-folders.json");
        this.local = { folders: {}, fallback: path.join(storage.directory,"default"), parent: path.join(storage.directory,"project-folders") };
    }
    private readonly missing = new Set<string>();
    async load() {
        this.local = await readDiskJson<Local>(this.configFile) ?? this.local;
        for (const [id, folder] of Object.entries(this.local.folders)) {
            const index = await readDiskJson<Index>(indexFile(folder)).catch(() => null);
            if (index?.id === id && Array.isArray(index.entries) && Array.isArray(index.files)) this.track(id, index);
            else {
                this.missing.add(id);
                for (const [c,k] of this.local.entries?.[id] ?? []) this.owners.set(keyOf(c,k),id);
            }
        }
    }
    private track(id: string, index: Index) {
        this.missing.delete(id);
        this.indexes.set(id,index);
        for (const [c,k] of index.entries) this.owners.set(keyOf(c,k),id);
    }
    collections(prefix: string) {
        return [...this.indexes.values()].flatMap(index => index.entries.map(([c]) => c).filter(c => c.startsWith(prefix)));
    }
    referencedFiles() {
        if (Object.keys(this.local.folders).length !== this.indexes.size) throw Error("请先重新定位缺失的项目目录");
        return [...this.indexes.values()].flatMap(index => index.files.map(([,key]) => key));
    }
    async detach(id: string) {
        const index = this.indexes.get(id);
        if (!this.local.folders[id]) return;
        if (!index) throw Error("请先重新定位项目目录");
        for (const [c,k] of index.entries) {
            const row = await this.storage.read(c,k);
            if (!row) throw Error("项目记录缺失，请检查项目目录");
            await writeDiskJson(this.storage.baseRecordPath(c,k),row);
        }
        const folders = { ...this.local.folders };
        delete folders[id];
        await this.configure({ folders });
        this.indexes.delete(id);
        for (const [c,k] of index.entries) this.owners.delete(keyOf(c,k));
    }
    async configure(patch: Partial<Local>) {
        const next = { ...this.local, ...patch };
        if (patch.folders && next.entries) next.entries = Object.fromEntries(Object.entries(next.entries).filter(([id]) => patch.folders![id]));
        if (patch.folders && next.projects) next.projects = Object.fromEntries(Object.entries(next.projects).filter(([id]) => patch.folders![id]));
        await writeDiskJson(this.configFile, next);
        this.local = next;
    }
    async checkWrite(c: string, k: string) {
        const id = c === "creativeProjects" ? k : this.owners.get(keyOf(c,k));
        if (id && this.local.folders[id]) await this.ensure(id);
    }
    lookup(c: string, k: string) {
        const id = this.owners.get(keyOf(c,k));
        return id && file(this.local.folders[id],c,k);
    }
    async rows(c: string, original: StorageRecord[]) {
        const rows = new Map(original.filter(row => !this.owners.has(keyOf(c,row.key))).map(row => [row.key,row]));
        if (c === "creativeProjects") for (const id of this.missing) {
            const value = this.local.projects?.[id];
            if (value) rows.set(id,{key:id,value});
        }
        for (const [id, index] of this.indexes) for (const [collection,k] of index.entries) {
            if (collection !== c) continue;
            const row = await readDiskJson<StorageRecord>(file(this.local.folders[id],c,k));
            if (row) rows.set(k,row);
            else if (c === "creativeProjects" && this.local.projects?.[id]) rows.set(k,{key:k,value:this.local.projects[id]});
            else rows.delete(k);
        }
        return [...rows.values()];
    }
    private match(c: string, row: StorageRecord, id: string, members: string[]) {
        const value = row.value as any;
        if (!value) return false;
        if (c === "creativeProjects" || c === "projectConversationIndex") return row.key === id;
        if (c === "projects") return members.includes(`canvas:${row.key}`);
        if (c === "chats") return members.includes(`canvas:${value.projectId}`);
        if (c === "agentRecords") return members.includes(`session:${row.key}`);
        if (c.startsWith("plugin:")) return members.some(key => key.startsWith("canvas:") && (row.key.includes(JSON.stringify(key.slice(7))) || value.projectId === key.slice(7)));
        if (c.endsWith("Records")) return members.includes(`session:${value.sessionId || `record:${value.id}`}`);
        return value.creativeProjectId === id;
    }
    private async resources(folder: string, index: Index, rows: StorageRecord[], members: string[]) {
        const project = rows.find(row => row.key === index.id && (row.value as any)?.defaultFolder)?.value as CreativeProject;
        if (!project) throw Error("项目资料缺失");
        const library = assetLibrarySchema.parse((await this.storage.read("library", "state"))?.value ?? { state: { assets: [] } });
        const roots = new Set([project.defaultFolder, ...project.folders]);
        const folders = library.state.folders ?? [];
        for (let previous = -1; previous !== roots.size;) {
            previous = roots.size;
            for (const f of folders) if (f.parentId && roots.has(f.parentId)) roots.add(f.id);
        }
        const refs = collectStringValues(rows);
        const assets = library.state.assets.filter(a => roots.has(a.folderId ?? "") || refs.has(a.id) || members.some(key => key.startsWith("asset:") && key.endsWith(`:${a.id}`)));
        collectStringValues(assets, refs);
        await writeDiskJson(path.join(directory(folder), "assets/library.json"), { state: { assets, folders: folders.filter(f => roots.has(f.id)) } });
        const saved = new Map(index.files.map(entry => [keyOf(entry[0],entry[1]),entry]));
        const files: Index["files"] = [];
        for (const c of ["images", "media", "previews", ...await this.storage.pluginCollections(true)]) {
            for (const { key, value } of await this.storage.list(c)) {
                if (!refs.has(key) || !value) continue;
                const old = saved.get(keyOf(c,key));
                const mime = (value as { mime: string }).mime;
                if (old && old[2] === mime && await stat(assetFile(folder,c,key,mime)).catch(() => null)) {
                    files.push(old);
                } else files.push(await copyAsset(folder,this.storage.binaryPath(c,key,mime),c,key,mime));
            }
        }
        index.files = files;
    }
    async assetChanged(c: string, key: string, mime: string) {
        for (const [id,index] of this.indexes) {
            const at = index.files.findIndex(([kind,k]) => kind === c && k === key);
            if (at < 0) continue;
            const folder = await this.ensure(id);
            const updated = { ...index, files: [...index.files] };
            updated.files[at] = await copyAsset(folder,this.storage.binaryPath(c,key,mime),c,key,mime);
            await writeDiskJson(indexFile(folder),updated);
            this.indexes.set(id,updated);
        }
    }
    private async snapshot(id: string, folder: string, index: Index) {
        const members = (await this.storage.list("creativeProjectMembers")).filter(r => (r.value as any)?.creativeProjectId === id).map(r => r.key);
        const rows: StorageRecord[] = [], entries: Entry[] = [];
        for (const c of [...Object.keys(sections), ...await this.storage.pluginCollections(false)]) {
            for (const row of await this.storage.list(c)) {
                if (!this.match(c,row,id,members)) continue;
                const destination = file(folder,c,row.key);
                if (this.lookup(c,row.key) !== destination) await writeDiskJson(destination,row);
                entries.push([c,row.key]);
                rows.push(row);
            }
        }
        await this.resources(folder,index,rows,members);
        index.entries = entries;
        await writeDiskJson(indexFile(folder),index);
    }
    async changed(c: string, row: StorageRecord) {
        if (!this.indexes.size || (!Object.hasOwn(sections,c) && !c.startsWith("plugin:") && c !== "library")) return;
        const previous = this.owners.get(keyOf(c,row.key));
        if (c === "creativeProjects" && previous && row.value) {
            const project = creativeProjectSchema.parse(row.value);
            await this.configure({projects:{...this.local.projects,[previous]:project}});
        }
        if (c === "creativeProjectMembers" && previous && previous !== (row.value as any)?.creativeProjectId) {
            const index = this.indexes.get(previous)!;
            for (const [kind,key] of index.entries) {
                const data = await this.storage.read(kind,key);
                if (data && (kind === c && key === row.key || this.match(kind,data,previous,[row.key]) && !["creativeProjects","projectMemories","projectMemoryRevisions","projectConversationIndex","creativeProjectMembers"].includes(kind))) {
                    await writeDiskJson(this.storage.baseRecordPath(kind,key),data);
                    this.owners.delete(keyOf(kind,key));
                }
            }
        }
        for (const [id,index] of this.indexes) {
            if (c === "creativeProjects" && row.key === id && !row.value) {
                const folders = { ...this.local.folders };
                delete folders[id];
                await writeDiskJson(this.storage.baseRecordPath(c,id),row);
                await this.configure({folders});
                this.indexes.delete(id);
                for (const [kind,key] of index.entries) this.owners.delete(keyOf(kind,key));
                continue;
            }
            const members = index.entries.filter(([kind]) => kind === "creativeProjectMembers").map(([,key]) => key);
            if (previous !== id && c !== "library" && !this.match(c,row,id,members)) continue;
            await this.ensure(id);
            if (previous === id && row.value && c !== "creativeProjectMembers") {
                const rows = await Promise.all(index.entries.map(([kind,key]) => this.storage.read(kind,key)));
                if (rows.some(record => !record)) throw Error("项目数据缺失");
                const updated = { ...index };
                await this.resources(this.local.folders[id],updated,rows as StorageRecord[],members);
                if (JSON.stringify(updated.files) !== JSON.stringify(index.files)) {
                    await writeDiskJson(indexFile(this.local.folders[id]),updated);
                    this.indexes.set(id,updated);
                }
                continue;
            }
            const next = { ...index };
            await this.snapshot(id,this.local.folders[id],next);
            for (const [kind,key] of index.entries) if (this.owners.get(keyOf(kind,key)) === id) this.owners.delete(keyOf(kind,key));
            this.track(id,next);
            await this.configure({entries:{...this.local.entries,[id]:next.entries}});
        }
    }
    async workingDirectory(member?: string) {
        const owner = member && this.owners.get(keyOf("creativeProjectMembers",member));
        const project = member && (await this.storage.read<{ creativeProjectId: string }>("creativeProjectMembers",member))?.value?.creativeProjectId;
        if (owner && project !== owner) throw Error("项目目录或归属记录缺失，请重新定位");
        const cwd = await this.ensure(project || undefined);
        return { cwd, project };
    }
    async ensure(id?: string, selected?: string) {
        if (!id) {
            await mkdir(this.local.fallback,{ recursive: true });
            return realpath(this.local.fallback);
        }
        if (!/^[\w-]+$/.test(id) || Object.hasOwn(Object.prototype,id)) throw Error("项目编号无效");
        const previous = this.local.folders[id];
        if (previous) {
            if (!this.indexes.has(id) || (await readDiskJson<Index>(indexFile(previous)))?.id !== id) throw Error("项目目录已移动，请重新定位");
            if (!selected) return previous;
        }
        const project = creativeProjectSchema.parse((await this.storage.read("creativeProjects",id))?.value);
        let folder = selected && await realpath(selected);
        if (!folder) {
            await mkdir(this.local.parent,{recursive:true});
            const name = project.name.replace(/[<>:"/\\|?*\x00-\x1f]/g,"_").replace(/[. ]+$/, "") || id;
            const target = path.join(this.local.parent,name);
            folder = await mkdir(target).then(() => target, async error => {
                if (error.code !== "EEXIST") throw error;
                const unique = `${target}-${randomUUID()}`;
                await mkdir(unique);
                return unique;
            });
        }
        folder = await realpath(folder);
        if (await lstat(directory(folder)).catch(() => null)) throw Error("目录已包含项目，请使用打开项目文件夹");
        const temp = path.join(folder,`.canvas-${randomUUID()}`);
        const index: Index = { id, entries: [], files: [] };
        await mkdir(temp);
        try {
            await this.snapshot(id,temp,index);
            const copied = await Promise.all(index.entries.map(([c,k]) => readDiskJson<StorageRecord>(file(temp,c,k))));
            if (copied.some(row => !row) || !copied.some(row => row?.key === id && creativeProjectSchema.safeParse(row.value).success)) throw Error("项目记录校验失败");
            verifyReferences(index,copied as StorageRecord[],await readDiskJson(path.join(directory(temp),"assets/library.json")));
            if (previous) await copyWorkFiles(previous,folder);
            await rename(directory(temp),directory(folder));
        } finally { await rm(temp, { recursive: true, force: true }); }
        await this.configure({ folders: { ...this.local.folders, [id]: folder }, entries: { ...this.local.entries, [id]: index.entries }, projects: { ...this.local.projects, [id]: project } });
        this.track(id,index);
        return folder;
    }
    async open(selected: string, expected?: string) {
        const folder = await realpath(selected);
        await validFile(folder,indexFile(folder));
        const index = await readDiskJson<Index>(indexFile(folder));
        if (!index || !/^[\w-]+$/.test(index.id) || Object.hasOwn(Object.prototype,index.id) || expected && index.id !== expected) throw Error("项目编号不匹配");
        const id = index.id;
        if (this.local.folders[id] === folder && this.indexes.has(id)) return id;
        if (expected && !this.local.folders[id]) throw Error("此项目尚未绑定本地目录");
        if (!expected && (this.local.folders[id] || (await this.storage.read("creativeProjects",id))?.value)) throw Error("项目已注册，请从原项目工作台检查目录");
        const rows = new Map<string,StorageRecord>();
        for (const [c,k] of index.entries) {
            if (!Object.hasOwn(sections,c) && !c.startsWith("plugin:") || typeof k !== "string") throw Error("未知项目数据");
            await validFile(folder,file(folder,c,k));
            const row = await readDiskJson<StorageRecord>(file(folder,c,k));
            if (row?.key !== k || this.owners.has(keyOf(c,k)) && this.owners.get(keyOf(c,k)) !== id) throw Error("项目记录冲突");
            if (rows.has(keyOf(c,k)) || (!expected && (await this.storage.read(c,k))?.value)) throw Error("项目记录已存在，请检查项目编号");
            rows.set(keyOf(c,k), row);
        }
        if (creativeProjectSchema.parse(rows.get(keyOf("creativeProjects",id))?.value).id !== id) throw Error("项目清单不完整");
        const memberKeys = index.entries.filter(([c]) => c === "creativeProjectMembers").map(([,k]) => k);
        for (const [c,k] of index.entries) if (!this.match(c,rows.get(keyOf(c,k))!,id,memberKeys)) throw Error("项目归属不匹配");
        const libraryFile = path.join(directory(folder),"assets/library.json");
        await validFile(folder,libraryFile);
        const {state} = assetLibrarySchema.parse(await readDiskJson(libraryFile));
        verifyReferences(index,[...rows.values()],{state});
        const local = assetLibrarySchema.parse((await this.storage.read("library","state"))?.value ?? {state:{assets:[]}});
        const merged = applyAssetEdits(local, { put: state.assets.filter(asset => !local.state.assets.some(a => a.id === asset.id)), remove: [], folders: { put: (state.folders ?? []).filter(folder => !local.state.folders?.some(f => f.id === folder.id)), remove: [] } });
        for (const [c,k,mime,sha] of index.files) {
            if (!["images","media","previews"].includes(c) && !c.startsWith("plugin-files:")) throw Error("素材类型无效");
            const from = assetFile(folder,c,k,mime);
            await validFile(folder,from);
            if (await checksum(from) !== sha) throw Error("素材校验失败");
            const to = this.storage.binaryPath(c,k,mime);
            await mkdir(path.dirname(to), { recursive:true });
            if (await stat(to).catch(() => null)) {
                if (await checksum(to) !== sha) throw Error("同名素材内容不一致");
            } else await copyFile(from,to,1);
            await writeDiskJson(this.storage.baseRecordPath(c,k),{ key:k,value:{mime} });
        }
        await writeDiskJson(this.storage.baseRecordPath("library","state"),{key:"state",value:merged});
        const project = creativeProjectSchema.parse(rows.get(keyOf("creativeProjects",id))!.value);
        await this.configure({ folders: { ...this.local.folders, [id]: folder }, entries: { ...this.local.entries, [id]: index.entries }, projects: { ...this.local.projects, [id]: project } });
        for (const [k,v] of this.owners) if (v === id) this.owners.delete(k);
        this.track(id,index);
        return id;
    }
}
