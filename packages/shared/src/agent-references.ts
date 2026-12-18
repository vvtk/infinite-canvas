// Only these portable identifiers may travel with a draft or a saved user message.
export type AgentReference = { kind: "tool" | "skill" | "public"; id: string; label: string };
const token = /\[([^\[\]\r\n]+)\]\((tool|skill|public):([\w.-]+)\)/g;
export function referenceText({ label, kind, id }: AgentReference) {
    return `[${label.replace(/[\[\]\r\n]/g, " ")}](${kind}:${id})`;
}
export function referencesIn(text: string) {
    return Array.from(text.matchAll(token), match => ({
        raw: match[0], index: match.index!, label: match[1], kind: match[2] as AgentReference["kind"], id: match[3],
    }));
}
export const displayReferences = (text: string) => text.replace(token, "[$1]");

export type LocalSkill = { id: string; name: string; description: string; source: "个人" | "项目" | "应用" };
