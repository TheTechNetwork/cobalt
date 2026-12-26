import {
    createResponse, env as cobaltEnv, extract, friendlyServiceName,
    getIP, loadCookies, match, normalizeRequest
} from "./cobalt.js";

import { checkAuth } from "./auth.js";
import { download } from "./download.js";
import { openLink, withLinks } from "./links.js";
import { withinBudget } from "./budget.js";

export { Budget } from "./budget.js";

const acceptRegex = /^application\/json(; charset=utf-8)?$/;
const maxBodyLength = 1024;

const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "Content-Disposition",
};

const json = (body, status = 200) => Response.json(body, { status, headers: cors });

const fail = (code, { status = 400, context } = {}) => {
    return json(createResponse("error", { code, context }).body, status);
};

const isWithinRate = async (limiter, request) => {
    const ip = getIP({ ip: request.headers.get("cf-connecting-ip") ?? "127.0.0.1" });
    return (await limiter.limit({ key: ip })).success;
};

const serverInfo = (origin) => json({
    cobalt: {
        version: COBALT_BUILD.version,
        url: `${origin}/`,
        // the web app expects one, but instances come and go
        startTime: "0",
        services: [...cobaltEnv.enabledServices].map(friendlyServiceName),
    },
    git: {
        branch: COBALT_BUILD.branch,
        commit: COBALT_BUILD.commit,
        remote: COBALT_BUILD.remote,
    },
});

async function readBody(request) {
    // stops large bodies before they're read into memory
    if (!(Number(request.headers.get("content-length")) <= maxBodyLength)) return;

    try {
        const body = JSON.parse(await request.text());
        if (body && typeof body === "object") return body;
    } catch {}
}

async function handleLink(request, env, origin) {
    if (!acceptRegex.test(request.headers.get("accept"))) {
        return fail("error.api.header.accept");
    }
    if (!acceptRegex.test(request.headers.get("content-type"))) {
        return fail("error.api.header.content_type");
    }

    if (!await isWithinRate(env.LINK_RATE, request)) {
        return fail("error.api.rate_exceeded", { status: 429, context: { limit: 60 } });
    }

    const authError = await checkAuth(request, env);
    if (authError) return fail(authError, { status: 401 });

    const body = await readBody(request);
    if (!body) return fail("error.api.invalid_body");
    if (!body.url) return fail("error.api.link.missing");

    const { success, data: params } = await normalizeRequest(body);
    if (!success) return fail("error.api.invalid_body");

    const parsed = extract(params.url);
    if (!parsed) return fail("error.api.link.invalid");
    if (parsed.error) return fail(`error.api.${parsed.error}`, { context: parsed.context });

    if (!await withinBudget(env, "LINKS")) {
        return fail("error.api.capacity", { status: 429 });
    }

    await loadCookies(env.COOKIES);

    const { status, body: result } = await withLinks(origin, env.LINK_SECRET, () => match({
        host: parsed.host,
        patternMatch: parsed.patternMatch,
        params,
        authType: "key",
    }));

    if (result.status === "tunnel" && !result.url) {
        // needs ffmpeg, which a Worker can't run. the closest of cobalt's
        // own messages, so that the web app can show it
        return fail("error.api.service.disabled");
    }

    if (/^error\.api\.fetch\.(fail|critical)/.test(result.error?.code)) {
        // cobalt hides the cause, but this at least shows which site broke
        console.error(new Error(`${parsed.host}: ${result.error.code}`));
    }

    return json(result, status);
}

async function handleTunnel(request, env, url) {
    const info = openLink(url.searchParams.get("d") ?? "", env.LINK_SECRET);
    if (!info) return new Response(null, { status: 404, headers: cors });

    // the web app checks if a link still works before using it
    if (url.searchParams.has("p")) return new Response(null, { headers: cors });

    if (!await isWithinRate(env.DOWNLOAD_RATE, request) || !await withinBudget(env, "DOWNLOADS")) {
        return new Response(null, { status: 429, headers: cors });
    }

    const response = await download(info, request.headers.get("range"));
    for (const [name, value] of Object.entries(cors)) {
        response.headers.set(name, value);
    }
    return response;
}

async function route(request, env) {
    const url = new URL(request.url);
    const { method } = request;

    if (method === "OPTIONS") {
        return new Response(null, {
            status: 204,
            headers: {
                ...cors,
                "Access-Control-Allow-Methods": "GET, POST",
                "Access-Control-Allow-Headers": "Accept, Authorization, Content-Type, Range",
                "Access-Control-Max-Age": "86400",
            }
        });
    }

    if (url.pathname === "/" && method === "GET") {
        // the site and the api share this address, as the web app has no
        // setting for a path. browsers ask for html when they open a page
        if (request.headers.get("accept")?.includes("text/html")) {
            const asset = await env.ASSETS.fetch(request);
            const page = new Response(asset.body, asset);
            page.headers.append("Vary", "Accept");
            return page;
        }

        const info = serverInfo(url.origin);
        info.headers.set("Vary", "Accept");
        return info;
    }

    // cobalt sessions need Turnstile, which login replaces here
    if (url.pathname === "/session" && method === "POST") {
        return fail("error.api.auth.not_configured");
    }

    if (url.pathname === "/" && method === "POST" || url.pathname === "/tunnel" && method === "GET") {
        if (!(env.LINK_SECRET?.length >= 32)) {
            throw new Error("the LINK_SECRET secret is missing or shorter than 32 characters");
        }

        return method === "POST"
            ? handleLink(request, env, url.origin)
            : handleTunnel(request, env, url);
    }

    return new Response(null, { status: method === "GET" ? 404 : 405 });
}

export default {
    async fetch(request, env) {
        try {
            return await route(request, env);
        } catch (error) {
            console.error(error);
            return fail("error.api.generic", { status: 500 });
        }
    }
};
