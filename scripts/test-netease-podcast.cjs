'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    createPodcastSupport,
    wrapDispatch,
    isPodcastRef,
    radioEntity,
    programTrack,
} = require('../sources/netease/podcast.cjs');

const PROVIDER = 'netease';

function fakeHost() {
    const accepted = [];
    return {
        accepted,
        acceptCookies(json) {
            accepted.push(JSON.parse(json));
        },
    };
}

function radio(overrides = {}) {
    return {
        id: 965205411,
        name: '黑猫侦探社',
        programCount: 120,
        playCount: 3400000,
        picUrl: 'https://p1.music.126.net/cover.jpg',
        desc: '真实案件',
        creator: { userId: 12345, nickname: '主播' },
        ...overrides,
    };
}

function program(overrides = {}) {
    return {
        id: 3735709681,
        name: '华人的命也是命',
        duration: 2768222,
        coverUrl: 'https://p1.music.126.net/program.jpg',
        mainSong: {
            id: 3471657662,
            name: '华人的命也是命',
            artists: [{ id: 1, name: '黑猫侦探社' }],
            album: { id: 77, name: '黑猫侦探社' },
        },
        radio: { id: 965205411, name: '黑猫侦探社', creator: { userId: 12345, nickname: '主播' } },
        ...overrides,
    };
}

const ok = (body, cookie = []) => async () => ({ status: 200, body, cookie });

test('电台映射成 playlist 条目，key 符合宿主格式', () => {
    const entity = radioEntity(PROVIDER, radio());
    assert.equal(entity.kind, 'playlist');
    assert.equal(entity.id, 'podcast:965205411');
    assert.equal(entity.key, 'netease:playlist:podcast:965205411');
    assert.equal(entity.title, '黑猫侦探社');
    assert.equal(entity.artist, '主播');
    assert.deepEqual(entity.artists, [{ id: '12345', name: '主播' }]);
    assert.equal(entity.trackCount, 120);
    assert.equal(entity.extensions.podcast, true);
    assert.match(entity.key, /^[a-z0-9-]{1,40}:(song|album|artist|playlist|mv):[^\s]{1,200}$/);
});

test('缺少 id 的电台不生成条目', () => {
    assert.equal(radioEntity(PROVIDER, null), null);
    assert.equal(radioEntity(PROVIDER, {}), null);
});

test('节目映射成 song 条目，保留节目扩展信息', () => {
    const track = programTrack(PROVIDER, program());
    assert.equal(track.kind, 'song');
    assert.equal(track.id, '3471657662');
    assert.equal(track.key, 'netease:song:3471657662');
    assert.equal(track.title, '华人的命也是命');
    assert.equal(track.album, '黑猫侦探社');
    assert.equal(track.duration, 2768222);
    assert.equal(track.extensions.programId, '3735709681');
    assert.equal(track.extensions.radioId, '965205411');
});

test('节目兼容 ar/al 字段并拒绝无歌曲标识的条目', () => {
    const withAr = programTrack(
        PROVIDER,
        program({
            mainSong: { id: 9, name: 'x', ar: [{ id: 3, name: 'A' }], al: { id: 4, name: 'B' } },
        }),
    );
    assert.deepEqual(withAr.artists, [{ id: '3', name: 'A' }]);
    assert.equal(withAr.album, 'B');
    assert.equal(programTrack(PROVIDER, program({ mainSong: {} })), null);
    assert.equal(programTrack(PROVIDER, null), null);
});

test('isPodcastRef 只认 podcast 前缀', () => {
    assert.equal(isPodcastRef({ id: 'podcast:1' }), true);
    assert.equal(isPodcastRef({ id: '1' }), false);
    assert.equal(isPodcastRef({ id: 'podcast:' }), true);
    assert.equal(isPodcastRef(null), false);
    assert.equal(isPodcastRef({}), false);
});

test('discover 返回统一分页并回写 cookie', async () => {
    const host = fakeHost();
    const support = createPodcastSupport({
        provider: PROVIDER,
        request: async () => ({}),
        djHot: ok({ code: 200, djRadios: [radio(), radio({ id: 2, name: 'B' })], count: 2 }, [{ a: 'b' }]),
        djProgram: ok({ code: 200, programs: [] }),
        djDetail: ok({ code: 200, djRadio: radio() }),
    });
    const page = await support.discover(0, host);
    assert.equal(page.items.length, 2);
    assert.equal(page.rawCount, 2);
    assert.equal(page.more, false);
    assert.equal(page.total, 2);
    assert.deepEqual(host.accepted, [[{ a: 'b' }]]);
});

