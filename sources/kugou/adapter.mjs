import { kugouItem } from './items.mjs';
import { defaultKugouMediaHosts, isAllowedUpstreamMediaUrl, playbackProxyUrl } from './playback-proxy.mjs';

const array = (value) => (Array.isArray(value) ? value : []);

function playbackTier(track) {
    if (!track?.url) {
        return '';
    }
    const format = String(track.extName || '').toLowerCase();
    const bitrate = Number(track.br || 0);
    if (['mp3', 'm4a', 'aac'].includes(format) && bitrate > 0) {
        return bitrate >= 192e3 ? 'hq' : 'standard';
    }
    if (['flac', 'ape', 'alac', 'wav'].includes(format)) {
        return Number(track.sampleRate || 0) > 48e3 && Number(track.bitDepth || 0) > 16
            ? 'hires'
            : 'lossless';
    }
    return '';
}
const providerTierFor = (tier) =>
    ({
        standard: 'standard',
        hq: 'exhigh',
        lossless: 'lossless',
        hires: 'hires',
        master: 'lossless',
    })[tier] || '';
export class KugouAPI {
    constructor(base, allowedProxyHosts) {
        this.base = base;
        base.provider = 'kugou';
        this.host = base.host;
        this.provider = 'kugou';
        this.allowedProxyHosts =
            Array.isArray(allowedProxyHosts) && allowedProxyHosts.length
                ? allowedProxyHosts
                : defaultKugouMediaHosts;
    }
    request(route, values = {}, allow = [200], valid = () => true) {
        return this.base.request('/kugou' + route, values, allow, valid);
    }
    delay(milliseconds) {
        return this.base.delay(milliseconds);
    }
    rows(raw, kind = 'song') {
        return array(raw)
            .map((entry) => kugouItem(entry, kind))
            .filter(Boolean);
    }
    page(raw, kind, offset, total, more) {
        const items = this.rows(raw, kind);
        const count = array(raw).length;
        return {
            items,
            rawCount: count,
            total: Number(total ?? offset + count),
            more: count > 0 && (more === void 0 ? offset + count < Number(total) : !!more),
        };
    }
    async suggest(text, valid = () => true) {
        const body = await this.request('/search/suggest', { keywords: text }, [200], valid);
        const groups = array(body.data);
        return groups
            .flatMap((group) => array(group?.RecordDatas))
            .map((item) => String(item?.HintInfo || '').trim())
            .filter(Boolean)
            .slice(0, 10);
    }
    async search(text, kind, offset = 0, valid = () => true) {
        const types = { song: 'song', album: 'album', playlist: 'special', artist: 'author' };
        if (!types[kind]) {
            throw new Error('酷狗不支持此搜索类别');
        }
        const body = await this.request(
            '/search',
            {
                keywords: text,
                type: types[kind],
                page: Math.floor(offset / 30) + 1,
                pagesize: 30,
            },
            [200],
            valid,
        );
        const data = body.data || {};
        return this.page(data.lists || data.info, kind, offset, data.total);
    }
    async songs(ids, valid = () => true) {
        if (!ids.length) {
            return [];
        }
        if (!valid()) {
            throw new Error('Stale operation');
        }
        const body = await this.request(
            '/privilege/lite',
            { hash: ids.map((id) => String(id)).join(',') },
            [200],
            valid,
        );
        return this.rows(body.data);
    }
    async readTrackPage(value, offset = 0, valid = () => true) {
        const pagesize = value.kind === 'album' ? 30 : 100;
        const page = Math.floor(offset / pagesize) + 1;
        let route = '/playlist/track/all';
        let params = { id: value.id, page, pagesize };
        if (value.chart) {
            route = '/rank/audio';
            params = { rankid: value.id, rank_cid: value.rankCid, page, pagesize: 100 };
        } else if (value.kind === 'album') {
            route = '/album/songs';
        } else if (value.kind === 'artist') {
            route = '/artist/audios/new';
            params.sort = 'hot';
        } else if (value.listid && (value.owned || value.listType === 1)) {
            route = '/playlist/track/all/new';
            params = { listid: value.listid, type: value.listType, page, pagesize: 100 };
        }
        const body = await this.request(route, params, [200], valid);
        const data = body.data || {};
        const raw = Array.isArray(data) ? data : data.songs || data.songlist || data.info;
        if (!Array.isArray(raw) && Number(data.total ?? data.count ?? data.list_count ?? body.total) !== 0) {
            throw new Error('酷狗未返回歌曲列表');
        }
        const total = data.total ?? data.count ?? data.list_count ?? body.total;
        const more = total === void 0 ? array(raw).length >= pagesize : void 0;
        return {
            ...this.page(raw, 'song', offset, total, more),
            ...(data.list_info ? { listInfo: data.list_info } : {}),
        };
    }
    async trackPage(value, offset = 0) {
        const { listInfo, ...page } = await this.readTrackPage(value, offset);
        return page;
    }
    async detail(value, valid = () => true) {
        if (value.kind === 'song') {
            const body = await this.request(
                '/privilege/lite',
                { hash: value.id, album_id: value.albumID || 0 },
                [200],
                valid,
            );
            const fetched = this.rows(body.data)[0] || kugouItem({ hash: value.id, songname: value.title });
            if (!fetched) {
                throw new Error('酷狗歌曲资料暂不可读取');
            }
            const song = {
                ...value,
                ...fetched,
                artists: fetched.artists.length ? fetched.artists : value.artists || [],
            };
            // 歌单条目已经确定发行版本时，详情查询只补齐资料。
            for (const key of ['albumID', 'albumAudioID', 'album']) {
                if (value[key]) {
                    song[key] = value[key];
                }
            }
            for (const key of ['artist', 'cover', 'date', 'duration', 'trackCount']) {
                if (!fetched[key] && value[key] !== undefined) {
                    song[key] = value[key];
                }
            }
            if (value.title && fetched.title.includes(' - ') && !value.title.includes(' - ')) {
                song.title = value.title;
            }
            return [song, [], []];
        }
        let updated = value;
        if (value.kind === 'artist' || value.kind === 'album') {
            const route = value.kind === 'artist' ? '/artist/detail' : '/album/detail';
            const body = await this.request(route, { id: value.id }, [200], valid);
            const raw = Array.isArray(body.data) ? body.data[0] : body.data;
            const metadata = raw && kugouItem(raw, value.kind);
            if (metadata) {
                updated = { ...value, ...metadata };
            }
        }
        const songs = [];
        const seen = new Set();
        let previousPage;
        let offset = 0;
        do {
            const page = await this.readTrackPage(value, offset, valid);
            const signature = page.items.map((song) => song.id).join(',');
            if (signature && signature === previousPage) {
                throw new Error('酷狗返回了重复的歌曲页面');
            }
            previousPage = signature;
            if (offset === 0 && value.kind === 'playlist' && page.listInfo) {
                const metadata = kugouItem(page.listInfo, 'playlist');
                if (metadata) {
                    updated = {
                        ...updated,
                        ...metadata,
                        id: value.id,
                        key: value.key,
                        owned: value.owned === true,
                        listid: value.listid || '',
                        listType: value.listType ?? 0,
                    };
                }
            }
            for (const song of page.items) {
                if (!seen.has(song.id)) {
                    songs.push(song);
                    seen.add(song.id);
                }
            }
            offset += page.rawCount;
            if (!page.more) {
                if (page.total > offset) {
                    throw new Error('酷狗未完整返回歌曲列表');
                }
                break;
            }
            if (page.rawCount < (value.kind === 'album' ? 30 : 100)) {
                throw new Error('酷狗歌曲分页未完整返回');
            }
        } while (true);
        return [{ ...updated, trackCount: songs.length }, songs, []];
    }
    async artistAlbums(id, offset = 0, valid = () => true) {
        const body = await this.request(
            '/artist/albums',
            {
                id,
                page: Math.floor(offset / 30) + 1,
                pagesize: 30,
            },
            [200],
            valid,
        );
        const data = body.data || {};
        const raw = Array.isArray(data) ? data : array(data.info || data.albums);
        const total = Number(data.total ?? data.list_count ?? body.total);
        return this.page(
            raw,
            'album',
            offset,
            Number.isFinite(total) ? total : offset + raw.length,
            Number.isFinite(total) ? offset + raw.length < total : raw.length >= 30,
        );
    }
    async wiki(id) {
        if (!id) {
            return '';
        }
        const [song] = await this.songs([id]);
        if (!song) {
            return '';
        }
        return [
            song.title,
            song.artist && '歌手 ' + song.artist,
            song.album && '专辑 ' + song.album,
            song.date && '发行日期 ' + song.date,
            song.description,
        ]
            .filter(Boolean)
            .join('\n');
    }
    async account(valid = () => true) {
        if (!this.host.authenticated()) {
            return null;
        }
        const body = await this.request('/user/detail', {}, [200], valid);
        if (!body.profile?.id || body.profile.id === '0') {
            const failure = new Error('请登录酷狗音乐');
            failure.authExpired = true;
            throw failure;
        }
        return { uid: body.profile.id, nickname: body.profile.nickname };
    }
    async loginBegin(method = 'qr', valid = () => true) {
        if (method !== 'qr') {
            throw new Error('此来源不支持该登录方式');
        }
        const keyBody = await this.request('/login/qr/key', {}, [200], valid);
        const key = keyBody.data?.unikey || keyBody.unikey;
        if (!key) {
            throw new Error('二维码生成失败');
        }
        const imageBody = await this.request('/login/qr/create', { key, qrimg: true }, [200], valid);
        const qrImage = imageBody.data?.qrimg;
        if (!qrImage) {
            throw new Error('二维码生成失败');
        }
        return { token: String(key), qrImage, pollIntervalMs: 1e3 };
    }
    async loginPoll(token, valid = () => true) {
        const body = await this.request('/login/qr/check', { key: token }, [200, 800, 801, 802, 803], valid);
        const code = Number(body.code ?? 800);
        let status = 'waiting';
        if (code === 803) {
            status = 'confirmed';
        } else if (code === 802) {
            status = 'scanned';
        } else if (code === 800) {
            status = 'expired';
        }
        return { code, status };
    }
    async loginCancel() {
        return {};
    }
    async playback(value, quality, alternative, valid) {
        const levels = {
            standard: '128',
            higher: '128',
            exhigh: '320',
            lossless: 'flac',
            hires: 'high',
            jymaster: 'flac',
        };
        const level = levels[quality] || '320';
        const read = async (selected) => {
            const body = await this.request(
                '/song/url',
                {
                    hash: value.id,
                    album_id: value.albumID || 0,
                    album_audio_id: value.albumAudioID || 0,
                    quality: selected,
                },
                [200],
                valid,
            );
            const url = array(body.url).find((entry) => {
                if (typeof entry !== 'string') {
                    return false;
                }
                try {
                    return isAllowedUpstreamMediaUrl(new URL(entry), this.allowedProxyHosts);
                } catch {
                    return false;
                }
            });
            return url
                ? {
                      url: await playbackProxyUrl(url, body.extName, this.allowedProxyHosts),
                      size: Number(body.fileSize || 0),
                      br: Number(body.bitRate || 0),
                      extName: String(body.extName || ''),
                      sampleRate: Number(body.sampleRate || 0),
                      bitDepth: Number(body.bitDepth || 0),
                  }
                : null;
        };
        let track;
        try {
            track = await read(level);
        } catch (error) {
            if (
                error?.code === 401 ||
                error?.authExpired ||
                error?.upstreamCode === 20028 ||
                error?.code === 503
            ) {
                throw error;
            }
            track = null;
        }
        if (!track && level !== '128') {
            try {
                track = await read('128');
            } catch (error) {
                if (
                    error?.code === 401 ||
                    error?.authExpired ||
                    error?.upstreamCode === 20028 ||
                    error?.code === 503
                ) {
                    throw error;
                }
                track = null;
            }
            if (track) {
                track.qualityFallback = '标准';
            }
        }
        if (!track) {
            throw new Error('酷狗未返回可播放地址，请确认账号登录及歌曲权限');
        }
        if (quality === 'jymaster' && !track.qualityFallback) {
            track.qualityFallback = '无损';
        }
        const tier = playbackTier(track);
        return {
            ...track,
            tier: tier || 'auto',
            providerTier: providerTierFor(tier),
            format: track.extName || '',
            bitrate: Number(track.br || 0),
            br: Number(track.br || 0),
            size: Number(track.size || 0),
        };
    }
    async preview(value, quality = 'standard', alternative = false, valid = () => true) {
        let body;
        try {
            body = await this.request(
                '/song/url',
                {
                    hash: value.id,
                    album_id: value.albumID || 0,
                    album_audio_id: value.albumAudioID || 0,
                    quality: '128',
                    free_part: 1,
                },
                [200],
                valid,
            );
        } catch (error) {
            if (
                error?.code === 401 ||
                error?.authExpired ||
                error?.upstreamCode === 20028 ||
                error?.code === 503
            ) {
                throw error;
            }
            throw new Error('酷狗未返回可试听地址');
        }
        const url = array(body.url).find((entry) => {
            if (typeof entry !== 'string') {
                return false;
            }
            try {
                return isAllowedUpstreamMediaUrl(new URL(entry), this.allowedProxyHosts);
            } catch {
                return false;
            }
        });
        if (!url) {
            throw new Error('酷狗未返回可试听地址');
        }
        const track = {
            url: await playbackProxyUrl(url, body.extName, this.allowedProxyHosts),
            size: Number(body.fileSize || 0),
            br: Number(body.bitRate || 0),
            extName: String(body.extName || ''),
            sampleRate: Number(body.sampleRate || 0),
            bitDepth: Number(body.bitDepth || 0),
        };
        const tier = playbackTier(track) || 'standard';
        return {
            ...track,
            tier,
            providerTier: providerTierFor(tier),
            format: track.extName || '',
            bitrate: Number(track.br || 0),
            br: Number(track.br || 0),
            size: Number(track.size || 0),
            trial: true,
            preview: true,
        };
    }
    async discover(tab, offset = 0, category = '全部', valid = () => true) {
        const params = { page: Math.floor(offset / 30) + 1, pagesize: 30 };
        let route;
        if (tab === 'charts') {
            route = '/rank/list';
        } else if (tab === 'daily') {
            route = '/everyday/recommend';
        } else if (tab === 'albums') {
            route = '/top/album';
            // 上游当前返回同一组四地区推荐，后续页会重复。
            params.page = 1;
        } else if (tab === 'playlists' || tab === 'categories') {
            route = '/top/playlist';
            params.category_id = category === '全部' ? 0 : category;
        } else {
            throw Object.assign(new Error('酷狗不支持此推荐分类'), { code: 400 });
        }
        const body = await this.request(route, params, [200], valid);
        const data = body.data || {};
        if (tab === 'charts') {
            const raw = array(data.info).flatMap((entry) => (entry.rankid ? [entry] : array(entry.children)));
            return this.page(raw, 'playlist', offset, raw.length, false);
        }
        if (tab === 'albums') {
            const raw = ['chn', 'eur', 'jpn', 'kor'].flatMap((region) => array(data[region]));
            return this.page(raw, 'album', 0, raw.length, false);
        }
        if (tab === 'daily') {
            return this.page(data.song_list, 'song', offset, array(data.song_list).length, false);
        }
        if (!Array.isArray(data.special_list)) {
            throw Object.assign(new Error('酷狗未返回推荐歌单列表'), { code: 502 });
        }
        return this.page(
            data.special_list,
            'playlist',
            offset,
            data.total,
            data.has_next === undefined ? undefined : Number(data.has_next) !== 0,
        );
    }
    async categories(valid = () => true) {
        const body = await this.request('/playlist/tags', {}, [200], valid);
        const values = array(body.data).flatMap((group) => [
            ...(group.tag_id && group.tag_name
                ? [{ id: String(group.tag_id), name: String(group.tag_name) }]
                : []),
            ...array(group.son)
                .filter((entry) => entry.tag_id && entry.tag_name)
                .map((entry) => ({ id: String(entry.tag_id), name: String(entry.tag_name) })),
        ]);
        return [...new Map(values.map((entry) => [entry.id, entry])).values()];
    }
}
