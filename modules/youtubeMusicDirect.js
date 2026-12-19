/* @8spine-meta
 * type: MODULE
 * category: modules
 * featured: false
 * trusted: false
 * nsfw: false
 */

const LOG_PREFIX = '[YTMusicDirect]';

const YTM_BASE = 'https://music.youtube.com';
const YTM_API_KEY = 'AIzaSyC9XL3ZjWddXya6X74dJoCTL-WEYFDNX30';

const VISITOR_DATA_TTL_MS = 20 * 60 * 1000;
const PREFETCH_LIMIT = 0;
let cachedVisitorData = null;
let cachedVisitorDataAt = 0;
let lastSearchedTracks = [];

const WEB_REMIX_CONTEXT = {
    clientName: 'WEB_REMIX',
    clientVersion: '1.20260304.03.00',
    hl: 'en',
    gl: 'US',
};

const IOS_CONTEXT = {
    clientName: 'IOS',
    clientVersion: '20.22.1',
    deviceMake: 'Apple',
    deviceModel: 'iPhone16,2',
    osName: 'iPhone',
    osVersion: '18.5.0.22F76',
    hl: 'en',
    gl: 'US',
};

const ANDROID_CONTEXT = {
    clientName: 'ANDROID',
    clientVersion: '20.22.36',
    androidSdkVersion: 35,
    osName: 'Android',
    osVersion: '15',
    hl: 'en',
    gl: 'US',
};

const IOS_USER_AGENT = 'com.google.ios.youtube/20.22.1 (iPhone16,2; U; CPU iOS 18_5 like Mac OS X)';
const ANDROID_USER_AGENT = 'com.google.android.youtube/20.22.36 (Linux; U; Android 15)';

const VISIONOS_CONTEXT = {
    clientName: 'VISIONOS',
    clientVersion: '1.02',
    deviceMake: 'Apple',
    deviceModel: 'RealityDevice17,1',
    osName: 'visionOS',
    osVersion: '26.5.23O471',
    hl: 'en',
    gl: 'US',
};

const VISIONOS_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';

const CLIENT_IDS = {
    VISIONOS: '101',
    IOS: '5',
    ANDROID: '3',
};

const PLAYER_ATTEMPTS = 10;

const QUALITY = {
    LOW: 'LOW',
    HIGH: 'HIGH',
    LOSSLESS: 'LOSSLESS',
};

const QUALITY_OPTIONS = [
    { label: 'Low', value: QUALITY.LOW },
    { label: 'High', value: QUALITY.HIGH },
    { label: 'Best Available', value: QUALITY.LOSSLESS },
];

const SEARCH_PARAMS_SONG = 'EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D';
const SEARCH_PARAMS_VIDEO = 'EgWKAQIQAWoKEAkQChAFEAMQBA%3D%3D';

function parseDuration(text) {
    if (!text) return 0;
    const parts = text.split(':').map(Number);
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return parts[0] || 0;
}

function bestThumbnail(thumbnails) {
    if (!thumbnails || !thumbnails.length) return '';
    return thumbnails.reduce((best, t) =>
        (t.width || 0) > (best.width || 0) ? t : best
    ).url;
}

function parseInfoRuns(runs) {
    if (!runs || !runs.length) return { artist: '', album: '' };

    const parts = [];
    let current = '';

    for (const run of runs) {
        if (run.text === ' \u2022 ') {
            if (current) parts.push(current.trim());
            current = '';
        } else {
            current += run.text;
        }
    }

    if (current) parts.push(current.trim());

    let durationText = '';
    while (parts.length > 1 && /^\d+:\d{2}(:\d{2})?$/.test(parts[parts.length - 1])) {
        durationText = parts.pop();
    }

    const details = parts.filter(part => !/^\d[\d.,]*[KMB]? (views|watching)$/i.test(part));
    const typeLabels = ['Song', 'Video', 'EP', 'Single', 'Podcast'];
    let idx = 0;
    let type = 'Song';
    if (details.length > 1 && typeLabels.includes(details[0])) {
        type = details[0];
        idx = 1;
    }

    return { artist: details[idx] || '', album: details[idx + 1] || '', type, duration: parseDuration(durationText) };
}

function isVisitorDataFresh() {
    return cachedVisitorData && (Date.now() - cachedVisitorDataAt) < VISITOR_DATA_TTL_MS;
}

function forgetVisitor() {
    cachedVisitorData = null;
    cachedVisitorDataAt = 0;
}

