# dsh-sidebar-restart

为 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai) 桌面版增加一个**左侧导航栏的「重启」入口**（刷新图标）。点击后立即重启 DeepSeek Harness，无需手动关闭窗口或结束进程。

中文 | [English](#english)

## 功能

- 在 DSH 左侧导航栏「上下文洞察」下方新增「重启」行（slot `sidebar.panellist`，`order: 40`）。
- 点击后进入重启面板并自动发起同源 `POST /dsh-restart-request`，失败时提供重试按钮。
- Host 侧写入重启标记 `<profile>/.dsh-restart-request.json`。
- Electron 主进程扩展监听该标记，校验来源与时间戳后先删除标记，再调用 `app.relaunch()` + `app.quit()`（必要时 `app.exit(0)` 兜底）。
- 内置防回放保护：只接受本进程启动之后产生的请求，启动前遗留的标记仅被清理；未知 `reason` 的标记不处理。

## 目录结构

```
dsh-sidebar-restart/
├─ packages/
│  ├─ sidebar-restart/            # @local/sidebar-restart（客户端 + Host 路由）
│  │  ├─ client.js                # 左侧导航项 + 重启面板（内联中英文词典）
│  │  ├─ index.js                 # webServer 匿名 POST 路由 /dsh-restart-request
│  │  ├─ cordis.patch.yml         # bundle patch 声明
│  │  ├─ package.json             # dsh.bundle.patch + dsh.client 声明
│  │  ├─ icon.svg
│  │  ├─ locale/{en,zh}.json
│  │  └─ docs/DETAIL.md           # 接口与契约说明
│  └─ sidebar-restart-main-ext/   # @local/sidebar-restart-main-ext（Electron 主进程扩展）
│     ├─ main.js                  # start(api) 标记轮询与 relaunch
│     ├─ package.json             # dsh.desktop.main = "./main.js"
│     └─ test-harness.mjs         # 三用例功能测试
├─ scripts/install.ps1            # Windows 一键安装到 desktop profile
├─ CHANGELOG.md                   # 版本变更记录
├─ LICENSE                        # MIT 许可证
└─ NOTICE.md                      # 版权与第三方说明
```

## 安装（Windows / desktop profile）

前置条件：已安装 DeepSeek Harness 桌面版，`%USERPROFILE%\.dsh\profiles\desktop` 存在，且 `pnpm` 可用（DSH 自带运行时内也有 pnpm）。

### 方式一：脚本安装

```powershell
# 在本仓库根目录执行
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

脚本会：
1. 将两个包复制到 `%USERPROFILE%\.dsh\profile-bundles\`（避开 UNC 网络路径无法 `pnpm link` 的问题）；
2. 在 desktop profile 中安装 `file:` 依赖；
3. 将 `@local/sidebar-restart` 写入 `package.json` 的 `dsh.profile.bundles`；`@local/sidebar-restart-main-ext` 仅作为依赖安装，由 `dsh.desktop.main` 自动发现，**不写入** `bundles`。从 v1.0.0 升级时，脚本也会移除旧的错误注册；
4. 提示重启 DSH。

### 方式二：手动安装

```powershell
$profile = "$env:USERPROFILE\.dsh\profiles\desktop"
Copy-Item .\packages\sidebar-restart "$env:USERPROFILE\.dsh\profile-bundles\sidebar-restart" -Recurse -Force
Copy-Item .\packages\sidebar-restart-main-ext "$env:USERPROFILE\.dsh\profile-bundles\sidebar-restart-main-ext" -Recurse -Force
Push-Location $profile
pnpm add "@local/sidebar-restart@file:$env:USERPROFILE\.dsh\profile-bundles\sidebar-restart"
pnpm add "@local/sidebar-restart-main-ext@file:$env:USERPROFILE\.dsh\profile-bundles\sidebar-restart-main-ext"
Pop-Location
```

随后在 desktop profile 的 `package.json` 的 `dsh.profile.bundles` 数组追加 **仅** `"@local/sidebar-restart"`，重启 DSH 一次。

> **重要：**不要把 `@local/sidebar-restart-main-ext` 加入 `dsh.profile.bundles`。它只提供 `dsh.desktop.main`，没有 `dsh.bundle.patch`；注册为 bundle 会导致 profile 启动失败。如果用过 v1.0.0 的脚本或旧版手动步骤，请删除该数组中的 `"@local/sidebar-restart-main-ext"`，或直接重跑 v1.0.1 的安装脚本。

> 安装时请使用本地路径，不要直接从 UNC（如 `\\server\share\...`）执行 `pnpm add file:`；pnpm 无法链接 UNC 路径。

## 用法

左侧导航栏点击「重启」→ 面板显示「已请求重启，DSH 即将重新启动。」→ 约 1–2 秒内应用自动重启并恢复会话。

## 原理

```
[Renderer] 点击左侧「重启」
   │ POST /dsh-restart-request (同源，anonymous)
   ▼
[Host webServer] @local/sidebar-restart/index.js
   │ 写入 <projectDir>/.dsh-restart-request.json
   │ {"requestedAt":"<ISO>","reason":"plugin-sidebar-restart"}
   ▼
[Electron main] @local/sidebar-restart-main-ext/main.js
   │ 1.2s 轮询；校验 reason + 时间窗
   │ 先删标记，再 api.app.relaunch() + api.app.quit()
   ▼
[DSH] 新进程启动，自动加载插件与恢复会话
```

主进程扩展通过 `dsh.desktop.main` 机制在 Electron 主进程内加载，无需修改 DSH 自带 `main.js`。客户端通过 `sidebar.panellist` 与 `main` 插槽注册导航项和面板；客户端模块加载器的 `require()` 仅支持已注册包工厂与 `./client.*.js` chunk，因此词典直接内联在 `client.js` 中。

## 测试

```powershell
node .\packages\sidebar-restart-main-ext\test-harness.mjs
```

三个用例：有效标记触发 `relaunch` 并删除标记；超过 10 分钟的陈旧标记只清理不重启；未知 `reason` 不处理。

## 兼容性与已知限制

- 针对 DSH 桌面版的 `dsh.desktop.main`（mainExtensions revision 2）与 `sidebar.panellist` 插槽设计；不同 DSH 版本插槽名称可能变化。
- 仅适用于 desktop profile；纯 Web 部署没有 Electron 主进程扩展，无法执行 `app.relaunch()`。
- 若 quit 确认弹窗拦截 `app.quit()`，扩展在 300ms 后尝试 `app.quit()`、2.5s 后 `app.exit(0)` 兜底。
- 修改 `order` 可调整左侧位置；客户端 bundle 支持 HMR 即时生效，主进程扩展需重启 DSH 才能重新加载。

## 版权

MIT License，详见 [LICENSE](./LICENSE) 与 [NOTICE.md](./NOTICE.md)。Copyright © 2026 AnyMore0901 and contributors.

---

<a id="english"></a>

## English

Adds a **Restart** entry (refresh icon) to the left navigation list of DeepSeek Harness desktop. Clicking it writes a restart-request marker through the Host webServer route; an Electron main extension watches the marker and relaunches the app.

Only `@local/sidebar-restart` belongs in `dsh.profile.bundles`. `@local/sidebar-restart-main-ext` is a dependency discovered through `dsh.desktop.main`; it has no `dsh.bundle.patch`, so registering it as a bundle prevents the profile from booting. The v1.0.1 installer also removes that legacy registration.

See [packages/sidebar-restart/docs/DETAIL.md](./packages/sidebar-restart/docs/DETAIL.md) for the marker/route contract and [scripts/install.ps1](./scripts/install.ps1) for Windows installation. Licensed under MIT; see [LICENSE](./LICENSE).

pnpm add "@local/sidebar-restart-main-ext@file:$env:USERPROFILE\.dsh\profile-bundles\sidebar-restart-main-ext"
Pop-Location
```

随后在 desktop profile 的 `package.json` 的 `dsh.profile.bundles` 数组追加 `"@local/sidebar-restart"` 与 `"@local/sidebar-restart-main-ext"`，重启 DSH 一次。

> 安装时请使用本地路径，不要直接从 UNC（如 `\\server\share\...`）执行 `pnpm add file:`；pnpm 无法链接 UNC 路径。

## 用法

左侧导航栏点击「重启」→ 面板显示「已请求重启，DSH 即将重新启动。」→ 约 1–2 秒内应用自动重启并恢复会话。

## 原理

```
[Renderer] 点击左侧「重启」
   │ POST /dsh-restart-request (同源，anonymous)
   ▼
[Host webServer] @local/sidebar-restart/index.js
   │ 写入 <projectDir>/.dsh-restart-request.json
   │ {"requestedAt":"<ISO>","reason":"plugin-sidebar-restart"}
   ▼
[Electron main] @local/sidebar-restart-main-ext/main.js
   │ 1.2s 轮询；校验 reason + 时间窗
   │ 先删标记，再 api.app.relaunch() + api.app.quit()
   ▼
[DSH] 新进程启动，自动加载插件与恢复会话
```

主进程扩展通过 `dsh.desktop.main` 机制在 Electron 主进程内加载，无需修改 DSH 自带 `main.js`。客户端通过 `sidebar.panellist` 与 `main` 插槽注册导航项和面板；客户端模块加载器的 `require()` 仅支持已注册包工厂与 `./client.*.js` chunk，因此词典直接内联在 `client.js` 中。

## 测试

```powershell
node .\packages\sidebar-restart-main-ext\test-harness.mjs
```

三个用例：有效标记触发 `relaunch` 并删除标记；超过 10 分钟的陈旧标记只清理不重启；未知 `reason` 不处理。

## 兼容性与已知限制

- 针对 DSH 桌面版的 `dsh.desktop.main`（mainExtensions revision 2）与 `sidebar.panellist` 插槽设计；不同 DSH 版本插槽名称可能变化。
- 仅适用于 desktop profile；纯 Web 部署没有 Electron 主进程扩展，无法执行 `app.relaunch()`。
- 若 quit 确认弹窗拦截 `app.quit()`，扩展在 300ms 后尝试 `app.quit()`、2.5s 后 `app.exit(0)` 兜底。
- 修改 `order` 可调整左侧位置；客户端 bundle 支持 HMR 即时生效，主进程扩展需重启 DSH 才能重新加载。

## 版权

MIT License，详见 [LICENSE](./LICENSE) 与 [NOTICE.md](./NOTICE.md)。Copyright © 2026 AnyMore0901 and contributors.

---

<a id="english"></a>

## English

Adds a **Restart** entry (refresh icon) to the left navigation list of DeepSeek Harness desktop. Clicking it writes a restart-request marker through the Host webServer route; an Electron main extension watches the marker and relaunches the app.

See [packages/sidebar-restart/docs/DETAIL.md](./packages/sidebar-restart/docs/DETAIL.md) for the marker/route contract and [scripts/install.ps1](./scripts/install.ps1) for Windows installation. Licensed under MIT; see [LICENSE](./LICENSE).
