import { strict as assert } from "node:assert";
import { describe, it, after } from "node:test";
import express from "express";
import { apiClientKey, createApiKeyRateLimits } from "../src/rate-limits.js";

const headers = (key) => ({
  "searchunify-instance": "https://acme.searchunify.com",
  "searchunify-uid": "uid1",
  "searchunify-auth-type": "apiKey",
  "searchunify-api-key": key,
});

const servers = [];
after(() => servers.forEach((s) => s.close()));

async function start(env) {
  const app = express();
  app.all("/mcp-api", ...createApiKeyRateLimits(env), (req, res) => res.json({ ok: true }));
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  servers.push(server);
  return async (h = {}) => (await fetch(`http://127.0.0.1:${server.address().port}/mcp-api`, { method: "POST", headers: h })).status;
}

describe("/mcp-api rate limits", () => {
  it("gives each search client behind one IP its own allowance", async () => {
    const post = await start({ MCP_API_RATE_LIMIT_PER_CLIENT: "2" });
    assert.deepEqual([await post(headers("a")), await post(headers("a")), await post(headers("a"))], [200, 200, 429]);
    assert.equal(await post(headers("b")), 200);
  });

  it("caps one IP that rotates credentials", async () => {
    const post = await start({ MCP_API_RATE_LIMIT_PER_IP: "3" });
    const got = [];
    for (const k of ["a", "b", "c", "d"]) got.push(await post(headers(k)));
    assert.deepEqual(got, [200, 200, 200, 429]);
  });

  it("allows 200 searches (600 requests) from one client by default", async () => {
    const post = await start({});
    const got = await Promise.all(Array.from({ length: 600 }, () => post(headers("a"))));
    assert.equal(got.filter((s) => s !== 200).length, 0);
  });

  it("falls back to the IP without credentials and never exposes the key", () => {
    assert.match(apiClientKey({ headers: {}, ip: "10.0.0.1" }), /^ip:/);
    assert.ok(!apiClientKey({ headers: headers("sekret"), ip: "10.0.0.1" }).includes("sekret"));
  });
});
