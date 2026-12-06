import http from 'node:http';
import https from 'node:https';
import { randomBytes } from 'node:crypto';

let playbackProxyPromise = null;
let playbackProxyServer = null;
let playbackProxySources = new Map();
let playbackProxyLifetimeMs = 30 * 60 * 1e3;
let playbackProxyLimit = 64;
let playbackProxyHeaderTimeoutMs = 15e3;
export const defaultKugouMediaHosts = ['*.kugou.com', '*.kugou.net'];
export function allowedUpstreamHosts(manifest, extraHosts) {
    const configured = Array.isArray(manifest?.media?.hosts) ? manifest.media.hosts : defaultKugouMediaHosts;
    const hosts = configured.filter(
        (host) => typeof host === 'string' && host !== 'localhost' && host !== '127.0.0.1',
    );
    const extra = Array.isArray(extraHosts)
        ? extraHosts.filter((host) => typeof host === 'string' && host)
        : [];
    const merged = [...(hosts.length ? hosts : defaultKugouMediaHosts), ...extra];
    return [...new Set(merged.map((host) => host.toLowerCase()))];
}
export function isAllowedUpstreamMediaUrl(target, allowedHosts) {
    if (!target || !['http:', 'https:'].includes(target.protocol)) {
        return false;
    }
    const hostname = String(target.hostname || '').toLowerCase();
    if (!hostname) {
        return false;
    }
    return allowedHosts.some((pattern) => {
        if (pattern === hostname) {
            return true;
        }
        if (pattern.startsWith('*.')) {
            const suffix = pattern.slice(1);
            return hostname.endsWith(suffix) && hostname.length > suffix.length;
        }
        return false;
    });
}
function startPlaybackProxy() {
    if (playbackProxyPromise) {
        return playbackProxyPromise;
    }
    playbackProxyPromise = new Promise((resolve, reject) => {
        const http2 = http;
        const server = http2.createServer((request, response) => {
            const pathname = new URL(request.url || '/', 'http://127.0.0.1').pathname;
            const token = pathname.startsWith('/audio/') ? pathname.slice(7).split('.')[0] : '';
            const entry = playbackProxySources.get(token);
            if (!entry || entry.expiresAt <= Date.now()) {
                playbackProxySources.delete(token);
                response.writeHead(404, { 'Content-Type': 'text/plain' });
                response.end('audio source expired');
                return;
            }
            if (request.method !== 'GET' && request.method !== 'HEAD') {
                response.writeHead(405, { Allow: 'GET, HEAD' });
                response.end();
                return;
            }
            const headers = {};
            for (const name of ['range', 'if-range', 'if-none-match', 'if-modified-since', 'user-agent']) {
                if (typeof request.headers[name] === 'string') {
                    headers[name] = request.headers[name];
                }
            }
            let activeUpstream = null;
            let activeReply = null;
            let clientClosed = false;
            const cleanupUpstream = () => {
                if (activeReply && !activeReply.destroyed) {
                    activeReply.destroy();
                }
                if (activeUpstream && !activeUpstream.destroyed) {
                    activeUpstream.destroy();
                }
                activeReply = null;
                activeUpstream = null;
            };
            response.on('close', () => {
                if (!response.writableEnded) {
                    clientClosed = true;
                    cleanupUpstream();
                }
            });
            const failResponse = () => {
                if (clientClosed || response.destroyed) {
                    return;
                }
                if (!response.headersSent) {
                    response.writeHead(502, { 'Content-Type': 'text/plain' });
                    response.end('audio source unavailable');
                } else {
                    response.destroy();
                }
            };
            const forward = (value, redirects) => {
                if (clientClosed || response.destroyed) {
                    return;
                }
                let target;
                try {
                    target = new URL(value);
                } catch (error) {
                    if (!response.headersSent) {
                        response.writeHead(502, { 'Content-Type': 'text/plain' });
                        response.end('invalid audio source');
                    } else {
                        response.destroy();
                    }
                    return;
                }
                if (!isAllowedUpstreamMediaUrl(target, entry.allowedHosts)) {
                    failResponse();
                    return;
                }
                const transport = target.protocol === 'https:' ? https : http;
                const upstream = transport.request(target, { method: request.method, headers }, (reply) => {
                    clearTimeout(headerTimer);
                    if (clientClosed || response.destroyed) {
                        reply.destroy();
                        return;
                    }
                    activeReply = reply;
                    const status = reply.statusCode || 502;
                    if (
                        [301, 302, 303, 307, 308].includes(status) &&
                        reply.headers.location &&
                        redirects > 0
                    ) {
                        let nextUrl;
                        try {
                            nextUrl = new URL(reply.headers.location, target);
                        } catch (error) {
                            reply.resume();
                            activeReply = null;
                            failResponse();
                            return;
                        }
                        reply.resume();
                        activeReply = null;
                        if (!isAllowedUpstreamMediaUrl(nextUrl, entry.allowedHosts)) {
                            failResponse();
                            return;
                        }
                        forward(nextUrl.toString(), redirects - 1);
                        return;
                    }
                    reply.on('error', () => {
                        clearTimeout(headerTimer);
                        failResponse();
                    });
                    const passthrough = {};
                    for (const name of [
                        'content-type',
                        'content-length',
                        'content-range',
                        'accept-ranges',
                        'etag',
                        'last-modified',
                        'cache-control',
                    ]) {
                        if (reply.headers[name] !== void 0) {
                            passthrough[name] = reply.headers[name];
                        }
                    }
                    response.writeHead(status, passthrough);
                    if (request.method === 'HEAD') {
                        reply.resume();
                        response.end();
                    } else {
                        reply.pipe(response);
                    }
                });
                activeUpstream = upstream;
                const headerTimer = setTimeout(() => {
                    upstream.destroy(new Error('audio proxy timeout'));
                }, playbackProxyHeaderTimeoutMs);
                headerTimer.unref?.();
                upstream.on('error', () => {
                    clearTimeout(headerTimer);
                    failResponse();
                });
                upstream.end();
            };
            forward(entry.url, 3);
        });
        server.on('error', (error) => {
            playbackProxyPromise = null;
            playbackProxyServer = null;
            reject(error);
        });
        server.listen(0, '127.0.0.1', () => {
            playbackProxyServer = server;
            server.unref();
            resolve(`http://127.0.0.1:${server.address().port}`);
        });
    });
    return playbackProxyPromise;
}
export async function playbackProxyUrl(source, format, allowedHosts) {
    const target = new URL(source);
    const hosts = Array.isArray(allowedHosts) && allowedHosts.length ? allowedHosts : defaultKugouMediaHosts;
    if (!isAllowedUpstreamMediaUrl(target, hosts)) {
        throw new Error('酷狗音源地址无效');
    }
    const base = await startPlaybackProxy();
    const token = randomBytes(24).toString('hex');
    const now = Date.now();
    for (const [key, value] of playbackProxySources) {
        if (value.expiresAt <= now) {
            playbackProxySources.delete(key);
        }
    }
    while (playbackProxySources.size >= playbackProxyLimit) {
        playbackProxySources.delete(playbackProxySources.keys().next().value);
    }
    playbackProxySources.set(token, {
        url: source,
        allowedHosts: hosts,
        expiresAt: now + playbackProxyLifetimeMs,
    });
    const extension = /^[a-z0-9]{1,8}$/i.test(String(format || '')) ? `.${String(format).toLowerCase()}` : '';
    return `${base}/audio/${token}${extension}`;
}
