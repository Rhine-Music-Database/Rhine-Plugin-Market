'use strict';

// Bilibili music source adapter for Rhine Music Database.
// Playback goes through a loopback proxy because the Bilibili CDN requires a
// Referer header that the host's media pipeline does not send.

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');

const PROVIDER = 'bilibili';
const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const REFERER = 'https://www.bilibili.com/';
const MOBILE_UA =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const API = 'https://api.bilibili.com';
const PASSPORT = 'https://passport.bilibili.com';
const PAGE_SIZE = 20;

const MIXIN_TABLE = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29,
    28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25,
    54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

const ERROR_MESSAGES = {
    '-101': 'B 站账号未登录或登录已过期',
    '-404': '视频不存在或已失效',
    '-352': 'B 站风控校验未通过，请稍后重试',
    '-412': '请求被 B 站拦截，请稍后重试或扫码登录',
    '-10403': '当前账号无权访问该内容（地区或会员限制）',
    87007: '该视频为充电专属内容，暂不可播放',
    87008: '该视频为付费内容，暂不可播放',
    62002: '该视频不可见或已失效',
    62004: '该视频正在审核中',
};

class BiliError extends Error {
    constructor(message, { code = 400, authExpired = false, retryable = false } = {}) {
        super(message);
        this.code = code;
        if (authExpired) this.authExpired = true;
        if (retryable) this.retryable = true;
    }
}

