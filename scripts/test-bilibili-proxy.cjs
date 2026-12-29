'use strict';

// Issue #20 frozen regression/boundary tests: the bilibili loopback proxy must follow
// upstream redirects server-side (no 3xx reach the host), while enforcing the
// CDN allowlist, https-only, redirect cap and Range/HEAD semantics.
//
// No real network: globalThis.fetch is replaced for api.bilibili.com and
// node:https.request is replaced by an in-process CDN test double.

const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const { test, after } = require('node:test');

const PLUGIN_PATH = path.resolve(__dirname, '..', 'plugins', 'bilibili', 'plugin.cjs');

const CDN_A = 'https://upos-sz-mirrorcos.bilivideo.com';
const CDN_B = 'https://upos-sz-mirrorali.bilivideo.com';
const BODY = 'ISSUE20-AUDIO-BODY-0123456789abcdef';

const realFetch = globalThis.fetch;
const realHttpsRequest = https.request;

// ---------------------------------------------------------------------------
// Fixture 1: bilibili API layer (playback resolution -> loopback proxy URL)
// ---------------------------------------------------------------------------

const apiStreams = new Map();

function jsonResponse(body) {
    return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
    });
}

globalThis.fetch = async (input) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(href);
    if (url.hostname !== 'api.bilibili.com') {
        throw new Error('unexpected fetch outside api.bilibili.com (tests must stay offline): ' + href);
    }
    if (url.pathname === '/x/web-interface/nav') {
        return jsonResponse({
            code: 0,
            data: {
                wbi_img: {
                    img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
                    sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
                },
            },
        });
    }
    if (url.pathname === '/x/web-interface/view') {
        const bvid = url.searchParams.get('bvid') || '';
        if (!apiStreams.has(bvid)) return jsonResponse({ code: -404, message: 'unknown fixture bvid' });
        return jsonResponse({
            code: 0,
            data: {
                bvid,
                aid: 10001,
                cid: 20002,
                title: 'issue20 fixture',
                duration: 60,
                pages: [{ cid: 20002, page: 1, part: 'P1' }],
            },
        });
    }
    if (url.pathname === '/x/player/wbi/playurl') {
        const bvid = url.searchParams.get('bvid') || '';
        const streamUrl = apiStreams.get(bvid);
        if (!streamUrl) return jsonResponse({ code: -404, message: 'unknown fixture bvid' });
        return jsonResponse({
            code: 0,
            data: {
                dash: {
                    audio: [
                        {
                            id: 30280,
                            baseUrl: streamUrl,
                            base_url: streamUrl,
                            bandwidth: 192000,
                            codecs: 'mp4a.40.2',
                            mimeType: 'audio/mp4',
                        },
                    ],
                },
            },
        });
    }
    throw new Error('unexpected fetch path in fixture: ' + url.pathname);
};

// ---------------------------------------------------------------------------
// Fixture 2: upstream CDN via node:https.request test double
// ---------------------------------------------------------------------------

const upstreamRequests = [];
const upstreamRoutes = new Map();

function headerValue(headers, name) {
    const wanted = name.toLowerCase();
    for (const [key, value] of Object.entries(headers || {})) {
        if (key.toLowerCase() === wanted) return value;
    }
    return undefined;
}

function respond(status, headers, body) {
    return () => ({ status, headers: headers || {}, body: body === undefined ? '' : body });
}

function redirect(status, location) {
    const headers = {};
    if (location !== undefined) headers.location = location;
    return () => ({ status, headers, body: '' });
}

class FakeClientRequest extends EventEmitter {
    constructor(record, callback) {
        super();
        this.record = record;
        this.callback = callback;
        this.ended = false;
        this.destroyed = false;
    }

    setTimeout() { return this; }
    setNoDelay() { return this; }
    setSocketKeepAlive() { return this; }
    setHeader() {}
    getHeader() { return undefined; }
    flushHeaders() {}
    write() { return true; }

    end() {
        if (this.ended) return;
        this.ended = true;
        setImmediate(() => this.deliver());
    }

    destroy(error) {
        this.destroyed = true;
        if (error) {
            queueMicrotask(() => {
                if (this.listenerCount('error') > 0) this.emit('error', error);
            });
        }
        return this;
    }

