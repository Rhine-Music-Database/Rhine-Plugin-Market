import checkedOrder from '../playlist-order.cjs';
import { kugouItem, trackHash } from './items.mjs';

const ACCOUNT_PLAYLIST_PAGE_SIZE = 30;
const PAGE_SIZE = 100;
const isNumberId = (value) => /^[1-9]\d*$/.test(String(value ?? ''));
const isSafeId = (value) => isNumberId(value) && Number.isSafeInteger(Number(value));
const isHash = (value) => /^[a-f0-9]{32}$/i.test(String(value ?? ''));
const subscriptionState = (enabled) => (enabled ? 'subscribed' : 'not-subscribed');

function ensure(condition, message, code = 400) {
    if (!condition) {
        throw Object.assign(new Error(message), { code });
    }
}

async function readPlaylists(api) {
    const rows = [];
    const seen = new Set();
    let rawCount = 0;
    let totalVersion;
    for (let page = 1; ; page++) {
        const { data } = await api.request('/user/playlist', { page, pagesize: ACCOUNT_PLAYLIST_PAGE_SIZE });
        const entries = data?.info ?? data?.lists;
        const empty =
            Number(data?.total ?? data?.count) === 0 ||
            (Number(data?.list_count) === 0 && Number(data?.collect_count ?? 0) === 0);
        ensure(Array.isArray(entries) || (entries == null && empty), '酷狗未返回个人歌单列表', 502);
        totalVersion ??= data?.total_ver;
        const count = entries?.length ?? 0;
        const before = rows.length;
        for (const row of entries || []) {
            const key = row?.listid && String(row.type ?? 0) + ':' + String(row.listid);
            if (key && !seen.has(key)) {
                seen.add(key);
                rows.push(row);
            }
        }
        rawCount += count;
        // 分类统计可能包含歌单列表之外的条目，以实际物理页判断是否读完。
        if (count < ACCOUNT_PLAYLIST_PAGE_SIZE) {
            break;
        }
        ensure(rows.length > before, '酷狗未返回新的个人歌单页面', 502);
    }
    return { rows, rawCount, totalVersion };
}

function isOfficialFavorite(row) {
    // 酷狗 is_def=2 标识“我喜欢”，即使用户已经改过歌单名称。
    return Number(row.type) === 0 && Number(row.is_def) === 2;
}

function favoritePlaylist(rows) {
    const matches = rows.filter(isOfficialFavorite);
    ensure(matches.length === 1 && isSafeId(matches[0].listid), '酷狗未返回可确认的“我喜欢”歌单', 502);
    return matches[0];
}

function playlistItem(row, uid) {
    const item = kugouItem(row, 'playlist');
    if (!item) {
        return null;
    }
    // 收藏副本有独立 listid，展示时用来源歌单的全局 ID 来匹配收藏状态。
    if (Number(row.type) === 1) {
        const original = row.list_create_gid || row.parent_global_collection_id;
        if (original) {
            item.id = String(original);
            item.key = 'kugou:playlist:' + item.id.toLowerCase();
        }
    }
    if (item.owned) {
        item.creatorID = uid || item.creatorID;
    }
    item.special = item.isDefault || item.isFavorite;
    return item;
}

export async function userPlaylists(api, uid = '') {
    const { rows, rawCount } = await readPlaylists(api);
    // 官方“我喜欢”由独立的喜欢歌曲入口展示，避免在个人歌单中重复。
    const items = rows
        .filter((row) => !isOfficialFavorite(row))
        .map((row) => playlistItem(row, uid))
        .filter(Boolean);
    return { items, total: items.length, rawCount, more: false };
}

async function cloudTracks(api, listid, page) {
    const body = await api.request('/playlist/track/all/new', {
        listid,
        type: 0,
        page,
        pagesize: PAGE_SIZE,
    });
    const { data } = body;
    const rows = Array.isArray(data) ? data : (data?.songs ?? data?.songlist ?? data?.info);
    const total = data?.total ?? data?.count ?? data?.list_count ?? body.total;
    const version = data?.list_ver ?? data?.list_info?.list_ver ?? body.list_ver;
    ensure(Array.isArray(rows) || Number(total) === 0, '酷狗未返回云歌单歌曲', 502);
    return { rows: rows ?? [], version, total: total === undefined ? undefined : Number(total) };
}

