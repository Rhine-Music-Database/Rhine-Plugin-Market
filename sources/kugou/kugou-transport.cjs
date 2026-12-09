// 酷狗标准版协议由锁定上游原包执行；此层只管理设备、私有凭据和响应模型。
const fs = require('node:fs');
const path = require('node:path');
const ROUTES = Object.freeze([
    '/login/qr/key',
    '/login/qr/create',
    '/login/qr/check',
    '/login/token',
    '/user/detail',
    '/user/playlist',
    '/search',
    '/search/suggest',
    '/privilege/lite',
    '/song/url',
    '/register/dev',
    '/playlist/detail',
    '/playlist/track/all',
    '/playlist/track/all/new',
    '/top/playlist',
    '/playlist/tags',
    '/rank/list',
    '/rank/audio',
    '/rank/info',
    '/everyday/recommend',
    '/top/album',
    '/album',
    '/album/detail',
    '/album/songs',
    '/artist/detail',
    '/artist/audios',
    '/artist/audios/new',
    '/artist/albums',
    '/search/lyric',
    '/lyric',
    '/comment/music',
    '/comment/music/classify',
    '/comment/floor',
]);
const WRITE_ROUTES = new Set([
    '/playlist/add',
    '/playlist/del',
    '/playlist/update',
    '/playlist/tracks/add',
    '/playlist/tracks/del',
]);
const AUTH_ROUTES = new Set([
    '/user/detail',
    '/user/playlist',
    '/playlist/track/all/new',
    '/everyday/recommend',
]);
const SECRET_KEYS = new Set([
    'token',
    'vip_token',
    'secu_params',
    't1',
    't2',
    't3',
    'cookie',
    'dfid',
    'ssaCode',
    'sid',
    'edt',
]);
function publicBody(value) {
    if (Array.isArray(value)) {
        return value.map(publicBody);
    }
    if (value && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value)
                .filter(([key]) => !SECRET_KEYS.has(key))
                .map(([key, entry]) => [key, publicBody(entry)]),
        );
    }
    return value;
}
function failure(result) {
    const raw = result?.body;
    const code = Number(raw?.error_code || raw?.err_code || raw?.errcode || 0);
    const authExpired = [20017, 20018, 51002].includes(code);
    const error = new Error(code === 20028 ? '酷狗要求在官方客户端完成验证' : '酷狗请求失败');
    error.body = {
        code: authExpired ? 401 : 502,
        message: code ? error.message + '（' + code + '）' : error.message,
        ...(code ? { upstreamCode: code } : {}),
        ...(authExpired ? { authExpired: true } : {}),
    };
    return error;
}

