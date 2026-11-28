import { useId, useState } from "react";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { toast } from "sonner";
import { isSystemModel, updateSystemPreference, useSystemChannelStore } from "@workbench/features/llmroam/system-channel";
import { useCanvasPreferencesStore, type CanvasPreferences } from "@workbench/stores/use-canvas-preferences-store";
import { defaultConfig, resolveModelForCapability, useConfigStore } from "@workbench/stores/use-config-store";
import { SettingsNetworkSwitch } from "./settings-network-controls";

const switches: { key: keyof CanvasPreferences; label: string; description: string }[] = [
    { key: "alwaysShowPanels", label: "始终显示节点面板", description: "未选中节点时也显示节点操作面板。" },
    { key: "showCanvasReferencePicker", label: "画布参考素材选择", description: "在生成面板中显示从画布选择参考素材的入口。" },
    { key: "hideImageBackground", label: "隐藏图片背景", description: "图片节点使用透明背景。" },
    { key: "showAgent", label: "显示 Canvas Agent", description: "显示画布智能助手入口。" },
    { key: "developerMode", label: "开发者模式", description: "在系统渠道设置中标记个人覆盖项和跟随系统的默认值。" },
];

export function ConfigCanvasPreferences() {
    const id = useId();
    const preferences = useCanvasPreferencesStore();
    const config = useConfigStore(state => state.config);
    const updateConfig = useConfigStore(state => state.updateConfig);
    const systemModel = isSystemModel(resolveModelForCapability(config, undefined, "image"));
    const systemCount = useSystemChannelStore(state => state.overrides.canvasImageCount ?? state.snapshot?.data.defaults.canvasImageCount ?? defaultConfig.canvasImageCount);
    const count = systemModel ? systemCount : config.canvasImageCount;
    const [draftCount, setDraftCount] = useState<string>();
    const saveCount = (value: string) => {
        if (systemModel) void updateSystemPreference("canvasImageCount", value).catch(() => toast.error("画布默认生图张数保存失败"));
        else updateConfig("canvasImageCount", value);
    };
    return <div className="settings-network generation-workspace-controls space-y-6">
        {switches.map(({ key, label, description }) => <div key={key} className="flex items-center justify-between gap-6">
            <div><label htmlFor={`${id}-${key}`} className="text-sm font-medium">{label}</label><p className="mt-1 text-xs text-muted-foreground">{description}</p></div>
            <SettingsNetworkSwitch id={`${id}-${key}`} checked={preferences[key]} onCheckedChange={checked => preferences.updateCanvasPreference(key, checked)} />
        </div>)}
        <div className="flex items-center justify-between gap-6">
            <label htmlFor={`${id}-focus`} className="text-sm font-medium">选中自动居中</label>
            <SettingsNetworkSwitch id={`${id}-focus`} checked={config.autoFocusOnSelect} onCheckedChange={checked => updateConfig("autoFocusOnSelect", checked)} />
        </div>
        <div className="max-w-[420px]">
            <label htmlFor={`${id}-count`} className="mb-2 block text-sm font-medium">画布默认生图张数</label>
            <Input id={`${id}-count`} type="number" min={1} max={15} value={draftCount ?? count} onChange={event => {
                const { value, validity } = event.currentTarget;
                setDraftCount(value);
                if (value && validity.valid) saveCount(String(Number(value)));
            }} onBlur={event => {
                setDraftCount(undefined);
                if (draftCount === undefined || (event.currentTarget.value && event.currentTarget.validity.valid)) return;
                const value = Math.floor(Math.abs(Number(event.currentTarget.value))) || Number(defaultConfig.canvasImageCount);
                saveCount(String(Math.max(1, Math.min(15, value))));
            }} />
            <p className="mt-1 text-xs text-muted-foreground">{systemModel ? "新建图片节点使用当前账号的默认张数。" : "新建图片节点使用本机的默认张数。"}</p>
        </div>
    </div>;
}
