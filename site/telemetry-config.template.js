/*
 * This file is a build template. The release build renders telemetry-config.js
 * from deployment inputs; no credential belongs in the static website.
 */
window.THIENUY_TELEMETRY_CONFIG = Object.freeze({
  enabled: __THIENUY_TELEMETRY_ENABLED__,
  ingestUrl: __THIENUY_TELEMETRY_INGEST_URL__,
  projectKey: __THIENUY_TELEMETRY_PROJECT_KEY__,
  release: __THIENUY_RELEASE_SHA__,
});