test('discover 空列表与满页续页判断', async () => {
    const host = fakeHost();
    const empty = createPodcastSupport({
        provider: PROVIDER,
        request: async () => ({}),
        djHot: ok({ code: 200, djRadios: [] }),
        djProgram: ok({ code: 200, programs: [] }),
        djDetail: ok({ code: 200, djRadio: radio() }),
    });
    const emptyPage = await empty.discover(0, host);
    assert.deepEqual(emptyPage.items, []);
    assert.equal(emptyPage.more, false);

    const full = Array.from({ length: 30 }, (_, index) => radio({ id: index + 1 }));
    const many = createPodcastSupport({
        provider: PROVIDER,
        request: async () => ({}),
        djHot: ok({ code: 200, djRadios: full }),
        djProgram: ok({ code: 200, programs: [] }),
        djDetail: ok({ code: 200, djRadio: radio() }),
    });
    const fullPage = await many.discover(0, host);
    assert.equal(fullPage.rawCount, 30);
    assert.equal(fullPage.more, true);
});

test('discover 上游失败抛业务错误并带上状态码', async () => {
    const host = fakeHost();
    const support = createPodcastSupport({
        provider: PROVIDER,
        request: async () => ({}),
        djHot: async () => ({ status: 502, body: { code: 502 } }),
        djProgram: ok({ code: 200, programs: [] }),
        djDetail: ok({ code: 200, djRadio: radio() }),
    });
    await assert.rejects(() => support.discover(0, host), (error) => {
        assert.equal(error.code, 502);
        return true;
    });
});

test('detail 返回电台、节目与完整 ID 列表', async () => {
    const host = fakeHost();
    const support = createPodcastSupport({
        provider: PROVIDER,
        request: async () => ({}),
        djHot: ok({ code: 200, djRadios: [] }),
        djProgram: ok({ code: 200, programs: [program(), program({ id: 2, mainSong: { id: 5 } })] }),
        djDetail: ok({ code: 200, djRadio: radio() }),
    });
    const [entity, tracks, ids] = await support.detail({ id: 'podcast:965205411' }, host);
    assert.equal(entity.id, 'podcast:965205411');
    assert.equal(tracks.length, 2);
    assert.deepEqual(ids, ['3471657662', '5']);
});

test('detail 在电台详情失败时用节目内嵌电台兜底', async () => {
    const host = fakeHost();
    const support = createPodcastSupport({
        provider: PROVIDER,
        request: async () => ({}),
        djHot: ok({ code: 200, djRadios: [] }),
        djProgram: ok({ code: 200, programs: [program()] }),
        djDetail: async () => ({ status: 404, body: { code: 404 } }),
    });
    const [entity] = await support.detail({ id: 'podcast:965205411' }, host);
    assert.equal(entity.id, 'podcast:965205411');
    assert.equal(entity.title, '黑猫侦探社');
});

test('detail 拒绝非法播客标识', async () => {
    const host = fakeHost();
    const support = createPodcastSupport({
        provider: PROVIDER,
        request: async () => ({}),
        djHot: ok({ code: 200, djRadios: [] }),
        djProgram: ok({ code: 200, programs: [] }),
        djDetail: ok({ code: 200, djRadio: radio() }),
    });
    await assert.rejects(() => support.detail({ id: 'podcast:../etc' }, host), (error) => {
        assert.equal(error.code, 400);
        return true;
    });
});

test('detail 无节目时返回空曲目列表', async () => {
    const host = fakeHost();
    const support = createPodcastSupport({
        provider: PROVIDER,
        request: async () => ({}),
        djHot: ok({ code: 200, djRadios: [] }),
        djProgram: ok({ code: 200, programs: [] }),
        djDetail: ok({ code: 200, djRadio: radio() }),
    });
    const [entity, tracks, ids] = await support.detail({ id: 'podcast:965205411' }, host);
    assert.equal(entity.title, '黑猫侦探社');
    assert.deepEqual(tracks, []);
    assert.deepEqual(ids, []);
});

test('节目读取失败时 detail 报错而不是返回半截数据', async () => {
    const host = fakeHost();
    const support = createPodcastSupport({
        provider: PROVIDER,
        request: async () => ({}),
        djHot: ok({ code: 200, djRadios: [] }),
        djProgram: async () => ({ status: 200, body: { code: 301 } }),
        djDetail: ok({ code: 200, djRadio: radio() }),
    });
    await assert.rejects(() => support.detail({ id: 'podcast:965205411' }, host), (error) => {
        assert.equal(error.code, 301);
        assert.equal(error.authExpired, true);
        return true;
    });
});

