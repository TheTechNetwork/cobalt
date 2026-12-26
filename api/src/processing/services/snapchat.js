import { resolveRedirectingURL } from "../url.js";
import { genericUserAgent } from "../../config.js";
import { createStream } from "../../stream/manage.js";

const NEXT_FLIGHT_REGEX = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;

// snapchat's pages keep their data in next.js flight chunks
function readFlightData(html) {
    let flight = "";
    for (const [, chunk] of html.matchAll(NEXT_FLIGHT_REGEX)) {
        try {
            flight += JSON.parse(chunk);
        } catch {}
    }
    return flight;
}

function isCdnURL(url) {
    try {
        return new URL(url).hostname.endsWith(".sc-cdn.net");
    } catch {
        return false;
    }
}

// a spotlight page also lists recommended videos,
// so only the object of the requested id counts
export function findSpotlightURL(html, id) {
    const flight = readFlightData(html);

    const marker = `"rawSnapId":${JSON.stringify(id)}`;
    const start = flight.indexOf(marker);
    if (start === -1) return;

    // stop at the next video, so that a snap without a url
    // can't pick up the url of its neighbor
    const bodyStart = start + marker.length;
    const nextVideo = flight.indexOf('"rawSnapId":', bodyStart);
    const body = flight.slice(bodyStart, nextVideo === -1 ? undefined : nextVideo);

    try {
        const url = JSON.parse(body.match(/"videoUrl":("(?:[^"\\]|\\.)*")/)?.[1]);
        if (isCdnURL(url)) return url;
    } catch {}
}

async function getSpotlight(id) {
    const html = await fetch(`https://www.snapchat.com/spotlight/${id}`, {
        headers: { 'user-agent': genericUserAgent }
    }).then((r) => r.text()).catch(() => null);
    if (!html) {
        return { error: "fetch.fail" };
    }

    const videoURL = findSpotlightURL(html, id);
    if (videoURL) {
        return {
            urls: videoURL,
            filename: `snapchat_${id}.mp4`,
            audioFilename: `snapchat_${id}_audio`
        }
    }
}

// returns the json array that starts at the given index
function readArray(text, start) {
    let depth = 0, inString = false;

    for (let i = start; i < text.length; i++) {
        const c = text[i];
        if (inString) {
            if (c === "\\") i++;
            else if (c === '"') inString = false;
        } else if (c === '"') {
            inString = true;
        } else if (c === "[") {
            depth++;
        } else if (c === "]" && --depth === 0) {
            try {
                return JSON.parse(text.slice(start, i + 1));
            } catch {
                return;
            }
        }
    }
}

// profiles and highlights list every story as a sequence of snaps:
// "sequence":{"items":[{"kind":"video","id":"...","src":"...","posterSrc":"..."}]}
export function findStories(html) {
    const flight = readFlightData(html);
    const marker = '"sequence":{"items":';
    const stories = [];

    let at = flight.indexOf(marker);
    while (at !== -1) {
        const start = at + marker.length;
        const items = flight[start] === "[" ? readArray(flight, start) : null;
        const snaps = items?.filter(snap => isCdnURL(snap?.src));
        if (snaps?.length) stories.push(snaps);

        at = flight.indexOf(marker, start);
    }

    return stories;
}

async function getStory({ username, storyId, highlightId, alwaysProxy }) {
    let path = `@${username}`;
    if (highlightId) path += `/highlight/${highlightId}`;
    else if (storyId) path += `/${storyId}`;

    const html = await fetch(`https://www.snapchat.com/${path}`, {
        headers: { 'user-agent': genericUserAgent }
    }).then((r) => r.ok && r.text()).catch(() => null);

    if (!html) {
        return { error: "fetch.fail" };
    }

    const stories = findStories(html);
    if (!stories.length) {
        return { error: "fetch.empty" };
    }

    const requestedSnap = storyId && stories.flat().find(snap => snap.id === storyId);
    if (requestedSnap) {
        if (requestedSnap.kind !== "video") {
            return {
                urls: requestedSnap.src,
                filename: `snapchat_${storyId}.jpg`,
                isPhoto: true
            }
        }

        return {
            urls: requestedSnap.src,
            filename: `snapchat_${storyId}.mp4`,
            audioFilename: `snapchat_${storyId}_audio`
        }
    }

    return {
        picker: stories[0].map((snap, index) => {
            const type = snap.kind === "video" ? "video" : "photo";
            const proxy = createStream({
                service: "snapchat",
                type: "proxy",
                url: snap.src,
                filename: `snapchat_${username}_${snap.id || index + 1}.${type === "video" ? "mp4" : "jpg"}`,
            });

            let thumbProxy;
            if (type === "video" && isCdnURL(snap.posterSrc)) {
                thumbProxy = createStream({
                    service: "snapchat",
                    type: "proxy",
                    url: snap.posterSrc,
                });
            }

            return {
                type,
                url: alwaysProxy ? proxy : snap.src,
                thumb: thumbProxy || proxy,
            }
        })
    }
}

export default async function (obj) {
    let params = obj;
    if (obj.shortLink) {
        params = await resolveRedirectingURL(`https://t.snapchat.com/${obj.shortLink}`);
    }

    if (params?.spotlightId) {
        const result = await getSpotlight(params.spotlightId);
        if (result) return result;
    } else if (params?.username) {
        const result = await getStory({ ...params, alwaysProxy: obj.alwaysProxy });
        if (result) return result;
    }

    return { error: "fetch.fail" };
}
