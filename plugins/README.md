# 工作台插件

每个目录对应一个工作台插件。创建自己的插件从 [最小模板](./template/) 复制。插件身份由目录约定和代码中的名称说明决定，所有贡献统一在 `src/plugin.ts` 登记，具体实现按能力放入对应目录。详见 [插件开发文档](../apps/docs/content/docs/development/plugin-development.mdx)。

| 插件 | 用途 |
| --- | --- |
| [api-stats](./api-stats/) | 模型调用统计与调用详情 |
| [cadcraft](./cadcraft/GUIDE.md) | CAD 图纸查看、编辑与导出 |
| [video-edit](./video-edit/GUIDE.md) | 视频编辑、时间线与导出 |
| [themes](./themes/) | 工作台与画布主题、侧栏布局、自定义配色与导航入口 |
| [multi-format-renderer](./multi-format-renderer/) | 多格式渲染器：HTML、Markdown、SVG 编辑与预览 |
| [panorama](./panorama/) | 3D 全景图节点 |
| [director-desk](./director-desk/GUIDE.md) | 三维摆位、机位取景、环绕镜头布局与分镜回传 |
| [sketchup-viewer](./sketchup-viewer/GUIDE.md) | 打开 SketchUp 模型、取景和剖切，将截图作为效果图参考 |
| [webdav-sync](./webdav-sync/GUIDE.md) | WebDAV 连接与工作区数据同步 |

开发单个工作台插件可运行其目录的 `pnpm dev`。在仓库根目录运行 `pnpm build:node-plugins` 可以一起构建多格式渲染器、全景、SketchUp 查看器、CAD 和视频编辑插件。

本目录由主仓库维护。[源码仓库](https://gitee.com/vvtk/llmroam_canvas_plugin) 仅保存插件快照，构建依赖主仓库的工作区 SDK。提交插件改动并提升版本后，在主仓库执行 `pnpm plugins:publish` 或 `pnpm plugins:publish video-edit`。命令会同步全部源码并将正式安装包发布至[分发仓库](https://gitee.com/vvtk/llmroam_canvas_plugin_storage)。仅同步源码时使用 `pnpm plugins:sync`。

在本地预览导演台和 WebDAV 同步，运行 `pnpm --filter canvas-plugin-director-desk --filter canvas-plugin-webdav-sync run build`，刷新开发工作台，再到「设置 → 插件」分别启用。
