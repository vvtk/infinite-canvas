// 调用脚本可在首行声明自己的时长上限；沿用画布现有的 4–30 秒范围。
export function readVideoScriptMaxSeconds(source: string): number | undefined {
    const firstLine = source.trimStart().split(/\r?\n/, 1)[0].trimEnd();
    const match = /^\/\/[ \t]+@videoMaxSeconds[ \t]+(\d+)$/.exec(firstLine);
    if (!match) return;
    const max = Number(match[1]);
    return max >= 4 && max <= 30 ? max : undefined;
}

export function limitModelVideoSeconds(seconds: string, source: string): string {
    const max = readVideoScriptMaxSeconds(source);
    if (max === undefined) return seconds;
    return String(Math.max(4, Math.min(max, Math.floor(Number(seconds) || 6))));
}
