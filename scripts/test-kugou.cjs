'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const manifest = require('../plugins/kugou/manifest.json');
const { create } = require('../plugins/kugou/plugin.cjs');
const panel = process.env.RHINE_PANEL_ROOT || path.resolve(__dirname, '../../RhineMusicPanel');
const { assertValid } = require(path.join(panel, 'MusicBridge/plugins/sdk/models.cjs'));

const HASH = 'B3A52A7A958BF0AED0EBFBA2E9A818B7';
const LIST = 'collection_3_70_12_0';
const FAVORITE = 'collection_3_42_1_0';
const OWN = 'collection_3_42_2_0';
const row = { hash: HASH, audio_name: '晴天', album_id: 966846, album_audio_id: 32100650, fileid: 777 };
const favorite = { name: '改过名的喜欢歌单', type: 0, listid: 1, is_def: 2, global_collection_id: FAVORITE };
const defaultFavorite = {
    name: '默认收藏',
    type: 0,
    listid: 4,
    is_def: 1,
    global_collection_id: 'collection_3_42_4_0',
};
const owned = {
    name: '自建歌单',
    type: 0,
    listid: 2,
    global_collection_id: OWN,
    sort: 9,
    tags: '流行',
    intro: '简介',
};
const collect = {
    name: '收藏歌单',
    type: 1,
    listid: 3,
    global_collection_id: 'collection_3_42_3_0',
    list_create_gid: LIST,
};
const accountLists = {
    data: { list_count: 3, collect_count: 2, total_ver: 27, info: [favorite, owned, collect] },
};
const song = {
    provider: 'kugou',
    kind: 'song',
    id: HASH,
    key: 'kugou:song:' + HASH.toLowerCase(),
    title: '晴天',
    artist: '周杰伦',
    artists: [],
    albumAudioID: '32100650',
    albumID: '966846',
};
const comment = {
    id: 777,
    user_name: '昵称',
    content: '评论',
    special_child_id: 20505418,
    user_id: 73,
    addtime: '2026-01-01 12:00:00',
    reply_num: 17,
    like: { count: 32 },
};

function fixture(...responses) {
    const used = [];
    const secret = {};
    const plugin = create(
        {
            manifest,
            cookies: () => ({ __kugou: { token: 'test-token', userid: 42 } }),
            acceptCookies() {},
            delay(milliseconds, callback) {
                callback();
            },
            secretState: () => secret,
        },
        {
            transport: {
                async dispatch(message) {
                    const expected = responses.shift();
                    assert.ok(expected, '额外请求 ' + message.route);
                    const [route, params, body, internal = false] = expected;
                    used.push(message.route);
                    assert.equal(message.route, '/kugou' + route);
                    assert.deepEqual(message.params, params);
                    assert.equal(message.internal, internal);
                    return { body: { code: 200, ...body } };
                },
            },
        },
    );
    return {
        async run(operation, ...args) {
            const result = assertValid(operation, await plugin.dispatchNative(operation, args));
            assert.equal(responses.length, 0, '预期请求未被调用 ' + used.join(', '));
            return result;
        },
    };
}

test('四类搜索使用上游 type，按 native offset 请求下一页', async () => {
    const samples = {
        song: ['song', { ...row, hash: HASH.toLowerCase() }],
        album: ['album', { albumid: 11, albumname: '专辑', singer: '歌手' }],
        artist: ['author', { AuthorId: 11, AuthorName: '歌手' }],
        playlist: ['special', { global_collection_id: LIST, specialname: '歌单.mix' }],
    };
    for (const [kind, [type, sample]] of Object.entries(samples)) {
        const { run } = fixture([
            '/search',
            { keywords: '词', type, page: 2, pagesize: 30 },
            {
                data: { lists: [sample, null], total: 32 },
            },
        ]);
        const page = await run('search', '词', kind, 30);
        assert.equal(page.items.length, 1);
        assert.equal(page.items[0].kind, kind);
        assert.equal(page.rawCount, 2);
        assert.equal(page.more, false);
        if (kind === 'song') {
            assert.equal(page.items[0].id, HASH);
        }
        if (kind === 'playlist') {
            assert.equal(page.items[0].title, '歌单.mix');
        }
    }
});

test('搜索建议读取 RecordDatas 的 HintInfo', async () => {
    const { run } = fixture([
        '/search/suggest',
        { keywords: '晴' },
        {
            data: [{ RecordDatas: [{ HintInfo: ' 晴天 ' }, {}] }],
        },
    ]);
    assert.deepEqual(await run('suggest', '晴'), ['晴天']);
});

