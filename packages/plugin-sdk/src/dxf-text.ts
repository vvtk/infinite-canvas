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
