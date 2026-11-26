# 云 Web 功能交接

只在 `apps/web` 确认运行于云 Web 后调用 `initializeCloudWeb`（`@infinite-canvas/workbench/services/cloud/runtime`）。不要在 CLI/Desktop 或普通离线 Web 初始化。父任务负责路由与服务器，不需要本分支改动共享入口。

账号 agent 的真实 `useAccountStore` 通过以下契约接入：

```ts
initializeCloudWeb({
  mode: "cloud-web",
  request: cloudRequest, // path 不含 /api；同源 cookie、错误、401 处理沿用账号模块
  getSession: () => ({ key: sessionEpoch, userId, admin }),
  subscribe: listener => useAccountStore.subscribe(listener),
  openWorkflow, createWorkflow, saveSkill,
});
```

以上是契约示意，不能把变量替换成固定管理员或演示会话。`key` 必须在登录、退出、账号切换及同账号重新登录时改变；guest 也要有稳定 key。`getSession` 中的 `admin` 必须来自服务器返回的角色，不能由浏览器偏好赋权。适配器负责 401 后更新真实 store。所有管理请求仍需要服务器鉴权；前端 guard 不替代服务端。

`request<T>(path, body?, method?, signal?)` 返回解析后的 JSON。默认 GET / 有 body 时 POST。保持同源 `/api` 路由；不要携带任何生产凭据。账号变化中断请求并拒绝迟到响应，查询缓存按会话 key 隔离。初始化函数返回解绑函数。

流程交接使用原云 API 的 `WorkflowDocument`（`tutorial-workflow-types.ts`），不是新画布文档：`openWorkflow(item, intent)` 的 intent 是 preview/copy/edit；父任务必须显式转换，复制媒体到当前私人 StorageAdapter 后再写画布；不要直接将旧流程塞进新画布。未注入适配器时对应按钮禁用。`saveSkill` 同样必须等待实际保存回执。

管理员页面保持 ca8c885 的 API：`/admin/users`、`/admin/{prompts,tutorials,skills,assets}`、`/admin/prompt-sources`、`/admin/settings`、`/admin/audit`、`/admin/{ai-logs,compute-logs}`、`/admin/storage/*`、`/admin/system-channel`。公共列表走 `/library/*`，系统快照走 `/system-channel`。父任务复制旧云 API 后才能联调；此分支不改服务器、不连接生产、不加载 .env。

旧版类型暂放本功能私有目录，避免与父任务复制的 shared 类型冲突；父任务可在集成时统一到服务端共有契约。
