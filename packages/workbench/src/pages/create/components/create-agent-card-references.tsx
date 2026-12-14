import { useState } from "react";
import { Images } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Dialog, DialogTrigger } from "@infinite-canvas/plugin-sdk/ui/dialog";
import type { ReferenceImage } from "@workbench/types/image";
import type { CreateAgentImage } from "../create-agent-images";
import { ReferenceOrder } from "./reference-order";
import { ReferencePicker } from "./reference-picker";

type Selection = { references: ReferenceImage[]; onChange: (references: ReferenceImage[]) => void };

export function CreateAgentCardReferences({ references, images, editable, compact, onChange }: Selection & {
    images: CreateAgentImage[];
    editable: boolean;
    compact: boolean;
}) {
    const [open, setOpen] = useState(false);
    return <div className="space-y-2">
        {references.length > 0 && <ReferenceOrder references={references} editable={editable} compact={compact} onChange={onChange} />}
        {editable && <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild><Button type="button" size="sm" variant="ghost"><Images />参考图</Button></DialogTrigger>
            {open && <ReferencePicker images={images} initial={references} confirm={next => { onChange(next); setOpen(false); }} />}
        </Dialog>}
    </div>;
}
