import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Puzzle, RefreshCw } from "lucide-react";
import { getPluginErrorMessage, isNewerPluginVersion, selectPluginVersion, type PluginIndex } from "@infinite-canvas/shared/plugins";
import { APP_VERSION } from "@workbench/constant/env";
import { installPlugin, setPluginEnabled } from "@workbench/lib/plugins/manager";
import { plugins as adapter } from "@workbench/services/plugins/runtime";
import { usePluginStore } from "@workbench/stores/use-plugin-store";

/** 当前下载源发布的插件列表；更换下载源后由调用方换 key 重新加载。 */
export function PluginMarket() {
    const installed = usePluginStore((state) => state.plugins);
    const states = usePluginStore((state) => state.states);
    const [index, setIndex] = useState<PluginIndex>();
    const [busy, setBusy] = useState<string>();
    const [error, setError] = useState<string>();
    const [revision, setRevision] = useState(0);
    const [loading, setLoading] = useState(true);
    useEffect(() => {
        let active = true;
        adapter.index().then(value => {
            if (active) setIndex(value);
        }, reason => {
            if (active) setError(getPluginErrorMessage(reason));
        }).finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [revision]);
    const localEntries = useMemo(() => installed
        .filter((record) => record.local && !index?.plugins.some((entry) => entry.name === record.package.name))
        .map((record) => ({
            name: record.package.name,
            title: record.package.infiniteCanvas.name,
            description: record.package.description,
            author: record.package.author,
            icon: undefined,
            latest: record.package.version,
            localRecord: record,
        })), [index, installed]);
    const entries = useMemo(() => [
        ...(index?.plugins.map((entry) => ({ ...entry, latest: selectPluginVersion(entry, "latest", APP_VERSION) })) ?? []),
        ...localEntries,
    ], [index, localEntries]);
    const install = async (entry: (typeof entries)[number]) => {
        setBusy(entry.name);
        setError(undefined);
        try {
            if ("localRecord" in entry) {
                await setPluginEnabled(entry.localRecord, true);
                toast.success("本地插件已启用");
            } else {
                await installPlugin({ name: entry.name, version: entry.latest! });
                toast.success(installed.some(item => item.package.name === entry.name) ? "插件已更新" : "插件已安装");
            }
        } catch (reason) { setError(getPluginErrorMessage(reason)); }
        finally { setBusy(undefined); }
    };
    return <div className="space-y-3">
        <div className="flex justify-end">
            <Button variant="ghost" size="sm" disabled={loading || Boolean(busy)} onClick={() => {
                setError(undefined);
                setLoading(true);
                setRevision(value => value + 1);
            }}><RefreshCw className={loading ? "size-4 animate-spin" : "size-4"} />刷新目录</Button>
        </div>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        {!index && !error && !localEntries.length ? <p className="py-6 text-center text-sm opacity-60">正在加载…</p> : null}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,320px),1fr))] gap-4">
            {entries.map((entry) => {
                const latest = entry.latest;
                const record = installed.find((item) => item.package.name === entry.name);
                const current = record?.package.version;
                const local = "localRecord" in entry;
                const upToDate = current && !record?.local && latest && !isNewerPluginVersion(latest, current);
                const enabled = record && states[record.package.infiniteCanvas.id]?.status === "active";
                return <article key={entry.name} className="flex min-w-0 flex-col gap-3 rounded-xl border border-current/10 p-5">
                    <div className="flex items-center gap-3">
                        <span className="grid size-11 shrink-0 place-items-center rounded-lg border border-current/10 bg-current/5">
                            {entry.icon ? <img referrerPolicy="no-referrer" src={entry.icon} alt="" className="size-6" /> : <Puzzle className="size-6 opacity-60" />}
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate font-medium">{entry.title}</span>
                            <span className="truncate text-xs opacity-50">{[latest, entry.author].filter(Boolean).join(" · ")}</span>
                        </span>
                    </div>
                    <p className="m-0 line-clamp-2 min-h-10 text-sm leading-5 opacity-60">{entry.description}</p>
                    <div className="flex justify-end">
                        {latest
                            ? <Button size="sm" variant={current ? "outline" : "default"} disabled={loading || Boolean(busy) || (local ? Boolean(enabled) : Boolean(upToDate))} onClick={() => void install(entry)}>{busy === entry.name ? "正在安装…" : local ? enabled ? "已启用" : "启用" : upToDate ? "已安装" : current && !record?.local ? "更新" : "安装"}</Button>
                            : <span className="text-xs opacity-50">暂不支持当前版本</span>}
                    </div>
                </article>;
            })}
        </div>
    </div>;
}
