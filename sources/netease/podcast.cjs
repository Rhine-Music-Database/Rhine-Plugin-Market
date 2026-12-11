'use strict';

/**
 * 网易云播客（电台/节目）到 Rhine 统一模型的映射。
 * 电台复用 playlist 条目，节目复用 song 条目，因此不需要宿主新增条目类型。
 * 分类复用宿主的「分类」页：id 以 podcast: 前缀区分，名称带「播客 ·」。
 */

const PREFIX = 'podcast:';
const CATEGORY_PREFIX = 'podcast:';
const PAGE_LIMIT = 30;

const text = (value) => (value === undefined || value === null ? '' : String(value));

function isPodcastRef(ref) {
    return Boolean(ref) && typeof ref.id === 'string' && ref.id.startsWith(PREFIX);
}

function radioIdFromRef(ref) {
    return String(ref.id).slice(PREFIX.length);
}

function radioEntity(provider, radio) {
    if (!radio || !radio.id) {
        return null;
    }
    const creator = radio.creator || {};
    const entity = {
        provider,
        kind: 'playlist',
        id: PREFIX + text(radio.id),
        key: provider + ':playlist:' + PREFIX + text(radio.id),
        title: text(radio.name) || '未命名播客',
        artist: text(creator.nickname),
        artists: creator.userId
            ? [{ id: text(creator.userId), name: text(creator.nickname) }]
            : [],
        cover: text(radio.picUrl || radio.picURL || radio.coverUrl),
        trackCount: Math.max(0, Number(radio.programCount) || 0),
        playCount: Math.max(0, Number(radio.playCount) || 0),
        extensions: { podcast: true, radioId: text(radio.id) },
    };
    const description = text(radio.desc);
    if (description) {
        entity.description = description;
    }
    return entity;
}

function programTrack(provider, program) {
    if (!program) {
        return null;
    }
    const song = program.mainSong || {};
    const id = text(song.id || program.mainSongId);
    if (!id) {
        return null;
    }
    const artists = Array.isArray(song.artists)
        ? song.artists
        : Array.isArray(song.ar)
          ? song.ar
          : [];
    const album = song.album || song.al || {};
    return {
        provider,
        kind: 'song',
        id,
        key: provider + ':song:' + id,
        title: text(program.name || song.name) || '未命名节目',
        artist: text((artists[0] || {}).name),
        artists: artists.map((artist) => ({ id: text(artist.id), name: text(artist.name) })),
        album: text(album.name),
        albumID: text(album.id),
        cover: text(program.coverUrl || program.blurCoverUrl || album.picUrl),
        duration: Math.max(0, Number(program.duration) || 0),
        extensions: {
            podcast: true,
            programId: text(program.id),
            radioId: text((program.radio || {}).id),
        },
    };
}

function upstreamFailure(error, body, fallback) {
    const failure = new Error(fallback);
    failure.code = (body && body.code) || (error && error.status) || 503;
    if (body && body.code === 301) {
        failure.authExpired = true;
    }
    return failure;
}

