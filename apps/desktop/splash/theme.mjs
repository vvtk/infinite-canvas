import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { app } from "electron";

export const defaultStartupTheme = Object.freeze({
    mode: "light",
    background: "#ffffff",
    foreground: "#262623",
    muted: "#686760",
    accent: "#262623",
    accentText: "#ffffff",
});

const colorPattern = /^(?:#[\da-f]{3,8}|[a-z]{1,32}|(?:rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color)\([^{}\r\n;]+\))$/i;

function isColor(value) {
    return typeof value === "string" && colorPattern.test(value);
}

export function normalizeStartupTheme(value) {
    if (!value || typeof value !== "object") return null;
    const theme = value;
    if (!["light", "dark"].includes(theme.mode) || !["background", "foreground", "muted", "accent", "accentText"].every((key) => isColor(theme[key]))) return null;
    return {
        mode: theme.mode,
        background: theme.background,
        foreground: theme.foreground,
        muted: theme.muted,
        accent: theme.accent,
        accentText: theme.accentText,
    };
}

function themeFile() {
    return join(app.getPath("userData"), "startup-theme.json");
}

export function readStartupTheme() {
    try {
        return normalizeStartupTheme(JSON.parse(readFileSync(themeFile(), "utf8"))) ?? defaultStartupTheme;
    } catch {
        return defaultStartupTheme;
    }
}

export function saveStartupTheme(value) {
    const theme = normalizeStartupTheme(value);
    if (!theme) return;
    void writeFile(themeFile(), JSON.stringify(theme), "utf8").catch(() => {});
}

export function windowBackgroundColor(theme) {
    return /^#[\da-f]{6,8}$/i.test(theme.background) ? theme.background : theme.mode === "dark" ? "#1d1d1b" : "#ffffff";
}
