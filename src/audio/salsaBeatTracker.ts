export interface TrackerFrameResult {
  inputLevel: number;
  bassLevel: number;
  isSilent: boolean;
  onsetDetected: boolean;
  onsetStrength: number;
  estimatedBpm: number | null;
  confidence: number;
}

interface FluxSample {
  time: number;
  flux: number;
  lowFlux: number;
}

interface VoiceWindow {
  start: number;
  end: number;
}

const UNIFORM_FPS = 60;
const HISTORY_SEC = 6.2;
const ANALYSIS_WINDOW_SEC = 5.4;
const MIN_BPM = 136;
const MAX_BPM = 226;

export class SalsaBeatTracker {
  private freqData: Uint8Array<ArrayBuffer>;
  private timeData: Uint8Array<ArrayBuffer>;
  private prevLowEnergy = 0;
  private prevMidEnergy = 0;
  private lowStartBin = 2;
  private lowEndBin = 11;
  private midStartBin = 12;
  private midEndBin = 96;

  private samples: FluxSample[] = [];
  private voiceWindows: VoiceWindow[] = [];
  private recentBpms: number[] = [];

  private lastEstimateTime = 0;
  private lastOnsetTime = 0;
  private lastMusicTime = 0;
  private smoothedLevel = 0;
  private smoothedBass = 0;

  private currentEstimateBpm: number | null = null;
  private currentConfidence = 0;

  constructor(analyser: AnalyserNode, sampleRate: number) {
    const binCount = analyser.frequencyBinCount;
    this.freqData = new Uint8Array(new ArrayBuffer(binCount));
    this.timeData = new Uint8Array(new ArrayBuffer(analyser.fftSize));

    const binHz = sampleRate / analyser.fftSize;
    // Low band: 55 Hz - 260 Hz (bass tumbao, conga open tone, kick — minimal speech overlap)
    this.lowStartBin = Math.max(1, Math.floor(55 / binHz));
    this.lowEndBin = Math.min(binCount - 1, Math.ceil(260 / binHz));
    // Mid percussion band: 260 Hz - 2200 Hz (conga slap, clave, campana, piano montuno)
    this.midStartBin = Math.min(binCount - 1, this.lowEndBin + 1);
    this.midEndBin = Math.min(binCount - 1, Math.ceil(2200 / binHz));
  }

  reset(now: number): void {
    this.samples = [];
    this.voiceWindows = [];
    this.recentBpms = [];
    this.prevLowEnergy = 0;
    this.prevMidEnergy = 0;
    this.lastEstimateTime = now;
    this.lastOnsetTime = 0;
    this.lastMusicTime = now;
    this.smoothedLevel = 0;
    this.smoothedBass = 0;
    this.currentEstimateBpm = null;
    this.currentConfidence = 0;
  }

  /**
   * Registers a window where our app is playing spoken voice through the speaker,
   * so mid-frequency speech energy won't trigger false beat detections.
   */
  notifyVoicePlayback(startTime: number, durationSec: number): void {
    this.voiceWindows.push({
      start: startTime - 0.015,
      end: startTime + durationSec + 0.06,
    });
    if (this.voiceWindows.length > 16) {
      this.voiceWindows.shift();
    }
  }

  private isDuringSelfVoice(now: number): boolean {
    for (let i = this.voiceWindows.length - 1; i >= 0; i--) {
      const w = this.voiceWindows[i];
      if (now >= w.start && now <= w.end) {
        return true;
      }
    }
    return false;
  }

