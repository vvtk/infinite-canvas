# 云 Web 功能交接

只在 `apps/web` 确认运行于云 Web 后调用 `initializeCloudWeb`（`@infinite-canvas/workbench/services/cloud/runtime`）。不要在 CLI/Desktop 或普通离线 Web 初始化。父任务负责路由与服务器，不需要本分支改动共享入口。

账号 agent 的真实 `useAccountStore` 通过以下契约接入：

```ts
initializeCloudWeb({
  mode: "cloud-web",
  request: cloudRequest, // path 不含 /api；同源 cookie、错误、401 处理沿用账号模块
  getSession: () => ({ key: sessionEpoch, userId, admin }),
  subscribe: listener => useAccountStore.subscribe(listener),
  openWorkflow, saveSkill,
});
```

以上是契约示意，不能把变量替换成固定管理员或演示会话。`key` 必须在登录、退出、账号切换及同账号重新登录时改变；guest 也要有稳定 key。`getSession` 中的 `admin` 必须来自服务器返回的角色，不能由浏览器偏好赋权。适配器负责 401 后更新真实 store。所有管理请求仍需要服务器鉴权；前端 guard 不替代服务端。

`request<T>(path, body?, method?, signal?)` 返回解析后的 JSON。默认 GET / 有 body 时 POST。保持同源 `/api` 路由；不要携带任何生产凭据。账号变化中断请求并拒绝迟到响应，查询缓存按会话 key 隔离。初始化函数返回解绑函数。

流程交接使用原云 API 的 `WorkflowDocument`（`tutorial-workflow-types.ts`），不是新画布文档。公共 UI 预览直接展示完整详情的节点/连接清单，不调用 bridge；只有复制调用 `openWorkflow(item, "copy")`，主入口必须显式转换并创建独立画布，先复制媒体到私人 StorageAdapter 再写画布。preview intent 可由主入口作为无写入分支保留；管理新建/编辑/保存已由本功能直接负责。`saveSkill` 由主入口显式导出 SKILL.md，UI 标为「下载 Skill」，提示用户在 Agent 中手动导入，不调用旧 Canvas Agent skills API。

管理员页面保持 ca8c885 的 API：`/admin/users`、`/admin/{prompts,tutorials,skills,assets}`、`/admin/prompt-sources`、`/admin/settings`、`/admin/audit`、`/admin/{ai-logs,compute-logs}`、`/admin/storage/*`、`/admin/system-channel`。公共列表走 `/library/*`，系统快照走 `/system-channel`。父任务复制旧云 API 后才能联调；此分支不改服务器、不连接生产、不加载 .env。

旧版类型暂放本功能私有目录，避免与父任务复制的 shared 类型冲突；父任务可在集成时统一到服务端共有契约。


## 可直接集成的功能入口

复用 `fcf90c6` 的 CloudWebAdapter，并对照 `ca8c885` 的管理/公共接口；不是 cherry-pick 旧版 Ant Design 页面。所有新页面位于 `packages/workbench/src/pages/cloud/`，未修改宿主 shell、根入口或路由文件。

```tsx
import {
  initializeCloudWeb,
  CloudAdminFeature,
  CloudPublicFeature,
  type CloudWebAdapter,
} from "@infinite-canvas/workbench/pages/cloud";

// 主启动入口：账号模块必须先初始化，初始化函数返回解绑回调。
const dispose = initializeCloudWeb({
  mode: "cloud-web",
  request: account.request,
  getSession: account.getSession,
  subscribe: account.subscribe,
  // 按实际接入情况注入，未注入时相关消费按钮禁用。
  openWorkflow: canvas.openWorkflow,
  saveAsset: data.saveAsset,
  saveSkill: data.saveSkill,
  usePrompt: canvas.usePrompt,
  systemChannelChanged: account.refreshSystemChannel,
} satisfies CloudWebAdapter);

// 放在主任务已有的 Router / Routes 内；不要新增 BrowserRouter。
<Route path="/admin/*" element={<CloudAdminFeature />} />
<Route path="/library/*" element={<CloudPublicFeature />} />
```

示例中的 account/data/canvas 是由对应任务提供的真实对象，不能照抄成假对象或假成功回执。结构化账号 adapter 只需 request/getSession/subscribe 三项；mode 由主入口固定为 cloud-web，桥接都是可选项。如果对象方法依赖 this，主入口应绑定方法或使用箭头包装。

管理子路由：`users`、`compute-logs`、`ai-logs`、`prompts`、`tutorials`、`skills`、`assets`、`sources`、`settings`、`storage`、`system-channel`、`system-channel-models`；索引跳转 users。公共子路由：`prompts`、`tutorials`、`skills`、`assets`；索引跳转 prompts。

账号结构只有 admin 布尔值，页面不从中推断 super-admin。所有管理员可见管理导航；settings/storage/system-channel 的真实超级管理员权限由服务端判断，403 原样显示。用户角色仅展示，不提供旧服务端不存在的角色修改接口。

