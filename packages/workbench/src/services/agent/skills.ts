import type { AgentRun } from "@workbench/stores/use-agent-runs";
import type { AgentReference, LocalSkill } from "@infinite-canvas/shared/agent-references";
import { fetchLibraryItem, queryPath, type LibraryList } from "../cloud/admin";
import { assertCloudSession, cloudRequest, cloudSessionKey, getCloudWeb } from "../cloud/runtime";
import { storage } from "../storage/runtime";
import { localRequest } from "./local";
import { codexOptions, useAgentEngine } from "@workbench/stores/use-agent-engine";

export type SkillChoice = AgentReference & { source: string; detail: string };
function skillScope(projectId?: string, groupId?: string) {
    return { projectId: projectId || undefined, groupId: groupId ?? codexOptions(useAgentEngine.getState()).binding.groupId };
}
export async function localSkills(projectId: string | undefined, groupId: string | undefined, signal: AbortSignal): Promise<SkillChoice[]> {
    if (storage.kind !== "server") return [];
    const response = await localRequest("skills/list", skillScope(projectId, groupId), signal);
    const skills: LocalSkill[] = await response.json();
    return skills.map(({ id, name, description, source }) => ({
        id, detail: description, source, kind: "skill",
        label: /^[a-z0-9]+(-[a-z0-9]+)+$/.test(name)
            ? name.split("-").map(word => word === "ai" ? "AI" : word[0].toUpperCase() + word.slice(1)).join(" ") : name,
    }));
}
export async function publicSkills(signal: AbortSignal, publish: (items: SkillChoice[]) => void) {
    if (!getCloudWeb()) return;
    const session = cloudSessionKey();
    const result = new Map<string, SkillChoice>();
    for (let page = 1; ; page++) {
        const path = queryPath("/library/skills", { page, pageSize: 20 });
        const { items, total } = await cloudRequest<LibraryList>(path, undefined, "GET", signal);
        assertCloudSession(session);
        signal.throwIfAborted();
        const before = result.size;
        for (const { id, data } of items) {
            result.set(id, { id, kind: "public", label: data.title || data.name || id, detail: data.description, source: "公共" });
        }
        publish([...result.values()]);
        if (result.size >= total || before === result.size) break;
    }
}

export async function resolveSkills(refs: AgentReference[], projectId: string | undefined, groupId: string | undefined, run: AgentRun) {
    const { signal } = run.controller;
    const ids = [...new Set(refs.filter(r => r.kind === "skill").map(r => r.id))];
    const publicIds = [...new Set(refs.filter(r => r.kind === "public").map(r => r.id))];
    const session = cloudSessionKey();
    const parts: string[] = [];
    const native = groupId !== undefined;
    if (ids.length) {
        const scope = skillScope(projectId, groupId);
        const list = await localSkills(projectId, scope.groupId, signal);
        const names = ids.map(id => {
            const skill = list.find(item => item.id === id);
            if (!skill) throw Error("技能已移除");
            return `「${skill.label}」(${skill.source})`;
        });
        signal.throwIfAborted();
        const notice = native ? "将交给当前 Codex 使用；无法原生识别时，会把技能正文发送给当前模型。" : "技能正文将发送给当前模型，仅作为本轮上下文，不会自动运行本地脚本。";
        if (await run.permission !== "full") {
            const { requestApproval } = await import("./runtime");
            if (!await requestApproval({ id: run.key, source: native ? "Codex" : "系统 Agent" }, {
                id: crypto.randomUUID(), workbench: true, title: "使用本地技能", directory: names.join("、"), detail: notice,
            }, signal)) return;
        }
        signal.throwIfAborted();
        if (!native) {
            const response = await localRequest("skills/read", { ...scope, ids }, signal);
            const skills: { name: string; body: string }[] = await response.json();
            for (const skill of skills) parts.push(`本轮使用技能「${skill.name}」：\n${skill.body}`);
        }
    }
    for (const id of publicIds) {
        const { data } = await fetchLibraryItem("skills", id, signal);
        assertCloudSession(session);
        if (!data.instructions?.trim()) throw Error("公共技能已不可用");
        parts.push(`本轮使用技能「${data.title || data.name}」：\n${data.instructions}`);
    }
    return { parts, skillIds: native ? ids : undefined };
}
