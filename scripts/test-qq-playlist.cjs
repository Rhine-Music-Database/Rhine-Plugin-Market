'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const panelRoot = path.resolve(process.env.RHINE_PANEL_ROOT || path.join(root, '..', 'RhineMusicPanel'));
const { validate } = require(path.join(panelRoot, 'MusicBridge', 'plugins', 'sdk', 'models.cjs'));
const { validatePluginDirectory } = require(path.join(panelRoot, 'MusicBridge', 'plugin-package.cjs'));
const { resolveSongListFallback } = require(path.join(root, 'sources', 'qq', 'playlist.cjs'));

function createQqPlugin(dispatch) {
    const manifestPath = path.join(root, 'plugins', 'qq', 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const entry = require(path.join(root, 'plugins', 'qq', 'plugin.cjs'));
    const host = {
        manifest,
        cookies: () => ({ qqmusic_session: 'fixture' }),
        acceptCookies: () => {},
        secretState: () => ({}),
        env: () => ({}),
    };
    const transport = {
        configure() {},
        dispatch,
    };
    return { manifest, instance: entry.create(host, { transport }) };
}

function rawSong(index, overrides = {}) {
    return {
        mid: 'song-' + index,
        name: '歌曲 ' + index,
        singer: [{ mid: 'artist-1', name: '歌手' }],
        album: { mid: 'album-1', name: '专辑' },
        interval: 200,
        ...overrides,
    };
}

test('QQ likedIDs 分页拉取超过 100 首喜欢歌曲并预热 songCache', async () => {
    const requests = [];
    const total = 250;
    const { instance } = createQqPlugin(async ({ route, params }) => {
        requests.push({ route, params });
        if (route !== '/qq/user/liked-songs') {
            throw new Error('不应发起额外请求：' + route);
        }
        const offset = Number(params.offset) || 0;
        const limit = Number(params.limit) || 100;
        const count = Math.max(0, Math.min(limit, total - offset));
        const songs = Array.from({ length: count }, (_, idx) => rawSong(offset + idx));
        return {
            body: {
                code: 200,
                songs,
                total,
                more: offset + count < total,
            },
            cookies: [],
        };
    });

    const ids = await instance.dispatchNative('likedIDs', ['user-1']);
    assert.equal(validate('likedIDs', ids), true);
    assert.equal(ids.length, total);
    assert.equal(ids[0], 'song-0');
    assert.equal(ids[249], 'song-249');
    assert.deepEqual(
        requests.map((entry) => entry.params.offset),
        [0, 100, 200],
    );

    const requestCountAfterLikedIDs = requests.length;
    const cachedSongs = await instance.dispatchNative('songs', [ids]);
    assert.equal(validate('songs', cachedSongs), true);
    assert.equal(cachedSongs.length, total);
    assert.equal(requests.length, requestCountAfterLikedIDs);
});

test('QQ likedIDs 遇到重复页或空页时安全停止', async () => {
    let repeatedCalls = 0;
    const repeatedPlugin = createQqPlugin(async () => {
        repeatedCalls += 1;
        return {
            body: {
                code: 200,
                songs: [rawSong(1), rawSong(2)],
                total: 999,
                more: true,
            },
            cookies: [],
        };
    });
    const repeatedIds = await repeatedPlugin.instance.dispatchNative('likedIDs', ['user-1']);
    assert.deepEqual(repeatedIds, ['song-1', 'song-2']);
    assert.equal(repeatedCalls, 2);

    let emptyCalls = 0;
    const emptyPlugin = createQqPlugin(async () => {
        emptyCalls += 1;
        return {
            body: {
                code: 200,
                songs: [],
                total: 100,
                more: true,
            },
            cookies: [],
        };
    });
    const emptyIds = await emptyPlugin.instance.dispatchNative('likedIDs', ['user-1']);
    assert.deepEqual(emptyIds, []);
    assert.equal(emptyCalls, 1);
});

test('QQ 自建歌单 detail 分页读取超过 100 首并按原始条数推进游标', async () => {
    const offsets = [];
    const totalRaw = 205;
    const { instance } = createQqPlugin(async ({ route, params }) => {
        assert.equal(route, '/qq/user/playlist-detail');
        const offset = Number(params.offset) || 0;
        offsets.push(offset);
        const limit = Number(params.limit) || 100;
        const count = Math.max(0, Math.min(limit, totalRaw - offset));
        const songs = Array.from({ length: count }, (_, idx) => {
            const globalIndex = offset + idx;
            // 第一页第 10 项缺少 mid，应被过滤，但游标仍按原始条数 100 推进。
            if (globalIndex === 10) {
                return { name: '无效曲目' };
            }
            return rawSong(globalIndex);
        });
        return {
            body: {
                code: 200,
                songs,
                total: totalRaw,
                more: offset + count < totalRaw,
            },
            cookies: [],
        };
    });

    const ref = {
        provider: 'qq',
        kind: 'playlist',
        id: 'owned-1',
        key: 'qq:playlist:owned-1',
        title: '自建大歌单',
        artist: '',
        artists: [],
        owned: true,
    };
    const result = await instance.dispatchNative('detail', [ref]);
    assert.equal(validate('detail', result), true);
    assert.deepEqual(offsets, [0, 100, 200]);
    assert.equal(result[1].length, 204);
    assert.deepEqual(
        result[2],
        result[1].map((song) => song.id),
    );
    assert.equal(result[0].trackCount, totalRaw);
});

test('QQ 公开歌单 detail 返回完整曲目与有序 ID 列表', async () => {
    const songlist = Array.from({ length: 150 }, (_, idx) => rawSong(idx));
    const { instance } = createQqPlugin(async ({ route, params }) => {
        assert.equal(route, '/qq/getSongListDetail');
        assert.equal(params.disstid, 'public-1');
        return {
            body: {
                code: 200,
                response: {
                    code: 0,
                    cdlist: [
                        {
                            desc: '歌单简介',
                            total_song_num: 150,
                            songlist,
                        },
                    ],
                },
            },
            cookies: [],
        };
    });

    const ref = {
        provider: 'qq',
        kind: 'playlist',
        id: 'public-1',
        key: 'qq:playlist:public-1',
        title: '公开歌单',
        artist: '',
        artists: [],
        owned: false,
    };
    const result = await instance.dispatchNative('detail', [ref]);
    assert.equal(validate('detail', result), true);
    assert.equal(result[0].description, '歌单简介');
    assert.equal(result[0].trackCount, 150);
    assert.equal(result[1].length, 150);
    assert.deepEqual(
        result[2],
        songlist.map((song) => song.mid),
    );
});

test('resolveSongListFallback 在匿名不可读或截断时补全歌单', async () => {
    // code === 10 -> 使用凭证回退
    let calls = 0;
    const fallbackResult = { code: 0, cdlist: [{ total_song_num: 120, songlist: Array(120).fill({ mid: 'x' }) }] };
    const onCode10 = await resolveSongListFallback(
        { code: 10 },
        '1001',
        async () => ({}),
        async () => {
            calls += 1;
            return fallbackResult;
        },
    );
    assert.equal(calls, 1);
    assert.equal(onCode10, fallbackResult);

    // code === 0 且 total_song_num > songlist.length -> 回退返回更多曲目时采用回退结果
    calls = 0;
    const onTruncatedBetter = await resolveSongListFallback(
        { code: 0, cdlist: [{ total_song_num: 120, songlist: Array(50).fill({ mid: 'a' }) }] },
        '1002',
        async () => ({}),
        async () => {
            calls += 1;
            return fallbackResult;
        },
    );
    assert.equal(calls, 1);
    assert.equal(onTruncatedBetter, fallbackResult);

    // code === 0 且回退未带来更多曲目或失败 -> 保留匿名结果 (返回 null)
    const onTruncatedSame = await resolveSongListFallback(
        { code: 0, cdlist: [{ total_song_num: 120, songlist: Array(50).fill({ mid: 'a' }) }] },
        '1003',
        async () => ({}),
        async () => ({ code: 0, cdlist: [{ total_song_num: 120, songlist: Array(50).fill({ mid: 'a' }) }] }),
    );
    assert.equal(onTruncatedSame, null);

    const onTruncatedFailed = await resolveSongListFallback(
        { code: 0, cdlist: [{ total_song_num: 120, songlist: Array(50).fill({ mid: 'a' }) }] },
        '1004',
        async () => ({}),
        async () => null,
    );
    assert.equal(onTruncatedFailed, null);

    // code === 0 且歌单已完整 -> 不调用凭证回退
    let completeCalls = 0;
    const onComplete = await resolveSongListFallback(
        { code: 0, cdlist: [{ total_song_num: 50, songlist: Array(50).fill({ mid: 'a' }) }] },
        '1005',
        async () => ({}),
        async () => {
            completeCalls += 1;
            return fallbackResult;
        },
    );
    assert.equal(completeCalls, 0);
    assert.equal(onComplete, null);
});

test('QQ manifest 声明 likedIDs 模型并通过目录包校验', async () => {
    const qqDir = path.join(root, 'plugins', 'qq');
    const manifest = JSON.parse(fs.readFileSync(path.join(qqDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.library.likedModel, 'likedIDs');
    assert.equal(manifest.operations.likedIDs, true);
    assert.equal(manifest.cache.ttlByOperation.likedIDs, 60);
    await validatePluginDirectory(qqDir);
});