function apiError(json) {
    const code = json && typeof json.code === 'number' ? json.code : 0;
    const upstream = String(json?.message || json?.msg || '').slice(0, 120);
    const message = ERROR_MESSAGES[String(code)] || (upstream ? `B 站接口错误：${upstream}` : `B 站接口错误（${code}）`);
    return new BiliError(message, {
        code: 400,
        authExpired: code === -101,
        retryable: code === -352 || code === -412,
    });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let rateQueue = Promise.resolve();
let lastRequestAt = 0;
function limited(task) {
    const run = rateQueue.then(async () => {
        const wait = 300 - (Date.now() - lastRequestAt);
        if (wait > 0) await sleep(wait);
        lastRequestAt = Date.now();
        return task();
    });
    rateQueue = run.catch(() => {});
    return run;
}

function cookieHeader(host) {
    let cookies = {};
    try {
        cookies = host.cookies() || {};
    } catch {
        cookies = {};
    }
    const pairs = [];
    for (const [name, value] of Object.entries(cookies)) {
        if (typeof value === 'string' && value) pairs.push(`${name}=${value}`);
    }
    return pairs.join('; ');
}

function captureCookies(host, response) {
    try {
        const lines = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
        if (lines.length) host.acceptCookies(JSON.stringify(lines));
    } catch {
        // Cookie capture is best effort.
    }
}

async function requestJson(
    url,
    { host, acceptCodes = [0], userAgent = UA, referer = REFERER, cookie = '', capture = true } = {},
) {
    return limited(async () => {
        let response;
        try {
            response = await fetch(url, {
                headers: {
                    'User-Agent': userAgent,
                    Referer: referer,
                    Cookie: cookie || cookieHeader(host),
                    Accept: 'application/json, text/plain, */*',
                    'Accept-Language': 'zh-CN,zh;q=0.9',
                },
                signal: AbortSignal.timeout(15000),
            });
        } catch {
            throw new BiliError('无法连接 B 站接口，请检查网络后重试', { code: 400, retryable: true });
        }
        if (capture) captureCookies(host, response);
        const text = await response.text();
        let json;
        try {
            json = JSON.parse(text);
        } catch {
            throw new BiliError('B 站接口返回异常（可能触发风控），请稍后重试', {
                code: 400,
                retryable: true,
            });
        }
        if (json && typeof json.code === 'number' && json.code !== 0 && !acceptCodes.includes(json.code)) {
            throw apiError(json);
        }
        return json;
    });
}

let wbi = { key: '', at: 0 };
let navCache = { at: 0, data: null };

async function navInfo(host) {
    if (navCache.data && Date.now() - navCache.at < 60 * 1000) return navCache.data;
    const json = await requestJson(`${API}/x/web-interface/nav`, { host, acceptCodes: [0, -101] });
    navCache = { at: Date.now(), data: json };
    return json;
}

function mixinKey(raw) {
    let result = '';
    for (const index of MIXIN_TABLE) result += raw[index] || '';
    return result.slice(0, 32);
}

function md5(text) {
    return crypto.createHash('md5').update(text).digest('hex');
}

async function ensureWbi(host) {
    if (wbi.key && Date.now() - wbi.at < 10 * 60 * 1000) return wbi.key;
    const json = await navInfo(host);
    const img = json?.data?.wbi_img?.img_url || '';
    const sub = json?.data?.wbi_img?.sub_url || '';
    if (!img || !sub) throw new BiliError('无法取得 B 站请求签名密钥，请稍后重试', { code: 400 });
    const basename = (url) => url.split('/').pop().split('.')[0];
    wbi = { key: mixinKey(basename(img) + basename(sub)), at: Date.now() };
    return wbi.key;
}

function signedQuery(params) {
    const all = { ...params, wts: Math.floor(Date.now() / 1000) };
    const query = Object.keys(all)
        .sort()
        .map(
            (key) =>
                `${encodeURIComponent(key)}=${encodeURIComponent(
                    String(all[key]).replace(/[!'()*]/g, ''),
                )}`,
        )
        .join('&');
    return `${query}&w_rid=${md5(query + wbi.key)}`;
}

async function api(host, endpoint, params = {}, { wbi: useWbi = true, acceptCodes = [0] } = {}) {
    let query;
    if (useWbi) {
        await ensureWbi(host);
        query = signedQuery(params);
    } else {
        query = Object.keys(params)
            .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(String(params[key]))}`)
            .join('&');
    }
    return requestJson(`${API}${endpoint}${query ? '?' + query : ''}`, { host, acceptCodes });
}

function clean(text) {
    return String(text ?? '')
        .replace(/<[^>]*>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&nbsp;/g, ' ')
        .trim();
}

function normalizeUrl(url) {
    const value = String(url || '');
    if (!value) return '';
    if (value.startsWith('//')) return `https:${value}`;
    if (value.startsWith('http://')) return `https://${value.slice(7)}`;
    return value;
}

function parseDuration(value) {
    if (typeof value === 'number') return Math.max(0, Math.round(value * 1000));
    const parts = String(value || '')
        .split(':')
        .map((part) => Number(part));
    if (!parts.length || parts.some((part) => !Number.isFinite(part))) return 0;
    let seconds = 0;
    for (const part of parts) seconds = seconds * 60 + part;
    return Math.max(0, Math.round(seconds * 1000));
}

function dateFrom(timestamp) {
    if (!timestamp) return '';
    const date = new Date(Number(timestamp) * 1000);
    if (Number.isNaN(date.getTime())) return '';
    const pad = (value) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function trackFromSearch(item) {
    const aid = item?.aid;
    const bvid = item?.bvid;
    const title = clean(item?.title);
    if (!aid || !bvid || !title) return null;
    const artistName = clean(item?.author || item?.uname || '');
    const artistID = String(item?.mid || item?.uid || '');
    return {
        provider: PROVIDER,
        kind: 'song',
        id: String(aid),
        key: `${PROVIDER}:song:${aid}`,
        title,
        artist: artistName,
        artists: artistName ? [{ id: artistID, name: artistName }] : [],
        creatorID: artistID,
        album: '',
        cover: normalizeUrl(item?.pic || item?.cover),
        description: clean(item?.description || item?.desc).slice(0, 2000),
        date: dateFrom(item?.pubdate),
        duration: parseDuration(item?.duration),
        mediaId: bvid,
        songID: Number(aid),
        extensions: {
            bvid,
            aid: Number(aid),
            views: Number(item?.play ?? item?.stat?.view ?? 0),
            danmaku: Number(item?.video_review ?? item?.danmaku ?? item?.stat?.danmaku ?? 0),
        },
    };
}

function trackFromRanking(item) {
    const aid = item?.aid;
    const bvid = item?.bvid;
    const title = clean(item?.title);
    if (!aid || !bvid || !title) return null;
    const owner = item?.owner || {};
    const artistName = clean(owner.name || '');
    const artistID = String(owner.mid || '');
    return {
        provider: PROVIDER,
        kind: 'song',
        id: String(aid),
        key: `${PROVIDER}:song:${aid}`,
        title,
        artist: artistName,
        artists: artistName ? [{ id: artistID, name: artistName }] : [],
        creatorID: artistID,
        album: '',
        cover: normalizeUrl(item?.pic),
        description: clean(item?.desc).slice(0, 2000),
        date: dateFrom(item?.pubdate),
        duration: parseDuration(Number(item?.duration || 0)),
        mediaId: bvid,
        songID: Number(aid),
        extensions: {
            bvid,
            aid: Number(aid),
            views: Number(item?.stat?.view ?? 0),
            danmaku: Number(item?.stat?.danmaku ?? 0),
        },
    };
}

function trackFromView(data) {
    const aid = data?.aid;
    const bvid = data?.bvid;
    if (!aid || !bvid) throw new BiliError('视频信息不完整', { code: 400 });
    const owner = data?.owner || {};
    const artistName = clean(owner.name || '');
    const artistID = String(owner.mid || '');
    return {
        provider: PROVIDER,
        kind: 'song',
        id: String(aid),
        key: `${PROVIDER}:song:${aid}`,
        title: clean(data?.title) || `视频 ${bvid}`,
        artist: artistName,
        artists: artistName ? [{ id: artistID, name: artistName }] : [],
        creatorID: artistID,
        album: '',
        cover: normalizeUrl(data?.pic),
        description: clean(data?.desc).slice(0, 2000),
        date: dateFrom(data?.pubdate),
        duration: parseDuration(Number(data?.duration || 0)),
        mediaId: bvid,
        songID: Number(aid),
        extensions: {
            bvid,
            aid: Number(aid),
            cid: data?.pages?.[0]?.cid || 0,
            pages: (data?.pages || []).length,
            views: Number(data?.stat?.view || 0),
            danmaku: Number(data?.stat?.danmaku || 0),
        },
    };
}

const artistMetaCache = new Map();

function rememberArtist(meta) {
    if (!meta?.id) return meta;
    artistMetaCache.set(String(meta.id), {
        id: String(meta.id),
        name: clean(meta.name || meta.title || meta.artist || ''),
        cover: normalizeUrl(meta.cover),
        description: clean(meta.description || ''),
        at: Date.now(),
    });
    return meta;
}

function artistFromUser(user) {
    const id = String(user?.mid || '');
    const name = clean(user?.uname);
    if (!id || !name) return null;
    rememberArtist({ id, name, cover: user?.upic, description: user?.usign });
    return {
        provider: PROVIDER,
        kind: 'artist',
        id,
        key: `${PROVIDER}:artist:${id}`,
        title: name,
        artist: name,
        artists: [{ id, name }],
        creatorID: id,
        cover: normalizeUrl(user?.upic),
        description: clean(user?.usign).slice(0, 500),
        trackCount: Number(user?.videos || 0),
    };
}

function emptyPage(offset = 0, notice = '') {
    return { items: [], rawCount: 0, total: 0, more: false, ...(notice ? { notice } : {}) };
}

// 音乐内容优先：音乐分区、无损/纯享/合集等关键词加权；教程、录屏、直播回放等降权。
const AUTHOR_MUSIC_HINTS = [/音乐/i, /电台/i, /唱片/i, /歌单/i, /records?/i, /music/i, /歌曲?/i, /乐台/i];
const LOSSLESS_HINTS = [/无损/i, /hi[-_\s]?res/i, /hifi/i, /高音质/i, /flac/i, /dsd/i, /母带/i, /黑胶/i, /全景声/i, /dolby/i];
const STREAM_HINTS = [/纯享/i, /完整版/i, /合集/i, /歌单/i, /循环/i, /动态歌词/i, /歌词版/i, /伴奏/i, /纯音乐/i, /全曲/i, /小时/i];
const DEMOTED_HINTS = [
    /教程/i, /教学/i, /课程/i, /课堂/i, /网课/i, /解析/i, /讲解/i, /测评/i, /解说/i,
    /reaction/i, /直播回放/i, /录屏/i, /采访/i, /闲聊/i, /vlog/i, /钢琴课/i, /吉他课/i,
];

function hintHits(text, hints) {
    let hits = 0;
    for (const hint of hints) if (hint.test(text)) hits += 1;
    return hits;
}

function musicVideoScore(item) {
    const title = clean(item?.title);
    const tag = String(item?.tag || '');
    const description = clean(item?.description || item?.desc);
    const author = String(item?.author || item?.uname || '');
    const typename = String(item?.typename || '');
    let score = 0;
    if (typename.includes('音乐')) score += 60;
    score += Math.min(90, hintHits(`${title} ${tag}`, LOSSLESS_HINTS) * 45);
    score += Math.min(60, hintHits(description, LOSSLESS_HINTS) * 10);
    score += Math.min(75, hintHits(`${title} ${tag}`, STREAM_HINTS) * 25);
    score += Math.min(60, hintHits(author, AUTHOR_MUSIC_HINTS) * 60);
    score -= Math.min(360, hintHits(`${title} ${tag}`, DEMOTED_HINTS) * 180);
    score -= Math.min(120, hintHits(description, DEMOTED_HINTS) * 60);
    score -= Math.min(120, hintHits(author, DEMOTED_HINTS) * 120);
    if (/直播|录屏/.test(tag)) score -= 80;
    const seconds = parseDuration(item?.duration) / 1000;
    if (seconds >= 1800) score += 25;
    else if (seconds >= 600) score += 10;
    score += Math.min(20, Math.log10(Number(item?.play || 0) + 1) * 4);
    return score;
}

function musicUserScore(user) {
    const name = clean(user?.uname);
    const sign = clean(user?.usign);
    let score = 0;
    score += Math.min(80, hintHits(name, AUTHOR_MUSIC_HINTS) * 80);
    score += Math.min(50, hintHits(sign, AUTHOR_MUSIC_HINTS) * 50);
    score -= Math.min(200, hintHits(`${name} ${sign}`, DEMOTED_HINTS) * 100);
    score += Math.min(15, Math.log10(Number(user?.videos || 0) + 1) * 5);
    return score;
}

function rankByScore(items, scorer) {
    return items
        .map((item, index) => ({ item, index, score: scorer(item) }))
        .sort((left, right) => right.score - left.score || left.index - right.index)
        .map((entry) => entry.item);
}

async function search(host, text, kind, offset = 0) {
    const keyword = String(text || '').trim();
    if (!keyword) return emptyPage(offset);
    const start = Math.max(0, Number(offset) || 0);
    const page = Math.floor(start / PAGE_SIZE) + 1;

    if (kind === 'album' || kind === 'playlist') {
        return emptyPage(
            offset,
            kind === 'album'
                ? 'B 站音乐以视频形式提供，请搜索歌曲（视频）或 UP 主'
                : 'B 站歌单无法直接检索，请搜索视频或使用收藏夹',
        );
    }

    if (kind === 'artist') {
        const json = await api(host, '/x/web-interface/wbi/search/type', {
            search_type: 'bili_user',
            keyword,
            page,
            page_size: PAGE_SIZE,
        });
        const results = json?.data?.result || [];
        const items = rankByScore(results, musicUserScore).map(artistFromUser).filter(Boolean);
        const total = Number(json?.data?.numResults || 0);
        const totalPages = Number(json?.data?.numPages || 0);
        return {
            items,
            rawCount: results.length,
            total,
            more: totalPages ? page < totalPages : results.length === PAGE_SIZE,
            ...(items.length ? {} : { notice: '没有找到相关 UP 主' }),
        };
    }

    const order = String(host.env()['RHINE_BILI_ORDER'] || 'totalrank');
    const allowedOrders = ['totalrank', 'pubdate', 'click', 'dm'];
    const params = {
        search_type: 'video',
        keyword,
        page,
        page_size: PAGE_SIZE,
        order: allowedOrders.includes(order) ? order : 'totalrank',
    };
    // 默认限定 B 站音乐分区，排除日常、游戏等无关分区；结果过少时退回全站检索。
    let json = await api(host, '/x/web-interface/wbi/search/type', { ...params, tids: 3 });
    let results = json?.data?.result || [];
    if (!results.length) {
        json = await api(host, '/x/web-interface/wbi/search/type', params);
        results = json?.data?.result || [];
    }
    const items = rankByScore(results, musicVideoScore).map(trackFromSearch).filter(Boolean);
    const total = Number(json?.data?.numResults || 0);
    const totalPages = Number(json?.data?.numPages || 0);
    return {
        items,
        rawCount: results.length,
        total,
        more: totalPages ? page < totalPages : results.length === PAGE_SIZE,
        ...(items.length ? {} : { notice: '没有找到相关视频，试试其他关键词' }),
    };
}

const viewCache = new Map();

async function videoInfo(host, id) {
    const key = String(id || '').trim();
    if (!key) throw new BiliError('请先选择一首歌曲', { code: 400 });
    const hit = viewCache.get(key);
    if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data;
    const numeric = /^\d+$/.test(key);
    const json = await api(host, '/x/web-interface/view', numeric ? { aid: key } : { bvid: key }, { wbi: false });
    const data = json?.data;
    if (!data || !data.bvid) throw new BiliError('视频不存在或已失效', { code: 400 });
    const entry = { at: Date.now(), data };
    viewCache.set(key, entry);
    viewCache.set(data.bvid, entry);
    viewCache.set(String(data.aid), entry);
    return data;
}

const favTrackCache = new Map();
const MAX_FAV_TRACKS = 300;

async function songs(host, ids) {
    const list = Array.isArray(ids) ? ids.slice(0, 100) : [];
    const tracks = [];
    let fetched = 0;
    for (const id of list) {
        const cached = favTrackCache.get(String(id));
        if (cached) {
            tracks.push(cached.track);
            continue;
        }
        if (fetched >= 20) continue;
        try {
            tracks.push(trackFromView(await videoInfo(host, id)));
            fetched += 1;
        } catch {
            // Skip unavailable videos instead of failing the whole batch.
        }
    }
    return tracks;
}

function musicFolderRank(title) {
    let score = 0;
    if (/音乐|歌单|热歌|无损|Hi-?Res/i.test(title)) score += 2;
    if (/收藏|歌/i.test(title)) score += 1;
    return score;
}

function playlistFromFolder(folder, uid) {
    const id = String(folder?.id ?? folder?.media_id ?? folder?.fid ?? '');
    if (!/^\d+$/.test(id)) return null;
    const title = clean(folder?.title) || '收藏夹';
    const mid = String(folder?.mid ?? uid ?? '');
    return {
        provider: PROVIDER,
        kind: 'playlist',
        id,
        key: `${PROVIDER}:playlist:${id}`,
        title,
        artist: 'B 站收藏夹',
        artists: [],
        creatorID: mid,
        cover: normalizeUrl(folder?.cover),
        trackCount: Number(folder?.media_count || 0),
        owned: true,
    };
}

function trackFromFav(media) {
    const aid = media?.id ?? media?.media_id;
    const bvid = media?.bv_id || media?.bvid;
    const title = clean(media?.title);
    if (!aid || !bvid || !title) return null;
    const type = Number(media?.type);
    if (Number.isFinite(type) && type !== 2) return null;
    const upper = media?.upper || {};
    const artistName = clean(upper.name || '');
    const artistID = String(upper.mid || '');
    return {
        provider: PROVIDER,
        kind: 'song',
        id: String(aid),
        key: `${PROVIDER}:song:${aid}`,
        title,
        artist: artistName,
        artists: artistName ? [{ id: artistID, name: artistName }] : [],
        creatorID: artistID,
        album: '',
        cover: normalizeUrl(media?.cover),
        description: clean(media?.intro).slice(0, 2000),
        date: dateFrom(media?.pubtime || media?.ctime),
        duration: parseDuration(Number(media?.duration || 0)),
        mediaId: bvid,
        songID: Number(aid),
        extensions: {
            bvid,
            aid: Number(aid),
            views: Number(media?.cnt_info?.play || 0),
            danmaku: Number(media?.cnt_info?.danmaku || 0),
        },
    };
}

/** 我的收藏夹：读取 B 站当前账号创建的全部收藏夹。 */
async function userPlaylists(host, uid) {
    let mid = String(uid || '').trim();
    if (!mid) {
        try {
            const nav = await navInfo(host);
            mid = String(nav?.data?.mid || '');
        } catch {
            mid = '';
        }
    }
    if (!mid) return emptyPage(0, '请先扫码登录 B 站后查看收藏夹');
    let folders = [];
    try {
        const json = await zoneRequest(host, '/x/v3/fav/folder/created/list-all', { up_mid: mid });
        folders = json?.data?.list || [];
        if (!folders.length) {
            const paged = await zoneRequest(host, '/x/v3/fav/folder/created/list', {
                up_mid: mid,
                pn: 1,
                ps: 50,
            });
            folders = paged?.data?.list || [];
        }
    } catch (error) {
        throw error;
    }
    const items = folders
        .map((folder) => playlistFromFolder(folder, mid))
        .filter(Boolean)
        .sort((left, right) => musicFolderRank(right.title) - musicFolderRank(left.title));
    return {
        items,
        rawCount: items.length,
        total: items.length,
        more: false,
        ...(items.length ? {} : { notice: '没有读取到收藏夹；若 B 站登录已过期，请重新扫码登录' }),
    };
}

/** 打开收藏夹：读取全部视频（最多 300 条），供目录分页直接复用。 */
async function favoriteDetail(host, ref) {
    const folderId = String(ref?.id || '').trim();
    if (!/^\d+$/.test(folderId)) throw new BiliError('收藏夹 ID 无效', { code: 400 });
    let info = null;
    const tracks = [];
    const seen = new Set();
    let page = 1;
    let hasMore = true;
    while (page <= 15 && hasMore && tracks.length < MAX_FAV_TRACKS) {
        const json = await zoneRequest(host, '/x/v3/fav/resource/list', {
            media_id: folderId,
            pn: page,
            ps: PAGE_SIZE,
            platform: 'web',
            keyword: '',
            order: 'mtime',
            type: 0,
            tid: 0,
        });
        const data = json?.data;
        if (!data) break;
        if (!info) info = data.info || null;
        const medias = data.medias || [];
        for (const media of medias) {
            const track = trackFromFav(media);
            if (track && !seen.has(track.id)) {
                seen.add(track.id);
                tracks.push(track);
                favTrackCache.set(track.id, { at: Date.now(), track });
            }
        }
        hasMore = !!data.has_more && medias.length > 0;
        page += 1;
    }
    if (!tracks.length && !info) {
        throw new BiliError('收藏夹读取失败，请确认 B 站登录有效后重试', { code: 400, authExpired: true });
    }
    const entity = playlistFromFolder(
        {
            id: folderId,
            mid: info?.mid ?? ref?.creatorID,
            title: info?.title || ref?.title,
            cover: info?.cover || ref?.cover,
            media_count: info?.media_count ?? tracks.length,
        },
        String(ref?.creatorID || ''),
    );
    if (!entity) throw new BiliError('收藏夹信息无效', { code: 400 });
    if (!entity.cover && tracks[0]?.cover) entity.cover = tracks[0].cover;
    entity.trackCount = Number(info?.media_count ?? tracks.length);
    return [entity, tracks, tracks.map((track) => track.id)];
}

let guestCookies = { value: '', at: 0 };

async function guestBuvidCookie() {
    if (guestCookies.value && Date.now() - guestCookies.at < 30 * 60 * 1000) return guestCookies.value;
    const json = await requestJson(`${API}/x/frontend/finger/spi`, { host: null, capture: false });
    const data = json?.data || {};
    if (!data.b_3 || !data.b_4) throw new BiliError('无法取得 B 站设备标识', { code: 400 });
    guestCookies = {
        value: `buvid3=${data.b_3}; buvid4=${data.b_4}; b_nut=${Math.floor(Date.now() / 1000)}`,
        at: Date.now(),
    };
    return guestCookies.value;
}

let lastSpaceAt = 0;

async function spaceVideoPage(host, mid, pageNo) {
    const wait = 1200 - (Date.now() - lastSpaceAt);
    if (wait > 0) await sleep(wait);
    lastSpaceAt = Date.now();
    const attempt = async () => {
        await ensureWbi(host);
        const query = signedQuery({
            mid,
            pn: pageNo,
            ps: PAGE_SIZE,
            order: 'pubdate',
            keyword: '',
            tid: 0,
            platform: 'h5',
            web_location: 1280305,
            gaia_source: 'm_station',
        });
        const guest = await guestBuvidCookie();
        const cookie = [cookieHeader(host), guest].filter(Boolean).join('; ');
        const json = await requestJson(`${API}/x/space/wbi/arc/search?${query}`, {
            host,
            userAgent: MOBILE_UA,
            referer: `https://space.bilibili.com/${mid}`,
            cookie,
            capture: false,
        });
        return {
            vlist: json?.data?.list?.vlist || [],
            count: Number(json?.data?.page?.count || 0),
        };
    };
    let lastError = null;
    for (const delay of [0, 3000, 7000]) {
        if (delay) await sleep(delay);
        try {
            return await attempt();
        } catch (error) {
            lastError = error;
            if (!error?.retryable) throw error;
            wbi = { key: '', at: 0 };
            lastSpaceAt = Date.now();
        }
    }
    throw lastError;
}

function trackFromSpace(item, ref) {
    const aid = item?.aid;
    const bvid = item?.bvid;
    const title = clean(item?.title);
    if (!aid || !bvid || !title) return null;
    const artistName = clean(item?.author || ref?.title || ref?.artist || '');
    const artistID = String(item?.mid || ref?.id || '');
    return {
        provider: PROVIDER,
        kind: 'song',
        id: String(aid),
        key: `${PROVIDER}:song:${aid}`,
        title,
        artist: artistName,
        artists: artistName ? [{ id: artistID, name: artistName }] : [],
        creatorID: artistID,
        album: '',
        cover: normalizeUrl(item?.pic),
        description: clean(item?.description).slice(0, 2000),
        date: dateFrom(item?.pubdate || item?.created),
        duration: parseDuration(item?.length || Number(item?.duration || 0)),
        mediaId: bvid,
        songID: Number(aid),
        extensions: {
            bvid,
            aid: Number(aid),
            views: Number(item?.play || item?.stat?.view || 0),
            danmaku: Number(item?.video_review || item?.stat?.danmaku || 0),
        },
    };
}

function trackFromArchive(item, ref) {
    const aid = item?.aid;
    const bvid = item?.bvid;
    const title = clean(item?.title);
    if (!aid || !bvid || !title) return null;
    const artistName = clean(ref?.title || ref?.artist || '');
    const artistID = String(ref?.id || '');
    return {
        provider: PROVIDER,
        kind: 'song',
        id: String(aid),
        key: `${PROVIDER}:song:${aid}`,
        title,
        artist: artistName,
        artists: artistName ? [{ id: artistID, name: artistName }] : [],
        creatorID: artistID,
        album: '',
        cover: normalizeUrl(item?.pic),
        date: dateFrom(item?.pubdate || item?.ctime),
        duration: parseDuration(Number(item?.duration || 0)),
        mediaId: bvid,
        songID: Number(aid),
        extensions: {
            bvid,
            aid: Number(aid),
            views: Number(item?.stat?.view || 0),
            danmaku: Number(item?.stat?.danmaku || 0),
        },
    };
}

// 空间接口被风控时，退回合集内容，再退回按 UP 主名搜索并校验 mid。
async function spaceFallback(host, mid, name) {
    try {
        const json = await api(
            host,
            '/x/polymer/web-space/seasons_series_list',
            { mid, page_num: 1, page_size: 20 },
            { wbi: false },
        );
        const lists = json?.data?.items_lists || {};
        const seen = new Set();
        const archives = [];
        for (const group of [...(lists.seasons_list || []), ...(lists.series_list || [])]) {
            for (const archive of group?.archives || []) {
                if (!archive?.bvid || seen.has(archive.bvid)) continue;
                seen.add(archive.bvid);
                archives.push(archive);
            }
        }
        const items = archives.map((archive) => trackFromArchive(archive, { id: mid, title: name })).filter(Boolean);
        if (items.length) {
            return { items, notice: 'B 站空间接口受限，已改为读取该 UP 主的合集内容' };
        }
    } catch {
        // Try the next fallback.
    }
    try {
        const json = await api(host, '/x/web-interface/wbi/search/type', {
            search_type: 'video',
            keyword: name,
            page: 1,
            page_size: 50,
            order: 'pubdate',
        });
        const results = (json?.data?.result || []).filter(
            (item) => String(item?.mid || '') === String(mid) && item?.bvid,
        );
        const items = results.map(trackFromSearch).filter(Boolean);
        if (items.length) {
            return { items, notice: 'B 站空间接口受限，已改为关键词检索到的该 UP 主视频' };
        }
    } catch {
        // Fall through to empty.
    }
    return { items: [], notice: '未能读取该 UP 主的投稿，请稍后重试' };
}

/** 歌手页曲目：读取 UP 主空间全部投稿，按发布时间分页。 */
async function trackPage(host, ref, offset = 0) {
    const mid = String(ref?.id || ref?.creatorID || '').trim();
    if (!mid) throw new BiliError('无法确定该 UP 主', { code: 400 });
    const name = clean(ref?.title || ref?.artist || '');
    const start = Math.max(0, Number(offset) || 0);
    const page = Math.floor(start / PAGE_SIZE) + 1;
    try {
        const { vlist, count } = await spaceVideoPage(host, mid, page);
        const items = vlist.map((item) => trackFromSpace(item, ref)).filter(Boolean);
        return {
            items,
            rawCount: vlist.length,
            total: count,
            more: page * PAGE_SIZE < count,
            ...(items.length ? {} : { notice: '该 UP 主暂无可读取的投稿' }),
        };
    } catch (error) {
        if (start > 0) throw error;
        const fallback = await spaceFallback(host, mid, name);
        return {
            items: fallback.items,
            rawCount: fallback.items.length,
            total: fallback.items.length,
            more: false,
            notice: fallback.notice,
        };
    }
}

async function detail(host, ref) {
    const kind = ref?.kind;
    if (kind === 'playlist') {
        return favoriteDetail(host, ref);
    }
    if (kind === 'song') {
        const data = await videoInfo(host, ref.id || ref.mediaId);
        return [trackFromView(data), [], []];
    }
    if (kind === 'artist') {
        const id = String(ref.id || '');
        const name = clean(ref.title || ref.artist || '') || 'B 站 UP 主';
        return [
            {
                provider: PROVIDER,
                kind: 'artist',
                id,
                key: `${PROVIDER}:artist:${id}`,
                title: name,
                artist: name,
                artists: [{ id, name }],
                creatorID: id,
                cover: normalizeUrl(ref.cover),
                description: clean(ref.description).slice(0, 500),
            },
            [],
            [],
        ];
    }
    throw new BiliError('B 站不支持该条目类型', { code: 400 });
}

let proxyState = null;
let proxyPromise = null;
let proxySeq = 0;
const proxyEntries = new Map();

async function ensureProxy() {
    if (proxyState) return proxyState;
    if (proxyPromise) return proxyPromise;
    proxyPromise = new Promise((resolve, reject) => {
        const token = crypto.randomBytes(16).toString('hex');
        const server = http.createServer((request, response) => handleProxy(token, request, response));
        server.once('error', (error) => {
            proxyPromise = null;
            reject(new BiliError(`无法启动本机音频代理：${error.message}`, { code: 400 }));
        });
        server.listen(0, '127.0.0.1', () => {
            server.unref();
            proxyState = { server, token, port: server.address().port };
            resolve(proxyState);
        });
    });
    return proxyPromise;
}

function allowedCdn(hostname) {
    const host = String(hostname || '').toLowerCase();
    return (
        host === 'bilivideo.com' ||
        host.endsWith('.bilivideo.com') ||
        host.endsWith('.bilivideo.cn') ||
        host.endsWith('.akamaized.net') ||
        host.endsWith('.szbdyd.com')
    );
}

function handleProxy(token, request, response) {
    const prefix = `/stream/${token}/`;
    let url;
    try {
        url = new URL(request.url, 'http://127.0.0.1');
    } catch {
        response.writeHead(400);
        response.end();
        return;
    }
    if (!url.pathname.startsWith(prefix)) {
        response.writeHead(403);
        response.end();
        return;
    }
    const name = url.pathname.slice(prefix.length);
    const id = name.split('.')[0];
    const entry = proxyEntries.get(id);
    if (!entry) {
        response.writeHead(404);
        response.end();
        return;
    }
    let target;
    try {
        target = new URL(entry.url);
    } catch {
        response.writeHead(404);
        response.end();
        return;
    }
    if (target.protocol !== 'https:' || !allowedCdn(target.hostname)) {
        response.writeHead(403);
        response.end();
        return;
    }
    const headers = {
        'User-Agent': UA,
        Referer: REFERER,
        Accept: '*/*',
        'Accept-Encoding': 'identity',
    };
    if (request.headers.range) headers.Range = request.headers.range;
    const upstream = https.request(
        target,
        { method: request.method === 'HEAD' ? 'HEAD' : 'GET', headers, timeout: 20000 },
        (remote) => {
            const outgoing = {};
            for (const key of [
                'content-type',
                'content-length',
                'content-range',
                'accept-ranges',
                'etag',
                'last-modified',
                'cache-control',
            ]) {
                if (remote.headers[key]) outgoing[key] = remote.headers[key];
            }
            response.writeHead(remote.statusCode || 502, outgoing);
            if (request.method === 'HEAD') {
                remote.resume();
                response.end();
            } else {
                remote.pipe(response);
            }
        },
    );
    upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
    upstream.on('error', () => {
        if (!response.headersSent) response.writeHead(502);
        response.end();
    });
    request.on('close', () => {
        if (!response.writableEnded) upstream.destroy();
    });
    upstream.end();
}

async function proxyUrl(targetUrl, kind) {
    const proxy = await ensureProxy();
    if (proxyEntries.size > 200) {
        const cutoff = Date.now() - 6 * 60 * 60 * 1000;
        for (const [key, value] of proxyEntries) {
            if (value.at < cutoff) proxyEntries.delete(key);
        }
    }
    const id = `${(++proxySeq).toString(36)}${crypto.randomBytes(4).toString('hex')}`;
    proxyEntries.set(id, { url: targetUrl, at: Date.now() });
    const extension = kind === 'flac' ? 'flac' : kind === 'dolby' ? 'ec3' : 'm4a';
    return `http://127.0.0.1:${proxy.port}/stream/${proxy.token}/${id}.${extension}`;
}

function pickBestAudio(audios) {
    let best = null;
    for (const audio of audios) {
        if (!best || Number(audio.bandwidth || 0) > Number(best.bandwidth || 0)) best = audio;
    }
    return best;
}

function normalizeQuality(qualityId) {
    const value = String(qualityId || '');
    if (value === 'auto' || value === 'flac' || value === 'dolby') return value;
    const numeric = Number(value);
    if (numeric === 64 || numeric === 132 || numeric === 192) return String(numeric);
    return 'auto';
}

async function playback(host, ref, qualityId) {
    const data = await videoInfo(host, ref?.id || ref?.mediaId || ref?.extensions?.bvid);
    const cid = data?.pages?.[0]?.cid;
    if (!cid) throw new BiliError('该视频没有可用的播放分片', { code: 400 });
    const requested = normalizeQuality(qualityId);
    const json = await api(host, '/x/player/wbi/playurl', {
        bvid: data.bvid,
        cid,
        fnval: 4048,
        fnver: 0,
        fourk: 1,
        qn: 127,
        platform: 'pc',
    });
    const dash = json?.data?.dash;
    if (!dash) throw new BiliError('该视频没有可播放的音频流', { code: 400 });
    const audios = Array.isArray(dash.audio) ? dash.audio : [];
    const flac = dash.flac?.audio || null;
    const dolby = Array.isArray(dash.dolby?.audio) ? dash.dolby.audio[0] : dash.dolby?.audio || null;

    let stream = null;
    let kind = 'aac';
    let fallback = false;
    let restriction = '';

    if (requested === 'auto') {
        // 会员登录后自动优先无损；无权限或视频不支持时静默使用最高可用 AAC。
        if (flac) {
            stream = flac;
            kind = 'flac';
        } else if (dolby) {
            stream = dolby;
            kind = 'dolby';
        } else {
            stream = pickBestAudio(audios);
        }
    } else if (requested === 'flac') {
        if (flac) {
            stream = flac;
            kind = 'flac';
        } else {
            stream = pickBestAudio(audios);
            fallback = true;
            restriction = '该视频未提供 Hi-Res 无损音质，或当前账号没有大会员权限，已自动回退';
        }
    } else if (requested === 'dolby') {
        if (dolby) {
            stream = dolby;
            kind = 'dolby';
        } else {
            stream = pickBestAudio(audios);
            fallback = true;
            restriction = '该视频未提供杜比全景声，已自动回退';
        }
    } else {
        stream = audios.find((audio) => Number(audio.id) === Number(requested)) || pickBestAudio(audios);
        if (!audios.some((audio) => Number(audio.id) === Number(requested))) {
            fallback = true;
            restriction = '该视频不提供所选音质，已自动回退到可用音质';
        }
    }
    const sourceUrl = stream?.baseUrl || stream?.base_url;
    if (!stream || !sourceUrl) throw new BiliError('未能取得可播放的音频地址', { code: 400 });

    const url = await proxyUrl(sourceUrl, kind);
    const tier = kind === 'flac' ? 'lossless' : kind === 'dolby' ? 'hires' : 'hq';
    return {
        url,
        format: kind === 'flac' ? 'flac' : kind === 'dolby' ? 'ec3' : 'm4a',
        tier,
        providerTier: String(stream.id || kind),
        bitrate: Number(stream.bandwidth || 0),
        qualityId: requested,
        ...(fallback ? { qualityFallback: String(stream.id || '') } : {}),
        ...(restriction ? { restriction } : {}),
    };
}

async function lyrics(host, ref) {
    try {
        const data = await videoInfo(host, ref?.id || ref?.mediaId);
        const cid = data?.pages?.[0]?.cid;
        if (!cid) return null;
        const json = await api(host, '/x/player/wbi/v2', { bvid: data.bvid, cid });
        const subtitles = json?.data?.subtitle?.subtitles || [];
        const picked =
            subtitles.find((item) => /^zh/i.test(String(item.lan || ''))) || subtitles[0] || null;
        if (!picked || !picked.subtitle_url) return null;
        const target = normalizeUrl(picked.subtitle_url);
        const response = await fetch(target, {
            headers: { 'User-Agent': UA, Referer: REFERER },
            signal: AbortSignal.timeout(15000),
        });
        const document = await response.json();
        const lines = (document?.body || [])
            .map((line) => ({
                startMs: Math.max(0, Math.round(Number(line.from || 0) * 1000)),
                endMs: Math.max(0, Math.round(Number(line.to || 0) * 1000)),
                text: String(line.content || '').trim(),
            }))
            .filter((line) => line.text);
        if (!lines.length) return null;
        return { version: 1, source: PROVIDER, timing: 'line', offsetMs: 0, lines };
    } catch {
        return null;
    }
}

function durationText(seconds) {
    const total = Math.max(0, Math.round(seconds));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const rest = total % 60;
    const pad = (value) => String(value).padStart(2, '0');
    return hours ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${minutes}:${pad(rest)}`;
}

const PARTITION_NAMES = {
    130: '音乐综合',
    131: '音乐现场',
    132: '演奏',
    193: 'MV',
    243: '乐评盘点',
};

function partitionName(data) {
    const named = clean(data.tname || data.tname_v2);
    if (named) return named;
    const tid = Number(data.tid || 0);
    if (PARTITION_NAMES[tid]) return PARTITION_NAMES[tid];
    if ((tid >= 130 && tid <= 199) || (tid >= 240 && tid <= 249)) return '音乐区';
    return '未知';
}

/** 歌曲百科：B 站视频简介与投稿信息，对应应用详情页的“歌曲百科”。 */
async function wiki(host, id) {
    let data;
    try {
        data = await videoInfo(host, id);
    } catch {
        return '暂无视频简介';
    }
    let tags = [];
    try {
        const json = await api(host, '/x/tag/archive/tags', { bvid: data.bvid }, { wbi: false });
        tags = (json?.data || []).map((tag) => clean(tag?.tag_name)).filter(Boolean).slice(0, 12);
    } catch {
        // Tag lookup is optional.
    }
    const stats = data.stat || {};
    const description = clean(data.desc) || '暂无视频简介';
    const lines = [
        description,
        '',
        '【视频信息】',
        `UP 主：${clean(data.owner?.name) || '未知'}`,
        `发布时间：${dateFrom(data.pubdate) || '未知'}`,
        `分区：${partitionName(data)}`,
        `时长：${durationText(Number(data.duration || 0))}`,
        `播放：${Number(stats.view || 0)}　弹幕：${Number(stats.danmaku || 0)}　点赞：${Number(
            stats.like || 0,
        )}　投币：${Number(stats.coin || 0)}　收藏：${Number(stats.favorite || 0)}`,
        ...(tags.length ? [`标签：${tags.join('、')}`] : []),
        `BV 号：${data.bvid}`,
        `链接：https://www.bilibili.com/video/${data.bvid}`,
    ];
    return lines.join('\n').slice(0, 19000);
}

// 自定义音乐 UP 主列表：发现页「我的音乐UP主」与「UP主更新」。
let upListState = { path: '', at: 0, items: [] };
let uploadsCache = { key: '', at: 0, list: [] };

function upListPath(host) {
    try {
        const env = host.env() || {};
        if (env.RHINE_BILI_UP_PATH) return env.RHINE_BILI_UP_PATH;
    } catch {
        // Fall through to the temp location.
    }
    return path.join(process.env.TEMP || process.cwd(), 'bilibili-up-list.json');
}

function loadUpList(host) {
    const file = upListPath(host);
    if (upListState.path === file && Date.now() - upListState.at < 3000) return upListState.items;
    let items = [];
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (Array.isArray(parsed.items)) {
            items = parsed.items.filter((item) => /^\d+$/.test(String(item?.id || '')));
        }
    } catch {
        items = [];
    }
    upListState = { path: file, at: Date.now(), items };
    return items;
}

