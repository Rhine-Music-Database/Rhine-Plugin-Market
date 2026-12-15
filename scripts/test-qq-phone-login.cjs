'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const CHILD_PROBE = process.env.QQ_PHONE_PROBE_CHILD === '1';
const PROBE_MARKER = '__QQ_PHONE_PROBE_RESULT__';
const RAW_UPSTREAM_MESSAGE = 'RAW_UPSTREAM_SECRET_XYZ';

const SUBMIT_MESSAGES = {
    20276: 'QQ 音乐要求完成安全验证（滑块），请完成安全验证后重试',
    100001: '操作过于频繁，请稍后再试',
    104604: '操作过于频繁，请稍后再试',
    1000: '登录已过期，请重新获取验证码',
    104401: '登录已过期，请重新获取验证码',
    104400: '登录已过期，请重新获取验证码',
    20261: '登录参数错误，请重新输入手机号码和验证码',
    20271: '验证码错误，请重新输入',
    20272: '账号绑定异常，请稍后重试',
    20274: '账号绑定缺失，请先完成账号绑定',
    20277: '账号受限，暂时无法登录',
    20278: '账号受限，暂时无法登录',
    20279: '登录设备数量超限，请先移除设备',
    20450: '账号已被封禁',
};

if (CHILD_PROBE) {
    runChildProbe().catch((error) => {
        process.stderr.write(String(error && error.stack ? error.stack : error) + '\n', () => process.exit(1));
    });
} else {
    registerTests();
}

function manifest() {
    return JSON.parse(fs.readFileSync(path.join(root, 'plugins', 'qq', 'manifest.json'), 'utf8'));
}

