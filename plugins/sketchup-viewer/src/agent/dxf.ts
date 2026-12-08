import DxfParser from "dxf-parser";

export type DxfReadOptions = { start?: number; end?: number; match?: string };

export type DecodedDxf = { text: string; encoding: "UTF-8" | "GB18030" };
export type DxfTextResult = DecodedDxf | { error: string };

export function decodeDxfText(bytes: ArrayBuffer): DxfTextResult {
    const data = new Uint8Array(bytes);
    if (!data.length) return { error: "DXF 文件为空。" };
    if (data.includes(0)) return { error: "DXF 文件包含 NUL 字节，疑似二进制文件。" };
    try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        return text.trim() ? { text, encoding: "UTF-8" } : { error: "DXF 文件为空。" };
    } catch {
        try {
            const text = new TextDecoder("gb18030", { fatal: true }).decode(bytes);
            return text.trim() && !text.includes("\0") ? { text, encoding: "GB18030" } : { error: "DXF 文件为空。" };
        } catch {
            return { error: "DXF 文件不是有效的 UTF-8 或 GB18030 文本。" };
        }
    }
}

export function readDxfText(bytes: ArrayBuffer): DecodedDxf | null {
    const result = decodeDxfText(bytes);
    return "text" in result ? result : null;
}

export const dxfLines = (text: string) => text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];

export function parseDxf(text: string) {
    if (text.includes("\0")) throw new Error("文本 DXF 含有无效的 NUL 字符。");
    const clean = text.replace(/^\uFEFF/, "");
    const lines = clean.split(/\r\n|\r|\n/);
    if (lines.at(-1) === "") lines.pop();
    if (lines.length % 2) throw new Error(`第 ${lines.length} 行缺少 DXF 组码对应的值。`);
    if (lines.at(-2)?.trim() !== "0" || lines.at(-1)?.trim() !== "EOF") throw new Error("DXF 缺少 EOF 结束记录。遗失或截断的文件无法生成摘要。");
    let section = false;
    let hasSection = false;
    let polyline = false;
    for (let index = 0; index < lines.length - 2; index += 2) {
        const code = lines[index].trim();
        const value = lines[index + 1].trim();
        if (!/^\d+$/.test(code)) throw new Error(`第 ${index + 1} 行的 DXF 组码无效。`);
        if (code === "0") {
            if (polyline && value !== "VERTEX" && value !== "SEQEND") throw new Error(`第 ${index + 1} 行前的 DXF 多段线缺少 SEQEND。`);
            if (value === "POLYLINE" && section) polyline = true;
            if (value === "SEQEND") polyline = false;
        }
        if (code === "0" && value === "SECTION" && !section && lines[index + 2]?.trim() === "2") {
            section = hasSection = true;
        } else if (code === "0" && value === "ENDSEC" && section) {
            section = false;
        } else if ((!section && code !== "999") || (code === "0" && ["SECTION", "ENDSEC", "EOF"].includes(value))) {
            throw new Error(`第 ${index + 1} 行的 DXF 段落边界无效。`);
        }
    }
    if (section || !hasSection) throw new Error("DXF 段落缺失或未结束。");
    const document = new DxfParser().parseSync(lines.join("\n"));
    if (!document) throw new Error("无法解析 DXF。");
    return document;
}

export function summarizeDxf(text: string) {
    const document = parseDxf(text) as { entities?: Array<{ type?: string; layer?: string }>; tables?: { layer?: { layers?: Record<string, unknown> } } };
    const entities = document.entities ?? [];
    const layers = new Set<string>();
    const types = new Map<string, number>();
    for (const entity of entities) {
        if (entity.layer) layers.add(entity.layer);
        const type = entity.type ?? "UNKNOWN";
        types.set(type, (types.get(type) ?? 0) + 1);
    }
    const tableLayers = Object.keys(document.tables?.layer?.layers ?? {});
    return {
        lineCount: dxfLines(text).length,
        entityCount: entities.length,
        layers: [...new Set([...tableLayers, ...layers])].sort(),
        entityTypes: Object.fromEntries([...types.entries()].sort(([a], [b]) => a.localeCompare(b))),
    };
}

export function readDxf(text: string, options: DxfReadOptions = {}) {
    const lines = dxfLines(text);
    if (options.match !== undefined) {
        return lines.flatMap((line, index) => line.includes(options.match!) ? [{ line: index + 1, text: line.replace(/\r?\n$/, "") }] : []);
    }
    if (options.start === undefined && options.end === undefined) return undefined;
    const start = options.start ?? options.end;
    const end = options.end ?? options.start;
    if (!start || !end || start < 1 || end < start || end > lines.length) {
        throw new Error(`请指定 1 至 ${lines.length} 行以内的起止行，或单独提供搜索文字。`);
    }
    return lines.slice(start - 1, end).map((line, index) => ({ line: start + index, text: line.replace(/\r?\n$/, "") }));
}
