import { log } from "../logger.js";
import { jsonTextResult } from "../utils.js";

/**
 * Ids the model has to copy - an agent uid from the page context, a search-client uid, a session
 * id from an earlier report - sometimes arrive corrupted: a duplicated group in a uuid
 * ("…-8458-6767-6767d641be31"), missing dashes, or the agent's *name* where its uid was wanted.
 * Seen live on feature7 (Dec-2026): the analytics DB rejected the mangled uuid and the assistant
 * asked the admin to "confirm the agent UID", which an admin cannot know.
 *
 * This module checks such ids before a report runs and, where a discovery list exists, repairs
 * them: an exact id (ignoring case and dashes) or an exact name is taken as is; a near-miss id
 * (a handful of edits away from exactly one entry) is corrected; anything else comes back as an
 * `invalid_<field>` error that carries the list to pick from, so the model can fix its next call
 * without involving the end user.
 */

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value) => typeof value === "string" && UUID_RE.test(value.trim());

/** "a,b" | ["a", "b"] | "a" → ["a", "b"]: trimmed, empties dropped, non-strings dropped. */
export const toIdList = (value) => {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];

  return raw.map((v) => (typeof v === "string" ? v.trim() : v)).filter((v) => typeof v === "string" && v !== "");
};

/** Comparison form of an id: lower case, no dashes/underscores/spaces. */
const canon = (value) => String(value ?? "").toLowerCase().replace(/[-_\s]/g, "");

/** Classic edit distance; ids are ≤ 40 characters and lists are short, so the plain O(n·m) table is fine. */
export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }

  return prev[b.length];
}

/** A near-miss must be within this many edits of exactly one entry. A duplicated uuid group is 4 edits. */
export const MAX_NEAR_DISTANCE = 6;

/** How many entries an invalid_<field> error lists; enough for any tenant's agents or search clients. */
const CHOICES_LIMIT = 50;

/**
 * The entry a model-supplied id was meant to be, or null.
 * Order: exact id (ignoring case and dashes) → exact name (case-insensitive, must be unique) →
 * nearest id by edit distance over the dash-stripped form (≤ maxDistance and a clear winner).
 */
export function matchEntry(entries, given, { idKey = "id", nameKey = "name", maxDistance = MAX_NEAR_DISTANCE } = {}) {
  const wanted = canon(given);
  if (!wanted || !Array.isArray(entries)) return null;

  const exact = entries.find((e) => canon(e?.[idKey]) === wanted);
  if (exact) return { entry: exact, matchedBy: "id" };

  const name = String(given).trim().toLowerCase();
  const byName = entries.filter((e) => String(e?.[nameKey] ?? "").trim().toLowerCase() === name);
  if (byName.length === 1) return { entry: byName[0], matchedBy: "name" };

  let best = null;
  let second = null;
  for (const entry of entries) {
    const id = canon(entry?.[idKey]);
    if (!id) continue;
    const distance = levenshtein(wanted, id);
    if (!best || distance < best.distance) {
      second = best;
      best = { entry, distance };
    } else if (!second || distance < second.distance) {
      second = { entry, distance };
    }
  }
  if (best && best.distance <= maxDistance && (!second || second.distance > best.distance)) {
    return { entry: best.entry, matchedBy: "nearest-id", distance: best.distance };
  }

  return null;
}

/**
 * The list inside an SDK discovery response: `data` itself when it is an array, else `data[key]`,
 * `data.data` or `data.data[key]` - the shapes the analytics and SU APIs use. Null on failure.
 */
export const listFrom = (response, key) => {
  if (!response || response.status === false) return null;
  const data = response.data;
  if (Array.isArray(data)) return data;
  if (data && typeof data === "object") {
    if (Array.isArray(data[key])) return data[key];
    if (Array.isArray(data.data)) return data.data;
    if (data.data && Array.isArray(data.data[key])) return data.data[key];
  }

  return null;
};

