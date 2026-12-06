(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.VideokeScoring = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  var VOCAL_MIN_HZ = 85;
  var VOCAL_MAX_HZ = 3500;
  var ENERGY_THRESHOLD = 14;
  var PEAK_THRESHOLD = 38;

  /**
   * Analisa um frame FFT exclusivamente na faixa vocal humana (85 Hz - 3500 Hz),
   * evitando diluição por bins ultrassônicos zerados do codec Opus/16 kHz.
   * @param {Uint8Array|number[]} freqBins
   * @param {number} [sampleRate]
   * @param {number} [fftSize]
   * @returns {{ vocalEnergy: number, peakBin: number, isActive: boolean }}
   */
  function measureVocalFrame(freqBins, sampleRate, fftSize) {
    if (!freqBins || !freqBins.length) {
      return { vocalEnergy: 0, peakBin: 0, isActive: false };
    }

    var sr = sampleRate || 48000;
    var size = fftSize || (freqBins.length * 2);
    var binHz = sr / size;
    var minBin = Math.max(1, Math.floor(VOCAL_MIN_HZ / binHz));
    var maxBin = Math.min(freqBins.length - 1, Math.ceil(VOCAL_MAX_HZ / binHz));

    if (maxBin < minBin) {
      return { vocalEnergy: 0, peakBin: 0, isActive: false };
    }

    var sum = 0;
    var maxPeak = 0;
    var peakBin = 0;
    var count = maxBin - minBin + 1;

    for (var i = minBin; i <= maxBin; i++) {
      var val = freqBins[i] || 0;
      sum += val;
      if (val > maxPeak) {
        maxPeak = val;
        peakBin = i;
      }
    }

    var vocalEnergy = sum / count;
    var isActive = vocalEnergy >= ENERGY_THRESHOLD || maxPeak >= PEAK_THRESHOLD;

    return {
      vocalEnergy: vocalEnergy,
      peakBin: peakBin,
      isActive: isActive
    };
  }

  /**
   * Calcula a pontuação real do Videokê na escala 0-100.
   * Silêncio absoluto retorna 0 (sem piso artificial de 50).
   * @param {{ totalSamples: number, activeVoiceSamples: number, vocalEnergySum: number, pitchShifts: number }} stats
   * @returns {{ score: number, badge: string, msg: string }}
   */
  function computeVideokeScore(stats) {
    var active = stats && stats.activeVoiceSamples ? stats.activeVoiceSamples : 0;
    var total = stats && stats.totalSamples ? stats.totalSamples : 0;
    var energySum = stats && stats.vocalEnergySum ? stats.vocalEnergySum : 0;
    var pitchShifts = stats && stats.pitchShifts ? stats.pitchShifts : 0;

    if (active <= 0) {
      return {
        score: 0,
        badge: '🔇 SEM VOZ DETECTADA',
        msg: 'Nenhum áudio chegou do microfone! Verifique se o mic não está mudo.'
      };
    }

    var effectiveTotal = Math.max(1, total, active);
    var participationRate = Math.min(1, active / effectiveTotal);
    var avgVocalEnergy = energySum / active;
    var presenceGate = Math.min(1, participationRate / 0.15);

    var participationScore = Math.min(62, Math.pow(participationRate / 0.65, 0.72) * 62);
    var dynamicsScore = Math.min(22, (avgVocalEnergy / 42) * 22) * presenceGate;
    var varietyRate = Math.min(1, pitchShifts / Math.max(1, active * 0.45));
    var varietyScore = varietyRate * 16 * presenceGate;

    var score = Math.round(participationScore + dynamicsScore + varietyScore);
    score = Math.min(100, Math.max(1, score));

    var badge;
    var msg;
    if (score >= 95) {
      badge = '🌟 SUPERSTAR! 🌟';
      msg = 'Show impecável! O palco é seu!';
    } else if (score >= 88) {
      badge = '🎤 MANDOU MUITO BEM! 🎤';
      msg = 'Afinadíssimo! A galera vibrou junto!';
    } else if (score >= 78) {
      badge = '🎶 BOA APRESENTAÇÃO! 🎶';
      msg = 'Cheio de ritmo e energia! Muito bom!';
    } else if (score >= 60) {
      badge = '🚿 VALEU A CORAGEM! 🚿';
      msg = 'O importante é a diversão! Mais um ensaio no chuveiro e fica perfeito!';
    } else if (score >= 30) {
      badge = '🎙️ AQUECENDO A VOZ! 🎙️';
      msg = 'Solta esse gogó na próxima música que vai decolar!';
    } else {
      badge = '🎤 TÍMIDO NO MICROFONE! 🎤';
      msg = 'Quase não te ouvimos! Aproxime o celular da boca e solte a voz!';
    }

    return {
      score: score,
      badge: badge,
      msg: msg
    };
  }

  return {
    measureVocalFrame: measureVocalFrame,
    computeVideokeScore: computeVideokeScore
  };
}));
