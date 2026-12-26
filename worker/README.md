# cobalt on Cloudflare Workers
cobalt's api and web app in one Worker, with a login, at one address. it uses the code
in [`api`](/api) and [`web`](/web) as it is, so updates from upstream carry over.

## how it works
- **link reading** is cobalt's own api code. `build.mjs` bundles it and swaps the few modules
  that can't run on Workers for the files in `src/`. the build stops if one of them has moved.
- **downloads** are streamed through the Worker. nothing is stored: a download link carries its
  own details, encrypted, and works for 90 seconds.
- **joining video and audio, and converting** happens in the browser, with cobalt's local processing.
- **the web app** is built without changes and served from the same address.

### what doesn't work
a Worker can't run ffmpeg. videos that the source only offers in small pieces (HLS) need it before
the browser gets them, so these answer with an error for now: bluesky, dailymotion, rutube, and
some from vimeo and soundcloud. youtube with the "hls" setting on is the same.

some sites may also refuse Cloudflare's addresses, which only shows once it's deployed.

## setup
1. in the Cloudflare dashboard, go to **Workers & Pages**, create a Worker from this repository, and set:

   | setting | value |
   | :-- | :-- |
   | name | `cobalt` |
   | root directory | `worker` |
   | build command | `pnpm run build` |
   | deploy command | `npx wrangler deploy` |
   | build watch paths | `worker/*`, `api/*`, `web/*`, `packages/*`, `pnpm-lock.yaml` |
   | build variable `WEB_DEFAULT_API` | the Worker's address, like `https://cobalt.<account>.workers.dev/` |

   turn off builds for other branches. if the address changes later, change `WEB_DEFAULT_API` too
   and build again, because it becomes part of the web app.

2. in the Worker's settings, add a **secret** called `LINK_SECRET` with at least 32 random characters
   (`openssl rand -hex 32`). it encrypts the download links.

3. choose who gets in. until one of these is set, nobody does:
   - **Cloudflare Access**: turn it on under the Worker's **Settings → Domains & Routes**, then add the variables `TEAM_DOMAIN`
     (`https://<team>.cloudflareaccess.com`) and `POLICY_AUD` (the application's audience tag).
     put them in `vars` in `wrangler.jsonc`, as a deploy removes variables that only exist in the dashboard.
   - **api keys**: add a secret called `API_KEYS` with one or more UUIDs, separated by commas. enter one in
     the web app under settings → instances → access key, or send it as `Authorization: Api-Key <uuid>`.

4. optional: a secret called `COOKIES` with the contents of a [cookies.json](/docs/examples/cookies.example.json),
   for sites that only answer when signed in.

## limits
the $5 Workers plan includes 30 million ms of cpu time a month, shared by all Workers of the account.
this one can use at most 4.65 million of them, even if every request got stuck. check that the others
leave that much before raising the limits:

- 50 links and 100 downloads a day (`LINKS_PER_DAY` and `DOWNLOADS_PER_DAY`), counted in a Durable Object.
  if the counting fails, the Worker refuses the work. a video with separate audio is two downloads.
- 1 second of cpu time per request. waiting and streaming don't count, so long downloads are fine.
- 20 links and 60 downloads a minute per ip address.
- only errors are logged, and 5% of requests are traced.

a request that is refused still counts as a request (10 million a month are included). with Access in front,
strangers don't reach the Worker at all.

## development
```sh
pnpm install
WEB_DEFAULT_API=http://localhost:8787/ pnpm build
printf 'LINK_SECRET=%s\nAPI_KEYS=%s\n' "$(openssl rand -hex 32)" "$(uuidgen)" > .dev.vars
pnpm dev
```

`pnpm test` runs the built Worker in the local Workers runtime against made-up sites. it needs the build
from above and no internet.
