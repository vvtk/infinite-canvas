import { useEffect, useId, useRef, type ComponentProps, type ReactNode } from "react";
import { Check } from "lucide-react";
import { cn } from "@infinite-canvas/plugin-sdk/ui/utils";
import { useConfigStore } from "@workbench/stores/use-config-store";

const defaultModelFields = [
    { capability: "image", key: "imageModel", label: "默认生图模型" },
    { capability: "image", key: "layerSplitModel", label: "拆分模型" },
    { capability: "video", key: "videoModel", label: "默认视频模型" },
    { capability: "text", key: "textModel", label: "默认文本模型" },
    { capability: "audio", key: "audioModel", label: "默认音频模型" },
] as const;

type DefaultModelField = typeof defaultModelFields[number] & { id: string };

export function DefaultModelFields({ renderPicker, renderStatus, renderAction }: {
    renderPicker: (field: DefaultModelField) => ReactNode;
    renderStatus?: (field: DefaultModelField) => ReactNode;
    renderAction?: (field: DefaultModelField) => ReactNode;
}) {
    const id = useId();
    const section = useRef<HTMLElement>(null);
    const focusField = useConfigStore(state => state.isConfigOpen ? state.configSelection.preferenceField : undefined);
    useEffect(() => {
        if (!focusField) return;
        const field = section.current?.querySelector<HTMLElement>(`[data-generation-model="${focusField}"]`);
        field?.scrollIntoView({ block: "center" }); field?.querySelector<HTMLElement>("button,input")?.focus({ preventScroll: true });
    }, [focusField]);
    return <section ref={section} aria-labelledby={id}>
        <h3 id={id} className="mb-2 text-sm font-semibold">默认模型</h3>
        <div className="grid gap-x-4 gap-y-10 md:grid-cols-2">
            {defaultModelFields.map(model => {
                const field = { ...model, id: `${id}-${model.key}` };
                return <div key={field.key} className="min-w-0" data-generation-model={field.key}>
                    <label htmlFor={field.id} className="mb-2 block w-fit text-sm leading-[22px]">{field.label}{renderStatus?.(field)}</label>
                    {renderPicker(field)}
                    {field.key === "layerSplitModel" && <p className="mt-2 text-xs text-muted-foreground">默认优先 Nano Banana 3；仅用于图层拆分，不影响普通生图。</p>}
                    {renderAction?.(field)}
                </div>;
            })}
        </div>
    </section>;
}

export function PreferenceChip({ selected, children, ...props }: ComponentProps<"button"> & { selected: boolean }) {
    return <button
        type="button"
        aria-pressed={selected}
        className={cn(
            "inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs transition disabled:cursor-not-allowed disabled:opacity-60",
            selected ? "border-foreground/25 bg-muted text-foreground" : "border-dashed text-muted-foreground hover:border-foreground/30 hover:text-foreground",
        )}
        {...props}
    >
        {selected && <Check className="size-3" aria-hidden="true" />}
        {children}
    </button>;
}
