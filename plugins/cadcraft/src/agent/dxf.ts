import DxfParser from "dxf-parser";

export type DxfHunk = { line: number; before: string; after: string };
export type LayerRename = { from: string; to: string };

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
export const encodeDxf = (text: string) => new TextEncoder().encode(text).buffer;

export function readDxfText(bytes: ArrayBuffer): string | null {
    try {
        const text = decoder.decode(bytes);
        // Binary DXF includes NUL in its signature. Legacy encodings remain available for inspection.
        return text.includes("\0") ? null : text;
    } catch {
        return null;
    }
}

export const dxfLines = (text: string) => text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];

export function splitDxfLine(line: string) {
    const ending = line.match(/(?:\r\n|\r|\n)$/)?.[0] ?? "";
    return { text: line.slice(0, line.length - ending.length), ending };
}

export function patchDxf(text: string, hunks: DxfHunk[]) {
    const lines = dxfLines(text);
    const result: string[] = [];
    let offset = 0;
    for (const { line, before, after } of [...hunks].sort((a, b) => a.line - b.line)) {
        const start = line - 1;
        const end = start + dxfLines(before).length;
        const singleLine = !/[\r\n]/.test(before) && !/[\r\n]/.test(after);
        const original = singleLine ? splitDxfLine(lines[start] ?? "") : { text: lines.slice(start, end).join(""), ending: "" };
        if (!before || start < offset || end > lines.length || original.text !== before) {
            throw new Error(`第 ${line} 行补丁重叠或原文不匹配，请重新读取原始 DXF。`);
        }
        if (!singleLine && after && end < lines.length && !/[\r\n]$/.test(after)) {
            throw new Error(`第 ${line} 行替换文本缺少末尾换行。`);
        }
        result.push(lines.slice(offset, start).join(""), after + original.ending);
        offset = end;
    }
    return result.join("") + lines.slice(offset).join("");
}

export function parseDxf(text: string) {
    if (text.includes("\0")) throw new Error("文本 DXF 含有无效的 NUL 字符。");
    const clean = text.replace(/^\uFEFF/, "");
    const lines = clean.split(/\r\n|\r|\n/);
    if (lines.at(-1) === "") lines.pop();
    if (lines.length % 2 || lines.at(-2)?.trim() !== "0" || lines.at(-1)?.trim() !== "EOF") {
        throw new Error("DXF 缺少完整的组码、值或 EOF 记录。");
    }
    let section = false;
    let hasSection = false;
    for (let index = 0; index < lines.length - 2; index += 2) {
        const code = lines[index].trim();
        const value = lines[index + 1].trim();
        if (!/^\d+$/.test(code)) throw new Error(`第 ${index + 1} 行的 DXF 组码无效。`);
        if (code === "0" && value === "SECTION" && !section && lines[index + 2]?.trim() === "2") {
            section = hasSection = true;
        } else if (code === "0" && value === "ENDSEC" && section) {
            section = false;
        } else if ((!section && code !== "999") || (code === "0" && ["SECTION", "ENDSEC", "EOF"].includes(value))) {
            throw new Error(`第 ${index + 1} 行的 DXF 段落边界无效。`);
        }
    }
    if (section || !hasSection) throw new Error("DXF 段落缺失或未结束。");
    const doc = new DxfParser().parseSync(lines.join("\n"));
    if (!doc) throw new Error("无法解析候选 DXF。");
    return doc;
}

export function verifyLayerRename(original: string, candidate: string, { from, to }: LayerRename) {
    const before = dxfLines(original);
    const after = dxfLines(candidate);
    let record = "";
    let renamed = false;
    if (before.length !== after.length || from.toUpperCase() === to.toUpperCase()) {
        throw new Error("图层更名改变了预期之外的 DXF 记录或名称没有变化。");
    }
    for (let index = 0; index < before.length; index += 2) {
        const code = before[index].replace(/^\uFEFF/, "").trim();
        const value = (before[index + 1] ?? "").trim();
        if (code === "0") record = value;
        const layer = code === "2" && record === "LAYER";
        if (layer && value.toUpperCase() === to.toUpperCase()) throw new Error(`原图已包含图层 ${to}。`);
        const allowed = (layer || code === "8") && value.toUpperCase() === from.toUpperCase();
        if (allowed && after[index + 1]?.trim() !== to) throw new Error(`第 ${index + 2} 行仍未更新图层名称或引用。`);
        if (before[index] !== after[index] || (!allowed && before[index + 1] !== after[index + 1])) {
            throw new Error(`第 ${index + 1} 行包含图层更名以外的变化。`);
        }
        if (layer && allowed) renamed = true;
    }
    if (!renamed) throw new Error(`原图未找到图层 ${from}。`);
}
