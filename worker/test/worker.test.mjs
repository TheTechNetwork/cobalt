// Runs the built Worker in the real Workers runtime. Nothing here touches
// the internet: every request that the Worker makes is answered by `sites`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { createTestHarness } from "wrangler";

import { sealLink } from "../src/links.js";

const secret = "a secret that only exists in this test";
const apiKey = randomUUID();
const team = "https://team.example";
const origin = "https://cobalt.example";

const start = async (vars = {}, secrets = {}) => {
    const server = createTestHarness({
        root: new URL("..", import.meta.url).pathname,
        workers: [{
            configPath: "wrangler.jsonc",
            vars: { TEAM_DOMAIN: team, POLICY_AUD: "cobalt", ...vars },
            secrets: { LINK_SECRET: secret, API_KEYS: `${randomUUID()}, ${apiKey}`, ...secrets },
        }],
    });
    await server.listen();
    return server;
};

const realFetch = globalThis.fetch;
let server, sites, requests;

before(async () => {
    // wrangler asks the internet about both of these
    process.env.CLOUDFLARE_CF_FETCH_ENABLED = "false";
    process.env.WRANGLER_SEND_METRICS = "false";

    globalThis.fetch = async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        if (["127.0.0.1", "localhost"].includes(url.hostname)) return realFetch(input, init);

        requests.push({ method: request.method, url, headers: request.headers });
        const site = sites[url.hostname];
        return site ? site(request, url) : new Response("no such site", { status: 404 });
    };
    server = await start();
});

after(async () => {
    await server.close();
    globalThis.fetch = realFetch;
});

beforeEach(() => {
    sites = {};
    requests = [];
    server.clearLogs();
});

// a new address every time, so that tests don't use up each other's rate limit
let people = 0;
const newPerson = () => `203.0.${people >> 8}.${people++ & 255}`;