async function allCloudTracks(api, listid, snapshot) {
    const rows = [];
    let previousPage;
    for (let page = 1; ; page++) {
        const result = await cloudTracks(api, listid, page);
        rows.push(...result.rows);
        if (snapshot) {
            snapshot.version ??= result.version;
            snapshot.total ??= result.total;
            ensure(
                (result.version == null || String(result.version) === String(snapshot.version)) &&
                    (result.total == null ||
                        (result.total === snapshot.total && rows.length <= result.total)),
                '酷狗歌单已变化，请刷新后重试',
                409,
            );
        }
        if (result.total !== undefined && rows.length >= result.total) {
            return rows;
        }
        if (result.rows.length < PAGE_SIZE) {
            ensure(result.total === undefined, '酷狗未完整返回云歌单歌曲', 502);
            return rows;
        }
        const signature = JSON.stringify(result.rows.map((row) => row.fileid ?? row.hash));
        ensure(signature !== previousPage, '酷狗返回了重复的云歌单歌曲页面', 502);
        previousPage = signature;
    }
}

export async function likedSongs(api, offset = 0) {
    const { rows } = await readPlaylists(api);
    const value = playlistItem(favoritePlaylist(rows), '');
    return api.trackPage(value, offset);
}

export async function likedIDs(api) {
    const { rows } = await readPlaylists(api);
    const tracks = await allCloudTracks(api, favoritePlaylist(rows).listid);
    return [...new Set(tracks.map(trackHash).filter(isHash))];
}

export async function likedState(api, ids) {
    const requested = Array.isArray(ids) ? ids.filter(isHash) : [];
    if (!requested.length) {
        return {};
    }
    const liked = new Set(await likedIDs(api));
    return Object.fromEntries(requested.map((id) => [id, subscriptionState(liked.has(id.toUpperCase()))]));
}

function findPlaylist(rows, id) {
    return rows.find((row) =>
        [row.global_collection_id, row.gid, row.list_create_gid, row.parent_global_collection_id].some(
            (value) => value && String(value) === String(id),
        ),
    );
}

async function updateTracks(api, write, listid, id, add) {
    ensure(isHash(id), '歌曲 Hash 无效');
    const rows = await allCloudTracks(api, listid);
    const matches = rows.filter((row) => trackHash(row) === id.toUpperCase());
    if (add && !matches.length) {
        const [song] = await api.songs([id]);
        ensure(song?.title, '酷狗未返回待添加歌曲的信息', 502);
        const name = song.title.replaceAll('|', '｜').replaceAll(',', '，');
        await write('/playlist/tracks/add', {
            listid,
            data: [name, song.id, song.albumID || 0, song.albumAudioID || 0].join('|'),
        });
    } else if (!add && matches.length) {
        const ids = matches.map((row) => row.fileid ?? row.file_id);
        ensure(ids.every(isSafeId), '酷狗未返回可用于删除的歌单文件 ID', 502);
        await write('/playlist/tracks/del', { listid, fileids: ids.join(',') });
    }
}

/** 创建只提交一次，读回新条目后交给宿主更新个人库。 */
async function createPlaylist(api, write, existing, name) {
    ensure(name.length > 0 && [...name].length <= 100, '歌单名称长度无效');
    const previousIds = new Set(
        existing.filter((row) => Number(row.type) === 0).map((row) => String(row.listid)),
    );
    const response = await write('/playlist/add', { name, type: 0 });
    const listid = response.data?.listid ?? response.listid;
    const createdId = isSafeId(listid) ? String(listid) : '';
    try {
        // 云歌单列表可能晚于写入回执更新，只重试读取。
        for (const delayMs of [0, 300, 900, 1800]) {
            if (delayMs) {
                await api.delay(delayMs);
            }
            const { rows } = await readPlaylists(api);
            const matches = rows.filter((row) => {
                if (Number(row.type) !== 0 || Number(row.is_def ?? 0) !== 0 || !isSafeId(row.listid)) {
                    return false;
                }
                const id = String(row.listid);
                const title = String(row.name || row.listname || row.list_name || '').trim();
                return !previousIds.has(id) && (createdId ? id === createdId : title === name);
            });
            if (matches.length === 1) {
                const item = playlistItem(matches[0], '');
                if (item) {
                    return { applied: true, item };
                }
            }
        }
    } catch {
        // 写入已确认，回读失败时仍可使用回执中的本地歌单 ID。
    }
    if (createdId && !previousIds.has(createdId)) {
        const item = playlistItem({ ...response.data, type: 0, is_def: 0, listid: createdId, name }, '');
        if (item) {
            return { applied: true, item };
        }
    }
    return { applied: true, message: '歌单已创建，请刷新资料库查看' };
}

