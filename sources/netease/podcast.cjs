'use strict';

/**
 * 网易云播客（电台/节目）到 Rhine 统一模型的映射。
 * 电台复用 playlist 条目，节目复用 song 条目，因此不需要宿主新增条目类型。
 */

const PREFIX = 'podcast:';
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

function createPodcastSupport({ provider, request, djHot, djProgram, djDetail }) {
    async function read(query, module, fallback) {
        const response = await module(query, request);
        const body = response && response.body ? response.body : {};
        if ((response && response.status !== 200) || body.code !== 200) {
            throw upstreamFailure(response, body, fallback);
        }
        return { body, cookie: response.cookie };
    }

    async function discover(offset, host) {
        const start = Math.max(0, Number(offset) || 0);
        const { body, cookie } = await read(
            { limit: PAGE_LIMIT, offset: start },
            djHot,
            '读取播客列表失败',
        );
        if (cookie && cookie.length) {
            host.acceptCookies(JSON.stringify(cookie));
        }
        const raw = Array.isArray(body.djRadios) ? body.djRadios : [];
        const items = raw.map((radio) => radioEntity(provider, radio)).filter(Boolean);
        const page = { items, rawCount: raw.length, more: raw.length >= PAGE_LIMIT };
        if (Number.isSafeInteger(body.count) && body.count >= 0) {
            page.total = body.count;
            page.more = start + raw.length < body.count;
        }
        return page;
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
        if (programs.cookie && programs.cookie.length) {
            host.acceptCookies(JSON.stringify(programs.cookie));
        }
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

    return { discover, detail };
}

module.exports = { createPodcastSupport, isPodcastRef, radioEntity, programTrack };
