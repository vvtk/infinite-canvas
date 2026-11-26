export type VideoEditRecipe = {
    kind: "trim" | "merge";
    ids: string[];
    range?: { start: number; end: number };
};

export function readRecipe(value: unknown): VideoEditRecipe | undefined {
    if (!value || typeof value !== "object") return;
    const recipe = value as VideoEditRecipe;
    if ((recipe.kind !== "trim" && recipe.kind !== "merge") || !Array.isArray(recipe.ids) || !recipe.ids.every(id => typeof id === "string") || new Set(recipe.ids).size !== recipe.ids.length) return;
    const range = recipe.range;
    if (range && (!Number.isFinite(range.start) || !Number.isFinite(range.end) || range.start < 0 || range.end <= range.start)) return;
    return recipe;
}

export function videoSources<T extends { type: string; metadata?: { content?: string; storageKey?: string } }>(nodes: readonly T[]): T[] {
    return nodes.filter(node => node.type === "video" && Boolean(node.metadata?.content || node.metadata?.storageKey));
}
