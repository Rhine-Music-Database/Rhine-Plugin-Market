# 第三方开源组件声明（Third-Party Notices）

本插件是 QQ 音乐（QQ Music）的非官方第三方适配器，与腾讯音乐娱乐集团及平台运营方无任何关联，未获其授权或认可。插件自维护代码按 `LICENSE`（MIT）发布；下列随包打包或分发的第三方组件各自保留其原始版权与许可条款。

## 上游与第三方组件

- **@yakult-green-tea/qq-music-api** `3.3.5`（commit `3c182fa6544ddcdc907755ec35b7e394d28f9b82`，MIT）
  - 来源：https://github.com/yakult-green-tea/qq-music-api （基于 [Rain120/qq-music-api](https://github.com/Rain120/qq-music-api) 维护的社区 fork）
  - 用途：搜索、详情、歌单、扫码登录、账号与播放协议实现；构建时打包进 `plugin.cjs`，未修改上游实现。
  - 许可与署名原文：`qq-music-api-LICENSE`、`qq-music-api-ATTRIBUTION.md`
- **LyricsKit**（commit `bb255842eb8fe48880e15c23c0a7704599dd3504`，MPL-2.0）
  - 来源：https://github.com/MxIris-LyricsX-Project/LyricsKit
  - 用途：改编自 LyricsKit 的歌词格式归一化模块（`lyrics-format.cjs`）打包进 `plugin.cjs`。可编辑源码位于主仓库 `Rhine-Music-Database` 的 `MusicBridge/lyrics-format.cjs`。
  - 许可原文：`LyricsKit-LICENSE`（该改编文件单独保留 MPL-2.0 许可）。
- **其他传递运行依赖**：`plugin.cjs` 同时打包了上游 API 所需的传递 npm 依赖（包括 `axios`、`koa`、`koa-bodyparser`、`koa-router`、`koa-static`、`ws`、`zod`、`@hapi/bourne`、`qs` 等），许可证为 `MIT`、`ISC`、`BSD-3-Clause`。

## 平台声明

QQ 音乐相关名称、标识与音质徽标归其各自权利人所有。音质与播放权限取决于用户自身账号的合法权益；本插件不提供音乐下载，请通过官方渠道支持正版。