test('批量歌曲与单曲详情保留歌曲版本 ID', async () => {
    const { run } = fixture(['/privilege/lite', { hash: HASH }, { data: [row] }]);
    assert.equal((await run('songs', [HASH]))[0].albumAudioID, song.albumAudioID);
    const detail = fixture([
        '/privilege/lite',
        { hash: HASH, album_id: song.albumID },
        {
            data: [{ ...row, album_id: 43, album_audio_id: 444 }],
        },
    ]);
    const [enriched] = await detail.run('detail', song);
    assert.equal(enriched.albumID, song.albumID);
    assert.equal(enriched.albumAudioID, song.albumAudioID);
    const missing = fixture(['/privilege/lite', { hash: HASH, album_id: song.albumID }, { data: [] }]);
    const [retained] = await missing.run('detail', song);
    assert.equal(retained.albumID, song.albumID);
    assert.equal(retained.albumAudioID, song.albumAudioID);
});

test('专辑、公开歌单、账号歌单、榜单和歌手使用各自的参数', async () => {
    const cases = [
        [{ kind: 'album', id: '41' }, 30, '/album/songs', { id: '41', page: 2, pagesize: 30 }],
        [{ kind: 'playlist', id: LIST }, 100, '/playlist/track/all', { id: LIST, page: 2, pagesize: 100 }],
        [
            { kind: 'playlist', id: OWN, listid: '2', owned: true, listType: 0 },
            100,
            '/playlist/track/all/new',
            { listid: '2', type: 0, page: 2, pagesize: 100 },
        ],
        [
            { kind: 'playlist', id: '22', chart: true, rankCid: '24' },
            100,
            '/rank/audio',
            { rankid: '22', rank_cid: '24', page: 2, pagesize: 100 },
        ],
        [
            { kind: 'artist', id: '30' },
            100,
            '/artist/audios/new',
            { id: '30', page: 2, pagesize: 100, sort: 'hot' },
        ],
    ];
    for (const [ref, offset, route, params] of cases) {
        const { run } = fixture([route, params, { data: { songs: [row], total: offset + 1 } }]);
        const page = await run('trackPage', ref, offset);
        assert.equal(page.items[0].id, HASH);
        assert.equal(page.more, false);
    }
});

test('专辑详情和歌手专辑使用各自的元数据及歌曲接口', async () => {
    const album = { ...song, kind: 'album', id: '41', key: 'kugou:album:41', title: '旧名' };
    const metadata = { albumid: 41, albumname: '专辑' };
    const detail = fixture(
        ['/album/detail', { id: '41' }, { data: [metadata] }],
        ['/album/songs', { id: '41', page: 1, pagesize: 30 }, { data: { songs: [row], total: 1 } }],
    );
    const [item, songs] = await detail.run('detail', album);
    assert.equal(item.title, '专辑');
    assert.equal(songs.length, 1);
    const albums = fixture([
        '/artist/albums',
        { id: '22', page: 2, pagesize: 30 },
        { data: [metadata], total: 31 },
    ]);
    assert.equal((await albums.run('artistAlbums', '22', 30)).items[0].id, '41');
});

test('推荐各页、分类和榜单通过宿主数据校验', async () => {
    for (const [tab, route, data, category, params] of [
        [
            'playlists',
            '/top/playlist',
            { special_list: [{ global_collection_id: LIST, name: '歌单' }], has_next: '0' },
            '全部',
            { category_id: 0 },
        ],
        [
            'categories',
            '/top/playlist',
            { special_list: [{ global_collection_id: LIST, name: '歌单' }] },
            '587',
            { category_id: '587' },
        ],
        [
            'charts',
            '/rank/list',
            { info: [{ children: [{ rankid: 6, rankname: '榜单', rank_cid: 8 }] }] },
            '全部',
            {},
        ],
        ['daily', '/everyday/recommend', { song_list: [row] }, '全部', {}],
        ['albums', '/top/album', { chn: [{ albumid: 41, albumname: '专辑' }] }, '全部', {}],
    ]) {
        const { run } = fixture([route, { page: 1, pagesize: 30, ...params }, { data }]);
        const page = await run('discover', tab, 0, category);
        assert.equal(page.items.length, 1);
        assert.equal(page.more, false);
    }
    const { run } = fixture([
        '/playlist/tags',
        {},
        {
            data: [{ tag_id: 5, tag_name: '场景', son: [{ tag_id: 587, tag_name: '学习' }] }],
        },
    ]);
    assert.deepEqual(await run('categories'), [
        { id: '5', name: '场景' },
        { id: '587', name: '学习' },
    ]);
});

