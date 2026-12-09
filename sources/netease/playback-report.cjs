'use strict';

const crypto = require('node:crypto');

const ALLOWED_LEVELS = new Set([
    'standard',
    'higher',
    'exhigh',
    'lossless',
    'hires',
    'jyeffect',
    'sky',
    'jymaster',
]);

const DEFAULT_BITRATE_KBPS_BY_LEVEL = Object.freeze({
    standard: 128,
    higher: 192,
    exhigh: 320,
    lossless: 999,
    hires: 1411,
    jyeffect: 999,
    sky: 1411,
    jymaster: 1999,
});

const TIER_TO_LEVEL = Object.freeze({
    standard: 'standard',
    hq: 'exhigh',
    lossless: 'lossless',
    hires: 'hires',
    master: 'jymaster',
});

const PLAY_MODE_MAP = Object.freeze({
    all: 'list_loop',
    one: 'single_loop',
    shuffle: 'random',
    off: 'order',
});

const EXCLUDED_COOKIES = new Set(['__qqSessions', '__kugou', 'qqmusic_session']);
const RATE_LIMIT_CODES = new Set([405, 429, 509]);
const NUMERIC_ID = /^[1-9][0-9]{0,19}$/;
const SESSION_ID_PATTERN = /^[A-Z0-9]{12}$/;
const FOUR_PART_VERSION = /^(\d+\.\d+\.\d+)\.(\d+)$/;
const MAX_TRACKED_PLAYS = 64;
const MAX_TRACKED_ACCOUNTS = 16;
const MAX_TRACKED_SESSIONS = 16;

function setBounded(map, key, value, limit) {
    if (map.has(key)) {
        map.delete(key);
    } else if (map.size >= limit) {
        const oldestKey = map.keys().next().value;
        map.delete(oldestKey);
    }
    map.set(key, value);
}

function generateSessionId() {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const bytes = crypto.randomBytes(12);
    let result = '';
    for (let i = 0; i < 12; i++) {
        result += alphabet[bytes[i] % alphabet.length];
    }
    return result;
}

function normalizeSessionId(value) {
    const text = String(value || '').trim();
    return SESSION_ID_PATTERN.test(text) ? text : generateSessionId();
}

function normalizeLevel(audio) {
    const candidates = [audio?.level, audio?.qualityId, audio?.providerTier];
    for (const candidate of candidates) {
        const value = String(candidate || '').trim();
        if (ALLOWED_LEVELS.has(value)) {
            return value;
        }
    }
    const fromTier = TIER_TO_LEVEL[String(audio?.tier || '').trim()];
    return fromTier || 'exhigh';
}

function normalizeBitrateKbps(audio, level) {
    const raw = Number(audio?.bitrate ?? audio?.br ?? 0);
    if (Number.isFinite(raw) && raw > 0) {
        const kbps = raw >= 10000 ? Math.round(raw / 1000) : Math.round(raw);
        if (kbps > 0) {
            return kbps;
        }
    }
    return DEFAULT_BITRATE_KBPS_BY_LEVEL[level] || 320;
}

function toSeconds(ms) {
    const num = Number(ms);
    if (!Number.isFinite(num) || num <= 0) {
        return 0;
    }
    return Math.floor(num / 1000);
}

function accountKeyFor(musicU) {
    return crypto.createHash('sha256').update(String(musicU)).digest('hex').slice(0, 16);
}

function filterCookies(rawCookies) {
    const filtered = {};
    if (!rawCookies || typeof rawCookies !== 'object') {
        return filtered;
    }
    for (const [key, value] of Object.entries(rawCookies)) {
        if (!EXCLUDED_COOKIES.has(key) && value !== undefined && value !== null) {
            filtered[key] = value;
        }
    }
    return filtered;
}

