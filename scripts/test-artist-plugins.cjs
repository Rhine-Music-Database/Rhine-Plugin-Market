'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const panelRoot = path.resolve(process.env.RHINE_PANEL_ROOT || path.join(root, '..', 'RhineMusicPanel'));
const { validate } = require(path.join(panelRoot, 'MusicBridge', 'plugins', 'sdk', 'models.cjs'));

function plugin(id, artistSongs, artistRequest, artistFetcher, transportDispatch) {
    const manifest = require(path.join(root, 'plugins', id, 'manifest.json'));
    const entry = require(path.join(root, 'plugins', id, 'plugin.cjs'));
    const cookies = [];
    const host = {
        manifest,
        cookies: () => ({ MUSIC_U: 'fixture', qqmusic_session: 'excluded' }),
        acceptCookies: (value) => cookies.push(value),
        secretState: () => ({}),
        env: () => ({}),
    };
    const transport = {
        configure() {},
        dispatch: transportDispatch || (async () => {
            return { body: { code: 200 }, cookies: [] };
        }),
    };
    return { instance: entry.create(host, { artistSongs, artistRequest, artistFetcher, transport }), cookies };
}

test('QQ 使用打包的上游接口构建歌手歌曲请求', async () => {
    let observed;
    const source = plugin('qq', undefined, undefined, async (url, options) => {
        observed = { url, payload: JSON.parse(options.body) };
        const songInfo = { mid: 'song1', name: '歌曲', singer: [], album: {} };
        return new Response(JSON.stringify({
            code: 0,
            req_0: { code: 0, data: { songList: [{ songInfo }], totalNum: 1 } },
        }), { status: 200 });
    });
    const page = await source.instance.dispatchNative('trackPage', [{ kind: 'artist', id: 'artist1' }, 0]);
    assert.equal(validate('trackPage', page), true);
    assert.equal(observed.payload.req_0.module, 'musichall.song_list_server');
    assert.equal(observed.payload.req_0.method, 'GetSingerSongList');
    assert.equal(observed.payload.req_0.param.number, 30);
    assert.equal(observed.payload.req_0.param.begin, 0);
    assert.equal(page.items[0].id, 'song1');
    assert.equal(page.more, false);
});

test('网易使用锁定的上游模块生成歌手歌曲请求', async () => {
    let observed;
    const source = plugin('netease', undefined, async (url, data, options) => {
        observed = { url, data, options };
        return { status: 200, body: { code: 200, songs: [], more: false }, cookie: [] };
    });
    const page = await source.instance.dispatchNative('trackPage', [{ kind: 'artist', id: '8' }, 100]);
    assert.equal(validate('trackPage', page), true);
    assert.equal(observed.url, '/api/v1/artist/songs');
    assert.equal(observed.data.id, '8');
    assert.equal(observed.data.offset, 100);
    assert.equal(observed.data.limit, 100);
    assert.equal(observed.options.cookie.MUSIC_U, 'fixture');
});

test('网易分页使用完整歌曲接口并保留原始游标', async () => {
    const calls = [];
    const source = plugin('netease', async (query) => {
        calls.push(query);
        const songs = query.offset === 0
            ? [{ id: 1, name: '第一首', ar: [{ id: 8, name: '歌手' }] }, { id: null }]
            : [{ id: 2, name: '最后一首', ar: [] }];
        return { status: 200, body: { code: 200, songs, more: query.offset === 0 }, cookie: ['a=b'] };
    });
    const first = await source.instance.dispatchNative('trackPage', [{ kind: 'artist', id: '8' }, 0]);
    const last = await source.instance.dispatchNative('trackPage', [{ kind: 'artist', id: '8' }, first.rawCount]);
    assert.equal(validate('trackPage', first), true);
    assert.equal(validate('trackPage', last), true);
    assert.equal(first.rawCount, 2);
    assert.equal(first.items.length, 1);
    assert.equal(first.more, true);
    assert.equal(last.more, false);
    assert.deepEqual(calls.map((value) => value.offset), [0, 2]);
    assert.equal(calls[0].limit, 100);
    assert.equal(calls[0].cookie.qqmusic_session, undefined);
    assert.equal(source.cookies.length, 2);
});

test('QQ 歌手歌曲按上游 30 首分页并转换统一模型', async () => {
    const calls = [];
    const source = plugin('qq', async (query) => {
        calls.push(query);
        const size = query.offset === 0 ? 30 : 1;
        const songs = Array.from({ length: size }, (_, index) => ({
            mid: 'song' + (query.offset + index),
            name: '歌曲',
            singer: [{ mid: 'artist1', name: '歌手' }],
            album: { mid: 'album1', name: '专辑' },
        }));
        return { status: 200, body: { code: 200, songs, total: 31, more: query.offset === 0 } };
    });
    const first = await source.instance.dispatchNative('trackPage', [{ kind: 'artist', id: 'artist1' }, 0]);
    const last = await source.instance.dispatchNative('trackPage', [{ kind: 'artist', id: 'artist1' }, 30]);
    assert.equal(validate('trackPage', first), true);
    assert.equal(validate('trackPage', last), true);
    assert.equal(first.rawCount, 30);
    assert.equal(first.items.length, 30);
    assert.equal(last.rawCount, 1);
    assert.equal(last.more, false);
    assert.deepEqual(calls.map((value) => value.offset), [0, 30]);
    assert.equal(calls[0].limit, 30);
});

