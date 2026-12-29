import { getGlobalDispatcher, interceptors, request as undiciRequest } from "undici";

// undici only follows redirects through an interceptor,
// so the dispatcher has to be extended for the requests that need it
export const request = (url, { maxRedirections, ...options } = {}) => {
    if (maxRedirections) {
        const dispatcher = options.dispatcher ?? getGlobalDispatcher();
        options.dispatcher = dispatcher.compose(
            interceptors.redirect({ maxRedirections })
        );
    }

    return undiciRequest(url, options);
}