async function getVisitorData() {
    if (isVisitorDataFresh()) return cachedVisitorData;

    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const response = await fetch(YTM_BASE + '/youtubei/v1/visitor_id?key=' + YTM_API_KEY, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ context: { client: WEB_REMIX_CONTEXT } }),
            signal: controller.signal,
        });
        clearTimeout(timer);

        if (!response.ok) throw new Error('HTTP ' + response.status);

        const data = await response.json();
        if (data?.responseContext?.visitorData) {
            cachedVisitorData = data.responseContext.visitorData;
        }
    } catch (e) {
        console.log(LOG_PREFIX, 'visitorData refresh failed:', e.message);
    }
    
    cachedVisitorDataAt = Date.now();
    return cachedVisitorData;
}

function getVideoId(renderer) {
    const direct =
        renderer?.playlistItemData?.videoId ||
        renderer?.overlay?.musicItemThumbnailOverlayRenderer?.content
            ?.musicPlayButtonRenderer?.playNavigationEndpoint
            ?.watchEndpoint?.videoId;

    if (direct) return direct;

    const str = JSON.stringify(renderer || {});

    // Prefer watchEndpoint.videoId — this is always the playback ID
    const watchMatch = str.match(/"watchEndpoint":\{"videoId":"([^"]+)"/);
    if (watchMatch) return watchMatch[1];

    // Last resort: first videoId found
    const match = str.match(/"videoId":"([^"]+)"/);
    return match ? match[1] : '';
}

function getTitle(renderer) {
    return renderer?.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer
        ?.text?.runs?.map(t => t.text).join('') || '';
}

async function searchTracks(query, limit = 20, context) {
    const wantsVideo = !!context?.video;
    const headers = {
        'Content-Type': 'application/json',
        'Origin': YTM_BASE,
        'Referer': YTM_BASE + '/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    };

    const response = await fetch(YTM_BASE + '/youtubei/v1/search?key=' + YTM_API_KEY, {
        method: 'POST',
        headers,
        body: JSON.stringify({
            context: { client: WEB_REMIX_CONTEXT },
            query,
            params: wantsVideo ? SEARCH_PARAMS_VIDEO : SEARCH_PARAMS_SONG,
        }),
    });

    if (!response.ok) {
        throw new Error(LOG_PREFIX + ' Search failed: HTTP ' + response.status);
    }

    const data = await response.json();

    if (data?.responseContext?.visitorData) {
        cachedVisitorData = data.responseContext.visitorData;
        cachedVisitorDataAt = Date.now();
    }

    const tracks = [];
    const sections =
        data?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]
            ?.tabRenderer?.content?.sectionListRenderer?.contents || [];

    for (const section of sections) {
        const shelf = section.musicShelfRenderer;
        if (!shelf) continue;

        for (const item of (shelf.contents || [])) {
            if (tracks.length >= limit) break;

            const renderer = item.musicResponsiveListItemRenderer;
            if (!renderer) continue;

            const videoId = getVideoId(renderer);
            if (!videoId) continue;

            const infoRuns =
                renderer.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer
                    ?.text?.runs || [];
            const info = parseInfoRuns(infoRuns);
            const durationText =
                renderer.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer
                    ?.text?.runs?.[0]?.text || '';
            const thumbs =
                renderer.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];

            tracks.push({
                id: videoId,
                title: getTitle(renderer),
                artist: info.artist,
                album: info.album,
                duration: parseDuration(durationText) || info.duration,
                albumCover: bestThumbnail(thumbs),
                isVideo: wantsVideo || info.type === 'Video',
            });

            if (tracks.length === 1) {
                prewarmPlaybackMedia(tracks);
            }
        }
    }

    prewarmPlaybackMedia(tracks);
    lastSearchedTracks = tracks;

    return { tracks, total: tracks.length };
}

