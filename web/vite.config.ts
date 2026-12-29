import "dotenv/config";
import mime from "mime";
import adapter from "@sveltejs/adapter-static";
import basicSSL from "@vitejs/plugin-basic-ssl";

import { glob } from "glob";
import { mdsvex } from "mdsvex";
import { sveltekit } from "@sveltejs/kit/vite";
import { createSitemap } from "svelte-sitemap";
import { sveltePreprocess } from "svelte-preprocess";
import { defineConfig, searchForWorkspaceRoot, type PluginOption } from "vite";

import { join, basename } from "node:path";
import { createReadStream } from "node:fs";
import { cp, readdir, mkdir } from "node:fs/promises";

const exposeLibAV: PluginOption = (() => {
    const IMPUT_MODULE_DIR = join(import.meta.dirname, 'node_modules/@imput');
    return {
        name: "vite-libav.js",
        configureServer(server) {
            server.middlewares.use(async (req, res, next) => {
                if (!req.url?.startsWith('/_libav/')) return next();

                const filename = basename(req.url).split('?')[0];
                if (!filename) return next();

                const [file] = await glob(join(IMPUT_MODULE_DIR, '/**/dist/', filename));
                if (!file) return next();

                const fileType = mime.getType(filename);
                if (!fileType) return next();

                res.setHeader('Content-Type', fileType);
                return createReadStream(file).pipe(res);
            });
        },
        generateBundle: async (options) => {
            if (!options.dir) {
                return;
            }

            const assets = join(options.dir, '_libav');
            await mkdir(assets, { recursive: true });

            const modules = await readdir(IMPUT_MODULE_DIR).then(
                modules => modules.filter(m => m.startsWith('libav.js'))
            );

            for (const module of modules) {
                const distFolder = join(IMPUT_MODULE_DIR, module, 'dist/');
                await cp(distFolder, assets, { recursive: true });
            }
        }
    }
})();

const enableCOEP: PluginOption = {
    name: "isolation",
    configureServer(server) {
        server.middlewares.use((_req, res, next) => {
            res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
            res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
            next();
        })
    }
};

const generateSitemap: PluginOption = {
    name: "generate-sitemap",
    async writeBundle(bundle) {
        if (!process.env.WEB_HOST || !bundle.dir?.endsWith('server')) {
            return;
        }

        await createSitemap({
            domain: `https://${process.env.WEB_HOST}`,
            changeFreq: 'monthly',
            outDir: '.svelte-kit/output/prerendered/pages',
            resetTime: true,
            attribution: false
        });
    }
}

const checkDefaultApiEnv = (): PluginOption => ({
    name: "check-default-api",
    config() {
        if (!process.env.WEB_DEFAULT_API) {
            throw new Error(
                "WEB_DEFAULT_API env variable is required, but missing."
            );
        }
    },
});

// sveltekit's types only know about hosts with a dot in them
const anyHost = "*" as "*.*";
const plausibleHost = process.env.WEB_PLAUSIBLE_HOST as `${string}.${string}` | undefined;

export default defineConfig({
    plugins: [
        checkDefaultApiEnv(),
        basicSSL(),
        sveltekit({
            // Consult https://kit.svelte.dev/docs/integrations#preprocessors
            // for more information about preprocessors
            extensions: [".svelte", ".md"],
            preprocess: [
                {
                    name: "strip-announcer",
                    markup: ({ content: code }) => {
                        code = code.replace(
                            /<div\s+id="svelte-announcer"\s[\s\S]*?<\/div>/,
                            '{null}'
                        );

                        return { code }
                    }
                },
                sveltePreprocess(),
                mdsvex({
                    extensions: ['.md'],
                    layout: {
                        about: join(
                            import.meta.dirname,
                            '/src/components/misc/AboutPageWrapper.svelte'
                        ),
                        changelogs: join(
                            import.meta.dirname,
                            '/src/components/changelog/ChangelogEntryWrapper.svelte'
                        )
                    }
                })
            ],
            adapter: adapter({
                // default options are shown. On some platforms
                // these options are set automatically — see below
                pages: 'build',
                assets: 'build',
                fallback: '404.html',
                precompress: false,
                strict: true
            }),
            csp: {
                mode: "hash",
                directives: {
                    "connect-src": [anyHost],
                    "default-src": ["none"],

                    "font-src": ["self"],
                    "style-src": ["self", "unsafe-inline"],
                    "img-src": [anyHost, "data:"],
                    "manifest-src": ["self"],
                    "worker-src": ["self"],

                    "object-src": ["none"],
                    "frame-src": [
                        "self",
                        "challenges.cloudflare.com"
                    ],

                    "script-src": [
                        "self",
                        "wasm-unsafe-eval",
                        "challenges.cloudflare.com",

                        ...(plausibleHost ? [plausibleHost] : []),

                        // hash of the theme preloader in app.html
                        "sha256-g67gIjM3G8yMbjbxyc3QUoVsKhdxgcQzCmSKXiZZo6s=",
                    ],

                    "script-src-attr": [
                        "unsafe-hashes",
                        // hash of inline img event call
                        // see: https://github.com/sveltejs/svelte/issues/14014
                        "sha256-7dQwUgLau1NFCCGjfn9FsYptB6ZtWxJin6VohGIu20I="
                    ],

                    "frame-ancestors": ["none"]
                }
            },
            version: {
                pollInterval: 60000
            },
            paths: {
                relative: false
            },
            alias: {
                $lib: 'src/lib',
                $components: 'src/components',
                $i18n: 'i18n',
            }
        }),
        enableCOEP,
        exposeLibAV,
        generateSitemap
    ],
    build: {
        sourcemap: true,
        // csp doesn't allow fonts from data: urls
        assetsInlineLimit: (path) => /\.woff2?$/.test(path) ? false : undefined,
        rollupOptions: {
            output: {
                manualChunks: (id) => {
                    if (id.includes('/web/i18n') && id.endsWith('.json')) {
                        const lang = id.split('/web/i18n/')?.[1].split('/')?.[0];
                        if (lang) {
                            return `i18n_${lang}`;
                        }
                    }
                }
            }
        }
    },
    server: {
        headers: {
            "Cross-Origin-Opener-Policy": "same-origin",
            "Cross-Origin-Embedder-Policy": "require-corp"
        },
        fs: {
            allow: [
                searchForWorkspaceRoot(process.cwd())
            ]
        },
        proxy: {}
    },
    optimizeDeps: {
        exclude: ["@imput/libav.js-remux-cli"]
    },
});
