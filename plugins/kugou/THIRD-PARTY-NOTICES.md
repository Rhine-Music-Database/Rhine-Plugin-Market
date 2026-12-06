# 第三方开源组件声明（Third-Party Notices）

本插件是酷狗音乐（标准版 / 概念版）的非官方第三方适配器，与平台运营方无任何关联，未获其授权或认可。插件自维护代码按 `LICENSE`（MIT）发布；下列随包打包或分发的第三方组件各自保留其原始版权与许可条款。

## 上游与第三方组件

- **MakcRe/KuGouMusicApi** `1.6.3`（commit `795b67b58a050c4411bc12dd746118f5031ebf4c`，MIT，Copyright (c) 2023 MakcRe）
  - 来源：https://github.com/MakcRe/KuGouMusicApi/tree/795b67b58a050c4411bc12dd746118f5031ebf4c
  - 用途：静态打包实际使用的酷狗音乐 API 模块至 `plugin.cjs`；静态模块列表与适配层维护于本仓库 `sources/kugou/`，上游版本锁定于 `sources/kugou/upstream.json`。
  - 许可原文：`KuGouMusicApi-LICENSE`
- **LyricsKit**（commit `bb255842eb8fe48880e15c23c0a7704599dd3504`，MPL-2.0）
  - 来源：https://github.com/MxIris-LyricsX-Project/LyricsKit
  - 用途：改编自 LyricsKit 的歌词格式归一化模块（`lyrics-format.cjs`）打包进 `plugin.cjs`。可编辑源码位于主仓库 `Rhine-Music-Database` 的 `MusicBridge/lyrics-format.cjs`。
  - 许可原文：`LyricsKit-LICENSE`（该改编文件单独保留 MPL-2.0 许可）。
- **直接与传递运行依赖**（版本锁定于本仓库 `sources/kugou/package.json` 与 `sources/kugou/package-lock.json`）：
  - `axios` `1.21.0`（MIT）
  - `big-integer` `1.6.52`（Unlicense）
  - `crypto-js` `4.2.0`（MIT）
  - `node-forge` `1.4.4`（在 `BSD-3-Clause OR GPL-2.0` 中选用 `BSD-3-Clause`）
  - `pako` `2.2.0`（`MIT AND Zlib`）
  - `qrcode` `1.5.4`（MIT）
  - 其余传递依赖均为 `MIT`。

## 平台声明

酷狗音乐相关名称、标识与音质徽标归其各自权利人所有。音质与播放权限取决于用户自身账号的合法权益；本插件不提供音乐下载，请通过官方渠道支持正版。
