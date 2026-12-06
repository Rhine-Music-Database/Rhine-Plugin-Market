# Rhine Plugin Market

[Rhine-Music-Database](https://github.com/MikeQu223/Rhine-Music-Database) 的插件市场仓库。

客户端读取根目录 `index.json`。条目提供 `package` 时使用对应的 `.rhineplugin` 发布附件，旧条目仍可按文件清单安装。用户也可直接获取同一个附件，从插件管理页离线导入。

## 目录

```text
LICENSE                    # 本仓库自维护代码与文档的 MIT 许可
NOTICES.md                 # 仓库级第三方开源组件、许可边界与免责声明
index.json                 # 插件市场索引
docs/                      # 插件要求与适配文档
plugins/<id>/manifest.json
plugins/<id>/plugin.cjs
plugins/<id>/LICENSE
plugins/<id>/THIRD-PARTY-NOTICES.md
plugins/<id>/sbom.cdx.json
plugins/<id>/...
```

## 开发者文档

- [插件包要求](docs/PLUGIN-REQUIREMENTS.md)：manifest 字段、operation、统一模型、文件清单、验收项。
- [适配器开发指南](docs/ADAPTER-GUIDE.md)：从上游 API 包到 `plugin.cjs` 的完整流程、transport、
  归一化、登录、评论、测试与常见错误。
- [插件市场约定](docs/MARKETPLACE.md)：索引格式、安装流程、数据目录、启用/禁用/卸载。
- [案例：NetEase 插件](docs/CASE-NETEASE.md)：当前 `2.1.6` 插件的实际目录、manifest、transport、
  条目映射、评论和发布检查。

完整 Port/模型契约以主仓库 `MusicBridge/plugins/sdk/README.md`、`port.d.ts` 和
`manifest.schema.json` 为准。

## 新增插件

1. 在 `plugins/<id>/` 放入 `manifest.json`、`plugin.cjs` 和运行时文件。
2. 在 `index.json` 的 `plugins` 数组添加：

```json
{
    "id": "example",
    "name": "显示名称",
    "description": "一句话描述",
    "version": "1.0.0",
    "publisher": "发布者",
    "license": "MIT",
    "path": "plugins/example",
    "entry": { "file": "plugin.cjs" },
    "files": ["LICENSE", "THIRD-PARTY-NOTICES.md"]
}
```

`files` 必须列出运行所需的其他文件。新版 manifest 同时声明客户端版本范围，并记录入口及其他文件的大小和 SHA-256。文件摘要用于完整性检查，发布者身份由客户端单独显示。

## 打包与发布

在相邻的 Rhine Music Database 主仓库安装锁定的开发依赖，然后在本仓库执行以下命令。发布工作流使用 Node.js 26。

```bash
RHINE_RELEASE_CLIENT_VERSION=v1.3.26 node scripts/release-plugins.cjs build
```

脚本使用主仓 SDK 检查版本、依赖和 ZIP 完整性，生成的 `.rhineplugin` 直接放在 `plugins/` 下。打包时不会安装或运行插件。`RHINE_PANEL_ROOT` 可指定主仓目录。
GitHub Actions 中的 **Rhine plugin packages** 自动检出主仓 `main` 的最新提交。手动运行只需填写 `vMAJOR.MINOR.PATCH` 格式的 `release_tag` 和 `client_version`。必须从 `main` 运行并启用发布选项，工作流才会生成正式附件和市场索引候选；其他分支勾选发布会直接失败。发布者从 Actions 下载并核对候选后更新 `index.json`。
完整流程见[插件市场约定](docs/MARKETPLACE.md#6-打包与发布)。

## 酷狗插件

`sources/kugou/upstream.json` 锁定 KuGouMusicApi 版本和 Git 提交。构建脚本只打包插件实际使用的上游模块。
准备对应提交的干净工作树，保持上游工作树未安装依赖，并在市场仓库执行以下命令。

```bash
npm ci --prefix sources/kugou --ignore-scripts
node scripts/build-kugou.cjs /path/to/KuGouMusicApi
RHINE_TEST_LOOPBACK=1 node --test scripts/test-kugou.cjs
```

歌曲评论使用 `mixsongid`，楼层使用评论响应返回的 `special_child_id` 和评论 ID。
「热门」使用上游歌曲评论推荐流，「最新」使用歌曲首个上游评论分类的倒序。上游没有公开全量评论的实时排序参数。
“喜欢的歌曲”读取账号中 `is_def=2` 的官方“我喜欢”歌单，收藏和取消收藏也使用该歌单。取消时传入歌单内的 `fileid`。它只在“喜欢的歌曲”入口展示。歌单收藏使用源歌单信息，取消使用当前账号的副本 `listid`。创建歌单后回读个人歌单。云端列表尚未同步时，如果回执提供歌单 ID，插件会用该 ID 返回新条目供客户端显示。
收藏写入、每日推荐、个人歌单和扫码成功态需要实际账号验证。发布前分别在标准版与概念版验证，写入测试使用可清理的测试数据。

## 本地测试

```bash
RHINE_PLUGIN_MARKETPLACE_URL="file:///Users/mikequ/Desktop/RhineMarket/index.json" npm run build
```

或通过任意静态 HTTP 服务指向 `index.json`。

### 歌手歌曲分页插件的构建

网易云与 QQ 插件的适配层位于 `sources/`。其中 `legacy.cjs` 是原插件包的兼容基底，
构建时校验其摘要；新增的分页代码调用锁定的上游 API，不修改上游源码。构建脚本从相邻的
`RhineMusicPanel` 读取已安装的构建工具与锁定依赖，也可以通过 `RHINE_PANEL_ROOT` 指定目录：

```bash
node scripts/build-artist-plugins.cjs
node --test scripts/test-artist-plugins.cjs scripts/test-netease-lyrics.cjs
```

生成的 `plugins/<id>/plugin.cjs` 和 manifest 是市场运行时文件；`sources/` 不随插件下载。

## 客户端默认地址

客户端默认读取：

```text
https://raw.githubusercontent.com/Rhine-Music-Database/Rhine-Plugin-Market/main/index.json
```

也可用 `RHINE_PLUGIN_MARKETPLACE_URL` 覆盖。

## 许可与第三方声明

- 本仓库自维护的适配代码、构建脚本与文档采用 [MIT License](LICENSE)。
- 各插件实际打包或引用的第三方开源组件（包括 **MPL-2.0** 的 `LyricsKit` 改编歌词解析模块与网易云插件中 **LGPL-3.0-only** 的 `@unblockneteasemusic/server` 等）、锁定版本/提交、许可边界及平台免责声明，统一汇总于 [NOTICES.md](NOTICES.md)。
- 每个插件目录（`plugins/<id>/`）均随包分发独立的 `LICENSE`、`THIRD-PARTY-NOTICES.md`、`sbom.cdx.json` 及对应上游许可原文。

## 参考项目

- **[NeteaseCloudMusicApiEnhanced/api-enhanced](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced)**（MIT）：网易云音乐接入
- **[qier222/YesPlayMusic](https://github.com/qier222/YesPlayMusic)**（MIT）：网易云插件保留的登录/用户请求脚本
- **[UnblockNeteaseMusic/server](https://github.com/UnblockNeteaseMusic/server)**（LGPL-3.0-only）：网易云插件可选替代音源匹配依赖
- **[yakult-green-tea/qq-music-api](https://github.com/yakult-green-tea/qq-music-api)**（MIT，基于 [Rain120/qq-music-api](https://github.com/Rain120/qq-music-api)）：QQ 音乐接入
- **[MakcRe/KuGouMusicApi](https://github.com/MakcRe/KuGouMusicApi)**（MIT）：酷狗音乐标准版及概念版接入
- **[amqsy/mygo-music-bodian](https://github.com/amqsy/mygo-music-bodian)**（MIT）：波点音乐接入参考
- **[MxIris-LyricsX-Project/LyricsKit](https://github.com/MxIris-LyricsX-Project/LyricsKit)**（MPL-2.0）：歌词格式归一化模块（`lyrics-format.cjs`）改编来源