async function fetchPlayerData(trackId, baseClient, userAgent) {
    if (!isVisitorDataFresh()) await getVisitorData();
    const visitorData = cachedVisitorData;
    const client = Object.assign({}, baseClient);
    if (visitorData) client.visitorData = visitorData;

    const headers = {
        'Content-Type': 'application/json',
        'User-Agent': userAgent,
    };
    if (CLIENT_IDS[baseClient.clientName]) {
        headers['X-Youtube-Client-Name'] = CLIENT_IDS[baseClient.clientName];
        headers['X-Youtube-Client-Version'] = baseClient.clientVersion;
    }
    if (visitorData) headers['X-Goog-Visitor-Id'] = visitorData;

    const response = await fetch(YTM_BASE + '/youtubei/v1/player?prettyPrint=false&key=' + YTM_API_KEY, {
        method: 'POST',
        headers: headers,
        body: JSON.stringify({
            context: { client },
            videoId: trackId,
            contentCheckOk: true,
            racyCheckOk: true,
        }),
    });

    if (!response.ok) {
        throw new Error(LOG_PREFIX + ' Player failed: HTTP ' + response.status);
    }

    const data = await response.json();
    const status = data?.playabilityStatus?.status;
    console.log(LOG_PREFIX, 'Player status:', status, 'for', trackId);

    if (status !== 'OK') {
        cachedVisitorData = null;
        cachedVisitorDataAt = 0;
        const reason = data?.playabilityStatus?.reason || status || 'unknown';
        const error = new Error(LOG_PREFIX + ' Playback blocked: ' + reason);
        error.visitorRejected = status === 'LOGIN_REQUIRED' || /not a bot|sign in/i.test(String(reason));
        throw error;
    }

    return data.streamingData || {};
}

function pickProgressiveFormat(streamingData) {
    const formats = streamingData.formats || [];
    return formats.find(format =>
        format.url &&
        format.mimeType &&
        format.mimeType.startsWith('video/mp4') &&
        format.mimeType.includes('mp4a')
    ) || null;
}

function pickAudioFormat(streamingData, quality) {
    const adaptive = streamingData.adaptiveFormats || [];
    const formats = adaptive
        .filter(format => format.url && format.mimeType && format.mimeType.startsWith('audio/'))
        .sort((a, b) => (a.bitrate || 0) - (b.bitrate || 0));

    if (!formats.length) return null;

    const mp4Formats = formats.filter(format => format.mimeType.startsWith('audio/mp4'));
    const candidates = mp4Formats.length ? mp4Formats : formats;

    if (quality === QUALITY.LOW) return candidates[0];
    return candidates[candidates.length - 1];
}

async function resolveDirectAudio(trackId, quality) {
    if (!trackId) throw new Error(LOG_PREFIX + ' Missing trackId');

    const streamingData = await fetchPlayerData(trackId, IOS_CONTEXT, IOS_USER_AGENT);
    const picked = pickAudioFormat(streamingData, quality);

    if (picked?.url) {
        return {
            url: picked.url,
            mimeType: picked.mimeType || 'audio/mp4',
            bitrate: picked.bitrate || 0,
            isHls: false,
        };
    }

    if (streamingData.hlsManifestUrl) {
        return {
            url: streamingData.hlsManifestUrl,
            mimeType: 'application/vnd.apple.mpegurl',
            bitrate: 0,
            isHls: true,
        };
    }

    throw new Error(LOG_PREFIX + ' No playable audio format found');
}

function visionOSMedia(streamingData, quality) {
    const picked = pickAudioFormat(streamingData, quality);

    if (picked?.url) {
        return {
            url: picked.url,
            mimeType: picked.mimeType || 'audio/mp4',
            bitrate: picked.bitrate || 0,
            isHls: false,
        };
    }

    if (streamingData.hlsManifestUrl) {
        return {
            url: streamingData.hlsManifestUrl,
            mimeType: 'application/vnd.apple.mpegurl',
            bitrate: 0,
            isHls: true,
        };
    }

    return null;
}

function hlsMedia(streamingData) {
    if (!streamingData.hlsManifestUrl) return null;
    return {
        url: streamingData.hlsManifestUrl,
        mimeType: 'application/vnd.apple.mpegurl',
        bitrate: 0,
        isHls: true,
    };
}

function videoFormat(streamingData) {
    const hls = hlsMedia(streamingData);
    if (hls) return hls;
    const progressive = pickProgressiveFormat(streamingData);
    if (progressive?.url) {
        return {
            url: progressive.url,
            mimeType: progressive.mimeType || 'video/mp4',
            bitrate: progressive.bitrate || 0,
            isHls: false,
        };
    }
    return null;
}

async function resolveVideoMedia(trackId) {
    if (!trackId) throw new Error(LOG_PREFIX + ' Missing trackId');
    try {
        return await withVisionOS(trackId, QUALITY.HIGH, videoFormat);
    } catch (e) {
        console.log(LOG_PREFIX, 'VISIONOS video resolution failed:', e.message);
    }
    for (const [client, userAgent] of [[IOS_CONTEXT, IOS_USER_AGENT], [ANDROID_CONTEXT, ANDROID_USER_AGENT]]) {
        try {
            const streamingData = await fetchPlayerData(trackId, client, userAgent);
            const media = videoFormat(streamingData);
            if (media) return media;
        } catch (e) {
            console.log(LOG_PREFIX, 'Video fallback failed:', e.message);
        }
    }
    throw new Error(LOG_PREFIX + ' No playable video format found');
}

