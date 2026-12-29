// Bundles cobalt's API for the Workers runtime without touching its source.
// The few modules that can't run there are swapped for the files in src/.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const path = (p) => fileURLToPath(new URL(p, import.meta.url));
const git = (...args) => {
    try {
        return execFileSync("git", args, { cwd: path("."), stdio: "pipe" }).toString().trim();
    } catch {
        return "unknown";
    }
};

// file in cobalt -> file used instead
const files = new Map([
    [path("../api/src/stream/manage.js"), path("src/links.js")],
    [path("../api/src/misc/request.js"), path("src/shims/undici.js")],
]);

// package -> file used instead
const packages = new Map([
    ["undici", path("src/shims/undici.js")],
    ["node:cluster", path("src/shims/cluster.js")],
    ["isolated-vm", path("src/shims/unavailable.js")],
    ["freebind", path("src/shims/unavailable.js")],
    ["@imput/version-info", path("src/shims/version-info.js")],
]);

for (const file of files.keys()) {
    // fails loudly when an upstream update moves a file this relies on
    if (!existsSync(file)) throw new Error(`${file} is gone, update build.mjs`);
}

const swapModules = {
    name: "swap-modules",
    setup({ onResolve, resolve }) {
        onResolve({ filter: /.*/ }, async (args) => {
            if (args.pluginData === "resolved") return;

            const swapped = packages.get(args.path);
            if (swapped) return { path: swapped };

            if (builtinModules.includes(args.path)) {
                return { path: `node:${args.path}`, external: true };
            }

            if (args.path.startsWith(".")) {
                const { importer, resolveDir, kind } = args;
                const found = await resolve(args.path, {
                    importer, resolveDir, kind, pluginData: "resolved"
                });
                // esbuild has to resolve the rest itself: it only follows a
                // package's module type for files that no plugin touched
                if (files.has(found.path)) return { path: files.get(found.path) };
            }
        });
    }
};

await build({
    entryPoints: [path("src/index.js")],
    outfile: path("dist/index.js"),
    bundle: true,
    format: "esm",
    target: "es2024",
    sourcemap: true,
    conditions: ["workerd", "worker"],
    // not "browser", as some of those builds expect a page to run in
    mainFields: ["module", "main"],
    // src/ shares cobalt's own copies of the packages it uses
    nodePaths: [path("../api/node_modules")],
    external: ["node:*", "cloudflare:*"],
    plugins: [swapModules],
    define: {
        COBALT_BUILD: JSON.stringify({
            version: JSON.parse(readFileSync(path("../api/package.json"), "utf8")).version,
            commit: process.env.WORKERS_CI_COMMIT_SHA || git("rev-parse", "HEAD"),
            branch: process.env.WORKERS_CI_BRANCH || git("branch", "--show-current"),
            remote: git("remote", "get-url", "origin")
                .replace(/^(https?:\/\/[^/]+\/|git@[^:]+:)/, "")
                .replace(/\.git$/, ""),
        }),
    },
    logLevel: "warning",
});
