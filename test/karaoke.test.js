const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { WebSocket } = require('ws');
const { server, wss, rooms } = require('../server.js');

let port;
let baseUrl;
let wsUrl;

function waitForMessage(ws, predicate, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error(`Timeout (${timeout}ms) aguardando mensagem`));
    }, timeout);

    function onMsg(raw) {
      try {
        const msg = JSON.parse(raw.toString());
        if (!predicate || predicate(msg)) {
          clearTimeout(timer);
          ws.off('message', onMsg);
          resolve(msg);
        }
      } catch (err) {
        // ignora se não for JSON
      }
    }

    ws.on('message', onMsg);
  });
}

function collectMessages(ws) {
  const queue = [];
  const waiters = [];

  ws.on('message', raw => {
    try {
      const msg = JSON.parse(raw.toString());
      const idx = waiters.findIndex(w => !w.predicate || w.predicate(msg));
      if (idx !== -1) {
        const w = waiters.splice(idx, 1)[0];
        clearTimeout(w.timer);
        w.resolve(msg);
      } else {
        queue.push(msg);
      }
    } catch (e) {}
  });

  return function nextMessage(predicate, timeout = 3000) {
    for (let i = 0; i < queue.length; i++) {
      if (!predicate || predicate(queue[i])) {
        return Promise.resolve(queue.splice(i, 1)[0]);
      }
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.indexOf(entry);
        if (idx !== -1) waiters.splice(idx, 1);
        reject(new Error(`Timeout (${timeout}ms) aguardando mensagem coletada`));
      }, timeout);
      const entry = { predicate, resolve, timer };
      waiters.push(entry);
    });
  };
}

before(async () => {
  await new Promise((resolve, reject) => {
    server.listen(0, () => {
      port = server.address().port;
      baseUrl = `http://127.0.0.1:${port}`;
      wsUrl = `ws://127.0.0.1:${port}/ws`;
      resolve();
    });
    server.on('error', reject);
  });
});

after(async () => {
  await new Promise(resolve => {
    wss.close(() => {
      server.close(resolve);
    });
  });
});

