'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const marketRoot = path.resolve(__dirname, '..');
const panelRoot = path.resolve(process.env.RHINE_PANEL_ROOT || path.join(marketRoot, '..', 'RhineMusicPanel'));
const { validate } = require(path.join(panelRoot, 'MusicBridge', 'plugins', 'sdk', 'models.cjs'));
const {
    generateSessionId,
    normalizeBitrateKbps,
    normalizeLevel,
} = require('../sources/netease/playback-report.cjs');

const EXPECTED_CLIENT_SIGN =
    '18:C0:4D:B9:8F:FE@@@453832335F384641365F424635335F303030315F303031425F343434415F343643365F333638332@@@@@@6ff673ef74955b38bce2fa8562d95c976ed4758b1227c4e9ee345987cee17bc9';

const EXPECTED_META_KEYS = [
    'JSESSIONID-WYYY',
    'MUSIC_U',
    'NMTID',
    'WEVNSM',
    'WNMCID',
    '__csrf',
    '_iuqxldmzr_',
    '_ntes_nnid',
    '_ntes_nuid',
    'appver',
    'channel',
    'clientSign',
    'deviceId',
    'mode',
    'ntes_kaola_ad',
    'os',
    'osver',
];

function chacha20Decrypt(key, counter, nonce, data) {
    const sigma = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574];
    const rotl = (value, bits) => ((value << bits) | (value >>> (32 - bits))) >>> 0;
    const quarterRound = (state, a, b, c, d) => {
        state[a] = (state[a] + state[b]) >>> 0;
        state[d] = rotl(state[d] ^ state[a], 16);
        state[c] = (state[c] + state[d]) >>> 0;
        state[b] = rotl(state[b] ^ state[c], 12);
        state[a] = (state[a] + state[b]) >>> 0;
        state[d] = rotl(state[d] ^ state[a], 8);
        state[c] = (state[c] + state[d]) >>> 0;
        state[b] = rotl(state[b] ^ state[c], 7);
    };
    const block = (blockCounter) => {
        const state = new Uint32Array(16);
        state[0] = sigma[0];
        state[1] = sigma[1];
        state[2] = sigma[2];
        state[3] = sigma[3];
        for (let i = 0; i < 8; i++) {
            state[4 + i] = key.readUInt32LE(i * 4);
        }
        state[12] = blockCounter >>> 0;
        state[13] = nonce.readUInt32LE(0);
        state[14] = nonce.readUInt32LE(4);
        state[15] = nonce.readUInt32LE(8);
        const work = state.slice();
        for (let i = 0; i < 10; i++) {
            quarterRound(work, 0, 4, 8, 12);
            quarterRound(work, 1, 5, 9, 13);
            quarterRound(work, 2, 6, 10, 14);
            quarterRound(work, 3, 7, 11, 15);
            quarterRound(work, 0, 5, 10, 15);
            quarterRound(work, 1, 6, 11, 12);
            quarterRound(work, 2, 7, 8, 13);
            quarterRound(work, 3, 4, 9, 14);
        }
        const out = Buffer.allocUnsafe(64);
        for (let i = 0; i < 16; i++) {
            out.writeUInt32LE((work[i] + state[i]) >>> 0, i * 4);
        }
        return out;
    };
    const out = Buffer.allocUnsafe(data.length);
    for (let offset = 0; offset < data.length; offset += 64) {
        const keystream = block((counter + (offset >>> 6)) >>> 0);
        const end = Math.min(offset + 64, data.length);
        for (let i = offset; i < end; i++) {
            out[i] = data[i] ^ keystream[i - offset];
        }
    }
    return out;
}

