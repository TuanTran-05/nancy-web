import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

const telemetrySource = await readFile(
  new URL("../site/telemetry.js", import.meta.url),
  "utf8",
);

const fixtureConfig = await readFile(
  new URL("./fixtures/telemetry-config.js", import.meta.url),
  "utf8",
);

test("shared telemetry-config.js fixture contains the approved public values", () => {
  assert.match(fixtureConfig, /THIENUY_TELEMETRY_CONFIG/);
  assert.match(fixtureConfig, /thienuy-public/);
  assert.match(fixtureConfig, /https:\/\/man\.thienuy\.edu\.vn\/api\/v1\/ingest\/browser/);
  assert.match(fixtureConfig, /0123456789abcdef0123456789abcdef01234567/);
});

function bootWebsiteWithTelemetry() {
  const listeners = new Map();
  const fetchCalls = [];
  const crypto = {
    getRandomValues(values) {
      values.fill(7);
      return values;
    },
  };
  const fetch = async (url, options) => {
    fetchCalls.push({ url, body: JSON.parse(options.body) });
    return { ok: true, status: 202 };
  };
  const window = {
    THIENUY_TELEMETRY_CONFIG: {
      enabled: true,
      ingestUrl: "https://man.thienuy.edu.vn/api/v1/ingest/browser",
      projectKey: "thienuy-public",
      release: "0123456789abcdef0123456789abcdef01234567",
    },
    crypto,
    fetch,
    location: { pathname: "/" },
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
  };

  vm.runInNewContext(telemetrySource, {
    window,
    crypto,
    fetch,
    TextEncoder,
    setTimeout,
    clearTimeout,
    console,
  });

  return { window, fetchCalls, listeners };
}

test("captures one caught registration failure per Error before rendering its UI error", async () => {
  const { window, fetchCalls } = bootWebsiteWithTelemetry();
  const error = new Error("registration failed");

  await window.ThienUyTelemetry.capture(error, {
    code: "REGISTRATION_SUBMIT_FAILED",
    route: window.location.pathname,
  });
  await window.ThienUyTelemetry.capture(error, {
    code: "REGISTRATION_SUBMIT_FAILED",
    route: window.location.pathname,
  });

  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].body.error.code, "REGISTRATION_SUBMIT_FAILED");
  assert.equal(fetchCalls[0].body.context.route, "/");
});
