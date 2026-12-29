'use strict';

/** 全量替换前确认平台没有增删或调序，且目标序列是原曲目的唯一排列。 */
module.exports = function checkedOrder({ expected, ids }, current) {
    if (
        !Array.isArray(expected) ||
        !Array.isArray(ids) ||
        ids.length < 2 ||
        ids.length !== current.length ||
        expected.length !== current.length ||
        current.some((id, index) => !id || id !== expected[index])
    ) {
        throw Object.assign(new Error('歌单已变化，请刷新后再排序'), { code: 409 });
    }
    const remaining = new Set(current);
    if (remaining.size !== current.length || ids.some((id) => !remaining.delete(id)) || remaining.size) {
        throw Object.assign(new Error('曲目重复或不完整，无法安全排序'), { code: 400 });
    }
    return ids;
};