describe('Servidor HTTP e Arquivos Estáticos', () => {
  test('Rota / responde 200 com Referrer-Policy e Landing Page', async () => {
    const res = await fetch(`${baseUrl}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    const text = await res.text();
    assert.ok(text.includes('VIDEOKÊ') && text.includes('Abrir Palco na TV'));
  });

  test('Rota /sing responde 200 com interface do microfone, Multi-STUN e suporte a gateway ?ws=', async () => {
    const res = await fetch(`${baseUrl}/sing`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    const text = await res.text();
    assert.ok(text.includes('Entrar e ligar o microfone'));
    assert.ok(text.includes('customWs'), 'Deve aceitar gateway WebSocket customizado via ?ws=');
    assert.ok(text.includes('stun.cloudflare.com'), 'Deve conter servidor STUN da Cloudflare para travessia NAT');
    assert.ok(text.includes('CLOUD_WS_URL'), 'Deve conter fallback para gateway da nuvem');
    assert.ok(text.includes('startWsAudioFallback'), 'Deve conter fallback automático de áudio via WebSocket');
    assert.ok(text.includes('id="mic-meter"'), 'Deve exibir medidor visual do microfone');
    assert.ok(text.includes('autoGainControl: false'), 'Deve desativar AGC para evitar microfonia');
    assert.ok(text.includes('echoCancellation: false'), 'Deve desativar AEC local para evitar artefatos e latência');
    assert.ok(text.includes('id="gate-preset"'), 'Deve exibir seletor anti-microfonia');
    assert.ok(text.includes('/vendor/audio-dsp.js'), 'Deve carregar módulo DSP anti-microfonia e baixa latência');
  });

  test('Rota /tv responde 200 com HTML da TV, QR Code Zero-Delay, Multi-STUN, WebAudio, fallback PCM e ES5 estrito', async () => {
    const res = await fetch(`${baseUrl}/tv`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    const text = await res.text();
    assert.ok(text.includes('Videokê Live') || text.includes('TV'));
    assert.ok(text.includes('id="qr"'), 'Deve conter container do QR code central');
    assert.ok(text.includes('id="qr-corner"'), 'Deve conter badge flutuante para reprodução contínua');
    assert.ok(text.includes('id="qr-corner-box"'), 'Deve conter box do mini QR code');
    assert.ok(text.includes('buildQr'), 'Deve conter função geradora universal de QR code');
    assert.ok(text.includes('createImgTag'), 'Deve priorizar createImgTag para compatibilidade total com Smart TVs');
    assert.ok(text.includes('generateLocalRoom'), 'Deve gerar sala local imediata para renderização Zero-Delay na Vercel');
    assert.ok(text.includes('customWs'), 'Deve aceitar parâmetro de gateway WebSocket ?ws=');
    assert.ok(text.includes('stun.cloudflare.com'), 'Deve conter servidor STUN da Cloudflare para travessia NAT');
    assert.ok(text.includes('CLOUD_WS_URL'), 'Deve conter fallback para gateway da nuvem');
    assert.ok(text.includes('/vendor/scoring.js'), 'Deve carregar motor de pontuação vocal');
    assert.ok(text.includes('/vendor/audio-dsp.js'), 'Deve carregar módulo DSP anti-microfonia');
    assert.ok(text.includes('ensureSingerGraph'), 'Deve rotear voz pelo grafo WebAudio até ctx.destination');
    assert.ok(text.includes('rtc_ok'), 'Deve confirmar recepção de áudio para o celular');
    assert.ok(text.includes('activeTransport'), 'Deve garantir exclusividade mútua WebRTC vs WS');
    assert.ok(text.includes('playoutDelayHint'), 'Deve reduzir jitter buffer do WebRTC');
    assert.ok(text.includes('optimizeOpusSdp'), 'Deve otimizar Opus SDP para baixa latência');
    const scriptMatch = text.match(/<script>\s*([\s\S]*?)<\/script>\s*<\/body>/);
    assert.ok(scriptMatch && scriptMatch[1], 'Deve conter script inline da TV');
    assert.equal(/\basync\b|\bawait\b|=>/.test(scriptMatch[1]), false, 'Script da TV não pode usar async/await/arrow (SPEC.md)');
  });

  test('Rota /vendor/qrcode.js responde 200 com JavaScript', async () => {
    const res = await fetch(`${baseUrl}/vendor/qrcode.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/javascript/);
  });

  test('Rota /vendor/scoring.js responde 200 com JavaScript', async () => {
    const res = await fetch(`${baseUrl}/vendor/scoring.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/javascript/);
  });

  test('Rota /vendor/audio-dsp.js responde 200 em ES5 estrito', async () => {
    const res = await fetch(`${baseUrl}/vendor/audio-dsp.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/javascript/);
    const text = await res.text();
    assert.equal(/\basync\b|\bawait\b|=>|\bconst\b|\blet\b/.test(text), false, 'audio-dsp.js deve permanecer em ES5 estrito');
  });

  test('Rota de assets responde com MIME type correto para imagens SVG e GIF', async () => {
    const resSvg = await fetch(`${baseUrl}/assets/favicon.svg`);
    assert.equal(resSvg.status, 200);
    assert.equal(resSvg.headers.get('content-type'), 'image/svg+xml');

    const resGif = await fetch(`${baseUrl}/assets/demo.gif`);
    assert.equal(resGif.status, 200);
    assert.equal(resGif.headers.get('content-type'), 'image/gif');
  });

  test('Rota inexistente responde 404', async () => {
    const res = await fetch(`${baseUrl}/rota-inexistente`);
    assert.equal(res.status, 404);
  });
});

