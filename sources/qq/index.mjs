import legacy from './legacy.cjs';
import { wrapCreate } from './artist-songs.cjs';
import { loadLikedIDs, readOwnedPlaylistDetail, readPublicPlaylistDetail } from './playlist.cjs';

legacy.__rhine.Api.prototype.likedIDs = function likedIDs(uid, valid = () => true) {
    return loadLikedIDs(this, uid, valid);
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
