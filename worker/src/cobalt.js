// the parts of cobalt's API that the Worker uses
import "./setup.js";

import * as Cookies from "../../api/src/processing/cookie/manager.js";

export { env } from "../../api/src/config.js";
export { extract } from "../../api/src/processing/url.js";
export { default as match } from "../../api/src/processing/match.js";
export { friendlyServiceName } from "../../api/src/processing/service-alias.js";
export { createResponse, normalizeRequest, getIP } from "../../api/src/processing/request.js";

let loading;

// COOKIES holds the same json as cobalt's cookies.json. Cookies that a site
// refreshes are only kept in memory, so they start over from this value.
export const loadCookies = (json) => loading ??= handOver(json);

async function handOver(json) {
    if (!json) return;

    let cookies;
    try {
        cookies = JSON.parse(json);
        if (!Object.values(cookies).every(list => list.every(c => typeof c === "string"))) {
            throw new Error("expected lists of strings");
        }
    } catch {
        // without the parser's message, as that quotes from the secret
        console.error(new Error("the COOKIES secret is not valid, ignoring it"));
        return;
    }

    // the same message that a cluster worker gets from its primary
    const loaded = Cookies.loadFromFile();
    process.emit("message", { cookies });
    await loaded;
}
