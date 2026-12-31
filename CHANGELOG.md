# Changelog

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
