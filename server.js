const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');

// Detecção de IP da rede local (IPv4 não interno)
function getLanIp() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}

// Whitelist de rotas estáticas (sem path traversal)
const FILES = {
  '/': ['public/index.html', 'text/html; charset=utf-8'],
  '/sing': ['public/sing.html', 'text/html; charset=utf-8'],
  '/tv': ['public/tv.html', 'text/html; charset=utf-8'],
  '/vendor/qrcode.js': ['public/vendor/qrcode.js', 'text/javascript'],
  '/vendor/scoring.js': ['public/vendor/scoring.js', 'text/javascript'],
  '/vendor/audio-dsp.js': ['public/vendor/audio-dsp.js', 'text/javascript'],
};

const TV_GRACE_PERIOD_MS = process.env.TV_GRACE_PERIOD ? Number(process.env.TV_GRACE_PERIOD) : 1000;

const server = http.createServer((req, res) => {
  const urlPath = req.url.split('?')[0];

  if (urlPath === '/favicon.ico') {
    const favPath = path.join(__dirname, 'public/assets/favicon.svg');
    if (fs.existsSync(favPath)) {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      return fs.createReadStream(favPath).pipe(res);
    }
  }

  if (urlPath.startsWith('/assets/')) {
    const assetFile = path.basename(urlPath);
    const assetPath = path.join(__dirname, 'public/assets', assetFile);
    if (fs.existsSync(assetPath)) {
      const ext = path.extname(assetFile).toLowerCase();
      const MIMES = {
        '.svg': 'image/svg+xml',
        '.gif': 'image/gif',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
        '.ico': 'image/x-icon'
      };
      const mime = MIMES[ext] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': mime,
        'Cache-Control': 'public, max-age=86400',
        'X-Content-Type-Options': 'nosniff'
      });
      return fs.createReadStream(assetPath).pipe(res);
    }
  }

  const f = FILES[urlPath];
  if (!f) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }

  const filePath = path.join(__dirname, f[0]);
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Error');
    }
    res.writeHead(200, {
      'Content-Type': f[1],
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });
const rooms = new Map();
let uid = 0;

const send = (ws, m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));
const all = (r, m) => {
  send(r.tv, m);
  r.phones.forEach(p => send(p, m));
};

const snap = r => ({
  t: 'state',
  now: r.now,
  queue: r.queue,
  musicaVol: r.musicaVol != null ? r.musicaVol : 0.7,
  singers: Array.from(r.phones.values()).map(p => ({ id: p.singerId, name: p.name })),
  lastScore: r.lastScore || null
});

const advance = r => {
  if (r.scoreTimer) {
    clearTimeout(r.scoreTimer);
    r.scoreTimer = null;
  }
  r.now = r.queue.shift() || null;
  all(r, snap(r));
};

const clamp = v => Math.min(1, Math.max(0, Number(v) || 0));

