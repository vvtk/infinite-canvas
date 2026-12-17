import { localRequest } from "./local";
import { toast } from "sonner";

type FolderAction = "ensure" | "change" | "relocate" | "open" | "import" | "inspect" | "parent" | "fallback" | "runtime" | "detach";
export const projectDirectories = {
    async request(action: FolderAction, id?: string, selected?: string) {
        const data = await localRequest("folder", { action, id, selected });
        return data.json() as Promise<{ id?: string; path?: string; project?: boolean }>;
    },
    async open(action: FolderAction, id?: string, selected?: string) {
        try {
            if (!selected && ["import", "relocate", "change"].includes(action)) {
                selected = await window.canvasDesktop?.selectFolder();
                if (!selected) return;
            }
            const result = await this.request(action, id, selected);
            if (result.id) {
                const url = `/projects/${result.id}`;
                if (location.pathname === url) location.reload();
                else location.assign(url);
            }
            if (action === "change") toast.success("已切换项目目录，原目录已保留");
        } catch (error) { toast.error((error as Error).message); }
    },
};
