'use strict';

const PAGE_SIZE = 100;

/**
 * 规范化网易云歌单收藏/取消收藏参数，严格匹配上游 Express query 契约。
 * 校验歌单 ID 与操作类型，防止缺失或非法 t 落入取消收藏分支，
 * 并把 t 转为字符串 '1' / '2'，避免触发上游 query.t === 1 附带静态过期 checkToken。
 */
function normalizePlaylistSubscribeParams(values) {
    const input = values && typeof values === 'object' ? values : {};
    const id = String(input.id ?? '').trim();
    if (!/^[0-9]{1,20}$/.test(id)) {
        const error = new Error('歌单标识无效');
        error.code = 400;
        throw error;
    }
    const action = String(input.t ?? '').trim();
    if (action !== '1' && action !== '2') {
        const error = new Error('歌单收藏操作参数无效');
        error.code = 400;
        throw error;
    }
    const normalized = { ...input, id, t: action };
    delete normalized.checkToken;
    return normalized;
}

/** 保留原插件的全部操作，使用上游全部歌曲接口读取歌手分页，规范化歌单收藏参数，并分派播放记录上报。 */
function wrapCreate(createLegacy, artistSongs, request, songItem, playbackReporter) {
    return function create(host, options) {
        const plugin = createLegacy(host, options);
        const dispatch = plugin.dispatchNative.bind(plugin);
        const dispatchRoute = typeof plugin.dispatchRoute === 'function'
            ? plugin.dispatchRoute.bind(plugin)
            : null;
        return {
            ...plugin,
            async dispatchNative(operation, args = []) {
                if (operation === 'playbackReport') {
                    if (!host.manifest?.operations?.playbackReport || !playbackReporter) {
                        const error = new Error('此来源不支持播放记录上报');
                        error.code = 400;
                        throw error;
                    }
                    return playbackReporter.report(host, args[0], options?.playbackReportOverrides);
                }
                if (operation === 'userPlaylists') {
                    const page = await dispatch(operation, args);
                    const liked = Array.isArray(page?.items)
                        ? page.items.find((entry) => entry?.special === true && entry?.id)
                        : null;
                    if (liked && playbackReporter) {
                        playbackReporter.rememberLikedPlaylist(host, liked.id);
                    }
                    return page;
                }
                if (operation === 'mutate' && args[0] === '/playlist/subscribe') {
                    const normalized = normalizePlaylistSubscribeParams(args[1]);
                    return dispatch(operation, [args[0], normalized, ...args.slice(2)]);
                }
                if (operation !== 'trackPage') {
                    return dispatch(operation, args);
                }
                if (!host.manifest?.operations?.trackPage || args[0]?.kind !== 'artist') {
                    const error = new Error('此来源不支持该曲目分页');
                    error.code = 400;
                    throw error;
                }
                const offset = Math.max(0, Number(args[1]) || 0);
                const cookies = Object.fromEntries(
                    Object.entries(host.cookies()).filter(([key]) =>
                        !['__qqSessions', '__kugou', 'qqmusic_session'].includes(key),
                    ),
                );
                const readArtistSongs = options?.artistSongs || artistSongs;
                const response = await readArtistSongs(
                    { id: args[0].id, offset, limit: PAGE_SIZE, order: 'hot', cookie: cookies },
                    options?.artistRequest || request,
                );
                if (response.cookie?.length) {
                    host.acceptCookies(JSON.stringify(response.cookie));
                }
                const body = response.body || {};
                if (response.status !== 200 || body.code !== 200 || !Array.isArray(body.songs)) {
                    const error = new Error('读取歌手歌曲失败');
                    error.code = response.status || 503;
                    throw error;
                }
                const raw = body.songs;
                const hasTotal = Number.isSafeInteger(body.total) && body.total >= 0;
                if (typeof body.more !== 'boolean' && !hasTotal) {
                    return { items: [], rawCount: 0, more: false, incomplete: true };
                }
                const page = {
                    items: raw.map((value) => songItem(value, 'song')).filter(Boolean),
                    rawCount: raw.length,
                    more: typeof body.more === 'boolean' ? body.more : offset + raw.length < body.total,
                };
                if (hasTotal) {
                    page.total = body.total;
                }
                return page;
            },
            ...(dispatchRoute
                ? {
                    async dispatchRoute(route, params = {}) {
                        if (route === '/playlist/subscribe') {
                            return dispatchRoute(route, normalizePlaylistSubscribeParams(params));
                        }
                        return dispatchRoute(route, params);
                    },
                }
                : {}),
        };
    };
}

module.exports = { wrapCreate, normalizePlaylistSubscribeParams };
