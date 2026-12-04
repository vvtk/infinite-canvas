import { modelCapabilityLabels } from "@workbench/constant/labels";
import { useMemo } from "react";
import { ModelPickerControl } from "@infinite-canvas/plugin-sdk/ui/model-picker";
import { ModelIcon } from "@workbench/components/model-icon";
import type { ModelCapability } from "@infinite-canvas/shared/models";
import { accountChannelPrefix, findGroupModel, modelOptionLabel, modelOptionName, selectableModelsByCapability, type AiConfig } from "@workbench/stores/use-config-store";

type ModelPickerProps = {
    id?: string;
    disabled?: boolean;
    value?: string;
    onChange: (model: string) => void;
    capability?: ModelCapability;
    className?: string;
    fullWidth?: boolean;
    placeholder?: string;
} & (
    | { config: AiConfig; catalog?: never; onMissingConfig?: () => void }
    | { catalog: readonly string[]; config?: never; onMissingConfig?: never }
);

export function ModelPicker({ id, config, catalog, value, onChange, capability, className, fullWidth = false, placeholder, onMissingConfig, disabled }: ModelPickerProps) {
    const options = useMemo(() => catalog ? ["", ...catalog] : Array.from(new Set([
        ...(config.channelMode === "local" && !capability ? [value] : []), ...selectableModelsByCapability(config, capability),
    ].filter((model): model is string => Boolean(model)))), [capability, catalog, config, value]);
    const current = value || "";
    const selected = current && options.includes(current) ? current : "";
    return <ModelPickerControl id={id} className={className} fullWidth={fullWidth} disabled={disabled} value={current} onChange={onChange}
        options={options} label={(model) => optionLabel(model, Boolean(catalog))} description={(model) => modelProviderLabel(config, model)}
        icon={(model) => <ModelIcon model={model} />} placeholder={placeholder || undefined}
        unavailableLabel={current && catalog ? `${current}（当前不可用）` : undefined}
        emptyLabel={config ? emptyModelLabel(config, capability) : undefined}
        triggerTitle={selected && config ? modelOptionLabel(config, selected) : catalog && current ? current : undefined}
        onMissingConfig={config?.channelMode === "local" ? onMissingConfig : undefined} />;
}

function optionLabel(model: string, systemCatalog: boolean) {
    return model ? systemCatalog ? model : modelOptionName(model) : "不选择模型";
}

function emptyModelLabel(config: AiConfig, capability?: ModelCapability) {
    const label = capability ? modelCapabilityLabels[capability] : "";
    if (capability && config.models.length) return `请先在渠道里为${label}指定模型`;
    return config.models.length ? `暂无匹配的${label}模型` : "请先到配置里添加渠道和模型";
}

function modelProviderLabel(config: AiConfig | undefined, model: string) {
    const found = config && findGroupModel(config, model);
    if (!found) return "";
    if (found.channel.id.startsWith(accountChannelPrefix)) return "系统配置";
    return `${found.channel.name}-${found.group.name}`;
}