function saveUpList(host, items) {
    const file = upListPath(host);
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const temporary = `${file}.tmp`;
        fs.writeFileSync(temporary, JSON.stringify({ version: 1, items }, null, 2));
        fs.renameSync(temporary, file);
    } catch {
        // Keep the in-memory list when the disk write fails.
    }
    upListState = { path: file, at: Date.now(), items };
    uploadsCache = { key: '', at: 0, list: [] };
}

function artistFromSaved(item) {
    const id = String(item.id);
    const name = clean(item.name) || `UP 主 ${id}`;
    return {
        provider: PROVIDER,
        kind: 'artist',
        id,
        key: `${PROVIDER}:artist:${id}`,
        title: name,
        artist: name,
        artists: [{ id, name }],
        creatorID: id,
        cover: normalizeUrl(item.cover),
        description: clean(item.description),
    };
}

async function artistCard(host, mid) {
    const cached = artistMetaCache.get(String(mid));
    if (cached && Date.now() - cached.at < 24 * 60 * 60 * 1000) return cached;
    const json = await api(host, '/x/web-interface/card', { mid }, { wbi: false });
    const card = json?.data?.card || {};
    rememberArtist({ id: String(mid), name: card.name, cover: card.face, description: card.sign });
    return artistMetaCache.get(String(mid));
}

