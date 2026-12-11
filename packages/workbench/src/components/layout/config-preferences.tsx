import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { Button } from "@infinite-canvas/plugin-sdk/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@infinite-canvas/plugin-sdk/ui/select";
import { Textarea } from "@infinite-canvas/plugin-sdk/ui/textarea";
import { useId, useState } from "react";
import { ModelPicker } from "@workbench/components/model-picker";
import { generationOptionCatalog, normalizeGenerationOptions, type GenerationOptionCategory, type GenerationOption, type GenerationOptions } from "@workbench/lib/generation-options";
import { defaultConfig, useConfigStore, type AiConfig } from "@workbench/stores/use-config-store";
import { DefaultModelFields, PreferenceChip } from "./generation-preference-controls";
import styles from "./app-config-modal.module.css";

export type PreferenceField = "imageModel" | "layerSplitModel" | "videoModel" | "textModel" | "audioModel" | "quality" | "vquality" | "audioVoice" | "audioFormat" | "audioSpeed" | "size" | "canvasImageCount" | "nodeRegenerateBehavior" | "audioInstructions" | "systemPrompt";
export type GenerationPreferencesValue = Pick<AiConfig, PreferenceField> & { generationOptions?: Partial<GenerationOptions> };

export function ConfigPreferences() {
    const config = useConfigStore(state => state.config);
    const updateConfig = useConfigStore(state => state.updateConfig);
    return <GenerationPreferences value={config} onChange={updateConfig}
        onOptionsChange={(category, next) => updateConfig("generationOptions", { ...config.generationOptions, [category]: next })}
        renderModel={({ id, key, capability }) => <ModelPicker id={id} config={config} value={config[key]} onChange={model => updateConfig(key, model)} capability={capability} fullWidth />} />;
}

