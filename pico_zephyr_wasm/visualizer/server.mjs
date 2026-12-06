import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(__dirname, 'public');

function getArg(flag, envKey, fallback) {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  return process.env[envKey] ?? fallback;
}

const port = Number(getArg('--port', 'PICO_VIS_PORT', '8090'));
const emulatorUrl = getArg('--emu-url', 'PICO_WEB_URL', 'http://127.0.0.1:8080');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const reqUrl = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);

  if (req.method === 'GET' && reqUrl.pathname === '/api/config') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ emulatorUrl }));
    return;
  }

  if (req.method === 'POST' && reqUrl.pathname === '/api/run-dotnet') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let parsed = {};
      try { parsed = JSON.parse(body || '{}'); } catch { /* ignore */ }
      const transport = parsed.transport === 'libusb' ? 'libusb' : 'socket';
      const workflowName = parsed.workflow === 'error'
        ? 'demo_error_branch.json'
        : 'demo_sensor_flow.json';
      const wfPath = path.join(REPO_ROOT, 'host', 'PicoWasmHost', 'workflows', workflowName);

      const child = spawn(
        'dotnet',
        [
          'run',
          '--no-build',
          '--project',
          path.join(REPO_ROOT, 'host', 'PicoWasmHost', 'PicoWasmHost.csproj'),
          '--',
          '--transport',
          transport,
          '--workflow',
          wfPath,
          '--web-url',
          emulatorUrl,
        ],
        { cwd: REPO_ROOT },
      );

      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += d.toString(); });
      child.stderr.on('data', (d) => { stderr += d.toString(); });
      child.on('close', (code) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ exitCode: code, stdout, stderr }));
      });
    });
    return;
  }

  let relPath = reqUrl.pathname === '/' ? '/index.html' : reqUrl.pathname;
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);

  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(fullPath);
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream' });
  fs.createReadStream(fullPath).pipe(res);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[visualizer] Architecture & Communication Explorer listening on http://127.0.0.1:${port}`);
});