// YouTube hands out stream URLs that stop after the first MiB (about a minute
// of audio) unless the request carries a PO token, but logs some visitors in
// without one and rejects others with LOGIN_REQUIRED ("Sign in to confirm
// you're not a bot"). A fresh visitor ID usually passes, so ask again with a
// new one a few times before giving up.
async function withVisionOS(trackId, quality, resolve) {
    let lastError = null;
    for (let attempt = 0; attempt < PLAYER_ATTEMPTS; attempt++) {
        try {
            const streamingData = await fetchPlayerData(trackId, VISIONOS_CONTEXT, VISIONOS_USER_AGENT);
            const media = resolve(streamingData);
            if (media) return media;
            lastError = new Error(LOG_PREFIX + ' No playable audio format found');
            break;
        } catch (e) {
            lastError = e;
            if (!e.visitorRejected) break;
        }
    }
    throw lastError || new Error(LOG_PREFIX + ' Playback blocked');
}

async function resolvePlaybackMedia(trackId, quality, video = false) {
    if (!trackId) throw new Error(LOG_PREFIX + ' Missing trackId');
    if (video) return resolveVideoMedia(trackId);

    try {
        return await withVisionOS(trackId, quality, streamingData => visionOSMedia(streamingData, quality));
    } catch (e) {
        console.log(LOG_PREFIX, 'VISIONOS playback resolution failed:', e.message);
    }

    // Fallback: Android audio-only adaptive AAC.
    const streamingData = await fetchPlayerData(trackId, ANDROID_CONTEXT, ANDROID_USER_AGENT);
    const picked = pickAudioFormat(streamingData, quality);

    if (picked?.url) {
        return {
            url: picked.url,
            mimeType: picked.mimeType || 'audio/mp4',
            bitrate: picked.bitrate || 0,
            isHls: false,
        };
    }

    // 3. Fallback: the muxed progressive MP4, for videos that offer no
    //    audio-only format.
    const progressive = pickProgressiveFormat(streamingData);

    if (progressive?.url) {
        return {
            url: progressive.url,
            mimeType: progressive.mimeType || 'video/mp4',
            bitrate: progressive.bitrate || 0,
            isHls: false,
        };
    }

    if (streamingData.hlsManifestUrl) {
        return {
            url: streamingData.hlsManifestUrl,
            mimeType: 'application/vnd.apple.mpegurl',
            bitrate: 0,
            isHls: true,
        };
    }

    return resolveDirectAudio(trackId, quality);
}

async function resolveDownloadMedia(trackId, quality, video = false) {
    if (!trackId) throw new Error(LOG_PREFIX + ' Missing trackId');
    if (video) return resolveVideoMedia(trackId);

    try {
        return await withVisionOS(trackId, quality, streamingData => visionOSMedia(streamingData, quality));
    } catch (e) {
        console.log(LOG_PREFIX, 'VISIONOS download resolution failed:', e.message);
    }

    const streamingData = await fetchPlayerData(trackId, ANDROID_CONTEXT, ANDROID_USER_AGENT);
    const progressive = pickProgressiveFormat(streamingData);

    if (progressive?.url) {
        return {
            url: progressive.url,
            mimeType: progressive.mimeType || 'video/mp4',
            bitrate: progressive.bitrate || 0,
            isHls: false,
        };
    }

    const picked = pickAudioFormat(streamingData, quality);
    if (picked?.url) {
        return {
            url: picked.url,
            mimeType: picked.mimeType || 'audio/mp4',
            bitrate: picked.bitrate || 0,
            isHls: false,
        };
    }

    if (streamingData.hlsManifestUrl) {
        return {
            url: streamingData.hlsManifestUrl,
            mimeType: 'application/vnd.apple.mpegurl',
            bitrate: 0,
            isHls: true,
        };
    }

    return resolveDirectAudio(trackId, quality);
}

// Media URLs are never cached here: some visitors and edges hand out URLs that
// stop after the first MiB, and the app is the only side that can check a URL
// serves the whole file. A retry with context.fresh asks again with a new
// visitor ID instead of returning the same capped URL.
function prewarmPlaybackMedia(tracks) {
    const items = (tracks || [])
        .slice(0, PREFETCH_LIMIT)
        .filter(track => track?.id);

    Promise.allSettled(
        items.map(track =>
            resolvePlaybackMedia(track.id, QUALITY.HIGH, !!track.isVideo)
                .catch(e => {
                    console.log(LOG_PREFIX, 'prewarm failed:', track.id, e.message);
                })
        )
    );
}

