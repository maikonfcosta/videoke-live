(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.VideokeAudioDsp = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  var GATE_PRESETS = {
    suave: { openThreshold: 0.008, closeThreshold: 0.004, holdMs: 160 },
    padrao: { openThreshold: 0.018, closeThreshold: 0.009, holdMs: 130 },
    forte: { openThreshold: 0.032, closeThreshold: 0.016, holdMs: 100 }
  };

  function setSdpParam(paramStr, key, val) {
    var re = new RegExp('(?:^|;)\\s*' + key + '=[^;]*');
    var pair = key + '=' + val;
    if (re.test(paramStr)) {
      return paramStr.replace(re, function (match) {
        return match.charAt(0) === ';' ? ';' + pair : pair;
      });
    }
    return paramStr ? paramStr + ';' + pair : pair;
  }

  /**
   * Ajusta parâmetros Opus no SDP para baixa latência em voz mono (10 ms, sem FEC).
   * @param {string} sdp
   * @returns {string}
   */
  function optimizeOpusSdp(sdp) {
    if (!sdp || typeof sdp !== 'string') return sdp;
    var rtpmapMatch = sdp.match(/a=rtpmap:(\d+)\s+opus\/48000(?:\/2)?/i);
    if (!rtpmapMatch) return sdp;

    var pt = rtpmapMatch[1];
    var eol = sdp.indexOf('\r\n') !== -1 ? '\r\n' : '\n';
    var fmtpRegex = new RegExp('(a=fmtp:' + pt + '\\s+)([^\\r\\n]*)', 'i');
    var params = {
      minptime: '10',
      ptime: '10',
      useinbandfec: '0',
      stereo: '0',
      'sprop-stereo': '0'
    };
    var keys = ['minptime', 'ptime', 'useinbandfec', 'stereo', 'sprop-stereo'];

    if (fmtpRegex.test(sdp)) {
      return sdp.replace(fmtpRegex, function (_, prefix, existing) {
        var next = existing || '';
        for (var i = 0; i < keys.length; i++) {
          next = setSdpParam(next, keys[i], params[keys[i]]);
        }
        return prefix + next;
      });
    }

    var built = '';
    for (var j = 0; j < keys.length; j++) {
      built = setSdpParam(built, keys[j], params[keys[j]]);
    }
    var insertRegex = new RegExp('(a=rtpmap:' + pt + '\\s+opus\\/48000(?:\\/2)?)', 'i');
    return sdp.replace(insertRegex, '$1' + eol + 'a=fmtp:' + pt + ' ' + built);
  }

  /**
   * Cria estado de noise gate com histerese para reduzir microfonia entre frases.
   * @param {'suave'|'padrao'|'forte'} [preset]
   */
  function createNoiseGate(preset) {
    var cfg = GATE_PRESETS[preset] || GATE_PRESETS.padrao;
    return {
      openThreshold: cfg.openThreshold,
      closeThreshold: cfg.closeThreshold,
      holdMs: cfg.holdMs,
      open: false,
      holdRemainingMs: 0
    };
  }

  /**
   * Avança o estado do noise gate para um frame de áudio.
   * @param {object} gate
   * @param {number} rms
   * @param {number} frameMs
   */
  function stepNoiseGate(gate, rms, frameMs) {
    var dt = frameMs > 0 ? frameMs : 16;
    if (rms >= gate.openThreshold) {
      gate.open = true;
      gate.holdRemainingMs = gate.holdMs;
    } else if (gate.open) {
      if (rms >= gate.closeThreshold) {
        gate.holdRemainingMs = gate.holdMs;
      } else {
        gate.holdRemainingMs -= dt;
        if (gate.holdRemainingMs <= 0) {
          gate.open = false;
          gate.holdRemainingMs = 0;
        }
      }
    }
    return { open: gate.open, holdRemainingMs: gate.holdRemainingMs };
  }

  function bytesToBase64(bytes) {
    var bin = '';
    for (var i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    if (typeof btoa === 'function') {
      return btoa(bin);
    }
    return Buffer.from(bytes).toString('base64');
  }

  /**
   * Faz downsampling com média por janela (anti-aliasing simples) e codifica PCM16 LE em base64.
   * @param {Float32Array|number[]} floatSamples
   * @param {number} inputRate
   * @param {number} targetRate
   */
  function downsampleToPcm16(floatSamples, inputRate, targetRate) {
    var inLen = floatSamples && floatSamples.length ? floatSamples.length : 0;
    if (inLen === 0) {
      return { b64: '', rms: 0, sampleCount: 0 };
    }
    var inSr = inputRate > 0 ? inputRate : 48000;
    var outSr = targetRate > 0 ? targetRate : 16000;
    var ratio = inSr / outSr;
    if (ratio < 1) ratio = 1;
    var outLen = Math.max(1, Math.floor(inLen / ratio));
    var bytes = new Uint8Array(outLen * 2);
    var sumSq = 0;

    for (var i = 0; i < outLen; i++) {
      var start = Math.floor(i * ratio);
      var end = Math.min(inLen, Math.floor((i + 1) * ratio));
      if (end <= start) end = Math.min(inLen, start + 1);
      var acc = 0;
      for (var k = start; k < end; k++) {
        acc += floatSamples[k];
      }
      var s = acc / (end - start);
      if (s > 1) s = 1;
      else if (s < -1) s = -1;
      sumSq += s * s;
      var v = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
      bytes[i * 2] = v & 0xff;
      bytes[i * 2 + 1] = (v >> 8) & 0xff;
    }

    return {
      b64: bytesToBase64(bytes),
      rms: Math.sqrt(sumSq / outLen),
      sampleCount: outLen
    };
  }

  /**
   * Agenda chunk PCM no WebAudio com alvo de 25 ms e resincronização se passar de 110 ms.
   * @param {number} nowT
   * @param {number} playNext
   * @param {number} chunkDur
   * @param {number} [targetDelay]
   * @param {number} [maxLead]
   */
  function scheduleWsPlayback(nowT, playNext, chunkDur, targetDelay, maxLead) {
    var target = targetDelay != null ? targetDelay : 0.025;
    var ceiling = maxLead != null ? maxLead : 0.11;
    var startT = playNext || 0;
    if (startT < nowT || startT > nowT + ceiling) {
      startT = nowT + target;
    }
    return {
      startT: startT,
      nextPlayT: startT + (chunkDur || 0)
    };
  }

  /**
   * Gera curva de saturação suave (tanh) com latência zero para WaveShaperNode.
   * @param {number} [length]
   */
  function createSoftClipCurve(length) {
    var n = length && length >= 3 ? length : 257;
    var curve = new Float32Array(n);
    var drive = 2.0;
    var norm = Math.tanh ? Math.tanh(drive) : (Math.exp(2 * drive) - 1) / (Math.exp(2 * drive) + 1);
    for (var i = 0; i < n; i++) {
      var x = (i * 2) / (n - 1) - 1;
      var y = Math.tanh ? Math.tanh(drive * x) : (Math.exp(2 * drive * x) - 1) / (Math.exp(2 * drive * x) + 1);
      curve[i] = y / norm;
    }
    return curve;
  }

  return {
    GATE_PRESETS: GATE_PRESETS,
    optimizeOpusSdp: optimizeOpusSdp,
    createNoiseGate: createNoiseGate,
    stepNoiseGate: stepNoiseGate,
    downsampleToPcm16: downsampleToPcm16,
    scheduleWsPlayback: scheduleWsPlayback,
    createSoftClipCurve: createSoftClipCurve
  };
}));
