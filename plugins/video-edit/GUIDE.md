# 视频编辑

安装并启用插件后，从画布扩展节点菜单创建「视频编辑」。节点是 1200×220 的宽条时间线：可从左侧素材库导入或选择画布素材，拖动片段排序，分割、裁剪、静音、添加文字与 SRT 字幕，并在全屏编辑器预览。

导出支持导入画布或下载 MP4，分辨率可选原始尺寸、720p、1080p。编辑数据保存在节点的 `videoEditTimeline` 元数据与附件中，刷新项目后仍可继续编辑。

- 裁剪：选择上游视频，拖动双滑块或输入起止秒数，循环预览所选区间。
- 合并：添加上游视频并上下调整顺序；至少需要两段。输出尺寸取首段的显示尺寸，其他片段等比缩放并补边，统一为 30 fps。有音轨的合并会为无声片段补静音。
- 创建视频：在浏览器中使用单线程 FFmpeg WASM 编码 H.264/AAC MP4，交给宿主媒体导入命令保存并创建下游视频节点，等待写入回执后关闭。原视频保留，节点记住素材 ID、模式和裁剪区间。
- 取消、关闭弹窗、卸载插件或切换项目会终止当前 worker。失败显示错误，允许重新设置并重试。

Web 与 CLI 均在页面侧编码；素材读取与结果保存使用宿主 SDK。远程素材需能通过当前 NetworkAdapter 读取。浏览器不支持的预览格式无法用于区间裁剪；大型素材受浏览器可用内存与 WASM 限制，未添加额外的大小或超时上限。

开发使用 `pnpm --filter canvas-plugin-video-edit dev`；打包使用 `pnpm --filter canvas-plugin-video-edit build`。插件包必须包含 dist 文件清单中的 worker、core 与 WASM；无需 CDN 或多线程 SharedArrayBuffer。插件发布清单由主发布流程集成。

迁移后的浏览器编码、音画同步、字幕烧录、取消与项目切换仍需在 Web/CLI 人工验收。

上传包在纯 Web 中通过宿主 service worker 提供资源，而它的资源消息响应器位于工作台页面。编码前由页面带取消信号顺序读取 worker、ESM core 和 WASM，检查 HTTP 状态后转为正确 MIME 的 Blob URL 再传给 FFmpeg，避免 dedicated worker 请求插件虚拟路径时等待页面资源回执。中途失败会释放已创建的 URL；导出结束或取消后先终止 worker，再释放全部 URL。

本修复的生产验收须重新构建并打包插件、上传替换已有包；旧包不会自动获得新逻辑。检查「加载编码器」之后进入编码并产出可播放 MP4，且加载/编码过程中取消后无迟到结果。core/WASM 的插件虚拟路径请求应由页面发起，worker 使用 Blob URL。新增 Node 回归覆盖 MIME、URL 解析、部分失败清理和取消，不替代浏览器编码验收。

## 开发与集成

本插件使用 v1 工作台现有 SDK 的全屏节点面板、主题、素材读取与 `canvasImportMedia` 命令。宿主命令刷新画布并等待保存回执后，插件才关闭面板；失败时保留面板供重试。不新增全局快捷键注册机制：复用 SDK/Radix 滑块的方向键、Home/End 和 Tab 焦点行为，面板 Escape 关闭，面板本身聚焦时空格播放/暂停，输入框与按钮保留自身键盘行为。

在仓库根目录运行（需要 Node 支持 `--experimental-strip-types`）：

```powershell
pnpm install --no-frozen-lockfile
node --experimental-strip-types --test plugins/video-edit/src/lib/plan.test.ts packages/model-runtime/tests/video-duration.test.ts packages/model-runtime/tests/muse-video.test.ts
pnpm --dir packages/workbench exec node --import tsx --test --test-skip-pattern="构建后的插件共享宿主" tests/call-scripts.test.ts
pnpm --filter canvas-plugin-video-edit build
pnpm lint:plugins
pnpm build:web
pnpm build:cli
```

依赖安装与根锁文件更新由主集成负责人执行；锁文件更新后 CI 使用 `pnpm install --frozen-lockfile --ignore-scripts`。新增 importer 为 `plugins/video-edit`，包含 `@ffmpeg/core@0.12.10`、`@ffmpeg/ffmpeg@0.12.15` 以及 package.json 中的开发依赖。不要提交 node_modules 或 dist。

主集成负责人需要把 `video-edit` 加入根 `build:node-plugins` 的过滤列表，并在 `.github/workflows/publish-plugins.yml` 的插件构建/打包循环与 `publish-plugin-index.mjs` 输入列表各加入一次。本分支不修改根锁文件、根脚本或 CI 清单。

构建后检查 `dist/client.js.files.json`：应列出本次客户端分片、独立打包的模块 worker、ESM core 和 WASM。清单中的文件必须全部进入插件包。安装包与本地重新加载各验收一次，Network 中不能请求 CDN、UMD core 或 worker 旁边缺失的 constants/errors 模块。

本分支相对 `ca8c885` 迁移旧区间裁剪/合并行为，不恢复旧画布对话框或旧脚本全局变量。共享 schema、通用连接点及 `use-node-generation` 由画布负责人维护。本插件通过现有扩展节点菜单创建；原生视频工具栏的额外剪辑入口不在本插件内修改。

## Node QA 回归入口

安装依赖后，在仓库根目录可分别运行既有模型/插件测试；工作台的 `test` 已显式排除需要临时构建的宿主打包用例：

```powershell
npx.cmd --yes pnpm@12.6.0 --dir packages/workbench test
npx.cmd --yes pnpm@12.6.0 --dir packages/model-runtime test
npx.cmd --yes pnpm@12.6.0 --dir plugins/video-edit test
```

若要复现独立 QA 的全部受 Git 管理的 Node 回归，从仓库根目录运行。仅给 tsx 指定真实工作台路径别名配置，不注入应用版本或浏览器环境变量：

```powershell
$qaPreviousTsconfig = $env:TSX_TSCONFIG_PATH
try {
    $env:TSX_TSCONFIG_PATH = Join-Path (Get-Location) 'packages/workbench/tsconfig.json'
    $qaTests = git ls-files '*.test.ts'
    node --import tsx --test --test-skip-pattern='构建后的插件共享宿主' $qaTests
    if ($LASTEXITCODE -ne 0) { throw 'Node QA 回归失败，请检查 TAP 日志' }
} finally {
    $env:TSX_TSCONFIG_PATH = $qaPreviousTsconfig
}
```

源码直接在 Node 执行时，版本取工作台 package.json；Vite 构建继续采用从 VERSION 注入的发布版本。安装用例校验实际传给插件安装器的宿主版本，不使用虚假测试版本绕过兼容检查。Node 22 的名称过滤会直接排除临时打包项，TAP 的 skipped 数量可能仍为 0；须确认该用例没有执行，再根据实际 TAP 汇总计数。

独立 QA 的视频 build/pack 报告已确认 6 个客户端清单文件齐全、WASM 头有效、worker 不依赖包外相对模块；这不等于浏览器 FFmpeg 编码已验收。