async function getTrackStreamUrl(trackId, preferredQuality, context) {
    const quality = context?.settings?.quality?.value || preferredQuality || QUALITY.HIGH;
    if (context?.fresh) forgetVisitor();
    const media = await resolvePlaybackMedia(trackId, quality, !!context?.video);

    // Prewarm the next few tracks from the last search so skipping stays instant
    const idx = lastSearchedTracks.findIndex(t => t.id === trackId);
    if (idx !== -1) {
        prewarmPlaybackMedia(lastSearchedTracks.slice(idx + 1, idx + 4));
    }

    return {
        streamUrl: media.url,
        streamType: media.isHls ? 'hls' : 'direct',
        mimeType: media.mimeType,
        track: {
            id: trackId,
            audioQuality: quality,
            bitrate: media.bitrate,
        },
    };
}

async function getTrackDownloadUrl(trackId, preferredQuality, context) {
    const quality = context?.settings?.quality?.value || preferredQuality || QUALITY.HIGH;
    if (context?.fresh) forgetVisitor();
    const media = await resolveDownloadMedia(trackId, quality, !!context?.video);

    return {
        downloadUrl: media.url,
        streamUrl: media.url,
        mimeType: media.mimeType,
        fileName: trackId + (media.isHls ? '.m3u8' : '.m4a'),
        track: {
            id: trackId,
            audioQuality: quality,
            bitrate: media.bitrate,
        },
    };
}

async function getAlbum(albumId) {
    const response = await fetch(YTM_BASE + '/youtubei/v1/browse?key=' + YTM_API_KEY, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Origin': YTM_BASE,
            'Referer': YTM_BASE + '/',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        },
        body: JSON.stringify({
            context: { client: WEB_REMIX_CONTEXT },
            browseId: albumId,
        }),
    });

    if (!response.ok) {
        throw new Error(LOG_PREFIX + ' Album fetch failed: HTTP ' + response.status);
    }

    const data = await response.json();

    if (data?.responseContext?.visitorData) {
        cachedVisitorData = data.responseContext.visitorData;
        cachedVisitorDataAt = Date.now();
    }

    const header =
        data?.header?.musicImmersiveHeaderRenderer ||
        data?.header?.musicDetailHeaderRenderer || {};
    const albumTitle = header?.title?.runs?.[0]?.text || '';
    let albumArtist = '';

    if (header?.subtitle?.runs) {
        for (const run of header.subtitle.runs) {
            if (run.navigationEndpoint?.browseEndpoint) {
                albumArtist = run.text;
                break;
            }
        }
    }

    const albumCover = bestThumbnail(
        header?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || []
    );

    const contents =
        data?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]
            ?.tabRenderer?.content?.sectionListRenderer?.contents?.[0]
            ?.musicShelfRenderer?.contents || [];

    const tracks = contents
        .filter(c => c.musicResponsiveListItemRenderer)
        .map(c => {
            const renderer = c.musicResponsiveListItemRenderer;
            const videoId = getVideoId(renderer);
            if (!videoId) return null;

            return {
                id: videoId,
                title: getTitle(renderer),
                artist: albumArtist,
                album: albumTitle,
                duration: parseDuration(
                    renderer.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer
                        ?.text?.runs?.[0]?.text || ''
                ),
                albumCover,
            };
        })
        .filter(Boolean);

    prewarmPlaybackMedia(tracks);
    lastSearchedTracks = tracks;

    return {
        album: { id: albumId, title: albumTitle, artist: albumArtist, albumCover },
        tracks,
    };
}

return {
    id: 'youtube-music-direct',
    name: 'YouTube Music Direct',
    author: 'nvmindl',
    version: '5.5',
    hosts: ['music.youtube.com'],
    labels: ['YT Music', 'Audio', 'Download', 'Direct'],
    description: 'Sources from YouTube Music: full-length songs and music videos, streamed and downloaded directly.',

    supportsVideo: true,

    noStreamCache: true,

    settings: {
        quality: {
            type: 'selector',
            label: 'Audio Quality',
            description: 'Select the preferred direct audio format.',
            options: QUALITY_OPTIONS,
            defaultValue: QUALITY.HIGH,
        },
    },

    searchTracks,
    getTrackStreamUrl,
    getTrackDownloadUrl,
    getAlbum,
};