export function GenerationPreferences({ value: config, onChange: updateConfig, onOptionsChange: updateOptions, renderModel, onResetOptions, overriddenOptions }: {
    value: GenerationPreferencesValue;
    onChange: <K extends PreferenceField>(key: K, value: AiConfig[K]) => void;
    onOptionsChange: (category: GenerationOptionCategory, next: GenerationOption[]) => void;
    renderModel: React.ComponentProps<typeof DefaultModelFields>["renderPicker"];
    onResetOptions?: (category: GenerationOptionCategory) => void;
    overriddenOptions?: Partial<GenerationOptions>;
}) {
    const sectionId = useId();
    const [draftCanvasImageCount, setDraftCanvasImageCount] = useState<string>();
    const options = normalizeGenerationOptions(config.generationOptions);
    const toggleOption = (category: GenerationOptionCategory, value: string) => {
        const current = options[category];
        const target = current.find((option) => option.value === value);
        if (!target) return;
        if (target.enabled && current.filter((option) => option.enabled).length <= 1) return;
        updateOptions(category, current.map((option) => option.value === value ? { ...option, enabled: !option.enabled } : option));
    };
    const addOption = (category: GenerationOptionCategory, value: string, label: string) => {
        const raw = value.trim();
        if (!raw) return false;
        const numeric = category === "imageCount" ? Number(raw) : null;
        if (numeric !== null && (!/^\d+$/.test(raw) || numeric < 1)) return false;
        if (category === "audioSpeed" && !(Number(raw) >= 0.25 && Number(raw) <= 4)) return false;
        const text = numeric === null ? raw : String(numeric);
        const current = options[category];
        const existing = current.find((option) => option.value === text);
        if (existing) {
            // 同名值再次新增时允许更新中文名称，便于把英文值映射成中文显示。
            const nextLabel = label.trim() || existing.label;
            if (!existing.enabled || nextLabel !== existing.label) updateOptions(category, current.map((option) => option.value === text ? { ...option, enabled: true, label: nextLabel } : option));
        } else updateOptions(category, [...current, { value: text, label: label.trim() || (category === "imageCount" ? `${text} 张` : text), enabled: true }]);
        return true;
    };
    return <>
        <div className="mb-10">
            <DefaultModelFields renderPicker={renderModel} />
        </div>
        <section aria-labelledby={`${sectionId}-options`} className="mb-8">
            <h3 id={`${sectionId}-options`} className="mb-1 text-sm font-semibold">生成可选项</h3>
            <p className="mb-4 text-sm leading-[22px] text-(--channel-tertiary)">决定创作页和画布参数弹窗里出现哪些选项；具体使用哪一个仍在参数弹窗里选择。点击标签即可添加或移除，至少保留一个。</p>
            <div className={`${styles.channels} grid gap-x-8 gap-y-6 md:grid-cols-2`}>
                {(Object.keys(generationOptionCatalog) as GenerationOptionCategory[]).map((category) => <OptionCategoryEditor
                    key={category}
                    label={generationOptionCatalog[category].label}
                    options={options[category]}
                    namePlaceholder={category === "quality" ? "中文名（如 超高）" : "名称（可选）"}
                    valuePlaceholder={optionValuePlaceholder(category)}
                    onToggle={(value) => toggleOption(category, value)}
                    onAdd={(value, label) => addOption(category, value, label)}
                    onRestore={() => updateOptions(category, options[category].map((option) => ({ ...option, enabled: true })))}
                    onReset={onResetOptions && overriddenOptions?.[category] ? () => onResetOptions(category) : undefined}
                />)}
            </div>
        </section>
        <section className="mb-6 grid gap-4 md:grid-cols-2">
            {([["quality", "默认图片质量"], ["vquality", "默认视频分辨率"], ["audioVoice", "默认音色"], ["audioFormat", "默认音频格式"], ["audioSpeed", "默认语速"]] as const).map(([key, label]) => {
                const category = key === "vquality" ? "videoResolution" : key;
                const choices = options[category].filter(option => option.enabled);
                return <div key={key} className="grid gap-2 text-sm">
                    <label htmlFor={`${sectionId}-${key}`}>{label}</label>
                    <Select value={config[key]} onValueChange={value => updateConfig(key, value)}>
                        <SelectTrigger id={`${sectionId}-${key}`}><SelectValue /></SelectTrigger>
                        <SelectContent>
                            {config[key] && !choices.some(option => option.value === config[key]) && <SelectItem value={config[key]}>{config[key]}</SelectItem>}
                            {choices.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
                        </SelectContent>
                    </Select>
                </div>;
            })}
            <label className="grid gap-2 text-sm" htmlFor={`${sectionId}-size`}>默认图片尺寸或比例<Input id={`${sectionId}-size`} value={config.size} placeholder="1:1 / 1024x1024" onChange={event => updateConfig("size", event.target.value)} /></label>
            <div className="grid content-start gap-2 text-sm">
                <label htmlFor={`${sectionId}-canvas-image-count`}>画布默认生图张数</label>
                <Input id={`${sectionId}-canvas-image-count`} type="number" min={1} max={15} value={draftCanvasImageCount ?? config.canvasImageCount}
                    onChange={event => {
                        const { value, validity } = event.currentTarget;
                        setDraftCanvasImageCount(value);
                        if (value && validity.valid) updateConfig("canvasImageCount", String(Number(value)));
                    }}
                    onBlur={event => {
                        const { value, validity } = event.currentTarget;
                        setDraftCanvasImageCount(undefined);
                        if (draftCanvasImageCount === undefined || (value && validity.valid)) return;
                        const count = Math.floor(Math.abs(Number(value))) || Number(defaultConfig.canvasImageCount);
                        updateConfig("canvasImageCount", String(Math.max(1, Math.min(15, count))));
                    }} />
            </div>
        </section>
        <section aria-labelledby={`${sectionId}-regenerate-label`} className="generation-workspace-controls mb-6 space-y-2">
            <label id={`${sectionId}-regenerate-label`} htmlFor={`${sectionId}-regenerate`} className="block text-sm font-medium">已有图片、文本、视频、音频再次生成</label>
            <Select value={config.nodeRegenerateBehavior ?? "new-node"} onValueChange={value => { if (value === "new-node" || value === "overwrite" || value === "append") updateConfig("nodeRegenerateBehavior", value); }}>
                <SelectTrigger id={`${sectionId}-regenerate`} aria-describedby={`${sectionId}-regenerate-help`}><SelectValue /></SelectTrigger>
                <SelectContent>
                    <SelectItem value="new-node">新建节点，保留原内容</SelectItem>
                    <SelectItem value="overwrite">覆盖当前节点内容</SelectItem>
                    <SelectItem value="append">在当前节点追加内容</SelectItem>
                </SelectContent>
            </Select>
            <p id={`${sectionId}-regenerate-help`} className="text-xs leading-5 text-muted-foreground">对已有内容的节点点击生成时应用此设置。逐图重试只重新生成所选图片。</p>
        </section>
        <div className="generation-workspace-controls mb-6">
            <label htmlFor={`${sectionId}-audio-instructions`} className="mb-2 block text-sm">音频指令</label>
            <Textarea id={`${sectionId}-audio-instructions`} rows={2} value={config.audioInstructions} onChange={event => updateConfig("audioInstructions", event.target.value)} />
        </div>
        <div className="generation-workspace-controls">
            <label htmlFor={`${sectionId}-system-prompt`} className="mb-2 block w-fit text-sm leading-[22px]">系统提示词</label>
            <Textarea id={`${sectionId}-system-prompt`} rows={4} className="min-h-0" value={config.systemPrompt} placeholder="例如：你是一位擅长电影感写实摄影的视觉导演。" onChange={(event) => updateConfig("systemPrompt", event.target.value)} />
        </div>
    </>;
}

function optionValuePlaceholder(category: GenerationOptionCategory) {
    return ({
        quality: "英文值（如 xhigh）",
        imageScale: "值（如 6k）",
        imageRatio: "值（如 5:4）",
        imageCount: "数字（如 8）",
        videoResolution: "值（如 1440）",
        videoRatio: "值（如 5:4）",
        audioVoice: "值（如 luna）",
        audioFormat: "值（如 m4a）",
        audioSpeed: "值（如 2）",
    } as Record<GenerationOptionCategory, string>)[category];
}

function OptionCategoryEditor({ label, options, namePlaceholder, valuePlaceholder, onToggle, onAdd, onRestore, onReset }: {
    label: string;
    options: { value: string; label: string; enabled: boolean }[];
    namePlaceholder: string;
    valuePlaceholder: string;
    onToggle: (value: string) => void;
    onAdd: (value: string, label: string) => boolean;
    onRestore: () => void;
    onReset?: () => void;
}) {
    const [adding, setAdding] = useState(false);
    const [name, setName] = useState("");
    const [value, setValue] = useState("");
    const enabled = options.filter((option) => option.enabled).length;
    const submit = () => {
        if (!value.trim() || !onAdd(value, name)) return;
        setAdding(false);
        setName("");
        setValue("");
    };
    return <div className="min-w-0" role="group" aria-label={label}>
        <div className="mb-2 flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-sm font-medium">{label}<span className="ml-1.5 text-xs font-normal text-(--channel-tertiary)">{enabled}/{options.length}</span></span>
            <div className="flex shrink-0 items-center gap-1">
                <Button type="button" variant="ghost" size="xs" onClick={() => setAdding((current) => !current)}>{adding ? "取消" : "新增"}</Button>
                <Button type="button" variant="ghost" size="xs" disabled={enabled === options.length} onClick={onRestore}>恢复全部</Button>
                {onReset && <Button type="button" variant="ghost" size="xs" onClick={onReset}>恢复系统默认</Button>}
            </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
            {options.map((option) => <PreferenceChip
                key={option.value}
                selected={option.enabled}
                disabled={option.enabled && enabled <= 1}
                title={option.enabled ? enabled <= 1 ? "至少保留一个可选项" : "点击移除" : "点击添加"}
                onClick={() => onToggle(option.value)}
            >{option.label}</PreferenceChip>)}
        </div>
        {adding ? <div className="mt-2 flex flex-wrap items-center gap-1.5" onKeyDown={event => { if (event.key === "Enter" && event.target instanceof HTMLInputElement) { event.preventDefault(); submit(); } }}>
            <Input className="h-8 w-32" aria-label={`${label}选项名称`} placeholder={namePlaceholder} value={name} onChange={(event) => setName(event.target.value)} />
            <Input className="h-8 w-32" aria-label={`${label}选项值`} placeholder={valuePlaceholder} value={value} onChange={(event) => setValue(event.target.value)} />
            <Button type="button" size="xs" disabled={!value.trim()} onClick={submit}>添加</Button>
        </div> : null}
    </div>;
}
