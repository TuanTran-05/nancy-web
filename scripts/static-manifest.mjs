import { constants } from 'node:fs';
import { chmod, lstat, open, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const NO_FOLLOW = constants.O_NOFOLLOW;
const GENERATED_TELEMETRY_CONFIG = 'telemetry-config.js';
const TELEMETRY_CONFIG_TEMPLATE = 'telemetry-config.template.js';

export function isManifestTrackedPath(path) {
  return path !== GENERATED_TELEMETRY_CONFIG && path !== TELEMETRY_CONFIG_TEMPLATE;
}

function fail(message) {
  throw new Error(message);
}

function posixPath(segments) {
  const value = segments.join('/');
  if (!value || value.startsWith('/') || value.split('/').some((part) => !part || part === '.' || part === '..')) {
    fail(`unsafe POSIX relative path: ${value}`);
  }
  return value;
}

function lexicalCompare(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function validateTelemetryConfigValues(value) {
  if (!value || value.enabled !== true || typeof value.ingestUrl !== 'string' || typeof value.projectKey !== 'string' || typeof value.release !== 'string') {
    fail('generated telemetry configuration is incomplete');
  }
  let endpoint;
  try {
    endpoint = new URL(value.ingestUrl);
  } catch {
    fail('generated telemetry ingest URL is invalid');
  }
  if (
    endpoint.protocol !== 'https:' ||
    endpoint.pathname !== '/api/v1/ingest/browser' ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  ) {
    fail('generated telemetry ingest URL is invalid');
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(value.projectKey)) {
    fail('generated telemetry project key is invalid');
  }
  if (!/^[a-f0-9]{40}$/i.test(value.release)) {
    fail('generated telemetry release SHA is invalid');
  }
  const keys = Object.keys(value).sort();
  if (JSON.stringify(keys) !== JSON.stringify(['enabled', 'ingestUrl', 'projectKey', 'release'])) {
    fail('generated telemetry configuration contains unexpected fields');
  }
  return {
    enabled: true,
    ingestUrl: endpoint.toString(),
    projectKey: value.projectKey,
    release: value.release.toLowerCase(),
  };
}

export function parseTelemetryConfigText(content) {
  const match = /^window\.THIENUY_TELEMETRY_CONFIG\s*=\s*Object\.freeze\((\{[\s\S]*\})\);\s*$/.exec(content);
  if (!match) fail('generated telemetry configuration has an invalid format');
  let value;
  try {
    value = JSON.parse(match[1]);
  } catch {
    fail('generated telemetry configuration is not valid JSON');
  }
  return validateTelemetryConfigValues(value);
}

function isWithin(root, candidate) {
  return candidate === root || candidate.startsWith(`${root}${sep}`);
}

async function secureRoot(root, label) {
  if (typeof root !== 'string' || !root) fail(`${label} root must be a non-empty path`);
  const absolute = resolve(root);
  const node = await lstat(absolute).catch((error) => {
    if (error.code === 'ENOENT') fail(`${label} root is missing: ${root}`);
    throw error;
  });
  if (node.isSymbolicLink() || !node.isDirectory()) fail(`${label} root must be a non-symlink directory`);
  return { absolute, real: await realpath(absolute), stat: node };
}

function assertContained(root, candidate, pathForError) {
  if (!isWithin(root, candidate)) fail(`lexical path escapes root: ${pathForError}`);
}

async function secureNode(root, segments) {
  const manifestPath = posixPath(segments);
  const lexicalPath = resolve(root.absolute, ...segments);
  assertContained(root.absolute, lexicalPath, manifestPath);
  const node = await lstat(lexicalPath);
  if (node.isSymbolicLink()) fail(`symlink rejected: ${manifestPath}`);
  const resolvedPath = await realpath(lexicalPath);
  assertContained(root.real, resolvedPath, manifestPath);
  if (node.isDirectory()) return { kind: 'directory', manifestPath, lexicalPath, stat: node };
  if (!node.isFile()) fail(`non-regular deployable node rejected: ${manifestPath}`);
  if (node.nlink !== 1) fail(`hard link rejected: ${manifestPath}`);
  return { kind: 'file', manifestPath, lexicalPath, stat: node };
}

function noFollowFlags(flags) {
  if (typeof NO_FOLLOW !== 'number') fail('safe no-follow file access is unavailable');
  return flags | NO_FOLLOW;
}

async function openValidatedFile(node) {
  const handle = await open(node.lexicalPath, noFollowFlags(constants.O_RDONLY));
  const opened = await handle.stat();
  if (!opened.isFile() || opened.nlink !== 1) {
    await handle.close();
    fail(`non-regular or hard-linked file rejected during access: ${node.manifestPath}`);
  }
  if (opened.dev !== node.stat.dev || opened.ino !== node.stat.ino) {
    await handle.close();
    fail(`file changed during access: ${node.manifestPath}`);
  }
  return { handle, opened };
}

async function hashValidatedFile(node) {
  const { handle, opened } = await openValidatedFile(node);
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let offset = 0;
  try {
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    const finalStat = await handle.stat();
    if (finalStat.dev !== opened.dev || finalStat.ino !== opened.ino || finalStat.nlink !== 1 || finalStat.size !== offset) {
      fail(`file changed while hashing: ${node.manifestPath}`);
    }
  } finally {
    await handle.close();
  }
  return { path: node.manifestPath, bytes: offset, sha256: hash.digest('hex') };
}

export async function inspectStaticTree(rootPath) {
  const root = await secureRoot(rootPath, 'source');
  const files = [];
  const directories = [{ path: '', mode: root.stat.mode & 0o7777 }];

  async function visit(segments) {
    const directoryPath = segments.length === 0 ? root.absolute : resolve(root.absolute, ...segments);
    const names = (await readdir(directoryPath)).sort(lexicalCompare);
    for (const name of names) {
      const childSegments = [...segments, name];
      const node = await secureNode(root, childSegments);
      if (node.kind === 'directory') {
        directories.push({ path: node.manifestPath, mode: node.stat.mode & 0o7777 });
        await visit(childSegments);
      } else {
        files.push({ node, mode: node.stat.mode & 0o7777 });
      }
    }
  }

  await visit([]);
  const entries = [];
  for (const file of files) {
    if (isManifestTrackedPath(file.node.manifestPath)) entries.push(await hashValidatedFile(file.node));
  }
  entries.sort((left, right) => lexicalCompare(left.path, right.path));
  files.sort((left, right) => lexicalCompare(left.node.manifestPath, right.node.manifestPath));
  directories.sort((left, right) => lexicalCompare(left.path, right.path));
  return {
    root,
    files,
    directories,
    manifest: { entry_count: entries.length, entries },
  };
}

export async function createStaticManifest(root) {
  return (await inspectStaticTree(root)).manifest;
}

export async function validateGeneratedTelemetryConfigFile(rootPath) {
  const tree = await inspectStaticTree(rootPath);
  const generated = tree.files.find(({ node }) => node.manifestPath === GENERATED_TELEMETRY_CONFIG);
  if (!generated) fail(`${GENERATED_TELEMETRY_CONFIG} is required`);
  if (generated.mode !== 0o644) fail(`${GENERATED_TELEMETRY_CONFIG} must have mode 0644`);
  const { handle } = await openValidatedFile(generated.node);
  try {
    return parseTelemetryConfigText(await handle.readFile({ encoding: 'utf8' }));
  } finally {
    await handle.close();
  }
}

export async function copyValidatedFile(sourceFile, destinationPath) {
  const source = await openValidatedFile(sourceFile.node);
  let destination;
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let offset = 0;
  try {
    destination = await open(
      destinationPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
      sourceFile.mode,
    );
    while (true) {
      const { bytesRead } = await source.handle.read(buffer, 0, buffer.length, offset);
      if (bytesRead === 0) break;
      let written = 0;
      while (written < bytesRead) {
        const result = await destination.write(buffer, written, bytesRead - written, offset + written);
        written += result.bytesWritten;
      }
      offset += bytesRead;
    }
    const finalSource = await source.handle.stat();
    if (finalSource.dev !== source.opened.dev || finalSource.ino !== source.opened.ino || finalSource.nlink !== 1 || finalSource.size !== offset) {
      fail(`file changed while copying: ${sourceFile.node.manifestPath}`);
    }
    await destination.chmod(sourceFile.mode);
  } finally {
    if (destination) await destination.close();
    await source.handle.close();
  }
}

export function assertFreshDestination(sourceRoot, destinationRoot) {
  const output = resolve(destinationRoot);
  if (output === sourceRoot.absolute || isWithin(sourceRoot.absolute, output)) {
    fail('destination must not be the source root or inside it');
  }
  return output;
}

export async function writeStaticManifest(root, destinationPath) {
  const destination = resolve(destinationPath);
  const parent = resolve(dirname(destination));
  await realpath(parent);
  const manifest = await createStaticManifest(root);
  await writeFile(destination, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  return manifest;
}

async function main() {
  const [root, option, manifestPath] = process.argv.slice(2);
  if (root === '--verify' && option && manifestPath) {
    let expected;
    try {
      expected = JSON.parse(await readFile(resolve(option), 'utf8'));
    } catch {
      fail('manifest verification input is invalid');
    }
    const actual = await createStaticManifest(manifestPath);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) fail('manifest verification mismatch');
    process.stdout.write('STATIC_MANIFEST_VERIFY_PASS\n');
    return;
  }
  if (!root) fail('usage: node scripts/static-manifest.mjs <root> [--write <manifest-path>]');
  if (option === undefined) {
    process.stdout.write(`${JSON.stringify(await createStaticManifest(root), null, 2)}\n`);
    return;
  }
  if (option !== '--write' || !manifestPath) fail('usage: node scripts/static-manifest.mjs <root> [--write <manifest-path>]');
  await writeStaticManifest(root, manifestPath);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    process.stderr.write(`static manifest failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