/**
 * Checks a list of ids against a discovery list, repairing what it safely can.
 *
 * `isWellFormed`, when given, is the cheap pre-check (e.g. isUuid): values that pass it skip the
 * list entirely, so a correct uuid costs no extra call. Without it every value is verified
 * against the list. The list is fetched at most once, and only when something needs it.
 *
 * @returns {{ ids: string[], resolved: Array<{given, id, name, matchedBy}>, invalid: string[],
 *            unverified: string[], entries: Array|null }}
 *   ids        - the list to send, repairs applied, de-duplicated
 *   resolved   - what was changed and why (empty when nothing was)
 *   invalid    - values no entry matches (the list was available)
 *   unverified - values that could not be checked because the list could not be fetched
 */
export async function resolveIds({ values, fetchEntries, idKey = "id", nameKey = "name", isWellFormed = null }) {
  const list = toIdList(values);
  const pending = isWellFormed ? list.filter((v) => !isWellFormed(v)) : list;
  if (!pending.length) return { ids: list, resolved: [], invalid: [], unverified: [], entries: null };

  let entries = null;
  try {
    entries = await fetchEntries();
  } catch (e) {
    log(`[AgenticAnalytics] discovery list unavailable while checking ${idKey}: ${e?.message ?? String(e)}`);
  }
  if (!Array.isArray(entries)) return { ids: list, resolved: [], invalid: [], unverified: pending, entries: null };

  const resolved = [];
  const invalid = [];
  const ids = list.map((given) => {
    if (isWellFormed && isWellFormed(given)) return given;
    const match = matchEntry(entries, given, { idKey, nameKey });
    if (!match) {
      invalid.push(given);

      return given;
    }
    const id = String(match.entry[idKey]);
    if (id !== given) resolved.push({ given, id, name: match.entry[nameKey] ?? null, matchedBy: match.matchedBy });

    return id;
  });

  return { ids: [...new Set(ids)], resolved, invalid, unverified: [], entries };
}

/**
 * The error the model gets when an id cannot be repaired: which values were wrong, why, and
 * (when the list could be fetched) the entries to pick from.
 */
export function invalidIdResult({ reportType, field, invalid, hint, entries = null, idKey = "id", nameKey = "name" }) {
  const payload = { error: `invalid_${field}`, reportType, field, invalid, hint };
  if (Array.isArray(entries)) {
    payload.choices = entries
      .slice(0, CHOICES_LIMIT)
      .map((e) => ({ [idKey]: e?.[idKey] ?? null, [nameKey]: e?.[nameKey] ?? null }));
  }
  log(`[AgenticAnalytics] ${payload.error} — reportType: ${reportType}, values: ${JSON.stringify(invalid)}`);

  return jsonTextResult(payload);
}

/**
 * A successful report whose ids were repaired says so first, so the model can tell the user
 * which agent/client the numbers are for when that matters. Untouched otherwise.
 */
export function withResolutionNote(result, field, resolved) {
  if (!resolved?.length || !Array.isArray(result?.content)) return result;
  const note = { note: `${field} corrected before running the report`, corrected: resolved };
  log(`[AgenticAnalytics] ${field} corrected: ${JSON.stringify(resolved)}`);

  return { ...result, content: [{ type: "text", text: JSON.stringify(note) }, ...result.content] };
}

/**
 * Small TTL memo for discovery lists, so verifying a uid on every report does not cost a call
 * every time. Keyed by the caller; entries expire after `ttlMs`.
 */
const memo = new Map();
const MEMO_MAX_KEYS = 200;

export async function memoized(key, ttlMs, fetcher) {
  if (!key) return fetcher();
  const hit = memo.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = await fetcher();
  if (Array.isArray(value)) {
    if (memo.size >= MEMO_MAX_KEYS) memo.delete(memo.keys().next().value);
    memo.set(key, { value, expires: Date.now() + ttlMs });
  }

  return value;
}

export const clearIdResolutionMemo = () => memo.clear();
