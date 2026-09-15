/**
 * Production-shaped telemetry environment variables for release test fixtures.
 * Values are public deployment inputs — no credential is present.
 */
export function productionTelemetryEnv(releaseSha: string): Record<string, string> {
  return {
    THIENUY_TELEMETRY_INGEST_URL: 'https://man.thienuy.edu.vn/api/v1/ingest/browser',
    THIENUY_TELEMETRY_PROJECT_KEY: 'thienuy-public',
    THIENUY_RELEASE_SHA: releaseSha,
  };
}
