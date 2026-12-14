'use strict';

const fs = require('node:fs');

// 仅暴露兼容基底中已打包的上游接口和原有映射，不改写上游实现。
function withCompletePlaylist(source) {
    const target = `const unreadable = (0, values_1.isDictionary)(response) && (0, values_1.numberOf)(response.code) === ANONYMOUS_UNREADABLE_CODE;
        const fallback = unreadable && disstid && readWithCredential ? await readAlgorithmicPlaylist(disstid, readWithCredential) : null;`;
    if (source.split(target).length !== 2) {
        throw new Error('QQ 歌单补全接入点与锁定基底不一致');
    }
    return source.replace(
        target,
        'const fallback = await require("./playlist.cjs").resolveSongListFallback(response, disstid, readWithCredential, readAlgorithmicPlaylist);',
    );
}

const exposeLegacy = {
    name: 'expose-legacy-qq-artist-songs',
    setup(build) {
        build.onLoad({ filter: /[/\\]legacy\.cjs$/ }, async (args) => {
            const source = await fs.promises.readFile(args.path, 'utf8');
            const contents = withCompletePlaylist(source.replace(
                /(?<!__rhineTmpdir \|\| )require\(["'](?:node:)?os["']\)\.tmpdir\(\)/g,
                '(globalThis.__rhineTmpdir || require("os").tmpdir())',
            ));
            const exports = '\nmodule.exports = { ...module.exports, __rhine: {' +
                ' Api: QQAPI, singerSongs: require_catalog3().singerSongsResult, songItem: qqItem } };\n';
            return { contents: contents + exports, loader: 'js', resolveDir: require('node:path').dirname(args.path) };
        });
    },
};

module.exports = { plugins: [exposeLegacy] };
