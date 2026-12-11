// Release-gated search params.
//
// Each rule says: send `param` to the search API only when the instance release is at least
// `minRelease`. Params gated by a rule that the release does not meet are dropped from the
// request. When the release is unknown (poll failed or no version reported) nothing is dropped,
// so search keeps working exactly as before.
//
// Add rules here as release-specific parameters are identified, e.g.
//   { param: "versionResults", minRelease: "25.1.0" }
//
// Params introduced on the 26-aug release line (su-search `origin/26-aug` vs `origin/26-jul`),
// which ships with admin release 26.08.00 (admin `origin/26-aug` config/default.json).
export const RELEASE_PARAM_RULES = [
  { param: "filters", minRelease: "26.08.00" },        // hard selection clauses ({ field, op }), 400 on bad entries
  { param: "facets", minRelease: "26.08.00" },         // boolean; server default true
  { param: "createContext", minRelease: "26.08.00" },  // build GPT context regardless of GPT state
  { param: "contextConfig", minRelease: "26.08.00" },  // per-request context build settings
];

/** Parses "v25.1.0", "25.1", "25.1.0-rc1" into numeric parts. Returns null if not numeric. */
export const parseVersion = (version) => {
  if (typeof version !== "string") return null;
  const core = version.trim().replace(/^v/i, "").split(/[-+]/)[0];
  if (!/^\d+(\.\d+)*$/.test(core)) return null;
  return core.split(".").map(Number);
};

/** Returns negative, zero or positive like a comparator. Null if either side is unparseable. */
export const compareVersions = (a, b) => {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

/**
 * Returns { params, dropped } where params is a copy of `params` without the release-gated
 * keys the instance release does not support. `dropped` lists the removed keys (for logging).
 */
export const filterParamsForRelease = (params, release, rules = RELEASE_PARAM_RULES) => {
  const out = { ...params };
  const dropped = [];
  if (!release) return { params: out, dropped };

  for (const { param, minRelease } of rules) {
    if (!(param in out)) continue;
    const cmp = compareVersions(release, minRelease);
    if (cmp !== null && cmp < 0) {
      delete out[param];
      dropped.push(param);
    }
  }
  return { params: out, dropped };
};
