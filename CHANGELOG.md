# Changelog

## v1.1.0 — 2027-01-01

### Fixed

- 修复点击左侧「重启」后一直停在「已请求重启，DSH 即将重新启动。」的问题：DSH `0.4.0-rc.2` 不会加载 `dsh.desktop.main` 主进程扩展，旧标记文件无人消费。现在由普通 Host 插件启动分离的 `restart-helper.js`，结束同一可执行文件的旧进程并重新打开桌面应用，不等待任何标记，也不修改 DSH 自身文件。
- 安装脚本正确写入嵌套的 `dsh.profile.bundles`（修复 v1.0.1 误写 `dsh."profile.bundles"` 的问题），升级时同时移除旧的 `@local/sidebar-restart-main-ext` 依赖与旧副本。
- 安装脚本改用暂存目录整体替换旧副本（修复 PowerShell 对已存在目标目录再次 `Copy-Item` 时产生 `sidebar-restart\sidebar-restart` 嵌套的问题），并给 pnpm 命令加 `--ignore-scripts`，避免升级时重跑其他插件的原生依赖安装脚本而长时间卡住。
- 启动时仅清理由旧版插件写出的 `.dsh-restart-request.json`；不再创建该文件。

### Added

- 重启辅助脚本记录诊断日志 `%TEMP%\dsh-sidebar-restart.log`，区分已发出重启、跳过启动（已有新实例）与超时中止。
- 单元测试覆盖路由状态码、并发去重、失败重试、参数校验与进程编排；Windows 真实进程冒烟测试验证旧 PID 退出、新 PID 启动。

### Changed

- 移除未被加载的 `packages/sidebar-restart-main-ext` 包；`@local/sidebar-restart` 的发布文件包含 `restart-helper.js`，版本升至 `1.1.0`。
- 更新中英文 README、包内 `docs/DETAIL.md` 与版权说明。

## v1.0.1 — 2026-12-31

### Fixed

- Windows 安装脚本不再把 `@local/sidebar-restart-main-ext` 写入 `dsh.profile.bundles`。主进程扩展通过 `dsh.desktop.main` 加载，不提供 `dsh.bundle.patch`。
- 从 v1.0.0 升级时，安装脚本会自动移除 profile 中遗留的 `@local/sidebar-restart-main-ext` 错误注册。
- 安装完成提示改为纯 ASCII，避免 Windows PowerShell 5.1 将无 BOM 的 UTF-8 中文提示显示为乱码。

### Documentation

- 修正中文、英文安装说明，明确只有 `@local/sidebar-restart` 可以写入 `dsh.profile.bundles`。

### Changed

- 两个包及发布归档的版本号更新为 `1.0.1`；插件行为不变。

## v1.0.0 — 2026-12-30

- 首次发布：左侧导航栏「重启」入口、Host 重启请求路由与 Electron 主进程扩展。
