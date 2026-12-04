import { modelOptionName } from "@infinite-canvas/shared/models";
import { Cpu } from "lucide-react";
import { cn } from "./utils";

export function ModelIcon({ model, className }: { model: string; className?: string }) {
    const icon = resolveModelIcon(modelOptionName(model));
    if (!icon) return <Cpu aria-hidden="true" className={cn("size-4 shrink-0 opacity-70", className)} />;
    return <img src={icon} alt="" className={cn("size-4 shrink-0 object-contain", isMonochromeModelIcon(icon) && "dark:invert", className)} />;
}

/**
 * 按模型名称识别品牌图标，未识别时由展示组件使用通用图标。
 */
function resolveModelIcon(model: string) {
    const name = model.toLowerCase();
    if (name.includes("claude") || name.includes("anthropic")) return "/icons/claude.svg";
    if (name.includes("gemini") || name.includes("google") || name.includes("lyria") || /nano[-_ ]?banana/.test(name)) return "/icons/gemini.svg";
    if (name.includes("gpt") || name.includes("openai")) return "/icons/openai.svg";
    if (name.includes("grok")) return "/icons/grok.svg";
    if (name.includes("suno")) return "/icons/suno.svg";
    if (name.includes("deepseek")) return "/icons/deepseek.svg";
    if (name.includes("glm")) return "/icons/glm.svg";
    return "";
}

/** 只有 currentColor 的单色图标在暗色下反色；带品牌色的图标保持原色。 */
const MONOCHROME_ICONS = new Set(["/icons/openai.svg", "/icons/grok.svg", "/icons/suno.svg"]);

function isMonochromeModelIcon(icon: string) {
    return MONOCHROME_ICONS.has(icon);
}