test('资料库隐藏官方喜欢歌单，喜欢歌曲仍从该歌单读取', async () => {
    const sameName = { ...owned, name: '我喜欢' };
    const listing = { data: { info: [defaultFavorite, favorite, sameName, collect] } };
    const playlists = fixture(['/user/playlist', { page: 1, pagesize: 30 }, listing]);
    const page = await playlists.run('userPlaylists', '42');
    assert.deepEqual(
        page.items.map((item) => item.id),
        [defaultFavorite.global_collection_id, OWN, LIST],
    );
    assert.equal(page.total, 3);
    assert.equal(page.rawCount, 4);
    assert.equal(page.items[0].special, true);
    assert.equal(page.items[1].title, '我喜欢');
    assert.equal(page.items[1].creatorID, '42');
    assert.equal(page.items[2].listid, '3');
    for (const operation of ['likedIDs', 'likedSongs']) {
        const { run } = fixture(
            ['/user/playlist', { page: 1, pagesize: 30 }, listing],
            [
                '/playlist/track/all/new',
                { listid: operation === 'likedIDs' ? 1 : '1', type: 0, page: 1, pagesize: 100 },
                { data: { songs: [row], count: 1 } },
            ],
        );
        const result = await run(operation);
        assert.equal(operation === 'likedIDs' ? result[0] : result.items[0].id, HASH);
    }
});

test('个人歌单分类统计大于实返条数时仍接受末页', async () => {
    const { run } = fixture([
        '/user/playlist',
        { page: 1, pagesize: 30 },
        {
            data: {
                total_ver: 27,
                list_count: 3,
                collect_count: 2,
                album_count: 4,
                info: [favorite, owned, collect],
            },
        },
    ]);
    const result = await run('userPlaylists', '42');
    assert.deepEqual(
        result.items.map((item) => item.id),
        [OWN, LIST],
    );
    assert.equal(result.total, 2);
    assert.equal(result.rawCount, 3);
    assert.equal(result.more, false);
});

test('上游计数偏小也继续读取满页，允许自建和收藏使用同一个本地编号', async () => {
    const full = Array.from({ length: 30 }, (_, offset) => ({
        ...owned,
        listid: offset + 2,
        global_collection_id: 'collection_3_42_' + (offset + 2) + '_0',
    }));
    const { run } = fixture(
        ['/user/playlist', { page: 1, pagesize: 30 }, { data: { total: 3, info: full } }],
        [
            '/user/playlist',
            { page: 2, pagesize: 30 },
            { data: { count: 1, lists: [{ ...collect, listid: 2 }] } },
        ],
    );
    const result = await run('userPlaylists', '42');
    assert.equal(result.items.length, 31);
    assert.equal(result.total, 31);
    assert.equal(result.rawCount, 31);
    assert.equal(result.items.at(-1).id, LIST);
});

test('满页后接受空尾页，拒绝重复满页和缺失列表的错误形态', async () => {
    const rows = Array.from({ length: 30 }, (_, offset) => ({
        ...owned,
        listid: offset + 2,
        global_collection_id: 'collection_3_42_' + (offset + 2) + '_0',
    }));
    const first = ['/user/playlist', { page: 1, pagesize: 30 }, { data: { info: rows, list_count: 70 } }];
    const empty = fixture(first, [
        '/user/playlist',
        { page: 2, pagesize: 30 },
        { data: { info: [], list_count: 70 } },
    ]);
    assert.equal((await empty.run('userPlaylists', '42')).total, 30);
    const duplicate = fixture(first, ['/user/playlist', { page: 2, pagesize: 30 }, { data: { info: rows } }]);
    await assert.rejects(duplicate.run('userPlaylists', '42'), {
        code: 502,
        message: '酷狗未返回新的个人歌单页面',
    });
    const missing = fixture(['/user/playlist', { page: 1, pagesize: 30 }, { data: { list_count: 70 } }]);
    await assert.rejects(missing.run('userPlaylists', '42'), {
        code: 502,
        message: '酷狗未返回个人歌单列表',
    });
});

test('喜欢使用曲名和版本 ID 添加，取消用歌单文件 ID 删除', async () => {
    for (const like of [true, false]) {
        const steps = [
            [
                '/user/playlist',
                { page: 1, pagesize: 30 },
                {
                    data: { info: [defaultFavorite, favorite, owned, collect] },
                },
            ],
            [
                '/playlist/track/all/new',
                { listid: 1, type: 0, page: 1, pagesize: 100 },
                { data: { songs: like ? [] : [row] } },
            ],
        ];
        if (like) {
            steps.push(
                ['/privilege/lite', { hash: HASH }, { data: [row] }],
                ['/playlist/tracks/add', { listid: 1, data: '晴天|' + HASH + '|966846|32100650' }, {}, true],
            );
        } else {
            steps.push(['/playlist/tracks/del', { listid: 1, fileids: '777' }, {}, true]);
        }
        assert.deepEqual(await fixture(...steps).run('mutate', '/like', { id: HASH, like }), {
            applied: true,
            state: like ? 'subscribed' : 'not-subscribed',
        });
    }
});

