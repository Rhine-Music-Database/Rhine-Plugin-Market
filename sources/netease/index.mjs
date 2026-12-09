import legacy from './legacy.cjs';
import artistSongs from '@neteasecloudmusicapienhanced/api/module/artist_songs.js';
import relayPlayStateSubmit from '@neteasecloudmusicapienhanced/api/module/relay_play_state_submit.js';
import playlistUpdatePlaycount from '@neteasecloudmusicapienhanced/api/module/playlist_update_playcount.js';
import ncbl from '@neteasecloudmusicapienhanced/api/util/ncbl.js';
import config from '@neteasecloudmusicapienhanced/api/util/config.json';
import systemProxy from './system-proxy.cjs';
import { createPlaybackReporter } from './playback-report.cjs';
import { wrapCreate } from './artist-songs.cjs';
import { resolveMv } from './mv-quality.cjs';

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

export const create = wrapCreate(
    legacy.create,
    artistSongs,
    legacy.__rhine.request,
    legacy.__rhine.songItem,
    playbackReporter,
);
