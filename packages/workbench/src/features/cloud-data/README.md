# 数据导入与账号同步接线

本目录由主入口显式装配，不注册路由、不自动扫描旧库、不定时同步。对照 `ca8c885` 的 `server/src/records.ts`、`server/src/media.ts`、`web/src/lib/account-storage.ts` 和旧 `cloud-sync.ts` 实现；未修改服务端或共享画布 schema。

## 启动顺序

1. 等账号适配器完成 session 初始化。
2. 从 `@infinite-canvas/workbench/services/cloud-data` 导入并调用 `selectBrowserDataNamespace(account.getSession())`。
3. 调用默认 `startBrowser()`；不需要替换 prepareStorage/createStorage。
4. 使用启动后选定的 `StorageAdapter` 构造 `namespace = { key: session.key, userId: session.userId, storage }`。
5. 调用 `createCloudData({ account, namespace, flushLocal, onApplied, downloadMedia })`；入口按业务需要调用返回的 `syncNow()`。
6. 从 `@infinite-canvas/workbench/components/cloud-data` 挂载 `<LegacyImportPanel account={account} namespace={namespace} onImported={reloadStores} />`。保持 namespace 对象引用稳定；组件提供扫描、预览、确认、原件选择和回执。

`account` 是结构契约，无账号模块依赖：`request<T>(path, body, method, signal): Promise<T>`、`getSession(): { key, userId, admin }`、`subscribe(listener): unsubscribe`。guest 的 userId 使用 null。请求路径不带 `/api`；HTTP 错误需保留数值 `status`。session key 必须是非敏感的会话/空间标识，不得使用认证 token。

`flushLocal` 等待当前所有延迟保存完成；`onApplied` 在持久化成功后重新加载画布、素材和生成历史的内存 store，不能把旧 store 快照反写。导入后的 `onImported` 同样需要刷新 store。入口应在导入前 flush 当前编辑，并在导入期间阻止编辑或卸载编辑视图。

账号 `request` 如果只处理 JSON，提供 `downloadMedia(id, signal): Promise<Blob>`，读取当前账号的 `/api/media/:id/content`。否则 request 必须为 `/media/:id/content` 返回 Blob。二进制下载不能去掉现有账号鉴权；下载中切换账号必须中断。上传使用服务端返回的 POST 表单，跨对象存储请求显式 omit 浏览器凭据，不保存签名 URL 或表单。

## 空间与账号切换

业务、频道凭据、workspace_config、设备偏好均在 `infinite-canvas-v1:account:<encoded-userId>`；插件业务和文件分别在 `infinite-canvas-v1-plugins:account:<encoded-userId>` 与 `infinite-canvas-v1-plugin-files:account:<encoded-userId>`。guest 保留既有无后缀 v1 库；绝不把它自动归给登录账号。admin 身份不改变所有权。

选择器先于任何浏览器 adapter、私有配置读取或工作台挂载。prepare/create 后锁定 namespace，页面内不能再次切换库名。账号 subscribe 一旦改变 key/userId 同步即中断；入口须阻止旧编辑继续保存，等待 `dispose()`，然后完整重载并重新初始化账号。不要在原有 store 上热切换账号。公共提示词缓存可能在模块导入时创建，且非账号私有数据；本次不重构它。localStorage 中纯设备/界面偏好不宣称账号隔离。

## 同步和冲突

只同步旧服务端支持的 `canvas`、`assets`、`image-workbench`、`video-workbench` 四域。画布使用 schemaVersion 1 和共享 ArchiveResource 引用；pluginDomains 的 owner、packageName、domain、dataVersion、资源槽与原 ID 原样保存。不把插件独立作品、聊天、音频历史映射到不支持的服务端域。

`syncNow()` 串行执行，先拉取全部增量并持久化冲突及 cursor，再上传已变化记录。用服务端 revision/baseRevision 比较更新，不改原记录 ID 生成副本。冲突保留双方，调用 `getConflicts()` 展示后用 `resolveConflict(key, "local" | "remote")` 明确选择；本地在确认期间变化会拒绝覆盖，重新 sync 后再确认。选择 local 后再次 sync 才上传。409 保留本地并要求再次拉取。

只有用户明确删除时调用 `deleteRecord(domain, id)`，该调用持久化删除意图并删除本地记录。公共项目/素材/生成历史删除动作已接持久队列；其他明确删除动作可调用此方法，不能仅从 collection 缺项或基线差集生成删除。远端删除不写入本地待上传删除队列。

