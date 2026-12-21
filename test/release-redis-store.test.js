import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { createRedisStore, createReleaseCache } from "../src/release/release-cache.js";

/** Fake ioredis client: records calls and keeps values in a Map. */
const fakeClient = () => {
  const data = new Map();
  const calls = [];
  return {
    calls,
    data,
    async get(key) { calls.push(["get", key]); return data.get(key) ?? null; },
    async set(key, value, ...args) { calls.push(["set", key, value, ...args]); data.set(key, value); return "OK"; },
  };
};

const pollBody = (version) => ({ data: [{ serviceName: "Admin Panel", currentStatus: "Operational", version }] });

describe("createRedisStore", () => {
  it("writes JSON under the su-mcp:release: prefix with a PX expiry", async () => {
    const redis = fakeClient();
    const store = createRedisStore("redis://x", { createClient: async () => redis });
    await store.set("https://a.example", { release: "25.1.0", fetchedAt: 1 }, 86_400_000);
    assert.deepEqual(redis.calls, [[
      "set",
      "su-mcp:release:https://a.example",
      JSON.stringify({ release: "25.1.0", fetchedAt: 1 }),
      "PX",
      86_400_000,
    ]]);
  });

  it("reads back the parsed entry, and null when missing", async () => {
    const redis = fakeClient();
    const store = createRedisStore("redis://x", { createClient: async () => redis });
    await store.set("k", { release: "1.0.0" }, 1000);
    assert.deepEqual(await store.get("k"), { release: "1.0.0" });
    assert.equal(await store.get("missing"), null);
  });

  it("creates the client once and reuses it", async () => {
    let created = 0;
    const redis = fakeClient();
    const store = createRedisStore("redis://x", { createClient: async () => { created++; return redis; } });
    await Promise.all([store.get("a"), store.set("b", {}, 1), store.get("c")]);
    assert.equal(created, 1);
  });

  it("passes the redis url to the client factory", async () => {
    let seen;
    createRedisStore("redis://cache:6379", { createClient: async (url) => { seen = url; return fakeClient(); } }).get("a");
    await new Promise((r) => setImmediate(r));
    assert.equal(seen, "redis://cache:6379");
  });
});

describe("release cache backed by Redis", () => {
  it("shares a poll result across cache instances (multi-instance)", async () => {
    const redis = fakeClient();
    const store = createRedisStore("redis://x", { createClient: async () => redis });
    const calls = [];
    const fetchImpl = async (url) => { calls.push(url); return { ok: true, status: 200, json: async () => pollBody("25.1.0") }; };

    const a = createReleaseCache({ store, fetchImpl });
    const b = createReleaseCache({ store, fetchImpl });
    assert.equal((await a.get("https://acme.example")).release, "25.1.0");
    assert.equal((await b.get("https://acme.example")).release, "25.1.0");
    assert.equal(calls.length, 1, "second instance must read Redis, not poll again");
  });

  it("falls back to polling when Redis is unreachable and does not throw", async () => {
    const store = createRedisStore("redis://x", {
      createClient: async () => ({
        async get() { throw new Error("connect ECONNREFUSED"); },
        async set() { throw new Error("connect ECONNREFUSED"); },
      }),
    });
    const calls = [];
    const fetchImpl = async (url) => { calls.push(url); return { ok: true, status: 200, json: async () => pollBody("25.1.0") }; };
    const cache = createReleaseCache({ store, fetchImpl });
    assert.equal((await cache.get("https://acme.example")).release, "25.1.0");
    assert.equal(calls.length, 1);
  });
});