function supportWith(overrides = {}) {
    return createPodcastSupport({
        provider: PROVIDER,
        request: async () => ({}),
        djHot: ok({ code: 200, djRadios: [] }),
        djProgram: ok({ code: 200, programs: [] }),
        djDetail: ok({ code: 200, djRadio: radio() }),
        djRadioHot: ok({ code: 200, djRadios: [radio()] }),
        djCatelist: ok({
            code: 200,
            categories: [
                { id: 3, name: '情感' },
                { id: 4, name: '新闻' },
            ],
        }),
        ...overrides,
    });
}

test('categories 返回带「播客 ·」前缀的分类并回写 cookie', async () => {
    const host = fakeHost();
    const support = supportWith({
        djCatelist: ok(
            {
                code: 200,
                categories: [
                    { id: 3, name: '情感' },
                    { id: 4, name: '新闻' },
                ],
            },
            [{ c: 'd' }],
        ),
    });
    const list = await support.categories(host);
    assert.deepEqual(list, [
        { id: 'podcast:3', name: '播客 · 情感' },
        { id: 'podcast:4', name: '播客 · 新闻' },
    ]);
    assert.deepEqual(host.accepted, [[{ c: 'd' }]]);
});

test('categories 过滤缺少 id 或名称的分类', async () => {
    const host = fakeHost();
    const support = supportWith({
        djCatelist: ok({
            code: 200,
            categories: [{ id: 3, name: '情感' }, { id: undefined, name: '坏数据' }, { id: 5 }, null],
        }),
    });
    const list = await support.categories(host);
    assert.deepEqual(list, [{ id: 'podcast:3', name: '播客 · 情感' }]);
});

test('categories 上游失败抛业务错误', async () => {
    const host = fakeHost();
    const support = supportWith({
        djCatelist: async () => ({ status: 200, body: { code: 400 } }),
    });
    await assert.rejects(() => support.categories(host), (error) => {
        assert.equal(error.code, 400);
        return true;
    });
});

test('discoverByCategory 返回分类电台分页', async () => {
    const host = fakeHost();
    const support = supportWith({
        djRadioHot: ok({ code: 200, djRadios: [radio(), radio({ id: 2, name: 'B' })] }),
    });
    const page = await support.discoverByCategory(0, 'podcast:3', host);
    assert.equal(page.items.length, 2);
    assert.equal(page.rawCount, 2);
    assert.equal(page.more, false);
});

test('discoverByCategory 拒绝非法分类标识', async () => {
    const host = fakeHost();
    const support = supportWith();
    await assert.rejects(() => support.discoverByCategory(0, 'podcast:abc', host), (error) => {
        assert.equal(error.code, 400);
        return true;
    });
});

test('wrapDispatch 只拦截播客相关调用', async () => {
    const host = fakeHost();
    const base = { async dispatchNative(operation, args) { return { base: operation, args }; } };
    const support = {
        discover: async (offset) => ({ podcastDiscover: offset }),
        categories: async () => [{ id: 'podcast:3', name: '播客 · 情感' }],
        discoverByCategory: async (offset, category) => ({ podcastCategory: category }),
        detail: async (ref) => ['podcast-detail', ref.id],
    };
    const plugin = wrapDispatch(base, host, support);

    assert.deepEqual(await plugin.dispatchNative('discover', ['podcast', 30, '全部']), {
        podcastDiscover: 30,
    });
    assert.deepEqual(await plugin.dispatchNative('discover', ['categories', 0, 'podcast:3']), {
        podcastCategory: 'podcast:3',
    });
    assert.deepEqual(await plugin.dispatchNative('discover', ['categories', 0, '流行']), {
        base: 'discover',
        args: ['categories', 0, '流行'],
    });
    assert.deepEqual(await plugin.dispatchNative('detail', [{ id: 'podcast:1' }]), [
        'podcast-detail',
        'podcast:1',
    ]);
    assert.deepEqual(await plugin.dispatchNative('detail', [{ id: '123', kind: 'song' }]), {
        base: 'detail',
        args: [{ id: '123', kind: 'song' }],
    });
});

test('wrapDispatch 合并分类并在播客分类失败时保留原分类', async () => {
    const host = fakeHost();
    const base = [{ id: '流行', name: '流行' }];
    const good = wrapDispatch({ async dispatchNative() { return base; } }, host, {
        categories: async () => [{ id: 'podcast:3', name: '播客 · 情感' }],
    });
    assert.deepEqual(await good.dispatchNative('categories', []), [
        ...base,
        { id: 'podcast:3', name: '播客 · 情感' },
    ]);

    const failing = wrapDispatch({ async dispatchNative() { return base; } }, host, {
        categories: async () => {
            throw new Error('上游失败');
        },
    });
    assert.deepEqual(await failing.dispatchNative('categories', []), base);
});
