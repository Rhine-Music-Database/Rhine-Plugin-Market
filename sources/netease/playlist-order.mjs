import songOrderUpdate from '@neteasecloudmusicapienhanced/api/module/song_order_update.js';
import checkedOrder from '../playlist-order.cjs';

const validId = (id) => /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));

export async function reorder(plugin, host, values, request) {
    const { pid, uid } = values;
    if (
        !host.manifest?.operations?.mutate ||
        !host.manifest?.capabilities?.playlistManagement?.reorderPlaylistTracks ||
        !host.cookies().MUSIC_U ||
        !validId(pid) ||
        !validId(uid)
    ) {
        throw new Error('请登录后编辑自己的歌单');
    }
    const { code, playlist } = await plugin.dispatchRoute('/playlist/detail', { id: pid, n: 1 });
    if (
        code !== 200 ||
        String(playlist?.id) !== pid ||
        String(playlist.userId ?? playlist.creator?.userId) !== uid ||
        Number(playlist.specialType) === 5
    ) {
        throw new Error('无法确认歌单归属，请刷新后重试');
    }
    const tracks = playlist.trackIds;
    if (
        !Array.isArray(tracks) ||
        tracks.length !== Number(playlist.trackCount) ||
        !tracks.every((track) => validId(track.id))
    ) {
        throw new Error('网易云未返回完整曲目，无法排序');
    }
    const ids = checkedOrder(
        values,
        tracks.map((track) => String(track.id)),
    );
    const cookie = Object.fromEntries(
        Object.entries(host.cookies()).filter(
            ([key]) => !['__qqSessions', '__kugou', 'qqmusic_session'].includes(key),
        ),
    );
    const response = await songOrderUpdate({ pid, ids: JSON.stringify(ids.map(Number)), cookie }, request);
    if (response.cookie?.length) {
        host.acceptCookies(JSON.stringify(response.cookie));
    }
    if (response.status !== 200 || response.body?.code !== 200) {
        throw Object.assign(new Error(response.body?.message || '网易云未确认排序'), {
            writeAttempted: true,
        });
    }
    return { applied: true };
}
