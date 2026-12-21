import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { compareVersions, filterParamsForRelease } from "../src/release/release-params.js";

const rules = [{ param: "versionResults", minRelease: "25.1.0" }];

describe("compareVersions", () => {
  it("compares dotted numeric versions", () => {
    assert.ok(compareVersions("25.10.0", "25.9.0") > 0);
    assert.equal(compareVersions("25.1", "25.1.0"), 0);
    assert.ok(compareVersions("24.12.3", "25.1.0") < 0);
  });

  it("accepts a v prefix and pre-release suffix", () => {
    assert.equal(compareVersions("v25.1.0", "25.1.0"), 0);
    assert.equal(compareVersions("25.1.0-rc1", "25.1.0"), 0);
  });

  it("returns null when a version is not numeric", () => {
    assert.equal(compareVersions("latest", "25.1.0"), null);
    assert.equal(compareVersions(undefined, "25.1.0"), null);
  });
});

describe("filterParamsForRelease", () => {
  it("drops a gated param when the release is older than minRelease", () => {
    const { params, dropped } = filterParamsForRelease({ searchString: "abc", versionResults: true }, "24.12.0", rules);
    assert.deepEqual(params, { searchString: "abc" });
    assert.deepEqual(dropped, ["versionResults"]);
  });

  it("keeps a gated param when the release meets minRelease", () => {
    const { params, dropped } = filterParamsForRelease({ versionResults: true }, "25.1.0", rules);
    assert.deepEqual(params, { versionResults: true });
    assert.deepEqual(dropped, []);
  });

  it("keeps everything when the release is unknown (fail open)", () => {
    const input = { versionResults: true };
    assert.deepEqual(filterParamsForRelease(input, null, rules).params, input);
  });

  it("keeps the param when the release is not comparable (fail open)", () => {
    const { params } = filterParamsForRelease({ versionResults: true }, "dev-build", rules);
    assert.deepEqual(params, { versionResults: true });
  });

  it("does not mutate the input", () => {
    const input = { versionResults: true };
    filterParamsForRelease(input, "1.0.0", rules);
    assert.deepEqual(input, { versionResults: true });
  });

  it("drops 26-aug params on the previous admin release (26.07.00)", () => {
    const input = { searchString: "abc", filters: [], facets: true, createContext: true, contextConfig: {} };
    const { params, dropped } = filterParamsForRelease(input, "26.07.00");
    assert.deepEqual(params, { searchString: "abc" });
    assert.deepEqual(dropped, ["filters", "facets", "createContext", "contextConfig"]);
  });

  it("keeps 26-aug params on admin release 26.08.00 and later", () => {
    const input = { filters: [], facets: false, createContext: true, contextConfig: {} };
    assert.deepEqual(filterParamsForRelease(input, "26.08.00").params, input);
    assert.deepEqual(filterParamsForRelease(input, "26.09.00").params, input);
  });

  it("leaves params without a rule untouched", () => {
    const input = { searchString: "abc", versionResults: true, sortby: "post_time" };
    assert.deepEqual(filterParamsForRelease(input, "26.07.00").params, input);
  });
});
