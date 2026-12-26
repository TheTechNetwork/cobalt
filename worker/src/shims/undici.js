// cobalt uses undici for its proxy and dispatcher options, which Workers
// don't have. The platform's own fetch covers everything else.
export const { Request, Response, Headers, FormData } = globalThis;

export const fetch = (input, { dispatcher, ...init } = {}) => globalThis.fetch(input, init);

// only used on Workers to read the status and headers of redirects
export async function request(url, { dispatcher, maxRedirections, ...init } = {}) {
    const response = await globalThis.fetch(url, {
        ...init,
        redirect: maxRedirections ? "follow" : "manual"
    });
    await response.body?.cancel();

    return {
        statusCode: response.status,
        headers: Object.fromEntries(response.headers),
        body: null
    };
}

export class Agent {}
export class EnvHttpProxyAgent {}
export const setGlobalDispatcher = () => {};
