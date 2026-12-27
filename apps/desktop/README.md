# 无限画布桌面版

从仓库根目录运行：

```bash
pnpm install --frozen-lockfile
pnpm dev:desktop
```

`pnpm dev:desktop` 通过 `vite-plugin-electron` 的 `startup` 启动源码版，复用 CLI 工作台的 Vite 监听和 HTTP 端口。修改 React 或样式时由 Vite 热更新；修改 `preload.cjs` 时刷新窗口；修改桌面主进程、CLI 服务、server、shared 或 model-runtime 源码时，先关闭窗口并等待本地服务释放工作区，再沿用原启动参数重启。未保存提示中选择「返回工作台」会取消本次重启，保存后可重新保存源码触发。直接运行 `electron .` 不启用这套自动重启。

桌面版通过 Electron 窗口打开 CLI 工作台，源码开发启动后自动打开独立的开发者工具窗口。聚焦工作台后按 `F12` 或 Windows 的 `Ctrl+Shift+I`、Mac 的 `Cmd+Option+I` 可开关开发者工具，发行版同样支持快捷键。默认使用与 CLI 相同的 `~/.infinite-canvas/workspace` 和端口 17371。使用其他工作区可运行 `pnpm dev:desktop --data-dir /绝对路径 --port 17372`。同一工作区只能由一个服务打开；先退出 CLI 或桌面版，再切换入口。

项目、素材、模型渠道、插件和 MCP 连接都由同一个本地服务处理。窗口关闭且允许离开后，桌面版等待服务退出并释放目录。关闭窗口时，如果画布或设置仍在保存，可以返回工作台等待，或选择放弃修改。

Windows 右下角的系统托盘中，单击无限画布图标可唤起工作台，右键可打开最近的对话或画布、新建内容和查看反馈联系方式。选择「文件 → 隐藏到托盘」可在后台保留当前工作区及本地服务。关闭窗口或选择托盘菜单「退出」会正常退出并释放工作区。

桌面版固定连接 `https://canvas.llmroam.com`。点击「登录」后，在系统浏览器完成授权，桌面窗口会自动恢复焦点。授权和回传共用 15 分钟，超时请重新发起。主进程用系统安全存储保存会话，模型密钥由本地服务管理。个人中心可查看余额、充值入口、用量和模型授权。退出或撤销后，本机作品与私人渠道仍保留。

站点的私人渠道、公共库导航、云端存储开关分别生效。隐藏私人渠道配置后，普通用户和访客仍可使用已保存的模型，管理员可继续配置私人渠道。管理后台仅在 Web 提供。独立 CLI 保持本地运行。

所有账号共用当前目录。登录不会自动上传作品。点击「个人中心 → 数据管理 → 立即同步」后，先拉取云端变更，再上传本机变更。**其他账号下载到此目录的作品也会参与当前账号的同步。** 每个账号单独保存同步进度、版本基线、冲突和显式删除记录。同步范围包括画布、资产、图片和视频生成历史及其原件。独立聊天、项目分组、音频历史、插件独立作品、私人渠道密钥与本机配置不参与作品同步。

启动受插件影响时，退出原进程后使用 `pnpm dev:desktop --skip-plugins` 打开原工作区，本次跳过第三方插件并保留数据和启用选择。进入插件设置后逐个重新启用；相关视频任务保持暂停，确认插件可用后再继续。

运行 `pnpm build:desktop` 会先构建 CLI，再为当前系统和架构打包桌面应用到 `apps/desktop/dist/`。应用包含 CLI 的正式界面、服务及其运行依赖。首次开发启动或打包需要下载对应平台的 Electron。

## 启动与更新

桌面版先显示独立启动画面，同时启动本地服务、加载工作区、准备 AutoCAD 与 SketchUp 节点及 MCP 运行时并检查更新。从开始准备起，两个节点和两套 MCP 共用 60 秒的前台等待时间。全部结束就提前放行；到时仍未完成则继续后台安装，不取消下载。工作区加载和更新检查独立进行，强制更新仍须处理。已安装的组件不重复下载，停用的节点保持停用。使用 `--skip-plugins` 不执行预装。

在标题栏右侧或「设置 → 插件 → 查看安装进度」按需查看当前任务，关闭详情不影响安装。市场安装与更新、地址安装、上传插件包、Agent 安装和配套运行时共用一个入口，软件更新单独显示。安装完成的节点自动加载，运行时就绪不等于已连接软件。安装期间请等待对应组件完成后再连接；失败项可查看原因，下次启动重试缺失项。预装不启动设计软件，也不写入 SketchUp Ruby 扩展。

