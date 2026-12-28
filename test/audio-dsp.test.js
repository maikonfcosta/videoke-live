const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  optimizeOpusSdp,
  createNoiseGate,
  stepNoiseGate,
  downsampleToPcm16,
  scheduleWsPlayback,
  createSoftClipCurve
} = require('../public/vendor/audio-dsp.js');

describe('Audio DSP (Anti-Microfonia & Baixa Latência)', () => {
  test('optimizeOpusSdp força minptime=10, ptime=10, useinbandfec=0 e mono na linha fmtp do Opus', () => {
    // Arrange
    const sdp = [
      'v=0',
      'm=audio 9 UDP/TLS/RTP/SAVPF 111 0',
      'a=rtpmap:111 opus/48000/2',
      'a=fmtp:111 minptime=10;useinbandfec=1',
      'a=rtpmap:0 PCMU/8000'
    ].join('\r\n');

    // Act
    const out = optimizeOpusSdp(sdp);

    // Assert
    assert.match(out, /a=fmtp:111 .*minptime=10/);
    assert.match(out, /a=fmtp:111 .*ptime=10/);
    assert.match(out, /a=fmtp:111 .*useinbandfec=0/);
    assert.match(out, /a=fmtp:111 .*stereo=0/);
    assert.match(out, /a=fmtp:111 .*sprop-stereo=0/);
  });

  test('optimizeOpusSdp adiciona fmtp quando Opus não tem fmtp e preserva SDP sem Opus', () => {
    // Arrange
    const sdpWithoutFmtp = [
      'v=0',
      'm=audio 9 UDP/TLS/RTP/SAVPF 111',
      'a=rtpmap:111 opus/48000/2'
    ].join('\r\n');
    const sdpWithoutOpus = 'v=0\r\nm=audio 9 RTP/AVP 0\r\na=rtpmap:0 PCMU/8000';

    // Act
    const outAdded = optimizeOpusSdp(sdpWithoutFmtp);
    const outUntouched = optimizeOpusSdp(sdpWithoutOpus);

    // Assert
    assert.match(outAdded, /a=fmtp:111 .*minptime=10.*ptime=10.*useinbandfec=0/);
    assert.equal(outUntouched, sdpWithoutOpus);
  });

  test('Noise gate com histerese abre acima do openThreshold, segura no holdMs e fecha abaixo do closeThreshold', () => {
    // Arrange
    const gate = createNoiseGate('padrao');

    // Act & Assert 1: ruído baixo permanece fechado
    const r1 = stepNoiseGate(gate, 0.005, 20);
    assert.equal(r1.open, false);

    // Act & Assert 2: voz forte abre imediatamente
    const r2 = stepNoiseGate(gate, 0.08, 20);
    assert.equal(r2.open, true);

    // Act & Assert 3: queda breve abaixo do closeThreshold segura durante holdMs (130ms)
    const r3 = stepNoiseGate(gate, 0.002, 50);
    assert.equal(r3.open, true);

    // Act & Assert 4: após estourar holdMs fecha
    const r4 = stepNoiseGate(gate, 0.002, 100);
    assert.equal(r4.open, false);
  });

  test('Noise gate preset forte tem limiar de abertura maior que suave', () => {
    // Arrange
    const soft = createNoiseGate('suave');
    const strong = createNoiseGate('forte');

    // Assert
    assert.ok(strong.openThreshold > soft.openThreshold);
    assert.ok(strong.closeThreshold > soft.closeThreshold);
  });

  test('downsampleToPcm16 calcula média por janela (anti-aliasing) e retorna base64 + rms', () => {
    // Arrange: 48 kHz -> 16 kHz (razão 3:1). 6 amostras = 2 amostras de saída.
    const input = new Float32Array([0.3, 0.6, 0.9, -0.3, -0.6, -0.9]);

    // Act
    const res = downsampleToPcm16(input, 48000, 16000);

    // Assert
    assert.equal(res.sampleCount, 2);
    const bytes = Buffer.from(res.b64, 'base64');
    assert.equal(bytes.length, 4);
    const s0 = bytes.readInt16LE(0);
    const s1 = bytes.readInt16LE(2);
    // Média de [0.3, 0.6, 0.9] = 0.6 -> ~19660
    assert.ok(s0 > 19000 && s0 < 20200, `s0 inesperado: ${s0}`);
    assert.ok(s1 < -19000 && s1 > -20200, `s1 inesperado: ${s1}`);
    assert.ok(res.rms > 0.55 && res.rms < 0.65, `rms inesperado: ${res.rms}`);
  });

  test('scheduleWsPlayback mantém alvo de 25ms e resincroniza quando buffer passa do teto de 110ms', () => {
    // Arrange & Act 1: buffer atrasado (cold start) -> agenda em now + 0.025
    const s1 = scheduleWsPlayback(1.0, 0.5, 0.064);
    assert.ok(Math.abs(s1.startT - 1.025) < 0.0001);
    assert.ok(Math.abs(s1.nextPlayT - (1.025 + 0.064)) < 0.0001);

    // Act 2: contínuo dentro do teto -> encadeia sem gap
    const s2 = scheduleWsPlayback(1.0, 1.06, 0.064);
    assert.ok(Math.abs(s2.startT - 1.06) < 0.0001);

    // Act 3: buffer inflado (> +0.11s) -> resincroniza em now + 0.025
    const s3 = scheduleWsPlayback(1.0, 1.25, 0.064);
    assert.ok(Math.abs(s3.startT - 1.025) < 0.0001);
  });

  test('createSoftClipCurve gera curva monotônica simétrica limitada em [-1, 1]', () => {
    // Arrange & Act
    const curve = createSoftClipCurve(257);

    // Assert
    assert.equal(curve.length, 257);
    assert.ok(curve[0] >= -1 && curve[0] < -0.9);
    assert.ok(curve[256] <= 1 && curve[256] > 0.9);
    assert.ok(Math.abs(curve[128]) < 0.001);
    assert.ok(curve[200] > curve[128]);
  });
});
