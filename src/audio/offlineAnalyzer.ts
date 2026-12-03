export interface OfflineBeatAnalysis {
  bpm: number;
  beatOneAnchorSec: number;
  confidence: number;
}

const ENV_FPS = 100; // 10ms hop -> sharp rhythmic onset resolution
const MIN_BPM = 138;
const MAX_BPM = 226;

/**
 * Fast, accurate offline Salsa beat & downbeat analyzer for uploaded MP3/WAV files.
 * Uses dual-band IIR filtering (bass tumbao + percussion mid), multi-harmonic comb-filter
 * tempo estimation, exact phase sweeping, and 8-beat bar accent estimation.
 */
export function analyzeAudioBuffer(buffer: AudioBuffer): OfflineBeatAnalysis {
  const sampleRate = buffer.sampleRate;
  const totalSamples = buffer.length;
  const duration = buffer.duration;

  // Analyze an energetic 45-second slice (skipping quiet intros when track is long)
  const sliceStartSec = duration > 75 ? duration * 0.22 : duration > 35 ? duration * 0.12 : 0;
  const sliceDurSec = Math.min(45, Math.max(4, duration - sliceStartSec));
  const startSample = Math.floor(sliceStartSec * sampleRate);
  const sliceSamples = Math.min(totalSamples - startSample, Math.floor(sliceDurSec * sampleRate));

  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;

  const hop = Math.max(1, Math.round(sampleRate / ENV_FPS));
  const frameCount = Math.floor(sliceSamples / hop);
  if (frameCount < 200) {
    return { bpm: 178, beatOneAnchorSec: 0, confidence: 0 };
  }

  // 1-pole low-pass filter coefficients for dual-band split:
  // Low band: < 240 Hz (bass tumbao, conga open tone)
  // Mid band: 240 Hz - 2400 Hz (clave, campana, conga slap, piano)
  const alphaLow = 1 - Math.exp((-2 * Math.PI * 240) / sampleRate);
  const alphaMid = 1 - Math.exp((-2 * Math.PI * 2400) / sampleRate);

  const lowEnergy = new Float32Array(frameCount);
  const midEnergy = new Float32Array(frameCount);

  let lpLow = 0;
  let lpMid = 0;

  for (let f = 0; f < frameCount; f++) {
    const base = startSample + f * hop;
    let sumLow = 0;
    let sumMid = 0;
    for (let i = 0; i < hop; i++) {
      const idx = base + i;
      const s = ch1 ? 0.5 * (ch0[idx] + ch1[idx]) : ch0[idx];
      lpLow += alphaLow * (s - lpLow);
      lpMid += alphaMid * (s - lpMid);
      const midSample = lpMid - lpLow;
      sumLow += lpLow * lpLow;
      sumMid += midSample * midSample;
    }
    lowEnergy[f] = Math.sqrt(sumLow / hop);
    midEnergy[f] = Math.sqrt(sumMid / hop);
  }

  // Compute half-wave rectified spectral flux
  const lowFlux = new Float32Array(frameCount);
  const rawFlux = new Float32Array(frameCount);
  for (let f = 1; f < frameCount; f++) {
    const dl = Math.max(0, lowEnergy[f] - lowEnergy[f - 1]);
    const dm = Math.max(0, midEnergy[f] - midEnergy[f - 1]);
    lowFlux[f] = dl;
    rawFlux[f] = 0.62 * dl + 0.38 * dm;
  }

  // Subtract 0.24s local moving mean to isolate rhythmic transients
  const win = Math.round(0.12 * ENV_FPS);
  const flux = new Float32Array(frameCount);
  let totalSq = 0;
  for (let f = 0; f < frameCount; f++) {
    const a = Math.max(0, f - win);
    const b = Math.min(frameCount - 1, f + win);
    let m = 0;
    for (let j = a; j <= b; j++) m += rawFlux[j];
    m /= b - a + 1;
    const v = Math.max(0, rawFlux[f] - m);
    flux[f] = v;
    totalSq += v * v;
  }

  if (totalSq < 1e-7) {
    return { bpm: 178, beatOneAnchorSec: 0, confidence: 0 };
  }

  // Helper: fractional-lag autocorrelation
  const corrAtLag = (lag: number): number => {
    const lf = Math.floor(lag);
    const frac = lag - lf;
    if (lf + 1 >= frameCount) return 0;
    const count = frameCount - lf - 1;
    let sum = 0;
    for (let i = 0; i < count; i++) {
      const delayed = flux[i + lf] * (1 - frac) + flux[i + lf + 1] * frac;
      sum += flux[i] * delayed;
    }
    return sum / (count + 1);
  };

  // Multi-harmonic comb-filter tempo search in 0.5 BPM steps
  const step = 0.5;
  const steps = Math.round((MAX_BPM - MIN_BPM) / step) + 1;
  const scores = new Float32Array(steps);
  let bestIdx = 0;
  let bestScore = -1;
  let meanScore = 0;

  for (let i = 0; i < steps; i++) {
    const bpm = MIN_BPM + i * step;
    const p = (60 / bpm) * ENV_FPS;
    const raw =
      0.40 * corrAtLag(p) +
      0.28 * corrAtLag(p * 2) +
      0.08 * corrAtLag(p * 3) +
      0.14 * corrAtLag(p * 4) +
      0.10 * corrAtLag(p * 8);

    const z = (bpm - 178) / 44;
    const prior = 0.86 + 0.14 * Math.exp(-0.5 * z * z);
    const s = raw * prior;
    scores[i] = s;
    meanScore += s;
    if (s > bestScore) {
      bestScore = s;
      bestIdx = i;
    }
  }
  meanScore /= steps;

  // Parabolic peak interpolation for sub-0.1 BPM precision
  let bpm = MIN_BPM + bestIdx * step;
  if (bestIdx > 0 && bestIdx < steps - 1) {
    const y0 = scores[bestIdx - 1];
    const y1 = scores[bestIdx];
    const y2 = scores[bestIdx + 1];
    const denom = y0 - 2 * y1 + y2;
    if (Math.abs(denom) > 1e-12) {
      const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom));
      bpm += delta * step;
    }
  }

  const peakRatio = meanScore > 0 ? bestScore / meanScore : 1;
  const confidence = Math.max(0, Math.min(1, (peakRatio - 1.15) / 1.25));

  // 2. Exact Beat Phase Sweep across [0, beatPeriod) in 5ms steps
  const beatPeriod = 60 / bpm;
  const phaseSteps = Math.max(30, Math.round(beatPeriod / 0.005));
  let bestPhaseInSlice = 0;
  let bestPhaseScore = -1;

  for (let ps = 0; ps < phaseSteps; ps++) {
    const phaseSec = (ps / phaseSteps) * beatPeriod;
    let sum = 0;
    let count = 0;
    for (let t = phaseSec; t < sliceDurSec - 0.05; t += beatPeriod) {
      const idx = Math.round(t * ENV_FPS);
      if (idx >= 1 && idx < frameCount - 1) {
        // 3-frame Gaussian kernel around beat instant
        sum += flux[idx] + 0.5 * (flux[idx - 1] + flux[idx + 1]);
        count++;
      }
    }
    const avg = count > 0 ? sum / count : 0;
    if (avg > bestPhaseScore) {
      bestPhaseScore = avg;
      bestPhaseInSlice = phaseSec;
    }
  }

  // 3. Estimate strongest downbeat slot (0..7) for Beat 1 using low-band tumbao accents
  const slotEnergy = new Float32Array(8);
  const slotCounts = new Float32Array(8);
  let beatNum = 0;
  for (let t = bestPhaseInSlice; t < sliceDurSec - 0.05; t += beatPeriod) {
    const idx = Math.round(t * ENV_FPS);
    if (idx >= 1 && idx < frameCount - 1) {
      const slot = beatNum % 8;
      const e =
        (lowFlux[idx] + 0.5 * (lowFlux[idx - 1] + lowFlux[idx + 1])) * 1.45 +
        (flux[idx] + 0.5 * (flux[idx - 1] + flux[idx + 1])) * 0.45;
      slotEnergy[slot] += e;
      slotCounts[slot] += 1;
    }
    beatNum++;
  }
  for (let k = 0; k < 8; k++) {
    if (slotCounts[k] > 0) slotEnergy[k] /= slotCounts[k];
  }

  let bestSlot = 0;
  let bestSlotVal = -1;
  for (let k = 0; k < 8; k++) {
    const score =
      slotEnergy[k] * 1.0 +
      slotEnergy[(k + 4) % 8] * 0.72 +
      slotEnergy[(k + 2) % 8] * 0.35 +
      slotEnergy[(k + 6) % 8] * 0.35;
    if (score > bestSlotVal) {
      bestSlotVal = score;
      bestSlot = k;
    }
  }

  // Project the detected Beat 1 anchor back cleanly into [0, 8 * beatPeriod)
  const rawBeatOneAbs = sliceStartSec + bestPhaseInSlice + bestSlot * beatPeriod;
  const barLen = 8 * beatPeriod;
  const beatOneAnchorSec = ((rawBeatOneAbs % barLen) + barLen) % barLen;

  return {
    bpm: Math.round(bpm * 10) / 10,
    beatOneAnchorSec,
    confidence,
  };
}