test('喜欢列表保留发行版本，同一标准音质 Hash 可用文件 ID 取消喜欢', async () => {
    const { hash, ...metadata } = row;
    const cloudTrack = { ...metadata, hash: '', audio_info: { hash_128: hash.toLowerCase() } };
    const cloudRead = [
        '/playlist/track/all/new',
        { listid: 1, type: 0, page: 1, pagesize: 100 },
        { data: { info: [cloudTrack], count: 1 } },
    ];
    const read = ['/user/playlist', { page: 1, pagesize: 30 }, accountLists];
    const page = await fixture(read, [cloudRead[0], { ...cloudRead[1], listid: '1' }, cloudRead[2]]).run(
        'likedSongs',
        0,
    );
    assert.equal(manifest.library.likedModel, 'likedSongs');
    assert.equal(page.items[0].id, HASH);
    assert.equal(page.items[0].albumID, '966846');
    assert.equal(page.items[0].albumAudioID, '32100650');
    assert.deepEqual(await fixture(read, cloudRead).run('likedIDs', '42'), [HASH]);
    const { run } = fixture(read, cloudRead, [
        '/playlist/tracks/del',
        { listid: 1, fileids: '777' },
        {},
        true,
    ]);
    assert.equal((await run('mutate', '/like', { id: HASH, like: false })).state, 'not-subscribed');
});

test('收藏与取消使用源歌单 ID 及当前账号的副本 ID', async () => {
    const added = fixture(
        ['/user/playlist', { page: 1, pagesize: 30 }, { data: { total: 1, info: [owned] } }],
        [
            '/playlist/track/all',
            { id: LIST, page: 1, pagesize: 1 },
            {
                data: { list_info: { name: '收藏歌单', list_create_userid: 70, list_create_listid: 12 } },
            },
        ],
        [
            '/playlist/add',
            {
                type: 1,
                name: '收藏歌单',
                list_create_userid: 70,
                list_create_listid: 12,
                list_create_gid: LIST,
                source: 1,
            },
            {},
            true,
        ],
    );
    assert.equal((await added.run('mutate', '/playlist/subscribe', { id: LIST, t: 1 })).state, 'subscribed');
    const removed = fixture(
        ['/user/playlist', { page: 1, pagesize: 30 }, accountLists],
        ['/playlist/del', { listid: 3 }, {}, true],
    );
    assert.equal(
        (await removed.run('mutate', '/playlist/subscribe', { id: LIST, t: 2 })).state,
        'not-subscribed',
    );
});

test('创建回执只有成功状态时，回读新歌单并交给客户端列表', async () => {
    const existing = { ...owned, name: '新建同名歌单' };
    const created = {
        name: existing.name,
        type: 0,
        listid: 9,
        global_collection_id: 'collection_3_42_9_0',
    };
    const { run } = fixture(
        ['/user/playlist', { page: 1, pagesize: 30 }, { data: { info: [existing] } }],
        ['/playlist/add', { name: created.name, type: 0 }, { status: 1 }, true],
        ['/user/playlist', { page: 1, pagesize: 30 }, { data: { info: [existing, created] } }],
    );
    const result = await run('mutate', '/playlist/create', { name: created.name });
    assert.equal(result.item.id, created.global_collection_id);
    assert.equal(result.item.listid, '9');
    assert.equal(result.item.owned, true);
    assert.equal(result.item.special, false);
});

test('创建后只重试读取，按回执 ID 区分同名歌单并保持普通歌单可编辑', async () => {
    const name = '我喜欢的音乐';
    const created = { name, type: 0, is_def: 0, listid: 9, global_collection_id: 'collection_3_42_9_0' };
    const sameName = { ...created, listid: 10, global_collection_id: 'collection_3_42_10_0' };
    const { run } = fixture(
        ['/user/playlist', { page: 1, pagesize: 30 }, accountLists],
        ['/playlist/add', { name, type: 0 }, { data: { listid: 9 } }, true],
        ['/user/playlist', { page: 1, pagesize: 30 }, accountLists],
        ['/user/playlist', { page: 1, pagesize: 30 }, { data: { info: [sameName, created] } }],
    );
    const result = await run('mutate', '/playlist/create', { name });
    assert.equal(result.item.id, created.global_collection_id);
    assert.equal(result.item.special, false);
});

test('找不到唯一的喜欢歌单时，拒绝对默认收藏或同名普通歌单读写', async () => {
    const ordinary = { ...owned, name: '我喜欢的音乐', is_def: 0 };
    for (const [operation, args] of [
        ['likedIDs', ['42']],
        ['likedSongs', [0]],
        ['mutate', ['/like', { id: HASH, like: true }]],
        ['mutate', ['/like', { id: HASH, like: false }]],
    ]) {
        const { run } = fixture([
            '/user/playlist',
            { page: 1, pagesize: 30 },
            {
                data: { info: [defaultFavorite, ordinary] },
            },
        ]);
        await assert.rejects(run(operation, ...args), {
            code: 502,
            message: '酷狗未返回可确认的“我喜欢”歌单',
        });
    }
});

