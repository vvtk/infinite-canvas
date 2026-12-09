import { accountChannelPrefix, decodeGroupModel, type ModelOption } from "@infinite-canvas/shared/models";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Input } from "./input";
import { ModelIcon } from "./model-icon";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { cn } from "./utils";

/** 拆分模型能力提供的完整标签，列表可单独展示并搜索来源。 */
export function modelOptionDisplay({ value, label }: ModelOption) {
    const target = decodeGroupModel(value);
    if (!target) return { name: label, description: "" };
    const prefix = `${target.model}（`;
    const provider = label.startsWith(prefix) && label.endsWith("）") ? label.slice(prefix.length, -1) : "";
    return {
        name: target.model,
        description: target.groupId.startsWith(accountChannelPrefix) ? "系统配置" : provider.replace(" / ", "-"),
    };
}

const modelIcon = (model: string) => <ModelIcon model={model} />;

type ModelPickerControlProps = {
    id?: string;
    disabled?: boolean;
    value?: string;
    onChange: (value: string) => void;
    options: readonly string[];
    label: (value: string) => string;
    description?: (value: string) => string;
    icon?: (value: string) => ReactNode;
    className?: string;
    fullWidth?: boolean;
    placeholder?: string;
    unavailableLabel?: string;
    emptyLabel?: string;
    triggerTitle?: string;
    onMissingConfig?: () => void;
};

