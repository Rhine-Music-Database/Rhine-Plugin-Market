'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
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
    process.env.RHINE_TEST_BRIDGE = '1';
    process.env.QQ_AUTH_STATE_PATH = 'memory';
    let axiosTransport;
    globalThis.__rhinePluginTestSetup = ({ axios }) => {
        axiosTransport = axios;
    };
    const entry = require(path.join(root, 'plugins', 'qq', 'plugin.cjs'));
    delete globalThis.__rhinePluginTestSetup;
    delete process.env.RHINE_TEST_BRIDGE;
    assert.ok(axiosTransport, 'RHINE_TEST_BRIDGE 未触发 axios 钩子');
    const axiosInstance = axiosTransport.defaults ? axiosTransport : axiosTransport.default;
    assert.ok(axiosInstance && axiosInstance.defaults, '未取得 axios 实例');

    const phone = '13900002222';
    const code = '654321';
    const requests = [];
    let scenario = { sendCode: 0, loginCode: 0 };

    axiosInstance.defaults.adapter = async (config) => {
        const url = String(config.url || '');
        const rawBody = config.data;
        let body = rawBody;
        if (typeof rawBody === 'string') {
            try { body = JSON.parse(rawBody); } catch { body = rawBody; }
        }
        const request = {
            url,
            methodName: body && body.req_0 && body.req_0.method,
        };
        requests.push(request);
        const reply = (data) => ({ status: 200, statusText: 'OK', headers: {}, config, data });
        if (url.startsWith('https://api.tencentmusic.com/')) {
            return reply({ code: 0, data: { code: 0, data: { q16: 'q16fixture', q36: 'q36fixture' } } });
        }
        if (url.startsWith('https://u.y.qq.com/cgi-bin/musicu.fcg')) {
            if (request.methodName === 'GetSession') {
                return reply({ code: 0, req_0: { code: 0, data: { session: { uid: '10001', sid: 'sidfixture', vkey: 'vkeyfixture' } } } });
            }
            if (request.methodName === 'SendPhoneAuthCode') {
                return reply({ code: 0, req_0: { code: scenario.sendCode, msg: RAW_UPSTREAM_MESSAGE, data: {} } });
            }
            if (request.methodName === 'Login') {
                const credential = scenario.loginCode === 0 ? {
                    musicid: 10001,
                    musickey: 'MUSICKEY_RAW_SECRET_ABC',
                    loginType: 0,
                    keyExpiresIn: 3600,
                    musickeyCreateTime: Math.floor(Date.now() / 1000),
                } : {};
                return reply({ code: 0, req_0: { code: scenario.loginCode, msg: RAW_UPSTREAM_MESSAGE, data: credential } });
            }
            if (request.methodName === 'GetLoginUserInfo') {
                return reply({ code: 0, req_0: { code: 0, data: {} } });
            }
        }
        return reply({ code: 500, msg: 'unmatched ' + url, data: {} });
    };

    function count(methodName) {
        return requests.filter((item) => item.methodName === methodName).length;
    }

    async function invoke(operation, args) {
        const jar = { fixture: '1' };
        const secrets = {};
        const host = {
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
        const instance = entry.create(host);
        try {
            const value = await instance.dispatchNative(operation, args);
            return { ok: true, value };
        } catch (error) {
            return { ok: false, error: String(error && error.message ? error.message : error) };
        }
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
        scenario = { sendCode: 0, loginCode: 0 };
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
        scenario = { sendCode: 0, loginCode: 0 };
        codeResults[label] = await capture('loginSubmit', [phone, value]);
    }

    const submitResults = {};
    for (const upstreamCode of [20276, 100001, 104604, 1000, 104401, 104400, 20261, 20271, 20272, 20274, 20277, 20278, 20279, 20450, 999999]) {
        scenario = { sendCode: 0, loginCode: upstreamCode };
        const out = await capture('loginSubmit', [phone, code]);
        submitResults[String(upstreamCode)] = out;
    }

    const smsResults = {};
    for (const upstreamCode of [20276, 100001, 104604, 20271, 999999]) {
        scenario = { sendCode: upstreamCode, loginCode: 0 };
        smsResults[String(upstreamCode)] = await capture('loginSms', [phone]);
    }

    const result = { phone: phoneResults, code: codeResults, submit: submitResults, sms: smsResults };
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
            timeout: 60000,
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
}
