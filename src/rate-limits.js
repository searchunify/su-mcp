import crypto from "node:crypto";
import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import { log } from "./logger.js";

const WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_CLIENT_MAX = 1000;
const DEFAULT_IP_MAX = 5000;

function positiveInt(value, fallback) {
  const parsed = parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Who a /mcp-api request counts against: the calling search client, not its IP. A tenant's connectors
 * server sends every end user's searches from one IP, so an IP key makes them all share one allowance.
 * The credentials are hashed; they never reach the store or the logs. Falls back to the IP when the
 * credential headers are missing.
 */
export function apiClientKey(req) {
  const h = req.headers || {};
  const secret = h["searchunify-api-key"] || h["searchunify-oauth-client-id"];
  if (!h["searchunify-instance"] || !secret) return `ip:${ipKeyGenerator(req.ip ?? "")}`;
  const identity = JSON.stringify([h["searchunify-instance"], h["searchunify-uid"] ?? "", secret]);
  return `client:${crypto.createHash("sha256").update(identity).digest("hex")}`;
}

function limiter(name, max, keyGenerator) {
  return rateLimit({
    windowMs: WINDOW_MS,
    max,
    keyGenerator,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many requests, please try again later" },
    handler: (req, res, next, options) => {
      log(`[RateLimit] ${name} — ${req.method} ${req.path} from ${req.ip}`);
      res.status(options.statusCode).json(options.message);
    },
  });
}

/**
 * Limits for /mcp-api, in order: a high ceiling per IP, because the credentials are not verified yet and a
 * caller could rotate fake ones, then the allowance per search client. One search is about three requests
 * (initialize, initialized, tools/call).
 */
export function createApiKeyRateLimits(env = process.env) {
  return [
    limiter("mcp-api ip", positiveInt(env.MCP_API_RATE_LIMIT_PER_IP, DEFAULT_IP_MAX), (req) => ipKeyGenerator(req.ip ?? "")),
    limiter("mcp-api client", positiveInt(env.MCP_API_RATE_LIMIT_PER_CLIENT, DEFAULT_CLIENT_MAX), apiClientKey),
  ];
}
