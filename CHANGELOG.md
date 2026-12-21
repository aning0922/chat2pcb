# Changelog / 版本记录

## [0.12.0-alpha.3](docs/releases/0.12.0-alpha.3.md) · 2026-12-21

- Follow one ATtiny404 design from [offline planning](README.md#quick-start) to [native verification](docs/first-board.md). The runtime includes the same gallery as the repository.
- Inspect the [shared I²C routing changes](docs/validation.md#routing-example) at the same scale, with the change in vias, board length and ground coverage.
- Simplify local review reports and verify optional package data against the pinned archive. No changes to the circuit planner, routing algorithms or MCP schemas.

新版中英文教程以同一块双层面板为例，展示实际原理图、布线和复核结果。已有用户请在新目录执行所选客户端的 setup 命令。

## [0.12.0-alpha.2](docs/releases/0.12.0-alpha.2.md) · 2026-12-17

CopperBrief became Chat2PCB. The repository, plugin display names and download links changed. The `jlc-eda` launcher, plugin ID and client profiles remain compatible.

项目更名为 Chat2PCB，原有命令和插件标识继续使用。

## [0.12.0-alpha.1](docs/releases/0.12.0-alpha.1.md) · 2026-12-17

Added the two-layer planner, native work copies, manufacturing checks and per-client setup. Updated the MCP SDK and validation dependencies. [Dependency notes](docs/dependency-security.md)

支持低压双层板试算、原生副本、制造文件复核和独立客户端配置。

## [0.11.0-alpha.3](docs/releases/0.11.0-alpha.3.en.md) · 2026-10-10

Early JLCEDA Pro plugin preview with archive handling and dependency fixes. Use the current version for new projects. [中文版本说明](docs/releases/0.11.0-alpha.3.zh-CN.md)