test('创建已写入但回读仍无新歌单时保留成功回执且不重复提交', async () => {
    const read = ['/user/playlist', { page: 1, pagesize: 30 }, accountLists];
    const { run } = fixture(
        read,
        ['/playlist/add', { name: '暂未同步', type: 0 }, { status: 1 }, true],
        read,
        read,
        read,
        read,
    );
    assert.deepEqual(await run('mutate', '/playlist/create', { name: '暂未同步' }), {
        applied: true,
        message: '歌单已创建，请刷新资料库查看',
    });
});

test('云端列表还没有更新时，客户端可用创建回执的本地 ID 展示并打开歌单', async () => {
    const read = ['/user/playlist', { page: 1, pagesize: 30 }, accountLists];
    const { run } = fixture(
        read,
        ['/playlist/add', { name: '新歌单', type: 0 }, { data: { listid: 9 } }, true],
        read,
        read,
        read,
        read,
    );
    const result = await run('mutate', '/playlist/create', { name: '新歌单' });
    assert.equal(result.applied, true);
    assert.equal(result.item.id, '9');
    assert.equal(result.item.listid, '9');
    assert.equal(result.item.owned, true);
    const catalog = fixture([
        '/playlist/track/all/new',
        { listid: '9', type: 0, page: 1, pagesize: 100 },
        { data: { info: [], count: 0 } },
    ]);
    assert.deepEqual((await catalog.run('trackPage', result.item, 0)).items, []);
});

test('分曲目喜欢状态只读取官方歌单并保留客户端请求的 Hash 大小写', async () => {
    const missing = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const { run } = fixture(
        [
            '/user/playlist',
            { page: 1, pagesize: 30 },
            {
                data: { info: [defaultFavorite, favorite] },
            },
        ],
        [
            '/playlist/track/all/new',
            { listid: 1, type: 0, page: 1, pagesize: 100 },
            {
                data: { info: [{ audio_info: { hash_128: HASH } }], count: 1 },
            },
        ],
    );
    assert.deepEqual(await run('likedState', [HASH.toLowerCase(), missing], '42'), {
        [HASH.toLowerCase()]: 'subscribed',
        [missing]: 'not-subscribed',
    });
});

test('改名、删除及编辑自建歌单走云歌单写接口', async () => {
    const cases = [
        [
            '/playlist/name/update',
            { id: OWN, name: '新名称' },
            [
                '/playlist/update',
                {
                    listid: 2,
                    total_ver: 27,
                    type: 0,
                    name: '新名称',
                    sort: 9,
                    tags: '流行',
                    intro: '简介',
                    pic: undefined,
                },
                {},
                true,
            ],
        ],
        ['/playlist/delete', { id: OWN }, ['/playlist/del', { listid: 2 }, {}, true]],
        [
            '/playlist/tracks',
            { pid: OWN, tracks: HASH, op: 'del' },
            ['/playlist/tracks/del', { listid: 2, fileids: '777' }, {}, true],
        ],
    ];
    for (const [route, params, step] of cases) {
        const steps = [['/user/playlist', { page: 1, pagesize: 30 }, accountLists]];
        if (route === '/playlist/tracks') {
            steps.push([
                '/playlist/track/all/new',
                { listid: 2, type: 0, page: 1, pagesize: 100 },
                { data: { songs: [row] } },
            ]);
        }
        const { run } = fixture(...steps, step);
        assert.equal((await run('mutate', route, params)).applied, true);
    }
});

test('拒绝把收藏副本用于自建删除，也不会用 hash 代替 fileid', async () => {
    const onlyRead = ['/user/playlist', { page: 1, pagesize: 30 }, accountLists];
    await assert.rejects(fixture(onlyRead).run('mutate', '/playlist/delete', { id: LIST }), /自己创建/);
    const { run } = fixture(onlyRead, [
        '/playlist/track/all/new',
        { listid: 1, type: 0, page: 1, pagesize: 100 },
        {
            data: { songs: [{ ...row, fileid: undefined }] },
        },
    ]);
    await assert.rejects(run('mutate', '/like', { id: HASH, like: false }), /文件 ID/);
});

test('评论正文和楼层分别用 mixsongid 与 special_child_id，页码从 1 开始', async () => {
    const { run } = fixture([
        '/comment/music',
        { mixsongid: song.albumAudioID, page: 2, pagesize: 30 },
        {
            list: [comment],
            count: 100,
            maxPage: 4,
        },
    ]);
    const page = await run('comments', song, song.id, 'hot', 1);
    assert.equal(page.comments[0].nickname, comment.user_name);
    assert.equal(page.comments[0].replyCount, 17);
    assert.equal(page.comments[0].time, Date.parse('2026-01-01T12:00:00+08:00'));
    assert.equal(page.hasMore, true);

    const floor = fixture([
        '/comment/floor',
        {
            mixsongid: song.albumAudioID,
            tid: '777',
            special_id: '20505418',
            page: 2,
            pagesize: 20,
        },
        { list: [{ ...comment, id: 778 }], count: 70 },
    ]);
    assert.equal((await floor.run('commentReplies', song, song.id, '777', '2', 20)).time, '3');
});

