// For testing Telnyx calls on your own PC: forwards only the Telnyx webhooks to the local app, so a public tunnel
// never exposes the rest of the app. Run: node scripts/telnyx-hooks-proxy.mjs   then: cloudflared tunnel --url http://localhost:4790
import { createServer, request } from 'node:http';

const PORT = Number(process.env.HOOKS_PORT || 4790);
const APP = Number(process.env.PORT || 4700);

createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname; // normalised, so "/hooks/telnyx/../.." cannot slip through
  if (req.method !== 'POST' || !path.startsWith('/hooks/telnyx/')) return res.writeHead(404).end();
  const up = request({ host: '127.0.0.1', port: APP, method: 'POST', path, headers: req.headers }, (r) => {
    console.log(new Date().toLocaleTimeString(), r.statusCode, path.split('/')[3]);
    res.writeHead(r.statusCode, r.headers);
    r.pipe(res);
  });
  up.on('error', () => res.writeHead(502).end());
  req.pipe(up);
}).listen(PORT, '127.0.0.1', () => console.log(`Telnyx webhooks only: http://localhost:${PORT} -> app on ${APP}`));