媒体通过共享资源引用枚举，不扫描 JSON 任意字符串。v1 服务端 storageKey 为 `v1:${archiveResourceId(ref)}`，区分 collection/插件 owner；旧媒体仍按原 storageKey 读取。原件先落盘再应用业务记录；同键不同内容报冲突。缺少本地原件时抛 `MissingCloudMediaError`，入口让用户选择原文件后调用 `restoreMedia(resource, blob)` 再重试。远端原件丢失或账号无权读取会中止拉取，需要恢复服务端原件/权限后重试，不能生成空媒体假装成功。

## 旧浏览器导入

扫描仅当前账号旧库 `infinite-canvas:account:<userId>`，访客仅 `infinite-canvas`；账号不读取 guest localStorage。来源只读，不读频道、workspace config、认证、执行任务。旧持久包装只接受 version 0，未知格式整项跳过并给出问题。不支持的节点/旧聊天/无法确认类型的附件不会悄悄转换。

预览快照与真正导入绑定，修改外部 plan 不改变确认内容。保留项目/素材/节点/连接 ID、媒体键、创建及更新时间；导入账本放在当前 namespace preferences。重复导入、已存在的目标、已导入后删除的目标均跳过。缺原件整项跳过并显示精确 collection/key；选择文件后重新扫描，再明确确认。不会回写来源或用新 ID 复制冲突记录。没有旧校验值的补选文件需用户自己核对。

## 待入口验收

遵循 AGENTS.md，本次未运行语法检查、构建或新增非插件自动化测试。已做契约对照、源码与 diff 审阅。主分支仍需接线并实际验收：guest/A/B 账号数据和频道/工作区凭据隔离、切换中取消、旧库只读、重复/删除后重复导入、原件补选、部分失败重试、v1 插件 dataVersion 往返、先拉后推、冲突双方选择、显式删除与本地缺项、离线/409/权限/额度及缺失远端媒体。根 CHANGELOG、todo/pending-test 由主分支统一登记，本分支遵守文件所有权未修改。

入口必须完整传递 `const bindings = createWorkbenchCloudDataBindings()` 的 `flushLocal/onApplied/withApply` 给 createCloudData；LegacyImportPanel 传 `flushLocal={bindings.flushLocal} onImported={bindings.onImported}`。withApply 关闭对应实时画布并排空保存，锁住编辑，应用后解锁重建；运行中生成保留为冲突。回调延迟加载 store，可先选择 namespace 再 startBrowser。项目、素材和 image/video 历史的公共删除动作已经写入持久删除队列，入口不要重复删除。

旧历史迁移扫描当前所属旧库的 `image_generation_logs`、`video_generation_logs`，预览逐项显示域、标题、ID、降级状态。确认后保留 ID/时间/结果/参考资源键，已有记录和导入账本均不覆盖。pending 显式降级 interrupted，不迁移执行任务或凭据，不自动重跑；缺原件整条跳过并复用文件补选与重新扫描。

删除意图已保存但本地删除失败时，同步拒绝上传/确认该墓碑，要求重试本地删除，防止后续把残留旧记录重新上传。facade.deleteRecord 同样经过 withApply 生命周期；画布侧栏素材删除等待持久化后提示成功。

## ca8c885 明确旧画布格式

浏览器导入和旧云记录共同使用 `legacy-canvas.ts`：`config` 按 `generationMode` 映射为 v1 的 text/image/video/audio，未设置遵循旧版面板的 image 默认值，未知模式拒绝转换。节点/连接 ID 保持不变。明确插件类型 `video-edit:editor` 保留原类型和节点 ID，`videoEditRecipe` 仅接受 trim/merge、非空字符串 ID 数组以及有限且 end > start >= 0 的可选区间，保留原 ID 顺序；不加载或执行插件。

每图 `images[].generation` 的已知参数经 schema 校验保留，旧 `references:string[]` 与节点参考走同一转换：明确前缀映射 images/media 的共享资源引用，其余只接受可移植 HTTP(S)/data:image 地址；临时地址、认证参数和无法确认的 file 引用拒绝。快照引用加入只读原件扫描、缺件补选、导入文件冲突校验及云同步资源枚举，同一 collection/key 去重；不通过抬升为节点参考改变生成输入。

本分支当前 shared 的 nodeImageSchema 尚无 generation 字段，因此 converter 使用局部已知 schema 保留和校验快照，并补充资源枚举。导入仍校验共享已识别的完整 archive 子集；额外快照原件由绑定预览和 checkFiles 校验后一起安装。画布分支 `e8842f6` 已包含快照 schema/资源遍历，整合后宿主读写才能完整保留这些字段；本单元不修改 shared 或宿主。需验收四种 config 模式及默认值、视频配方合法/非法区间、只存在于快照的缺件补选、云端旧快照往返。
