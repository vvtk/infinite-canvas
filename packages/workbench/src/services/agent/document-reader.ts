import type { AgentDocument } from "@infinite-canvas/shared/agent-document";
import { documentBlob, documentTextLimit } from "./documents";

export type Region = { x: number; y: number; width: number; height: number };
export type Selection = { page: number; offset?: number; range?: string; region?: Region };
export type DocumentReader = {
    count: number; sheets?: string[];
    read(input: Selection): Promise<string>;
    render(input: Selection): Promise<HTMLCanvasElement>;
    destroy(): void;
};
const edge = 2048;
function canvas(width: number, height: number) {
    const target = document.createElement("canvas");
    target.width = Math.max(1, Math.floor(width));
    target.height = Math.max(1, Math.floor(height));
    return target;
}
function crop(source: HTMLCanvasElement, region?: Region) {
    if (!region) return source;
    const w = region.width * source.width, h = region.height * source.height;
    const scale = edge / Math.max(w, h);
    const target = canvas(w * scale, h * scale);
    target.getContext("2d")!.drawImage(source, region.x * source.width, region.y * source.height, w, h, 0, 0, target.width, target.height);
    return target;
}
function column(i: number): string {
    return i > 0 ? column(Math.floor((i - 1) / 26)) + String.fromCharCode(65 + (i - 1) % 26) : "";
}
// 只保留当前窗口和一个用于判断能否续读的字符，不拼接整张表。
function tableWindow(offset = 0) {
    let text = "", previousRow = 0;
    return {
        append(row: number, col: number, value: string) {
            const separator = !previousRow ? "" : previousRow === row ? "\t" : "\n";
            previousRow = row;
            const cell = `${separator}${column(col)}${row}: ${value}`;
            if (offset < cell.length) text += cell.slice(offset, offset + documentTextLimit + 1 - text.length);
            offset = Math.max(0, offset - cell.length);
            return text.length > documentTextLimit;
        },
        get text() { return text; },
    };
}
function bounds(range?: string, csv = false) {
    if (!range) return { row: 1, col: 1, endRow: Infinity, endCol: Infinity };
    const match = /^([a-z]+)([1-9]\d*)(?::([a-z]+)([1-9]\d*))?$/.exec(range.trim().toLowerCase());
    if (!match) throw Error("请输入 A1 或 A1:F20 格式的区域。");
    const index = (s: string) => [...s].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 96, 0);
    const col = index(match[1]), row = Number(match[2]), endCol = index(match[3] ?? match[1]), endRow = Number(match[4] ?? match[2]);
    if (endCol < col || endRow < row || !Number.isSafeInteger(endRow) || !Number.isSafeInteger(endCol) || (!csv && (endRow > 1048576 || endCol > 16384))) throw Error("表格区域无效。");
    return { row, col, endRow, endCol };
}
function viewport(range?: string, csv = false) {
    const { row, col, endRow, endCol } = bounds(range, csv);
    // 截图是固定像素视窗，完整单元格内容由 read_document 返回。
    return { row, col, rows: Math.min(endRow - row + 1, Math.ceil(edge / (csv ? 40 : 20))), cols: Math.min(endCol - col + 1, Math.ceil(edge / (csv ? 256 : 64))) };
}
async function spreadsheet(bytes: ArrayBuffer, ext: string, signal: AbortSignal): Promise<DocumentReader> {
    if (ext === "csv") {
        const { default: Papa } = await import("papaparse");
        let text: string;
        try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
        catch { text = new TextDecoder("gb18030").decode(bytes); }
        const result = Papa.parse<string[]>(text, { skipEmptyLines: false });
        if (result.errors.some(e => e.type === "Quotes")) throw Error("CSV 引号不匹配，请检查文件。");
        const data = result.data;
        return { count: 1, sheets: ["CSV"], destroy() {},
            async read({ range, offset }) {
                const { row, col, endRow, endCol } = bounds(range, true), output = tableWindow(offset);
                for (let i = row - 1; i < Math.min(endRow, data.length); i++) {
                    for (let j = col - 1; j < Math.min(endCol, data[i].length); j++) {
                        if (output.append(i + 1, j + 1, data[i][j])) return output.text;
                    }
                }
                return output.text;
            },
            async render({ range, region }) {
                const { row, col, rows, cols } = viewport(range, true);
                const target = canvas(edge, edge), ctx = target.getContext("2d")!;
                ctx.fillStyle = "white"; ctx.fillRect(0, 0, edge, edge);
                ctx.strokeStyle = "#ddd"; ctx.fillStyle = "#222"; ctx.font = "20px sans-serif";
                data.slice(row - 1, row - 1 + rows).forEach((cells, i) => cells.slice(col - 1, col - 1 + cols).forEach((v, j) => {
                    ctx.strokeRect(j * 256, i * 40, 256, 40);
                    ctx.fillText(v, j * 256 + 6, i * 40 + 28, 244);
                }));
                return crop(target, region);
            },
        };
    }
    const { XlsxWorkbook } = await import("@silurus/ooxml/xlsx");
    const book = await XlsxWorkbook.load(bytes, { mode: "main", signal,
        legacyXls: ext === "xls" ? (await import("@silurus/ooxml-legacy-office/xls")).legacyXls : undefined });
    return { count: book.sheetCount, sheets: book.sheetNames, destroy: () => book.destroy(),
        async read({ page, range, offset }) {
            const ws = await book.getWorksheet(page - 1), { row, col, endRow, endCol } = bounds(range);
            if (ws.parseError) throw Error("工作表解析失败。");
            const output = tableWindow(offset);
            for (const r of ws.rows) {
                if (r.index < row || r.index > endRow) continue;
                for (const c of r.cells) {
                    if (c.col < col || c.col > endCol) continue;
                    const value = book.cellText(ws, c) + (c.formula ? ` [公式: ${c.formula}]` : "");
                    if (output.append(c.row, c.col, value)) return output.text;
                }
            }
            return output.text;
        },
        async render({ page, range, region }) {
            const target = canvas(edge, edge);
            await book.renderViewport(target, page - 1, viewport(range), { width: edge, height: edge, dpr: 1, freezeRows: 0, freezeCols: 0 });
            return crop(target, region);
        },
    };
}
async function load(bytes: ArrayBuffer, ext: string, signal: AbortSignal): Promise<DocumentReader> {
    if (ext === "pdf") {
        const pdf = await import("pdfjs-dist");
        pdf.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
        const task = pdf.getDocument({ data: bytes, useWasm: false, useSystemFonts: true, enableXfa: false });
        const abort = () => { void task.destroy(); };
        signal.addEventListener("abort", abort, { once: true });
        const doc = await task.promise.catch(e => { abort(); throw e; }).finally(() => signal.removeEventListener("abort", abort));
        return { count: doc.numPages, destroy: abort,
            async read({ page, offset }) {
                const content = await (await doc.getPage(page)).getTextContent();
                return content.items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("").slice(offset);
            },
            async render({ page, region = { x: 0, y: 0, width: 1, height: 1 } }) {
                const p = await doc.getPage(page), base = p.getViewport({ scale: 1 });
                const scale = edge / Math.max(base.width * region.width, base.height * region.height);
                const view = p.getViewport({ scale, offsetX: -region.x * base.width * scale, offsetY: -region.y * base.height * scale });
                const target = canvas(view.width * region.width, view.height * region.height);
                await p.render({ canvas: target, viewport: view, annotationMode: pdf.AnnotationMode.DISABLE }).promise;
                return target;
            },
        };
    }
    if (ext === "docx" || ext === "doc") {
        const { DocxDocument } = await import("@silurus/ooxml/docx");
        const doc = await DocxDocument.load(bytes, { mode: "main", signal,
            legacyDoc: ext === "doc" ? (await import("@silurus/ooxml-legacy-office/doc")).legacyDoc : undefined });
        await doc.waitUntilLayoutComplete().catch(e => { doc.destroy(); throw e; });
        return { count: doc.pageCount, destroy: () => doc.destroy(),
            async read({ page, offset }) {
                const runs = await doc.collectPageRuns(page - 1);
                return runs.map((run, i) => (i && run.y !== runs[i - 1].y ? "\n" : "") + run.text).join("").slice(offset);
            },
            async render({ page, region }) {
                const { widthPt, heightPt } = doc.pageSize(page - 1), target = canvas(1, 1);
                await doc.renderPage(target, page - 1, { dpr: 1, width: Math.floor(edge * widthPt / Math.max(widthPt, heightPt)) });
                return crop(target, region);
            },
        };
    }
    if (ext === "pptx" || ext === "ppt") {
        const { PptxPresentation } = await import("@silurus/ooxml/pptx");
        const slides = await PptxPresentation.load(bytes, { mode: "main", signal,
            legacyPpt: ext === "ppt" ? (await import("@silurus/ooxml-legacy-office/ppt")).legacyPpt : undefined });
        await slides.waitUntilLayoutComplete().catch(e => { slides.destroy(); throw e; });
        return { count: slides.slideCount, destroy: () => slides.destroy(),
            async read({ page, offset }) { return (await slides.collectSlideRuns(page - 1)).map(r => r.text).join("\n").slice(offset); },
            async render({ page, region }) {
                const target = canvas(1, 1), width = Math.floor(edge * slides.slideWidth / Math.max(slides.slideWidth, slides.slideHeight));
                await slides.renderSlide(target, page - 1, { width, dpr: 1, skipMediaControls: true });
                return crop(target, region);
            },
        };
    }
    return spreadsheet(bytes, ext, signal);
}
export async function openDocument(doc: AgentDocument, signal: AbortSignal) {
    const blob = await documentBlob(doc);
    signal.throwIfAborted();
    try {
        const reader = await load(await blob.arrayBuffer(), doc.name.split(".").pop()!.toLowerCase(), signal);
        if (signal.aborted || !reader.count) {
            reader.destroy();
            throw Error("没有可读取的页面");
        }
        return reader;
    } catch (error) {
        signal.throwIfAborted();
        if (error instanceof Error && error.message.startsWith("CSV 引号")) throw error;
        if (/password|encrypted/i.test(String(error))) throw Error("文件已加密，请先解密再添加。");
        if (/limit|budget/i.test(String(error))) throw Error("内容超出解析器的安全限制，请拆分文件。");
        throw Error("文档解析失败，请检查文件是否损坏、格式不符或包含不支持的内容。原件仍可下载。");
    }
}