function parseMultipartPayload(axiosConfig) {
    const contentType = axiosConfig.headers['Content-Type'];
    const boundaryMatch = /^multipart\/form-data; boundary=([a-f0-9]+)$/i.exec(contentType);
    assert.ok(boundaryMatch, 'Content-Type must declare multipart boundary');
    const boundary = boundaryMatch[1];
    const body = axiosConfig.data;
    assert.ok(Buffer.isBuffer(body), 'multipart body must be a Buffer');

    const headerPrefix = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="`;
    assert.equal(body.subarray(0, headerPrefix.length).toString('utf8'), headerPrefix);
    const headerEnd = body.indexOf('\r\n\r\n');
    assert.ok(headerEnd > headerPrefix.length);
    const headerText = body.subarray(0, headerEnd).toString('utf8');
    const fileMatch = /filename="(op_\d{5}_0_\d+)"/.exec(headerText);
    assert.ok(fileMatch, 'multipart filename must match op_<5 digits>_0_<uint32>');
    const fileName = fileMatch[1];

    const footer = Buffer.from(`\r\n--${boundary}--`, 'utf8');
    const footerPos = body.indexOf(footer, headerEnd + 4);
    assert.ok(footerPos > headerEnd + 4);
    const ncblPayload = body.subarray(headerEnd + 4, footerPos);
    return { fileName, ncblPayload };
}

function inspectNcblBinary(ncblPayload) {
    assert.equal(ncblPayload.subarray(0, 4).toString('ascii'), 'NCBL');
    assert.equal(ncblPayload.readUInt32LE(4), 3);
    const headerLen = ncblPayload.readUInt16LE(8);
    const uuid = ncblPayload.subarray(10, 26);
    const keyB = ncblPayload.subarray(26, 58);
    const trailingLen = ncblPayload.readUInt32LE(66);
    assert.equal(ncblPayload.readUInt16LE(70), 0x4343);
    const metaCipherLen = ncblPayload.readUInt16LE(72);
    assert.equal(headerLen, 70 + 4 + metaCipherLen);
    assert.equal(ncblPayload.length, headerLen + trailingLen);

    const nonce = uuid.subarray(0, 12);
    const counter = uuid.readUInt32LE(12) >>> 2;
    const metaCipher = ncblPayload.subarray(74, 74 + metaCipherLen);
    const metaPlain = chacha20Decrypt(keyB, counter, nonce, metaCipher).toString('utf8');
    return JSON.parse(metaPlain);
}

function makeHost(cookieMap = {}, extra = {}) {
    const manifest = require(path.join(marketRoot, 'plugins', 'netease', 'manifest.json'));
    const accepted = [];
    const host = {
        manifest,
        cookies: () => ({ ...cookieMap }),
        acceptCookies: (value) => accepted.push(value),
        secretState: () => ({}),
        env: () => ({}),
        ...extra,
    };
    return { host, accepted, manifest };
}

function createPackagedInstance(host, overrides = {}, transportOverrides = {}) {
    const pluginEntry = require(path.join(marketRoot, 'plugins', 'netease', 'plugin.cjs'));
    const transport = {
        configure() {},
        async dispatch(message) {
            if (typeof transportOverrides.dispatch === 'function') {
                return transportOverrides.dispatch(message);
            }
            return { body: { code: 200 }, cookies: [] };
        },
    };
    return pluginEntry.create(host, {
        transport,
        playbackReportOverrides: overrides,
    });
}

function makePayload(overrides = {}) {
    return {
        event: 'start',
        playId: 'play-1',
        sessionId: 'AB12CD34EF56',
        track: {
            provider: 'netease',
            kind: 'song',
            id: '518066366',
            key: 'netease:song:518066366',
            title: '测试曲目',
            artist: '测试歌手',
            album: '测试专辑',
            albumID: '36780169',
            duration: 291000,
        },
        audio: {
            qualityId: 'exhigh',
            tier: 'hq',
            level: 'exhigh',
            bitrate: 320000,
            br: 320000,
            format: 'mp3',
        },
        source: {
            kind: 'playlist',
            id: '36780169',
            key: 'netease:playlist:36780169',
            temporary: false,
        },
        playing: true,
        playMode: 'all',
        progressSeconds: 3,
        playedSeconds: 3,
        totalSeconds: 291,
        startedAtMs: 1700000000000,
        eventAtMs: 1700000003000,
        ...overrides,
    };
}

test('pure helpers normalize sessionId, bitrate kbps, and NetEase quality levels', () => {
    assert.match(generateSessionId(), /^[A-Z0-9]{12}$/);
    assert.equal(normalizeLevel({ level: 'lossless' }), 'lossless');
    assert.equal(normalizeLevel({ tier: 'master' }), 'jymaster');
    assert.equal(normalizeLevel({}), 'exhigh');
    assert.equal(normalizeBitrateKbps({ bitrate: 320000 }, 'exhigh'), 320);
    assert.equal(normalizeBitrateKbps({ br: 192000 }, 'higher'), 192);
    assert.equal(normalizeBitrateKbps({ bitrate: 320 }, 'exhigh'), 320);
    assert.equal(normalizeBitrateKbps({}, 'lossless'), 999);
});

