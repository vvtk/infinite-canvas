import { useEffect, useRef, useState } from "react";
import { loadImagePreview, previewUrlFor } from "@workbench/services/image-storage";
import type { ReferenceImage } from "@workbench/types/image";

export function ReferenceThumbnail({ reference }: { reference: ReferenceImage }) {
    const { storageKey, url, dataUrl, name } = reference;
    const placeholder = useRef<HTMLSpanElement>(null);
    const [src, setSrc] = useState<string | null | undefined>(() => storageKey ? previewUrlFor(storageKey) : url || dataUrl || null);
    useEffect(() => {
        const node = placeholder.current;
        if (!node || !storageKey) return;
        let active = true;
        const observer = new IntersectionObserver(entries => {
            if (!entries.some(entry => entry.isIntersecting)) return;
            observer.disconnect();
            void loadImagePreview(storageKey).then(value => { if (active) setSrc(value ?? null); }, () => { if (active) setSrc(null); });
        });
        observer.observe(node);
        return () => { active = false; observer.disconnect(); };
    }, [storageKey]);
    if (src === undefined) return <span ref={placeholder} className="block size-full" />;
    if (src === null) return <span className="grid size-full place-items-center text-xs text-muted-foreground">图片暂时无法读取</span>;
    return <img loading="lazy" src={src} alt={name} onError={() => setSrc(null)} className="size-full object-contain" />;
}