function createPlaybackReporter({
    ncbl,
    config,
    relayPlayStateSubmit,
    playlistUpdatePlaycount,
    request,
    axios,
    createProxyAgent,
    systemProxy,
}) {
    const nuid = crypto.randomBytes(32).toString('hex');
    const stableDevice = {
        wnmcid: `${crypto.randomBytes(3).toString('hex')}.${Date.now()}.01.0`,
        nuid,
        nnid: `${nuid},${Date.now()}`,
        nmtid: `00O${crypto.randomBytes(19).toString('hex')}`,
        fallbackDeviceId: crypto.randomBytes(16).toString('hex'),
    };
    const playStateMap = new Map();
    const likedPlaylistByAccount = new Map();
    const playlistVisitBySession = new Map();

    function buildPcContextCookies(rawCookies, ncblUtil, appConf) {
        const cookies = filterCookies(rawCookies);
        const rawAppver = String(cookies.appver || '').trim();
        const fourPart = FOUR_PART_VERSION.exec(rawAppver);
        if (fourPart) {
            cookies.appver = fourPart[1];
            if (!cookies.versioncode) {
                cookies.versioncode = fourPart[2];
            }
        } else {
            cookies.appver = rawAppver || '3.1.35';
            cookies.versioncode = String(cookies.versioncode || '205293');
        }

        const wasPc = cookies.os === 'pc';
        cookies.os = 'pc';
        cookies.osver =
            wasPc && cookies.osver
                ? String(cookies.osver)
                : 'Microsoft-Windows-10-Professional-build-19045-64bit';
        cookies.channel = 'netease';
        cookies.WEVNSM = String(cookies.WEVNSM || '1.0.0');
        cookies.WNMCID = String(cookies.WNMCID || stableDevice.wnmcid);
        cookies._ntes_nuid = String(cookies._ntes_nuid || stableDevice.nuid);
        cookies._ntes_nnid = String(cookies._ntes_nnid || stableDevice.nnid);
        cookies.NMTID = String(cookies.NMTID || stableDevice.nmtid);
        cookies.deviceId = String(
            cookies.deviceId || cookies.sDeviceId || global.deviceId || stableDevice.fallbackDeviceId,
        );
        cookies.clientSign = String(cookies.clientSign || appConf.clientSign || '');

        const ctx = ncblUtil.extractContext(cookies);
        const requestCookies = {
            ...cookies,
            appver: `${ctx.app.version}.${ctx.app.versionCode}`,
        };
        return { ctx, ncblCookies: cookies, requestCookies };
    }

    function rememberLikedPlaylist(host, playlistId) {
        const id = String(playlistId || '').trim();
        if (!NUMERIC_ID.test(id)) {
            return;
        }
        const cookies = filterCookies(host?.cookies?.());
        if (typeof cookies.MUSIC_U !== 'string' || !cookies.MUSIC_U.trim()) {
            return;
        }
        setBounded(likedPlaylistByAccount, accountKeyFor(cookies.MUSIC_U), id, MAX_TRACKED_ACCOUNTS);
    }

    function resolveSource(sourceInput, track, songId, accountKey) {
        const source = sourceInput && typeof sourceInput === 'object' ? sourceInput : {};
        const isTemporary = Boolean(source.temporary);
        const albumFallback = NUMERIC_ID.test(String(track?.albumID || '').trim())
            ? String(track.albumID).trim()
            : '';

        if (!isTemporary && source.kind === 'playlist' && NUMERIC_ID.test(String(source.id || '').trim())) {
            const id = String(source.id).trim();
            return { id, type: 'track', name: 'list', playlistId: id };
        }
        if (!isTemporary && source.kind === 'liked') {
            const likedId = likedPlaylistByAccount.get(accountKey) || '';
            if (NUMERIC_ID.test(likedId)) {
                return { id: likedId, type: 'track', name: 'list', playlistId: likedId };
            }
            return { id: albumFallback || songId, type: 'track', name: 'list', playlistId: '' };
        }
        if (!isTemporary && source.kind === 'album' && NUMERIC_ID.test(String(source.id || '').trim())) {
            return { id: String(source.id).trim(), type: 'track', name: 'album', playlistId: '' };
        }
        if (!isTemporary && source.kind === 'artist' && NUMERIC_ID.test(String(source.id || '').trim())) {
            return { id: String(source.id).trim(), type: 'track', name: 'artist', playlistId: '' };
        }
        return { id: albumFallback || songId, type: 'track', name: 'list', playlistId: '' };
    }

    async function callUpstreamModule(host, moduleFn, query, requestFn) {
        try {
            const response = await moduleFn(query, requestFn);
            if (Array.isArray(response?.cookie) && response.cookie.length && typeof host.acceptCookies === 'function') {
                host.acceptCookies(JSON.stringify(response.cookie));
            }
            const code = Number(response?.body?.code ?? response?.status ?? 200);
            const status = Number(response?.status ?? 200);
            return {
                ok: status === 200 && code === 200,
                rateLimited: RATE_LIMIT_CODES.has(status) || RATE_LIMIT_CODES.has(code),
                code,
            };
        } catch (error) {
            const status = Number(error?.status ?? error?.body?.code ?? 0);
            return {
                ok: false,
                rateLimited: RATE_LIMIT_CODES.has(status),
                code: status || 502,
            };
        }
    }

    async function uploadNcblRecord(host, ctx, action, data, timestampSec, deps) {
        const record = deps.ncbl.buildRecords([{ time: timestampSec, action, data }]);
        const metaJson = deps.ncbl.buildMetaJson(ctx);
        const cookieStr = deps.ncbl.buildCookieStr(ctx);
        if (typeof deps.onEncrypt === 'function') {
            deps.onEncrypt({ metaJson, record, action, data, timestampSec });
        }
        const payload = deps.ncbl.encryptNCBL(metaJson, record);
        const { boundary, fileName, multipartBody } = deps.ncbl.buildMultipart(payload);
        const uploadUrl = `${deps.config.APP_CONF.clDomian3}/api/clientlog/encrypt/upload?multiupload=true`;
        const axiosConfig = {
            method: 'POST',
            url: uploadUrl,
            headers: {
                'Content-Type': `multipart/form-data; boundary=${boundary}`,
                Referer: 'https://music.163.com/di',
                'User-Agent':
                    'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
                    `Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/${ctx.app.version}`,
                'Accept-Encoding': 'gzip,deflate',
                'Accept-Language': 'zh-CN,zh;q=0.8',
                Cookie: cookieStr,
            },
            data: multipartBody,
            maxBodyLength: 10 * 1024 * 1024,
            timeout: 15000,
            validateStatus: () => true,
        };

        try {
            const resp = await deps.systemProxy.requestWithHost(
                process.platform,
                host,
                deps.axios,
                axiosConfig,
                deps.createProxyAgent,
            );
            const respBody = resp?.data;
            const code = Number(respBody?.code ?? resp?.status ?? -1);
            const status = Number(resp?.status ?? 0);
            const rateLimited = RATE_LIMIT_CODES.has(status) || RATE_LIMIT_CODES.has(code);
            const ok = code === 200 && Boolean(respBody?.data?.successfiles?.includes?.(fileName));
            return { ok, rateLimited, code, fileName, respBody };
        } catch {
            return { ok: false, rateLimited: false, code: 502 };
        }
    }

    /** 同一播放的起播与结算共用上传结果，失败后仍可由后续事件补报。 */
    async function uploadPlvOnce(host, ctx, song, playState, timestampSec, deps) {
        if (playState.plvUploaded) {
            return null;
        }
        if (!playState.plvUpload) {
            playState.plvUpload = uploadNcblRecord(
                host, ctx, '_plv', deps.ncbl.buildPlv(ctx, song, playState.source), timestampSec, deps,
            ).then((result) => {
                playState.plvUploaded = result.ok;
                return result;
            }).finally(() => {
                playState.plvUpload = null;
            });
        }
        return playState.plvUpload;
    }

    async function report(host, payload, overrides = {}) {
        const deps = {
            ncbl: overrides.ncbl || ncbl,
            config: overrides.config || config,
            relayPlayStateSubmit: overrides.relayPlayStateSubmit || relayPlayStateSubmit,
            playlistUpdatePlaycount: overrides.playlistUpdatePlaycount || playlistUpdatePlaycount,
            request: overrides.request || request,
            axios: overrides.axios || axios,
            createProxyAgent: overrides.createProxyAgent || createProxyAgent,
            systemProxy: overrides.systemProxy || systemProxy,
            onEncrypt: overrides.onEncrypt,
        };

        const input = payload && typeof payload === 'object' ? payload : {};
        const filteredCookies = filterCookies(host?.cookies?.());
        if (typeof filteredCookies.MUSIC_U !== 'string' || !filteredCookies.MUSIC_U.trim()) {
            return { reported: false, skipped: true, reason: 'unauthenticated' };
        }

        const track = input.track && typeof input.track === 'object' ? input.track : {};
        const songId = String(track.id ?? '').trim();
        if (!NUMERIC_ID.test(songId)) {
            return { reported: false, skipped: true, reason: 'invalid-track-id' };
        }

        const event = String(input.event || '').trim();
        if (!['start', 'progress', 'state', 'finish'].includes(event)) {
            return { reported: false, skipped: true, reason: 'unsupported-event' };
        }

        const sessionId = normalizeSessionId(input.sessionId);
        const playId = String(input.playId || `${sessionId}:${songId}`);
        const accountKey = accountKeyFor(filteredCookies.MUSIC_U);
        const { ctx, requestCookies } = buildPcContextCookies(filteredCookies, deps.ncbl, deps.config.APP_CONF);

        const audio = input.audio && typeof input.audio === 'object' ? input.audio : {};
        const level = normalizeLevel(audio);
        const bitrate = normalizeBitrateKbps(audio, level);
        const totalFromPayload = Number(input.totalSeconds);
        const totalFromTrack = Number(track.duration) > 0 ? Math.round(Number(track.duration) / 1000) : 0;
        let totalSeconds =
            Number.isFinite(totalFromPayload) && totalFromPayload > 0
                ? Math.round(totalFromPayload)
                : totalFromTrack;
        let playedSeconds = Math.max(0, Math.floor(Number(input.playedSeconds) || 0));
        if (!totalSeconds && playedSeconds > 0) {
            totalSeconds = playedSeconds;
        }
        if (totalSeconds > 0 && playedSeconds > totalSeconds) {
            playedSeconds = totalSeconds;
        }
        let progressSeconds = Math.max(0, Math.floor(Number(input.progressSeconds) || 0));
        if (totalSeconds > 0 && progressSeconds > totalSeconds) {
            progressSeconds = totalSeconds;
        }

        const playMode = PLAY_MODE_MAP[String(input.playMode || 'all')] || 'list_loop';
        const song = {
            id: Number(songId),
            name: String(track.title || ''),
            artist: String(track.artist || ''),
            bitrate,
            level,
            vip: false,
            time: Math.max(1, totalSeconds || playedSeconds || 1),
        };

        const stateKey = `${accountKey}:${playId}`;
        const playState = playStateMap.get(stateKey) || {
            source: resolveSource(input.source, track, songId, accountKey),
            plvUploaded: false,
            plvUpload: null,
            pldUploaded: false,
            startedAtSec: 0,
        };
        setBounded(playStateMap, stateKey, playState, MAX_TRACKED_PLAYS);

        const eventAtSec = toSeconds(input.eventAtMs) || Math.floor(Date.now() / 1000);
        const startedAtSec = toSeconds(input.startedAtMs) || eventAtSec;
        const steps = {};

        if (event === 'start') {
            playState.startedAtSec = playState.startedAtSec || startedAtSec;
            const playlistId = playState.source.playlistId;
            const sessionKey = `${accountKey}:${sessionId}`;
            let visit = playlistVisitBySession.get(sessionKey);
            if (visit?.playlistId !== playlistId) {
                visit = { playlistId, countRequest: null };
            }
            setBounded(playlistVisitBySession, sessionKey, visit, MAX_TRACKED_SESSIONS);

            const relayRes = await callUpstreamModule(
                host,
                deps.relayPlayStateSubmit,
                { id: songId, sessionId, progress: progressSeconds, playMode, type: 'song', cookie: requestCookies },
                deps.request,
            );
            steps.relay = relayRes.ok;
            if (relayRes.rateLimited) {
                return { reported: false, reason: 'rate-limited', sessionId, steps };
            }

            const plvRes = await uploadPlvOnce(host, ctx, song, playState, playState.startedAtSec, deps);
            if (plvRes) {
                steps.plv = plvRes.ok;
                if (plvRes.rateLimited) {
                    return { reported: false, reason: 'rate-limited', sessionId, steps };
                }
            }

            if (playlistId && !visit.countRequest) {
                visit.countRequest = callUpstreamModule(
                    host,
                    deps.playlistUpdatePlaycount,
                    { id: playlistId, cookie: requestCookies },
                    deps.request,
                );
                const countRes = await visit.countRequest;
                steps.playcount = countRes.ok;
                if (!countRes.ok) {
                    visit.countRequest = null;
                }
                if (countRes.rateLimited) {
                    return { reported: false, reason: 'rate-limited', sessionId, steps };
                }
            }
            return { reported: Object.values(steps).some(Boolean), sessionId, steps };
        }

        if (event === 'progress' || event === 'state') {
            const relayRes = await callUpstreamModule(
                host,
                deps.relayPlayStateSubmit,
                { id: songId, sessionId, progress: progressSeconds, playMode, type: 'song', cookie: requestCookies },
                deps.request,
            );
            steps.relay = relayRes.ok;
            if (relayRes.rateLimited) {
                return { reported: false, reason: 'rate-limited', sessionId, steps };
            }
            return { reported: relayRes.ok, sessionId, steps };
        }

        if (playState.pldUploaded) {
            return { reported: false, skipped: true, reason: 'already-reported', sessionId };
        }
        if (playedSeconds <= 0) {
            return { reported: false, skipped: true, reason: 'zero-duration', sessionId };
        }

        const endTs = eventAtSec;
        let plvTs = playState.startedAtSec || toSeconds(input.startedAtMs) || Math.max(1, endTs - playedSeconds);
        if (endTs > 1 && plvTs >= endTs) {
            plvTs = Math.max(1, endTs - Math.max(1, playedSeconds));
        }

        const plvRes = await uploadPlvOnce(host, ctx, song, playState, plvTs, deps);
        if (plvRes) {
            steps.plv = plvRes.ok;
            if (plvRes.rateLimited) {
                return { reported: false, reason: 'rate-limited', sessionId, steps };
            }
            if (!plvRes.ok) {
                return { reported: false, reason: 'plv-failed', sessionId, steps };
            }
        }

        const pldData = deps.ncbl.buildPld(ctx, song, playState.source, playedSeconds);
        pldData.end = input.reason === 'ended' ? 'playend' : 'interrupt';
        const pldRes = await uploadNcblRecord(host, ctx, '_pld', pldData, endTs, deps);
        steps.pld = pldRes.ok;
        if (pldRes.rateLimited) {
            return { reported: false, reason: 'rate-limited', sessionId, steps };
        }
        if (pldRes.ok) {
            playState.pldUploaded = true;
        }

        if (input.reason === 'ended' || input.reason === 'stopped') {
            const finalRelay = await callUpstreamModule(
                host,
                deps.relayPlayStateSubmit,
                { id: songId, sessionId, progress: progressSeconds, playMode, type: 'song', cookie: requestCookies },
                deps.request,
            );
            steps.relay = finalRelay.ok;
            if (finalRelay.rateLimited) {
                return { reported: Boolean(steps.pld), reason: 'rate-limited', sessionId, steps };
            }
        }

        return { reported: Boolean(steps.pld), sessionId, steps };
    }

    return {
        report,
        rememberLikedPlaylist,
        buildPcContextCookies,
        resolveSource,
    };
}

module.exports = {
    createPlaybackReporter,
    generateSessionId,
    normalizeBitrateKbps,
    normalizeLevel,
};