async function mutate(host, route, values) {
    const value = values && typeof values === 'object' ? values : {};
    if (route === '/artist/sub') {
        const id = String(value.id || '').trim();
        if (!/^\d+$/.test(id)) throw new BiliError('UP 主 ID 无效', { code: 400 });
        const remove = Number(value.t) === 2;
        let items = loadUpList(host).slice();
        const exists = items.some((item) => String(item.id) === id);
        if (remove) {
            if (exists) saveUpList(host, items.filter((item) => String(item.id) !== id));
            return { applied: true, state: 'not-subscribed' };
        }
        if (!exists) {
            let meta = artistMetaCache.get(id);
            if (!meta) {
                try {
                    meta = await artistCard(host, id);
                } catch {
                    meta = null;
                }
            }
            items.push({
                id,
                name: meta?.name || `UP 主 ${id}`,
                cover: meta?.cover || '',
                description: meta?.description || '',
                addedAt: Date.now(),
            });
            saveUpList(host, items);
        }
        return { applied: true, state: 'subscribed' };
    }
    throw new BiliError(`暂不支持的操作：${route}`, { code: 400 });
}

async function uploadsFeed(host, start) {
    const saved = loadUpList(host);
    if (!saved.length) {
        return emptyPage(start, '还没有添加 UP 主：在音乐 UP 主主页点“收藏歌手”即可加入');
    }
    const key = saved.map((item) => String(item.id)).join(',');
    if (uploadsCache.key !== key || Date.now() - uploadsCache.at > 5 * 60 * 1000) {
        const merged = [];
        for (const up of saved.slice(0, 8)) {
            try {
                const { vlist } = await spaceVideoPage(host, String(up.id), 1);
                for (const video of vlist) merged.push({ video, up });
            } catch {
                // Skip a UP when the space API is rate limited.
            }
        }
        merged.sort(
            (left, right) =>
                Number(right.video.pubdate || right.video.created || 0) -
                Number(left.video.pubdate || left.video.created || 0),
        );
        const seen = new Set();
        const list = [];
        for (const { video, up } of merged) {
            if (!video?.bvid || seen.has(video.bvid)) continue;
            seen.add(video.bvid);
            const track = trackFromSpace(video, { id: String(up.id), title: up.name });
            if (track) list.push(track);
        }
        uploadsCache = { key, at: Date.now(), list };
    }
    const list = uploadsCache.list || [];
    const slice = list.slice(start, start + PAGE_SIZE);
    return {
        items: slice,
        rawCount: slice.length,
        total: list.length,
        more: start + PAGE_SIZE < list.length,
        ...(slice.length ? {} : { notice: '这些 UP 主暂时没有可读取的投稿' }),
    };
}