test('上游缺少可靠分页信息时不冒充完整结果', async () => {
    const netease = plugin('netease', async () => ({ status: 200, body: { code: 200, songs: [] } }));
    const qq = plugin('qq', async () => ({
        status: 200,
        body: { code: 200, songs: [{ mid: 'song1', name: '歌曲' }], total: 100, more: true },
    }));
    for (const source of [netease, qq]) {
        const page = await source.instance.dispatchNative('trackPage', [{ kind: 'artist', id: '1' }, 0]);
        assert.equal(page.incomplete, true);
        assert.equal(page.rawCount, 0);
    }
});

test('拒绝未声明操作与非歌手分页', async () => {
    const source = plugin('qq', async () => { throw new Error('不应发起请求'); });
    await assert.rejects(source.instance.dispatchNative('trackPage', [{ kind: 'album', id: '1' }, 0]));
});

test('原有详情操作仍由兼容基底处理', async () => {
    for (const id of ['netease', 'qq']) {
        const source = plugin(id);
        const ref = {
            provider: id,
            kind: 'artist',
            id: '8',
            key: id + ':artist:8',
            title: '歌手',
            artist: '',
            artists: [],
        };
        const detail = await source.instance.dispatchNative('detail', [ref]);
        assert.equal(validate('detail', detail), true);
        assert.equal(detail[0].id, '8');
    }
});

test('网易云允许排练分析并保留播放响应中的试听限制', async () => {
    const { capabilities } = require('../plugins/netease/manifest.json');
    assert.equal(capabilities.rehearsalAnalysis, true);
    assert.equal(validate('capabilities', capabilities), true);
    const song = { provider: 'netease', kind: 'song', id: '123' };
    for (const freeTrialInfo of [null, { start: 0, end: 30 }]) {
        const { instance } = plugin('netease', undefined, undefined, undefined, async ({ route, params }) => {
            assert.equal(route, '/song/url/v1');
            assert.equal(params.unblock, 'false');
            const track = { id: 123, url: 'https://m1.music.126.net/track.mp3', level: 'standard', freeTrialInfo };
            return { body: { code: 200, data: [track] }, cookies: [] };
        });
        const audio = await instance.dispatchNative('playback', [song, 'standard', false]);
        assert.equal(validate('playback', audio), true);
        assert.deepEqual(audio.freeTrialInfo, freeTrialInfo);
    }
});

test('网易云歌单首屏保留完整有序 ID 并沿用普通详情默认值', async () => {
    const requests = [];
    const tracks = Array.from({ length: 60 }, (_, index) => ({ id: index + 1, name: '歌曲', ar: [] }));
    const ref = { provider: 'netease', kind: 'playlist', id: '123', key: 'netease:playlist:123', title: '歌单' };
    const { instance } = plugin('netease', undefined, undefined, undefined, async ({ route, params }) => {
        assert.equal(route, '/playlist/detail');
        requests.push(params.n);
        return {
            body: {
                code: 200,
                playlist: {
                    id: 123, name: '歌单', trackCount: tracks.length,
                    tracks: tracks.slice(0, params.n),
                    trackIds: tracks.map(({ id }) => ({ id })),
                },
            },
            cookies: [],
        };
    });
    const first = await instance.dispatchNative('detail', [{ ...ref, archiveTrackLimit: 48 }]);
    const normal = await instance.dispatchNative('detail', [ref]);
    assert.equal(validate('detail', first), true);
    assert.deepEqual(requests, [48, undefined]);
    assert.deepEqual(first[1], normal[1].slice(0, 48));
    assert.deepEqual(first[2], normal[2]);
    assert.equal(normal[1].length, 60);
    assert.equal(first[2].length, 60);
});

test('网易云歌单首屏遇到缺失或乱序索引时回退普通详情', async () => {
    const tracks = [{ id: 1, name: '甲' }, { id: 2, name: '乙' }, { id: 3, name: '丙' }];
    const ref = { provider: 'netease', kind: 'playlist', id: '123', key: 'netease:playlist:123', title: '歌单' };
    for (const invalidIds of [[{ id: 1 }], [null, { id: 2 }, { id: 3 }], [{ id: 2 }, { id: 1 }, { id: 3 }]]) {
        const requests = [];
        const { instance } = plugin('netease', undefined, undefined, undefined, async ({ params }) => {
            requests.push(params.n);
            return {
                body: {
                    code: 200,
                    playlist: {
                        id: 123, name: '歌单', trackCount: tracks.length,
                        tracks: tracks.slice(0, params.n),
                        trackIds: params.n ? invalidIds : tracks.map(({ id }) => ({ id })),
                    },
                },
                cookies: [],
            };
        });
        const result = await instance.dispatchNative('detail', [{ ...ref, archiveTrackLimit: 2 }]);
        assert.deepEqual(requests, [2, undefined]);
        assert.equal(validate('detail', result), true);
        assert.deepEqual(result[2], ['1', '2', '3']);
    }
});
