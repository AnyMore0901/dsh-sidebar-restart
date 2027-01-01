# dsh-sidebar-restart

为 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai) 桌面版增加一个**左侧导航栏的「重启」入口**（刷新图标）。点击后重建 DSH 桌面进程，无需手动结束进程或重新找快捷方式。

中文 | [English](#english)

## 功能

- 在 DSH 左侧导航栏新增「重启」行（slot `sidebar.panellist`，`order: 40`）。
- 点击后面板自动发起同源 `POST /dsh-restart-request`；启动失败会显示错误和「重试」。
- Host 路由启动独立的分离辅助进程 `restart-helper.js`：等待约 0.8 秒让响应发送完毕，再结束同一应用的旧进程并重新启动桌面程序。
- 重复或并发的重启请求会复用同一个辅助进程，不会弹出多个实例。
- 启动时清理 v1.0.x 遗留的 `.dsh-restart-request.json`，不再等待任何主进程扩展轮询。

## 目录结构

```
dsh-sidebar-restart/
├─ packages/
│  └─ sidebar-restart/             # @local/sidebar-restart（唯一需要安装的包）
│     ├─ client.js                 # 左侧导航项 + 重启面板（内联中英文词典）
│     ├─ index.js                  # Host：webServer 路由 / 启动辅助进程
│     ├─ restart-helper.js         # 分离运行的 Node 脚本：结束旧进程并重启
│     ├─ cordis.patch.yml          # bundle patch 声明
│     ├─ package.json              # dsh.bundle.patch + dsh.client 声明
│     ├─ icon.svg
│     ├─ locale/{en,zh}.json
│     └─ docs/DETAIL.md            # 接口与实现说明
├─ tests/
│  ├─ sidebar-restart.test.mjs     # 路由、参数校验、进程编排的单元测试
│  └─ process-integration.mjs      # Windows 真实进程冒烟测试（不触碰 DSH）
├─ scripts/install.ps1             # Windows 一键安装到 desktop profile
├─ CHANGELOG.md
├─ LICENSE                         # MIT
└─ NOTICE.md
```

## v1.1.0 修复了什么

v1.0.x 的 Host 只写出重启标记，等待一个声明了 `dsh.desktop.main` 的 Electron 主进程扩展来消费。DSH 当前桌面版（本机为 `0.4.0-rc.2`）并不会加载这种扩展，因此标记永远无人处理，页面一直停在「已请求重启，DSH 即将重新启动。」。

v1.1.0 移除了整个 `sidebar-restart-main-ext` 包，把重启动作放回确实会被加载的普通 Host 插件中执行，不修改 DSH 自身文件。安装脚本同时修正了 v1.0.1 写错 `dsh.profile.bundles` 路径的问题。

## 安装（Windows / desktop profile）

前置条件：已安装 DSH 桌面版，`%USERPROFILE%\.dsh\profiles\desktop` 存在，且 `pnpm` 可用（DSH 自带运行时内也有 pnpm）。

### 方式一：脚本安装

```powershell
# 在本仓库根目录执行
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

脚本会：

1. 将 `packages\sidebar-restart`（含 `restart-helper.js`）先复制到独立暂存目录，再整体替换 `%USERPROFILE%\.dsh\profile-bundles\sidebar-restart`，避免升级时出现 `sidebar-restart\sidebar-restart` 嵌套或残留旧文件；
2. 如果 desktop profile 仍依赖旧的 `@local/sidebar-restart-main-ext`，用 `pnpm remove --ignore-scripts` 卸载它；
3. 用 `pnpm add --ignore-scripts` 安装本地 `@local/sidebar-restart`（两个命令都禁用依赖生命周期脚本，避免重跑其他插件的原生构建；本插件自身也没有安装脚本）；
4. 在 `package.json` 的 **`dsh.profile.bundles`** 中注册 `@local/sidebar-restart`，移除旧包名和 v1.0.1 误写的 `dsh."profile.bundles"` 属性；
5. 删除 `profile-bundles\sidebar-restart-main-ext` 旧副本，并提示手动重启 DSH 一次。

> 安装完成后需要**手动退出并重新打开一次 DSH**，因为正在运行的 Host 进程仍持有旧代码。这一次启动后，后续点击左侧「重启」即可直接重建应用。

### 方式二：手动安装

```powershell
$profile = "$env:USERPROFILE\.dsh\profiles\desktop"
$bundle = "$env:USERPROFILE\.dsh\profile-bundles\sidebar-restart"
if (Test-Path $bundle) { Remove-Item -LiteralPath $bundle -Recurse -Force }
Copy-Item .\packages\sidebar-restart $bundle -Recurse
Push-Location $profile
# 如果存在 v1.0.x 的旧依赖，先卸载（--ignore-scripts 可避免重跑无关原生依赖的安装脚本）：
pnpm remove --ignore-scripts "@local/sidebar-restart-main-ext"
pnpm add --ignore-scripts "@local/sidebar-restart@file:$bundle"
Pop-Location
```

然后在 desktop profile 的 `package.json` 中确认注册位置是嵌套的 `dsh.profile.bundles`：

```json
{
  "dsh": {
    "profile": {
      "bundles": ["@local/sidebar-restart"]
    }
  }
}
```

保留该数组中原有的其他 bundle，不要额外创建名为 `profile.bundles` 的属性。设置完成后重启 DSH 一次。

> 安装时请使用本地路径，不要直接从 UNC（如 `\\server\share\...`）执行 `pnpm add file:`；pnpm 无法链接 UNC 路径。

## 用法

左侧导航栏点击「重启」→ 面板显示「已请求重启，DSH 即将重新启动。」→ 旧窗口、Host 及其子进程退出，新实例自动启动。整个过程通常需要几秒，具体取决于应用启动速度。

重启会强制结束当前 DSH 应用进程，不会替其他程序保存文件；点击前请先保存正在编辑的内容。

## 原理

```
[Renderer] 点击左侧「重启」
   │ POST /dsh-restart-request（同源）
   ▼
[Host webServer] @local/sidebar-restart/index.js
   │ spawn(process.execPath, [restart-helper.js], detached, ELECTRON_RUN_AS_NODE=1)
   │ 环境变量携带待启动的 exe/args/cwd
   ▼
[restart-helper.js]（独立 Node 进程）
   │ 1. 等待约 0.8 秒，让 202 响应到达页面
   │ 2. 枚举与 DSH 可执行文件路径完全相同的进程
   │ 3. 结束除辅助进程自身外的全部应用进程并等待退出
   │ 4. 删除 ELECTRON_RUN_AS_NODE，分离启动 DSH 并退出
   ▼
[DSH 新实例] 重新加载插件与会话
```

- Windows 使用 PowerShell `Get-CimInstance Win32_Process` 按 `ExecutablePath` 精确匹配；POSIX 使用 `ps -Ao pid=,command=` 匹配 `argv[0]`。Windows 上 `process.kill(pid)` 终止目标；POSIX 先发 `SIGTERM`，宽限期后仍未退出则发 `SIGKILL`。
- 如果结束旧进程后已经发现另一个新实例在运行，辅助进程会跳过再次启动，避免双开。
- 辅助进程不依赖 Electron 主进程 API，因此不受 `dsh.desktop.main` 是否受支持影响；也不需要修改 DSH 的 `main.js`。
- 客户端通过 `sidebar.panellist` 与 `main` 插槽注册导航项和面板；客户端模块加载器的 `require()` 只解析已注册包工厂与 `./client.*.js` chunk，因此词典直接内联在 `client.js` 中。
- 诊断日志：`%TEMP%\dsh-sidebar-restart.log`（记录旧/新进程阶段与失败原因，不包含环境变量或令牌）。

## 测试

```powershell
# 单元测试（无需运行 DSH）
node --test .\tests\sidebar-restart.test.mjs

# Windows 真实进程冒烟测试（不会操作正在运行的 DSH）
node .\tests\process-integration.mjs
```

单元测试覆盖：路由注册与 405/501/500/202 状态、重复点击与并发去重、失败重试、参数校验、环境变量清理、Windows/POSIX 进程清单解析、Windows 结束并重启流程、POSIX 升级到 SIGKILL、已有新实例时跳过重启、旧进程超时退出时中止且不启动新实例。

进程冒烟测试把本机 `node.exe` 复制成临时目录里的唯一文件名，先启动一个长期运行的假应用，再执行真实的 `restart-helper.js`，断言旧 PID 被结束且新的 PID 由辅助进程分离启动；全程不会触碰 DSH 进程，结束后清理临时文件。

## 兼容性与已知限制

- 主要验证环境为 Windows + DSH 桌面版 `0.4.0-rc.2`。macOS 使用 `open -n <app>.app`、Linux/POSIX 使用直接分离启动与信号升级，这两条路径有单元测试但未在对应系统实机验证。
- 仅支持 desktop profile；普通 Web/CLI 宿主没有同一可执行文件的桌面进程树，路由返回 `501 {"accepted":false,"error":"desktop-only"}`，页面可重试或手动重启服务。
- 属于进程级重启：不会先弹出保存提示，也不保证保留浏览器内存中的未提交状态；DSH 自身的会话恢复能力不受本插件控制。
- 如果点击后没有恢复窗口，请查看 `%TEMP%\dsh-sidebar-restart.log` 并手动重新打开 DSH；日志会记录是启动辅助进程失败、旧进程未退出，还是新实例已存在而跳过启动。
- 插件依赖 DSH 的 `sidebar.panellist`、`main` 插槽和 Host `webServer` 路由注册接口；未来 DSH 版本若更改这些接口，需要同步适配。
- 修改 `order` 可调整左侧位置；客户端 bundle 支持 HMR 即时生效，Host 侧 `index.js`/`restart-helper.js` 更新后需重启 DSH 才会重新加载。

## 版权

MIT License，详见 [LICENSE](./LICENSE) 与 [NOTICE.md](./NOTICE.md)。Copyright © 2026 AnyMore0901 and contributors.

---

<a id="english"></a>

## English

Adds a **Restart** entry (refresh icon) to the left navigation list of DeepSeek Harness desktop. Clicking it POSTs to `/dsh-restart-request`; the Host plugin launches a detached plain-Node helper that stops the old DSH process tree and reopens the app executable.

### Why 1.1.0

The 1.0.x design wrote a marker file and relied on a `dsh.desktop.main` Electron-main extension to consume it. DSH `0.4.0-rc.2` does not load such extensions, so the marker remained forever and the UI looked stuck. Version 1.1.0 removes `sidebar-restart-main-ext` entirely and performs the restart from the regular Host plugin. No DSH source files are modified. The installer also fixes the nested `dsh.profile.bundles` update.

### Install (Windows desktop profile)

From the repository root:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

The script copies only `packages/sidebar-restart` (including `restart-helper.js`) into `%USERPROFILE%\.dsh\profile-bundles` through a fresh staging directory and clean replacement, so an upgrade never nests the new copy or keeps stale files. It removes the retired `@local/sidebar-restart-main-ext` dependency if present, installs the local Host package with pnpm using `--ignore-scripts` (both commands skip lifecycle scripts of unrelated native dependencies; this plugin defines none), registers it under `dsh.profile.bundles`, and removes the old bundle copy. **Quit and reopen DSH manually once** to load the updated Host code; from then on the sidebar button rebuilds the app directly.

### How it works

1. The Host route starts `restart-helper.js` with `ELECTRON_RUN_AS_NODE=1` and a validated JSON payload (`exe`, `args`, `cwd`).
2. The helper waits about 0.8 s for the HTTP 202 response to flush, enumerates processes whose executable path exactly matches DSH, terminates every one except itself, and waits for them to exit.
3. It removes `ELECTRON_RUN_AS_NODE`, spawns the app detached with `stdio: "ignore"`, and exits. If another fresh instance is already running, it skips the final spawn. On POSIX, a process that ignores `SIGTERM` is escalated to `SIGKILL`.
4. Duplicate clicks and concurrent requests share one launch. Errors return 500 so the panel offers Retry. A legacy restart marker is cleaned on startup and never awaited.

### Test

```powershell
node --test .\tests\sidebar-restart.test.mjs
node .\tests\process-integration.mjs
```

The second command is a Windows-only real-process smoke test. It copies `node.exe` under a unique temporary name, starts a dummy long-running process, runs the actual helper, asserts that the old PID dies and a new PID is launched detached, then cleans up. It never touches DSH.

### Limitations

Windows + DSH desktop `0.4.0-rc.2` is the primary verified environment. macOS/Linux branches are unit-tested only. Restart is a hard process restart without a save prompt; save your work first. If the window does not return, inspect `%TEMP%\dsh-sidebar-restart.log` and reopen DSH manually. See [packages/sidebar-restart/docs/DETAIL.md](./packages/sidebar-restart/docs/DETAIL.md) for the route/helper contract. Licensed under MIT; see [LICENSE](./LICENSE).
