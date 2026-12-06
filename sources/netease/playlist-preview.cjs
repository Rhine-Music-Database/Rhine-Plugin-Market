'use strict';

/** Return the first page only when the API also supplied a complete, ordered index. */
async function readCollectionDetail(item, request) {
    const album = item.kind === 'album';
    const limit = item.archiveTrackLimit;
    const params = { id: item.id };
    const route = album ? '/album' : '/playlist/detail';
    if (item.kind === 'playlist' && Number.isSafeInteger(limit) && limit > 0 && limit <= 100) {
        const page = await request(route, { ...params, n: limit });
        const { tracks, trackIds, trackCount } = page.playlist || {};
        if (
            Number.isSafeInteger(trackCount) &&
            trackCount >= 0 &&
            Array.isArray(trackIds) &&
            trackIds.length === trackCount &&
            Array.isArray(tracks) &&
            tracks.length === Math.min(limit, trackCount) &&
            trackIds.every((track) => Number.isSafeInteger(track?.id) && track.id > 0) &&
            tracks.every((track, index) => track?.id === trackIds[index].id)
        ) {
            return page;
        }
    }
    return request(route, params);
}

module.exports = { readCollectionDetail };
