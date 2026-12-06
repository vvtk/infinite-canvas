import { z } from "zod";
import type { CapabilityHandle, NetworkCapability } from "@infinite-canvas/plugin-sdk";
import { dxfLines, parseDxf, readDxfText } from "./dxf";

const baseUrl = "https://rag.llmroam.com";
const networkUrl = (path: string) => new URL(path, baseUrl).href;

const reference = z.object({ kind: z.string(), label: z.string(), url: z.string().url() }).passthrough();
const asset = z.object({
    id: z.number().int().positive(),
    filename: z.string(),
    display_name: z.string(),
    block_name: z.string(),
    series: z.array(z.string()),
    series_slugs: z.array(z.string()),
    categories: z.array(z.string()),
    category_slugs: z.array(z.string()),
    source_page_url: z.string().url(),
    dxf_url: z.string().url().nullable().optional(),
    license: z.string(),
    license_url: z.string().url(),
    source_units_name: z.string(),
    status: z.string(),
    error: z.string(),
    preview_url: z.string().nullable().optional(),
    dxf_download_url: z.string().nullable().optional(),
    references: z.array(reference).optional(),
    bbox_x: z.number().nullable().optional(),
    bbox_y: z.number().nullable().optional(),
    bbox_z: z.number().nullable().optional(),
    width_mm: z.number().nullable().optional(),
    height_mm: z.number().nullable().optional(),
    depth_mm: z.number().nullable().optional(),
    score: z.number().min(0).max(1).optional(),
}).passthrough();
const health = z.object({
    ok: z.boolean(),
    catalog: z.object({ total: z.number().int(), ready: z.number().int(), warning: z.number().int(), failed: z.number().int(), stale: z.number().int() }).optional(),
    last_sync: z.object({ series_count: z.number().int(), category_count: z.number().int() }).nullable().optional(),
}).passthrough();
const searchResponse = z.object({
    ok: z.boolean(),
    total: z.number().int(),
    limit: z.number().int(),
    offset: z.number().int(),
    search_mode: z.enum(["browse", "semantic", "keyword"]),
    index_version: z.string().optional(),
    retrieval: z.string().optional(),
    min_score: z.number().min(0).max(1).optional(),
    items: z.array(asset),
}).passthrough();
const filterOptions = z.object({ ok: z.literal(true), items: z.array(z.object({ slug: z.string().min(1), name: z.string().min(1) })) });
const detailResponse = z.object({ ok: z.boolean(), item: asset }).passthrough();

export type MaterialNetwork = Pick<CapabilityHandle<NetworkCapability>, "getJson" | "getBlob">;
export type MaterialSearchInput = {
    query?: string;
    series?: string;
    category?: string;
    status?: "ready" | "warning" | "failed" | "stale" | "all";
    limit?: number;
    offset?: number;
    mode?: "semantic" | "keyword";
    indexVersion?: string;
    minScore?: number;
};
export type MaterialSearchResult = {
    catalog: { total: number; ready: number; warning: number; failed: number; stale: number; seriesCount: number; categoryCount: number };
    search: { total: number; limit: number; offset: number; mode: "browse" | "semantic" | "keyword"; indexVersion?: string; retrieval?: string; minScore?: number };
    items: ReturnType<typeof materialSummary>[];
};
export type MaterialDxfResult = ReturnType<typeof materialDxfSummary>;
export type MaterialPlacement = { assetId: number; insert: [number, number]; rotation?: number; targetWidth?: number; targetDepth?: number };
export type MaterialSizeCheck = { index: number; originalSize: [number, number]; actualSize: [number, number]; targetSize: [number, number]; mmPerUnit: number };
export type ResolvedMaterialPlacement = MaterialPlacement & { blockName: string; name: string; source: string };

function materialSummary(item: z.infer<typeof asset>) {
    return {
        id: item.id,
        name: item.display_name,
        filename: item.filename,
        blockName: item.block_name,
        series: item.series,
        seriesSlugs: item.series_slugs,
        categories: item.categories,
        categorySlugs: item.category_slugs,
        sourcePageUrl: item.source_page_url,
        dxfUrl: item.dxf_url ?? null,
        previewUrl: item.preview_url ? new URL(item.preview_url, baseUrl).href : null,
        dxfDownloadUrl: item.dxf_download_url ? new URL(item.dxf_download_url, baseUrl).href : null,
        license: item.license,
        licenseUrl: item.license_url,
        sourceUnits: item.source_units_name,
        bbox: { x: item.bbox_x ?? null, y: item.bbox_y ?? null, z: item.bbox_z ?? null },
        sizeMm: { width: item.width_mm ?? null, height: item.height_mm ?? null, depth: item.depth_mm ?? null },
        score: item.score ?? null,
    };
}