test('packaged plugin submits full lifecycle, NCBL v3 records, and deduplicated playcount', async () => {
    const events = [];
    const encryptedRecords = [];
    const originalCookies = {
        MUSIC_U: 'music+u/token==',
        os: 'osx',
        osver: '15.5',
        appver: '3.1.17.204416',
        __csrf: 'csrf0',
        __qqSessions: 'leak',
        __kugou: 'leak',
        qqmusic_session: 'leak',
    };
    const snapshotBefore = JSON.stringify(originalCookies);
    const { host, accepted, manifest } = makeHost(originalCookies);
    assert.equal(manifest.operations.playbackReport, true);

    const instance = createPackagedInstance(host, {
        request: async (uri, data, options) => {
            events.push({ kind: 'api', uri, data, options });
            return { status: 200, body: { code: 200 }, cookie: ['__csrf=csrf1'] };
        },
        axios: async (axiosConfig) => {
            const { fileName, ncblPayload } = parseMultipartPayload(axiosConfig);
            const meta = inspectNcblBinary(ncblPayload);
            events.push({ kind: 'ncbl', url: axiosConfig.url, headers: axiosConfig.headers, fileName, meta });
            return { status: 200, data: { code: 200, data: { successfiles: [fileName] } } };
        },
        onEncrypt(entry) {
            encryptedRecords.push(entry);
        },
    });

    // 1. start
    const startResult = await instance.dispatchNative('playbackReport', [
        makePayload({ event: 'start', playId: 'lifecycle-1', playedSeconds: 3 }),
    ]);
    assert.equal(validate('playbackReport', startResult), true);
    assert.deepEqual(startResult, {
        reported: true,
        sessionId: 'AB12CD34EF56',
        steps: { relay: true, plv: true, playcount: true },
    });
    assert.equal(JSON.stringify(originalCookies), snapshotBefore, 'input cookies must not be mutated');
    assert.equal(accepted.length, 2, 'relay and playcount cookies forwarded to host');

    assert.deepEqual(
        events.map((e) => (e.kind === 'api' ? e.uri : 'ncbl')),
        ['/api/relay/play/state/submit', 'ncbl', '/api/playlist/update/playcount'],
    );
    const relayStart = JSON.parse(events[0].data.playStateSubmitReq);
    assert.deepEqual(relayStart, {
        resource: { id: '518066366', type: 'song' },
        progress: 3,
        sessionId: 'AB12CD34EF56',
        playMode: 'list_loop',
    });
    assert.equal(events[0].options.crypto, 'weapi');
    assert.equal(events[0].options.cookie.os, 'pc');
    assert.equal(events[0].options.cookie.appver, '3.1.17.204416');
    assert.equal(events[0].options.cookie.__qqSessions, undefined);
    assert.equal(events[0].options.cookie.__kugou, undefined);
    assert.equal(events[0].options.cookie.qqmusic_session, undefined);

    const ncblStart = events[1];
    assert.equal(ncblStart.url, 'https://clientlog3.music.163.com/api/clientlog/encrypt/upload?multiupload=true');
    assert.equal(ncblStart.headers.Referer, 'https://music.163.com/di');
    assert.match(ncblStart.headers['User-Agent'], /NeteaseMusicDesktop\/3\.1\.17$/);
    assert.equal(ncblStart.headers['Accept-Encoding'], 'gzip,deflate');
    assert.equal(ncblStart.headers['Accept-Language'], 'zh-CN,zh;q=0.8');
    assert.equal(ncblStart.headers.Cookie.split('; ').length, 18);
    assert.equal(ncblStart.meta.os, 'pc');
    assert.equal(ncblStart.meta.osver, 'Microsoft-Windows-10-Professional-build-19045-64bit');
    assert.equal(ncblStart.meta.appver, '3.1.17.204416');
    assert.ok(ncblStart.meta.deviceId.length > 0);
    assert.ok(ncblStart.meta.WNMCID.length > 0);
    assert.equal(ncblStart.meta.clientSign, EXPECTED_CLIENT_SIGN);
    for (const key of EXPECTED_META_KEYS) {
        assert.equal(Object.hasOwn(ncblStart.meta, key), true, `metaJson missing ${key}`);
    }

    const [plvTs, plvAction, plvJson] = encryptedRecords[0].record.split('\x01');
    assert.equal(Number(plvTs), 1700000000);
    assert.equal(plvAction, '_plv');
    const plv = JSON.parse(plvJson);
    assert.equal(plv.id, '518066366');
    assert.equal(plv.bitrate, 320);
    assert.equal(plv.bitrate_level, 'exhigh');
    assert.equal(plv.resource_time, 291);
    assert.equal(plv.source, 'list');
    assert.equal(plv.sourceId, '36780169');

    // 2. progress & state mode mapping
    for (const [mode, expected] of [
        ['one', 'single_loop'],
        ['shuffle', 'random'],
        ['off', 'order'],
    ]) {
        const res = await instance.dispatchNative('playbackReport', [
            makePayload({
                event: 'state',
                playId: 'lifecycle-1',
                playMode: mode,
                progressSeconds: 65,
                playing: false,
            }),
        ]);
        assert.equal(validate('playbackReport', res), true);
        assert.equal(res.reported, true);
        const submit = JSON.parse(events.at(-1).data.playStateSubmitReq);
        assert.equal(submit.playMode, expected);
        assert.equal(submit.sessionId, 'AB12CD34EF56');
        assert.equal(submit.progress, 65);
    }

    // 3. finish -> _pld with playend + final relay
    const finishRes = await instance.dispatchNative('playbackReport', [
        makePayload({
            event: 'finish',
            playId: 'lifecycle-1',
            reason: 'ended',
            playing: false,
            progressSeconds: 291,
            playedSeconds: 320,
            totalSeconds: 291,
            eventAtMs: 1700000291000,
        }),
    ]);
    assert.equal(validate('playbackReport', finishRes), true);
    assert.deepEqual(finishRes, {
        reported: true,
        sessionId: 'AB12CD34EF56',
        steps: { pld: true, relay: true },
    });
    const [pldTs, pldAction, pldJson] = encryptedRecords.at(-1).record.split('\x01');
    assert.equal(Number(pldTs), 1700000291);
    assert.equal(pldAction, '_pld');
    const pld = JSON.parse(pldJson);
    assert.equal(pld.end, 'playend');
    assert.equal(pld.time, 291);
    assert.equal(pld.realtime, 291);
    assert.equal(pld.resource_time, 291);
    assert.equal(pld.bitrate, 320);

    // 4. duplicate finish is idempotent
    const dupRes = await instance.dispatchNative('playbackReport', [
        makePayload({ event: 'finish', playId: 'lifecycle-1', reason: 'ended', playedSeconds: 291 }),
    ]);
    assert.equal(validate('playbackReport', dupRes), true);
    assert.deepEqual(dupRes, {
        reported: false,
        skipped: true,
        reason: 'already-reported',
        sessionId: 'AB12CD34EF56',
    });

    // 5. same playlist skips playcount; different playlist calls playcount; switched skips final relay
    const eventsBeforeSecond = events.length;
    await instance.dispatchNative('playbackReport', [
        makePayload({
            event: 'start',
            playId: 'lifecycle-2',
            track: { ...makePayload().track, id: '12345' },
        }),
    ]);
    assert.deepEqual(
        events.slice(eventsBeforeSecond).map((e) => (e.kind === 'api' ? e.uri : 'ncbl')),
        ['/api/relay/play/state/submit', 'ncbl'],
    );

    const eventsBeforeThird = events.length;
    await instance.dispatchNative('playbackReport', [
        makePayload({
            event: 'start',
            playId: 'lifecycle-3',
            source: { kind: 'playlist', id: '99887766', temporary: false },
        }),
    ]);
    assert.deepEqual(
        events.slice(eventsBeforeThird).map((e) => (e.kind === 'api' ? e.uri : 'ncbl')),
        ['/api/relay/play/state/submit', 'ncbl', '/api/playlist/update/playcount'],
    );

    const eventsBeforeSwitchFinish = events.length;
    const switchFinish = await instance.dispatchNative('playbackReport', [
        makePayload({
            event: 'finish',
            playId: 'lifecycle-3',
            reason: 'switched',
            playedSeconds: 45,
            progressSeconds: 45,
            eventAtMs: 1700000048000,
        }),
    ]);
    assert.equal(validate('playbackReport', switchFinish), true);
    assert.deepEqual(switchFinish.steps, { pld: true });
    assert.equal(
        events.slice(eventsBeforeSwitchFinish).filter((e) => e.kind === 'api').length,
        0,
        'switched finish must not send redundant relay',
    );
    const [, , switchPldJson] = encryptedRecords.at(-1).record.split('\x01');
    assert.equal(JSON.parse(switchPldJson).end, 'interrupt');
});

