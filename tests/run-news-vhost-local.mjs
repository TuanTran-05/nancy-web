import { execFile, spawn } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to acquire ephemeral port')));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function extractMainServerBlock(vhostText) {
  const marker = 'server_name thienuy.edu.vn;';
  const idx = vhostText.indexOf(marker);
  if (idx === -1) {
    throw new Error('Could not find "server_name thienuy.edu.vn;" block in deploy/nginx/thienuy-website.conf');
  }
  const serverStart = vhostText.lastIndexOf('server {', idx);
  if (serverStart === -1) {
    throw new Error('Could not find start of main server block');
  }
  return vhostText.slice(serverStart);
}

function buildTempNginxConfig(vhostText, opts) {
  let block = extractMainServerBlock(vhostText);
  block = block
    .replace(/listen\s+443\s+ssl\s+http2;/g, `listen 127.0.0.1:${opts.port};`)
    .replace(/^\s*listen\s+\[::\]:443[^\n]*\n/gm, '')
    .replace(/^\s*ssl_[^\n]*\n/gm, '')
    .replace(/^\s*include\s+\/etc\/letsencrypt\/[^\n]*\n/gm, '')
    .replace(/server_name\s+thienuy\.edu\.vn;/g, 'server_name 127.0.0.1 localhost;')
    .replace(/\/srv\/thienuy-site\/current/g, opts.siteRoot)
    .replace(/\/srv\/thienuy-news\/content\/current/g, opts.newsContentCurrent)
    .replace(/\/srv\/thienuy-news\/assets\//g, `${opts.newsAssetsDir}/`)
    .replace(/\/var\/log\/nginx\/thienuy-site-access\.log/g, opts.accessLog)
    .replace(/\/var\/log\/nginx\/thienuy-site-error\.log/g, opts.errorLog);

  const lastBrace = block.lastIndexOf('}');
  if (lastBrace === -1) throw new Error('Malformed server block');
  if (!/location\s*=\s*\/knowledge\.html\b/.test(block)) {
    block =
      `${block.slice(0, lastBrace)}\n` +
      `    location = /knowledge.html {\n` +
      `        return 301 /tin-tuc/kien-thuc/;\n` +
      `    }\n` +
      `}\n`;
  }

  return (
    `worker_processes 1;\n` +
    `pid ${opts.pidFile};\n` +
    `error_log ${opts.errorLog} warn;\n` +
    `events { worker_connections 128; }\n` +
    `http {\n` +
    `    include /etc/nginx/mime.types;\n` +
    `    default_type application/octet-stream;\n` +
    `    client_body_temp_path ${opts.clientTempDir}/body;\n` +
    `    proxy_temp_path ${opts.clientTempDir}/proxy;\n` +
    `    fastcgi_temp_path ${opts.clientTempDir}/fastcgi;\n` +
    `    uwsgi_temp_path ${opts.clientTempDir}/uwsgi;\n` +
    `    scgi_temp_path ${opts.clientTempDir}/scgi;\n` +
    `    ${block}\n` +
    `}\n`
  );
}

function runCommand(cmd, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: REPO_ROOT, stdio: 'inherit', env });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} ${args.join(' ')} exited with code ${code}`));
    });
  });
}

async function waitForHttp(url) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status > 0) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function findPlaywrightExecutable() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim()) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH.trim();
  }
  const cacheDir = path.join(homedir(), '.cache', 'ms-playwright');
  try {
    const entries = await readdir(cacheDir);
    for (const dir of entries.filter((d) => d.startsWith('chromium_headless_shell-')).sort().reverse()) {
      for (const rel of [
        path.join(dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
        path.join(dir, 'chrome-linux', 'headless_shell'),
      ]) {
        const candidate = path.join(cacheDir, rel);
        try {
          if ((await stat(candidate)).isFile()) return candidate;
        } catch {
          // continue
        }
      }
    }
    for (const dir of entries.filter((d) => d.startsWith('chromium-')).sort().reverse()) {
      for (const rel of [
        path.join(dir, 'chrome-linux64', 'chrome'),
        path.join(dir, 'chrome-linux', 'chrome'),
      ]) {
        const candidate = path.join(cacheDir, rel);
        try {
          if ((await stat(candidate)).isFile()) return candidate;
        } catch {
          // continue
        }
      }
    }
  } catch {
    // ignore missing cache dir
  }
  return undefined;
}

async function main() {
  const newsRoot = process.env.NEWS_ROOT?.trim();
  if (!newsRoot) {
    throw new Error('NEWS_ROOT env pointing to sample {content/current,assets} directory is required');
  }
  const siteRoot = process.env.SITE_ROOT?.trim() || path.join(REPO_ROOT, 'dist');
  const tmpDir = await mkdtemp(path.join(tmpdir(), 'thienuy-nginx-test-'));
  const port = await getFreePort();
  const nginxBin = process.env.NGINX_BIN || '/usr/sbin/nginx';
  let nginxChild;

  try {
    const clientTempDir = path.join(tmpDir, 'tmp');
    await mkdir(path.join(tmpDir, 'logs'), { recursive: true });
    await mkdir(clientTempDir, { recursive: true });

    const headersPath = path.join(REPO_ROOT, 'deploy', 'nginx', 'news-security-headers.conf');
    try {
      await cp(headersPath, path.join(tmpDir, 'news-security-headers.conf'));
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }

    const vhostText = await readFile(path.join(REPO_ROOT, 'deploy', 'nginx', 'thienuy-website.conf'), 'utf8');
    const confText = buildTempNginxConfig(vhostText, {
      port,
      siteRoot,
      newsContentCurrent: path.join(newsRoot, 'content', 'current'),
      newsAssetsDir: path.join(newsRoot, 'assets'),
      accessLog: path.join(tmpDir, 'logs', 'access.log'),
      errorLog: path.join(tmpDir, 'logs', 'error.log'),
      pidFile: path.join(tmpDir, 'nginx.pid'),
      clientTempDir,
    });
    const confPath = path.join(tmpDir, 'nginx.conf');
    await writeFile(confPath, confText, 'utf8');

    await execFileAsync(nginxBin, ['-t', '-p', tmpDir, '-c', confPath]);
    nginxChild = spawn(nginxBin, ['-p', tmpDir, '-c', confPath, '-g', 'daemon off;'], {
      stdio: 'inherit',
    });

    const baseUrl = `http://127.0.0.1:${port}`;
    await waitForHttp(`${baseUrl}/`);

    const playwrightExec = await findPlaywrightExecutable();
    const env = {
      ...process.env,
      BASE_URL: baseUrl,
      ...(playwrightExec ? { PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: playwrightExec } : {}),
    };
    await runCommand('bash', [path.join(REPO_ROOT, 'tests', 'news-vhost.sh'), baseUrl], env);
    await runCommand(
      'npx',
      ['playwright', 'test', 'tests/browser/news-legacy-anchors.spec.ts'],
      env,
    );
  } finally {
    if (nginxChild && !nginxChild.killed) {
      nginxChild.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 300));
    }
    await rm(tmpDir, { recursive: true, force: true });
  }
}

await chmod(path.join(REPO_ROOT, 'tests', 'news-vhost.sh'), 0o755).catch(() => {});
main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
