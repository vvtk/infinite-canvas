# 账号模块接入

由 Web 入口显式接线，组件挂载不承担启动副作用。

1. 初始化 StorageAdapter、ChannelAdapter 和其他工作台依赖。
2. 等待 `loadChannelConfig()` 完成，避免账号渠道被稍后的本地加载覆盖。
3. 等待 `bootstrapAccount()`；返回异步清理函数。会话可用后加载账号凭据，渠道加载错误保存在 `useUserStore.error`，不影响私人渠道。
4. 将 `accountCloudAdapter` 注入云模块，再启动依赖账号的同步与管理功能。
5. 关闭时先停止云同步/订阅，再等待返回的清理函数（或 `cleanupAccount()`）。清理取消会话请求并移除账号渠道，保留私人渠道。

`cloud-bridge.ts` 导出 `initializeAccountSession`、`accountCloudAdapter`、`bootstrapAccount`、`cleanupAccount`、`logoutAccount`。
`accountCloudAdapter` 提供 `request<T>(path, body?, method?, signal?)`、`getSession()` 和 `subscribe(listener)`。快照为 `{ key, userId, admin }`；身份、授权或清理改变代次，普通资料/权限刷新保留代次并通知订阅者。默认请求绑定当前会话；退出接口使用独立请求完成服务端 cookie 清除。

`ui.tsx` 导出 `AccountActions`、`AccountPage`、`AccountChannels`。主任务需添加 workbench package exports，接入 `/account` 路由和导航。管理员入口使用 `/admin`，权限以会话返回的 `isAdmin` / `role` 为依据；后端仍需执行鉴权。

系统渠道读取 `/api/system-channel`，模型凭据通过 `/api/auth/credentials` 取得，按现有分组渠道 adapter 保存；私人渠道沿用相同 adapter 和现有渠道编辑器。点击使用系统默认配置后，仅应用当前 AiConfig 支持的字段与实际可用模型。后端模型列表中的旧脚本源码不作为 v1 调用脚本执行。

待集成验收：真实 OAuth 登录/退出、401、同账号重新授权、管理员权限变化、撤销凭据与渠道加载并发、浏览器与 HTTP 渠道 adapter。当前任务没有修改路由、启动入口、package exports、根文档和服务端；服务端账号 API 必须由主任务提供。

未移植的旧版配置：自动跟随后台默认值的账号级持久化 override、旧版独立图片/视频/文本 system prompt、streamText、returnBase64、nodeRegenerateBehavior。当前提供显式应用系统默认值，私人字段继续在渠道设置和生成面板配置。
