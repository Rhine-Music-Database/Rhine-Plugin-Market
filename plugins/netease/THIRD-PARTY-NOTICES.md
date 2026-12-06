# 第三方开源组件声明（Third-Party Notices）

本插件是网易云音乐（NetEase Cloud Music）的非官方第三方适配器，与平台运营方无任何关联，未获其授权或认可。插件自维护代码按 `LICENSE`（MIT）发布；下列随包打包或分发的第三方组件各自保留其原始版权与许可条款。

## 上游与第三方组件

- **@neteasecloudmusicapienhanced/api** `4.41.1`（MIT，Copyright (c) 2013-2022 Binaryify）
  - 来源：https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced
  - 用途：搜索、详情、播放、歌词、登录、评论与写操作实现；构建时打包进 `plugin.cjs`，其附带的 IP 分流数据保留于 `data/china_ip_ranges.txt`。
  - 许可原文：`NeteaseCloudMusicApiEnhanced-LICENSE`
- **@neteasecloudmusicapienhanced/unblockmusic-utils** `0.4.5`（MIT）
  - 来源：https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced
  - 用途：替代音源辅助模块，作为 `@neteasecloudmusicapienhanced/api` 的传递依赖打包进 `plugin.cjs`。
- **@unblockneteasemusic/server** `0.28.0`（LGPL-3.0-only）
  - 来源：https://github.com/UnblockNeteaseMusic/server
  - 用途：可选替代音源匹配组件，原样打包进 `plugin.cjs`，未修改上游源码。
  - 许可原文：`UnblockNeteaseMusic-COPYING`（GNU GPL v3）与 `UnblockNeteaseMusic-COPYING.LESSER`（GNU LGPL v3）。完整上游源码可自上述仓库 `v0.28.0` 获取。
- **YesPlayMusic**（commit `df075cca247eab7bf8686155cb8cc9a1f4c7e271`，MIT，Copyright (c) 2020-2023 qier222）
  - 来源：https://github.com/qier222/YesPlayMusic
  - 用途：`upstream/auth.js` 与 `upstream/user.js` 原样保留，校验摘要与来源记录见 `upstream/source.json`。
  - 许可原文：`upstream/LICENSE`
- **LyricsKit**（commit `bb255842eb8fe48880e15c23c0a7704599dd3504`，MPL-2.0）
  - 来源：https://github.com/MxIris-LyricsX-Project/LyricsKit
  - 用途：改编自 LyricsKit 的歌词格式归一化模块（`lyrics-format.cjs`）打包进 `plugin.cjs`。可编辑源码位于主仓库 `Rhine-Music-Database` 的 `MusicBridge/lyrics-format.cjs`。
  - 许可原文：`LyricsKit-LICENSE`（该改编文件单独保留 MPL-2.0 许可）。
- **jsdom** `24.1.3`（MIT）
  - 来源：https://github.com/jsdom/jsdom
  - 用途：作为上游 API 依赖打包进 `plugin.cjs` 及同步 XHR 工作线程文件 `xhr-sync-worker.js`。
- **其他传递运行依赖**：`plugin.cjs` 同时打包了上游 API 所需的传递 npm 依赖（包括 `axios`、`crypto-js`、`express`、`node-forge` `1.4.0`（在 `BSD-3-Clause OR GPL-2.0` 中选用 `BSD-3-Clause`）、`ws`、`xml2js`、`qs`、`tough-cookie` 等），许可证分布为 `MIT`、`ISC`、`BSD-2-Clause`、`BSD-3-Clause`、`Apache-2.0`、`0BSD`、`MIT-0`。

## 平台声明

网易云音乐相关名称、标识与音质徽标归其各自权利人所有。音质与播放权限取决于用户自身账号的合法权益；本插件不提供音乐下载，请通过官方渠道支持正版。
