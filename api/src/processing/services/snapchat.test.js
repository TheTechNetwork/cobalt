import { test } from "node:test";
import assert from "node:assert/strict";

import snapchat, { findSpotlightURL } from "./snapchat.js";
import { extract } from "../url.js";
import { env } from "../../config.js";

env.apiURL = "http://x/";

const withPage = async (html, fn) => {
    const original = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, text: async () => html });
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

const snap = (id, extra = {}) => ({ kind: "video", id, src: `https://cf-st.sc-cdn.net/d/${id}.1322?mo=a%3D&uc=94`, ...extra });
const story = (title, ...items) => JSON.stringify({ sequence: { items, endedPolicy: "advance", startIndex: 0 }, title });
const src = id => snap(id).src;

test("profile: lists the snaps of the first story", async () => {
    const html = flight("5:[" + story('a "[title', snap("one"), snap("two")) + ",", story("b", snap("three")) + "]");
    const r = await withPage(html, () => snapchat({ username: "a" }));
    assert.deepEqual(r.picker.map(p => [p.type, p.url]), [["video", src("one")], ["video", src("two")]]);
});

test("profile: photos and videos keep their type", async () => {
    const html = flight(story("a", snap("one", { kind: "image" }), snap("two", { posterSrc: src("poster") })));
    const r = await withPage(html, () => snapchat({ username: "a" }));
    assert.deepEqual(r.picker.map(p => p.type), ["photo", "video"]);
});

test("profile: skips snaps and stories that have no usable media", async () => {
    const html = flight(
        story("a", snap("x", { src: "" })),
        story("b", snap("y", { src: "https://example.com/a.mp4" }), "$22:1:props", snap("full"))
    );
    const r = await withPage(html, () => snapchat({ username: "a" }));
    assert.deepEqual(r.picker.map(p => p.url), [src("full")]);
});

test("story: returns the one snap that was asked for", async () => {
    const html = flight(story("a", snap("one"), snap("two")));
    const r = await withPage(html, () => snapchat({ username: "a", storyId: "two" }));
    assert.equal(r.urls, src("two"));
});

test("profile: nothing public is an error", async () => {
    const r = await withPage(flight("5:[]"), () => snapchat({ username: "a" }));
    assert.deepEqual(r, { error: "fetch.empty" });
});

test("links: snapchat's current profile and spotlight urls are supported", () => {
    assert.deepEqual(extract("https://www.snapchat.com/@some.user/spotlight/abc_DEF-1").patternMatch,
        { username: "some.user", spotlightId: "abc_DEF-1" });
    assert.deepEqual(extract("https://www.snapchat.com/@some.user").patternMatch, { username: "some.user" });
    assert.deepEqual(extract("https://www.snapchat.com/@some.user/storyid").patternMatch,
        { username: "some.user", storyId: "storyid" });
    assert.deepEqual(extract("https://www.snapchat.com/@some.user/highlight/ddf0-1").patternMatch,
        { username: "some.user", highlightId: "ddf0-1" });
    assert.deepEqual(extract("https://t.snapchat.com/abcd1234").patternMatch, { shortLink: "abcd1234" });
});