// B 站音乐专区：热门榜 + 音乐分区，对应应用的“音乐专区”入口。
const ZONE_CATEGORIES = [
    { id: '3', name: '全部音乐' },
    { id: '130', name: '音乐综合' },
    { id: '131', name: '音乐现场' },
    { id: '132', name: '演奏' },
    { id: '193', name: 'MV' },
    { id: '243', name: '乐评盘点' },
];

async function zoneRequest(host, endpoint, params) {
    const query = Object.keys(params)
        .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(String(params[key]))}`)
        .join('&');
    const guest = await guestBuvidCookie();
    const cookie = [cookieHeader(host), guest].filter(Boolean).join('; ');
    return requestJson(`${API}${endpoint}${query ? '?' + query : ''}`, {
        host,
        userAgent: UA,
        referer: REFERER,
        cookie,
        capture: false,
    });
}

const rankingCache = new Map();

async function rankingList(host, rid) {
    const cached = rankingCache.get(String(rid));
    if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.list;
    const attempt = async () => {
        const json = await zoneRequest(host, '/x/web-interface/ranking/v2', { rid, type: 'all' });
        return json?.data?.list || [];
    };
    const legacy = async () => {
        const json = await zoneRequest(host, '/x/web-interface/ranking', { rid: 3, day: 3 });
        return json?.data?.list || [];
    };
    try {
        const list = await attempt();
        rankingCache.set(String(rid), { at: Date.now(), list });
        return list;
    } catch (error) {
        if (!error?.retryable) throw error;
        await sleep(2500);
        try {
            const list = await attempt();
            rankingCache.set(String(rid), { at: Date.now(), list });
            return list;
        } catch {
            if (rid !== 3) throw error;
            const list = await legacy();
            rankingCache.set(String(rid), { at: Date.now(), list });
            return list;
        }
    }
}

async function newlistPage(host, rid, page) {
    const json = await zoneRequest(host, '/x/web-interface/newlist', {
        rid,
        pn: page,
        ps: PAGE_SIZE,
        type: 0,
    });
    return {
        archives: json?.data?.archives || [],
        count: Number(json?.data?.page?.count || 0),
    };
}

async function categories() {
    return ZONE_CATEGORIES;
}

async function discover(host, tab, offset = 0, category) {
    const start = Math.max(0, Number(offset) || 0);
    const page = Math.floor(start / PAGE_SIZE) + 1;
    if (tab === 'artists') {
        const saved = loadUpList(host);
        const slice = saved.slice(start, start + PAGE_SIZE);
        return {
            items: slice.map(artistFromSaved),
            rawCount: slice.length,
            total: saved.length,
            more: start + PAGE_SIZE < saved.length,
            ...(saved.length ? {} : { notice: '还没有添加 UP 主：在音乐 UP 主主页点“收藏歌手”即可加入' }),
        };
    }
    if (tab === 'uploads') {
        return uploadsFeed(host, start);
    }
    const categoryId = Number(category) || 3;
    const isCategories = tab === 'categories';
    const rid = isCategories ? categoryId : 3;
    const withCategory = isCategories ? { category: String(rid) } : {};

    // 分区榜接口不支持子分区，分区内容直接取音乐总榜并按分区筛选。
    if (rid !== 3) {
        try {
            const main = await rankingList(host, 3);
            const filtered = main.filter((item) => Number(item?.tid) === rid);
            const slice = filtered.slice(start, start + PAGE_SIZE);
            return {
                items: slice.map(trackFromRanking).filter(Boolean),
                rawCount: slice.length,
                total: filtered.length,
                more: start + PAGE_SIZE < filtered.length,
                ...withCategory,
                ...(slice.length ? {} : { notice: '该分区暂无热门内容' }),
            };
        } catch {
            try {
                const latest = await newlistPage(host, 3, page);
                const archives = latest.archives.filter((item) => Number(item?.tid) === rid);
                const items = archives.map(trackFromRanking).filter(Boolean);
                return {
                    items,
                    rawCount: archives.length,
                    total: items.length,
                    more: false,
                    ...withCategory,
                    notice: '排行榜暂时受限，已改用最新投稿',
                };
            } catch {
                return {
                    ...emptyPage(offset, '音乐专区暂时不可用，请稍后重试'),
                    ...withCategory,
                };
            }
        }
    }
    try {
        const list = await rankingList(host, 3);
        const slice = list.slice(start, start + PAGE_SIZE);
        return {
            items: slice.map(trackFromRanking).filter(Boolean),
            rawCount: slice.length,
            total: list.length,
            more: start + PAGE_SIZE < list.length,
        };
    } catch {
        try {
            const latest = await newlistPage(host, 3, page);
            const items = latest.archives.map(trackFromRanking).filter(Boolean);
            return {
                items,
                rawCount: latest.archives.length,
                total: latest.count,
                more: page * PAGE_SIZE < latest.count,
                notice: '排行榜暂时受限，已改用最新投稿',
            };
        } catch {
            return emptyPage(offset, '音乐专区暂时不可用，请稍后重试');
        }
    }
}

async function account(host) {
    const json = await navInfo(host);
    const data = json?.data;
    if (!data?.isLogin) return null;
    return { uid: String(data.mid || ''), nickname: clean(data.uname) || 'B 站用户' };
}

async function vip(host) {
    const json = await navInfo(host);
    const data = json?.data || {};
    const status = Number(data.vipStatus || 0);
    const type = Number(data.vipType || 0);
    const member = status > 0 || type > 0;
    let vipLevel = 'free';
    if (member) vipLevel = type === 2 ? 'super' : 'green';
    else if (Number(data.isLogin || 0) === 0 || data.isLogin === false) vipLevel = 'unknown';
    return { isVip: member, vipLevel };
}

const loginSessions = new Map();

async function loginBegin(host) {
    const json = await requestJson(`${PASSPORT}/x/passport-login/web/qrcode/generate`, { host });
    const key = json?.data?.qrcode_key;
    const url = json?.data?.url;
    if (!key || !url) throw new BiliError('二维码生成失败，请稍后重试', { code: 400 });
    const token = crypto.randomBytes(16).toString('hex');
    loginSessions.set(token, { key, at: Date.now() });
    return { token, qrText: url, pollIntervalMs: 2000 };
}

function fillCookiesFromRedirect(host, target) {
    try {
        const have = Object.keys(host.cookies() || {});
        if (have.includes('SESSDATA')) return;
        const url = new URL(target);
        const names = ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid'];
        const lines = [];
        for (const name of names) {
            const value = url.searchParams.get(name);
            if (value) lines.push(`${name}=${value}; Path=/; Domain=.bilibili.com; Max-Age=2592000`);
        }
        if (lines.length) host.acceptCookies(JSON.stringify(lines));
    } catch {
        // Ignore malformed redirect URLs.
    }
}

async function loginPoll(host, token) {
    const session = loginSessions.get(String(token || ''));
    if (!session) throw new BiliError('登录会话已失效，请重新生成二维码', { code: 400 });
    const query = new URLSearchParams({
        qrcode_key: session.key,
        source: 'main-fe-header',
    }).toString();
    const json = await requestJson(`${PASSPORT}/x/passport-login/web/qrcode/poll?${query}`, { host });
    const code = json?.data?.code;
    if (code === 0) {
        fillCookiesFromRedirect(host, json?.data?.url || '');
        loginSessions.delete(String(token));
        navCache = { at: 0, data: null };
        wbi = { key: '', at: 0 };
        return { code: 0, status: 'confirmed' };
    }
    if (code === 86090) return { code, status: 'scanned' };
    if (code === 86038) {
        loginSessions.delete(String(token));
        return { code, status: 'expired', message: '二维码已过期，请重新生成' };
    }
    return { code: Number.isFinite(code) ? code : -1, status: 'waiting' };
}

async function resolveLink(host, text) {
    const value = String(text || '');
    const bv = value.match(/BV[0-9A-Za-z]{10}/);
    if (bv) return { provider: PROVIDER, kind: 'song', id: bv[0] };
    const av = value.match(/av(\d+)/i);
    if (av) return { provider: PROVIDER, kind: 'song', id: av[1] };
    const short = value.match(/b23\.tv\/([0-9A-Za-z]+)/);
    if (short) {
        try {
            const response = await fetch(`https://b23.tv/${short[1]}`, {
                redirect: 'follow',
                headers: { 'User-Agent': UA },
                signal: AbortSignal.timeout(15000),
            });
            const match = response.url.match(/BV[0-9A-Za-z]{10}/);
            if (match) return { provider: PROVIDER, kind: 'song', id: match[0] };
        } catch {
            // Fall through to no match.
        }
    }
    return null;
}

