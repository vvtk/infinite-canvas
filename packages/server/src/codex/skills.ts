import { createHash } from "node:crypto";
import { open, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { parse } from "yaml";
import type { LocalSkill } from "@infinite-canvas/shared/agent-references";

export type SkillFile = LocalSkill & { file: string; body: string };
const canonical = (file: string) => process.platform === "win32" ? file.toLowerCase() : file;

// Roots come exclusively from server-owned directory bindings. Do not follow a project
// symlink/junction into a different folder or accept a path from a saved message.
export async function discoverSkills(project: string | undefined, home: string | undefined, signal: AbortSignal) {
    const result: SkillFile[] = [];
    const seen = new Set<string>();
    async function visit(folder: string, source: LocalSkill["source"]) {
        signal.throwIfAborted();
        const actual = await realpath(folder).catch(() => undefined);
        if (!actual || canonical(actual) !== canonical(folder)) return;
        const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
        for (const entry of entries) {
            signal.throwIfAborted();
            const file = path.join(folder, entry.name);
            if (entry.isDirectory()) {
                await visit(file, source);
                continue;
            }
            if (!entry.isFile() || entry.name !== "SKILL.md") continue;
            try {
                const handle = await open(file, "r");
                let text: string;
                try {
                    const stat = await handle.stat({ bigint: true });
                    const key = `${stat.dev}:${stat.ino}`;
                    if (!stat.isFile() || seen.has(key) || canonical(await realpath(file)) !== canonical(file)) continue;
                    seen.add(key);
                    text = await handle.readFile({ encoding: "utf8", signal });
                } finally { await handle.close(); }
                const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
                if (!header) continue;
                const { name, description } = parse(header[1], { logLevel: "error" });
                const body = text.slice(header[0].length).trim();
                if (typeof name !== "string" || !name.trim() || /[\\/\r\n]/.test(name) || !body) continue;
                const id = createHash("sha256").update(canonical(file)).digest("hex");
                result.push({ id, file, body, name: name.trim(), description: typeof description === "string" ? description.trim() : "", source });
            } catch { /* One invalid or unreadable skill must not hide the rest. */ }
        }
    }
    for (const [base, source] of [[project, "项目"], [home, "应用"], [homedir(), "个人"]] as const) {
        if (!base) continue;
        for (const dir of source === "应用" ? ["skills"] : [".codex/skills", ".agents/skills"]) {
            await visit(path.resolve(base, dir), source);
        }
    }
    signal.throwIfAborted();
    return result;
}

export function selectedSkills(skills: SkillFile[], ids: string[]) {
    return [...new Set(ids)].map(id => {
        const skill = skills.find(item => item.id === id);
        if (!skill) throw Error("所选技能已不可用，请重新选择。");
        return skill;
    });
}

type NativeSkill = { name: string; path: string; enabled: boolean };
export async function skillInputs(skills: SkillFile[], native: NativeSkill[]) {
    const byPath = new Map<string, NativeSkill>();
    for (const item of native) {
        const file = await realpath(item.path).catch(() => undefined);
        if (file) byPath.set(canonical(file), item);
    }
    return skills.flatMap<unknown>(skill => {
        const match = byPath.get(canonical(skill.file));
        if (!match) return [{ type: "text", text: `本轮使用技能「${skill.name}」：\n${skill.body}` }];
        if (!match.enabled) throw Error("所选技能已在 Codex 中禁用，请重新选择。");
        return [{ type: "text", text: `$${match.name}` }, { type: "skill", name: match.name, path: match.path }];
    });
}
