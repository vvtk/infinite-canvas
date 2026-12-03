import type { PluginSettings } from "@infinite-canvas/plugin-sdk";

export const overview: PluginSettings = {
    id: "ponytail:overview",
    title: "Ponytail",
    Content: () => <div className="space-y-4 text-sm leading-6">
        <p className="m-0">Ponytail 是给 Codex 使用的开发规范，默认采用最小改动完成完整需求。</p>
        <p className="m-0">安装这个插件后，仍需在 Codex 中导入对应的 <code>SKILL.md</code> 才会启用技能规则。Infinite Canvas 不会自动修改 Codex 的技能目录。</p>
        <div>
            <p className="m-0 font-medium">使用方式</p>
            <pre className="mt-2 overflow-x-auto rounded-md border border-current/10 p-3 text-xs"><code>$ponytail</code></pre>
        </div>
        <p className="m-0 text-muted-foreground">详情页中的使用说明保留了 Ponytail 的核心约定，可作为安装后的快速参考。</p>
    </div>,
};
