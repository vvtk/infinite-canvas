import { useEffect, useState } from "react";
import { loadImagePreview, previewUrlFor } from "@workbench/services/image-storage";
import type { ReferenceImage } from "@workbench/types/image";

export function ReferenceThumbnail({ reference }: { reference: ReferenceImage }) {
    const { storageKey, url, dataUrl, name } = reference;
    const [src, setSrc] = useState<string | null | undefined>(() => storageKey ? previewUrlFor(storageKey) : url || dataUrl);
    useEffect(() => {
        let active = true;
        if (storageKey) {
            void loadImagePreview(storageKey).then(value => { if (active) setSrc(value ?? null); }, () => { if (active) setSrc(null); });
        } else setSrc(url || dataUrl || null);
        return () => { active = false; };
    }, [storageKey, url, dataUrl]);
    if (src === null) return <span className="grid size-full place-items-center text-xs text-muted-foreground">图片暂时无法读取</span>;
    return src ? <img loading="lazy" src={src} alt={name} onError={() => setSrc(null)} className="size-full object-contain" /> : null;
}