  processFrame(analyser: AnalyserNode, now: number, currentBpm: number): TrackerFrameResult {
    analyser.getByteFrequencyData(this.freqData);
    analyser.getByteTimeDomainData(this.timeData);

    // 1. Compute RMS level for visual meter & silence detection
    let sumSq = 0;
    for (let i = 0; i < this.timeData.length; i++) {
      const v = (this.timeData[i] - 128) / 128;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / this.timeData.length);
    this.smoothedLevel = this.smoothedLevel * 0.72 + Math.min(1, rms * 4.2) * 0.28;

    // 2. Band energies
    let lowSum = 0;
    for (let i = this.lowStartBin; i <= this.lowEndBin; i++) {
      lowSum += this.freqData[i];
    }
    const lowEnergy = lowSum / Math.max(1, (this.lowEndBin - this.lowStartBin + 1) * 255);

    let midSum = 0;
    for (let i = this.midStartBin; i <= this.midEndBin; i++) {
      midSum += this.freqData[i];
    }
    const midEnergy = midSum / Math.max(1, (this.midEndBin - this.midStartBin + 1) * 255);

    this.smoothedBass = this.smoothedBass * 0.7 + Math.min(1, lowEnergy * 1.8) * 0.3;

    // 3. Spectral flux with self-voice gating
    const lowFlux = Math.max(0, lowEnergy - this.prevLowEnergy);
    const midFlux = Math.max(0, midEnergy - this.prevMidEnergy);
    this.prevLowEnergy = lowEnergy;
    this.prevMidEnergy = midEnergy;

    const speaking = this.isDuringSelfVoice(now);
    const flux = speaking ? lowFlux * 1.15 + midFlux * 0.12 : lowFlux * 0.65 + midFlux * 0.55;

    // Music presence tracking (tolerant of brief 1-2 bar salsa breaks)
    const hasSignal = rms > 0.012 || lowEnergy > 0.06 || midEnergy > 0.05;
    if (hasSignal && !speaking) {
      this.lastMusicTime = now;
    }
    const isSilent = now - this.lastMusicTime > 4.5;

    // 4. Push into rolling buffer
    this.samples.push({ time: now, flux, lowFlux });
    const cutoff = now - HISTORY_SEC;
    while (this.samples.length > 0 && this.samples[0].time < cutoff) {
      this.samples.shift();
    }

    // 5. Real-time local onset detection for PLL phase lock
    let onsetDetected = false;
    let onsetStrength = 0;
    const minRefractory = Math.max(0.18, (60 / Math.max(120, currentBpm)) * 0.56);

    if (!isSilent && this.samples.length > 24 && now - this.lastOnsetTime >= minRefractory) {
      const lookback = Math.min(30, this.samples.length);
      let mean = 0;
      for (let i = this.samples.length - lookback; i < this.samples.length; i++) {
        mean += this.samples[i].flux;
      }
      mean /= lookback;

      let variance = 0;
      for (let i = this.samples.length - lookback; i < this.samples.length; i++) {
        const d = this.samples[i].flux - mean;
        variance += d * d;
      }
      const std = Math.sqrt(variance / lookback);
      const threshold = Math.max(0.014, mean + 1.35 * std);

      if (flux > threshold) {
        onsetDetected = true;
        onsetStrength = Math.min(1, (flux - threshold) / (threshold + 0.05));
        this.lastOnsetTime = now;
      }
    }

    // 6. Periodic comb-filter BPM estimation (~every 0.45s)
    if (!isSilent && now - this.lastEstimateTime >= 0.45 && this.samples.length >= 90) {
      this.lastEstimateTime = now;
      this.estimateTempo(now);
    }

    if (isSilent) {
      this.currentConfidence = Math.max(0, this.currentConfidence - 0.04);
    }

    return {
      inputLevel: this.smoothedLevel,
      bassLevel: this.smoothedBass,
      isSilent,
      onsetDetected,
      onsetStrength,
      estimatedBpm: this.currentEstimateBpm,
      confidence: this.currentConfidence,
    };
  }

