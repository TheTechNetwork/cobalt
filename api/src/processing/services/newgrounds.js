import { genericUserAgent } from "../../config.js";
import crypto from "node:crypto";
import { promisify } from "node:util";
import { setImmediate } from "node:timers/promises";

// limits for NG Guard's proof of work, so that an unexpected
// challenge can't tie up the server
const GUARD_TIMEOUT_MS = 15_000;
const GUARD_MAX_MEMORY_KIB = 128 * 1024;
const GUARD_MARKER = "<title>NG Guard</title>";

const argon2 = promisify(crypto.argon2 ?? ((...args) => args.at(-1)(new Error("argon2 is not supported"))));

const countLeadingZeros = (buffer) => {
    let count = 0;
    for (const b of buffer) {
        if (b !== 0) {
            return count + Math.clz32(b) - 24;
        }
        count += 8;
    }
    return count;
}

const hashChallenge = (algo, message, params) => {
    if (algo === "sha256") {
        return crypto.createHash("sha256").update(message).digest();
    }

    if (algo === "argon2id" && params.memorySize <= GUARD_MAX_MEMORY_KIB) {
        return argon2("argon2id", {
            memory: params.memorySize,
            message,
            nonce: new Uint8Array(8),
            parallelism: params.parallelism,
            tagLength: params.hashLength,
            passes: params.iterations,
        });
    }

    throw new Error("unsupported challenge");
}

const findNonce = async ({ payload, bits, algo, params }) => {
    const prefix = Buffer.concat([Buffer.from(payload, "base64"), Buffer.from(":")]);
    const deadline = Date.now() + GUARD_TIMEOUT_MS;

    for (let i = 0; Date.now() < deadline; i++) {
        const nonce = i.toString();
        const hash = await hashChallenge(algo, Buffer.concat([prefix, Buffer.from(nonce)]), params);

        if (countLeadingZeros(hash) >= bits) {
            return nonce;
        }

        // let other requests through
        if (i % 1000 === 999) {
            await setImmediate();
        }
    }

    throw new Error("challenge took too long");
}

// newgrounds asks new visitors to complete a proof of work before
// it shows any page. it then remembers the ip address.
// based on https://github.com/zImPatrick/cobalt
const solveGuard = async () => {
    const headers = {
        "User-Agent": genericUserAgent,
        "X-Requested-With": "XMLHttpRequest",
    };

    const challenge = await fetch("https://www.newgrounds.com/_guard/api/v1/challenge", { headers })
        .then(r => r.json());

    const { algo, bits, params, payload, sig } = challenge;
    const nonce = await findNonce(challenge);

    const result = await fetch("https://www.newgrounds.com/_guard/api/v1/verify", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ algo, bits, nonce, params, payload, sig, demo: false }),
    }).then(r => r.json());

    if (!result.ok) {
        throw new Error("proof of work was not accepted");
    }
}

let pendingGuard;

const fetchPage = async (url, headers = {}) => {
    const get = () => fetch(url, {
        headers: { "User-Agent": genericUserAgent, ...headers }
    }).then(r => r.text());

    try {
        const text = await get();
        if (!text.includes(GUARD_MARKER)) return text;

        // requests that arrive together share one solution
        pendingGuard ??= solveGuard().finally(() => { pendingGuard = undefined });
        await pendingGuard;

        const retry = await get();
        if (!retry.includes(GUARD_MARKER)) return retry;
    } catch {}
}

const getVideo = async ({ id, quality }) => {
    const text = await fetchPage(`https://www.newgrounds.com/portal/video/${id}`, {
        "X-Requested-With": "XMLHttpRequest", // required to get the JSON response
    });

    if (!text) return { error: "fetch.fail" };

    let json;
    try {
        json = JSON.parse(text);
    } catch {
        return { error: "fetch.empty" };
    }

    const videoSources = json.sources;
    const videoQualities = Object.keys(videoSources);

    if (videoQualities.length === 0) {
        return { error: "fetch.empty" };
    }

    const bestVideo = videoSources[videoQualities[0]]?.[0],
          userQuality = quality === "2160" ? "4k" : `${quality}p`,
          preferredVideo = videoSources[userQuality]?.[0],
          video = preferredVideo || bestVideo,
          videoQuality = preferredVideo ? userQuality : videoQualities[0];

    if (!bestVideo || !video.type.includes("mp4")) {
        return { error: "fetch.empty" };
    }

    const fileMetadata = {
        title: decodeURIComponent(json.title),
        artist: decodeURIComponent(json.author),
    }

    return {
        urls: video.src,
        filenameAttributes: {
            service: "newgrounds",
            id,
            title: fileMetadata.title,
            author: fileMetadata.artist,
            extension: "mp4",
            qualityLabel: videoQuality,
            resolution: videoQuality,
        },
        fileMetadata,
    }
}

const getMusic = async ({ id }) => {
    const html = await fetchPage(`https://www.newgrounds.com/audio/listen/${id}`);

    if (!html) return { error: "fetch.fail" };

    let params;
    try {
        params = JSON.parse(
            `{${html.split('NgAudioPlayer.fromListenPage({')[1]?.split('\' },')[0].replaceAll(`'`, `"`)}"}`
        );
    } catch {}

    if (!params) return { error: "fetch.empty" };

    if (!params.title || !params.author || !params.url || !params.icon_url) {
        return { error: "fetch.empty" };
    }

    const fileMetadata = {
        title: decodeURIComponent(params.title),
        artist: decodeURIComponent(params.author),
    }

    return {
        urls: params.url,
        filenameAttributes: {
            service: "newgrounds",
            id,
            title: fileMetadata.title,
            author: fileMetadata.artist,
        },
        fileMetadata,
        cover:
            params.icon_url.includes(".png?") || params.icon_url.includes(".jpg?")
                ? params.icon_url
                : undefined,
        isAudioOnly: true,
        bestAudio: "mp3",
    }
}

export default function({ id, audioId, quality }) {
    if (id) {
        return getVideo({ id, quality });
    } else if (audioId) {
        return getMusic({ id: audioId });
    }

    return { error: "fetch.empty" };
}