test('finish backfills _plv before _pld chronologically and skips _pld if _plv fails', async () => {
    const encrypted = [];
    let failPlv = true;
    const { host } = makeHost({ MUSIC_U: 'token-backfill' });
    const instance = createPackagedInstance(host, {
        request: async () => ({ status: 200, body: { code: 200 }, cookie: [] }),
        axios: async (axiosConfig) => {
            const { fileName } = parseMultipartPayload(axiosConfig);
            if (failPlv) {
                failPlv = false;
                return { status: 200, data: { code: 500, data: { successfiles: [] } } };
            }
            return { status: 200, data: { code: 200, data: { successfiles: [fileName] } } };
        },
        onEncrypt(entry) {
            encrypted.push(entry);
        },
    });

    const failedResult = await instance.dispatchNative('playbackReport', [
        makePayload({
            event: 'finish',
            playId: 'short-fail',
            reason: 'ended',
            playedSeconds: 2,
            totalSeconds: 2,
            startedAtMs: 1700000010000,
            eventAtMs: 1700000012000,
        }),
    ]);
    assert.equal(validate('playbackReport', failedResult), true);
    assert.deepEqual(failedResult, {
        reported: false,
        reason: 'plv-failed',
        sessionId: 'AB12CD34EF56',
        steps: { plv: false },
    });
    assert.equal(encrypted.length, 1, '_pld must not upload if _plv backfill fails');

    const okResult = await instance.dispatchNative('playbackReport', [
        makePayload({
            event: 'finish',
            playId: 'short-ok',
            reason: 'ended',
            playedSeconds: 2,
            totalSeconds: 2,
            startedAtMs: 1700000020000,
            eventAtMs: 1700000022000,
        }),
    ]);
    assert.equal(validate('playbackReport', okResult), true);
    assert.deepEqual(okResult.steps, { plv: true, pld: true, relay: true });
    assert.equal(encrypted.length, 3);
    const [plvTs, plvAction] = encrypted[1].record.split('\x01');
    const [pldTs, pldAction] = encrypted[2].record.split('\x01');
    assert.equal(plvAction, '_plv');
    assert.equal(pldAction, '_pld');
    assert.ok(Number(plvTs) < Number(pldTs), '_plv timestamp must precede _pld timestamp');
});

