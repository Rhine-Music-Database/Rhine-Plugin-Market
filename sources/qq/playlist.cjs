'use strict';

const LIKED_PAGE_SIZE = 100;
const OWNED_PAGE_SIZE = 100;
const MAX_PAGES = 100;

/** 分页拉取全部“喜欢的歌曲” ID，并利用 api.rows 预热 songCache。 */
async function loadLikedIDs(api, _uid, valid = () => true) {
    const ids = [];
    const seen = new Set();
    let offset = 0;
    for (let page = 0; page < MAX_PAGES; page += 1) {
        const body = await api.request(
            '/user/liked-songs',
            { offset, limit: LIKED_PAGE_SIZE },
            [200],
            valid,
        );
        const raw = Array.isArray(body?.songs) ? body.songs : [];
        const rows = api.rows(raw);
        let added = 0;
        for (const song of rows) {
            if (song?.id && !seen.has(song.id)) {
                seen.add(song.id);
                ids.push(song.id);
                added += 1;
            }
        }
        offset += raw.length;
        const total = Number(body?.total);
        if (
            !body?.more ||
            !raw.length ||
            (Number.isSafeInteger(total) && total > 0 && offset >= total) ||
            added === 0
        ) {
            break;
        }
    }
    return ids;
}

/** 分页读取自建歌单完整曲目，按原始条数推进游标并返回完整 ID 列表。 */
async function readOwnedPlaylistDetail(api, value, valid = () => true) {
    const songs = [];
    const seen = new Set();
    let offset = 0;
    let total = 0;
    for (let page = 0; page < MAX_PAGES; page += 1) {
        const body = await api.request(
            '/user/playlist-detail',
            { tid: value.id, offset, limit: OWNED_PAGE_SIZE },
            [200],
            valid,
        );
        const raw = Array.isArray(body?.songs) ? body.songs : [];
        const rows = api.rows(raw);
        let added = 0;
        for (const song of rows) {
            if (song?.id && !seen.has(song.id)) {
                seen.add(song.id);
                songs.push(song);
                added += 1;
            }
        }
        const reportedTotal = Number(body?.total);
        if (Number.isSafeInteger(reportedTotal) && reportedTotal >= 0) {
            total = reportedTotal;
        } else {
            total = Math.max(total, songs.length);
        }
        offset += raw.length;
        if (!body?.more || !raw.length || (total > 0 && offset >= total) || added === 0) {
            break;
        }
    }
    const trackCount = Math.max(total, songs.length);
    return [{ ...value, trackCount }, songs, songs.map((song) => song.id)];
}

/** 读取公开或算法歌单详情，并返回完整曲目与有序 ID 列表。 */
async function readPublicPlaylistDetail(api, value, valid = () => true) {
    const response = api.response(
        await api.request('/getSongListDetail', { disstid: value.id }, [200], valid),
    );
    const detail = (Array.isArray(response.cdlist) ? response.cdlist[0] : null) || {};
    const songs = api.rows(detail.songlist);
    const ids = songs.map((song) => song.id);
    const trackCount = Math.max(Number(detail.total_song_num ?? value.trackCount) || 0, songs.length);
    return [
        {
            ...value,
            description: detail.desc || value.description,
            trackCount,
        },
        songs,
        ids,
    ];
}

/** 匿名 CGI 不可读或返回截断歌单时，回退带凭证的分页接口补全。 */
async function resolveSongListFallback(response, disstid, readWithCredential, readAlgorithmicPlaylist) {
    if (!response || typeof response !== 'object' || Array.isArray(response)) {
        return null;
    }
    const unreadable = Number(response.code) === 10;
    const cd0 = Array.isArray(response.cdlist) ? response.cdlist[0] : null;
    const anonCount = Array.isArray(cd0?.songlist) ? cd0.songlist.length : 0;
    const total = Number(cd0?.total_song_num);
    const truncated = !unreadable && Number.isSafeInteger(total) && total > anonCount;
    if ((!unreadable && !truncated) || !disstid || typeof readWithCredential !== 'function') {
        return null;
    }
    const fallback = await readAlgorithmicPlaylist(disstid, readWithCredential);
    if (unreadable) {
        return fallback;
    }
    const fallbackCount = Array.isArray(fallback?.cdlist?.[0]?.songlist)
        ? fallback.cdlist[0].songlist.length
        : 0;
    return fallbackCount > anonCount ? fallback : null;
}

module.exports = {
    LIKED_PAGE_SIZE,
    OWNED_PAGE_SIZE,
    MAX_PAGES,
    loadLikedIDs,
    readOwnedPlaylistDetail,
    readPublicPlaylistDetail,
    resolveSongListFallback,
};