function createPodcastSupport({
    provider,
    request,
    djHot,
    djProgram,
    djDetail,
    djRadioHot,
    djCatelist,
}) {
    async function read(query, module, fallback) {
        const response = await module(query, request);
        const body = response && response.body ? response.body : {};
        if ((response && response.status !== 200) || body.code !== 200) {
            throw upstreamFailure(response, body, fallback);
        }
        return { body, cookie: response.cookie };
    }

    function page(raw, start, total) {
        const items = raw.map((radio) => radioEntity(provider, radio)).filter(Boolean);
        const result = { items, rawCount: raw.length, more: raw.length >= PAGE_LIMIT };
        if (Number.isSafeInteger(total) && total >= 0) {
            result.total = total;
            result.more = start + raw.length < total;
        }
        return result;
    }

    function acceptCookies(host, cookie) {
        if (cookie && cookie.length) {
            host.acceptCookies(JSON.stringify(cookie));
        }
    }

    async function discover(offset, host) {
        const start = Math.max(0, Number(offset) || 0);
        const { body, cookie } = await read(
            { limit: PAGE_LIMIT, offset: start },
            djHot,
            '读取播客列表失败',
        );
        acceptCookies(host, cookie);
        const raw = Array.isArray(body.djRadios) ? body.djRadios : [];
        return page(raw, start, body.count);
    }

    /** 播客分类混入宿主「分类」页，名称带「播客 ·」以免与歌单分类混淆。 */
    async function categories(host) {
        const { body, cookie } = await read({}, djCatelist, '读取播客分类失败');
        acceptCookies(host, cookie);
        const raw = Array.isArray(body.categories) ? body.categories : [];
        return raw
            .filter((category) => category && category.id !== undefined && category.name)
            .map((category) => ({
                id: CATEGORY_PREFIX + text(category.id),
                name: '播客 · ' + text(category.name),
            }));
    }

    async function discoverByCategory(offset, category, host) {
        const cateId = text(category).slice(CATEGORY_PREFIX.length);
        if (!/^[0-9]{1,20}$/.test(cateId)) {
            const error = new Error('播客分类无效');
            error.code = 400;
            throw error;
        }
        const start = Math.max(0, Number(offset) || 0);
        const { body, cookie } = await read(
            { cateId, limit: PAGE_LIMIT, offset: start },
            djRadioHot,
            '读取播客分类电台失败',
        );
        acceptCookies(host, cookie);
        const raw = Array.isArray(body.djRadios) ? body.djRadios : [];
        return page(raw, start);
    }

    async function detail(ref, host) {
        const rid = radioIdFromRef(ref);
        if (!/^[0-9]{1,20}$/.test(rid)) {
            const error = new Error('播客标识无效');
            error.code = 400;
            throw error;
        }
        const [info, programs] = await Promise.all([
            read({ rid }, djDetail, '读取播客信息失败').catch(() => null),
            read({ rid, limit: 100, offset: 0, asc: false }, djProgram, '读取播客节目失败'),
        ]);
        acceptCookies(host, programs.cookie);
        const radio = (info && info.body.djRadio) || (programs.body.programs[0] || {}).radio || {};
        const entity = radioEntity(provider, { ...radio, id: radio.id || rid });
        if (!entity) {
            const error = new Error('播客已不可读取');
            error.code = 404;
            throw error;
        }
        const raw = Array.isArray(programs.body.programs) ? programs.body.programs : [];
        const tracks = raw.map((program) => programTrack(provider, program)).filter(Boolean);
        return [entity, tracks, tracks.map((track) => track.id)];
    }

    return { discover, categories, discoverByCategory, detail };
}

/** 在插件分派前拦截播客相关 operation，其余原样交给兼容基底。 */
function wrapDispatch(plugin, host, support) {
    const dispatch = plugin.dispatchNative.bind(plugin);
    return {
        ...plugin,
        async dispatchNative(operation, args = []) {
            if (operation === 'discover') {
                if (args[0] === 'podcast') {
                    return support.discover(args[1], host);
                }
                if (args[0] === 'categories' && typeof args[2] === 'string' &&
                    args[2].startsWith(CATEGORY_PREFIX)) {
                    return support.discoverByCategory(args[1], args[2], host);
                }
            }
            if (operation === 'categories') {
                const base = await dispatch(operation, args);
                try {
                    const extra = await support.categories(host);
                    return [...(Array.isArray(base) ? base : []), ...extra];
                } catch {
                    return base;
                }
            }
            if (operation === 'detail' && isPodcastRef(args[0])) {
                return support.detail(args[0], host);
            }
            return dispatch(operation, args);
        },
    };
}

module.exports = {
    createPodcastSupport,
    wrapDispatch,
    isPodcastRef,
    radioEntity,
    programTrack,
    CATEGORY_PREFIX,
};