test('handles unauthenticated, invalid id, zero duration, rate-limit, and stable device context', async () => {
    const seenMeta = [];
    let forceRateLimit = false;
    const overrides = {
        request: async () => ({ status: 200, body: { code: 200 }, cookie: [] }),
        axios: async (axiosConfig) => {
            const { fileName, ncblPayload } = parseMultipartPayload(axiosConfig);
            seenMeta.push(inspectNcblBinary(ncblPayload));
            if (forceRateLimit) {
                return { status: 429, data: { code: 429 } };
            }
            return { status: 200, data: { code: 200, data: { successfiles: [fileName] } } };
        },
    };

    const unauth = createPackagedInstance(makeHost({}).host, overrides);
    assert.deepEqual(await unauth.dispatchNative('playbackReport', [makePayload({ playId: 'unauth-1' })]), {
        reported: false,
        skipped: true,
        reason: 'unauthenticated',
    });

    const authed = createPackagedInstance(makeHost({ MUSIC_U: 'stable-user' }).host, overrides);
    assert.deepEqual(
        await authed.dispatchNative('playbackReport', [
            makePayload({ playId: 'bad-id', track: { id: 'not-a-number' } }),
        ]),
        { reported: false, skipped: true, reason: 'invalid-track-id' },
    );
    assert.deepEqual(
        await authed.dispatchNative('playbackReport', [
            makePayload({ playId: 'zero-dur', event: 'finish', playedSeconds: 0 }),
        ]),
        { reported: false, skipped: true, reason: 'zero-duration', sessionId: 'AB12CD34EF56' },
    );

    await authed.dispatchNative('playbackReport', [makePayload({ playId: 'stable-1' })]);
    await authed.dispatchNative('playbackReport', [makePayload({ playId: 'stable-2' })]);
    assert.equal(seenMeta.length, 2);
    assert.equal(seenMeta[0].deviceId, seenMeta[1].deviceId);
    assert.equal(seenMeta[0].WNMCID, seenMeta[1].WNMCID);
    assert.equal(seenMeta[0]._ntes_nuid, seenMeta[1]._ntes_nuid);
    assert.equal(seenMeta[0]._ntes_nnid, seenMeta[1]._ntes_nnid);

    forceRateLimit = true;
    const limited = await authed.dispatchNative('playbackReport', [makePayload({ playId: 'rate-limit-1' })]);
    assert.equal(validate('playbackReport', limited), true);
    assert.equal(limited.reported, false);
    assert.equal(limited.reason, 'rate-limited');
});

