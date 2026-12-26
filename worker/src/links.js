// Replaces cobalt's stream/manage.js, which keeps every download in memory.
// A request can reach any Worker instance, so the download's details travel
// inside the link itself, encrypted, and nothing is stored.
import { AsyncLocalStorage } from "node:async_hooks";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

import { env } from "../../api/src/config.js";

const algorithm = "aes-256-gcm";
const ivLength = 12;
const tagLength = 16;

const requestContext = new AsyncLocalStorage();

let cached;
const getKey = (secret) => {
    if (cached?.secret !== secret) {
        cached = { secret, key: createHash("sha256").update(`cobalt links:${secret}`).digest() };
    }
    return cached.key;
};

// everything that makes links has to run inside of this
export const withLinks = (origin, secret, run) => requestContext.run({ origin, secret }, run);

export function sealLink(info, { origin, secret }) {
    const iv = randomBytes(ivLength);
    const cipher = createCipheriv(algorithm, getKey(secret), iv);
    const sealed = Buffer.concat([
        iv, cipher.update(Buffer.from(JSON.stringify(info))), cipher.final(), cipher.getAuthTag()
    ]);

    const link = new URL("/tunnel", origin);
    link.searchParams.set("d", sealed.toString("base64url"));
    return link.toString();
}

// returns undefined for links that were changed, expired, or made elsewhere
export function openLink(data, secret) {
    try {
        const sealed = Buffer.from(data, "base64url");
        const decipher = createDecipheriv(algorithm, getKey(secret), sealed.subarray(0, ivLength), {
            authTagLength: tagLength
        });
        decipher.setAuthTag(sealed.subarray(-tagLength));

        const info = JSON.parse(Buffer.concat([
            decipher.update(sealed.subarray(ivLength, -tagLength)), decipher.final()
        ]).toString());

        if (info.exp > Date.now()) return info;
    } catch {}
}

const seal = (info) => sealLink(
    { exp: Date.now() + env.streamLifespan * 1000, ...info },
    requestContext.getStore()
);

// A Worker can pass a file on, but not run ffmpeg on it. Returns undefined
// when there's no way around that, which api.js reports to the client.
export function createStream({ type, url, service, filename, headers, isHLS, originalRequest }) {
    if (typeof url !== "string" || isHLS) return;

    if (type === "gif") {
        // still the same clip, just as a video
        filename = filename?.replace(/\.gif$/, ".mp4");
    } else if (type !== "proxy" && type !== "remux") {
        return;
    }

    return seal({ url, service, filename, headers, originalRequest });
}

export function createProxyTunnels({ url, service, headers, originalRequest, subtitles, cover }) {
    const urls = [url].flat();

    const links = urls.map((url, index) => seal({
        url, service, headers, originalRequest,
        // which one of the urls this is, for when they have to be renewed
        part: [index, urls.length],
    }));

    if (subtitles) links.push(seal({ url: subtitles, service: `${service}-subtitles`, headers }));
    if (cover) links.push(seal({ url: cover, service: `${service}-cover`, headers }));

    return links;
}

// cobalt's other stream modules import these, but never call them here
const unused = () => { throw new Error("not available on Workers") };
export {
    unused as createInternalStream,
    unused as getInternalTunnelFromURL,
};
