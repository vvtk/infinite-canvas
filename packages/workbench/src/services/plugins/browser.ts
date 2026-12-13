import { unpackTar } from "modern-tar";
import mime from "mime";
import { PLUGIN_PACKAGE_MAX_BYTES, assertPluginConflicts, type InstalledPlugin, readPluginClientFiles, DEFAULT_PLUGIN_REGISTRY, PluginError, fetchPluginIndex, fetchPluginTarball, pluginArchiveFiles, readPluginArchive, pluginRegistrySchema, type PluginAdapter, type PluginInstall, type PluginPackageInfo, type PluginRegistryConfig } from "@infinite-canvas/shared/plugins";
import { storage } from "@workbench/services/storage/runtime";
import { network } from "@workbench/services/network/runtime";

type BrowserPlugin = InstalledPlugin & { sourceId?: string };

function sourceKey(record: BrowserPlugin) {
    return `source:${record.package.infiniteCanvas.id}:${record.sourceId ?? record.package.version}`;
}

const WEB_PLUGIN_REGISTRY = "https://raw.giteeusercontent.com/vvtk/LLMRoam_canvas_plugin_storage/raw/main/index.json";

function registryReader(registry: string, signal?: AbortSignal) {
    if (registry !== WEB_PLUGIN_REGISTRY) return async (url: string) => {
        const sameOrigin = typeof window !== "undefined" && new URL(url).origin === window.location.origin;
        const response = await fetch(sameOrigin ? url : network.url(url), { signal, cache: "no-store" });
        if (!response.ok) throw new PluginError("PLUGIN_DOWNLOAD_FAILED");
        return response;
    };

    const git = async (path: string) => {
        const response = await fetch(`https://gitee.com/api/v5/repos/vvtk/llmroam_canvas_plugin_storage/git/${path}`, {
            signal, cache: "no-store", credentials: "omit", redirect: "error",
        });
        if (!response.ok) throw new PluginError("PLUGIN_DOWNLOAD_FAILED");
        return response.json();
    };
    let snapshot: ReturnType<typeof git> | undefined;
    const base = new URL(".", registry).href;
    return async (url: string) => {
        if (url === registry) {
            // Raw 被浏览器跨域策略拦截时，仍可直连 Gitee Git API 读取目录。
            const response = await fetch(url, { signal, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" }).catch(error => {
                if (signal?.aborted || !(error instanceof TypeError)) throw error;
            });
            if (response) {
                if (!response.ok) throw new PluginError("PLUGIN_DOWNLOAD_FAILED");
                return response;
            }
        }
        // 大安装包使用 Blob API，避免 Contents 截断。一次安装只读取一次文件树。
        const { tree, truncated } = await (snapshot ??= git("trees/main?recursive=1"));
        if (truncated || !Array.isArray(tree)) throw new PluginError("PLUGIN_DOWNLOAD_FAILED");
        const file = tree.find(item => item.type === "blob" && base + item.path === url);
        if (!file || !/^[a-f0-9]{40}$/.test(file.sha) || !Number.isSafeInteger(file.size) || file.size < 0) throw new PluginError("PLUGIN_DOWNLOAD_FAILED");
        if (file.size > PLUGIN_PACKAGE_MAX_BYTES) throw new PluginError("PLUGIN_PACKAGE_TOO_LARGE");
        const blob = await git(`blobs/${file.sha}`);
        if (blob.sha !== file.sha || blob.encoding !== "base64" || typeof blob.content !== "string" || blob.content.length !== Math.ceil(file.size / 3) * 4) throw new PluginError("PLUGIN_DOWNLOAD_FAILED");
        let bytes: Uint8Array<ArrayBuffer>;
        if (Uint8Array.fromBase64) bytes = Uint8Array.fromBase64(blob.content);
        else {
            const binary = atob(blob.content);
            bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        }
        if (bytes.length !== file.size) throw new PluginError("PLUGIN_DOWNLOAD_FAILED");
        return new Response(bytes);
    };
}

/**
 * 浏览器只读取 npm 包内预构建的客户端入口，不执行安装脚本或加载 Node 依赖。
 */
