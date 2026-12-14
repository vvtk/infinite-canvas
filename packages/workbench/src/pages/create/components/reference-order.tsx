import { ArrowLeft, ArrowRight, X } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import type { ReferenceImage } from "@workbench/types/image";
import { ReferenceThumbnail } from "./reference-thumbnail";

export function ReferenceOrder({ references, editable = true, compact, strip, onChange }: {
    references: ReferenceImage[];
    editable?: boolean;
    compact?: boolean;
    strip?: boolean;
    onChange: (references: ReferenceImage[]) => void;
}) {
    const move = (index: number, direction: -1 | 1) => {
        const next = [...references];
        const target = index + direction;
        [next[index], next[target]] = [next[target], next[index]];
        onChange(next);
    };
    const remove = (index: number) => onChange(references.filter((_, at) => at !== index));
    return <ol aria-label="参考图顺序" className={`flex items-center gap-2 ${strip ? "min-w-0 overflow-x-auto pb-1" : "flex-wrap"}`}>
        {references.map((reference, index) => <li key={`${reference.id}:${index}`} title={reference.name} className="shrink-0 space-y-1">
            <div className={`relative overflow-hidden rounded-md border bg-muted ${editable ? "h-14 w-[4.5rem]" : compact ? "size-10" : "size-12"}`}>
                <ReferenceThumbnail reference={reference} />
                {editable ? <span className="absolute bottom-0.5 left-0.5 rounded bg-popover px-1 text-[10px] leading-4 text-popover-foreground">{index + 1}</span> : null}
            </div>
            {editable ? <div className="flex items-center justify-center">
                <Button type="button" variant="ghost" size="icon" className="size-6" aria-label={`将第 ${index + 1} 张参考图前移`} disabled={index === 0} onClick={() => move(index, -1)}><ArrowLeft /></Button>
                <Button type="button" variant="ghost" size="icon" className="size-6" aria-label={`将第 ${index + 1} 张参考图后移`} disabled={index === references.length - 1} onClick={() => move(index, 1)}><ArrowRight /></Button>
                <Button type="button" variant="ghost" size="icon" className="size-6" aria-label={`移除第 ${index + 1} 张参考图`} onClick={() => remove(index)}><X /></Button>
            </div> : null}
        </li>)}
    </ol>;
}