function materialDxfSummary(item: z.infer<typeof asset>, bytes: ArrayBuffer, text: string) {
    const document = parseDxf(text);
    const block = Object.values(document.blocks ?? {}).find(block => block.name.toUpperCase() === item.block_name.toUpperCase());
    const entityCounts: Record<string, number> = {};
    for (const entity of document.entities ?? []) {
        const type = entity.type ?? "UNKNOWN";
        entityCounts[type] = (entityCounts[type] ?? 0) + 1;
    }
    return {
        asset: materialSummary(item),
        dxf: {
            validated: true,
            bytes: bytes.byteLength,
            lineCount: dxfLines(text).length,
            entityCount: document.entities?.length ?? 0,
            entityCounts,
            textEntityCount: entityCounts.TEXT ?? 0,
            mtextEntityCount: entityCounts.MTEXT ?? 0,
            layers: Object.keys(document.tables?.layer?.layers ?? {}),
            blocks: Object.keys(document.blocks ?? {}),
            drawingUnits: typeof document.header?.$INSUNITS === "number" ? document.header.$INSUNITS : null,
            placeable: !!block?.entities?.length,
        },
    };
}

export function createMaterialLibrary(network: MaterialNetwork) {
    return {
        async listFilters() {
            const [series, categories] = await Promise.all([
                network.getJson({ url: networkUrl("/api/series") }),
                network.getJson({ url: networkUrl("/api/categories") }),
            ]);
            return { series: filterOptions.parse(series).items, categories: filterOptions.parse(categories).items };
        },
        async search(input: MaterialSearchInput): Promise<MaterialSearchResult> {
            const params = new URLSearchParams();
            if (input.query) params.set("q", input.query);
            if (input.series) params.set("series", input.series);
            if (input.category) params.set("category", input.category);
            if (input.status || input.query) params.set("status", input.status ?? "ready");
            if (input.limit !== undefined) params.set("limit", String(input.limit));
            if (input.offset !== undefined) params.set("offset", String(input.offset));
            if (input.query || input.mode) params.set("mode", input.mode ?? "semantic");
            if (input.indexVersion && input.mode !== "keyword") params.set("index_version", input.indexVersion);
            if (input.minScore !== undefined && input.mode !== "keyword") params.set("min_score", String(input.minScore));
            const [healthResult, searchResult] = await Promise.all([
                network.getJson({ url: networkUrl("/api/health") }),
                network.getJson({ url: networkUrl(`/api/assets?${params}`) }),
            ]);
            const catalog = health.parse(healthResult);
            const search = searchResponse.parse(searchResult);
            if (!catalog.ok || !search.ok) throw new Error("素材资料库返回失败状态。");
            return {
                catalog: {
                    total: catalog.catalog?.total ?? 0,
                    ready: catalog.catalog?.ready ?? 0,
                    warning: catalog.catalog?.warning ?? 0,
                    failed: catalog.catalog?.failed ?? 0,
                    stale: catalog.catalog?.stale ?? 0,
                    seriesCount: catalog.last_sync?.series_count ?? 0,
                    categoryCount: catalog.last_sync?.category_count ?? 0,
                },
                search: {
                    total: search.total,
                    limit: search.limit,
                    offset: search.offset,
                    mode: search.search_mode,
                    indexVersion: search.index_version,
                    retrieval: search.retrieval,
                    minScore: search.min_score,
                },
                items: search.items.map(materialSummary),
            };
        },
        async getDxf(id: number): Promise<{ summary: MaterialDxfResult; source: string }> {
            const detailResult = await network.getJson({ url: networkUrl(`/api/assets/${id}`) });
            const detail = detailResponse.parse(detailResult);
            if (!detail.ok || detail.item.id !== id) throw new Error(`素材 ${id} 不可用。`);
            const item = detail.item;
            if (item.status !== "ready" && item.status !== "warning") throw new Error(`素材 ${item.display_name} 当前状态为 ${item.status}。`);
            if (!item.dxf_download_url) throw new Error(`素材 ${item.display_name} 没有可下载的 DXF。`);
            const blob = await network.getBlob({ url: networkUrl(`/api/assets/${id}/dxf`) });
            const bytes = await blob.arrayBuffer();
            const text = readDxfText(bytes);
            if (text === null) throw new Error(`素材 ${item.display_name} 不是可读取的 UTF-8 文本 DXF。`);
            return { summary: materialDxfSummary(item, bytes, text), source: text };
        },
    };
}

export type MaterialLibrary = ReturnType<typeof createMaterialLibrary>;
