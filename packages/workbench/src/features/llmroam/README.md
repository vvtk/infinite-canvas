# 账号模块接入

由 Web 入口显式接线，组件挂载不承担启动副作用。

1. 初始化 StorageAdapter、ChannelAdapter 和其他工作台依赖。
2. 等待 `loadChannelConfig()` 完成，避免账号渠道被稍后的本地加载覆盖。
3. 可先等待 `initializeAccountSession()` 确定数据命名空间，再初始化业务存储和加载渠道。等待 `bootstrapAccount()`；它复用已经确定的 authenticated / guest / offline 状态，不再请求 session；只有 loading 状态才调用并等待已有初始化。返回异步清理函数。会话可用后加载账号凭据，渠道加载错误保存在 `useUserStore.error`，不影响私人渠道。
4. 将 `accountCloudAdapter` 注入云模块，再启动依赖账号的同步与管理功能。
5. 关闭时先停止云同步/订阅，再等待返回的清理函数（或 `cleanupAccount()`）。清理取消会话请求并移除账号渠道，保留私人渠道。

`cloud-bridge.ts` 导出 `initializeAccountSession`、`accountCloudAdapter`、`bootstrapAccount`、`cleanupAccount`、`logoutAccount`。
`accountCloudAdapter` 提供 `request<T>(path, body?, method?, signal?)`、`getSession()` 和 `subscribe(listener)`。快照为 `{ key, userId, admin }`；身份、授权或清理改变代次，普通资料/权限刷新保留代次并通知订阅者。默认请求绑定当前会话；退出接口使用独立请求完成服务端 cookie 清除。

`ui.tsx` 导出 `AccountActions`、`AccountPage`、`AccountChannels`。主任务需添加 workbench package exports，接入 `/account` 路由和导航。管理员入口使用 `/admin`，权限以会话返回的 `isAdmin` / `role` 为依据；后端仍需执行鉴权。

系统渠道读取 `/api/system-channel`，模型凭据通过 `/api/auth/credentials` 取得，按现有分组渠道 adapter 保存；私人渠道沿用相同 adapter 和现有渠道编辑器。启动、刷新系统配置、模型列表变化和切回账号渠道时自动应用可表示的默认值与个人覆盖。自动应用只处理空选择或账号渠道选择，保留私人渠道选择和其对应参数。用户明确点击「使用系统渠道」才切换全部能力的模型。后端模型列表中的旧脚本源码不作为 v1 调用脚本执行。

待集成验收：真实 OAuth 登录/退出、401、同账号重新授权、管理员权限变化、撤销凭据与渠道加载并发、浏览器与 HTTP 渠道 adapter。当前任务没有修改路由、启动入口、package exports、根文档和服务端；服务端账号 API 必须由主任务提供。

账号个人覆盖通过独立 localforage 数据库 `infinite-canvas-v1:account-preferences` / `system_overrides` 保存，键为 `v1:<userId>`，不随会话 epoch、退出、授权轮换或业务数据命名空间变化。仅持久化下述字段的字符串，选择存模型名而非密钥/分组对象；不包含 URL、渠道凭据、用户资料、token 或云同步元数据。读取和保存均串行等待回执；加载失败时不写入默认空记录。切换账号会清空内存偏好并读取对应账号记录；退出保留已保存的非敏感偏好。

支持的选择与参数：

- 图片：`imageModel`、`quality`、`size`、`background`、`count`、`canvasImageCount`。
- 视频：`videoModel`、`videoSeconds`、`vquality`、`videoGenerateAudio`、`videoWatermark`、`videoMode`；额外支持 v1 的 `videoSize` 个人覆盖，旧服务没有对应默认字段时使用 v1 默认值。旧 `size` 只映射图片尺寸，不猜测视频比例。
- 文本：`textModel`、`reasoningEffort`。
- 音频：`audioModel`、`audioVoice`、`audioFormat`、`audioSpeed`、`audioInstructions`。

使用系统渠道时，在现有生成面板修改以上参数/模型会保存个人覆盖；私人渠道的编辑不保存成系统覆盖。账号页也可编辑、逐项恢复或全部恢复系统默认。没有覆盖的项跟随下一次配置刷新，缺少服务默认值的参数使用当前 v1 的内置默认值。被禁用或凭据模型列表不包含的模型保留偏好记录，但活动选择清空，不能静默改用其他模型。

没有等价 v1 schema、因此不持久化或应用的旧字段：

- `imageSystemPrompt` / `videoSystemPrompt` / `textSystemPrompt`：v1 只有跨能力共用的 `systemPrompt`，无法分别映射且保持其他私人能力不受影响。
- `streamText`、`returnBase64`：当前 `AiConfig` 无相应可配置字段，不改变模型协议。
- `nodeRegenerateBehavior`：当前工作台配置与画布偏好中无对应字段，不改变重生成节点行为。
- `models[].script`：旧脚本源码不能等同于 v1 的 `scriptId`，不自动执行旧源码；继续使用现有调用脚本选择。

根 CHANGELOG 和进度文档由主任务统一更新；本模块记录本次实际变更及上述待验收范围。
