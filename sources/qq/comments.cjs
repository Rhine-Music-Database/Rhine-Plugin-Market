'use strict';

const PAGE_SIZE = 20;
const NUMERIC_ID_PATTERN = /^\d{1,15}$/;

function normalizeAvatar(raw) {
    if (typeof raw !== 'string') {
        return undefined;
    }
    const trimmed = raw.trim().replace(/^http:\/\//i, 'https://');
    if (!trimmed.startsWith('https://') || trimmed.length > 2000) {
        return undefined;
    }
    return trimmed;
}

function normalizeTime(raw) {
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) {
        return undefined;
    }
    return value > 0 && value < 1e12 ? Math.round(value * 1000) : Math.round(value);
}

/** 将上游单条评论归一化为宿主 SDK CommentItem，省略上游不支持的楼层回复数。 */
function normalizeComment(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return null;
    }
    const id = String(raw.id ?? '').trim().slice(0, 200);
    const content = String(raw.content ?? '').trim().slice(0, 4000);
    if (!id || !content) {
        return null;
    }
    const nickname = String(raw.nick ?? '').trim().slice(0, 240) || 'QQ 音乐用户';
    const item = { id, content, nickname };
    const avatarUrl = normalizeAvatar(raw.avatar);
    if (avatarUrl) {
        item.avatarUrl = avatarUrl;
    }
    const time = normalizeTime(raw.time);
    if (time !== undefined) {
        item.time = time;
    }
    if (Number.isSafeInteger(raw.praiseCount) && raw.praiseCount >= 0) {
        item.likedCount = raw.praiseCount;
    }
    if (typeof raw.location === 'string') {
        const location = raw.location.trim().slice(0, 120);
        if (location) {
            item.location = location;
        }
    }
    return item;
}

/** 上游评论接口只接受正整数 songID，必要时通过歌曲详情补齐。 */
async function resolveSongId(api, track, id, valid = () => true) {
    if (Number.isSafeInteger(track?.songID) && track.songID > 0) {
        return String(track.songID);
    }
    const candidate = String(id ?? '').trim();
    if (NUMERIC_ID_PATTERN.test(candidate) && Number(candidate) > 0) {
        return String(Number(candidate));
    }
    const mid = candidate || String(track?.id ?? '').trim();
    if (mid) {
        const resolved = (await api.songs([mid], valid))[0];
        if (Number.isSafeInteger(resolved?.songID) && resolved.songID > 0) {
            return String(resolved.songID);
        }
    }
    throw new Error('无法获取歌曲数字编号，暂不支持读取评论');
}

/** 读取单页热门或最新歌曲评论（只读），将上游空评论 422 归一化为空页。 */
async function readComments(api, track, id, sort = 'hot', page = 0, _cursor = '', valid = () => true) {
    const songId = await resolveSongId(api, track, id, valid);
    const route = sort === 'new' ? '/comment/new' : '/comment/hot';
    const pageIndex = Math.max(0, Math.floor(Number(page) || 0));
    const offset = pageIndex * PAGE_SIZE;
    const body = await api.request(route, { id: songId, offset, limit: PAGE_SIZE }, [200, 422], valid);
    if (body?.code === 422) {
        if (body?.errorKey === 'resource.not-found') {
            return { comments: [], totalCount: 0, hasMore: false };
        }
        throw new Error(String(body?.message || '读取评论失败'));
    }
    const rawList = Array.isArray(body?.comments) ? body.comments : [];
    const comments = [];
    const seen = new Set();
    for (const entry of rawList) {
        const item = normalizeComment(entry);
        if (item && !seen.has(item.id)) {
            seen.add(item.id);
            comments.push(item);
        }
    }
    const reportedTotal = Number(body?.total);
    const totalCount =
        Number.isSafeInteger(reportedTotal) && reportedTotal >= 0
            ? reportedTotal
            : offset + comments.length;
    const hasMore = comments.length > 0 && Boolean(body?.more);
    return { comments, totalCount, hasMore };
}

module.exports = {
    PAGE_SIZE,
    normalizeComment,
    resolveSongId,
    readComments,
};