function createRuntime(host) {
    return {
        async dispatchNative(operation, args) {
            const values = Array.isArray(args) ? args : [];
            switch (operation) {
                case 'search':
                    return search(host, values[0], values[1], values[2]);
                case 'songs':
                    return songs(host, values[0]);
                case 'trackPage':
                    return trackPage(host, values[0], values[1]);
                case 'detail':
                    return detail(host, values[0]);
                case 'playback':
                    return playback(host, values[0], values[1], values[2]);
                case 'lyrics':
                    return lyrics(host, values[0]);
                case 'wiki':
                    return wiki(host, values[0]);
                case 'discover':
                    return discover(host, values[0], values[1], values[2]);
                case 'categories':
                    return categories();
                case 'likedSongs':
                    return discover(host, 'playlists', values[0] || 0, '');
                case 'userPlaylists':
                    return userPlaylists(host, values[0]);
                case 'mutate':
                    return mutate(host, values[0], values[1]);
                case 'account':
                    return account(host);
                case 'vip':
                    return vip(host);
                case 'loginBegin':
                    return loginBegin(host, values[0]);
                case 'loginPoll':
                    return loginPoll(host, values[0]);
                case 'loginCancel':
                    loginSessions.delete(String(values[0] || ''));
                    return {};
                case 'resolveLink':
                    return resolveLink(host, values[0]);
                case 'capabilities':
                    return host.manifest?.capabilities || {};
                default:
                    throw new BiliError(`暂不支持的操作：${operation}`, { code: 400 });
            }
        },
        async capabilities() {
            return host.manifest?.capabilities || {};
        },
        async dispose() {
            // The proxy is shared by the worker; keep it alive across requests.
        },
    };
}

module.exports = { create: createRuntime };