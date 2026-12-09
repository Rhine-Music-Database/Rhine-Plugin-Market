'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');

// The legacy transport instance is shared by multiple plugin hosts. Keep the resolver with the request.
const playbackHost = new AsyncLocalStorage();

function dispatch(platform, host, route, send) {
    if (platform === 'win32' && route === '/song/url/v1' && typeof host.resolveSystemProxy === 'function') {
        return playbackHost.run(host, send);
    }
    return send();
}

async function request(axios, config, createAgent) {
    const host = playbackHost.getStore();
    if (!host) {
        return axios(config);
    }
    const address = await host.resolveSystemProxy(config.url);
    if (!address) {
        return axios(config);
    }
    const proxy = new URL(address);
    if (!['http:', 'https:', 'socks5h:'].includes(proxy.protocol)) {
        throw new Error('Unsupported system proxy protocol');
    }
    // CONNECT/SOCKS carries TLS to the origin. Upstream headers stay inside that TLS connection.
    const agent = createAgent(proxy);
    try {
        return await axios({ ...config, proxy: false, httpsAgent: agent });
    } finally {
        agent.destroy();
    }
}

async function requestWithHost(platform, host, axios, config, createAgent) {
    if (platform !== 'win32' || typeof host?.resolveSystemProxy !== 'function') {
        return axios(config);
    }
    const address = await host.resolveSystemProxy(config.url);
    if (!address) {
        return axios(config);
    }
    const proxy = new URL(address);
    if (!['http:', 'https:', 'socks5h:'].includes(proxy.protocol)) {
        throw new Error('Unsupported system proxy protocol');
    }
    const agent = createAgent(proxy);
    try {
        return await axios({ ...config, proxy: false, httpsAgent: agent });
    } finally {
        agent.destroy();
    }
}

module.exports = { dispatch, request, requestWithHost };
