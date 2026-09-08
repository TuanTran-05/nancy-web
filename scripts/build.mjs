import { chmod, lstat, mkdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assertFreshDestination,
  copyValidatedFile,
  inspectStaticTree,
  isManifestTrackedPath,
  validateGeneratedTelemetryConfigFile,
  validateTelemetryConfigValues,
} from './static-manifest.mjs';

function fail(message) {
  throw new Error(message);
}

export function createTelemetryConfigFromEnvironment(environment = process.env) {
  const ingestUrl = environment.THIENUY_TELEMETRY_INGEST_URL;
  const projectKey = environment.THIENUY_TELEMETRY_PROJECT_KEY;
  const release = environment.THIENUY_RELEASE_SHA;
  if (!ingestUrl) fail('telemetry ingest URL is required for a production static build');
  if (!projectKey) fail('telemetry project key is required for a production static build');
  if (!release) fail('telemetry release SHA is required for a production static build');
  return validateTelemetryConfigValues({ enabled: true, ingestUrl, projectKey, release });
}

export function renderTelemetryConfig(config) {
  const normalized = validateTelemetryConfigValues(config);
  return `window.THIENUY_TELEMETRY_CONFIG = Object.freeze(${JSON.stringify(normalized, null, 2)});\n`;
}

function manifestsMatch(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function isWithin(root, candidate) {
  return candidate === root || candidate.startsWith(`${root}${sep}`);
}

async function secureDestinationRoot(sourceRoot, outputDir) {
  const output = assertFreshDestination(sourceRoot, outputDir);
  const parent = resolve(dirname(output));
  const parentReal = await realpath(parent);
  if (isWithin(sourceRoot.real, parentReal)) {
    fail('destination parent resolves inside the source root');
  }
  if (parentReal !== parent) fail('destination parent chain must not contain symlinks');
  const parentStat = await lstat(parent);
  if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
    fail('destination parent must be a non-symlink directory');
  }
  return output;
}

function modesMatch(left, right) {
  const leftModes = {
    directories: left.directories.map(({ path, mode }) => ({ path, mode })),
    files: left.files
      .filter(({ node }) => isManifestTrackedPath(node.manifestPath))
      .map(({ node, mode }) => ({ path: node.manifestPath, mode })),
  };
  const rightModes = {
    directories: right.directories.map(({ path, mode }) => ({ path, mode })),
    files: right.files
      .filter(({ node }) => isManifestTrackedPath(node.manifestPath))
      .map(({ node, mode }) => ({ path: node.manifestPath, mode })),
  };
  return JSON.stringify(leftModes) === JSON.stringify(rightModes);
}

export async function buildStaticSite({ sourceDir, outputDir, telemetryConfig }) {
  const source = await inspectStaticTree(sourceDir);
  const output = await secureDestinationRoot(source.root, outputDir);
  const existing = await lstat(output).catch((error) => (error.code === 'ENOENT' ? null : Promise.reject(error)));
  if (existing) fail(`destination already exists: ${outputDir}`);

  await mkdir(output, { mode: source.directories[0].mode });
  await chmod(output, source.directories[0].mode);
  for (const directory of source.directories.slice(1)) {
    const destination = resolve(output, ...directory.path.split('/'));
    await mkdir(destination, { mode: directory.mode });
    await chmod(destination, directory.mode);
  }
  for (const file of source.files.filter(({ node }) => isManifestTrackedPath(node.manifestPath))) {
    const destination = resolve(output, ...file.node.manifestPath.split('/'));
    await copyValidatedFile(file, destination);
  }

  const sourceGeneratedConfig = source.files.find(({ node }) => node.manifestPath === 'telemetry-config.js');
  if (telemetryConfig !== undefined) {
    await writeFile(resolve(output, 'telemetry-config.js'), renderTelemetryConfig(telemetryConfig), {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o644,
    });
    await chmod(resolve(output, 'telemetry-config.js'), 0o644);
  } else if (sourceGeneratedConfig) {
    await copyValidatedFile(sourceGeneratedConfig, resolve(output, 'telemetry-config.js'));
    await chmod(resolve(output, 'telemetry-config.js'), 0o644);
  }

  const sourceManifest = source.manifest;
  const outputTree = await inspectStaticTree(output);
  if (!manifestsMatch(sourceManifest, outputTree.manifest)) fail('copy-only build manifest mismatch');
  if (!modesMatch(source, outputTree)) fail('copy-only build filesystem mode mismatch');
  if (telemetryConfig !== undefined || sourceGeneratedConfig) await validateGeneratedTelemetryConfigFile(output);
}

async function main() {
  const telemetryConfig = createTelemetryConfigFromEnvironment();
  await buildStaticSite({ sourceDir: 'site', outputDir: 'dist', telemetryConfig });
  process.stdout.write('Built dist from site with exact manifest equality and generated telemetry config.\n');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    process.stderr.write(`static build failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
