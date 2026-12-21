import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { createReleaseCache, parsePollResponse } from "../src/release/release-cache.js";

const pollBody = (version) => ({
  data: [
    { serviceName: "Admin Panel", currentStatus: "Operational", version },
    { serviceName: "Search API", currentStatus: "Operational", version: "9.9.9" },
  ],
});

const okFetch = (body, calls) => async (url) => {
  calls.push(url);
  return { ok: true, status: 200, json: async () => body };
};

describe("parsePollResponse", () => {
  it("takes the release from the Admin Panel entry", () => {
    assert.equal(parsePollResponse(pollBody("25.1.0")).release, "25.1.0");
  });

  it("reads the release from the 'Admin' entry of an aggregated /pollApi", () => {
    const body = { data: [{ serviceName: "Admin", currentStatus: "Operational", version: "26.11.00" }] };
    assert.equal(parsePollResponse(body).release, "26.11.00");
  });

  it("returns null release when Admin Panel is missing or reports 0.0.0", () => {
    assert.equal(parsePollResponse({ data: [] }).release, null);
    assert.equal(parsePollResponse(pollBody("0.0.0")).release, null);
    assert.equal(parsePollResponse(null).release, null);
  });
});

describe("createReleaseCache", () => {
  it("polls {instance}/pollApi and caches the result", async () => {
    const calls = [];
    let t = 1000;
    const cache = createReleaseCache({ ttlMs: 60_000, fetchImpl: okFetch(pollBody("25.1.0"), calls), now: () => t });

    const first = await cache.get("https://acme.searchunify.com/");
    assert.equal(first.release, "25.1.0");
    assert.deepEqual(calls, ["https://acme.searchunify.com/pollApi"]);

    t += 30_000;
    const second = await cache.get("https://acme.searchunify.com");
    assert.equal(second.release, "25.1.0");
    assert.equal(calls.length, 1, "fresh entry must not hit the network again");
  });

  it("refetches once the TTL has expired", async () => {
    const calls = [];
    let t = 0;
    const cache = createReleaseCache({ ttlMs: 1000, fetchImpl: okFetch(pollBody("25.1.0"), calls), now: () => t });
    await cache.get("https://a.example");
    t += 1001;
    await cache.get("https://a.example");
    assert.equal(calls.length, 2);
  });

  it("shares one in-flight request between concurrent callers", async () => {
    const calls = [];
    const cache = createReleaseCache({ fetchImpl: okFetch(pollBody("25.1.0"), calls) });
    await Promise.all([cache.get("https://a.example"), cache.get("https://a.example")]);
    assert.equal(calls.length, 1);
  });

  it("serves the stale entry when a refresh fails", async () => {
    let fail = false;
    let t = 0;
    const fetchImpl = async () => {
      if (fail) throw new Error("network down");
      return { ok: true, status: 200, json: async () => pollBody("25.1.0") };
    };
    const cache = createReleaseCache({ ttlMs: 1000, fetchImpl, now: () => t });
    await cache.get("https://a.example");
    fail = true;
    t += 5000;
    const stale = await cache.get("https://a.example");
    assert.equal(stale.release, "25.1.0");
  });

  it("resolves to null when the poll fails and nothing is cached", async () => {
    const cache = createReleaseCache({
      fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    });
    assert.equal(await cache.get("https://a.example"), null);
  });

  it("keeps the entry in the store for redisTtlMs (default one day)", async () => {
    const writes = [];
    const store = {
      async get() { return null; },
      async set(key, value, keepMs) { writes.push({ key, keepMs }); },
    };
    const cache = createReleaseCache({ fetchImpl: okFetch(pollBody("25.1.0"), []), store });
    await cache.get("https://a.example");
    assert.deepEqual(writes, [{ key: "https://a.example", keepMs: 24 * 60 * 60 * 1000 }]);
  });

  it("fails open when the store read throws", async () => {
    const store = {
      async get() { throw new Error("redis down"); },
      async set() {},
    };
    const cache = createReleaseCache({ fetchImpl: okFetch(pollBody("25.1.0"), []), store });
    assert.equal((await cache.get("https://a.example")).release, "25.1.0");
  });

  it("resolves to null without an instance", async () => {
    const cache = createReleaseCache({ fetchImpl: okFetch(pollBody("1.0.0"), []) });
    assert.equal(await cache.get(undefined), null);
  });
});
