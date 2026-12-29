import { reorder } from './playlist-order.mjs';
import legacy from './legacy.cjs';
import artistSongs from '@neteasecloudmusicapienhanced/api/module/artist_songs.js';
import djHot from '@neteasecloudmusicapienhanced/api/module/dj_hot.js';
import djProgram from '@neteasecloudmusicapienhanced/api/module/dj_program.js';
import djDetail from '@neteasecloudmusicapienhanced/api/module/dj_detail.js';
import djRadioHot from '@neteasecloudmusicapienhanced/api/module/dj_radio_hot.js';
import djCatelist from '@neteasecloudmusicapienhanced/api/module/dj_catelist.js';
import relayPlayStateSubmit from '@neteasecloudmusicapienhanced/api/module/relay_play_state_submit.js';
import playlistUpdatePlaycount from '@neteasecloudmusicapienhanced/api/module/playlist_update_playcount.js';
import ncbl from '@neteasecloudmusicapienhanced/api/util/ncbl.js';
import config from '@neteasecloudmusicapienhanced/api/util/config.json';
import systemProxy from './system-proxy.cjs';
import { createPlaybackReporter } from './playback-report.cjs';
import { wrapCreate } from './artist-songs.cjs';
import { resolveMv } from './mv-quality.cjs';
import { createPodcastSupport, wrapDispatch } from './podcast.cjs';

legacy.__rhine.Api.prototype.mv = resolveMv;

const playbackReporter = createPlaybackReporter({
    ncbl,
    config,
    relayPlayStateSubmit,
    playlistUpdatePlaycount,
    request: legacy.__rhine.request,
    axios: legacy.__rhine.axios,
    createProxyAgent: legacy.__rhine.createProxyAgent,
    systemProxy,
});

const podcast = createPodcastSupport({
    provider: 'netease',
    request: legacy.__rhine.request,
    djHot,
    djProgram,
    djDetail,
    djRadioHot,
    djCatelist,
});

const baseCreate = wrapCreate(
    legacy.create,
    artistSongs,
    legacy.__rhine.request,
    legacy.__rhine.songItem,
    playbackReporter,
);

/** 播客页复用统一模型：电台是 playlist，节目是 song，播放与歌词走原有分派。 */
export const create = function create(host, options) {
    const plugin = wrapDispatch(baseCreate(host, options), host, podcast);
    return {
        ...plugin,
        async dispatchNative(operation, args = []) {
            if (operation === 'mutate' && args[0] === '/playlist/tracks/order') {
                return reorder(plugin, host, args[1], options?.orderRequest || legacy.__rhine.request);
            }
            return plugin.dispatchNative(operation, args);
        },
    };
};