async function runChildProbe() {
    process.env.NODE_ENV = 'test';
    process.env.QQ_AUTH_STATE_PATH = 'memory';
    const pluginPath = path.join(root, 'plugins', 'qq', 'plugin.cjs');
    const phone = '13900002222';
    const code = '654321';
    const songMid = 'SONGMID1001';
    const likedMid = 'SONGMID1002';
    const requests = [];

    const songFixture = {
        type: 0,
        mid: songMid,
        name: 'Probe Song',
        title: 'Probe Song',
        singer: [{ name: 'Probe Singer' }],
        interval: 180,
        file: { media_mid: songMid, mediaMid: songMid },
        album: { name: 'Probe Album' },
        id: 88001,
        songid: 88001,
    };
    const likedFixture = {
        type: 0,
        mid: likedMid,
        name: 'Liked Probe Song',
        title: 'Liked Probe Song',
        singer: [{ name: 'Probe Singer' }],
        interval: 200,
        file: { media_mid: likedMid, mediaMid: likedMid },
        album: { name: 'Probe Album' },
        id: 88002,
        songid: 88002,
    };

    function defaultScenario() {
        return { sendCode: 0, loginCode: 0, loginType: 0, musickey: 'MUSICKEY_RAW_SECRET_ABC' };
    }
    let scenario = defaultScenario();

    function headerValue(headers, name) {
        if (!headers) return undefined;
        if (typeof headers.get === 'function') {
            const value = headers.get(name);
            if (value !== undefined) return value;
        }
        const target = String(name).toLowerCase();
        for (const key of Object.keys(headers)) {
            if (key.toLowerCase() === target) return headers[key];
        }
        return undefined;
    }

    function summarizeRequests(list) {
        return list.map((item) => {
            const summary = {
                url: item.url,
                method: item.method,
                methodName: item.methodName,
            };
            if (item.param) summary.param = item.param;
            if (item.comm) summary.comm = item.comm;
            if (item.cookie) summary.cookie = item.cookie;
            return summary;
        });
    }

    async function axiosAdapter(config) {
        const url = String(config.url || '');
        const method = String(config.method || 'get').toUpperCase();
        const rawBody = config.data;
        let body = rawBody;
        if (typeof rawBody === 'string') {
            try { body = JSON.parse(rawBody); } catch { body = rawBody; }
        }
        let methodName;
        let param;
        let comm;
        if (body && body.req_0 && body.req_0.method) {
            methodName = body.req_0.method;
            param = body.req_0.param;
            comm = body.comm;
        } else if (body && body.songinfo && body.songinfo.method) {
            methodName = body.songinfo.method;
            param = body.songinfo.param;
            comm = body.comm;
        }
        if (!methodName && config.params && typeof config.params.data === 'string') {
            let parsed;
            try { parsed = JSON.parse(config.params.data); } catch { parsed = undefined; }
            if (parsed && parsed.songinfo && parsed.songinfo.method) {
                methodName = parsed.songinfo.method;
                param = parsed.songinfo.param;
                comm = parsed.comm;
            }
        }
        const request = { url, method, methodName };
        if (param && typeof param === 'object') request.param = param;
        if (comm && typeof comm === 'object') {
            request.comm = {
                qq: comm.qq,
                authst: comm.authst,
                tmeLoginType: comm.tmeLoginType,
                tmeLoginMethod: comm.tmeLoginMethod,
                uin: comm.uin,
            };
        }
        const cookie = headerValue(config.headers, 'cookie');
        if (cookie) request.cookie = cookie;
        requests.push(request);

        const reply = (data) => ({ status: 200, statusText: 'OK', headers: {}, config, data });
        if (url.startsWith('https://api.tencentmusic.com/')) {
            return reply({ code: 0, data: { code: 0, data: { q16: 'q16fixture', q36: 'q36fixture' } } });
        }
        if (url.startsWith('https://c.y.qq.com/rsc/fcgi-bin/fcg_user_created_diss')) {
            return reply({ code: 0, data: { totoal: 1, disslist: [{ tid: 1001, listen_num: 77 }] } });
        }
        if (url.startsWith('https://c.y.qq.com/fav/fcgi-bin/fcg_get_profile_order_asset.fcg')) {
            return reply({ code: 0, data: { cdlist: [], has_more: 0 } });
        }
        if (url.startsWith('https://u.y.qq.com/cgi-bin/musicu.fcg')) {
            if (methodName === 'get_song_detail_yqq') {
                const track = param && param.song_mid === likedMid ? likedFixture : songFixture;
                return reply({ code: 0, songinfo: { code: 0, data: { track_info: track } } });
            }
            if (methodName === 'GetSession') {
                return reply({ code: 0, req_0: { code: 0, data: { session: { uid: '10001', sid: 'sidfixture', vkey: 'vkeyfixture' } } } });
            }
            if (methodName === 'SendPhoneAuthCode') {
                return reply({ code: 0, req_0: { code: scenario.sendCode, msg: RAW_UPSTREAM_MESSAGE, data: {} } });
            }
            if (methodName === 'Login') {
                const credential = scenario.loginCode === 0 ? {
                    musicid: 10001,
                    str_musicid: '10001',
                    nick: 'Probe Nick',
                    musickey: scenario.musickey,
                    encryptUin: 'ENC_UIN_FIXTURE',
                    keyExpiresIn: 3600,
                    musickeyCreateTime: Math.floor(Date.now() / 1000),
                    ...(scenario.loginType !== undefined ? { loginType: scenario.loginType } : {}),
                } : {};
                return reply({ code: 0, req_0: { code: scenario.loginCode, msg: RAW_UPSTREAM_MESSAGE, data: credential } });
            }
            if (methodName === 'UrlGetVkey') {
                const mids = Array.isArray(param?.songmid) ? param.songmid : [songMid];
                return reply({
                    code: 0,
                    req_0: {
                        code: 0,
                        data: {
                            sip: ['https://dl.stream.qqmusic.qq.com/'],
                            midurlinfo: mids.map((mid) => ({
                                songmid: String(mid),
                                purl: `M500${String(mid).toLowerCase()}.mp3`,
                                filename: `M500${String(mid).toLowerCase()}.mp3`,
                            })),
                        },
                    },
                });
            }
            if (methodName === 'GetLoginUserInfo') {
                return reply({
                    code: 0,
                    req_0: {
                        code: 0,
                        data: { musicid: 10001, str_musicid: '10001', nick: 'Probe Nick', nickname: 'Probe Nick', uin: 10001 },
                    },
                });
            }
            if (methodName === 'GetPlaylistByUin') {
                return reply({
                    code: 0,
                    req_0: {
                        code: 0,
                        data: {
                            v_playlist: [{
                                tid: 1001,
                                dirId: 1001,
                                dirName: 'Probe Created',
                                songNum: 1,
                                uin: 10001,
                                owned: true,
                                creator: { uin: 10001, name: 'Probe Nick' },
                            }],
                        },
                    },
                });
            }
            if (methodName === 'CgiGetPlaylistFavInfo') {
                return reply({ code: 0, req_0: { code: 0, data: { v_list: [], total: 0, hasmore: 0 } } });
            }
            if (methodName === 'CgiGetDiss') {
                const isLiked = param && String(param.dirid) === '201';
                const songs = isLiked ? [likedFixture] : [songFixture];
                return reply({
                    code: 0,
                    req_0: {
                        code: 0,
                        data: { songlist: songs, total_song_num: songs.length, hasmore: 0 },
                    },
                });
            }
        }
        return reply({ code: 500, msg: 'unmatched ' + url, data: {} });
    }

    function loadPlugin() {
        const previousBridge = process.env.RHINE_TEST_BRIDGE;
        process.env.RHINE_TEST_BRIDGE = '1';
        let axiosTransport;
        globalThis.__rhinePluginTestSetup = ({ axios }) => {
            axiosTransport = axios;
        };
        delete require.cache[require.resolve(pluginPath)];
        const entry = require(pluginPath);
        delete globalThis.__rhinePluginTestSetup;
        if (previousBridge === undefined) delete process.env.RHINE_TEST_BRIDGE;
        else process.env.RHINE_TEST_BRIDGE = previousBridge;
        assert.ok(axiosTransport, 'RHINE_TEST_BRIDGE 未触发 axios 钩子');
        const axiosInstance = axiosTransport.defaults ? axiosTransport : axiosTransport.default;
        assert.ok(axiosInstance && axiosInstance.defaults, '未取得 axios 实例');
        axiosInstance.defaults.adapter = axiosAdapter;
        return { entry, axiosInstance };
    }

    function createHost(jar = {}, secrets = {}) {
        return {
            manifest: manifest(),
            cookies: () => ({ ...jar }),
            acceptCookies(value) {
                for (const line of JSON.parse(value)) {
                    const pair = String(line).split(';')[0];
                    const index = pair.indexOf('=');
                    if (index > 0) jar[pair.slice(0, index).trim()] = pair.slice(index + 1).trim();
                }
            },
            secretState: () => secrets,
            env: () => ({}),
        };
    }

    async function callInstance(instance, operation, args) {
        try {
            const value = await instance.dispatchNative(operation, args);
            return { ok: true, value };
        } catch (error) {
            return { ok: false, error: String(error && error.message ? error.message : error) };
        }
    }

    const initial = loadPlugin();
    const entry = initial.entry;

    async function invoke(operation, args) {
        const jar = { fixture: '1' };
        const secrets = {};
        const host = createHost(jar, secrets);
        return callInstance(entry.create(host), operation, args);
    }

    async function performLogin(overrides = {}) {
        scenario = { ...defaultScenario(), ...overrides };
        const loaded = loadPlugin();
        const jar = {};
        const secrets = {};
        const instance = loaded.entry.create(createHost(jar, secrets));
        const mark = requests.length;
        const sms = await callInstance(instance, 'loginSms', [phone]);
        const submit = await callInstance(instance, 'loginSubmit', [phone, code]);
        return { instance, jar, secrets, sms, submit, mark };
    }

    const e2e = {};
    const primary = await performLogin();
    e2e.sms = primary.sms;
    e2e.submit = primary.submit;
    e2e.token = primary.jar.qqmusic_session || '';
    const primarySessions = Array.isArray(primary.secrets.qqSessions) ? primary.secrets.qqSessions : [];
    e2e.sessionCount = primarySessions.length;
    e2e.sessionTokenMatches = primarySessions[0]?.token === primary.jar.qqmusic_session;
    e2e.credentialLoginType = primarySessions[0]?.credential?.loginType;
    e2e.hasDevice = !!(primarySessions[0]?.device && typeof primarySessions[0].device === 'object');
    e2e.expiresAtFuture = Number(primarySessions[0]?.expiresAt) > Date.now();
    e2e.account = await callInstance(primary.instance, 'account', []);
    e2e.playlists = await callInstance(primary.instance, 'userPlaylists', ['10001']);
    e2e.liked = await callInstance(primary.instance, 'likedSongs', [0]);
    e2e.detail = await callInstance(primary.instance, 'detail', [{ kind: 'playlist', owned: true, id: '1001', title: 'Probe Created' }]);
    e2e.playback = await callInstance(primary.instance, 'playback', [{ id: songMid }, 'standard', null]);
    e2e.requests = summarizeRequests(requests.slice(primary.mark));

    const missingRun = await performLogin({ loginType: undefined });
    const missingAccount = await callInstance(missingRun.instance, 'account', []);
    const missingPlaylists = await callInstance(missingRun.instance, 'userPlaylists', ['10001']);
    const missingPlayback = await callInstance(missingRun.instance, 'playback', [{ id: songMid }, 'standard', null]);
    const missingRequests = summarizeRequests(requests.slice(missingRun.mark));
    e2e.missingDownstream = {
        account: missingAccount,
        playlists: missingPlaylists,
        playback: missingPlayback,
        requests: missingRequests,
    };

    const savedToken = primary.jar.qqmusic_session || '';
    const savedSessions = JSON.parse(JSON.stringify(primary.secrets.qqSessions || []));
    const restartLoaded = loadPlugin();
    const restartJar = { qqmusic_session: savedToken, __qqSessions: savedSessions };
    const restartSecrets = { qqSessions: savedSessions };
    const restartInstance = restartLoaded.entry.create(createHost(restartJar, restartSecrets));
    const restartMark = requests.length;
    e2e.restart = {
        account: await callInstance(restartInstance, 'account', []),
        tokenPreserved: restartJar.qqmusic_session === savedToken,
        requests: summarizeRequests(requests.slice(restartMark)),
    };

    const loginTypes = {};
    for (const [label, overrides] of [
        ['normalDefault', { loginType: 0, musickey: 'MUSICKEY_RAW_SECRET_ABC' }],
        ['wX', { loginType: 0, musickey: 'W_X_SECRET_ABC' }],
        ['explicit', { loginType: 6, musickey: 'MUSICKEY_RAW_SECRET_ABC' }],
        ['missing', { loginType: undefined, musickey: 'MUSICKEY_RAW_SECRET_ABC' }],
        ['string2', { loginType: '2', musickey: 'MUSICKEY_RAW_SECRET_ABC' }],
        ['invalidString', { loginType: 'not-a-number', musickey: 'MUSICKEY_RAW_SECRET_ABC' }],
        ['invalidStringWx', { loginType: 'not-a-number', musickey: 'W_X_SECRET_ABC' }],
    ]) {
        const run = await performLogin(overrides);
        const runRequests = requests.slice(run.mark);
        const loginUser = runRequests.find((item) => item.methodName === 'GetLoginUserInfo');
        const loginCall = runRequests.find((item) => item.methodName === 'Login');
        const sessions = Array.isArray(run.secrets.qqSessions) ? run.secrets.qqSessions : [];
        loginTypes[label] = {
            sms: run.sms.ok,
            submit: run.submit.ok,
            error: run.submit.error,
            loginRequestLoginType: loginCall && loginCall.comm ? loginCall.comm.tmeLoginType : undefined,
            observedLoginType: loginUser && loginUser.comm ? loginUser.comm.tmeLoginType : undefined,
            credentialLoginType: sessions[0] && sessions[0].credential ? sessions[0].credential.loginType : undefined,
            sessionCount: sessions.length,
            loginUserCalls: runRequests.filter((item) => item.methodName === 'GetLoginUserInfo').length,
        };
    }

    const missingEntry = loadPlugin().entry;
    const missing = await callInstance(missingEntry.create(createHost({}, {})), 'account', []);
    const forgedEntry = loadPlugin().entry;
    const forged = await callInstance(
        forgedEntry.create(createHost({ qqmusic_session: 'forged-token', __qqSessions: [] }, { qqSessions: [] })),
        'account',
        [],
    );
    const unauthorized = { missing, forged };

    function count(methodName) {
        return requests.filter((item) => item.methodName === methodName).length;
    }

    async function capture(operation, args) {
        const before = count(operation === 'loginSms' ? 'SendPhoneAuthCode' : 'Login');
        const out = await invoke(operation, args);
        const after = count(operation === 'loginSms' ? 'SendPhoneAuthCode' : 'Login');
        return { ...out, upstreamCalls: after - before };
    }

    const phoneCases = {
        valid: '13800138000',
        short10: '1380013800',
        long12: '138001380001',
        notStart1: '23800138000',
        innerSpace: '138 0013 8000',
        padded: ' 13800138000 ',
    };
    const phoneResults = {};
    for (const [label, value] of Object.entries(phoneCases)) {
        scenario = defaultScenario();
        phoneResults[label] = await capture('loginSms', [value]);
    }

    const codeCases = {
        code4: '1234',
        code8: '12345678',
        code3: '123',
        code9: '123456789',
        codeAlnum: '12a4',
        codeEmpty: '',
        codeInnerSpace: '12 34',
        codePadded: ' 1234 ',
    };
    const codeResults = {};
    for (const [label, value] of Object.entries(codeCases)) {
        scenario = defaultScenario();
        codeResults[label] = await capture('loginSubmit', [phone, value]);
    }

    const submitResults = {};
    for (const upstreamCode of [20276, 100001, 104604, 1000, 104401, 104400, 20261, 20271, 20272, 20274, 20277, 20278, 20279, 20450, 999999]) {
        scenario = { ...defaultScenario(), sendCode: 0, loginCode: upstreamCode };
        const out = await capture('loginSubmit', [phone, code]);
        submitResults[String(upstreamCode)] = out;
    }

    const smsResults = {};
    for (const upstreamCode of [20276, 100001, 104604, 20271, 999999]) {
        scenario = { ...defaultScenario(), sendCode: upstreamCode, loginCode: 0 };
        smsResults[String(upstreamCode)] = await capture('loginSms', [phone]);
    }

    const result = { phone: phoneResults, code: codeResults, submit: submitResults, sms: smsResults, e2e, loginTypes, unauthorized };
    const line = PROBE_MARKER + JSON.stringify(result);
    process.stdout.write('\n' + line + '\n', () => process.exit(0));
}

