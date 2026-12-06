const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { measureVocalFrame, computeVideokeScore } = require('../public/vendor/scoring.js');

describe('Motor de Pontuação Vocal (VideokeScoring)', () => {
  test('Silêncio absoluto em música longa retorna nota 0 e aviso de microfone sem som', () => {
    // Arrange
    const stats = {
      totalSamples: 200,
      activeVoiceSamples: 0,
      vocalEnergySum: 0,
      pitchShifts: 0
    };

    // Act
    const result = computeVideokeScore(stats);

    // Assert
    assert.equal(result.score, 0);
    assert.match(result.badge, /SEM VOZ/i);
  });

  test('Música curta ou pulada sem áudio também retorna nota 0 (sem nota aleatória)', () => {
    // Arrange
    const stats = {
      totalSamples: 3,
      activeVoiceSamples: 0,
      vocalEnergySum: 0,
      pitchShifts: 0
    };

    // Act
    const result = computeVideokeScore(stats);

    // Assert
    assert.equal(result.score, 0);
  });

  test('Ruído mínimo isolado (< 5% da música) retorna nota baixa proporcional sem travar em 50', () => {
    // Arrange
    const stats = {
      totalSamples: 100,
      activeVoiceSamples: 2,
      vocalEnergySum: 36,
      pitchShifts: 1
    };

    // Act
    const result = computeVideokeScore(stats);

    // Assert
    assert.ok(result.score > 0 && result.score < 25, `Esperado nota entre 1 e 24, recebeu ${result.score}`);
  });

  test('Canto moderado (~40% de participação) retorna faixa intermediária coerente (60 a 84)', () => {
    // Arrange
    const stats = {
      totalSamples: 120,
      activeVoiceSamples: 48,
      vocalEnergySum: 1920,
      pitchShifts: 18
    };

    // Act
    const result = computeVideokeScore(stats);

    // Assert
    assert.ok(result.score >= 60 && result.score <= 84, `Esperado nota entre 60 e 84, recebeu ${result.score}`);
  });

  test('Canto sustentado com boa projeção e modulação retorna faixa alta (90 a 100)', () => {
    // Arrange
    const stats = {
      totalSamples: 160,
      activeVoiceSamples: 120,
      vocalEnergySum: 6000,
      pitchShifts: 45
    };

    // Act
    const result = computeVideokeScore(stats);

    // Assert
    assert.ok(result.score >= 90 && result.score <= 100, `Esperado nota entre 90 e 100, recebeu ${result.score}`);
  });

  test('measureVocalFrame analisa apenas banda vocal (85-3500 Hz) sem diluição pelos bins agudos zerados', () => {
    // Arrange: 256 bins (fftSize 512, sampleRate 48000 -> ~93.75 Hz/bin)
    // Apenas bins 2..30 (~187 Hz a 2812 Hz) ativos com amplitude 28; bins 31..255 zerados (Opus/16kHz)
    const bins = new Uint8Array(256);
    for (let i = 2; i <= 30; i++) {
      bins[i] = 28;
    }

    // Act
    const frame = measureVocalFrame(bins, 48000, 512);

    // Assert
    assert.equal(frame.isActive, true, 'Deve detectar voz ativa mesmo com bins ultrassônicos zerados');
    assert.ok(frame.vocalEnergy >= 20, `Energia vocal esperada >= 20, recebeu ${frame.vocalEnergy}`);
    assert.ok(frame.peakBin >= 2 && frame.peakBin <= 30);
  });

  test('measureVocalFrame ignora silêncio ou ruído DC abaixo do limiar', () => {
    // Arrange
    const bins = new Uint8Array(256);
    bins[0] = 200; // DC offset fora da banda vocal
    bins[100] = 5; // Ruído mínimo agudo

    // Act
    const frame = measureVocalFrame(bins, 48000, 512);

    // Assert
    assert.equal(frame.isActive, false);
    assert.equal(frame.vocalEnergy, 0);
  });
});