开发模式只手动检查更新。发行版启动时，所有更新源共用 15 秒的检查时间；超时、断网或没拿到可信清单时允许进入。此限制不适用于加载工作区、下载或校验安装包。

普通更新选择「稍后再说」不会下载或在退出时安装，下次启动再询问。低于可信清单规定的最低支持版本时，只能更新或退出，已跳过的版本也不例外。选择「立即更新」后先校验已有安装包，必要时才下载。校验文件大小和 SHA-256 后，Windows 安装版等待本地服务释放工作区，再安装并重启；Mac 和便携版退出后按提示手动安装。进入工作台后仍可用「帮助 → 检测更新…」。

## 发行桌面版

在 `apps/desktop/package.json` 设置 `minSupportedVersion`，例如 `"v1.0.45"`。必须是带 `v` 前缀且不高于待发版本的正式版本，`null` 或省略表示不限制。发布时将该值随清单签名，后续发版沿用配置；续发沿用原发行记录，回滚恢复历史签名清单。未实现此规则的旧客户端不能被追溯强制升级。

在 Windows x64 主仓库根目录执行 `pnpm release:desktop:check` 检查签名密钥、Git、GitHub Actions、两个发行仓库及官方站点。`pnpm release:desktop` 递增根 `VERSION` 的补丁号，整理 Unreleased，提交版本文件并创建本地标签，只推送 `desktop-build/v版本号` 构建分支。Mac 产物由 Actions 提供。Windows 在本机构建。

Git 凭据管理器提供 vvtk 的 GitHub 和 Gitee 凭据，API 也可分别读取 `GITHUB_TOKEN` 和 `GITEE_TOKEN`。SSH 别名 `canvas` 对应官方站点。服务器在站点 server 中包含 `server/desktop-updates.conf`，静态目录为 `/opt/1panel/www/sites/canvas.llmroam.com/index/desktop-updates`，`health.txt` 内容为 `desktop-updates` 加换行。发行脚本保留已上传的同名安装包并核验摘要。

可选的 Cloudflare R2 发行桶为 `llmroamcanvasrelease`。正式下载域名为 `https://cnd.llmroam.com`，请创建仅限此桶的对象读写密钥。在 Windows 本机运行 `pnpm release:desktop:r2:setup`，输入 Access Key ID 和 Secret Access Key。配置通过当前用户的 DPAPI 加密保存在 `%LOCALAPPDATA%/InfiniteCanvasRelease/r2.dpapi`，不进入安装包。

`pnpm release:desktop:r2` 按 `apps/desktop/dist/latest.json` 的签名和摘要补传本地安装包，只输出验证后的下载地址，不改历史清单。配置后正常发行会先核对 R2 权限，上传到版本目录并检查 CDN 匿名下载、SHA-256 和 Range 206。失败时停止发布，可修复后续发。新客户端优先使用签名字段 `cdn`，原 `mirrors` 保留给 v1.0.41 和故障切换。未配置或仅设置 `r2.dev` 开发域名时，正式发行沿用原线路。开发域名仅用于补传验收，不能证明 CDN 缓存生效。

更新清单的发布密钥由 Windows DPAPI 绑定当前用户，保存在 `%LOCALAPPDATA%/InfiniteCanvasRelease/signing.dpapi`。妥善保护该用户和密钥，已有客户端依赖原公钥。Windows 可设置 `WIN_CSC_LINK`、`WIN_CSC_KEY_PASSWORD` 或 `WIN_CERT_SHA1`。Mac 签名使用源码仓库 Actions secrets 中的 `MAC_CSC_LINK`、`MAC_CSC_KEY_PASSWORD`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD` 和 `APPLE_TEAM_ID`。没有配置系统证书时，Windows 可能提示确认，Mac 需手动打开安装包。

失败后保留 `apps/desktop/dist/release.json` 和安装包，使用 `pnpm release:desktop:resume` 继续。`pnpm release:desktop:verify` 匿名读取三处清单并完整下载各线路安装包核对摘要，会产生下载流量。`pnpm release:desktop:rollback v主版本.次版本.补丁号` 恢复旧清单，已安装的新版仍需发布更高版本修复。
