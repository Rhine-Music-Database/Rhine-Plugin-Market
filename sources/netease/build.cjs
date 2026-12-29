'use strict';

const fs = require('node:fs');
const path = require('node:path');

function withPlaylistPreview(source) {
    const defaultCount = 'n: 1e5,\n        s: query.s || 8';
    const collectionRequest = `const responseBody = await this.request(
      album ? "/album" : "/playlist/detail",
      {
        id: value.id
      },
      [200],
      valid
    );`;
    if (source.split(defaultCount).length !== 2 || source.split(collectionRequest).length !== 2) {
        throw new Error('网易云歌单首屏接入点与锁定基底不一致');
    }
    return source
        .replace(
            defaultCount,
            'n: Number.isSafeInteger(query.n) && query.n > 0 && query.n <= 100 ? query.n : 1e5,\n        s: query.s || 8',
        )
        .replace(
            collectionRequest,
            'const responseBody = await require("./playlist-preview.cjs").readCollectionDetail(value, ' +
                '(route, params) => this.request(route, params, [200], valid));',
        );
}

// The pinned compatibility bundle already contains both tunnel agents. Keep its original bytes verifiable.
function withPlaybackProxy(source) {
    const replaceOnce = (from, to) => {
        if (source.split(from).length !== 2) {
            throw new Error('网易云播放代理接入点与锁定基底不一致：' + from);
        }
        source = source.replace(from, to);
    };
    replaceOnce(
        'return transport.dispatch({ route, params, cookies: host.cookies(), diagnostics: host.diagnostics }).then(',
        'return require("./system-proxy.cjs").dispatch(process.platform, host, route, () => ' +
            'transport.dispatch({ route, params, cookies: host.cookies(), diagnostics: host.diagnostics })).then(',
    );
    replaceOnce(
        'const res = await axios2({\n        method: "POST",\n        url: APP_CONF.apiDomain + "/api/bsr/sk/get",',
        'const res = await rhinePlaybackPost(axios2, {\n        method: "POST",\n        url: APP_CONF.apiDomain + "/api/bsr/sk/get",',
    );
    replaceOnce(
        'axios2(settings).then(async (res) => {',
        '(uri === "/api/song/enhance/player/url/v1" && crypto2 === "xeapi" ' +
            '? rhinePlaybackPost(axios2, settings) : axios2(settings)).then(async (res) => {',
    );
    return source + `
function rhinePlaybackPost(axiosClient, config) {
  return require("./system-proxy.cjs").request(axiosClient, config, (proxy) =>
    proxy.protocol === "socks5h:"
      ? new (require_dist9().SocksProxyAgent)(proxy.href)
      : new (require_dist().HttpsProxyAgent)(proxy.href));
}
`;
}

// 保留罗马音解析，并为歌手分页和 MV 解析公开兼容基底的实现。
const exposeLegacy = {
    name: 'expose-legacy-netease-artist-songs',
    setup(build) {
        build.onLoad({ filter: /[/\\]legacy\.cjs$/ }, async (args) => {
            const source = await fs.promises.readFile(args.path, 'utf8');
            const contents = source.replace(
                /(?<!__rhineTmpdir \|\| )require\(["'](?:node:)?os["']\)\.tmpdir\(\)/g,
                '(globalThis.__rhineTmpdir || require("os").tmpdir())',
            );
            const lyricsExport = 'module2.exports = { parseLrc, parseWordLyrics, normalizeLyrics };';
            if (!contents.includes(lyricsExport)) {
                throw new Error('网易云兼容基底缺少歌词解析入口');
            }
            const withRomanization = contents.replace(
                lyricsExport,
                `module2.exports = {
    parseLrc,
    parseWordLyrics,
    normalizeLyrics: require('./romanization.cjs').withRomanization(normalizeLyrics, {
        parseLrc, parseWordLyrics, parseTags
    })
};`,
            );
            const exports = '\nmodule.exports = { ...module.exports, __rhine: {' +
                ' Api: API, request: (...args) => require_request()(...args), songItem: parse,' +
                ' axios: require_axios(),' +
                ' createProxyAgent: (proxy) => proxy.protocol === "socks5h:"' +
                ' ? new (require_dist9().SocksProxyAgent)(proxy.href)' +
                ' : new (require_dist().HttpsProxyAgent)(proxy.href) } };\n';
            return {
                contents: withPlaylistPreview(withPlaybackProxy(withRomanization)) + exports,
                loader: 'js',
                resolveDir: path.dirname(args.path),
            };
        });
        build.onResolve(
            {
                filter: /^@neteasecloudmusicapienhanced\/api\/(?:module\/(?:artist_songs|song_order_update|dj_hot|dj_program|dj_detail|dj_radio_hot|dj_catelist|relay_play_state_submit|playlist_update_playcount)\.js|util\/(?:ncbl\.js|config\.json))$/,
            },
            (args) => {
                const root = process.env.RHINE_PANEL_ROOT || process.cwd();
                return {
                    path: require.resolve(args.path, {
                        paths: [path.join(root, 'MusicBridge')],
                    }),
                };
            },
        );
    },
};

module.exports = { plugins: [exposeLegacy] };
