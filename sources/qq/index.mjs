import legacy from './legacy.cjs';
import { wrapCreate } from './artist-songs.cjs';
import { readComments } from './comments.cjs';
import { loadLikedIDs, readOwnedPlaylistDetail, readPublicPlaylistDetail } from './playlist.cjs';

legacy.__rhine.Api.prototype.likedIDs = function likedIDs(uid, valid = () => true) {
    return loadLikedIDs(this, uid, valid);
};

legacy.__rhine.Api.prototype.comments = function comments(
    track,
    id,
    sort = 'hot',
    page = 0,
    cursor = '',
    valid = () => true,
) {
    return readComments(this, track, id, sort, page, cursor, valid);
};

const legacyDetail = legacy.__rhine.Api.prototype.detail;
legacy.__rhine.Api.prototype.detail = function detail(value, valid = () => true) {
    if (value?.kind === 'playlist' && !value.chart) {
        return value.owned
            ? readOwnedPlaylistDetail(this, value, valid)
            : readPublicPlaylistDetail(this, value, valid);
    }
    return legacyDetail.call(this, value, valid);
};

export const create = wrapCreate(legacy.create, legacy.__rhine.singerSongs, legacy.__rhine.songItem);
