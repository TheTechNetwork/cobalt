import { test } from "node:test";
import assert from "node:assert/strict";

import snapchat, { findSpotlightURL } from "./snapchat.js";
import { extract } from "../url.js";
import { env } from "../../config.js";

env.apiURL = "http://x/";

const withPage = async (html, fn) => {
    const original = globalThis.fetch;
    globalThis.fetch = async () => ({ text: async () => html });
    try {
        return await fn();
    } finally {
        globalThis.fetch = original;
    }
};

const video = (id, url) => JSON.stringify({ rawSnapId: id, video: url ? { videoUrl: url } : {} });
const flight = (...chunks) => chunks
    .map(c => `<script>self.__next_f.push([1,${JSON.stringify(c)}])</script>`)
    .join("");

const cdn = name => `https://cf-st.sc-cdn.net/d/${name}.mp4?mo=a&uc=1`;

test("spotlight: picks the requested video, not a recommended one", () => {
    const html = flight("5:[" + video("other", cdn("other")) + ",", video("wanted", cdn("wanted")) + "," + video("last", cdn("last")) + "]");
    assert.equal(findSpotlightURL(html, "wanted"), cdn("wanted"));
});

test("spotlight: reads video data split over two chunks", () => {
    const data = video("wanted", cdn("wanted"));
    assert.equal(findSpotlightURL(flight(data.slice(0, 40), data.slice(40)), "wanted"), cdn("wanted"));
});

test("spotlight: page with only recommended videos has no result", () => {
    assert.equal(findSpotlightURL(flight(video("other", cdn("other"))), "wanted"), undefined);
});

test("spotlight: video without a url does not use its neighbor's", () => {
    const html = flight(video("wanted") + video("other", cdn("other")));
    assert.equal(findSpotlightURL(html, "wanted"), undefined);
});

test("spotlight: other hosts and malformed urls are rejected", () => {
    assert.equal(findSpotlightURL(flight(video("wanted", "https://example.com/a.mp4")), "wanted"), undefined);
    assert.equal(findSpotlightURL(flight(video("wanted", "not a url")), "wanted"), undefined);
});

const snap = (id, extra = {}) => ({
    snapId: { value: id },
    snapMediaType: 0,
    snapUrls: { mediaUrl: `https://cf-st.sc-cdn.net/d/${id}.jpg`, ...extra },
    timestampInSec: { value: "1700000000" },
});
const profile = pageProps =>
    `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps } })}</script></body></html>`;

test("profile: saved highlights come first", async () => {
    const html = profile({ curatedHighlights: [{ snapList: [snap("saved")] }], story: { snapList: [snap("live")] } });
    const r = await withPage(html, () => snapchat({ username: "a" }));
    assert.deepEqual(r.picker.map(p => p.url), ["https://cf-st.sc-cdn.net/d/saved.jpg"]);
});

test("profile: without highlights, uses the current public story", async () => {
    const html = profile({ curatedHighlights: [], story: { snapList: [snap("live"), snap("two")] } });
    const r = await withPage(html, () => snapchat({ username: "a" }));
    assert.equal(r.picker.length, 2);
});

test("profile: skips snaps and highlights that have no media", async () => {
    const empty = snap("empty", { mediaUrl: "" });
    const html = profile({ curatedHighlights: [{ snapList: [empty] }, { snapList: [empty, snap("full")] }] });
    const r = await withPage(html, () => snapchat({ username: "a" }));
    assert.deepEqual(r.picker.map(p => p.url), ["https://cf-st.sc-cdn.net/d/full.jpg"]);
});

test("profile: nothing public is an error", async () => {
    const r = await withPage(profile({ curatedHighlights: [] }), () => snapchat({ username: "a" }));
    assert.deepEqual(r, { error: "fetch.empty" });
});

test("profile: page without profile data is a different error", async () => {
    const r = await withPage("<html></html>", () => snapchat({ username: "a" }));
    assert.deepEqual(r, { error: "fetch.fail" });
});

test("links: snapchat's current profile and spotlight urls are supported", () => {
    assert.deepEqual(extract("https://www.snapchat.com/@some.user/spotlight/abc_DEF-1").patternMatch,
        { username: "some.user", spotlightId: "abc_DEF-1" });
    assert.deepEqual(extract("https://www.snapchat.com/@some.user").patternMatch, { username: "some.user" });
    assert.deepEqual(extract("https://www.snapchat.com/@some.user/storyid").patternMatch,
        { username: "some.user", storyId: "storyid" });
    assert.deepEqual(extract("https://t.snapchat.com/abcd1234").patternMatch, { shortLink: "abcd1234" });
});