const post = (body, { to = server, headers = {}, ip = newPerson() } = {}) => to.fetch(`${origin}/`, {
    method: "POST",
    headers: {
        "accept": "application/json",
        "content-type": "application/json",
        "authorization": `Api-Key ${apiKey}`,
        "cf-connecting-ip": ip,
        ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
});

const get = (url, headers = {}, to = server) => to.fetch(url, {
    headers: { "cf-connecting-ip": newPerson(), ...headers }
});

const errors = () => server.getLogs().filter(log => log.level === "error").map(log => log.message);

const bytes = (size) => Uint8Array.from({ length: size }, (_, i) => i * 7 % 251);

// a file server that supports ranges, like the ones videos come from
const fileServer = (content, type = "video/mp4", { cutShort = 0 } = {}) => (request) => {
    const range = request.headers.get("range")?.match(/^bytes=(\d+)-(\d*)$/);
    const from = Number(range?.[1] ?? 0);
    const to = Math.min(Number(range?.[2] || Infinity), content.length - 1);
    const part = content.subarray(from, to + 1);

    return new Response(request.method === "HEAD" ? null : part.subarray(0, part.length - cutShort), {
        status: range ? 206 : 200,
        headers: {
            "content-type": type,
            "content-length": part.length,
            "accept-ranges": "bytes",
            ...(range && { "content-range": `bytes ${from}-${to}/${content.length}` }),
        }
    });
};

const video = bytes(300_000);
const withStreamable = () => {
    sites["api.streamable.com"] = () => Response.json({
        title: "clip",
        files: { mp4: { url: "https://cdn.streamable.example/clip.mp4", width: 1280, height: 720 } }
    });
    sites["cdn.streamable.example"] = fileServer(video);
};
const clip = { url: "https://streamable.com/abc123" };

const makeLink = (info) => sealLink({ exp: Date.now() + 60_000, ...info }, { origin, secret });

const download = async (link, headers) => {
    const response = await get(link, headers);
    return { response, content: new Uint8Array(await response.arrayBuffer()) };
};

test("one address serves the site to browsers and the api to everything else", async () => {
    const page = await get(`${origin}/`, { accept: "text/html,*/*" });
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type"), /text\/html/);
    // the browser only runs ffmpeg with these
    assert.equal(page.headers.get("cross-origin-opener-policy"), "same-origin");
    assert.equal(page.headers.get("cross-origin-embedder-policy"), "require-corp");
    assert.match(page.headers.get("vary"), /accept/i);

    const info = await get(`${origin}/`, { accept: "application/json" });
    const { cobalt, git } = await info.json();
    // the test server drops the s in https
    assert.equal(cobalt.url.replace("http:", "https:"), `${origin}/`);
    assert.match(cobalt.version, /^\d+\.\d+/);
    assert.ok(cobalt.services.includes("youtube"));
    assert.match(git.remote, /^[^/:]+\/[^/:]+$/);

    assert.equal((await get(`${origin}/settings`)).status, 200);
    assert.equal((await get(`${origin}/no-such-page`)).status, 404);
});

test("only people with a key or a login get in", async () => {
    withStreamable();
    const code = async (response) => [response.status, (await response.json()).error?.code];

    assert.deepEqual(await code(await post(clip, { headers: { authorization: "" } })),
        [401, "error.api.auth.key.missing"]);
    assert.deepEqual(await code(await post(clip, { headers: { authorization: `Api-Key ${randomUUID()}` } })),
        [401, "error.api.auth.key.not_found"]);
    assert.equal(requests.length, 0);
    assert.equal((await post(clip)).status, 200);
});

test("a Cloudflare Access login also gets in", async () => {
    withStreamable();
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const stranger = await generateKeyPair("RS256");
    sites["team.example"] = async () => Response.json({
        keys: [{ ...await exportJWK(publicKey), kid: "1", alg: "RS256" }]
    });

    const login = async ({ key = privateKey, issuer = team, audience = "cobalt", expires = "1h" } = {}) => {
        const token = await new SignJWT({}).setProtectedHeader({ alg: "RS256", kid: "1" })
            .setIssuer(issuer).setAudience(audience).setExpirationTime(expires).sign(key);
        const headers = { authorization: "", "cf-access-jwt-assertion": token };
        return (await post(clip, { headers })).status;
    };

    assert.equal(await login(), 200);
    assert.equal(await login({ key: stranger.privateKey }), 401);
    assert.equal(await login({ audience: "another app" }), 401);
    assert.equal(await login({ issuer: "https://other.example" }), 401);
    assert.equal(await login({ expires: "-1h" }), 401);
});

test("nobody gets in before a key or login is set up", async () => {
    const empty = await start({ TEAM_DOMAIN: "", POLICY_AUD: "" }, { API_KEYS: "" });
    try {
        assert.equal((await post(clip, { to: empty })).status, 401);
        assert.equal((await post(clip, { to: empty, headers: { authorization: "Api-Key " } })).status, 401);
        assert.equal((await post(clip, {
            to: empty, headers: { authorization: "", "cf-access-jwt-assertion": "a.b.c" }
        })).status, 401);
    } finally {
        await empty.close();
    }
});

test("bad requests get cobalt's own errors", async () => {
    const code = async (...args) => (await (await post(...args)).json()).error.code;

    assert.equal(await code({}), "error.api.link.missing");
    assert.equal(await code("not json"), "error.api.invalid_body");
    assert.equal(await code({ ...clip, nope: 1 }), "error.api.invalid_body");
    assert.equal(await code({ url: "https://streamable.com/" + "a".repeat(2000) }), "error.api.invalid_body");
    assert.equal(await code({ url: "https://not-a-service.example/" }), "error.api.link.invalid");
    assert.equal(await code(clip, { headers: { accept: "text/plain" } }), "error.api.header.accept");
    assert.equal(await code(clip, { headers: { "content-type": "text/plain" } }), "error.api.header.content_type");
    assert.equal(requests.length, 0);
});

test("a download link passes the file on", async () => {
    withStreamable();
    const result = await (await post({ ...clip, alwaysProxy: true, localProcessing: "disabled" })).json();
    const link = result.url ?? result.tunnel?.[0];
    assert.match(link, /^https?:\/\/cobalt\.example\/tunnel\?d=/, JSON.stringify(result));
    assert.ok(!link.includes("streamable"));

    requests = [];
    const probe = await get(`${link}&p=1`);
    assert.equal(probe.status, 200);
    assert.equal(requests.length, 0);

    const { response, content } = await download(link);
    assert.equal(response.status, 200);
    assert.deepEqual(content, video);
    assert.equal(response.headers.get("content-length"), String(video.length));
    assert.match(response.headers.get("content-security-policy"), /sandbox/);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");

    const part = await download(link, { range: "bytes=100-199" });
    assert.equal(part.response.status, 206);
    assert.deepEqual(part.content, video.subarray(100, 200));
});

test("audio is left to the browser", async () => {
    withStreamable();
    const result = await (await post({ ...clip, downloadMode: "audio" })).json();
    assert.equal(result.status, "local-processing");
    assert.equal(result.type, "audio");
    assert.equal(result.tunnel.length, 1);
    assert.deepEqual((await download(result.tunnel[0])).content, video);
});

test("changed, expired and foreign links don't work", async () => {
    const info = { url: "https://cdn.streamable.example/clip.mp4", service: "streamable" };
    withStreamable();
    const works = async (link) => (await get(link)).status === 200;

    const link = makeLink(info);
    assert.ok(await works(link));

    const middle = Math.floor(link.length / 2);
    const changed = link.slice(0, middle) + (link[middle] === "A" ? "B" : "A") + link.slice(middle + 1);
    assert.ok(!await works(changed));
    assert.ok(!await works(makeLink({ ...info, exp: Date.now() - 1 })));
    assert.ok(!await works(sealLink({ ...info, exp: Date.now() + 60_000 }, { origin, secret: "x".repeat(32) })));
    assert.ok(!await works(`${origin}/tunnel`));
    assert.ok(!await works(`${origin}/tunnel?d=AAAA`));
});

test("sites that need it are downloaded in parts", async () => {
    const file = bytes(17_000_000);
    sites["vk.example"] = fileServer(file);

    const { response, content } = await download(makeLink({
        url: "https://vk.example/v", service: "vk", filename: "naïve \"clip\".mp4"
    }));
    assert.equal(response.headers.get("content-length"), String(file.length));
    assert.match(response.headers.get("content-disposition"), /^attachment; .*filename\*=UTF-8''na%C3%AFve/);
    assert.ok(Buffer.from(content).equals(file));
    assert.deepEqual(requests.map(r => r.headers.get("range")), [
        null, "bytes=0-7999999", "bytes=8000000-15999999", "bytes=16000000-16999999"
    ]);
});

test("a download that breaks halfway fails instead of looking finished", async () => {
    const file = bytes(9_000_000);
    const good = fileServer(file);
    sites["vk.example"] = (request, url) => request.headers.get("range")?.startsWith("bytes=8000000")
        ? new Response("gone", { status: 500 })
        : good(request, url);

    await assert.rejects(download(makeLink({ url: "https://vk.example/v", service: "vk" })));
    assert.ok(errors().some(e => e.includes("vk download failed: got status 500")), errors().join());
    // no retries
    assert.equal(requests.length, 3);
});

test("a site's refusal reaches the client and the logs", async () => {
    sites["cdn.example"] = () => new Response("no", { status: 403 });
    assert.equal((await get(makeLink({ url: "https://cdn.example/v", service: "tumblr" }))).status, 403);
    assert.ok(errors().some(e => e.includes("tumblr download failed: got status 403")), errors().join());
});

const youtubeUrl = (n) => `https://video${n}.googlevideo.com/videoplayback?n=${n}`;
const withYoutube = (urls) => {
    let asked = 0;
    const player = () => {
        const [video, audio] = urls[Math.min(asked++, urls.length - 1)];
        return Response.json({
            responseContext: {},
            playabilityStatus: { status: "OK" },
            videoDetails: {
                videoId: "aaaaaaaaaaa", title: "a video", author: "someone",
                lengthSeconds: "60", isLiveContent: false,
            },
            streamingData: {
                expiresInSeconds: "20000",
                formats: [],
                adaptiveFormats: [{
                    itag: 137, url: video, mimeType: 'video/mp4; codecs="avc1.640028"',
                    bitrate: 1e6, width: 1920, height: 1080, contentLength: "9000000",
                    quality: "hd1080", qualityLabel: "1080p", fps: 30,
                }, {
                    itag: 140, url: audio, mimeType: 'audio/mp4; codecs="mp4a.40.2"',
                    bitrate: 128000, contentLength: "300000", audioQuality: "AUDIO_QUALITY_MEDIUM",
                    audioSampleRate: "44100", audioChannels: 2, quality: "tiny",
                }]
            }
        });
    };
    const youtube = (_, url) => url.pathname.endsWith("/player")
        ? player() : new Response("not found", { status: 404 });
    sites["www.youtube.com"] = youtube;
    sites["youtubei.googleapis.com"] = youtube;
};

test("youtube comes as separate video and audio for the browser to join", async () => {
    withYoutube([[youtubeUrl(1), youtubeUrl(2)]]);
    const picture = bytes(9_000_000), sound = bytes(300_000);
    sites["video1.googlevideo.com"] = fileServer(picture);
    sites["video2.googlevideo.com"] = fileServer(sound, "audio/mp4");

    const result = await (await post({ url: "https://youtu.be/aaaaaaaaaaa" })).json();
    assert.equal(result.status, "local-processing", JSON.stringify(result));
    assert.equal(result.type, "merge");
    assert.match(result.output.filename, /1080p/);
    assert.ok(Buffer.from((await download(result.tunnel[0])).content).equals(picture));
    assert.deepEqual((await download(result.tunnel[1])).content, sound);
});

test("youtube links that stop working are renewed, but not forever", async () => {
    withYoutube([[youtubeUrl(1), youtubeUrl(2)], [youtubeUrl(3), youtubeUrl(4)]]);
    const sound = bytes(300_000);
    const refuse = () => new Response(null, { status: 403 });
    sites["video1.googlevideo.com"] = sites["video2.googlevideo.com"] = refuse;
    sites["video4.googlevideo.com"] = fileServer(sound, "audio/mp4");

    const { tunnel } = await (await post({ url: "https://youtu.be/aaaaaaaaaaa" })).json();
    assert.deepEqual((await download(tunnel[1])).content, sound);

    sites["video4.googlevideo.com"] = refuse;
    requests = [];
    assert.equal((await get(tunnel[1])).status, 403);
    assert.equal(requests.filter(r => r.url.hostname.endsWith("googlevideo.com")).length, 3);
});

test("videos that need ffmpeg say so instead of giving a broken link", async () => {
    sites["public.api.bsky.app"] = () => Response.json({ thread: { post: { embed: {
        $type: "app.bsky.embed.video#view",
        playlist: "https://video.bsky.app/watch/a/b/playlist.m3u8",
    } } } });
    sites["video.cdn.bsky.app"] = () => new Response(
        "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=1280x720\n720p/video.m3u8\n"
    );

    const result = await post({ url: "https://bsky.app/profile/someone.example/post/abc" });
    assert.equal((await result.json()).error?.code, "error.api.service.disabled");
});

test("cookies are used", async () => {
    const withCookies = await start({}, {
        COOKIES: JSON.stringify({ reddit: ["a=1; b=2"], twitter: ["auth_token=x; ct0=y"], vimeo: ["vuid=1"] })
    });
    try {
        sites["api.x.com"] = (_, url) => Response.json(
            { guest_token: "1" }, { status: url.pathname.endsWith("activate.json") ? 200 : 404 }
        );
        await post({ url: "https://x.com/i/status/1234567890" }, { to: withCookies });
        assert.ok(requests.some(r => /auth_token=x/.test(r.headers.get("cookie"))),
            requests.map(r => `${r.url} ${r.headers.get("cookie")}`).join("\n"));
    } finally {
        await withCookies.close();
    }
});

test("one person can't send endless requests", async () => {
    const ip = newPerson();
    const statuses = [];
    for (let i = 0; i < 25; i++) statuses.push((await post({}, { ip })).status);
    assert.ok(statuses.includes(429), statuses.join());
    assert.equal((await post({})).status, 400);
});

test("work stops at the daily limits", async () => {
    withStreamable();
    const limited = await start({ LINKS_PER_DAY: "2", DOWNLOADS_PER_DAY: "1" });
    try {
        assert.equal((await post(clip, { to: limited })).status, 200);
        assert.equal((await post(clip, { to: limited })).status, 200);
        requests = [];
        const third = await post(clip, { to: limited });
        assert.equal(third.status, 429);
        assert.equal((await third.json()).error.code, "error.api.capacity");

        const link = makeLink({ url: "https://cdn.streamable.example/clip.mp4", service: "streamable" });
        assert.equal((await get(link, {}, limited)).status, 200);
        assert.equal((await get(link, {}, limited)).status, 429);
        assert.equal(requests.length, 1);
    } finally {
        await limited.close();
    }
});

test("work stops when the daily limits are missing", async () => {
    withStreamable();
    const broken = await start({ LINKS_PER_DAY: "", DOWNLOADS_PER_DAY: "" });
    try {
        assert.equal((await post(clip, { to: broken })).status, 429);
        assert.equal(requests.length, 0);
    } finally {
        await broken.close();
    }
});

test("it refuses to run with a missing or short link secret", async () => {
    const insecure = await start({}, { LINK_SECRET: "short" });
    try {
        assert.equal((await post(clip, { to: insecure })).status, 500);
        assert.equal((await get(`${origin}/tunnel?d=AAAA`, {}, insecure)).status, 500);
    } finally {
        await insecure.close();
    }
});