独立功能没有新的存储实现，不导入旧版 localforage/账号 store。媒体上传走已有公共上传契约；私人副本、提示词使用与流程复制由 data/canvas 桥接接入当前 v1 StorageAdapter，必须等待实际写入回执，不能以公共媒体 URL 代替私人副本；Skill 下载由主入口生成 SKILL.md，供用户在 Agent 中手动导入。没有桥接时仍可浏览、复制提示词文本和管理公共内容。

## 待主任务集成与验收

- 主入口初始化 adapter、挂载上面的两条路由；确认旧云 API 已真实迁移到服务端。
- data/canvas 补齐可选桥接；验证媒体独立副本和旧 WorkflowDocument 到 v1 画布的转换，不自动兼容旧存储。
- 真实管理员/普通用户/访客分别访问；账号切换时旧列表、编辑草稿、日志详情、存储凭据输入均清除，迟到请求不能回填。
- 公共库新增、编辑、发布、下架、批量删除；提示词来源 CRUD、启停、同步失败保留内容；拖动和键盘排序；冲突后刷新服务端顺序。
- 系统渠道手动新增模型、能力切换、脚本编辑、开放模型和默认参数保存；更改能力后无效默认项清空。
- 用户开关、存储额度、会话撤销；日志筛选和详情；站点 Logo、公告、公共开关与审计。
- 存储池新增/编辑/测试/默认策略；备份迁移任务、失败续跑、明细、源副本清理；恢复预览只默认选择缺失业务记录，Logo/冲突项显式选择；冲突覆盖二次确认。
- 深浅主题、窄屏、键盘焦点和错误提示的浏览器验收。

检查过全局 todo 与 pending-test，目前没有直接对应此迁移的既有条目。为遵守本任务仅拥有 cloud 服务与独立页面的范围，未编辑共享文档；由主任务合并时把以上验收项归纳进 pending-test，并在 CHANGELOG Unreleased 记录：[新增] 恢复云 Web 管理后台与公共内容库，账号及媒体/画布桥接独立接入。

按仓库要求未运行语法检查、构建或新增非插件/模型测试；仅对照旧服务端契约、检查变更范围和 git diff --check。尚未完成浏览器与真实云服务验收，不声称已部署或已联调通过。


## 教程管理文档编辑单元

管理 `/admin/tutorials` 的「新增节点流程」和 workflow「编辑」直接使用独立 `WorkflowDocumentEditor`，无需 createWorkflow/openWorkflow 编辑桥接。编辑前 GET `/admin/tutorials/:id` 读取完整 workflow 与 revision；保存通过 `saveTutorial` POST/PATCH，列表发布/下架也读取完整文档后提交，不会用 workflowSummary 覆盖流程。修订冲突保留编辑草稿，只有真实保存成功才关闭编辑器。

可直接编辑或导入旧教程 WorkflowDocument JSON；严格按旧服务端 schema 校验（包括节点、连线、模型、公共媒体清单与 SHA256），不静默忽略未知字段。导出 JSON 供继续编辑。也可导入 v1 画布 ZIP：复用 shared 的 decodeWorkArchive 及其资源校验，选择一个画布，明确确认后只上传该画布引用的媒体并转换为旧流程。聊天、私人渠道、任务运行状态不发布；插件节点/插件域/附件槽位无法无损表达时拒绝转换，未完成/失败生成应先整理；外部媒体应保存本地后再导出。转换和教程保存是分开的，上传完成仍需点「保存草稿」或「保存并发布」。如果上传或后续保存中断，已经上传的公共媒体不会自动回滚删除，以免误删服务端去重或已有引用的对象。

待验收：无画布 bridge 时新建纯文本流程并保存；从完整详情编辑保持媒体与模型；修改 JSON 出错阻止保存；同 revision 冲突保留草稿；导入单/多画布 ZIP（仅选择的画布媒体上传）；含插件或运行中任务的导出包拒绝转换；草稿发布、下架；workflow 切换 Markdown/外链后不携带旧 workflow 字段。


公共教程详情：Workflow 的「预览流程」直接读取 `/library/tutorials/:id`（管理员使用 `/admin/tutorials/:id`）并展示只读节点、连接、模型与节点参数；没有 bridge 也可预览，不调用任何画布写入。「复制到画布」仅 Workflow 展示并调用主入口 copy。Markdown 正文直接展示、外链展示有效链接；两者不显示不适用的私人副本按钮，坏链接显示明确错误。公共 Skill「下载 Skill」调用现有 saveSkill 回调，仅下载文件，不要求伪造已保存/已安装状态；公开内容下载不因访客无 userId 而禁用。

待验收补充：断开 openWorkflow 仍能预览节点/连接，预览不创建画布；只有 copy 创建独立画布；Markdown 与外链无灰色「保存私人副本」；外链非法协议不渲染链接；访客下载公开 SKILL.md 后显示手动导入说明。
