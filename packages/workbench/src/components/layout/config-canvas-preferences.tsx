import { useId } from "react";
import { Input } from "@infinite-canvas/plugin-sdk/ui/input";
import { useCanvasPreferencesStore, type CanvasPreferences } from "@workbench/stores/use-canvas-preferences-store";
import { useConfigStore } from "@workbench/stores/use-config-store";
import { SettingsNetworkSwitch } from "./settings-network-controls";

const switches: { key: keyof CanvasPreferences; label: string; description: string }[] = [
    { key: "alwaysShowPanels", label: "始终显示节点面板", description: "未选中节点时也显示节点操作面板。" },
    { key: "showCanvasReferencePicker", label: "画布参考素材选择", description: "在生成面板中显示从画布选择参考素材的入口。" },
    { key: "matchNodePanelWidth", label: "面板匹配节点宽度", description: "节点面板宽度跟随节点。" },
    { key: "hideImageBackground", label: "隐藏图片背景", description: "图片节点使用透明背景。" },
    { key: "showAgent", label: "显示 Canvas Agent", description: "显示画布智能助手入口。" },
    { key: "developerMode", label: "开发者模式", description: "在系统渠道设置中标记个人覆盖项和跟随系统的默认值。" },
];

export function ConfigCanvasPreferences() {
    const id = useId();
    const preferences = useCanvasPreferencesStore();
    const config = useConfigStore(state => state.config);
    const updateConfig = useConfigStore(state => state.updateConfig);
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
            <Input id={`${id}-count`} type="number" min={1} max={15} value={config.canvasImageCount} onChange={event => updateConfig("canvasImageCount", event.target.value)} onBlur={event => updateConfig("canvasImageCount", String(Math.max(1, Math.min(15, Math.floor(Math.abs(Number(event.target.value)) || 3)))))} />
            <p className="mt-1 text-xs text-muted-foreground">新建画布图片节点时使用。</p>
        </div>
    </div>;
}
