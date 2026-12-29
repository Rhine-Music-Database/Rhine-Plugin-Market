'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const route = '/playlist/tracks/order';
const hashes = ['A', 'B', 'C'].map((letter) => letter.repeat(32));

function fixture(provider, options = {}) {
    const manifest = require('../plugins/' + provider + '/manifest.json');
    assert.equal(manifest.capabilities.playlistManagement.reorderPlaylistTracks, true);
    const netease = provider === 'netease';
    const expected = netease ? ['1', '2', '3'] : hashes;
    const ids = [expected[1], expected[2], expected[0]];
    const pid = netease ? '77' : 'collection_3_42_2_0';
    const values = { uid: '42', pid, expected, ids };
    const writes = [];
    const host = {
        manifest,
        cookies: () => ({ MUSIC_U: 'mock', __kugou: { userid: 42, token: 'mock' } }),
        acceptCookies() {},
    };
    const body = (data) => ({ body: { code: 200, data } });
    const transport = {
        async dispatch({ route, params, internal }) {
            if (route === '/playlist/detail') {
                assert.equal(params.id, pid);
                return {
                    body: {
                        code: 200,
                        playlist: {
                            id: 77,
                            name: 'Mine',
                            creator: { userId: options.other ? 43 : 42 },
                            tracks: [1, 2, 3].map((id) => ({ id, name: 'Track ' + id })),
                            trackCount: 3,
                            trackIds: [1, 2, 3].map((id) => ({ id })),
                        },
                    },
                };
            }
            if (route === '/kugou/user/playlist') {
                return body({
                    info: [
                        { name: 'Mine', type: options.other ? 1 : 0, listid: 2, global_collection_id: pid },
                    ],
                });
            }
            if (route === '/kugou/playlist/track/all/new') {
                return body({
                    list_info: { name: 'Mine', global_collection_id: pid },
                    list_ver: options.noVersion ? undefined : 19,
                    songs: hashes.map((hash, i) => ({
                        hash,
                        audio_name: 'Track ' + i,
                        fileid: options.duplicate ? 10 : i + 10,
                    })),
                    total: 3,
                });
            }
            assert.equal(route, '/kugou/playlist/tracks/sort');
            assert.equal(internal, true);
            writes.push(params);
            return options.reject ? { body: { code: 403, message: 'Denied' } } : body({});
        },
    };
    const plugin = require('../plugins/' + provider + '/plugin.cjs').create(host, {
        transport,
        async orderRequest(url, data, config) {
            assert.equal(url, '/api/playlist/manipulate/tracks');
            assert.equal(config.cookie.MUSIC_U, 'mock');
            assert.equal(config.cookie.__kugou, undefined);
            writes.push(data);
            return { status: 200, body: { code: options.reject ? 403 : 200 } };
        },
    });
    return {
        writes,
        values,
        detail: () =>
            plugin.dispatchNative('detail', [
                { id: pid, kind: 'playlist', creatorID: '42', owned: true, listid: '2', listType: 0 },
            ]),
        run: (patch = {}) => plugin.dispatchNative('mutate', [route, { ...values, ...patch }]),
    };
}

for (const provider of ['netease', 'kugou']) {
    test(provider + ' submits one native reorder with the full sequence', async () => {
        const { detail, run, writes, values } = fixture(provider);
        const [playlist, songs, ids] = await detail();
        assert.equal(playlist.creatorID, values.uid);
        assert.equal(playlist.id, values.pid);
        const expected = ids.length ? ids : songs.map((song) => song.id);
        assert.deepEqual(expected, values.expected);
        assert.deepEqual(await run({ expected }), { applied: true });
        assert.deepEqual(writes, [
            provider === 'netease'
                ? { pid: '77', trackIds: '[2,3,1]', op: 'update' }
                : { listid: 2, list_ver: 19, type: 0, data: '11|0,12|1,10|2' },
        ]);
    });
    test(
        provider + ' rejects stale, incomplete, duplicate and foreign playlists before writing',
        async () => {
            const { run, values, writes } = fixture(provider);
            await assert.rejects(run({ expected: values.ids }));
            await assert.rejects(run({ ids: values.ids.slice(1) }));
            await assert.rejects(run({ ids: [values.ids[0], values.ids[0], values.ids[1]] }));
            await assert.rejects(run({ ids: [values.ids[0], values.ids[1], '999'] }));
            assert.equal(writes.length, 0);
            const other = fixture(provider, { other: true });
            await assert.rejects(other.run());
            assert.equal(other.writes.length, 0);
        },
    );
    test(provider + ' never retries rejected writes', async () => {
        const { run, writes } = fixture(provider, { reject: true });
        await assert.rejects(run());
        assert.equal(writes.length, 1);
    });
}

test('kugou requires version and distinct cloud file IDs', async () => {
    for (const options of [{ noVersion: true }, { duplicate: true }]) {
        const { run, writes } = fixture('kugou', options);
        await assert.rejects(run());
        assert.equal(writes.length, 0);
    }
});
