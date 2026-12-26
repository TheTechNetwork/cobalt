// Passes a file from the site to the client. The bytes are piped by the
// runtime and never reach this code, so size hardly affects cpu time.
import { create as contentDisposition } from "content-disposition-header";

import { getHeaders } from "../../api/src/stream/shared.js";
import youtube from "../../api/src/processing/services/youtube.js";

const chunkSize = 8e6;
const maxRenewals = 2;

// these sites slow down or refuse requests for a whole file
const needsChunks = new Set(["youtube", "vk"]);

class DownloadError extends Error {
    constructor(service, reason, status) {
        super(`${service} download failed: ${reason}`);
        this.name = "DownloadError";
        this.status = status;
    }
}

// YouTube links can stop working in the middle of a download.
// Asks for new ones to the same file, and returns undefined if that fails.
async function renew({ service, originalRequest, part: [index, count] = [0, 1] }) {
    if (service !== "youtube" || !originalRequest) return;

    const result = await youtube(originalRequest);
    if (!result.urls) return;

    let urls = [result.urls].flat();
    if (originalRequest.isAudioOnly && urls.length > 1) urls = [urls[1]];
    if (originalRequest.isAudioMuted) urls = [urls[0]];

    if (urls.length === count) return urls[index];
}

async function downloadInChunks(info) {
    const { service } = info;
    const headers = getHeaders(service);
    let { url } = info;
    let renewals = 0;

    const request = async (init) => {
        while (true) {
            const response = await fetch(url, init);
            if (response.ok) return response;
            await response.body?.cancel();

            const renewed = response.status === 403 && renewals++ < maxRenewals && await renew(info);
            if (!renewed) throw new DownloadError(service, `got status ${response.status}`, response.status);
            url = renewed;
        }
    };

    const head = await request({ method: "HEAD", headers });
    const size = Number(head.headers.get("content-length"));
    if (!size) throw new DownloadError(service, "no file size");
    // skip the redirects from now on
    url = head.url || url;

    // errors when it gets fewer bytes than promised, so that a failed
    // download can't pass for a finished one
    const { readable, writable } = new FixedLengthStream(size);

    const pump = async () => {
        for (let start = 0; start < size;) {
            const end = Math.min(start + chunkSize, size) - 1;
            const chunk = await request({ headers: { ...headers, Range: `bytes=${start}-${end}` } });

            const received = Number(chunk.headers.get("content-length"));
            const wholeFile = start === 0 && received === size;
            if (!received || (chunk.status !== 206 && !wholeFile)) {
                await chunk.body?.cancel();
                throw new DownloadError(service, "the site ignored the range");
            }

            await chunk.body.pipeTo(writable, { preventClose: true });
            start += received;
        }
        await writable.close();
    };

    pump().catch(error => {
        // anything else is the client closing the connection
        if (error instanceof DownloadError) console.error(error);
        return writable.abort(error).catch(() => {});
    });

    return new Response(readable, {
        headers: { "Content-Type": head.headers.get("content-type") ?? "application/octet-stream" }
    });
}

async function downloadWhole({ url, service, headers }, range) {
    const response = await fetch(url, {
        headers: {
            ...headers,
            ...getHeaders(service),
            ...(range && { Range: range }),
        }
    });

    const type = response.headers.get("content-type");
    if (!response.ok || /mpegurl/i.test(type)) {
        await response.body?.cancel();
        // a client asking for a range past the end isn't worth reporting
        if (response.status === 416) return new Response(null, { status: 416 });
        throw new DownloadError(
            service, response.ok ? "got a playlist" : `got status ${response.status}`, response.status
        );
    }

    const kept = ["accept-ranges", "content-range", "content-type"];
    // the runtime unpacks compressed files, which changes their size
    if (!response.headers.has("content-encoding")) kept.push("content-length");

    return new Response(response.body, {
        status: response.status,
        headers: kept.flatMap(name => {
            const value = response.headers.get(name);
            return value ? [[name, value]] : [];
        })
    });
}

export async function download(info, range) {
    let response;
    try {
        response = needsChunks.has(info.service)
            ? await downloadInChunks(info)
            : await downloadWhole(info, range);
    } catch (error) {
        console.error(error);
        return new Response(null, { status: error.status >= 400 ? error.status : 502 });
    }

    if (info.filename) {
        response.headers.set("Content-Disposition", contentDisposition(info.filename, {
            // Workers would send accented letters in a form that browsers misread
            fallback: info.filename.replace(/[^\x20-\x7e]/g, "_")
        }));
    }
    // these are files from other sites, so never let a browser open one as a page
    response.headers.set("Content-Security-Policy", "sandbox; default-src 'none'");
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("Cross-Origin-Resource-Policy", "cross-origin");
    response.headers.set("Cache-Control", "private, no-store");
    return response;
}
