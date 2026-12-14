import type { MemorySource } from "@infinite-canvas/shared/creative-project";
import type { CreateAgentThread } from "@workbench/services/create/agent-logs";
import { sessionIdOf, type CreateLog } from "@workbench/services/create/logs";
import { readGenerationRecords } from "@workbench/services/generation-records";
import { storage } from "@workbench/services/storage/runtime";
import { useCanvasStore } from "@workbench/stores/canvas/use-canvas-store";
import { agentHistoryReady, useAgentChatStore } from "@workbench/stores/use-agent-chat-store";
import { ownerOf, projectStorage, projectWrite, useCreativeProjects } from "@workbench/stores/use-creative-project-store";
import { sourcePath } from "./memory";

type PluginHistory = { threads: { id: string; updatedAt: number; turns: { prompt: string; result?: { summary: string } }[] }[] };
export type Conversation = { sessionId: string; title: string; source: string; updatedAt: number; to: string };
type Entry = Conversation & { text: string[] };

export async function nodeConversations(id: string) {
    const rows: Entry[] = [];
    for (const board of useCanvasStore.getState().projects) {
        if (ownerOf(`canvas:${board.id}`)?.id !== id) continue;
        for (const node of board.nodes) {
            const cad = node.type === "cadcraft:drawing";
            if (!cad && node.type !== "sketchup-viewer:model") continue;
            const db = storage.pluginData(cad ? "cadcraft" : "sketchup-viewer");
            const key = `${cad ? "" : "sketchup-"}agent-history:${JSON.stringify([board.id, node.id])}`;
            const history = await db.getItem<PluginHistory>(key);
            const agent = cad ? "CAD Agent" : "SketchUp Agent";
            for (const thread of history?.threads ?? []) {
                if (!thread.turns.length) continue;
                rows.push({ sessionId: "", title: thread.turns[0].prompt, updatedAt: thread.updatedAt, source: `${agent} · ${board.title}`,
                    to: sourcePath({ agent, canvasId: board.id, nodeId: node.id, threadId: thread.id }),
                    text: thread.turns.flatMap(turn => [turn.prompt, turn.result?.summary ?? ""]) });
            }
        }
    }
    return rows;
}

// 索引仅保存会话定位，不复制聊天正文。每次检索按当前归属重建，移动后旧索引不能授权读取。
export async function searchProjectHistory(id: string, source: MemorySource, keyword: string, signal: AbortSignal) {
    const terms = [...new Set(keyword.toLowerCase().split(/[\s，,、]+/).filter(Boolean))];
    if (!terms.length) return [];
    await agentHistoryReady;
    const members = useCreativeProjects.getState().members;
    const check = () => {
        signal.throwIfAborted();
        const state = useCreativeProjects.getState();
        if (members !== state.members || !state.projects.find(p => p.id === id)?.searchHistory) throw new Error("项目已变更，请重新检索");
    };
    check();
    const entries = await nodeConversations(id);
    const boards = new Map(useCanvasStore.getState().projects.filter(c => ownerOf(`canvas:${c.id}`)?.id === id).map(c => [c.id, c.title]));
    for (const t of useAgentChatStore.getState().threads) {
        if (!boards.has(t.projectId)) continue;
        entries.push({ sessionId: "", source: `画布助手 · ${boards.get(t.projectId)}`, title: t.title, updatedAt: Date.parse(t.updatedAt),
            to: sourcePath({ agent: "画布助手", canvasId: t.projectId, threadId: t.id }),
            text: t.items.flatMap(item => item.role === "user" || item.role === "assistant" ? [item.text] : []) });
    }
    const sessions = new Map<string, Entry>();
    for (const [key, membership] of Object.entries(members)) {
        if (!key.startsWith("session:") || membership?.creativeProjectId !== id) continue;
        check();
        const sessionId = key.slice("session:".length);
        const thread = await storage.agentRecords.getItem<CreateAgentThread>(sessionId);
        sessions.set(sessionId, { sessionId, title: thread?.title ?? "", source: "创作", updatedAt: thread?.updatedAt ?? 0,
            to: sourcePath({ agent: "创作", sessionId }),
            text: thread?.items.flatMap(item => item.role === "user" || item.role === "assistant" ? [item.text] : []) ?? [] });
    }
    if (sessions.size) {
        for (const kind of ["image", "video", "audio"] as const) {
            check();
            for (const row of await readGenerationRecords<CreateLog>(kind, signal)) {
                const session = sessions.get(sessionIdOf(row));
                if (!session) continue;
                session.title ||= row.title;
                session.updatedAt = Math.max(session.updatedAt, row.createdAt);
                session.text.push(row.prompt);
            }
        }
        for (const session of sessions.values()) if (session.text.length) entries.push(session);
    }
    const index = await projectWrite(async () => {
        check();
        const collection = projectStorage().projectConversationIndex;
        const locations = entries.map(({ to, updatedAt }) => ({ to, updatedAt }));
        const saved = await collection.getItem<{ locations: typeof locations }>(id);
        if (saved && JSON.stringify(saved.locations) === JSON.stringify(locations)) return saved;
        return collection.setItem(id, { creativeProjectId: id, locations });
    });
    check();
    const byPath = new Map(entries.map(row => [row.to, row]));
    const score = (line: string) => terms.filter(term => line.toLowerCase().includes(term)).length;
    const sensitive = /密码|密钥|令牌|口令|验证码|私钥|password|api[_ -]?key|authorization|bearer\s|secret|token\s*[:=]|sk-[\w-]+/i;
    return index.locations.flatMap(({ to, updatedAt }) => {
        const row = byPath.get(to);
        if (!row || to === sourcePath(source)) return [];
        const lines = row.text.filter(text => text && !sensitive.test(text)).flatMap(text => text.split(/\n|(?<=[。！？])/)).filter(Boolean);
        const best = lines.map(text => ({ text, score: score(text) })).sort((a, b) => b.score - a.score)[0];
        if (!best?.score) return [];
        return [{ ...best, to, updatedAt, source: row.source, title: sensitive.test(row.title) ? "对话" : row.title }];
    }).sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
}