    deliver() {
        if (this.destroyed) return;
        const route = upstreamRoutes.get(this.record.url);
        if (!route) {
            const error = new Error('unexpected upstream request (not stubbed in fixture): ' + this.record.url);
            if (this.listenerCount('error') > 0) this.emit('error', error);
            else throw error;
            return;
        }
        const spec = route(this.record);
        const headers = {};
        for (const [key, value] of Object.entries(spec.headers || {})) {
            headers[key.toLowerCase()] = String(value);
        }
        let body = spec.body === undefined || spec.body === null
            ? Buffer.alloc(0)
            : Buffer.isBuffer(spec.body)
                ? spec.body
                : Buffer.from(String(spec.body));
        if (this.record.method === 'HEAD') body = Buffer.alloc(0);
        const remote = Readable.from(body.length ? [body] : []);
        remote.statusCode = spec.status;
        remote.statusMessage = http.STATUS_CODES[spec.status] || '';
        remote.headers = headers;
        if (typeof this.callback === 'function') this.callback(remote);
        this.emit('response', remote);
    }
}

https.request = function fakeHttpsRequest(urlOrOptions, optionsOrCallback, maybeCallback) {
    let target;
    let options;
    let callback;
    if (typeof urlOrOptions === 'string' || urlOrOptions instanceof URL) {
        target = new URL(String(urlOrOptions));
        if (typeof optionsOrCallback === 'function') {
            options = {};
            callback = optionsOrCallback;
        } else {
            options = optionsOrCallback || {};
            callback = maybeCallback;
        }
    } else {
        options = urlOrOptions || {};
        const hostname = options.hostname || options.host || '';
        const port = options.port ? ':' + options.port : '';
        target = new URL('https://' + hostname + port + (options.path || '/'));
        callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback;
    }
    const record = {
        url: target.href,
        method: String(options.method || 'GET').toUpperCase(),
        headers: { ...(options.headers || {}) },
    };
    upstreamRequests.push(record);
    return new FakeClientRequest(record, callback);
};

// ---------------------------------------------------------------------------
// Harness: plugin runtime + local HTTP client
// ---------------------------------------------------------------------------

function resetFixtures() {
    upstreamRequests.length = 0;
    upstreamRoutes.clear();
}

const hostFixture = {
    cookies: () => ({}),
    acceptCookies: () => {},
    env: () => ({}),
    manifest: { capabilities: {} },
};

let runtime = null;
let bvidSeq = 0;

function pluginRuntime() {
    if (!runtime) runtime = require(PLUGIN_PATH).create(hostFixture);
    return runtime;
}

async function proxyUrlFor(streamUrl) {
    bvidSeq += 1;
    const bvid = 'BV1TEST' + String(bvidSeq).padStart(4, '0');
    apiStreams.set(bvid, streamUrl);
    const result = await pluginRuntime().dispatchNative('playback', [{ id: bvid }, 'auto']);
    assert.ok(result && typeof result.url === 'string', 'playback should return a proxy URL object');
    assert.ok(result.url.startsWith('http://127.0.0.1:'), 'proxy URL should point at loopback: ' + result.url);
    assert.ok(result.url.includes('/stream/'), 'proxy URL should use /stream/: ' + result.url);
    return result.url;
}

function requestLocal(proxyUrl, options) {
    const opts = options || {};
    const method = opts.method || 'GET';
    const headers = opts.headers || {};
    return new Promise((resolve, reject) => {
        const url = new URL(proxyUrl);
        const req = http.request(
            {
                hostname: url.hostname,
                port: url.port,
                path: url.pathname + url.search,
                method,
                headers,
                agent: false,
            },
            (res) => {
                const chunks = [];
                res.on('data', (chunk) => chunks.push(chunk));
                res.on('end', () => {
                    resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) });
                });
                res.on('error', reject);
            },
        );
        req.setTimeout(8000, () => {
            req.destroy(new Error('local request timed out: ' + method + ' ' + proxyUrl));
        });
        req.on('error', reject);
        req.end();
    });
}