export function ModelPickerControl({ id, disabled, value: current = "", onChange, options, label, description, icon = modelIcon, className, fullWidth = false, placeholder = "选择模型", unavailableLabel = "请先选择模型", emptyLabel = "暂无可用模型", triggerTitle, onMissingConfig }: ModelPickerControlProps) {
    const pickerId = useId();
    const triggerRef = useRef<HTMLButtonElement>(null);
    const searchInput = useRef<HTMLInputElement>(null);
    const list = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [side, setSide] = useState<"top" | "bottom">("bottom");
    const [align, setAlign] = useState<"start" | "end">("start");
    const [search, setSearch] = useState("");
    const [activeIndex, setActiveIndex] = useState(0);
    const keyword = search.trim().toLowerCase();
    const visibleOptions = keyword ? options.filter((model) => `${label(model)} ${description?.(model) ?? ""}`.toLowerCase().includes(keyword)) : options;
    const selected = current && options.includes(current) ? current : "";
    const displayName = selected ? label(selected) : current ? unavailableLabel : placeholder;

    useEffect(() => {
        const closeOtherPicker = (event: Event) => {
            if ((event as CustomEvent<string>).detail !== pickerId) setOpen(false);
        };
        window.addEventListener("model-picker-open", closeOtherPicker);
        return () => window.removeEventListener("model-picker-open", closeOtherPicker);
    }, [pickerId]);

    const choose = (model: string) => {
        onChange(model);
        setOpen(false);
    };
    const moveActive = (delta: number) => {
        if (!visibleOptions.length) return;
        const next = Math.min(Math.max(activeIndex + delta, 0), visibleOptions.length - 1);
        setActiveIndex(next);
        (list.current?.children[next] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
    };

    return (
        <Popover
            open={open}
            onOpenChange={(nextOpen) => {
                if (nextOpen && !options.length && onMissingConfig) {
                    onMissingConfig();
                    return;
                }
                if (nextOpen) {
                    window.dispatchEvent(new CustomEvent("model-picker-open", { detail: pickerId }));
                    setSearch("");
                    setActiveIndex(Math.max(options.indexOf(current), 0));
                    const rect = triggerRef.current?.getBoundingClientRect();
                    if (rect) {
                        // 打开时确定方向，之后筛选不再触发翻转。
                        const spaceBelow = window.innerHeight - rect.bottom;
                        const width = Math.max(320, rect.width);
                        setSide(spaceBelow >= 360 || spaceBelow >= rect.top ? "bottom" : "top");
                        setAlign(rect.left + width > window.innerWidth - 12 && rect.right - width >= 12 ? "end" : "start");
                    }
                }
                setOpen(nextOpen);
            }}
        >
            <PopoverTrigger asChild>
                <button
                    id={id}
                    ref={triggerRef}
                    disabled={disabled}
                    type="button"
                    className={cn(
                        "flex h-8 max-w-full items-center justify-between gap-2 rounded-md border border-input bg-transparent px-2.5 text-sm font-normal transition-colors outline-none select-none disabled:opacity-50 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 data-[state=open]:border-ring data-[state=open]:ring-2 data-[state=open]:ring-ring/20 dark:bg-input/30 dark:hover:bg-input/50 [&_svg]:shrink-0",
                        fullWidth ? "w-full min-w-0" : "w-fit min-w-[9rem]",
                        className,
                    )}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    title={triggerTitle ?? placeholder}
                >
                    {icon(selected)}
                    <span className="min-w-0 flex-1 truncate text-left">{displayName}</span>
                    <ChevronDownIcon className="pointer-events-none size-4 text-muted-foreground" />
                </button>
            </PopoverTrigger>
            <PopoverContent
                container={triggerRef.current?.closest<HTMLElement>('[role="dialog"]')}
                data-canvas-no-zoom
                className="z-[1200] max-w-[calc(100vw-24px)] overflow-hidden rounded-md border bg-popover p-0 shadow-md"
                style={{ width: "max(20rem, var(--radix-popover-trigger-width))" }}
                align={align}
                side={side}
                sideOffset={6}
                avoidCollisions={false}
                onOpenAutoFocus={(event) => {
                    event.preventDefault();
                    searchInput.current?.focus();
                }}
                onPointerDown={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
            >
                <div className="border-b border-border/60 p-1.5">
                    <Input
                        ref={searchInput}
                        value={search}
                        onChange={(event) => {
                            setSearch(event.target.value);
                            setActiveIndex(0);
                            if (list.current) list.current.scrollTop = 0;
                        }}
                        onKeyDown={(event) => {
                            if (event.key === "ArrowDown") {
                                event.preventDefault();
                                moveActive(1);
                            } else if (event.key === "ArrowUp") {
                                event.preventDefault();
                                moveActive(-1);
                            } else if (event.key === "Enter" && visibleOptions[activeIndex] !== undefined) {
                                event.preventDefault();
                                choose(visibleOptions[activeIndex]);
                            }
                        }}
                        aria-label="搜索模型或渠道"
                        placeholder="搜索模型或渠道"
                        className="h-8 border-0 bg-transparent px-2 shadow-none focus-visible:ring-0 dark:bg-transparent"
                    />
                </div>
                <div ref={list} role="listbox" aria-label="模型列表" className="thin-scrollbar max-h-[min(18rem,calc(var(--radix-popover-content-available-height)_-_3rem))] overflow-y-auto overscroll-contain p-1">
                    {visibleOptions.map((model, index) => (
                        <button
                            key={model}
                            type="button"
                            role="option"
                            aria-selected={model === current}
                            className={cn("flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-sm outline-none", index === activeIndex ? "bg-accent text-accent-foreground" : "hover:bg-accent hover:text-accent-foreground")}
                            onMouseEnter={() => setActiveIndex(index)}
                            onClick={() => choose(model)}
                        >
                            {model ? icon(model) : <span className="size-4 shrink-0" aria-hidden="true" />}
                            <span className="min-w-0 flex-1">
                                <span className="block truncate">{label(model)}</span>
                                {description?.(model) ? <span className="block truncate text-xs text-muted-foreground">{description?.(model)}</span> : null}
                            </span>
                            {model === current ? <CheckIcon className="size-4 shrink-0" /> : null}
                        </button>
                    ))}
                    {visibleOptions.length ? null : <div className="px-2 py-3 text-sm text-muted-foreground">{options.length ? "没有匹配的模型" : emptyLabel}</div>}
                </div>
            </PopoverContent>
        </Popover>
    );
}
