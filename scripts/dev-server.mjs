import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const srcDir = path.join(repoRoot, 'src');
const samplesDir = path.join(repoRoot, 'samples');
const distOfflinePath = path.join(repoRoot, 'dist', '5echar.html');

function parsePort(argv) {
  const idx = argv.indexOf('--port');
  if (idx >= 0 && argv[idx + 1]) {
    const p = Number(argv[idx + 1]);
    if (Number.isInteger(p) && p >= 0 && p <= 65535) return p;
  }
  const flag = argv.find(a => a.startsWith('--port='));
  if (flag) {
    const p = Number(flag.slice(7));
    if (Number.isInteger(p) && p >= 0 && p <= 65535) return p;
  }
  const envPort = process.env.PORT !== undefined ? Number(process.env.PORT) : NaN;
  if (Number.isInteger(envPort) && envPort >= 0 && envPort <= 65535) return envPort;
  return 8000;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.5echar': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8'
};

function sendText(res, status, message, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(message);
}

const port = parsePort(process.argv.slice(2));
const host = '127.0.0.1';

const server = http.createServer((req, res) => {
  const method = String(req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    sendText(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
    return;
  }

  let reqUrl;
  try {
    reqUrl = new URL(req.url || '/', `http://localhost:${port}`);
  } catch {
    sendText(res, 400, 'Bad Request');
    return;
  }

  let relPath;
  try {
    relPath = decodeURIComponent(reqUrl.pathname);
  } catch {
    sendText(res, 400, 'Bad Request');
    return;
  }

  if (relPath.includes('\0')) {
    sendText(res, 400, 'Bad Request');
    return;
  }

  if (relPath === '/' || relPath === '') relPath = '/index.html';
  const normalized = path.posix.normalize(relPath);
  const segments = normalized.split('/').filter(Boolean);
  if (segments.some(seg => seg === '..' || seg.startsWith('.'))) {
    sendText(res, 403, 'Forbidden');
    return;
  }

  let baseDir = srcDir;
  let subPath = '.' + normalized;
  let missingHint = 'Not Found';

  if (normalized === '/5echar.html') {
    baseDir = path.dirname(distOfflinePath);
    subPath = path.basename(distOfflinePath);
    missingHint = 'dist/5echar.html not built yet. Run "npm run build" first.';
  } else if (normalized.startsWith('/samples/')) {
    baseDir = samplesDir;
    subPath = '.' + normalized.slice('/samples'.length);
  }

  const filePath = path.resolve(baseDir, subPath);
  if (!filePath.startsWith(baseDir + path.sep) && filePath !== path.join(baseDir, 'index.html') && filePath !== distOfflinePath) {
    sendText(res, 403, 'Forbidden');
    return;
  }

  try {
    fs.stat(filePath, (err, stat) => {
      if (err || !stat.isFile()) {
        sendText(res, 404, missingHint);
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': String(stat.size),
        'Cache-Control': 'no-store'
      });
      if (method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(filePath);
      stream.on('error', () => {
        if (!res.headersSent) {
          sendText(res, 500, 'Internal Server Error');
        } else {
          res.destroy();
        }
      });
      stream.pipe(res);
    });
  } catch {
    sendText(res, 400, 'Bad Request');
  }
});

server.listen(port, host, () => {
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  console.log(`5echar dev server running at http://localhost:${actualPort}/`);
});
