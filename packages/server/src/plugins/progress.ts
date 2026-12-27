import type { InstallReporter } from "@infinite-canvas/shared/install-progress";

export function installReporter(id?: string): InstallReporter | undefined {
    if (!id) return;
    return step => {
        if (process.connected) process.send?.({ type: "install-progress", id, step });
    };
}
