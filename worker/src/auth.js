import { createHash, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const digest = (value) => createHash("sha256").update(value).digest();

let keySet;

// people who signed in through Cloudflare Access. ctx.access would be
// simpler, but it isn't there for Workers that also serve static assets
async function hasAccessLogin(request, { TEAM_DOMAIN, POLICY_AUD }) {
    const token = request.headers.get("cf-access-jwt-assertion");
    if (!token || !TEAM_DOMAIN || !POLICY_AUD) return false;

    keySet ??= createRemoteJWKSet(new URL("/cdn-cgi/access/certs", TEAM_DOMAIN));

    try {
        await jwtVerify(token, keySet, {
            issuer: new URL(TEAM_DOMAIN).origin,
            audience: POLICY_AUD,
            algorithms: ["RS256"],
        });
        return true;
    } catch (error) {
        console.warn(`refused an Access login: ${error.code ?? error.message}`);
        return false;
    }
}

function hasValidKey(key, { API_KEYS = "" }) {
    const hash = digest(key.toLowerCase());
    return API_KEYS.split(/[\s,]+/)
        .filter(k => uuid.test(k))
        .some(k => timingSafeEqual(digest(k.toLowerCase()), hash));
}

// Nobody gets in until a key or Access is set up.
// Returns undefined when allowed, or one of cobalt's error codes.
export async function checkAuth(request, env) {
    const [type, key] = (request.headers.get("authorization") ?? "").split(" ");

    if (type.toLowerCase() === "api-key" && key) {
        return hasValidKey(key, env) ? undefined : "error.api.auth.key.not_found";
    }

    if (await hasAccessLogin(request, env)) return;
    return "error.api.auth.key.missing";
}