test('最新评论读取上游返回的分类 ID 和倒序参数，空页正常结束', async () => {
    const { run } = fixture(
        [
            '/comment/music',
            { mixsongid: song.albumAudioID, page: 1, pagesize: 1 },
            {
                list: [comment],
                count: 100,
                classify_list: [{ id: 13 }],
            },
        ],
        [
            '/comment/music/classify',
            { mixsongid: song.albumAudioID, type_id: '13', sort: 2, page: 1, pagesize: 30 },
            { list: [], count: 0 },
        ],
    );
    assert.deepEqual(await run('comments', song, song.id, 'new', 0), {
        comments: [],
        totalCount: 0,
        hasMore: false,
    });
});

test('歌词优先逐字 KRC，无逐字结果时走 LRC', async () => {
    const params = { id: '5', accesskey: 'x', decode: true, title: song.title, artist: song.artist };
    const { run } = fixture(
        [
            '/search/lyric',
            { hash: HASH, keywords: song.title, duration: 0, album_audio_id: song.albumAudioID },
            { candidates: [{ id: '5', accesskey: 'x' }] },
        ],
        ['/lyric', { ...params, fmt: 'krc' }, {}],
        ['/lyric', { ...params, fmt: 'lrc' }, {}],
    );
    assert.equal(await run('lyrics', song), null);
});

test('酷狗 KRC 逐字歌词与 Base64 翻译轨道按行对齐且过滤署名不错位', async () => {
    const { createBridge } = require('../sources/kugou/kugou-transport.cjs');
    const language = Buffer.from(
        JSON.stringify({
            content: [
                { type: 0, lyricContent: [['romaji 0'], ['romaji 1'], [''], ['romaji 3']] },
                {
                    type: 1,
                    lyricContent: [
                        ['作词：测试'],
                        ['第一句&lt;译文&gt;'],
                        ['空行占位'],
                        ['第二句译文'],
                    ],
                },
            ],
        }),
        'utf8',
    ).toString('base64');
    const decodeContent = [
        '\uFEFF[ti:测试曲]',
        '[ar:测试歌手]',
        '[offset:120]',
        `[language:${language}]`,
        '[100,400]<0,200,0>作词：<200,200,0>测试',
        '[1000,800]<0,400,0>First &lt;A&gt;<400,400,0> line',
        '[2000,200]',
        '[3000,600]<0,300,0>Second<300,300,0> line',
    ].join('\n');
    const transport = createBridge(
        {
            search_lyric: async () => ({ status: 200, body: { status: 1, candidates: [{ id: '5', accesskey: 'x' }] } }),
            lyric: async ({ fmt }) => {
                assert.equal(fmt, 'krc');
                return { status: 200, body: { status: 1, fmt: 'krc', decodeContent } };
            },
        },
        {},
    );
    const plugin = create(
        { manifest, cookies: () => ({}), acceptCookies() {}, secretState: () => ({}) },
        { transport },
    );
    const document = assertValid('lyrics', await plugin.dispatchNative('lyrics', [song]));
    assert.equal(document.source, 'kugou');
    assert.equal(document.timing, 'word');
    assert.equal(document.offsetMs, 120);
    assert.equal(document.lines.length, 3);
    assert.deepEqual(document.lines[0], {
        startMs: 1000,
        endMs: 1800,
        text: 'First <A> line',
        translation: '第一句<译文>',
        words: [
            { startMs: 1000, endMs: 1400, text: 'First <A>' },
            { startMs: 1400, endMs: 1800, text: ' line' },
        ],
    });
    assert.deepEqual(document.lines[1], {
        startMs: 2000,
        endMs: 2200,
        text: '',
        translation: '',
        words: [],
    });
    assert.deepEqual(document.lines[2], {
        startMs: 3000,
        endMs: 3600,
        text: 'Second line',
        translation: '第二句译文',
        words: [
            { startMs: 3000, endMs: 3300, text: 'Second' },
            { startMs: 3300, endMs: 3600, text: ' line' },
        ],
    });
});