// Validação real de embed: oEmbed devolve 200 OK com título; erro 401/404 ou falha de rede devolve null (rejeição segura)
const title = async vid => {
  try {
    const res = await fetch('https://www.youtube.com/oembed?format=json&url=https://youtu.be/' + encodeURIComponent(vid), {
      headers: { 'User-Agent': 'KaraokeWeb/1.0' },
      signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) return null;
    const j = await res.json();
    return j && j.title ? j.title : null;
  } catch {
    return null;
  }
};

wss.on('connection', ws => {
  let room, id, tv = false;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', raw => {
    let m;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }

    if (m.t === 'ping') {
      return send(ws, { t: 'pong', ts: Number(m.ts) || 0 });
    }

    if (!room) {
      if (m.t === 'host') {
        const reqRoom = typeof m.room === 'string' && /^[A-Z0-9]{4}$/i.test(m.room.trim())
          ? m.room.trim().toUpperCase()
          : null;

        // Se a TV já estava na sala e reconectou durante o grace period
        if (reqRoom && rooms.has(reqRoom)) {
          const existing = rooms.get(reqRoom);
          if (existing.tvDisconnectTimer) {
            clearTimeout(existing.tvDisconnectTimer);
            existing.tvDisconnectTimer = null;
          }
          existing.tv = ws;
          room = existing;
          tv = true;
          const currentPort = server.address() ? server.address().port : PORT;
          send(ws, { t: 'room', room: existing.code, lanIp: getLanIp(), port: currentPort });
          send(ws, snap(room));
          return;
        }

        let code;
        if (reqRoom && !rooms.has(reqRoom)) {
          code = reqRoom;
        } else {
          do {
            code = Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 24)]).join('');
          } while (rooms.has(code));
        }

        room = {
          code,
          tv: ws,
          phones: new Map(),
          queue: [],
          now: null,
          musicaVol: 0.7,
          tvDisconnectTimer: null
        };
        tv = true;
        rooms.set(code, room);

        const currentPort = server.address() ? server.address().port : PORT;
        send(ws, { t: 'room', room: code, lanIp: getLanIp(), port: currentPort });
      } else if (m.t === 'join') {
        const roomCode = String(m.room || '').trim().toUpperCase();
        const r = rooms.get(roomCode);
        if (!r) return send(ws, { t: 'error', msg: 'Sala não encontrada' });

        room = r;
        id = String(++uid);
        ws.singerId = id;
        ws.name = String(m.name || '').trim().slice(0, 20) || 'Cantor';
        room.phones.set(id, ws);

        send(ws, { t: 'joined', id });
        send(ws, snap(room));
        send(room.tv, { t: 'phone', id, name: ws.name });
        all(room, snap(room));
      }
      return;
    }

    if (tv) {
      if (m.t === 'sig') {
        const target = room.phones.get(String(m.to));
        if (target) send(target, { t: 'sig', data: m.data });
      } else if (m.t === 'rtc_ok') {
        const target = room.phones.get(String(m.to));
        if (target) send(target, { t: 'rtc_ok', mode: m.mode === 'ws' ? 'ws' : 'webrtc' });
      } else if (m.t === 'ended') {
        advance(room);
      } else if (m.t === 'score') {
        room.lastScore = {
          score: Math.round(Number(m.score) || 0),
          singer: m.singer || (room.now ? room.now.by : 'Cantor'),
          title: m.title || (room.now ? room.now.title : 'Música'),
          badge: m.badge || 'Show!',
          msg: m.msg || 'Parabéns!'
        };
        all(room, { t: 'score', ...room.lastScore });
        if (room.scoreTimer) clearTimeout(room.scoreTimer);
        room.scoreTimer = setTimeout(() => {
          room.scoreTimer = null;
          advance(room);
        }, 7000);
        if (room.scoreTimer.unref) room.scoreTimer.unref();
      } else if (m.t === 'embed_error') {
        const failedItem = room.now;
        const songName = failedItem ? failedItem.title : 'Vídeo atual';
        all(room, {
          t: 'alert',
          msg: `Aviso: "${songName}" possui restrição de reprodução externa no YouTube e foi pulado.`
        });
        advance(room);
      }
      return;
    }

    // Ações dos celulares (cantores)
    if (m.t === 'sig') {
      send(room.tv, { t: 'sig', from: id, data: m.data });
    } else if (m.t === 'aud' && typeof m.d === 'string' && m.d.length > 0 && m.d.length <= 12288) {
      const sr = Math.min(48000, Math.max(8000, Math.round(Number(m.sr) || 16000)));
      send(room.tv, { t: 'aud', from: id, d: m.d, sr });
    } else if (m.t === 'vol') {
      if (m.k === 'voz') {
        const v = Math.min(1.2, Math.max(0, Number(m.v) || 0));
        send(room.tv, { t: 'vol', id, k: 'voz', v });
      } else if (m.k === 'musica') {
        room.musicaVol = clamp(m.v);
        send(room.tv, { t: 'vol', id, k: 'musica', v: room.musicaVol });
        all(room, snap(room));
      }
    } else if (m.t === 'skip') {
      advance(room);
    } else if (m.t === 'add' && typeof m.vid === 'string' && /^[\w-]{11}$/.test(m.vid) && room.queue.length < 50) {
      title(m.vid).then(ti => {
        if (!ti) {
          return send(ws, { t: 'error', msg: 'Vídeo inexistente ou sem permissão de incorporação' });
        }
        room.queue.push({ n: ++uid, vid: m.vid, title: ti, by: ws.name });
        if (room.now) {
          all(room, snap(room));
        } else {
          advance(room);
        }
      });
    }
  });

  ws.on('close', () => {
    if (!room) return;
    if (tv) {
      if (room.scoreTimer) {
        clearTimeout(room.scoreTimer);
        room.scoreTimer = null;
      }
      // Grace period para permitir reconexão da TV em oscilações temporárias de Wi-Fi
      if (room.tvDisconnectTimer) clearTimeout(room.tvDisconnectTimer);
      room.tvDisconnectTimer = setTimeout(() => {
        rooms.delete(room.code);
        room.phones.forEach(p => send(p, { t: 'bye' }));
      }, TV_GRACE_PERIOD_MS);
      if (room.tvDisconnectTimer.unref) room.tvDisconnectTimer.unref();
    } else {
      room.phones.delete(id);
      send(room.tv, { t: 'left', id });
      all(room, snap(room));
    }
  });
});

const pingInterval = setInterval(() => {
  wss.clients.forEach(c => {
    if (c.isAlive === false) return c.terminate();
    c.isAlive = false;
    if (c.readyState === 1) c.ping();
  });
}, 30000);
pingInterval.unref();

const PORT = process.env.PORT || 3000;

if (require.main === module) {
  server.listen(PORT, () => {
    console.log('TV: http://localhost:' + PORT + '/tv');
    console.log('Rede local: http://' + getLanIp() + ':' + PORT + '/tv');
  });
}

module.exports = { server, wss, rooms, title, getLanIp };