test('packaged plugin caches liked playlist and resolves Windows system proxy', async () => {
    const apiCalls = [];
    const ncblCalls = [];
    let resolvedUrl = '';
    let proxyDestroyed = false;
    const { host } = makeHost(
        { MUSIC_U: 'packaged-user' },
        {
            async resolveSystemProxy(url) {
                resolvedUrl = url;
                return 'http://127.0.0.1:7890';
            },
        },
    );

    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    try {
        const instance = createPackagedInstance(
            host,
            {
                request: async (uri, data) => {
                    apiCalls.push({ uri, data });
                    return { status: 200, body: { code: 200 }, cookie: [] };
                },
                axios: async (axiosConfig) => {
                    assert.ok(axiosConfig.httpsAgent, 'Windows proxy agent must be attached');
                    assert.equal(axiosConfig.proxy, false);
                    const { fileName, ncblPayload } = parseMultipartPayload(axiosConfig);
                    ncblCalls.push({ fileName, meta: inspectNcblBinary(ncblPayload) });
                    return { status: 200, data: { code: 200, data: { successfiles: [fileName] } } };
                },
                createProxyAgent: (proxy) => {
                    assert.equal(proxy.origin, 'http://127.0.0.1:7890');
                    return {
                        destroy() {
                            proxyDestroyed = true;
                        },
                    };
                },
            },
            {
                async dispatch(message) {
                    if (message.route === '/user/playlist') {
                        return {
                            body: {
                                code: 200,
                                playlist: [
                                    { id: 777666555, name: '我喜欢的音乐', specialType: 5, creator: { userId: 1 } },
                                ],
                            },
                            cookies: [],
                        };
                    }
                    return { body: { code: 200 }, cookies: [] };
                },
            },
        );

        const playlists = await instance.dispatchNative('userPlaylists', ['1']);
        assert.equal(playlists.items[0].id, '777666555');
        assert.equal(playlists.items[0].special, true);

        const result = await instance.dispatchNative('playbackReport', [
            makePayload({
                event: 'start',
                playId: 'pkg-liked-1',
                source: { kind: 'liked', key: 'archive:source:1', temporary: false },
            }),
        ]);
        assert.equal(validate('playbackReport', result), true);
        assert.deepEqual(result.steps, { relay: true, plv: true, playcount: true });
        assert.equal(resolvedUrl, 'https://clientlog3.music.163.com/api/clientlog/encrypt/upload?multiupload=true');
        assert.equal(proxyDestroyed, true);
        assert.equal(ncblCalls.length, 1);
        assert.equal(ncblCalls[0].meta.os, 'pc');
        const playcountCall = apiCalls.find((c) => c.uri === '/api/playlist/update/playcount');
        assert.equal(playcountCall?.data?.id, '777666555');
    } finally {
        if (originalPlatform) {
            Object.defineProperty(process, 'platform', originalPlatform);
        }
    }
});

