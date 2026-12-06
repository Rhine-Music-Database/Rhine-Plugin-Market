# 第三方开源组件与许可声明（Third-Party Notices）

本仓库（`Rhine-Music-Database/Rhine-Plugin-Market`）自维护的适配代码、构建脚本与文档原则上采用 [MIT License](LICENSE) 发布。

本仓库各插件在构建与分发过程中会打包或引用第三方开源组件；其中包含 **MPL-2.0** 与 **LGPL-3.0-only** 许可的组件。这些第三方组件各自保留其原始版权与许可条款，不因本仓库主许可为 MIT 而改变。每个插件目录下均随包提供对应的 `LICENSE`、`THIRD-PARTY-NOTICES.md`、`sbom.cdx.json` 及上游许可原文。

---

## 1. 通用组件（跨多个插件）

### LyricsKit（歌词格式归一化）

- **来源**：https://github.com/MxIris-LyricsX-Project/LyricsKit
- **锁定提交**：`bb255842eb8fe48880e15c23c0a7704599dd3504`
- **许可证**：`MPL-2.0`
- **使用范围**：全部四个插件（`netease`、`qq`、`kugou`、`bodian`）均打包了改编自 LyricsKit 的 `lyrics-format.cjs`（移植自 `LyricsCore/Lyrics.swift`、`LyricsCore/RegexPattern.swift` 及对应解析逻辑）。
- **源码与许可文件**：
  - 完整 MPL-2.0 许可文本随各插件分发于 `plugins/<id>/LyricsKit-LICENSE`。
  - 波点插件的可编辑源码位于本仓库 `sources/bodian/lyrics-format.cjs`；其余插件对应的可编辑源码位于主仓库 `Rhine-Music-Database` 的 `MusicBridge/lyrics-format.cjs`（来源元数据见 `MusicBridge/lyrics-source.json`）。
  - 依据 MPL-2.0 条款，该改编文件单独保留 MPL-2.0 许可，不影响仓库中其他自维护文件的 MIT 许可。

---

## 2. 按插件分列的第三方组件

### 2.1 网易云音乐插件（`plugins/netease`）

- **@neteasecloudmusicapienhanced/api** `4.41.1`
  - **来源**：https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced
  - **许可证**：`MIT`（`Copyright (c) 2013-2022 Binaryify`）
  - **使用方式**：构建时打包进 `plugins/netease/plugin.cjs`；其附带的 IP 分流数据保留于 `plugins/netease/data/china_ip_ranges.txt`。
  - **许可文件**：`plugins/netease/NeteaseCloudMusicApiEnhanced-LICENSE`
- **@neteasecloudmusicapienhanced/unblockmusic-utils** `0.4.5`
  - **来源**：https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced（`@neteasecloudmusicapienhanced/api` 的传递依赖）
  - **许可证**：`MIT`
  - **使用方式**：随上游 API 依赖打包进 `plugins/netease/plugin.cjs`。
- **@unblockneteasemusic/server** `0.28.0`
  - **来源**：https://github.com/UnblockNeteaseMusic/server
  - **许可证**：`LGPL-3.0-only`
  - **使用方式**：作为可选替代音源匹配组件（由 `@neteasecloudmusicapienhanced/unblockmusic-utils` 引入）打包进 `plugins/netease/plugin.cjs`，上游源码未做修改。
  - **许可与合规说明**：依据 LGPL-3.0-only 条款，`plugins/netease/` 随包附带 GNU GPL v3（`UnblockNeteaseMusic-COPYING`）与 GNU LGPL v3（`UnblockNeteaseMusic-COPYING.LESSER`）完整文本；完整上游源码可自上述仓库 `v0.28.0` 获取。
- **YesPlayMusic**（`auth.js` / `user.js`）
  - **来源**：https://github.com/qier222/YesPlayMusic
  - **锁定提交**：`df075cca247eab7bf8686155cb8cc9a1f4c7e271`
  - **许可证**：`MIT`（`Copyright (c) 2020-2023 qier222`）
  - **使用方式**：原样保留于 `plugins/netease/upstream/auth.js` 与 `plugins/netease/upstream/user.js`，校验摘要与版本记录见 `plugins/netease/upstream/source.json`。
  - **许可文件**：`plugins/netease/upstream/LICENSE`
- **jsdom** `24.1.3`（`xhr-sync-worker.js`）
  - **来源**：https://github.com/jsdom/jsdom
  - **许可证**：`MIT`
  - **使用方式**：作为上游 API 依赖打包进 `plugins/netease/plugin.cjs` 及独立 worker 文件 `plugins/netease/xhr-sync-worker.js`。