after(() => {
    https.request = realHttpsRequest;
    globalThis.fetch = realFetch;
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('sanity: direct 200 response keeps status, headers and body unchanged', async () => {
    resetFixtures();
    const url = CDN_A + '/direct/audio.m4s';
    upstreamRoutes.set(url, respond(200, {
        'content-type': 'audio/mp4',
        'content-length': String(Buffer.byteLength(BODY)),
        etag: '"direct-etag"',
        'accept-ranges': 'bytes',
    }, BODY));
    const proxyUrl = await proxyUrlFor(url);
    const res = await requestLocal(proxyUrl);
    assert.equal(res.status, 200);
    assert.equal(res.body.toString(), BODY);
    assert.equal(res.headers['content-type'], 'audio/mp4');
    assert.equal(res.headers.etag, '"direct-etag"');
    assert.equal(res.headers['accept-ranges'], 'bytes');
    assert.deepEqual(upstreamRequests.map((r) => r.url), [url]);
    assert.equal(headerValue(upstreamRequests[0].headers, 'accept-encoding'), 'identity');
    assert.equal(headerValue(upstreamRequests[0].headers, 'referer'), 'https://www.bilibili.com/');
    assert.ok(String(headerValue(upstreamRequests[0].headers, 'user-agent')).includes('Mozilla/5.0'));
});

test('sanity: non-redirect upstream error status (404) is passed through unchanged', async () => {
    resetFixtures();
    const url = CDN_A + '/missing/audio.m4s';
    upstreamRoutes.set(url, respond(404, { 'content-type': 'text/plain', 'content-length': '9' }, 'not found'));
    const proxyUrl = await proxyUrlFor(url);
    const res = await requestLocal(proxyUrl);
    assert.equal(res.status, 404);
    assert.equal(res.body.toString(), 'not found');
    assert.deepEqual(upstreamRequests.map((r) => r.url), [url]);
});

test('P0: 302 to an allowed https CDN (same host and another CDN) is followed; final 200 + full body', async () => {
    const targets = [
        CDN_A + '/audio/same-host-final.m4s',
        CDN_B + '/audio/other-cdn-final.m4s',
    ];
    for (let i = 0; i < targets.length; i += 1) {
        resetFixtures();
        const first = CDN_A + '/audio/start-' + i + '.m4s';
        const final = targets[i];
        upstreamRoutes.set(first, redirect(302, final));
        upstreamRoutes.set(final, respond(200, {
            'content-type': 'audio/mp4',
            'content-length': String(Buffer.byteLength(BODY)),
            etag: '"fixture-etag"',
            'accept-ranges': 'bytes',
        }, BODY));
        const proxyUrl = await proxyUrlFor(first);
        const res = await requestLocal(proxyUrl);
        assert.equal(res.status, 200, 'case ' + i + ': local proxy must return the final 200');
        assert.equal(res.body.toString(), BODY, 'case ' + i + ': local proxy must return the full final body');
        assert.equal(res.headers['content-type'], 'audio/mp4');
        assert.equal(res.headers.etag, '"fixture-etag"');
        assert.equal(res.headers['accept-ranges'], 'bytes');
        assert.deepEqual(upstreamRequests.map((r) => r.url), [first, final]);
        assert.deepEqual(upstreamRequests.map((r) => r.method), ['GET', 'GET']);
    }
});

test('P0: relative Location is resolved against the current redirect URL', async () => {
    resetFixtures();
    const first = CDN_A + '/v1/audio.m4s';
    const final = CDN_A + '/v2/audio.m4s';
    upstreamRoutes.set(first, redirect(302, '/v2/audio.m4s'));
    upstreamRoutes.set(final, respond(200, {
        'content-type': 'audio/mp4',
        'content-length': String(Buffer.byteLength(BODY)),
    }, BODY));
    const proxyUrl = await proxyUrlFor(first);
    const res = await requestLocal(proxyUrl);
    assert.equal(res.status, 200);
    assert.equal(res.body.toString(), BODY);
    assert.deepEqual(upstreamRequests.map((r) => r.url), [first, final]);
});

test('P0: redirect statuses 301, 303, 307, 308 are all followed to the final 200', async () => {
    for (const status of [301, 303, 307, 308]) {
        resetFixtures();
        const first = CDN_A + '/status/' + status + '/start.m4s';
        const final = CDN_B + '/status/' + status + '/final.m4s';
        upstreamRoutes.set(first, redirect(status, final));
        upstreamRoutes.set(final, respond(200, {
            'content-type': 'audio/mp4',
            'content-length': String(Buffer.byteLength(BODY)),
        }, BODY));
        const proxyUrl = await proxyUrlFor(first);
        const res = await requestLocal(proxyUrl);
        assert.equal(res.status, 200, 'redirect status ' + status + ' must end in 200');
        assert.equal(res.body.toString(), BODY, 'redirect status ' + status + ' must deliver final body');
        assert.deepEqual(upstreamRequests.map((r) => r.url), [first, final]);
    }
});

test('P0 security: redirect to a non-whitelisted host returns 502 and is never requested', async () => {
    const cases = [
        'https://evil.example/audio.m4s',
        'https://evilbilivideo.com/audio.m4s',
        'https://bilivideo.com.evil.example/audio.m4s',
        '//evil.example/protocol-relative.m4s',
    ];
    for (let i = 0; i < cases.length; i += 1) {
        resetFixtures();
        const first = CDN_A + '/blocked/' + i + '/start.m4s';
        upstreamRoutes.set(first, redirect(302, cases[i]));
        const proxyUrl = await proxyUrlFor(first);
        const res = await requestLocal(proxyUrl);
        assert.equal(res.status, 502, 'case ' + cases[i] + ': disallowed redirect target must produce 502');
        assert.deepEqual(upstreamRequests.map((r) => r.url), [first], 'case ' + cases[i] + ': disallowed target must not be requested');
    }
});

test('P0 security: https to http downgrade returns 502 and the http target is never requested', async () => {
    resetFixtures();
    const first = CDN_A + '/downgrade/start.m4s';
    const downgraded = 'http://upos-sz-mirrorcos.bilivideo.com/downgrade/final.m4s';
    upstreamRoutes.set(first, redirect(302, downgraded));
    upstreamRoutes.set(downgraded, respond(200, { 'content-type': 'audio/mp4' }, BODY));
    const proxyUrl = await proxyUrlFor(first);
    const res = await requestLocal(proxyUrl);
    assert.equal(res.status, 502, 'https -> http downgrade must produce 502');
    assert.deepEqual(upstreamRequests.map((r) => r.url), [first], 'http downgrade target must not be requested');
});

test('P0 security: redirect loop exceeding 5 hops returns 502 and stops', async () => {
    resetFixtures();
    const a = CDN_A + '/loop/a.m4s';
    const b = CDN_B + '/loop/b.m4s';
    upstreamRoutes.set(a, redirect(302, b));
    upstreamRoutes.set(b, redirect(302, a));
    const proxyUrl = await proxyUrlFor(a);
    const res = await requestLocal(proxyUrl);
    assert.equal(res.status, 502);
    assert.ok(upstreamRequests.length >= 2, 'loop should have attempted redirects');
    assert.ok(upstreamRequests.length <= 6, 'loop must stop within 5 redirects (6 upstream requests), got ' + upstreamRequests.length);
});

test('P0: exactly 5 redirects succeed; a 6th redirect returns 502 without requesting its target', async () => {
    resetFixtures();
    const hops5 = [];
    for (let i = 0; i < 5; i += 1) hops5.push(CDN_A + '/chain5/hop-' + i + '.m4s');
    const final5 = CDN_B + '/chain5/final.m4s';
    for (let i = 0; i < hops5.length; i += 1) {
        const next = i + 1 < hops5.length ? hops5[i + 1] : final5;
        upstreamRoutes.set(hops5[i], redirect(302, next));
    }
    upstreamRoutes.set(final5, respond(200, {
        'content-type': 'audio/mp4',
        'content-length': String(Buffer.byteLength(BODY)),
    }, BODY));
    const proxy5 = await proxyUrlFor(hops5[0]);
    const res5 = await requestLocal(proxy5);
    assert.equal(res5.status, 200, '5 redirects are within the cap and must reach the final 200');
    assert.equal(res5.body.toString(), BODY);
    assert.equal(upstreamRequests.length, 6);

    resetFixtures();
    const hops6 = [];
    for (let i = 0; i < 6; i += 1) hops6.push(CDN_A + '/chain6/hop-' + i + '.m4s');
    const final6 = CDN_B + '/chain6/final.m4s';
    for (let i = 0; i < hops6.length; i += 1) {
        const next = i + 1 < hops6.length ? hops6[i + 1] : final6;
        upstreamRoutes.set(hops6[i], redirect(302, next));
    }
    upstreamRoutes.set(final6, respond(200, { 'content-type': 'audio/mp4' }, BODY));
    const proxy6 = await proxyUrlFor(hops6[0]);
    const res6 = await requestLocal(proxy6);
    assert.equal(res6.status, 502, 'a 6th redirect exceeds the cap and must produce 502');
    assert.ok(!upstreamRequests.some((r) => r.url === final6), 'target of the 6th redirect must not be requested');
    assert.ok(upstreamRequests.length <= 6, 'at most 5 redirects should be followed, got ' + upstreamRequests.length);
});

test('P0: Range header is preserved across a redirect and the final 206 keeps Content-Range', async () => {
    resetFixtures();
    const first = CDN_A + '/range/start.m4s';
    const final = CDN_B + '/range/final.m4s';
    const rangeBody = '0123456789';
    upstreamRoutes.set(first, redirect(302, final));
    upstreamRoutes.set(final, respond(206, {
        'content-type': 'audio/mp4',
        'content-length': String(rangeBody.length),
        'content-range': 'bytes 0-9/100',
        'accept-ranges': 'bytes',
    }, rangeBody));
    const proxyUrl = await proxyUrlFor(first);
    const res = await requestLocal(proxyUrl, { headers: { Range: 'bytes=0-9' } });
    assert.equal(res.status, 206);
    assert.equal(res.headers['content-range'], 'bytes 0-9/100');
    assert.equal(Number(res.headers['content-length']), 10);
    assert.equal(res.body.toString(), rangeBody);
    assert.deepEqual(upstreamRequests.map((r) => r.url), [first, final]);
    assert.equal(headerValue(upstreamRequests[0].headers, 'range'), 'bytes=0-9');
    assert.equal(headerValue(upstreamRequests[1].headers, 'range'), 'bytes=0-9');
});

test('P0: HEAD stays HEAD across a redirect and returns no body', async () => {
    resetFixtures();
    const first = CDN_A + '/head/start.m4s';
    const final = CDN_B + '/head/final.m4s';
    upstreamRoutes.set(first, redirect(302, final));
    upstreamRoutes.set(final, respond(200, {
        'content-type': 'audio/mp4',
        'content-length': '12345',
        'accept-ranges': 'bytes',
    }, 'BODY-MUST-NOT-APPEAR-FOR-HEAD'));
    const proxyUrl = await proxyUrlFor(first);
    const res = await requestLocal(proxyUrl, { method: 'HEAD' });
    assert.equal(res.status, 200);
    assert.equal(res.body.length, 0);
    assert.equal(res.headers['content-length'], '12345');
    assert.deepEqual(upstreamRequests.map((r) => r.url), [first, final]);
    assert.deepEqual(upstreamRequests.map((r) => r.method), ['HEAD', 'HEAD']);
});

test('P0: 3xx without Location returns 502 instead of passing the redirect to the host', async () => {
    for (const status of [301, 302]) {
        resetFixtures();
        const first = CDN_A + '/missing-location/' + status + '/start.m4s';
        upstreamRoutes.set(first, respond(status, { 'content-type': 'text/html' }, ''));
        const proxyUrl = await proxyUrlFor(first);
        const res = await requestLocal(proxyUrl);
        assert.equal(res.status, 502, 'status ' + status + ' without Location must become 502');
        assert.equal(upstreamRequests.length, 1, 'missing Location must not trigger a follow-up request');
    }
});

test('P0: 3xx with an unparseable Location returns 502', async () => {
    resetFixtures();
    const first = CDN_A + '/bad-location/start.m4s';
    upstreamRoutes.set(first, redirect(302, 'http://[::1'));
    const proxyUrl = await proxyUrlFor(first);
    const res = await requestLocal(proxyUrl);
    assert.equal(res.status, 502);
    assert.equal(upstreamRequests.length, 1);
});
