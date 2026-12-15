'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const panelRoot = path.resolve(process.env.RHINE_PANEL_ROOT || path.join(root, '..', 'RhineMusicPanel'));
const { validate } = require(path.join(panelRoot, 'MusicBridge', 'plugins', 'sdk', 'models.cjs'));
const { validatePluginDirectory } = require(path.join(panelRoot, 'MusicBridge', 'plugin-package.cjs'));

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

test('QQ comments hot 请求参数与字段归一化符合 SDK 契约', async () => {
    const calls = [];
    const { instance } = createQqPlugin(async ({ route, params }) => {
        calls.push({ route, params });
        return {
            body: {
                code: 200,
                total: 42,
                more: true,
                comments: [
                    {
                        id: 'c1',
                        content: ' 第一条热评 ',
                        nick: ' 测试用户 ',
                        avatar: 'http://thirdqq.qlogo.cn/g?b=sdk&k=abc',
                        time: 1700000000,
                        praiseCount: 88,
                        replyCount: 12,
                        location: ' 上海 ',
                    },
                    {
                        id: 'c1',
                        content: '重复编号应被跳过',
                        nick: '重复用户',
                    },
                    {
                        id: 'c2',
                        content: '   ',
                        nick: '空内容应被跳过',
                    },
                    {
                        id: 'c3',
                        content: '缺省昵称回退',
                        nick: '   ',
                    },
                ],
            },
            cookies: [],
        };
    });

    const track = {
        provider: 'qq',
        kind: 'song',
        id: 'song-mid-1',
        key: 'qq:song:song-mid-1',
        title: '测试歌曲',
        songID: 123456,
    };
    const page = await instance.dispatchNative('comments', [track, 'song-mid-1', 'hot', 0, '']);
    assert.equal(validate('comments', page), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].route, '/qq/comment/hot');
    assert.deepEqual(calls[0].params, { id: '123456', offset: 0, limit: 20 });
    assert.equal(page.totalCount, 42);
    assert.equal(page.hasMore, true);
    assert.equal(page.comments.length, 2);

    const [first, second] = page.comments;
    assert.equal(first.id, 'c1');
    assert.equal(first.content, '第一条热评');
    assert.equal(first.nickname, '测试用户');
    assert.equal(first.avatarUrl, 'https://thirdqq.qlogo.cn/g?b=sdk&k=abc');
    assert.equal(first.time, 1700000000000);
    assert.equal(first.likedCount, 88);
    assert.equal(first.location, '上海');
    assert.equal(first.replyCount, undefined);

    assert.equal(second.id, 'c3');
    assert.equal(second.nickname, 'QQ 音乐用户');
});

test('QQ comments new 走最新评论路由并按页计算 offset', async () => {
    const calls = [];
    const { instance } = createQqPlugin(async ({ route, params }) => {
        calls.push({ route, params });
        return {
            body: {
                code: 200,
                total: 25,
                more: false,
                comments: [{ id: 'n1', content: '最新评论', nick: '听众' }],
            },
            cookies: [],
        };
    });

    const page = await instance.dispatchNative('comments', [
        { provider: 'qq', kind: 'song', id: 'song-mid-2', songID: 98765 },
        'song-mid-2',
        'new',
        1,
        '',
    ]);
    assert.equal(validate('comments', page), true);
    assert.equal(calls[0].route, '/qq/comment/new');
    assert.deepEqual(calls[0].params, { id: '98765', offset: 20, limit: 20 });
    assert.equal(page.hasMore, false);
});

test('QQ comments 支持纯数字 id 与通过 song/batch 补齐 songID', async () => {
    const routes = [];
    const { instance } = createQqPlugin(async ({ route, params }) => {
        routes.push({ route, params });
        if (route === '/qq/song/batch') {
            return {
                body: {
                    code: 200,
                    results: [
                        {
                            code: 200,
                            song: {
                                mid: 'mid-only',
                                id: 556677,
                                name: '歌曲',
                                singer: [],
                                album: {},
                            },
                        },
                    ],
                },
                cookies: [],
            };
        }
        return {
            body: {
                code: 200,
                total: 1,
                more: false,
                comments: [{ id: 'c10', content: '评论内容', nick: '用户' }],
            },
            cookies: [],
        };
    });

    // 传入纯数字 id 时直接请求评论，不走 /song/batch。
    const directPage = await instance.dispatchNative('comments', [{ kind: 'song', id: 'mid-x' }, '778899', 'hot', 0]);
    assert.equal(validate('comments', directPage), true);
    assert.equal(routes.length, 1);
    assert.equal(routes[0].route, '/qq/comment/hot');
    assert.equal(routes[0].params.id, '778899');

    // 缺少 songID 且 id 为 mid 时，先通过 /song/batch 补齐数字 songID。
    routes.length = 0;
    const resolvedPage = await instance.dispatchNative('comments', [
        { provider: 'qq', kind: 'song', id: 'mid-only' },
        'mid-only',
        'hot',
        0,
    ]);
    assert.equal(validate('comments', resolvedPage), true);
    assert.deepEqual(
        routes.map((entry) => entry.route),
        ['/qq/song/batch', '/qq/comment/hot'],
    );
    assert.equal(routes[1].params.id, '556677');
});

test('QQ comments 上游无评论返回 422 resource.not-found 时归一化为空页', async () => {
    const { instance } = createQqPlugin(async () => ({
        body: {
            code: 422,
            errorKey: 'resource.not-found',
            message: 'No matching data',
        },
        cookies: [],
    }));

    const page = await instance.dispatchNative('comments', [{ kind: 'song', songID: 1001 }, '1001', 'hot', 0]);
    assert.equal(validate('comments', page), true);
    assert.deepEqual(page, { comments: [], totalCount: 0, hasMore: false });
});

test('QQ comments 上游异常错误不伪装为空页', async () => {
    for (const body of [
        { code: 502, message: 'Upstream gateway rejected the request' },
        { code: 422, errorKey: 'upstream.invalid-response', message: 'Invalid upstream response' },
    ]) {
        const { instance } = createQqPlugin(async () => ({ body, cookies: [] }));
        await assert.rejects(
            instance.dispatchNative('comments', [{ kind: 'song', songID: 1002 }, '1002', 'hot', 0]),
        );
    }
});

test('QQ 插件未声明 commentReplies 操作时拒绝调用', async () => {
    const { instance } = createQqPlugin(async () => {
        throw new Error('不应发起请求');
    });
    await assert.rejects(
        instance.dispatchNative('commentReplies', [{ kind: 'song', songID: 1002 }, '1002', 'c1']),
        (error) => error && error.code === 400,
    );
});

test('QQ manifest 声明只读评论能力与头像域名并通过包校验', async () => {
    const qqDir = path.join(root, 'plugins', 'qq');
    const manifest = JSON.parse(fs.readFileSync(path.join(qqDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.capabilities.comments, true);
    assert.equal(manifest.operations.comments, true);
    assert.equal(Boolean(manifest.operations.commentReplies), false);
    assert.ok(manifest.media.coverHosts.includes('*.qlogo.cn'));
    assert.ok(manifest.media.coverHosts.includes('*.qpic.cn'));
    await validatePluginDirectory(qqDir);
});
