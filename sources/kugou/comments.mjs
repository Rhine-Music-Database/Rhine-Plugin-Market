const PAGE_SIZE = 30;
const idOf = (value) => (/^[1-9]\d*$/.test(String(value ?? '')) ? String(value) : '');

async function recordingId(api, track, hash) {
    const present = idOf(track?.albumAudioID);
    if (present) {
        return present;
    }
    const [song] = await api.songs([hash]);
    const found = idOf(song?.albumAudioID);
    if (!found) {
        throw Object.assign(new Error('酷狗未返回可用于评论的歌曲版本 ID'), { code: 502 });
    }
    return found;
}

function commentOf(raw) {
    const id = idOf(raw?.id);
    const content = String(raw?.content ?? '')
        .trim()
        .slice(0, 4000);
    if (!id || !content) {
        return null;
    }
    const timestamp = Date.parse(String(raw.addtime ?? '').replace(' ', 'T') + '+08:00');
    return {
        id,
        content,
        nickname: String(raw.user_name || '酷狗用户').slice(0, 240),
        userId: idOf(raw.user_id),
        avatarUrl: String(raw.user_pic || '').replace(/^http:/, 'https:'),
        ...(Number.isFinite(timestamp) && timestamp > 0 ? { time: timestamp } : {}),
        likedCount: Math.max(0, Number(raw.like?.count ?? raw.like?.likenum) || 0),
        replyCount: Math.max(0, Number(raw.reply_num) || 0),
        location: String(raw.location || '').slice(0, 120),
    };
}

function commentPage(body, page, limit) {
    const rows = body.list;
    const totalCount = Math.max(0, Number(body.count ?? body.combine_count) || 0);
    if (!Array.isArray(rows) && Number(body.count ?? body.combine_count) !== 0) {
        throw Object.assign(new Error('酷狗未返回评论列表'), { code: 502 });
    }
    const comments = (rows || []).map(commentOf).filter(Boolean);
    const maxPage = Number(body.maxPage);
    const hasMore =
        Boolean(rows?.length) &&
        (maxPage > 0
            ? page < maxPage
            : body.count !== undefined || body.combine_count !== undefined
              ? page * limit < totalCount
              : rows.length >= limit);
    return { comments, totalCount, hasMore };
}

export async function comments(api, track, hash, sort, offset = 0, cursor) {
    const mixsongid = await recordingId(api, track, hash);
    const page = Math.max(1, Number(offset) + 1 || 1);
    let body;
    let typeId = idOf(cursor);
    if (sort === 'new') {
        if (!typeId) {
            const first = await api.request('/comment/music', { mixsongid, page: 1, pagesize: 1 });
            // 上游只对分类评论提供排序参数，分类 ID 必须来自歌曲自己的响应。
            typeId = idOf(first.classify_list?.[0]?.id);
        }
        if (!typeId) {
            throw Object.assign(new Error('该歌曲的上游评论没有可按时间排序的分类'), { code: 502 });
        }
        body = await api.request('/comment/music/classify', {
            mixsongid,
            type_id: typeId,
            sort: 2,
            page,
            pagesize: PAGE_SIZE,
        });
    } else {
        body = await api.request('/comment/music', { mixsongid, page, pagesize: PAGE_SIZE });
    }
    const result = commentPage(body, page, PAGE_SIZE);
    for (const row of body.list || []) {
        const childId = idOf(row?.special_child_id);
        const commentId = idOf(row?.id);
        if (childId && commentId) {
            rememberResource(mixsongid, commentId, childId);
        }
    }
    return { ...result, ...(result.hasMore ? { cursor: typeId || String(page + 1) } : {}) };
}

const resources = new Map();
function rememberResource(mixsongid, commentId, childId) {
    resources.set(mixsongid + ':' + commentId, childId);
    if (resources.size > 1024) {
        resources.delete(resources.keys().next().value);
    }
}

export async function commentReplies(api, track, hash, parentId, cursor, limit = PAGE_SIZE) {
    const mixsongid = await recordingId(api, track, hash);
    const tid = idOf(parentId);
    if (!tid) {
        throw Object.assign(new Error('无效的酷狗评论 ID'), { code: 400 });
    }
    let specialId = resources.get(mixsongid + ':' + tid);
    if (!specialId) {
        const first = await api.request('/comment/music', { mixsongid, page: 1, pagesize: 1 });
        specialId = idOf(first.list?.[0]?.special_child_id ?? first.childrenid);
    }
    if (!specialId) {
        throw Object.assign(new Error('酷狗未返回评论资源 ID'), { code: 502 });
    }
    const page = Number(idOf(cursor)) || 1;
    const pagesize = Math.min(PAGE_SIZE, Math.max(1, Number(limit) || PAGE_SIZE));
    const body = await api.request('/comment/floor', {
        special_id: specialId,
        mixsongid,
        tid,
        page,
        pagesize,
    });
    const { comments, hasMore } = commentPage(body, page, pagesize);
    return { comments, hasMore, ...(hasMore ? { time: String(page + 1) } : {}) };
}
