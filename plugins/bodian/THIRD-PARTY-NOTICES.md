# 第三方开源组件声明（Third-Party Notices）

本插件是波点音乐（Bodian）的非官方第三方适配器，与平台运营方无任何关联，未获其授权或认可。插件自维护代码按 `LICENSE`（MIT）发布；下列引用或打包的第三方组件各自保留其原始版权与许可条款。

## 上游与第三方组件

- **amqsy/mygo-music-bodian**（MIT，Copyright (c) 2026 mygo-music-bodian contributors）
  - 来源：https://github.com/amqsy/mygo-music-bodian
  - 用途：本插件 `sources/bodian/` 中的接口路径、参数形态与字段映射以其公开实现为参考改写，并在 `LICENSE` 中保留原作者版权声明。
- **LyricsKit**（commit `bb255842eb8fe48880e15c23c0a7704599dd3504`，MPL-2.0）
  - 来源：https://github.com/MxIris-LyricsX-Project/LyricsKit
  - 用途：改编自 LyricsKit 的 `sources/bodian/lyrics-format.cjs` 在构建时打包进 `plugin.cjs`，用于把 LRC 归一化为 Rhine 歌词文档。
  - 许可原文：`LyricsKit-LICENSE`（该改编文件单独保留 MPL-2.0 许可，可编辑源码位于本仓库 `sources/bodian/lyrics-format.cjs`）。
- **其他说明**：`plugin.cjs` 仅使用 Node.js 内置模块与本仓库源码，未打包外部 npm 运行依赖；本仓库未复制任何 GPL / AGPL 项目的源码。

## 平台声明

波点音乐由北京酷我科技有限公司运营。使用本插件接入其服务可能违反平台用户协议；插件默认关闭任何绕过账号权限的通道，未登录时只使用官方匿名试听能力。请通过官方渠道支持正版。