test('packaged test script does not directly resolve upstream API package', () => {
    const source = fs.readFileSync(__filename, 'utf8');
    const upstreamPkg = ['@', 'netease', 'cloudmusicapienhanced/api'].join('');
    assert.equal(source.includes(upstreamPkg), false);
});

test('host SDK validates the playback report result contract', () => {
    assert.throws(
        () => validate('playbackReport', { skipped: true }),
        /playbackReport\.reported/,
        'RHINE_PANEL_ROOT 必须指向包含 playbackReport 返回模型的主仓 SDK',
    );
});

function acceptNcblUpload(config) {
    const { fileName } = parseMultipartPayload(config);
    return { status: 200, data: { code: 200, data: { successfiles: [fileName] } } };
}

test('切歌结算等待正在上传的起播记录', async () => {
    const { host } = makeHost({ MUSIC_U: 'overlapping-reports' });
    const actions = [];
    const uploadStarted = Promise.withResolvers();
    const releaseUpload = Promise.withResolvers();
    const overrides = {
        request: async () => ({ status: 200, body: { code: 200 } }),
        async axios(config) {
            if (actions.length === 1) {
                uploadStarted.resolve();
                await releaseUpload.promise;
            }
            return acceptNcblUpload(config);
        },
        onEncrypt({ action }) {
            actions.push(action);
        },
    };
    const payload = makePayload();
    const start = createPackagedInstance(host, overrides).dispatchNative('playbackReport', [payload]);
    await uploadStarted.promise;
    const finish = createPackagedInstance(host, overrides).dispatchNative('playbackReport', [
        { ...payload, event: 'finish', reason: 'switched', playedSeconds: 4 },
    ]);
    await new Promise((resolve) => setImmediate(resolve));
    releaseUpload.resolve();

    const results = await Promise.all([start, finish]);
    assert.equal(results[1].steps.pld, true);
    assert.deepEqual(actions, ['_plv', '_pld']);
});

test('播放期间加载收藏歌单保持同一条播放记录的来源一致', async () => {
    const { host } = makeHost({ MUSIC_U: 'late-liked-playlist' });
    const sources = [];
    const instance = createPackagedInstance(host, {
        request: async () => ({ status: 200, body: { code: 200 } }),
        axios: async (config) => acceptNcblUpload(config),
        onEncrypt({ data }) {
            sources.push(data.sourceId);
        },
    }, {
        async dispatch() {
            return {
                body: {
                    code: 200,
                    playlist: [{ id: 777666555, name: '我喜欢的音乐', specialType: 5, creator: { userId: 1 } }],
                },
                cookies: [],
            };
        },
    });
    const payload = makePayload({ source: { kind: 'liked' } });
    await instance.dispatchNative('playbackReport', [payload]);
    await instance.dispatchNative('userPlaylists', ['1']);
    await instance.dispatchNative('playbackReport', [{ ...payload, event: 'finish', reason: 'ended' }]);
    await instance.dispatchNative('playbackReport', [{ ...payload, playId: 'next-song' }]);

    assert.deepEqual(sources, [payload.track.albumID, payload.track.albumID, '777666555']);
});

test('同一会话连续播放同一歌单只计数一次，新会话重新计数', async () => {
    const { host } = makeHost({ MUSIC_U: 'restarted-playlist' });
    const counts = [];
    const instance = createPackagedInstance(host, {
        async request(uri, data) {
            if (uri === '/api/playlist/update/playcount') {
                counts.push(data.id);
            }
            return { status: 200, body: { code: 200 } };
        },
        axios: async (config) => acceptNcblUpload(config),
    });
    const first = makePayload({ playId: 'first-track' });
    const second = makePayload({ playId: 'second-track' });
    await instance.dispatchNative('playbackReport', [first]);
    await instance.dispatchNative('playbackReport', [second]);
    await instance.dispatchNative('playbackReport', [{ ...second, event: 'finish', reason: 'stopped' }]);
    await instance.dispatchNative('playbackReport', [
        makePayload({ playId: 'restart', sessionId: 'NEW123456789' }),
    ]);

    assert.deepEqual(counts, [first.source.id, first.source.id]);
});
