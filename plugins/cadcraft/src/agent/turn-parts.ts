import type { CadToolTrace } from "./tool-trace";

export type CadTurnPart = { kind: "text"; text: string } | { kind: "tool"; call: CadToolTrace };

export function createCadTurnParts() {
    const parts: CadTurnPart[] = [];
    const toolIndexes = new Map<number, number>();
    let streamed = "";

    return {
        onText(text: string) {
            // The host sends cumulative text, even after a tool call starts a new segment.
            const delta = text.slice(streamed.length);
            if (!delta) return;
            streamed = text;
            const tail = parts.at(-1);
            if (tail?.kind === "text") parts[parts.length - 1] = { kind: "text", text: tail.text + delta };
            else parts.push({ kind: "text", text: delta });
        },
        onTool(call: CadToolTrace) {
            const index = toolIndexes.get(call.id);
            const part = { kind: "tool", call } as const;
            if (index !== undefined) parts[index] = part;
            else {
                toolIndexes.set(call.id, parts.length);
                parts.push(part);
            }
        },
        finish(summary: string, modelText: string) {
            const reply = modelText.trim();
            const alreadyShown = reply && streamed.trimEnd().endsWith(reply) && (summary === reply || summary.startsWith(`${reply}\n`));
            const text = alreadyShown ? summary.slice(reply.length).trimStart() : summary;
            if (text) parts.push({ kind: "text", text });
        },
        snapshot(unfinished?: "stopped" | "failed"): CadTurnPart[] {
            return parts.map(part => unfinished && part.kind === "tool" && part.call.status === "running"
                ? { kind: "tool", call: { ...part.call, status: unfinished } } : part);
        },
    };
}