export async function mutate(api, write, route, values) {
    const { rows, totalVersion } = await readPlaylists(api);
    const id = String(values.id ?? values.pid ?? '');
    if (route === '/like') {
        ensure(typeof values.like === 'boolean', '无效的喜欢操作');
        await updateTracks(api, write, favoritePlaylist(rows).listid, id, values.like);
        return { applied: true, state: subscriptionState(values.like) };
    }
    if (route === '/playlist/subscribe') {
        const collect = Number(values.t) === 1;
        ensure(collect || Number(values.t) === 2, '无效的歌单收藏操作');
        const previous = findPlaylist(
            rows.filter((row) => Number(row.type) === 1),
            id,
        );
        if (collect && !previous) {
            const { data } = await api.request('/playlist/track/all', { id, page: 1, pagesize: 1 });
            const source = data?.list_info;
            ensure(
                source?.name &&
                    isNumberId(source.list_create_userid) &&
                    isNumberId(source.list_create_listid),
                '酷狗未返回可收藏的公开歌单信息',
                502,
            );
            await write('/playlist/add', {
                type: 1,
                name: source.name,
                list_create_userid: source.list_create_userid,
                list_create_listid: source.list_create_listid,
                list_create_gid: source.list_create_gid || id,
                source: source.source ?? 1,
            });
        } else if (!collect && previous) {
            ensure(isSafeId(previous.listid), '酷狗未返回收藏副本的歌单 ID', 502);
            await write('/playlist/del', { listid: previous.listid });
        }
        return { applied: true, state: subscriptionState(collect) };
    }
    if (route === '/playlist/create') {
        return createPlaylist(api, write, rows, String(values.name ?? '').trim());
    }
    const row =
        findPlaylist(
            rows.filter((item) => Number(item.type) === 0),
            id,
        ) || rows.find((item) => Number(item.type) === 0 && String(item.listid) === id);
    ensure(isSafeId(row?.listid), '只能编辑自己创建的酷狗歌单');
    ensure(!playlistItem(row, '')?.special, '账号默认歌单不能作为普通歌单编辑');

    if (route === '/playlist/delete') {
        await write('/playlist/del', { listid: row.listid });
    } else if (route === '/playlist/name/update') {
        const name = String(values.name ?? '').trim();
        ensure(name.length > 0 && [...name].length <= 100, '歌单名称长度无效');
        ensure(totalVersion !== undefined, '酷狗未返回歌单版本号，无法安全改名', 502);
        await write('/playlist/update', {
            listid: row.listid,
            total_ver: totalVersion,
            type: 0,
            name,
            sort: row.sort,
            tags: row.tags,
            intro: row.intro,
            pic: String(row.pic || '').startsWith('custom/') ? row.pic : undefined,
        });
    } else if (route === '/playlist/tracks/order') {
        const snapshot = {};
        const tracks = await allCloudTracks(api, row.listid, snapshot);
        const version = snapshot.version ?? row.list_ver;
        ensure(
            /^\d+$/.test(String(version)) && Number.isSafeInteger(Number(version)),
            '酷狗未返回歌单版本号，无法安全排序',
            502,
        );
        const ids = checkedOrder(values, tracks.map(trackHash));
        const files = new Map(
            tracks.map((track) => [trackHash(track), String(track.fileid ?? track.file_id)]),
        );
        ensure(
            [...files.values()].every(isSafeId) && new Set(files.values()).size === tracks.length,
            '酷狗未返回唯一的歌单文件 ID',
            502,
        );
        await write('/playlist/tracks/sort', {
            listid: row.listid,
            list_ver: Number(version),
            type: 0,
            data: ids.map((id, index) => files.get(id) + '|' + index).join(','),
        });
    } else if (route === '/playlist/tracks') {
        ensure(['add', 'del'].includes(values.op), '无效的歌单歌曲操作');
        await updateTracks(api, write, row.listid, String(values.tracks || ''), values.op === 'add');
    } else {
        ensure(false, '酷狗不支持此收藏操作');
    }
    return { applied: true };
}