- **LyricsKit**（`MPL-2.0`）：见第 1 节，`plugins/netease/LyricsKit-LICENSE`。
- **其他传递依赖**：`plugins/netease/plugin.cjs` 同时打包了上游 API 所需的其他传递 npm 依赖（包括 `axios`、`crypto-js`、`express`、`node-forge` `1.4.0`（在 `BSD-3-Clause OR GPL-2.0` 中选用 `BSD-3-Clause`）、`ws`、`xml2js`、`qs`、`tough-cookie` 等），许可证分布为 `MIT`、`ISC`、`BSD-2-Clause`、`BSD-3-Clause`、`Apache-2.0`、`0BSD`、`MIT-0`。

### 2.2 QQ 音乐插件（`plugins/qq`）

- **@yakult-green-tea/qq-music-api** `3.3.5`
  - **来源**：https://github.com/yakult-green-tea/qq-music-api （基于 [Rain120/qq-music-api](https://github.com/Rain120/qq-music-api) 维护的社区 fork）
  - **锁定提交**：`3c182fa6544ddcdc907755ec35b7e394d28f9b82`
  - **许可证**：`MIT`（保留原作者 Rain120 及社区维护者 yakult-green-tea、chthollyphile、lantudou 署名）
  - **使用方式**：构建时打包进 `plugins/qq/plugin.cjs`，未修改上游协议实现。
  - **许可与署名文件**：`plugins/qq/qq-music-api-LICENSE`、`plugins/qq/qq-music-api-ATTRIBUTION.md`
- **LyricsKit**（`MPL-2.0`）：见第 1 节，`plugins/qq/LyricsKit-LICENSE`。
- **其他传递依赖**：`plugins/qq/plugin.cjs` 同时打包了上游 API 所需的传递 npm 依赖（`axios`、`koa`、`koa-bodyparser`、`koa-router`、`koa-static`、`ws`、`zod`、`@hapi/bourne`、`qs` 等），许可证为 `MIT`、`ISC`、`BSD-3-Clause`。

### 2.3 酷狗音乐插件（`plugins/kugou`）

- **MakcRe/KuGouMusicApi** `1.6.3`
  - **来源**：https://github.com/MakcRe/KuGouMusicApi/tree/795b67b58a050c4411bc12dd746118f5031ebf4c
  - **锁定提交**：`795b67b58a050c4411bc12dd746118f5031ebf4c`（锁定记录见 `sources/kugou/upstream.json`）
  - **许可证**：`MIT`（`Copyright (c) 2023 MakcRe`）
  - **使用方式**：由 `scripts/build-kugou.cjs` 静态打包实际使用的上游模块至 `plugins/kugou/plugin.cjs`。
  - **许可文件**：`plugins/kugou/KuGouMusicApi-LICENSE`
- **LyricsKit**（`MPL-2.0`）：见第 1 节，`plugins/kugou/LyricsKit-LICENSE`。
- **直接与传递运行依赖**（版本锁定于 `sources/kugou/package.json` 与 `sources/kugou/package-lock.json`）：
  - `axios` `1.21.0`（`MIT`）
  - `big-integer` `1.6.52`（`Unlicense`）
  - `crypto-js` `4.2.0`（`MIT`）
  - `node-forge` `1.4.4`（在 `BSD-3-Clause OR GPL-2.0` 中选用 `BSD-3-Clause`）
  - `pako` `2.2.0`（`MIT AND Zlib`）
  - `qrcode` `1.5.4`（`MIT`）
  - 其余传递依赖均为 `MIT`。

### 2.4 波点音乐插件（`plugins/bodian`）

- **amqsy/mygo-music-bodian**
  - **来源**：https://github.com/amqsy/mygo-music-bodian
  - **许可证**：`MIT`（`Copyright (c) 2026 mygo-music-bodian contributors`）
  - **使用方式**：`sources/bodian/` 中的接口路径、参数形态与字段映射以其公开实现为参考改写，保留原作者版权声明于 `plugins/bodian/LICENSE`。
- **LyricsKit**（`MPL-2.0`）：见第 1 节，`sources/bodian/lyrics-format.cjs` 与 `plugins/bodian/LyricsKit-LICENSE`。
- **说明**：`plugins/bodian/plugin.cjs` 仅使用 Node.js 内置模块与本仓库源码，不打包外部 npm 运行依赖，亦未复制任何 GPL / AGPL 项目的源码。

---

## 3. 平台与商标免责声明

本仓库中的所有插件均为**非官方第三方适配器**，与各音乐平台及其运营主体（包括但不限于网易云音乐、腾讯音乐娱乐集团 / QQ 音乐、酷狗音乐、北京酷我科技有限公司 / 波点音乐）无任何隶属、授权或背书关系。各平台名称、音质标识及相关商标归其各自权利人所有。

音质与播放能力取决于用户自身账号在对应平台的合法权限；本仓库及插件不提供音乐下载或绕过付费版权限制的服务。请遵守各平台用户协议并通过官方渠道支持正版。