test('酷狗 KRC 翻译轨道损坏时保留逐字原文，LRC 回退时保留内联译文', async () => {
    const { createBridge } = require('../sources/kugou/kugou-transport.cjs');
    const brokenKrc = [
        '[language:not-valid-base64!!!]',
        '[1000,500]<0,500,0>Hello',
        '[2000,500]<0,500,0>World',
    ].join('\n');
    const krcTransport = createBridge(
        {
            lyric: async () => ({ status: 200, body: { status: 1, decodeContent: brokenKrc } }),
        },
        {},
    );
    const krcReply = await krcTransport.dispatch({ route: '/kugou/lyric', params: { fmt: 'krc' }, cookies: {} });
    const krcDoc = assertValid('lyrics', krcReply.body.document);
    assert.equal(krcDoc.timing, 'word');
    assert.equal(krcDoc.lines[0].text, 'Hello');
    assert.equal(krcDoc.lines[0].translation, '');

    const lrcTransport = createBridge(
        {
            lyric: async () => ({
                status: 200,
                body: { status: 1, decodeContent: '[00:01.00]Hello【你好】\n[00:02.00]World【世界】' },
            }),
        },
        {},
    );
    const lrcReply = await lrcTransport.dispatch({ route: '/kugou/lyric', params: { fmt: 'lrc' }, cookies: {} });
    const lrcDoc = assertValid('lyrics', lrcReply.body.document);
    assert.equal(lrcDoc.timing, 'line');
    assert.equal(lrcDoc.lines[0].translation, '你好');
    assert.equal(lrcDoc.lines[1].translation, '世界');
});

test('打包后的酷狗插件包含 KRC 歌词与翻译解析逻辑', () => {
    const fs = require('node:fs');
    const bundle = fs.readFileSync(path.join(__dirname, '../plugins/kugou/plugin.cjs'), 'utf8');
    assert.match(bundle, /normalizeKugouLyrics/);
    assert.match(bundle, /parseKrcTranslation/);
    assert.doesNotMatch(bundle, /rhine-panel\/lyrics-format\.cjs/);
});

test('账号、扫码开始、等待确认、取消与资料提示', async () => {
    const account = fixture(['/user/detail', {}, { profile: { id: '42', nickname: '用户' } }]);
    assert.equal((await account.run('account')).uid, '42');
    const begin = fixture(
        ['/login/qr/key', {}, { data: { unikey: 'test' } }],
        ['/login/qr/create', { key: 'test', qrimg: true }, { data: { qrimg: 'data:image/png;base64,AA==' } }],
    );
    assert.equal((await begin.run('loginBegin', 'qr')).token, 'test');
    for (const [code, status] of [
        [800, 'expired'],
        [801, 'waiting'],
        [802, 'scanned'],
        [803, 'confirmed'],
    ]) {
        const poll = fixture(['/login/qr/check', { key: 'test' }, { code }]);
        assert.equal((await poll.run('loginPoll', 'test')).status, status);
    }
    assert.deepEqual(await fixture().run('loginCancel'), {});
    const wiki = fixture(['/privilege/lite', { hash: HASH }, { data: [{ ...row, singername: '周杰伦' }] }]);
    assert.equal(await wiki.run('wiki', HASH), '晴天\n歌手 周杰伦');
});

test('播放请求保留 album_audio_id 并显式传播上游验证拦截', async () => {
    const levels = { standard: '128', exhigh: '320', lossless: 'flac', hires: 'high' };
    for (const [quality, level] of Object.entries(levels)) {
        const { run } = fixture([
            '/song/url',
            { hash: HASH, album_id: song.albumID, album_audio_id: song.albumAudioID, quality: level },
            { code: 502, upstreamCode: 20028 },
        ]);
        await assert.rejects(run('playback', song, quality, false), { code: 502, upstreamCode: 20028 });
    }
});

test('试听请求使用 free_part=1 返回带 trial 标记的播放信息并校验异常', async () => {
    const previewUrl = 'https://fs.ios.kugou.com/202612210000/preview.mp3';
    const { run } = fixture([
        '/song/url',
        { hash: HASH, album_id: song.albumID, album_audio_id: song.albumAudioID, quality: '128', free_part: 1 },
        { url: [previewUrl], extName: 'mp3', bitRate: 128000, fileSize: 480000 },
    ]);
    const audio = assertValid('preview', await run('preview', song, 'lossless', false));
    assert.equal(audio.trial, true);
    assert.equal(audio.preview, true);
    assert.equal(audio.tier, 'standard');
    assert.ok(audio.url.startsWith('http://127.0.0.1:'));

    const empty = fixture([
        '/song/url',
        { hash: HASH, album_id: song.albumID, album_audio_id: song.albumAudioID, quality: '128', free_part: 1 },
        { url: [] },
    ]);
    await assert.rejects(empty.run('preview', song, 'standard', false), /酷狗未返回可试听地址/);

    const blocked = fixture([
        '/song/url',
        { hash: HASH, album_id: song.albumID, album_audio_id: song.albumAudioID, quality: '128', free_part: 1 },
        { code: 502, upstreamCode: 20028 },
    ]);
    await assert.rejects(blocked.run('preview', song, 'standard', false), { code: 502, upstreamCode: 20028 });
});

test('原始路由可读且真正的打包入口拒绝公开调用写路由', async () => {
    const app = create({ manifest, cookies: () => ({}), acceptCookies() {}, secretState: () => ({}) });
    assert.equal((await app.dispatchRoute('/playlist/add', { name: '不会写入' })).code, 400);
    assert.equal((await app.dispatchNative('request', ['/user/playlist', {}])).code, 401);
    await assert.rejects(app.dispatchNative('likedAlbums', [0]), { code: 400 });
});

