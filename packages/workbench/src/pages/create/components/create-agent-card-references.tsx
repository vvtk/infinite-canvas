import { useState } from "react";
import { Images, Plus } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogTrigger } from "@infinite-canvas/plugin-sdk/ui/dialog";
import type { ReferenceImage } from "@workbench/types/image";
import type { CreateAgentImage } from "../create-agent-images";
import { ReferenceOrder } from "./reference-order";
import { ReferencePicker } from "./reference-picker";

type Selection = { references: ReferenceImage[]; onChange: (references: ReferenceImage[]) => void };

export function CreateAgentCardReferences({ references, images, editable, compact, frames, maxImages, onPreview, onChange }: Selection & {
    images: CreateAgentImage[];
    editable: boolean;
    compact: boolean;
    frames: boolean;
    maxImages?: number;
    onPreview: (reference: ReferenceImage, references: ReferenceImage[]) => void;
}) {
    const [open, setOpen] = useState(false);
    return <div className="flex flex-wrap items-start gap-2">
        {references.length > 0 && <ReferenceOrder references={references} editable={editable} compact={compact} frames={frames} onPreview={onPreview} onChange={onChange} />}
        {maxImages !== undefined && <span className="self-center text-xs text-muted-foreground">参考图 {references.length}/{maxImages}</span>}
        {editable && <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                <Button type="button" size="sm" variant="ghost" aria-label="参考图" className={references.length ? "h-20 w-28 flex-col gap-1 rounded-lg border border-dashed text-muted-foreground" : undefined}>
                    {references.length ? <><Plus />添加</> : <><Images />参考图</>}
                </Button>
            </DialogTrigger>
            {open && <ReferencePicker images={images} initial={references} frames={frames} maxImages={maxImages} confirm={next => { onChange(next); setOpen(false); }} />}
        </Dialog>}
    </div>;
}
