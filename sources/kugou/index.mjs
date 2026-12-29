import { BaseAPI } from 'rhine-panel/plugins/sdk/base-api.mjs';
import transportModule from './kugou-transport.cjs';
import { KugouAPI } from './adapter.mjs';
import { comments, commentReplies } from './comments.mjs';
import { likedIDs, likedSongs, likedState, mutate, userPlaylists } from './library.mjs';
import { fetchLyrics } from './lyrics.mjs';
import { allowedUpstreamHosts } from './playback-proxy.mjs';

const { createTransport } = transportModule;

function normalizeCredentials(credentials) {
    const userId = Number(credentials.userid);
    return {
        ...credentials,
        ...(Number.isSafeInteger(userId) && userId > 0 ? { userid: userId } : {}),
    };
}

export function create(host, options = {}) {
    const manifest = host.manifest || {};
    const transport = options.transport || createTransport(host.env?.() || {});
    const cookies = host.cookies();
    function saveCredentials(credentials) {
        if (credentials) {
            cookies.__kugou = normalizeCredentials(credentials);
            host.secretState().kugouCredentials = cookies.__kugou;
        }
    }
    async function request(route, params, internal = false) {
        try {
            const result = await transport.dispatch({ route, params, internal, cookies });
            saveCredentials(result.kugouCredentials);
            return result.body;
        } catch (error) {
            saveCredentials(error.kugouCredentials);
            if (error.body) {
                return error.body;
            }
            return { code: Number.isInteger(error.code) ? error.code : 503, message: '酷狗请求失败' };
        }
    }
    const localHost = {
        ...host,
        authenticated: () => Boolean(cookies.__kugou?.token && Number(cookies.__kugou?.userid) > 0),
        request(route, params, callback) {
            request(route, params).then((body) => callback(JSON.stringify({ body, cookies: [] }), ''));
        },
    };
    const api = new KugouAPI(
        new BaseAPI(localHost, 'kugou', '酷狗音乐'),
        allowedUpstreamHosts(manifest, options.allowedProxyHosts),
    );
    async function write(route, params) {
        const body = await request('/kugou' + route, params, true);
        if (body.code !== 200) {
            throw Object.assign(new Error(body.message), {
                code: body.code,
                upstreamCode: body.upstreamCode,
                authExpired: body.authExpired,
                writeAttempted: true,
            });
        }
        return body;
    }
    const special = {
        request: (route, params) => request('/kugou' + route, params),
        lyrics: (track) => fetchLyrics(api, track),
        comments: (...args) => comments(api, ...args),
        commentReplies: (...args) => commentReplies(api, ...args),
        userPlaylists: (uid) => userPlaylists(api, uid),
        likedIDs: () => likedIDs(api),
        likedSongs: (offset) => likedSongs(api, offset),
        likedState: (ids) => likedState(api, ids),
        mutate: (route, values) => {
            if (
                route === '/playlist/tracks/order' &&
                (!manifest.capabilities?.playlistManagement?.reorderPlaylistTracks ||
                    !localHost.authenticated() ||
                    String(cookies.__kugou.userid) !== values.uid)
            ) {
                throw new Error('请登录后编辑自己的歌单');
            }
            return mutate(api, write, route, values);
        },
    };
    return {
        async dispatchNative(operation, args = []) {
            if (
                !Object.hasOwn(manifest.operations || {}, operation) ||
                manifest.operations[operation] !== true
            ) {
                throw Object.assign(new Error('此来源不支持该接口'), { code: 400 });
            }
            return Object.hasOwn(special, operation) ? special[operation](...args) : api[operation](...args);
        },
        async dispatchRoute(route, params = {}) {
            return request('/kugou' + route, params);
        },
        async capabilities() {
            return manifest.capabilities || {};
        },
        async dispose() {},
    };
}
