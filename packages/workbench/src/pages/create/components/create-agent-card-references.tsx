import { ArrowLeft, ArrowRight, Images, X } from "lucide-react";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@infinite-canvas/plugin-sdk/ui/popover";
import { ImageThumbnail } from "@workbench/components/image-thumbnail";
import type { ReferenceImage } from "@workbench/types/image";
import { referenceSource, type CreateAgentImage } from "../create-agent-images";

const groups = [["upload", "会话上传"], ["assistant", "助手发送"], ["result", "生成结果"]] as const;

function ReferenceThumbnail({ reference }: { reference: ReferenceImage }) {
    return reference.storageKey ? <ImageThumbnail storageKey={reference.storageKey} alt={reference.name} className="size-full" />
        : <img src={reference.url || reference.dataUrl} alt={reference.name} className="size-full object-cover" />;
}

export function CreateAgentCardReferences({ references, images, editable, compact, onChange }: {
    references: ReferenceImage[];
    images: CreateAgentImage[];
    editable: boolean;
    compact: boolean;
    onChange: (references: ReferenceImage[]) => void;
}) {
    const move = (index: number, direction: -1 | 1) => {
        const next = [...references];
        const target = index + direction;
        [next[index], next[target]] = [next[target], next[index]];
        onChange(next);
    };
    const remove = (index: number) => onChange(references.filter((_, at) => at !== index));
    return <div className="space-y-2">
        {references.length ? <ol aria-label="参考图顺序" className="flex flex-wrap items-center gap-2">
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
        </ol> : null}
        {editable ? <Popover>
            <PopoverTrigger asChild>
                <Button type="button" size="sm" variant="ghost" className="font-normal"><Images />参考图</Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-72 max-w-[calc(100vw-1.5rem)] bg-popover p-2 text-popover-foreground">
                {images.length ? <div className="max-h-72 space-y-3 overflow-y-auto p-1">
                    {groups.map(([source, label]) => {
                        const items = images.filter((image) => image.source === source);
                        if (!items.length) return null;
                        return <div key={source} className="space-y-1">
                            <p className="px-1 text-xs text-muted-foreground">{label}</p>
                            <div className="grid grid-cols-2 gap-1">
                                {items.map(({ reference, batch }) => {
                                    const index = references.findIndex((item) => item.id === reference.id || referenceSource(item) === referenceSource(reference));
                                    const label = batch ? `${batch} · ${reference.name}` : reference.name;
                                    return <Button key={reference.id} type="button" variant={index >= 0 ? "secondary" : "ghost"} className="h-auto min-w-0 justify-start gap-2 px-1.5 py-1" title={label} aria-label={label} aria-pressed={index >= 0}
                                        onClick={() => index >= 0 ? remove(index) : onChange([...references, reference])}>
                                        <span className="size-8 shrink-0 overflow-hidden rounded bg-muted"><ReferenceThumbnail reference={reference} /></span>
                                        <span className="truncate text-xs font-normal">{reference.name}</span>
                                    </Button>;
                                })}
                            </div>
                        </div>;
                    })}
                </div> : <p className="p-2 text-sm text-muted-foreground">当前会话还没有图片。</p>}
            </PopoverContent>
        </Popover> : null}
    </div>;
}
