import assert from "node:assert/strict";
import { test } from "node:test";
import { createMaterialLibrary } from "../src/agent/material-library";
import { encodeDxf } from "../src/agent/dxf";

const text = ["0", "SECTION", "2", "ENTITIES", "0", "LINE", "8", "0", "10", "0", "20", "0", "11", "100", "21", "0", "0", "ENDSEC", "0", "EOF", ""].join("\n");
const item = {
    id: 297,
    filename: "desk-chair.dxf",
    display_name: "Office Desk with Chair",
    block_name: "DESK-CHAIR",
    series: ["Sofa and Chair CAD Blocks"],
    series_slugs: ["seating"],
    categories: ["Commercial Office CAD blocks"],
    category_slugs: ["commercial-office"],
    source_page_url: "https://caddillo.com/blocks/seating/#desk-chair",
    dxf_url: "https://caddillo.com/blocks-assets/dxf/desk-chair.dxf",
    license: "CC0-1.0",
    license_url: "https://caddillo.com/license/",
    source_units_name: "inch",
    status: "ready",
    error: "",
    preview_url: "/api/assets/297/preview",
    dxf_download_url: "/api/assets/297/dxf",
    bbox_x: 60,
    bbox_y: 53.5,
    bbox_z: 0,
    width_mm: 1524,
    height_mm: 1358.9,
    depth_mm: 0,
    score: 0.89,
};

function responses() {
    return {
        health: { ok: true, catalog: { total: 475, ready: 475, warning: 0, failed: 0, stale: 0 }, last_sync: { series_count: 48, category_count: 18 } },
        search: { ok: true, total: 1, limit: 24, offset: 0, search_mode: "semantic", index_version: "index-1", retrieval: "hybrid_rrf", min_score: 0.8, items: [{ ...item, score: 0.89 }] },
        detail: { ok: true, item },
    };
}

test("素材资料库搜索返回目录摘要和素材元数据", async () => {
    const calls: string[] = [];
    const values = responses();
    const library = createMaterialLibrary({
        async getJson({ url }) {
            calls.push(url);
            if (url.endsWith("/api/health")) return values.health;
            return values.search;
        },
        async getBlob() { throw new Error("未预期的 DXF 请求"); },
    });
    const result = await library.search({ query: "办公桌椅", series: "seating", category: "commercial-office", limit: 5, offset: 10, mode: "keyword", indexVersion: "index-1", minScore: 0.7 });
    assert.equal(result.catalog.seriesCount, 48);
    assert.equal(result.catalog.categoryCount, 18);
    assert.equal(result.catalog.total, 475);
    assert.equal(result.search.mode, "semantic");
    assert.equal(result.items[0].dxfDownloadUrl, "https://rag.llmroam.com/api/assets/297/dxf");
    assert.match(calls[1], /q=%E5%8A%9E%E5%85%AC%E6%A1%8C%E6%A4%85/);
    assert.match(calls[1], /series=seating/);
    assert.match(calls[1], /mode=keyword/);
    assert.match(calls[1], /status=ready/);
    assert.doesNotMatch(calls[1], /index_version|min_score/);
    await library.search({ query: "客厅三人沙发 平面" });
    assert.match(calls[3], /mode=semantic/);
    assert.match(calls[3], /status=ready/);
});

test("素材 DXF 下载后经过文本和结构校验并返回摘要", async () => {
    const values = responses();
    const library = createMaterialLibrary({
        async getJson({ url }) {
            if (url.endsWith("/api/assets/297")) return values.detail;
            throw new Error(`未预期的 JSON 请求 ${url}`);
        },
        async getBlob({ url }) {
            assert.equal(url, "https://rag.llmroam.com/api/assets/297/dxf");
            return new Blob([encodeDxf(text)], { type: "application/dxf" });
        },
    });
    const { summary: result, source } = await library.getDxf(297);
    assert.equal(source, text);
    assert.equal(result.dxf.placeable, false);
    assert.equal(result.asset.name, "Office Desk with Chair");
    assert.equal(result.asset.sourceUnits, "inch");
    assert.deepEqual(result.asset.sizeMm, { width: 1524, height: 1358.9, depth: 0 });
    assert.equal(result.dxf.validated, true);
    assert.equal(result.dxf.entityCounts.LINE, 1);
    assert.equal(result.dxf.entityCount, 1);
    assert.equal(result.dxf.lineCount, 20);
});

test("素材 DXF 为二进制或无效文本时拒绝作为参考", async () => {
    const values = responses();
    const library = createMaterialLibrary({
        async getJson() { return values.detail; },
        async getBlob() { return new Blob([Uint8Array.of(0)], { type: "application/dxf" }); },
    });
    await assert.rejects(library.getDxf(297), /UTF-8 文本 DXF/);
});
