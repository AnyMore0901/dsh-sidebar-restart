# @local/sidebar-restart

为 DSH 桌面版左侧导航栏提供「重启」入口，并在注册它的普通 Host 插件内完成应用重启。本文档描述 v1.1.0 的实现契约与排错方式。

## 为什么 v1.0.x 会卡在「已请求重启」

旧版 Host 只向 profile 目录写入 `.dsh-restart-request.json`，再由一个声明 `dsh.desktop.main` 的 Electron 主进程扩展读取该标记、调用 `app.relaunch()`。DSH `0.4.0-rc.2` 的桌面主进程并不会加载这种扩展，因此标记永远无人消费，也没有任何进程重启，界面就停在「已请求重启，DSH 即将重新启动。」。

v1.1.0 移除了该扩展包和整个标记等待链路。Host 插件直接启动分离的普通 Node 辅助脚本，不再依赖主进程扩展、Electron `app` API 或 DSH 内部重启钩子，也不修改 DSH 自身文件。

## 组件

| 文件 | 职责 |
|------|------|
| `client.js` | 在 `sidebar.panellist` 注册「重启」行，点击后同源 `POST /dsh-restart-request`，并显示进行中/失败可重试状态 |
| `index.js` | Host 半部：注册精确路径路由，校验桌面环境，启动辅助脚本并合并并发请求 |
| `restart-helper.js` | 独立运行的 Node 脚本：等待响应发出，终止同一可执行文件的旧进程，再分离启动新实例 |
| `package.json` | bundle manifest；`files` 明确包含 `restart-helper.js` |
| `cordis.patch.yml` | bundle insert 声明 |

## Host 路由

`apply(ctx)` 在 `ctx.inject(["webServer"], …)` 中通过 `web.register({ kind: "exact", path: "/dsh-restart-request", auth: "anonymous", handler })` 注册，并在 `webCtx.effect` 中释放。

| 请求/条件 | 响应 |
|-----------|------|
| `GET` 或其他非 `POST` | `405 {"error":"method-not-allowed"}` |
| 非桌面 Host（`isDesktopHost` 为假） | `501 {"accepted":false,"error":"desktop-only"}` |
| 首次成功启动辅助进程 | `202 {"accepted":true,"restarting":true}` |
| 已接受后再次 `POST` | `202 {"accepted":true,"alreadyRequested":true}`，不再启动辅助进程 |
| 辅助进程 `spawn` 失败 | `500 {"accepted":false,"error":"<message>"}`，允许页面重试 |

`isDesktopHost` 在 `argv[1]` 包含 `/dsh-desktop-host/` 或设置了 `DSH_PRIMARY_RUNTIME` 时为真。`auth: "anonymous"` 表示该路由不额外要求令牌，供已经打开的同源 DSH 页面调用；不做跨域开放。

`createRestartHandler` 用闭包保存 `accepted` 和 `pending`：并发请求共享同一个 Promise，成功后只保留一个 `accepted` 状态；失败的请求不会置位，所以可以重试。

## 启动参数与辅助进程

Host 调用：

```js
spawn(process.execPath, [HELPER_PATH], {
  detached: true,
  stdio: "ignore",
  windowsHide: true,
  shell: false,
  env: { ...env, ELECTRON_RUN_AS_NODE: "1", DSH_SIDEBAR_RESTART_PAYLOAD: json },
});
```

- `process.execPath` 在打包后的 DSH Host 中是 DSH 应用可执行文件，因此同一可执行文件既能以 Electron 模式运行桌面应用，也能在 `ELECTRON_RUN_AS_NODE=1` 时充当辅助脚本的纯 Node 运行时。
- 环境变量写入时会移除大小写不同的旧同名键。负载在 Host 内部生成，不接受客户端提交的可执行路径或参数。
- 负载结构：`{ "exe": <绝对路径>, "args": [], "cwd": <exe 所在目录>, "mainPid": <Host 的父 PID>, "hostPid": <Host PID> }`。辅助脚本另外接受可选 `delayMs`（默认 800，夹在 0–5000 ms），测试用它缩短等待。
- 启动成功（子进程发出 `spawn` 事件）后才把 HTTP 请求记为已接受；`spawn` 失败通过 `error` 事件变成 500。
- 辅助脚本按文件名识别 CLI 入口，被测试 `import` 时不自动运行。

## 重启流程（`restartApplication`）

1. 校验负载：`exe` 必须是非空绝对路径且不含 NUL；`args` 必须是字符串数组；非法 `delayMs` 报错，数值越界则夹紧。
2. 等待 `delayMs`，让 202 响应发送到页面。随后写日志 `restart requested: exe=... mainPid=... hostPid=...`。
3. 枚举与 `exe` **精确匹配**的进程，排除辅助脚本自身 PID，得到目标列表。顺序终止目标：
   - Windows：`process.kill(pid)`（TerminateProcess）；忽略已不存在的 `ESRCH`。
   - POSIX：先发 `SIGTERM`；等待超过宽限期（默认 2500 ms）仍有存活目标时升级为 `SIGKILL`。
