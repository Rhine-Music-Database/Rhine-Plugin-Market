// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// Adapted from LyricsKit (MxIris-LyricsX-Project), revision recorded in THIRD-PARTY-NOTICES.md.
// 酷狗 KRC 逐字时间轴、[language:...] Base64 JSON 译文与 LRC 回退解析。
const MAX_CONTENT_LENGTH = 1000000;

function stripBomAndNewlines(value) {
    return String(value || '')
        .replace(/^\uFEFF/, '')
        .replace(/\r\n?/g, '\n')
        .slice(0, MAX_CONTENT_LENGTH);
}

function decodeHtmlEntities(value) {
    return String(value || '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&#(x[0-9a-f]+|\d+);/gi, (match, code) => {
            const point = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : Number(code);
            return point <= 0x10ffff ? String.fromCodePoint(point) : match;
        })
        .replace(/&amp;/g, '&');
}

function parseTags(content) {
    const tags = {};
    for (const match of content.matchAll(/^\s*\[([a-z]+):([^\]\n]*)\]\s*$/gim)) {
        tags[match[1].toLowerCase()] ??= decodeHtmlEntities(match[2]).trim();
    }
    return tags;
}

/** 解码 KRC 头部 `[language:<base64>]` 中的译文轨道（type === 1）。 */
function parseKrcTranslation(content) {
    const language = /^\s*\[language:([^\]\n]+)\]\s*$/im.exec(content);
    if (!language) {
        return [];
    }
    try {
        const parsed = JSON.parse(Buffer.from(language[1].trim(), 'base64').toString('utf8'));
        const tracks = Array.isArray(parsed?.content) ? parsed.content : [];
        const candidates = tracks.filter(
            (track) => Number(track?.type) === 1 && Array.isArray(track.lyricContent),
        );
        if (!candidates.length) {
            return [];
        }
        const toLine = (entry) => {
            const raw = Array.isArray(entry)
                ? entry.filter((part) => typeof part === 'string').join('')
                : typeof entry === 'string'
                  ? entry
                  : '';
            return decodeHtmlEntities(raw).trim();
        };
        const mapped = candidates.map((track) => track.lyricContent.map(toLine));
        return mapped.find((lines) => lines.some(Boolean)) || mapped[0];
    } catch {
        // 附属翻译损坏不影响原文及时间轴。
        return [];
    }
}

/** 解析酷狗 KRC 格式，按原始行顺序对齐 `[language:...]` 译文后再按时间排序。 */
function parseKrc(input) {
    const content = stripBomAndNewlines(input);
    const lines = [];
    let hasWords = false;
    for (const row of content.split('\n')) {
        const match = /^\s*\[(\d+),(\d+)\](.*)$/.exec(row);
        if (!match) {
            continue;
        }
        const startMs = Number(match[1]);
        const endMs = startMs + Number(match[2]);
        const words = [];
        for (const token of match[3].matchAll(/<(\d+),(\d+),\d+>([^<]*)/g)) {
            const wordStart = startMs + Number(token[1]);
            words.push({
                startMs: wordStart,
                endMs: wordStart + Number(token[2]),
                text: decodeHtmlEntities(token[3]),
            });
        }
        if (words.length) {
            hasWords = true;
        }
        const text = words.length
            ? words
                  .map((word) => word.text)
                  .join('')
                  .trim()
            : decodeHtmlEntities(match[3]).trim();
        lines.push({ startMs, endMs, text, translation: '', words });
    }
    if (!lines.length) {
        return { lines: [], hasWords: false };
    }
    const translated = parseKrcTranslation(content);
    const limit = Math.min(lines.length, translated.length);
    for (let index = 0; index < limit; index += 1) {
        if (lines[index].text && translated[index]) {
            lines[index].translation = translated[index];
        }
    }
    lines.sort((left, right) => left.startMs - right.startMs);
    return { lines, hasWords };
}