/** 使用上游模块的程序化调用签名，凭据只在宿主的私有通道传递。 */
function createBridge(modules, device, createRequest) {
    return {
        async dispatch(message) {
            const route = String(message.route || '').replace(/^\/kugou/, '');
            const write = WRITE_ROUTES.has(route);
            if (!ROUTES.includes(route) && !(message.internal && write)) {
                throw Object.assign(new Error('酷狗不支持此接口'), { code: 400 });
            }
            const cookie = { ...device, ...message.cookies?.__kugou };
            const authenticated = !!cookie.token && Number(cookie.userid) > 0;
            if ((AUTH_ROUTES.has(route) || write) && !authenticated) {
                return { body: { code: 401, message: '请先登录酷狗音乐' } };
            }
            let credentialsChanged = false;
            async function call(endpoint, params = {}) {
                let result;
                try {
                    const method = modules[endpoint.slice(1).replaceAll('/', '_')];
                    result = await method({ ...params, cookie }, createRequest);
                } catch (error) {
                    throw failure(error);
                }
                const raw = result?.body;
                const trackerError = endpoint === '/song/url' && Number(raw?.errcode || 0) !== 0;
                if (
                    !raw ||
                    result.status !== 200 ||
                    Number(raw.status) === 0 ||
                    Number(raw.error_code || raw.err_code || 0) !== 0 ||
                    trackerError ||
                    (write && Number(raw.status) !== 1)
                ) {
                    throw failure(result);
                }
                const updated = {};
                for (const line of result.cookie || []) {
                    const match = /^([^=;]+)=([^;]*)/.exec(line);
                    if (
                        match &&
                        ['dfid', 'token', 'userid', 'vip_token', 't1', 't2', 't3'].includes(match[1]) &&
                        match[2] &&
                        !['undefined', 'null'].includes(match[2])
                    ) {
                        updated[match[1]] = match[2];
                    }
                }
                // Some successful device registrations return dfid in the body
                // without the upstream module's Set-Cookie compatibility field.
                const responseDfid = endpoint === '/register/dev' ? raw?.data?.dfid : null;
                if (typeof responseDfid === 'string' && responseDfid.trim()) {
                    updated.dfid = responseDfid.trim();
                }
                if (Object.keys(updated).some((key) => updated[key] !== cookie[key])) {
                    Object.assign(cookie, updated);
                    credentialsChanged = true;
                }
                return { raw, updated };
            }

            if (['/song/url', '/search', '/user/detail'].includes(route) && !cookie.dfid) {
                await call('/register/dev');
                if (route === '/song/url' && !cookie.dfid) {
                    return { body: { code: 503, message: '酷狗设备注册未返回 dfid，无法获取播放地址' } };
                }
            }
            const params = { ...message.params };
            for (const key of ['cookie', 'token', 'userid', 'dfid', 'platform']) {
                delete params[key];
            }
            if (route === '/user/detail') {
                await call('/login/token');
            }
            try {
                const { raw, updated } = await call(route, params);
                let body = { ...publicBody(raw), code: 200 };
                if (route === '/lyric') {
                    body = {
                        ...require('rhine-panel/lyrics-format.cjs').normalizeLyrics('kugou', raw, params),
                        code: 200,
                    };
                } else if (route === '/login/qr/key') {
                    body = { code: 200, data: { unikey: raw.data?.qrcode } };
                } else if (route === '/login/qr/create') {
                    body = { code: 200, data: { qrimg: raw.data?.base64 } };
                } else if (route === '/login/qr/check') {
                    const code = { 0: 800, 1: 801, 2: 802, 4: 803 }[raw.data?.status];
                    const confirmed = !!updated.token && Number(updated.userid) > 0;
                    body = { code: code === 803 && !confirmed ? 503 : (code ?? 503) };
                } else if (route === '/user/detail') {
                    body.profile = {
                        id: String(cookie.userid),
                        nickname: String(raw.data?.nickname || raw.data?.nick_name || '酷狗音乐用户'),
                    };
                }
                return { body, ...(credentialsChanged ? { kugouCredentials: cookie } : {}) };
            } catch (error) {
                if (credentialsChanged) {
                    error.kugouCredentials = cookie;
                }
                throw error;
            }
        },
    };
}

const devices = new Map();
function loadDevice(location, edition) {
    const util = require('kugou-upstream/util/util.js');
    const { cryptoMd5 } = require('kugou-upstream/util/crypto.js');
    let device = devices.get(location);
    if (!device && location && fs.existsSync(location)) {
        device = JSON.parse(fs.readFileSync(location, 'utf8'));
    }
    if (!device?.KUGOU_API_GUID || !device?.KUGOU_API_DEV || !device?.KUGOU_API_WEBGL) {
        const guid = cryptoMd5(util.getGuid());
        device = {
            KUGOU_API_GUID: guid,
            KUGOU_API_MID: util.calculateMid(guid),
            KUGOU_API_DEV: util.randomString(10).toUpperCase(),
            KUGOU_API_MAC: '02:00:00:00:00:00',
            KUGOU_API_WEBGL: util.generateWebGLHash(),
        };
        if (location) {
            fs.mkdirSync(path.dirname(location), { recursive: true });
            const temporary = location + '.tmp';
            fs.writeFileSync(temporary, JSON.stringify(device), { mode: 0o600 });
            fs.renameSync(temporary, location);
        }
    }
    devices.set(location, device);
    return { ...device, KUGOU_API_PLATFORM: edition };
}

function createTransport(env) {
    const edition =
        (env.RHINE_KUGOU_EDITION ?? process.env.RHINE_KUGOU_EDITION) === 'lite' ? 'lite' : 'standard';
    const location = env.RHINE_KUGOU_DEVICE_STATE_PATH ?? process.env.RHINE_KUGOU_DEVICE_STATE_PATH;
    let bridge;
    return {
        dispatch(message) {
            if (!bridge) {
                // 宿主切换变体时重启进程。上游在首次加载时确定 appid。
                process.env.platform = edition;
                const { createRequest } = require('kugou-upstream/util/request.js');
                bridge = createBridge(require('kugou-modules'), loadDevice(location, edition), createRequest);
            }
            return bridge.dispatch(message);
        },
    };
}

module.exports = { ROUTES, WRITE_ROUTES, createBridge, createTransport };
