const array = (value) => (Array.isArray(value) ? value : []);

export const identifier = (value) =>
    /^[a-zA-Z0-9_-]{1,100}$/.test(String(value ?? '')) ? String(value) : '';
const albumIdentifier = (...values) => values.map(identifier).find((value) => value && value !== '0') || '';
const cover = (value) =>
    String(value || '')
        .replace('{size}', '480')
        .replace(/^http:/, 'https:');
const dateText = (value) => {
    if (typeof value === 'string') {
        return value.trim();
    }
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        return new Date(value > 1e12 ? value : value * 1e3).toISOString().slice(0, 10);
    }
    return '';
};
const splitNames = (value) =>
    String(value || '')
        .split(/[、,&，/]+/)
        .map((name) => name.trim())
        .filter(Boolean);
export function trackHash(raw) {
    return identifier(
        raw?.hash || raw?.FileHash || raw?.audio_info?.hash || raw?.audio_info?.hash_128,
    ).toUpperCase();
}

export function kugouItem(raw, kind = 'song') {
    if (!raw || typeof raw !== 'object') {
        return null;
    }
    const base = raw.base || {};
    const audio = raw.audio_info || {};
    const album = raw.album_info || raw.albuminfo || {};
    let id;
    let title;
    let titleFromFilename = false;
    if (kind === 'song') {
        id = trackHash(raw);
        title =
            raw.songname ||
            raw.audio_name ||
            base.audio_name ||
            raw.remark ||
            raw.SongName ||
            raw.filename ||
            raw.FileName ||
            raw.name;
        titleFromFilename =
            !raw.songname && !raw.audio_name && !base.audio_name && !raw.remark && !raw.SongName;
        if ((!title || !raw.songname) && typeof title === 'string') {
            title = title.replace(/\.[a-z0-9]{2,5}$/i, '');
        }
    } else if (kind === 'album') {
        id = identifier(raw.albumid || raw.album_id || raw.AlbumID);
        title = raw.albumname || raw.album_name || raw.AlbumName;
    } else if (kind === 'artist') {
        id = identifier(raw.author_id || raw.singerid || raw.AuthorId);
        title = raw.author_name || raw.singername || raw.AuthorName;
    } else {
        id = identifier(raw.global_collection_id || raw.gid || raw.rankid || raw.specialid || raw.listid);
        title = raw.specialname || raw.rankname || raw.listname || raw.list_name || raw.name;
    }
    if (
        !id ||
        typeof title !== 'string' ||
        !title.trim() ||
        (kind === 'song' && !/^[a-fA-F0-9]{32}$/.test(id))
    ) {
        return null;
    }
    const artists = array(raw.authors || raw.singerinfo || raw.Authors || raw.Singers)
        .map((artist2) => {
            const author = artist2?.base || artist2 || {};
            return {
                id: identifier(author.author_id ?? author.id ?? author.AuthorId ?? author.AuthorID),
                name: String(author.author_name ?? author.name ?? author.AuthorName ?? ''),
            };
        })
        .filter((artist2) => artist2.id && artist2.name);
    const artist =
        artists.map((entry) => entry.name).join(' / ') ||
        raw.author_name ||
        base.author_name ||
        raw.singername ||
        raw.SingerName ||
        raw.AuthorName ||
        raw.singer ||
        raw.nickname ||
        '';
    if (kind === 'song' && titleFromFilename && typeof title === 'string') {
        const separator = title.indexOf(' - ');
        if (separator > 0) {
            const prefix = title.slice(0, separator);
            const rest = title.slice(separator + 3).trim();
            const known = new Set(splitNames(artist).map((name) => name.toLowerCase()));
            const parts = splitNames(prefix).map((name) => name.toLowerCase());
            if (rest && parts.length && parts.every((name) => known.has(name))) {
                title = rest;
            }
        }
    }
    const playCount = Number(raw.play_count || raw.playcount || raw.playCount || 0);
    return {
        provider: 'kugou',
        kind,
        id,
        key: 'kugou:' + kind + ':' + id.toLowerCase(),
        title,
        artist,
        artists,
        albumID: albumIdentifier(
            raw.album_id,
            raw.albumid,
            base.album_id,
            raw.AlbumID,
            album.id,
            raw.recommend_album_id,
        ),
        albumAudioID: identifier(
            raw.album_audio_id || base.album_audio_id || raw.mixsongid || raw.MixSongID || raw.add_mixsongid,
        ),
        album: album.album_name || album.name || raw.album_name || raw.albumname || raw.AlbumName || '',
        cover: cover(
            raw.sizable_cover ||
                raw.sizable_avatar ||
                raw.cover ||
                raw.imgurl ||
                raw.img_cover ||
                raw.flexible_cover ||
                raw.pic ||
                raw.banner_9 ||
                raw.img ||
                raw.Image ||
                raw.AlbumImage ||
                raw.Avatar ||
                raw.avatar ||
                raw.info?.image ||
                album.cover ||
                album.sizable_cover ||
                raw.trans_param?.union_cover,
        ),
        description: raw.intro || '',
        date: dateText(
            raw.publishtime ||
                raw.publish_time ||
                raw.publish_date ||
                raw.publishTime ||
                raw.PublishDate ||
                raw.PublishTime,
        ),
        duration: (() => {
            const milliseconds = Number(
                raw.timelen ||
                    raw.timelength ||
                    audio.duration ||
                    audio.duration_128 ||
                    audio.timelength ||
                    audio.timelength_128 ||
                    raw.info?.duration ||
                    0,
            );
            if (milliseconds > 0) {
                return milliseconds;
            }
            const seconds = Number(raw.Duration || raw.time_length || 0);
            return seconds > 0 ? Math.round(seconds * 1e3) : 0;
        })(),
        trackCount: Number(
            raw.count || raw.songcount || raw.song_count || raw.AudioCount || raw.SongCount || 0,
        ),
        creatorID: identifier(
            raw.list_create_userid ||
                raw.create_userid ||
                raw.suid ||
                (kind === 'playlist' ? raw.userid || raw.user_id : void 0),
        ),
        ...(playCount > 0 ? { playCount } : {}),
        ...(kind === 'playlist'
            ? {
                  owned: Number(raw.type) === 0,
                  listid: identifier(raw.listid),
                  listType: Number.isFinite(Number(raw.type || 0)) ? Number(raw.type || 0) : 0,
                  chart: !!raw.rankid,
                  rankCid: identifier(raw.rank_cid || raw.rankCid),
                  isDefault: Number(raw.is_def) === 1,
                  isFavorite: Number(raw.is_def) === 2,
              }
            : {}),
        wiki: '',
    };
}