describe('Cenários de Aceitação do Karaokê Web', () => {
  test('Cenário 1: TV cria sala e celular entra com handshake e sinalização WebRTC', async () => {
    const tvWs = new WebSocket(wsUrl);
    await new Promise(resolve => tvWs.on('open', resolve));

    tvWs.send(JSON.stringify({ t: 'host' }));
    const roomMsg = await waitForMessage(tvWs, m => m.t === 'room');
    assert.ok(roomMsg.room && roomMsg.room.length === 4, 'Código da sala deve ter 4 letras');
    assert.ok(roomMsg.lanIp, 'Deve conter o IP da LAN');

    const phoneWs = new WebSocket(wsUrl);
    await new Promise(resolve => phoneWs.on('open', resolve));

    phoneWs.send(JSON.stringify({ t: 'join', room: roomMsg.room, name: 'Maikon Cantor' }));

    const joinedMsg = await waitForMessage(phoneWs, m => m.t === 'joined');
    assert.ok(joinedMsg.id, 'Celular deve receber ID atribuído');

    const phoneOnTvMsg = await waitForMessage(tvWs, m => m.t === 'phone');
    assert.equal(phoneOnTvMsg.name, 'Maikon Cantor');

    // Troca de sinalização WebRTC (Offer do celular para TV)
    phoneWs.send(JSON.stringify({ t: 'sig', data: { sdp: { type: 'offer', sdp: 'fake-offer' } } }));
    const sigOnTv = await waitForMessage(tvWs, m => m.t === 'sig');
    assert.equal(sigOnTv.from, joinedMsg.id);
    assert.equal(sigOnTv.data.sdp.sdp, 'fake-offer');

    // Resposta de sinalização da TV para o celular
    tvWs.send(JSON.stringify({ t: 'sig', to: joinedMsg.id, data: { sdp: { type: 'answer', sdp: 'fake-answer' } } }));
    const sigOnPhone = await waitForMessage(phoneWs, m => m.t === 'sig');
    assert.equal(sigOnPhone.data.sdp.sdp, 'fake-answer');

    tvWs.close();
    phoneWs.close();
  });

  test('Cenário 2: Vídeo inexistente ou com falha de embed é rejeitado com mensagem', async () => {
    const tvWs = new WebSocket(wsUrl);
    await new Promise(resolve => tvWs.on('open', resolve));
    tvWs.send(JSON.stringify({ t: 'host' }));
    const roomMsg = await waitForMessage(tvWs, m => m.t === 'room');

    const phoneWs = new WebSocket(wsUrl);
    await new Promise(resolve => phoneWs.on('open', resolve));
    phoneWs.send(JSON.stringify({ t: 'join', room: roomMsg.room, name: 'Tester' }));
    await waitForMessage(phoneWs, m => m.t === 'joined');

    // Envia ID de vídeo sabidamente inexistente (11 caracteres inválidos no YouTube)
    phoneWs.send(JSON.stringify({ t: 'add', vid: '00000000000' }));
    const errorMsg = await waitForMessage(phoneWs, m => m.t === 'error');
    assert.equal(errorMsg.msg, 'Vídeo inexistente ou sem permissão de incorporação');

    // Verifica que nada entrou na fila
    const roomObj = rooms.get(roomMsg.room);
    assert.equal(roomObj.queue.length, 0);
    assert.equal(roomObj.now, null);

    tvWs.close();
    phoneWs.close();
  });

  test('Cenário 3: Fila vazia toca na hora; ao terminar, a próxima começa sozinha', async () => {
    const tvWs = new WebSocket(wsUrl);
    await new Promise(resolve => tvWs.on('open', resolve));
    tvWs.send(JSON.stringify({ t: 'host' }));
    const roomMsg = await waitForMessage(tvWs, m => m.t === 'room');

    const phoneWs = new WebSocket(wsUrl);
    await new Promise(resolve => phoneWs.on('open', resolve));
    phoneWs.send(JSON.stringify({ t: 'join', room: roomMsg.room, name: 'Cantor A' }));
    await waitForMessage(phoneWs, m => m.t === 'joined');

    const roomObj = rooms.get(roomMsg.room);

    // Injeta manualmente duas músicas simulando sucesso de embed
    roomObj.queue.push({ n: 1, vid: 'vid11111111', title: 'Evidências', by: 'Cantor A' });
    // Dispara skip / avanço para a primeira tocar imediatamente
    phoneWs.send(JSON.stringify({ t: 'skip' }));

    const statePlayingFirst = await waitForMessage(phoneWs, m => m.t === 'state' && m.now && m.now.title === 'Evidências');
    assert.equal(statePlayingFirst.now.title, 'Evidências');
    assert.equal(statePlayingFirst.queue.length, 0);

    // Adiciona segunda música
    roomObj.queue.push({ n: 2, vid: 'vid22222222', title: 'Boate Azul', by: 'Cantor A' });
    phoneWs.send(JSON.stringify({ t: 'vol', k: 'musica', v: 0.8 })); // trigger para snapshot
    const stateWithQueue = await waitForMessage(phoneWs, m => m.t === 'state' && m.queue.length === 1);
    assert.equal(stateWithQueue.queue[0].title, 'Boate Azul');

    // TV envia evento "ended" (vídeo 1 terminou)
    tvWs.send(JSON.stringify({ t: 'ended' }));

    const statePlayingSecond = await waitForMessage(phoneWs, m => m.t === 'state' && m.now && m.now.title === 'Boate Azul');
    assert.equal(statePlayingSecond.now.title, 'Boate Azul');
    assert.equal(statePlayingSecond.queue.length, 0);

    tvWs.close();
    phoneWs.close();
  });

  test('Cenário 4: Código inexistente retorna "Sala não encontrada"', async () => {
    const phoneWs = new WebSocket(wsUrl);
    await new Promise(resolve => phoneWs.on('open', resolve));

    phoneWs.send(JSON.stringify({ t: 'join', room: 'WXYZ', name: 'Alguém' }));
    const errorMsg = await waitForMessage(phoneWs, m => m.t === 'error');
    assert.equal(errorMsg.msg, 'Sala não encontrada');

    phoneWs.close();
  });

  test('Cenário 5: TV fechada envia "bye" e desconecta os celulares', async () => {
    const tvWs = new WebSocket(wsUrl);
    await new Promise(resolve => tvWs.on('open', resolve));
    tvWs.send(JSON.stringify({ t: 'host' }));
    const roomMsg = await waitForMessage(tvWs, m => m.t === 'room');

    const phoneWs = new WebSocket(wsUrl);
    await new Promise(resolve => phoneWs.on('open', resolve));
    phoneWs.send(JSON.stringify({ t: 'join', room: roomMsg.room, name: 'Cantor 1' }));
    await waitForMessage(phoneWs, m => m.t === 'joined');

    // Fecha a TV
    tvWs.close();

    const byeMsg = await waitForMessage(phoneWs, m => m.t === 'bye', 3500);
    assert.equal(byeMsg.t, 'bye');
    assert.equal(rooms.has(roomMsg.room), false, 'Sala deve ser removida do mapa');

    phoneWs.close();
  });

  test('Cenário 6: Controle de volume e avanço da música', async () => {
    const tvWs = new WebSocket(wsUrl);
    await new Promise(resolve => tvWs.on('open', resolve));
    tvWs.send(JSON.stringify({ t: 'host' }));
    const roomMsg = await waitForMessage(tvWs, m => m.t === 'room');

    const phoneWs = new WebSocket(wsUrl);
    await new Promise(resolve => phoneWs.on('open', resolve));
    phoneWs.send(JSON.stringify({ t: 'join', room: roomMsg.room, name: 'Cantor Mix' }));
    const joined = await waitForMessage(phoneWs, m => m.t === 'joined');

    // Celular ajusta volume da voz
    phoneWs.send(JSON.stringify({ t: 'vol', k: 'voz', v: 0.65 }));
    const volVozTv = await waitForMessage(tvWs, m => m.t === 'vol' && m.k === 'voz');
    assert.equal(volVozTv.v, 0.65);
    assert.equal(volVozTv.id, joined.id);

    // Celular ajusta volume da música
    phoneWs.send(JSON.stringify({ t: 'vol', k: 'musica', v: 0.4 }));
    const volMusicaTv = await waitForMessage(tvWs, m => m.t === 'vol' && m.k === 'musica');
    assert.equal(volMusicaTv.v, 0.4);

    // Celular recebe snapshot com o novo volume da música
    const stateVol = await waitForMessage(phoneWs, m => m.t === 'state' && m.musicaVol === 0.4);
    assert.equal(stateVol.musicaVol, 0.4);

    // Alerta de erro de incorporação na TV notifica celulares
    tvWs.send(JSON.stringify({ t: 'embed_error', code: 150 }));
    const alertMsg = await waitForMessage(phoneWs, m => m.t === 'alert');
    assert.ok(alertMsg.msg.includes('restrição de reprodução externa'));

    tvWs.close();
    phoneWs.close();
  });

  test('Cenário 7: Exibição de pontuação (Score) ao finalizar a música e avanço de fila', async () => {
    const tvWs = new WebSocket(wsUrl);
    await new Promise(resolve => tvWs.on('open', resolve));
    tvWs.send(JSON.stringify({ t: 'host' }));
    const roomMsg = await waitForMessage(tvWs, m => m.t === 'room');

    const phoneWs = new WebSocket(wsUrl);
    await new Promise(resolve => phoneWs.on('open', resolve));
    phoneWs.send(JSON.stringify({ t: 'join', room: roomMsg.room, name: 'Maikon Cantor' }));
    await waitForMessage(phoneWs, m => m.t === 'joined');

    const roomObj = rooms.get(roomMsg.room);
    roomObj.queue.push({ n: 1, vid: 'vid11111111', title: 'Evidências', by: 'Maikon Cantor' });
    roomObj.queue.push({ n: 2, vid: 'vid22222222', title: 'Como Nossos Pais', by: 'Maikon Cantor' });
    phoneWs.send(JSON.stringify({ t: 'skip' })); // toca a primeira

    await waitForMessage(phoneWs, m => m.t === 'state' && m.now && m.now.title === 'Evidências');

    // TV finaliza a música e emite pontuação (Videokê Score)
    tvWs.send(JSON.stringify({
      t: 'score',
      score: 96,
      singer: 'Maikon Cantor',
      title: 'Evidências',
      badge: '🌟 SUPERSTAR! 🌟',
      msg: 'Show impecável!'
    }));

    // Celular recebe a notificação da pontuação
    const scorePhone = await waitForMessage(phoneWs, m => m.t === 'score');
    assert.equal(scorePhone.score, 96);
    assert.equal(scorePhone.badge, '🌟 SUPERSTAR! 🌟');
    assert.equal(scorePhone.singer, 'Maikon Cantor');

    // Celular ou TV aciona skip para avançar imediatamente para a próxima
    phoneWs.send(JSON.stringify({ t: 'skip' }));

    const stateNext = await waitForMessage(phoneWs, m => m.t === 'state' && m.now && m.now.title === 'Como Nossos Pais');
    assert.equal(stateNext.now.title, 'Como Nossos Pais');

    tvWs.close();
    phoneWs.close();
  });

  test('Cenário 8: TV solicita código específico de sala e backend preserva a sala', async () => {
    const tvWs = new WebSocket(wsUrl);
    await new Promise(resolve => tvWs.on('open', resolve));

    tvWs.send(JSON.stringify({ t: 'host', room: 'KARA' }));
    const roomMsg = await waitForMessage(tvWs, m => m.t === 'room');
    assert.equal(roomMsg.room, 'KARA', 'Backend deve honrar o código de sala solicitado pela TV');

    tvWs.close();
  });

  test('Cenário 9: Reconexão da TV dentro do grace period restaura a sala e preserva a fila', async () => {
    const tvWs1 = new WebSocket(wsUrl);
    await new Promise(resolve => tvWs1.on('open', resolve));
    tvWs1.send(JSON.stringify({ t: 'host', room: 'RECO' }));
    await waitForMessage(tvWs1, m => m.t === 'room');

    const phoneWs = new WebSocket(wsUrl);
    await new Promise(resolve => phoneWs.on('open', resolve));
    phoneWs.send(JSON.stringify({ t: 'join', room: 'RECO', name: 'Cantor Fiel' }));
    await waitForMessage(phoneWs, m => m.t === 'joined');

    const roomObj = rooms.get('RECO');
    roomObj.queue.push({ n: 10, vid: 'vid99999999', title: 'Música Salva', by: 'Cantor Fiel' });

    // Queda repentina da TV (socket fecha)
    tvWs1.close();

    // Celular NÃO deve receber "bye" imediatamente devido ao grace period
    let receivedBye = false;
    phoneWs.on('message', raw => {
      try {
        const m = JSON.parse(raw.toString());
        if (m.t === 'bye') receivedBye = true;
      } catch (e) {}
    });

    await new Promise(r => setTimeout(r, 200));
    assert.equal(receivedBye, false, 'Celular não deve ser expulso imediatamente em oscilações de rede');

    // TV reconecta com o mesmo código de sala
    const tvWs2 = new WebSocket(wsUrl);
    await new Promise(resolve => tvWs2.on('open', resolve));
    const nextTvMsg = collectMessages(tvWs2);
    tvWs2.send(JSON.stringify({ t: 'host', room: 'RECO' }));

    const reconnMsg = await nextTvMsg(m => m.t === 'room');
    assert.equal(reconnMsg.room, 'RECO');

    const snapMsg = await nextTvMsg(m => m.t === 'state');
    assert.equal(snapMsg.queue.length, 1);
    assert.equal(snapMsg.queue[0].title, 'Música Salva');

    tvWs2.close();
    phoneWs.close();
  });

  test('Cenário 10: Relay de áudio fallback (aud) celular -> TV e confirmação rtc_ok TV -> celular', async () => {
    // Arrange
    const tvWs = new WebSocket(wsUrl);
    await new Promise(resolve => tvWs.on('open', resolve));
    tvWs.send(JSON.stringify({ t: 'host', room: 'AUDI' }));
    await waitForMessage(tvWs, m => m.t === 'room');

    const phoneWs = new WebSocket(wsUrl);
    await new Promise(resolve => phoneWs.on('open', resolve));
    phoneWs.send(JSON.stringify({ t: 'join', room: 'AUDI', name: 'Cantor Fallback' }));
    const joined = await waitForMessage(phoneWs, m => m.t === 'joined');
    await waitForMessage(tvWs, m => m.t === 'phone');

    // Act 1: Celular envia frame PCM base64 via fallback WebSocket
    const samplePayload = Buffer.from([1, 2, 3, 4, 5, 6]).toString('base64');
    phoneWs.send(JSON.stringify({ t: 'aud', d: samplePayload, sr: 16000 }));
    const audOnTv = await waitForMessage(tvWs, m => m.t === 'aud');

    // Assert 1
    assert.equal(audOnTv.from, joined.id);
    assert.equal(audOnTv.d, samplePayload);
    assert.equal(audOnTv.sr, 16000);

    // Act 2: TV confirma recepção de voz para o celular específico
    tvWs.send(JSON.stringify({ t: 'rtc_ok', to: joined.id, mode: 'ws' }));
    const rtcOkOnPhone = await waitForMessage(phoneWs, m => m.t === 'rtc_ok');

    // Assert 2
    assert.equal(rtcOkOnPhone.mode, 'ws');

    tvWs.close();
    phoneWs.close();
  });

  test('Cenário 11: WebSocket responde ping com pong preservando timestamp para cálculo de RTT', async () => {
    // Arrange
    const ws = new WebSocket(wsUrl);
    await new Promise(resolve => ws.on('open', resolve));
    const ts = 1735390000123;

    // Act
    ws.send(JSON.stringify({ t: 'ping', ts }));
    const pong = await waitForMessage(ws, m => m.t === 'pong');

    // Assert
    assert.equal(pong.ts, ts);
    ws.close();
  });
});
