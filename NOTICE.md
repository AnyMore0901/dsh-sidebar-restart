# NOTICE / 版权与第三方说明

## 本项目版权

- 项目：dsh-sidebar-restart（DeepSeek Harness 桌面版左侧重启入口插件）
- 版权所有：Copyright © 2026 AnyMore0901 and contributors
- 许可证：[MIT License](./LICENSE)
- 仓库：<https://github.com/AnyMore0901/dsh-sidebar-restart>

本项目为独立第三方插件，**并非 DeepSeek 官方产品**，与 DeepSeek / DeepSeek Harness 官方无隶属或背书关系。

## 依赖与相关项目

- [DeepSeek Harness](https://github.com/deepseek-ai) — 宿主应用，提供 `sidebar.panellist` 插槽、Host `webServer` 与插件 bundle 机制；本项目仅调用其插件接口，未包含或修改其源代码，也不依赖 `dsh.desktop.main` 扩展。
- [React](https://react.dev/) — 客户端运行时由宿主提供，本项目未打包 React 源码；React 依其 MIT 许可证分发，版权归 Meta Platforms, Inc. 及其关联方所有。
- Node.js 内置模块（`node:child_process`、`node:fs`、`node:os`、`node:path`、`node:url`）— Host 插件与分离的重启辅助脚本使用；进程清单查询使用 Windows 自带 PowerShell 或 POSIX `ps`。

## 商标

DeepSeek、DeepSeek Harness 及相关名称/标识为其各自权利人的商标或注册商标；本仓库仅在说明兼容性时作指称性使用，不主张任何权利。

## 免责声明

按 MIT 许可证，本软件按「现状」提供，不附带任何明示或默示担保。插件会强制重启应用进程且不提供保存提示，使用前请保存未提交的工作内容。