  private estimateTempo(now: number): void {
    const startTime = now - ANALYSIS_WINDOW_SEC;
    const n = Math.floor(ANALYSIS_WINDOW_SEC * UNIFORM_FPS);
    const grid = new Float32Array(n);

    // Resample irregular flux timestamps onto uniform 60 Hz grid
    let sIdx = 0;
    for (let i = 0; i < n; i++) {
      const t = startTime + i / UNIFORM_FPS;
      while (sIdx < this.samples.length - 2 && this.samples[sIdx + 1].time < t) {
        sIdx++;
      }
      const s0 = this.samples[sIdx];
      const s1 = this.samples[Math.min(this.samples.length - 1, sIdx + 1)];
      if (!s0 || !s1) continue;
      const span = s1.time - s0.time;
      if (span <= 0.0001) {
        grid[i] = s0.flux;
      } else {
        const alpha = Math.max(0, Math.min(1, (t - s0.time) / span));
        grid[i] = s0.flux + (s1.flux - s0.flux) * alpha;
      }
    }

    // Subtract local 0.25s moving mean & half-wave rectify (enhances rhythmic transients)
    const win = Math.round(0.25 * UNIFORM_FPS);
    const norm = new Float32Array(n);
    let energySum = 0;
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - win);
      const b = Math.min(n - 1, i + win);
      let m = 0;
      for (let j = a; j <= b; j++) m += grid[j];
      m /= b - a + 1;
      const v = Math.max(0, grid[i] - m);
      norm[i] = v;
      energySum += v * v;
    }

    if (energySum < 0.002) {
      this.currentConfidence = Math.max(0, this.currentConfidence * 0.7);
      return;
    }

    // Helper: normalized autocorrelation at fractional lag
    const corrAtLag = (lag: number): number => {
      const lagFloor = Math.floor(lag);
      const frac = lag - lagFloor;
      if (lagFloor + 1 >= n) return 0;
      const count = n - lagFloor - 1;
      let sum = 0;
      for (let i = 0; i < count; i++) {
        const delayed = norm[i + lagFloor] * (1 - frac) + norm[i + lagFloor + 1] * frac;
        sum += norm[i] * delayed;
      }
      return sum / (count + 1);
    };

    const scoreCount = MAX_BPM - MIN_BPM + 1;
    const scores = new Float32Array(scoreCount);
    let bestIdx = 0;
    let bestScore = -1;
    let totalScore = 0;

    for (let bpm = MIN_BPM; bpm <= MAX_BPM; bpm++) {
      const period = (60 / bpm) * UNIFORM_FPS;
      const r1 = corrAtLag(period);
      const r2 = corrAtLag(period * 2);
      const r3 = corrAtLag(period * 3);
      const r4 = corrAtLag(period * 4);
      const r8 = corrAtLag(period * 8);

      // Multi-harmonic comb weighted for salsa 8-count phrasing
      const raw = 0.42 * r1 + 0.28 * r2 + 0.12 * r3 + 0.12 * r4 + 0.06 * r8;
      // Gentle salsa tempo prior centered at 178 BPM (keeps 140-220 natural, avoids octave flip)
      const z = (bpm - 178) / 42;
      const prior = 0.84 + 0.16 * Math.exp(-0.5 * z * z);
      const score = raw * prior;

      const idx = bpm - MIN_BPM;
      scores[idx] = score;
      totalScore += score;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    }

    const avgScore = totalScore / scoreCount;
    const peakRatio = avgScore > 0 ? bestScore / avgScore : 0;

    // Parabolic interpolation around peak for fractional BPM precision
    let refinedBpm = MIN_BPM + bestIdx;
    if (bestIdx > 0 && bestIdx < scoreCount - 1) {
      const y0 = scores[bestIdx - 1];
      const y1 = scores[bestIdx];
      const y2 = scores[bestIdx + 1];
      const denom = y0 - 2 * y1 + y2;
      if (Math.abs(denom) > 1e-9) {
        const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom));
        refinedBpm += delta;
      }
    }

    // Map peakRatio (~1.15 noise to ~2.4+ crisp rhythm) into 0..1 confidence
    const frameConfidence = Math.max(0, Math.min(1, (peakRatio - 1.2) / 1.15));
    this.currentConfidence = this.currentConfidence * 0.55 + frameConfidence * 0.45;

    if (frameConfidence > 0.22) {
      this.recentBpms.push(refinedBpm);
      if (this.recentBpms.length > 7) {
        this.recentBpms.shift();
      }
      const sorted = [...this.recentBpms].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      // Smoothly update current BPM estimate
      if (this.currentEstimateBpm === null) {
        this.currentEstimateBpm = median;
      } else {
        const diff = Math.abs(median - this.currentEstimateBpm);
        // Allow quick convergence initially or on clear song change; smooth small jitter
        const alpha = diff > 6 ? 0.35 : 0.25;
        this.currentEstimateBpm = this.currentEstimateBpm * (1 - alpha) + median * alpha;
      }
    }
  }

  /**
   * Estimates which of the 8 beat slots (0..7) has the strongest low-frequency
   * downbeat/bar accent over the last 5 seconds, used as an initial automatic guess for beat "1".
   */
  estimateBestBeatOneSlot(referenceBeatTime: number, bpm: number): number {
    if (this.samples.length < 40) return 0;
    const period = 60 / Math.max(100, bpm);
    const slotEnergy = new Float32Array(8);
    const slotCounts = new Float32Array(8);

    for (let i = 0; i < this.samples.length; i++) {
      const s = this.samples[i];
      const beatsFromRef = Math.round((s.time - referenceBeatTime) / period);
      const slot = ((beatsFromRef % 8) + 8) % 8;
      // Weight low-frequency tumbao/bass accents heavily
      slotEnergy[slot] += s.lowFlux * 1.4 + s.flux * 0.4;
      slotCounts[slot] += 1;
    }

    for (let k = 0; k < 8; k++) {
      if (slotCounts[k] > 0) slotEnergy[k] /= slotCounts[k];
    }

    // Score each candidate "1" slot considering 1-5 bar symmetry
    let bestSlot = 0;
    let bestVal = -1;
    for (let k = 0; k < 8; k++) {
      const score =
        slotEnergy[k] * 1.0 +
        slotEnergy[(k + 4) % 8] * 0.72 +
        slotEnergy[(k + 2) % 8] * 0.35 +
        slotEnergy[(k + 6) % 8] * 0.35;
      if (score > bestVal) {
        bestVal = score;
        bestSlot = k;
      }
    }
    return bestSlot;
  }
}
