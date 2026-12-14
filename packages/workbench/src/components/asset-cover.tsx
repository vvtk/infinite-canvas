import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Image as ImageIcon, Music2, Video } from "lucide-react";
import type { Asset } from "@workbench/stores/use-asset-store";
import { loadVideoPreview } from "@workbench/services/file-storage";
import { loadImagePreview, previewUrlFor, subscribeImagePreviews } from "@workbench/services/image-storage";
import { network } from "@workbench/services/network/runtime";

export function AssetCover({ asset, compact }: { asset: Asset; compact?: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    const [failed, setFailed] = useState<string>();
    const [visible, setVisible] = useState(false);
    const key = asset.kind === "image" || asset.kind === "video" ? asset.data.storageKey : undefined;
    const cached = useSyncExternalStore(subscribeImagePreviews, () => previewUrlFor(key));
    const cover = asset.coverUrl && asset.coverUrl !== failed ? asset.coverUrl : cached;
    useEffect(() => {
        if (!ref.current || visible || cover) return;
        const observer = new IntersectionObserver(entries => {
            if (entries.some(entry => entry.isIntersecting)) setVisible(true);
        });
        observer.observe(ref.current);
        return () => observer.disconnect();
    }, [visible, cover]);
    useEffect(() => {
        if (!visible || !key || cover) return;
        const load = asset.kind === "video" ? loadVideoPreview : loadImagePreview;
        void load(key).catch(error => console.error("[assets] preview", error));
    }, [visible, key, cover, asset.kind]);
    const remote = visible && !key && asset.kind === "video" && asset.data.url ? network.url(asset.data.url) : undefined;
    const Icon = asset.kind === "video" ? Video : asset.kind === "audio" ? Music2 : ImageIcon;
    return <div ref={ref} className={`grid grid-cols-1 grid-rows-1 place-items-center overflow-hidden ${compact ? "size-full" : "aspect-[4/3] w-full"}`}>
        {asset.kind === "text" ? <div className="size-full overflow-hidden whitespace-pre-wrap break-words p-2.5 text-xs leading-snug opacity-80">{asset.data.content}</div>
            : cover && cover !== failed ? <img src={cover} alt={asset.title} onError={() => setFailed(cover)} className="size-full object-cover transition duration-300 group-hover:scale-[1.04]" />
            : remote && remote !== failed ? <video src={remote} muted playsInline preload="metadata" onLoadedMetadata={e => { e.currentTarget.currentTime = Math.min(0.1, e.currentTarget.duration / 2); }} onError={() => setFailed(remote)} className="size-full object-cover" />
            : <Icon aria-hidden className="size-6 opacity-50" />}
    </div>;
}