test('上游响应凭据只进私有通道，刷新登录和异常错误码保持准确', async () => {
    const { createBridge } = require('../sources/kugou/kugou-transport.cjs');
    const used = [];
    const transport = createBridge(
        {
            login_token: async ({ cookie }) => {
                used.push('refresh');
                assert.equal(cookie.token, 'old');
                return { status: 200, body: { status: 1, token: 'new' }, cookie: ['token=new'] };
            },
            user_detail: async (params) => {
                used.push('profile');
                assert.equal(params.userid, undefined);
                assert.equal(params.cookie.token, 'new');
                return { status: 200, body: { status: 1, data: { nickname: '账号', token: 'new' } } };
            },
            login_qr_check: async () => ({ status: 200, body: { status: 1, data: { status: 4 } } }),
            playlist_tracks_add: async () => ({ status: 200, body: { status: 0, error_code: 20018 } }),
        },
        {},
    );
    const cookies = { __kugou: { userid: 42, token: 'old', dfid: 'device' } };
    const profile = await transport.dispatch({
        route: '/kugou/user/detail',
        params: { userid: 50 },
        cookies,
    });
    assert.deepEqual(used, ['refresh', 'profile']);
    assert.equal(profile.body.data.token, undefined);
    assert.equal(profile.kugouCredentials.token, 'new');
    assert.equal((await transport.dispatch({ route: '/kugou/login/qr/check', cookies })).body.code, 503);
    await assert.rejects(
        transport.dispatch({ route: '/kugou/playlist/tracks/add', cookies, internal: true }),
        (error) =>
            error.body?.code === 401 && error.body.upstreamCode === 20018 && error.body.authExpired === true,
    );
});

test('设备注册响应中的 dfid 即使没有 Set-Cookie 也会用于播放并持久化', async () => {
    const { createBridge } = require('../sources/kugou/kugou-transport.cjs');
    let playbackDfid = '';
    const transport = createBridge(
        {
            register_dev: async () => ({
                status: 200,
                body: { status: 2, data: { dfid: 'registered-device' } },
                cookie: [],
            }),
            song_url: async ({ cookie }) => {
                playbackDfid = cookie.dfid;
                return { status: 200, body: { status: 1, data: { url: ['https://audio.invalid/a.mp3'] } } };
            },
        },
        {},
    );
    const reply = await transport.dispatch({
        route: '/kugou/song/url',
        params: { hash: HASH, quality: '320' },
        cookies: {},
    });

    assert.equal(playbackDfid, 'registered-device');
    assert.equal(reply.kugouCredentials.dfid, 'registered-device');
    assert.equal(reply.body.code, 200);
});

test(
    '真实回环播放代理保留 Range、音频字节和已确认的音质',
    {
        skip: process.env.RHINE_TEST_LOOPBACK !== '1',
    },
    async () => {
        const http = require('node:http');
        const { once } = require('node:events');
        const upstream = http.createServer((request, response) => {
            assert.equal(request.headers.range, 'bytes=0-3');
            response.writeHead(206, {
                'Content-Type': 'audio/mpeg',
                'Content-Range': 'bytes 0-3/8',
                'Content-Length': '4',
            });
            response.end('abcd');
        });
        upstream.listen(0, '127.0.0.1');
        await once(upstream, 'listening');
        try {
            const requests = [];
            const plugin = create(
                { manifest, cookies: () => ({}), acceptCookies() {}, secretState: () => ({}) },
                {
                    allowedProxyHosts: ['127.0.0.1'],
                    transport: {
                        async dispatch({ route, params }) {
                            requests.push([route, params.quality]);
                            if (params.quality === 'high') {
                                return { body: { code: 200 } };
                            }
                            return {
                                body: {
                                    code: 200,
                                    url: ['http://127.0.0.1:' + upstream.address().port + '/sample'],
                                    extName: 'mp3',
                                    bitRate: 128000,
                                    fileSize: 8,
                                },
                            };
                        },
                    },
                },
            );
            const audio = assertValid(
                'playback',
                await plugin.dispatchNative('playback', [song, 'hires', false]),
            );
            assert.deepEqual(requests, [
                ['/kugou/song/url', 'high'],
                ['/kugou/song/url', '128'],
            ]);
            assert.equal(audio.tier, 'standard');
            assert.equal(audio.qualityFallback, '标准');
            const reply = await fetch(audio.url, { headers: { Range: 'bytes=0-3' } });
            assert.equal(reply.status, 206);
            assert.equal(reply.headers.get('content-range'), 'bytes 0-3/8');
            assert.equal(await reply.text(), 'abcd');
        } finally {
            upstream.close();
        }
    },
);
