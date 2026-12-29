import { defineEnvVars } from "@sveltejs/kit/env";

// all of these are baked into the build and visible to everyone
const publicVar = (description: string) => ({
    public: true,
    static: true,
    schema: (value: string | undefined) => value,
    description,
} as const);

export const variables = defineEnvVars({
    WEB_HOST: publicVar("domain on which the frontend is hosted"),
    WEB_PLAUSIBLE_HOST: publicVar("domain of the plausible analytics backend"),
    WEB_DEFAULT_API: publicVar("url of the default processing instance"),
    WEB_ENABLE_WEBCODECS: publicVar("enables webcodecs features"),
    WEB_ENABLE_DEPRECATED_YOUTUBE_HLS: publicVar("shows the deprecated youtube hls option"),
});