export function createBrowserPlugins(): PluginAdapter {
    const collection = storage.pluginData("plugin-manager");
    let pending: Promise<unknown> = Promise.resolve();
    const write = <T>(action: () => Promise<T>) => {
        const result = pending.then(action);
        pending = result.catch(() => {});
        return result;
    };
    const records = async () => (await collection.getItem<BrowserPlugin[]>("installed")) ?? [];
    const save = async (before: BrowserPlugin[], after: BrowserPlugin[]) => {
        await collection.setItem("installed", after);
        const retained = new Set(after.map(sourceKey));
        for (const item of before) {
            if (!retained.has(sourceKey(item))) {
                for (const key of [sourceKey(item), ...(item.clientFiles?.files ?? []).filter(file => file !== item.package.infiniteCanvas.client).map(file => `${sourceKey(item)}:${file}`)]) {
                    await collection.removeItem(key).catch((error) => console.error("[plugins] package file cleanup failed", error));
                }
            }
        }
    };
    const config = async () => {
        const saved = await collection.getItem<PluginRegistryConfig>("config");
        const origin = typeof window === "undefined" ? undefined : window.location.origin;
        const path = import.meta.env?.VITE_PLUGIN_REGISTRY_PATH;
        const registry = saved?.registry ?? (origin && path ? new URL(path, origin).href : WEB_PLUGIN_REGISTRY);
        return { registry: registry === DEFAULT_PLUGIN_REGISTRY || registry === `${origin}/__official-plugins/index.json` ? WEB_PLUGIN_REGISTRY : registry };
    };
    const readArchive = async (bytes: Uint8Array, signal?: AbortSignal) => {
        signal?.throwIfAborted();
        let files: Map<string, Uint8Array>;
        try {
            const tar = await new Response(new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
            files = pluginArchiveFiles(await unpackTar(tar));
        } catch (error) {
            throw error instanceof PluginError ? error : new PluginError("PLUGIN_PACKAGE_INVALID", { cause: error });
        }
        signal?.throwIfAborted();
        return { pkg: readPluginArchive(files), files };
    };
    const archiveRecord = async (bytes: Uint8Array, registry: string, signal?: AbortSignal, expected?: { name: string; version: string }) => {
        const { pkg, files: archive } = await readArchive(bytes, signal);
        if (expected && (pkg.name !== expected.name || pkg.version !== expected.version)) throw new PluginError("PLUGIN_INVALID");
        const token = crypto.randomUUID();
        const record: BrowserPlugin = { package: pkg, registry, enabled: true, installedAt: new Date().toISOString(), sourceId: token, uploaded: registry === "" };
        const files = new Map<string, Blob>();
        const entry = pkg.infiniteCanvas.client;
        const source = new TextDecoder().decode(archive.get(entry));
        const index = archive.get(`${entry}.files.json`);
        record.clientFiles = readPluginClientFiles(pkg, token, index && JSON.parse(new TextDecoder().decode(index)));
        for (const file of record.clientFiles.files) {
            if (file === entry) continue;
            const data = archive.get(file);
            if (!data) throw new PluginError("PLUGIN_INVALID");
            files.set(file, new Blob([new Uint8Array(data)], { type: mime.getType(file) || "application/octet-stream" }));
        }
        record.assets = {};
        for (const kind of ["icon", "readme"] as const) {
            const file = pkg.infiniteCanvas[kind];
            if (!file) continue;
            const asset = archive.get(file)!;
            record.assets[kind] = kind === "readme" ? new TextDecoder().decode(asset) : `data:${mime.getType(file)};base64,${btoa(Array.from(asset, (byte) => String.fromCharCode(byte)).join(""))}`;
        }
        return { record, files, source };
    };
    const commit = (record: BrowserPlugin, files: Map<string, Blob>, source: string, signal?: AbortSignal) => write(async () => {
        signal?.throwIfAborted();
        const latest = await records();
        assertPluginConflicts(latest, record);
        record.enabled = latest.find((item) => item.package.infiniteCanvas.id === record.package.infiniteCanvas.id)?.enabled ?? true;
        const after = [...latest.filter((item) => item.package.infiniteCanvas.id !== record.package.infiniteCanvas.id), record];
        const key = sourceKey(record);
        try {
            await collection.setItem(key, source);
            for (const [file, blob] of files) await collection.setItem(`${key}:${file}`, blob);
            signal?.throwIfAborted();
            await save(latest, after);
        } catch (error) {
            await Promise.allSettled([key, ...Array.from(files.keys(), file => `${key}:${file}`)].map(file => collection.removeItem(file)));
            throw error;
        }
        return record;
    });
    return {
        list: records,
        config,
        index: async () => {
            const { registry } = await config();
            return fetchPluginIndex(registryReader(registry), registry);
        },
        configure: (value) => write(async () => { await collection.setItem("config", pluginRegistrySchema.parse(value)); }),
        install: async (request: PluginInstall, signal) => {
            try {
                const previous = (await records()).find((item) => item.package.name === request.name);
                const { registry } = await config();
                const { bytes, version } = await fetchPluginTarball(registryReader(registry, signal), registry, request, signal, previous?.package.version);
                const { record, files, source } = await archiveRecord(bytes, registry, signal, { name: request.name, version });
                return await commit(record, files, source, signal);
            } catch (error) {
                if (signal?.aborted) throw error;
                if (error instanceof PluginError && error.code === "PLUGIN_PACKAGE_INVALID") throw new PluginError("PLUGIN_INVALID");
                console.error("[plugins] npm installation failed", error);
                throw error instanceof PluginError ? error : new PluginError("PLUGIN_INSTALL_FAILED", { cause: error });
            }
        },
        inspectPackage: async (bytes: Uint8Array): Promise<PluginPackageInfo> => {
            if (bytes.byteLength > PLUGIN_PACKAGE_MAX_BYTES) throw new PluginError("PLUGIN_PACKAGE_TOO_LARGE");
            const { pkg } = await readArchive(bytes);
            return { id: pkg.infiniteCanvas.id, name: pkg.name, version: pkg.version };
        },
        installPackage: async (bytes, signal) => {
            try {
                if (bytes.byteLength > PLUGIN_PACKAGE_MAX_BYTES) throw new PluginError("PLUGIN_PACKAGE_TOO_LARGE");
                const { record, files, source } = await archiveRecord(bytes, "", signal);
                return await commit(record, files, source, signal);
            } catch (error) {
                if (signal?.aborted) throw error;
                console.error("[plugins] package installation failed", error);
                throw error instanceof PluginError ? error : new PluginError("PLUGIN_INSTALL_FAILED", { cause: error });
            }
        },
        remove: (id) => write(async () => {
            const before = await records();
            await save(before, before.filter((item) => item.package.infiniteCanvas.id !== id));
        }),
        enable: (id, enabled) => write(async () => {
            const before = await records();
            const current = before.find((item) => item.package.infiniteCanvas.id === id);
            if (!current) throw new PluginError("PLUGIN_NOT_FOUND");
            await save(before, before.map((item) => item === current ? { ...item, enabled } : item));
        }),
        source: async (id, version, generation) => {
            const record = (await records()).find((item) => item.package.infiniteCanvas.id === id);
            if (!record || record.package.version !== version || generation !== undefined && generation !== record.clientFiles?.generation) throw new PluginError("PLUGIN_NOT_FOUND");
            const source = await collection.getItem<string>(sourceKey(record));
            if (source === null) throw new PluginError("PLUGIN_NOT_FOUND");
            return source;
        },
        async clientFile(expected, path) {
            const pkg = expected.package;
            const record = (await records()).find(item => item.package.infiniteCanvas.id === pkg.infiniteCanvas.id);
            if (!record?.clientFiles || record.package.name !== pkg.name || record.package.version !== pkg.version || record.clientFiles.generation !== expected.clientFiles?.generation || !record.clientFiles.files.includes(path)) throw new PluginError("PLUGIN_NOT_FOUND");
            if (path === record.package.infiniteCanvas.client) {
                const source = await collection.getItem<string>(sourceKey(record));
                if (source === null) throw new PluginError("PLUGIN_NOT_FOUND");
                return new Blob([source], { type: "text/javascript" });
            }
            const file = await collection.getItem<Blob>(`${sourceKey(record)}:${path}`);
            if (!(file instanceof Blob)) throw new PluginError("PLUGIN_NOT_FOUND");
            return file;
        },
        asset: async (id, version, kind, generation) => {
            const record = (await records()).find((item) => item.package.infiniteCanvas.id === id);
            const asset = record?.assets?.[kind];
            if (!record || record.package.version !== version || generation !== undefined && generation !== record.clientFiles?.generation || asset === undefined) throw new PluginError("PLUGIN_NOT_FOUND");
            return asset;
        },
    };
}