function createPlugin(dispatch) {
    const jar = { fixture: '1' };
    const state = { accepted: [], secrets: {} };
    const host = {
        manifest: manifest(),
        cookies: () => ({ ...jar }),
        acceptCookies: (value) => {
            state.accepted.push(value);
            for (const line of JSON.parse(value)) {
                const pair = String(line).split(';')[0];
                const index = pair.indexOf('=');
                if (index > 0) jar[pair.slice(0, index).trim()] = pair.slice(index + 1).trim();
            }
        },
        secretState: () => state.secrets,
        env: () => ({}),
    };
    const entry = require(path.join(root, 'plugins', 'qq', 'plugin.cjs'));
    return { state, jar, instance: entry.create(host, { transport: { configure() {}, dispatch } }) };
}

function registerTests() {
    test('QQ 插件声明手机号短信登录方式与接口', async () => {
        const qq = manifest();
        const phone = qq.login.methods.find((method) => method.id === 'phone');
        assert.deepEqual(phone, {
            id: 'phone',
            type: 'sms',
            label: '手机号登录',
            phonePattern: '^1[0-9]{10}$',
            countryCode: '86',
        });
        assert.equal(qq.operations.loginSms, true);
        assert.equal(qq.operations.loginSubmit, true);
        assert.equal(qq.version, '2.1.0');
    });

    test('QQ 插件 manifest 登录提示文案包含设备限制与设备管理入口', () => {
        const manifestPath = path.join(root, 'plugins', 'qq', 'manifest.json');
        const qq = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        assert.equal(qq.version, '2.1.0');
        assert.equal(typeof qq.strings, 'object');
        assert.equal(typeof qq.strings.loginHint, 'string');
        for (const keyword of ['7 天', '5 台设备', '设备管理']) {
            assert.ok(qq.strings.loginHint.includes(keyword), `loginHint 缺少关键字「${keyword}」: ${qq.strings.loginHint}`);
        }
        assert.equal(typeof qq.strings.deviceNotice, 'string');
        assert.ok(qq.strings.deviceNotice.trim().length > 0, 'deviceNotice 不应被删除');
        const pluginPath = path.join(root, 'plugins', 'qq', 'plugin.cjs');
        const actual = crypto.createHash('sha256').update(fs.readFileSync(pluginPath)).digest('hex');
        assert.equal(qq.entry.sha256, actual);
    });

    test('QQ loginSms 发送短信并保持请求参数', async () => {
        const requests = [];
        const { instance } = createPlugin(async (request) => {
            requests.push(request);
            return { body: { code: 200, message: '验证码已发送，请查看手机短信' }, cookies: [] };
        });

        const result = await instance.dispatchNative('loginSms', ['13800138000']);

        assert.deepEqual(requests, [{ route: '/qq/login/phone/sms', params: { phone: '13800138000' }, cookies: { fixture: '1' } }]);
        assert.deepEqual(result, { code: 200, message: '验证码已发送，请查看手机短信' });
    });

    test('QQ loginSubmit 提交验证码并把会话 Cookie 写进 host jar 与 secretState', async () => {
        const requests = [];
        const { instance, state, jar } = createPlugin(async (request) => {
            requests.push(request);
            const body = { code: 200, message: '登录成功', cookie: 'qqmusic_session=session-token' };
            // 真实 qq-transport 会把 body.cookie 移入 Set-Cookie 并删除 body 字段。
            const setCookies = ['qqmusic_session=session-token'];
            delete body.cookie;
            return {
                body,
                cookies: setCookies,
                qqSessions: { version: 1, sessions: { 'session-token': { fixture: true } } },
            };
        });

        const result = await instance.dispatchNative('loginSubmit', ['13800138000', '123456']);

        assert.deepEqual(requests, [
            { route: '/qq/login/phone/login', params: { phone: '13800138000', code: '123456' }, cookies: { fixture: '1' } },
        ]);
        assert.deepEqual(result, { code: 200, message: '登录成功' });
        assert.equal(result.cookie, undefined);
        assert.equal(jar.qqmusic_session, 'session-token');
        assert.ok(state.accepted.length >= 1);
        assert.ok(state.accepted.every((value) => value.includes('qqmusic_session=session-token')));
        assert.deepEqual(state.secrets.qqSessions, { version: 1, sessions: { 'session-token': { fixture: true } } });
    });

    test('QQ 手机号登录失败时透出可读错误', async () => {
        const { instance } = createPlugin(async () => ({
            body: { code: 20271, message: '验证码错误，请重新输入' },
            cookies: [],
        }));
        await assert.rejects(
            instance.dispatchNative('loginSubmit', ['13800138000', '000000']),
            /验证码错误，请重新输入/,
        );

        const sms = createPlugin(async () => ({
            body: { code: 100001, message: '操作过于频繁，请稍后再试' },
            cookies: [],
        }));
        await assert.rejects(sms.instance.dispatchNative('loginSms', ['13800138000']), /操作过于频繁，请稍后再试/);
    });

    let cachedProbe;

    function transportProbe() {
        if (cachedProbe) return cachedProbe;
        const env = { ...process.env, QQ_PHONE_PROBE_CHILD: '1' };
        delete env.NODE_TEST_CONTEXT;
        const child = spawnSync(process.execPath, [__filename], {
            encoding: 'utf8',
            env,
            timeout: 90000,
            maxBuffer: 16 * 1024 * 1024,
        });
        assert.equal(child.status, 0, `子进程探针失败 status=${child.status} signal=${child.signal}\n${child.stderr || ''}`);
        const line = String(child.stdout || '').split(/\r?\n/).reverse().find((item) => item.startsWith(PROBE_MARKER));
        assert.ok(line, '子进程探针未输出结果标记');
        cachedProbe = JSON.parse(line.slice(PROBE_MARKER.length));
        return cachedProbe;
    }

    test('QQ 手机号边界：非法号码拒绝，前後空白 trim 后接受（有意行为）', () => {
        const { phone } = transportProbe();
        for (const label of ['valid', 'padded']) {
            assert.equal(phone[label].ok, true, label);
            assert.equal(phone[label].value.code, 200, label);
            assert.equal(phone[label].upstreamCalls, 1, label);
        }
        for (const label of ['short10', 'long12', 'notStart1', 'innerSpace']) {
            assert.equal(phone[label].ok, false, label);
            assert.match(phone[label].error, /请输入有效的手机号码/, label);
            assert.equal(phone[label].upstreamCalls, 0, label);
        }
        // 前後空白经 trim 后接受：前端自动填充可能带入空格，这是有意兼容行为；内部空格仍拒绝。
        assert.equal(phone.padded.ok, true);
        assert.equal(phone.innerSpace.ok, false);
    });

    test('QQ 验证码边界：格式非法拒绝，前後空白 trim 后接受（有意行为）', () => {
        const { code } = transportProbe();
        for (const label of ['code4', 'code8', 'codePadded']) {
            assert.equal(code[label].ok, true, label);
            assert.equal(code[label].value.code, 200, label);
            assert.equal(code[label].upstreamCalls, 1, label);
        }
        for (const label of ['code3', 'code9', 'codeAlnum', 'codeEmpty', 'codeInnerSpace']) {
            assert.equal(code[label].ok, false, label);
            assert.match(code[label].error, /请输入手机号码和短信验证码/, label);
            assert.equal(code[label].upstreamCalls, 0, label);
        }
        // 前後空白经 trim 后接受，内部空格仍拒绝。
        assert.equal(code.codePadded.ok, true);
        assert.equal(code.codeInnerSpace.ok, false);
    });

    test('QQ loginSubmit 错误码映射正确且不泄露上游 msg', () => {
        const { submit } = transportProbe();
        for (const [upstreamCode, expected] of Object.entries(SUBMIT_MESSAGES)) {
            const out = submit[upstreamCode];
            assert.ok(out, `缺少 submit 结果 ${upstreamCode}`);
            assert.equal(out.ok, false, upstreamCode);
            assert.equal(out.error, expected, upstreamCode);
            assert.equal(out.error.includes(RAW_UPSTREAM_MESSAGE), false, upstreamCode);
        }
        const unknown = submit['999999'];
        assert.equal(unknown.ok, false);
        assert.equal(unknown.error, '登录失败，请稍后重试');
        assert.equal(unknown.error.includes(RAW_UPSTREAM_MESSAGE), false);
    });

    test('QQ loginSms 错误码映射正确，其余走兜底', () => {
        const { sms } = transportProbe();
        assert.equal(sms['20276'].ok, false);
        assert.equal(sms['20276'].error, 'QQ 音乐要求完成安全验证（滑块），请完成安全验证后重试');
        assert.equal(sms['100001'].ok, false);
        assert.equal(sms['100001'].error, '操作过于频繁，请稍后再试');
        for (const upstreamCode of ['104604', '20271', '999999']) {
            assert.equal(sms[upstreamCode].ok, false, upstreamCode);
            assert.equal(sms[upstreamCode].error, '验证码发送失败，请稍后重试', upstreamCode);
            assert.equal(sms[upstreamCode].error.includes(RAW_UPSTREAM_MESSAGE), false, upstreamCode);
        }
    });

    test('QQ 真实 qq-transport 完整登录链路：登录、读接口与 /api/qq 会话', () => {
        const { e2e } = transportProbe();
        assert.equal(e2e.sms.ok, true, JSON.stringify(e2e.sms));
        assert.equal(e2e.sms.value.code, 200);
        assert.equal(e2e.submit.ok, true, JSON.stringify(e2e.submit));
        assert.equal(e2e.submit.value.code, 200);
        assert.ok(e2e.token.length > 0, '登录后 host jar 缺少 qqmusic_session');
        assert.equal(e2e.sessionCount, 1);
        assert.equal(e2e.sessionTokenMatches, true);
        assert.equal(e2e.hasDevice, true);
        assert.equal(e2e.expiresAtFuture, true);
        assert.equal(e2e.credentialLoginType, 2);

        assert.equal(e2e.account.ok, true, JSON.stringify(e2e.account));
        assert.equal(e2e.account.value.uid, '10001');
        assert.equal(e2e.account.value.nickname, 'Probe Nick');

        assert.equal(e2e.playlists.ok, true, JSON.stringify(e2e.playlists));
        const playlist = e2e.playlists.value.items.find((item) => item.id === '1001');
        assert.ok(playlist, JSON.stringify(e2e.playlists));
        assert.equal(playlist.title, 'Probe Created');
        assert.equal(playlist.creatorID, '10001');
        assert.equal(playlist.owned, true);
        assert.equal(playlist.playCount, 77);

        assert.equal(e2e.liked.ok, true, JSON.stringify(e2e.liked));
        const liked = e2e.liked.value.items.find((item) => item.id === 'SONGMID1002');
        assert.ok(liked, JSON.stringify(e2e.liked));
        assert.equal(liked.title, 'Liked Probe Song');

        assert.equal(e2e.detail.ok, true, JSON.stringify(e2e.detail));
        assert.ok(e2e.detail.value[1].some((item) => item.id === 'SONGMID1001'), JSON.stringify(e2e.detail));

        assert.equal(e2e.playback.ok, true, JSON.stringify(e2e.playback));
        assert.equal(e2e.playback.value.url, 'https://dl.stream.qqmusic.qq.com/M500songmid1001.mp3');
        assert.equal(e2e.playback.value.tier, 'standard');
        assert.equal(e2e.playback.value.providerTier, 'standard');

        const loginCall = e2e.requests.find((item) => item.methodName === 'Login');
        assert.ok(loginCall, JSON.stringify(e2e.requests));
        assert.equal(loginCall.comm.tmeLoginType, 0, 'Login 请求本身应保持 tmeLoginType 0');
        const loginUserCall = e2e.requests.find((item) => item.methodName === 'GetLoginUserInfo');
        assert.ok(loginUserCall, JSON.stringify(e2e.requests));
        assert.equal(String(loginUserCall.comm.qq), '10001');
        assert.equal(loginUserCall.comm.authst, 'MUSICKEY_RAW_SECRET_ABC');
        assert.equal(loginUserCall.comm.tmeLoginType, 2);
        const playlistCall = e2e.requests.find((item) => item.methodName === 'GetPlaylistByUin');
        assert.ok(playlistCall, JSON.stringify(e2e.requests));
        assert.equal(String(playlistCall.param.uin), '10001');
        assert.equal(playlistCall.comm.tmeLoginType, 2);
        const favCall = e2e.requests.find((item) => item.methodName === 'CgiGetPlaylistFavInfo');
        assert.ok(favCall, JSON.stringify(e2e.requests));
        assert.equal(favCall.comm.tmeLoginType, 2);
        const dissCalls = e2e.requests.filter((item) => item.methodName === 'CgiGetDiss');
        assert.ok(dissCalls.some((item) => String(item.param.dirid) === '201'), JSON.stringify(dissCalls));
        assert.ok(dissCalls.some((item) => String(item.param.disstid) === '1001'), JSON.stringify(dissCalls));
        assert.ok(dissCalls.every((item) => item.param.enc_host_uin === 'ENC_UIN_FIXTURE'), JSON.stringify(dissCalls));
        assert.ok(dissCalls.every((item) => item.comm && item.comm.tmeLoginType === 2), JSON.stringify(dissCalls));
        const createdCountCall = e2e.requests.find((item) => item.url.includes('fcg_user_created_diss'));
        assert.ok(createdCountCall, JSON.stringify(e2e.requests));
        const vkeyCall = e2e.requests.find((item) => item.methodName === 'UrlGetVkey');
        assert.ok(vkeyCall, JSON.stringify(e2e.requests));
        assert.equal(String(vkeyCall.comm.qq), '10001');
        assert.equal(vkeyCall.comm.authst, 'MUSICKEY_RAW_SECRET_ABC');
        assert.equal(vkeyCall.comm.tmeLoginType, 2);
        assert.equal(String(vkeyCall.param.uin), '10001');

        const md = e2e.missingDownstream;
        assert.ok(md, '缺少 loginType 缺失场景的下游结果');
        assert.equal(md.account.ok, true, JSON.stringify(md.account));
        assert.equal(md.account.value.uid, '10001');
        assert.equal(md.playlists.ok, true, JSON.stringify(md.playlists));
        assert.equal(md.playback.ok, true, JSON.stringify(md.playback));
        assert.equal(md.playback.value.url, 'https://dl.stream.qqmusic.qq.com/M500songmid1001.mp3');
        const missingLoginCall = md.requests.find((item) => item.methodName === 'Login');
        assert.ok(missingLoginCall, JSON.stringify(md.requests));
        assert.equal(missingLoginCall.comm.tmeLoginType, 0, '缺失场景 Login 请求本身应保持 tmeLoginType 0');
        const missingLoginUserCall = md.requests.find((item) => item.methodName === 'GetLoginUserInfo');
        assert.ok(missingLoginUserCall, JSON.stringify(md.requests));
        assert.equal(missingLoginUserCall.comm.tmeLoginType, 2);
        const missingPlaylistCall = md.requests.find((item) => item.methodName === 'GetPlaylistByUin');
        assert.ok(missingPlaylistCall, JSON.stringify(md.requests));
        assert.equal(missingPlaylistCall.comm.tmeLoginType, 2);
        const missingVkeyCall = md.requests.find((item) => item.methodName === 'UrlGetVkey');
        assert.ok(missingVkeyCall, JSON.stringify(md.requests));
        assert.equal(missingVkeyCall.comm.tmeLoginType, 2);

        assert.equal(e2e.restart.tokenPreserved, true);
        assert.equal(e2e.restart.account.ok, true, JSON.stringify(e2e.restart.account));
        assert.equal(e2e.restart.account.value.uid, '10001');
        assert.equal(e2e.restart.account.value.nickname, 'Probe Nick');
        const restartLoginUser = e2e.restart.requests.find((item) => item.methodName === 'GetLoginUserInfo');
        assert.ok(restartLoginUser, JSON.stringify(e2e.restart.requests));
        assert.equal(restartLoginUser.comm.authst, 'MUSICKEY_RAW_SECRET_ABC');
        assert.equal(restartLoginUser.comm.tmeLoginType, 2);
    });

    test('QQ loginType 0/缺失/W_X/显式正值/字符串与非法值的下游传递', () => {
        const { loginTypes } = transportProbe();
        const expected = {
            normalDefault: 2,
            wX: 1,
            explicit: 6,
            missing: 2,
            string2: 2,
            invalidString: 2,
            invalidStringWx: 1,
        };
        for (const [label, value] of Object.entries(expected)) {
            const out = loginTypes[label];
            assert.ok(out, `缺少 loginType 结果 ${label}`);
            assert.equal(out.sms, true, label);
            assert.equal(out.submit, true, `${label}: ${JSON.stringify(out)}`);
            assert.equal(out.loginUserCalls, 1, label);
            assert.equal(out.sessionCount, 1, label);
            assert.equal(out.loginRequestLoginType, 0, `${label}: Login 请求本身应保持 tmeLoginType 0`);
            assert.equal(out.observedLoginType, value, `${label}: ${JSON.stringify(out)}`);
            assert.equal(out.credentialLoginType, value, `${label}: ${JSON.stringify(out)}`);
        }
    });

    test('QQ 缺失或伪造 token 的读取接口返回 401', () => {
        const { unauthorized } = transportProbe();
        assert.equal(unauthorized.missing.ok, false);
        assert.match(unauthorized.missing.error, /401/);
        assert.equal(unauthorized.forged.ok, false);
        assert.match(unauthorized.forged.error, /401/);
    });
}
