import { log } from "../logger.js";

// SearchUnify instance poll API (admin service, unauthenticated):
//   GET {instance}/pollApi -> { data: [{ serviceName, currentStatus, version }] }
// The "Admin Panel" entry carries the instance's release version.
export const POLL_API_PATH = "/pollApi";
// Service names that carry the release version. The admin route reports "Admin Panel";
// the aggregated /pollApi on a live instance reports "Admin".
export const RELEASE_SERVICE_NAMES = ["Admin Panel", "Admin"];

// Defaults mirror .env.example (SU_RELEASE_CACHE_TTL_MS, SU_RELEASE_CACHE_REDIS_TTL_MS).
const DEFAULT_TTL_MS = 5 * 60 * 1000;
const DEFAULT_REDIS_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 5000;
const REDIS_KEY_PREFIX = "su-mcp:release:";

const UNKNOWN_VERSION = "0.0.0";

/**
 * Pulls the release version out of a poll API body.
 * Returns { release, services } where release is null when no usable version is present.
 */
export const parsePollResponse = (body) => {
  const services = Array.isArray(body?.data) ? body.data : [];
  const admin = RELEASE_SERVICE_NAMES
    .map((name) => services.find((s) => s?.serviceName === name))
    .find((s) => s && s.version);
  const candidate = admin?.version;
  const release = typeof candidate === "string" && candidate && candidate !== UNKNOWN_VERSION
    ? candidate.trim()
    : null;
  return { release, services };
};

/** Process-local store. Used when REDIS_URL is not set. */
export const createMemoryStore = () => {
  const map = new Map();
  return {
    async get(key) { return map.get(key) ?? null; },
    async set(key, value) { map.set(key, value); },
  };
};

/**
 * Redis-backed store, shared across su-mcp instances. The ioredis client is created on first use
 * so that deployments without REDIS_URL never load it.
 */
const defaultRedisClient = async (redisUrl) => {
  const { default: Redis } = await import("ioredis");
  const redis = new Redis(redisUrl, {
    maxRetriesPerRequest: 1,
    retryStrategy(times) {
      if (times > 5) return null;
      return Math.min(times * 500, 3000);
    },
  });
  redis.on("error", (err) => log(`[Release] Redis error: ${err.message}`));
  return redis;
};

export const createRedisStore = (redisUrl, { createClient = defaultRedisClient } = {}) => {
  let clientPromise = null;
  const client = () => {
    if (!clientPromise) clientPromise = createClient(redisUrl);
    return clientPromise;
  };

  return {
    async get(key) {
      const raw = await (await client()).get(REDIS_KEY_PREFIX + key);
      return raw ? JSON.parse(raw) : null;
    },
    async set(key, value, keepMs) {
      await (await client()).set(REDIS_KEY_PREFIX + key, JSON.stringify(value), "PX", keepMs);
    },
  };
};

/**
 * Cache of poll API results, keyed by instance URL, held in the store.
 * - Fresh entries (younger than ttlMs) are served without a network call.
 * - Concurrent misses for the same instance share one in-flight request.
 * - If a refresh fails, the last good entry is served (stale) rather than dropped.
 * - If the store is unreachable, reads count as misses and search continues (fail open).
 * - If nothing is known and the poll fails, get() resolves to null (callers fail open).
 */
export const createReleaseCache = ({
  ttlMs = DEFAULT_TTL_MS,
  redisTtlMs = DEFAULT_REDIS_TTL_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  store = createMemoryStore(),
} = {}) => {
  const inFlight = new Map(); // key -> Promise

  const withTimeout = (promise) => {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("release store timed out")), timeoutMs);
      timer.unref?.();
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  };

  const readEntry = async (key) => {
    try {
      return await withTimeout(store.get(key));
    } catch (err) {
      log(`[Release] store read failed: ${err?.message ?? err}`);
      return null;
    }
  };

  const writeEntry = async (key, entry) => {
    try {
      await withTimeout(store.set(key, entry, redisTtlMs));
    } catch (err) {
      log(`[Release] store write failed: ${err?.message ?? err}`);
    }
  };

  const poll = async (key, previous) => {
    try {
      const res = await fetchImpl(`${key}${POLL_API_PATH}`, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`pollApi responded HTTP ${res.status}`);
      const entry = { ...parsePollResponse(await res.json()), fetchedAt: now() };
      await writeEntry(key, entry);
      return entry;
    } catch (err) {
      log(`[Release] poll failed for ${key}: ${err?.message ?? err}`);
      return previous ?? null;
    }
  };

  const get = async (instance) => {
    if (!instance) return null;
    const key = instance.replace(/\/+$/, "");
    const cached = await readEntry(key);
    if (cached && now() - cached.fetchedAt < ttlMs) return cached;

    if (!inFlight.has(key)) {
      const p = poll(key, cached).finally(() => inFlight.delete(key));
      inFlight.set(key, p);
    }
    return inFlight.get(key);
  };

  return { get };
};

const redisUrl = process.env.REDIS_URL;
if (redisUrl) log("[Release] Using Redis for release cache");

export const releaseCache = createReleaseCache({
  ttlMs: Number(process.env.SU_RELEASE_CACHE_TTL_MS) || DEFAULT_TTL_MS,
  redisTtlMs: Number(process.env.SU_RELEASE_CACHE_REDIS_TTL_MS) || DEFAULT_REDIS_TTL_MS,
  store: redisUrl ? createRedisStore(redisUrl) : createMemoryStore(),
});