/** Expand multi-timestamp LRC rows and keep empty lines as interlude boundaries. */
function parseLrc(input) {
    const content = decodeHtmlEntities(stripBomAndNewlines(input));
    const lines = [];
    for (const row of content.split('\n')) {
        const match = /^\s*((?:\[[-+]?\d+:\d+(?:[.:]\d+)?\])+)(.*)$/.exec(row);
        if (!match) {
            continue;
        }
        const translation = /【(.*)】$/.exec(match[2]);
        const text = match[2].replace(/【.*】$/, '').trim();
        for (const stamp of match[1].matchAll(/\[([-+]?\d+):(\d+)(?:[.:](\d+))?\]/g)) {
            const startMs = Math.round(
                (Number(stamp[1]) * 60 + Number(stamp[2])) * 1000 + Number('0.' + (stamp[3] || '0')) * 1000,
            );
            lines.push({ startMs, endMs: null, text, translation: translation?.[1] || '', words: [] });
        }
    }
    return lines.sort((left, right) => left.startMs - right.startMs);
}

function attachTranslation(lines, translation) {
    const translated = parseLrc(translation);
    for (const line of lines) {
        if (!line.text) {
            continue;
        }
        let closest = null;
        let distance = 700;
        for (const candidate of translated) {
            const delta = Math.abs(line.startMs - candidate.startMs);
            if (candidate.text && delta < distance) {
                closest = candidate;
                distance = delta;
            }
        }
        if (closest) {
            line.translation = closest.text;
        }
    }
}

function isCreditLine(line, tags) {
    const text = line.text.trim();
    const role =
        /^(作词|作曲|编曲|制谱|演唱|制作人|录音棚|录音师|混音师|母带制作|民谣吉他|电吉他|手风琴|第一小提琴|第二小提琴|中提琴|大提琴|词|曲|lyrics by|composed by|written by|produced by|arranged by)(?:\s+[^:：]+)?\s*[:：]/i;
    if (role.test(text)) {
        return true;
    }
    const title = tags.ti?.trim();
    const artist = tags.ar?.trim();
    return !!title && !!artist && text === title + ' - ' + artist;
}

/** 将酷狗 /lyric 响应（KRC 或 LRC）转换为统一歌词文档。 */
function normalizeKugouLyrics(body, metadata = {}) {
    const raw = body?.response || body || {};
    if (raw.code !== undefined && ![0, 200].includes(raw.code)) {
        return { code: 502, message: '歌词来源暂不可用' };
    }
    const originalRaw = stripBomAndNewlines(
        raw.decodeContent ||
            raw.lyric ||
            raw.lrc?.lyric ||
            (typeof raw.lrc === 'string' ? raw.lrc : '') ||
            '',
    );
    const krc = parseKrc(originalRaw);
    const isKrc = krc.lines.length > 0;
    const lines = isKrc ? krc.lines : parseLrc(originalRaw);
    const externalTranslation = raw.tlyric?.lyric || raw.translation || '';
    if ((!isKrc || !lines.some((line) => line.translation)) && externalTranslation) {
        attachTranslation(lines, decodeHtmlEntities(stripBomAndNewlines(externalTranslation)));
    }
    const tags = parseTags(originalRaw);
    tags.ti ||= metadata.title;
    tags.ar ||= metadata.artist;
    const filtered = lines.filter((line) => !isCreditLine(line, tags));
    const hasContent = filtered.some(
        (line) =>
            line.text &&
            !/^(作词|作曲|编曲|制作人|演唱|混音|录音)\s*[:：]/.test(line.text) &&
            !/^(纯音乐|此歌曲为没有填词的纯音乐)/.test(line.text),
    );
    const timed = hasContent && new Set(filtered.map((line) => line.startMs)).size > 1;
    const timing = timed ? (krc.hasWords ? 'word' : 'line') : 'none';
    const plainText = timed
        ? ''
        : decodeHtmlEntities(originalRaw)
              .replace(/^\[[a-z]+:.*\]\s*$/gim, '')
              .replace(/\[[^\]\n]+\]/g, '')
              .replace(/<\d+,\d+,\d+>/g, '')
              .trim();
    const offsetMs = Number(tags.offset || 0);
    return {
        code: 200,
        document: {
            version: 1,
            source: 'kugou',
            timing,
            offsetMs: Number.isFinite(offsetMs) && Math.abs(offsetMs) <= 10000 ? offsetMs : 0,
            lines: timed ? filtered : [],
            plainText,
        },
    };
}

module.exports = { parseLrc, parseKrc, normalizeKugouLyrics };
