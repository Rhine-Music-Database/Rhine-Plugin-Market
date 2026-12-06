export async function fetchLyrics(api, track) {
    const search = await api.request('/search/lyric', {
        hash: track.id,
        keywords: track.title,
        duration: track.duration || 0,
        album_audio_id: track.albumAudioID || 0,
    });
    const candidates = search.candidates || search.data?.candidates || [];
    const match = candidates.find((candidate) => candidate.id && candidate.accesskey);
    if (!match) {
        return null;
    }
    const params = {
        id: match.id,
        accesskey: match.accesskey,
        decode: true,
        title: track.title,
        artist: track.artist,
    };
    const krc = await api.request('/lyric', { ...params, fmt: 'krc' });
    if (krc.document?.lines?.length) {
        return krc.document;
    }
    const lrc = await api.request('/lyric', { ...params, fmt: 'lrc' });
    return lrc.document || null;
}
