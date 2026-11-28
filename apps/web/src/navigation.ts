import { FileText, Images, LibraryBig, Maximize2, MessageSquare } from "lucide-react";
import { CANVAS_CLOUD_ENABLED } from "./constant/runtime-config";

export const navigationTools = [
    {
        slug: "canvas",
        label: "画布",
        icon: Maximize2,
    },
    {
        slug: "create",
        label: "创作",
        icon: MessageSquare,
    },
    {
        slug: "assets",
        label: "资产",
        icon: Images,
    },
    {
        slug: "prompts",
        label: "素材",
        icon: FileText,
    },
] as const;

export function siteNavigationTools(publicLibraryNavigationVisible = false) {
    return CANVAS_CLOUD_ENABLED && publicLibraryNavigationVisible
        ? [...navigationTools, { slug: "library", label: "公共库", icon: LibraryBig }]
        : navigationTools;
}