4. 在默认 8000 ms 内每 100 ms 轮询目标是否全部退出。超时会抛出 `Timed out waiting for process exit: ...`，不启动新实例。
5. 再次枚举同可执行文件进程。如果仍有除自身外的实例（例如另一辅助进程或用户已经手动重开），记录 `another app instance is already running ...; skipping relaunch` 并返回 `{ relaunched: false, reason: "already-running", pids }`，避免双开。
6. 构造重启环境：从继承环境中移除 `ELECTRON_RUN_AS_NODE` 和 `DSH_SIDEBAR_RESTART_PAYLOAD`（大小写不敏感），保留或默认 `DSH_PROFILE=desktop`。
7. 选择启动命令：macOS 若可执行文件位于 `*.app/Contents/MacOS/` 下则用 `open -n <bundle>.app`，否则直接使用 `exe` 与其 `args`。以 `detached: true, stdio: "ignore", windowsHide: true, shell: false, cwd` 启动，收到 `spawn` 后 `unref()`，写 `relaunched: <command>` 并退出。辅助进程自身结束，不留在新应用进程树内。

Windows 枚举进程使用 PowerShell 的 `Get-CimInstance Win32_Process` 读取 `ProcessId,ExecutablePath`，UTF-8 输出 JSON；解析时统一 `\\?\`/`\??\` 前缀、规范路径并小写比较。POSIX 枚举使用 `ps -Ao pid=,command=`，只匹配 `argv[0]` 等于该可执行路径或后跟空格的进程。匹配不到表示没有目标，不代表重启失败；随后直接尝试启动。

## 旧版本清理

- Host `apply` 时调用 `cleanupLegacyMarker(process.argv[3])`。只有 JSON 中 `reason === "plugin-sidebar-restart"` 的 `.dsh-restart-request.json` 才删除；不存在、损坏或属于其他用途的文件不主动改动。清理结果仅记日志，不影响路由。
- v1.1.0 不再分发任何主进程扩展。安装脚本会 `pnpm remove @local/sidebar-restart-main-ext` 并删除旧 bundle 副本；`profile.bundles` 不应包含旧包名。
- v1.0.1 安装脚本曾误写 `dsh."profile.bundles"` 属性；新安装脚本删除该多余属性，并正确设置 `dsh.profile.bundles` 数组。

## 测试与排错

单元测试 `tests/sidebar-restart.test.mjs` 通过依赖注入覆盖状态码、并发/重试、进程清单解析、信号升级、超时中止与避免双开；不需要运行 DSH。`tests/process-integration.mjs` 在 Windows 上将 `node.exe` 复制为唯一临时文件名作为假应用，真实验证「旧 PID 被结束、新 PID 分离启动」，不会触碰 DSH 进程。

辅助脚本日志位于 `os.tmpdir()` 下的 `dsh-sidebar-restart.log`（Windows 通常为 `%TEMP%\dsh-sidebar-restart.log`），记录重启请求、被终止 PID、跳过原因、超时或辅助脚本错误，不含完整环境变量或令牌。若界面长时间没有重新出现：

1. 检查该日志是否出现 `restart requested`、`stopping app PIDs`、`relaunched` 或 `restart helper failed`。
2. 若出现 `skipping relaunch`，说明已有同应用实例在运行，查看任务栏/进程列表。
3. 若出现 `Timed out waiting for process exit`，旧进程没有在宽限期内退出，需要手动结束 DSH 后重开。
4. 若只有旧的「已请求重启」而没有新日志，确认 profile 的 `dsh.profile.bundles` 指向新版 `@local/sidebar-restart`、已手动重启 DSH 一次，且安装副本包含 `restart-helper.js`。
5. 若出现 `desktop-only`，说明当前 Host 不是打包桌面应用的 Node-mode 子进程（例如普通 Web/CLI 宿主）。

## v1.1.0 边界

- 这是进程级硬重启，不提供保存提示，也没有优雅退出 IPC；数据保存由用户和 DSH 自身的会话恢复负责。
- 枚举以可执行文件绝对路径精确相等为准。若 DSH 更新后通过不同的中介可执行文件启动、或安装路径变化导致旧进程不在清单中，需要按实际进程模型调整匹配方式。
- 已在本机 Windows + DSH `0.4.0-rc.2` 验证真实进程替换和包内集成；macOS/Linux 分支有单元测试但未实机点击验证。
- Host `index.js` 或 `restart-helper.js` 更新后需重启一次 DSH 才加载新代码；客户端文件支持宿主 HMR，但重启入口的行为取决于 Host 版本。
