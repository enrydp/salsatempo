import {
  COUNT_MODES,
  type CountMode,
  type EngineSnapshot,
  type InputSource,
  type ListeningState,
  type VoiceLang,
} from '../types';
import { SalsaBeatTracker } from './salsaBeatTracker';
import { VoiceBank } from './voiceBank';

type SnapshotListener = (snapshot: EngineSnapshot) => void;

const LOOKAHEAD_SEC = 0.085;
const SCHEDULER_INTERVAL_MS = 22;
const ANALYSIS_INTERVAL_MS = 18;
const MIN_USER_BPM = 100;
const MAX_USER_BPM = 240;

export class SalsaEngine {
  private ctx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private tracker: SalsaBeatTracker | null = null;
  private voiceBank = new VoiceBank();

  private schedulerTimer: number | null = null;
  private analysisTimer: number | null = null;
  private uiTimers: number[] = [];

  private isRunning = false;
  private source: InputSource = 'mic';
  private listeningState: ListeningState = 'idle';
  private countMode: CountMode = 'on1';
  private language: VoiceLang = 'it';
  private voiceVolume = 0.95;
  private claveEnabled = false;

  private bpm = 178;
  private detectedBpm: number | null = null;
  private confidence = 0;
  private bpmLocked = false;
  private userMarkedOne = false;
  private autoOneApplied = false;

  private nextBeatTime = 0;
  private nextBeatIndex = 0; // 0..7 (maps to beat 1..8)
  private currentBeat = 0;
  private isSpokenBeat = false;
  private inputLevel = 0;
  private bassLevel = 0;
  private phaseOffsetMs = 0;
  private errorMessage: string | null = null;

  private tapTimestamps: number[] = [];
  private lastMarkOneTime = 0;
  private listeners = new Set<SnapshotListener>();

  subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): EngineSnapshot {
    return {
      isRunning: this.isRunning,
      source: this.source,
      listeningState: this.listeningState,
      currentBeat: this.currentBeat,
      isSpokenBeat: this.isSpokenBeat,
      bpm: Math.round(this.bpm),
      detectedBpm: this.detectedBpm ? Math.round(this.detectedBpm) : null,
      confidence: this.confidence,
      bpmLocked: this.bpmLocked,
      inputLevel: this.inputLevel,
      bassLevel: this.bassLevel,
      phaseOffsetMs: this.phaseOffsetMs,
      errorMessage: this.errorMessage,
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snap));
  }

  private async ensureAudioContext(): Promise<AudioContext> {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });
    }
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    return this.ctx;
  }

  async setLanguage(lang: VoiceLang): Promise<void> {
    this.language = lang;
    if (this.ctx) {
      void this.voiceBank.preloadLanguage(this.ctx, lang);
    }
  }

  setCountMode(mode: CountMode): void {
    this.countMode = mode;
    this.emit();
  }

  setVoiceVolume(volume: number): void {
    this.voiceVolume = Math.max(0, Math.min(1.2, volume));
  }

  setClaveEnabled(enabled: boolean): void {
    this.claveEnabled = enabled;
  }

  setBpm(newBpm: number, lock = true): void {
    this.bpm = Math.max(MIN_USER_BPM, Math.min(MAX_USER_BPM, newBpm));
    if (lock) {
      this.bpmLocked = true;
    }
    this.emit();
  }

  adjustBpm(delta: number): void {
    this.setBpm(this.bpm + delta, true);
  }

  toggleBpmLock(): void {
    this.bpmLocked = !this.bpmLocked;
    this.emit();
  }

  async start(source: InputSource): Promise<void> {
    this.stop();
    this.errorMessage = null;
    this.source = source;
    this.userMarkedOne = false;
    this.autoOneApplied = false;
    this.phaseOffsetMs = 0;

    try {
      const ctx = await this.ensureAudioContext();
      // Preload active language voice samples immediately (non-blocking if already cached)
      await this.voiceBank.preloadLanguage(ctx, this.language);
      // Preload other languages quietly in background
      (['it', 'es', 'en'] as VoiceLang[]).forEach((l) => {
        if (l !== this.language) void this.voiceBank.preloadLanguage(ctx, l);
      });

      if (source === 'mic') {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          throw new Error(
            'Microfono non disponibile. Su cellulare apri la pagina in HTTPS (o localhost) e consenti l\'accesso al microfono.'
          );
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            // Hardware AEC prevents our spoken voice from feeding back into beat detection!
            echoCancellation: true,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
        this.micStream = stream;
        this.micSource = ctx.createMediaStreamSource(stream);
        this.analyser = ctx.createAnalyser();
        this.analyser.fftSize = 2048;
        this.analyser.smoothingTimeConstant = 0.15;
        this.micSource.connect(this.analyser);

        this.tracker = new SalsaBeatTracker(this.analyser, ctx.sampleRate);
        this.tracker.reset(ctx.currentTime);
        this.listeningState = 'listening';
      } else {
        this.listeningState = 'locked';
      }

      this.isRunning = true;
      this.nextBeatIndex = 0;
      this.nextBeatTime = ctx.currentTime + 0.08;

      this.schedulerTimer = window.setInterval(() => this.runScheduler(), SCHEDULER_INTERVAL_MS);
      if (source === 'mic') {
        this.analysisTimer = window.setInterval(() => this.runAnalysis(), ANALYSIS_INTERVAL_MS);
      }
      this.emit();
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Impossibile accedere al microfono. Controlla i permessi del browser.';
      this.stop();
      this.listeningState = 'error';
      this.errorMessage = msg;
      this.emit();
    }
  }

  stop(): void {
    if (this.schedulerTimer !== null) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    if (this.analysisTimer !== null) {
      clearInterval(this.analysisTimer);
      this.analysisTimer = null;
    }
    this.uiTimers.forEach((id) => clearTimeout(id));
    this.uiTimers = [];

    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // ignore
      }
      this.micSource = null;
    }
    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {
        // ignore
      }
      this.analyser = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    this.tracker = null;
    this.isRunning = false;
    this.listeningState = 'idle';
    this.currentBeat = 0;
    this.isSpokenBeat = false;
    this.inputLevel = 0;
    this.bassLevel = 0;
    this.confidence = 0;
    this.detectedBpm = null;
    this.emit();
  }

  /**
   * "SEGNA 1" — Instantly snaps beat 1 to NOW and speaks "Uno" immediately if spoken in current mode.
   */
  markBeatOne(): void {
    if (!this.isRunning || !this.ctx) return;

    const now = this.ctx.currentTime;
    this.userMarkedOne = true;
    this.autoOneApplied = true;
    this.phaseOffsetMs = 0;

    // If user taps "Segna 1" twice cleanly on an 8-beat phrase (2.1s - 3.6s), optionally refine BPM
    if (this.lastMarkOneTime > 0) {
      const phraseSec = now - this.lastMarkOneTime;
      if (phraseSec >= 2.0 && phraseSec <= 3.7) {
        const phraseBpm = (8 * 60) / phraseSec;
        if (Math.abs(phraseBpm - this.bpm) / this.bpm < 0.16 && !this.bpmLocked) {
          this.bpm = this.bpm * 0.4 + phraseBpm * 0.6;
        }
      }
    }
    this.lastMarkOneTime = now;

    // Clear queued UI highlights from previous beat grid
    this.uiTimers.forEach((id) => clearTimeout(id));
    this.uiTimers = [];

    // Trigger beat 1 right now
    this.triggerBeat(1, now + 0.004);
    this.nextBeatIndex = 1; // Next scheduled beat will be 2
    this.nextBeatTime = now + 60 / this.bpm;
    if (this.listeningState === 'listening' || this.listeningState === 'silence') {
      this.listeningState = 'locked';
    }
    this.emit();
  }

  /**
   * "1 ↔ 5" — Flips the 8-count phase by 4 beats seamlessly without breaking tempo.
   */
  flipOneFive(): void {
    if (!this.isRunning) return;
    this.nextBeatIndex = (this.nextBeatIndex + 4) % 8;
    if (this.currentBeat >= 1) {
      this.currentBeat = ((this.currentBeat - 1 + 4) % 8) + 1;
    }
    this.userMarkedOne = true;
    this.emit();
  }

  /**
   * Nudges beat timing forward or backward in milliseconds (e.g. -25ms / +25ms).
   */
  nudgePhase(deltaMs: number): void {
    if (!this.isRunning || !this.ctx) return;
    const deltaSec = deltaMs / 1000;
    this.nextBeatTime = Math.max(this.ctx.currentTime + 0.01, this.nextBeatTime + deltaSec);
    this.phaseOffsetMs += deltaMs;
    this.emit();
  }

  /**
   * Manual TAP TEMPO: consecutive taps average to set exact BPM.
   */
  tapTempo(): void {
    const now = performance.now();
    if (this.tapTimestamps.length > 0 && now - this.tapTimestamps[this.tapTimestamps.length - 1] > 1800) {
      this.tapTimestamps = [];
    }
    this.tapTimestamps.push(now);
    if (this.tapTimestamps.length > 6) {
      this.tapTimestamps.shift();
    }

    if (this.tapTimestamps.length >= 2) {
      let sum = 0;
      for (let i = 1; i < this.tapTimestamps.length; i++) {
        sum += this.tapTimestamps[i] - this.tapTimestamps[i - 1];
      }
      const avgMs = sum / (this.tapTimestamps.length - 1);
      if (avgMs > 220 && avgMs < 1100) {
        let tappedBpm = 60000 / avgMs;
        // If user taps slow half-time pulse (<105 BPM), double into salsa 8-count range
        if (tappedBpm < 105) {
          tappedBpm *= 2;
        }
        this.bpm = Math.max(MIN_USER_BPM, Math.min(MAX_USER_BPM, tappedBpm));
        this.bpmLocked = true;
        if (this.isRunning && this.ctx) {
          this.nextBeatTime = this.ctx.currentTime + 60 / this.bpm;
        }
        this.emit();
      }
    }
  }

  private runAnalysis(): void {
    if (!this.isRunning || !this.ctx || !this.analyser || !this.tracker) return;
    const now = this.ctx.currentTime;
    const res = this.tracker.processFrame(this.analyser, now, this.bpm);

    this.inputLevel = res.inputLevel;
    this.bassLevel = res.bassLevel;
    this.confidence = res.confidence;
    this.detectedBpm = res.estimatedBpm;

    if (res.isSilent) {
      if (!this.userMarkedOne && !this.bpmLocked) {
        this.listeningState = 'silence';
      }
    } else {
      // Update tempo when Auto-BPM is active
      if (!this.bpmLocked && res.estimatedBpm !== null && res.confidence > 0.25) {
        const diff = Math.abs(res.estimatedBpm - this.bpm);
        // Smooth tempo tracking; jump quicker if still acquiring
        const alpha = this.listeningState === 'listening' ? 0.28 : diff > 8 ? 0.14 : 0.08;
        this.bpm = this.bpm * (1 - alpha) + res.estimatedBpm * alpha;
      }

      // Transition from listening -> locked once confident
      if (this.listeningState !== 'locked' && res.confidence >= 0.34) {
        this.listeningState = 'locked';
        // Apply automatic best guess for beat 1 once on initial lock
        if (!this.userMarkedOne && !this.autoOneApplied) {
          const bestSlot = this.tracker.estimateBestBeatOneSlot(this.nextBeatTime, this.bpm);
          // Align beat 1 to the detected strongest bar slot
          this.nextBeatIndex = ((this.nextBeatIndex - bestSlot) % 8 + 8) % 8;
          this.autoOneApplied = true;
        }
      } else if (this.listeningState === 'silence') {
        this.listeningState = this.userMarkedOne ? 'locked' : 'listening';
      }

      // Phase-Locked Loop (PLL): gently pull beat grid onto real percussion onsets
      if (!this.bpmLocked && res.onsetDetected) {
        const period = 60 / this.bpm;
        // Distance from current time to nearest beat boundary
        let err = now - this.nextBeatTime;
        while (err < -period / 2) err += period;
        while (err > period / 2) err -= period;

        // Only pull when error is reasonable (ignore syncopated off-beats near +/- period/2)
        if (Math.abs(err) < period * 0.32) {
          const pllGain = this.listeningState === 'locked' ? 0.065 : 0.18;
          const correction = err * pllGain * (0.6 + 0.4 * res.onsetStrength);
          this.nextBeatTime += correction;
        }
      }
    }

    this.emit();
  }

  private runScheduler(): void {
    if (!this.isRunning || !this.ctx) return;

    const now = this.ctx.currentTime;
    const period = 60 / Math.max(MIN_USER_BPM, this.bpm);

    // Guard against tab-sleep catch-up bursts
    if (this.nextBeatTime < now - period * 1.5) {
      this.nextBeatTime = now + 0.03;
    }

    while (this.nextBeatTime < now + LOOKAHEAD_SEC) {
      const beatNumber = (this.nextBeatIndex % 8) + 1;
      const shouldSpeakAudio =
        this.source === 'practice' ||
        this.listeningState === 'locked' ||
        this.userMarkedOne ||
        this.bpmLocked;

      if (shouldSpeakAudio) {
        this.triggerBeat(beatNumber, this.nextBeatTime);
      } else {
        // Still advance UI pulse subtly while listening/acquiring
        this.scheduleUiUpdate(beatNumber, false, this.nextBeatTime);
      }

      this.nextBeatIndex = (this.nextBeatIndex + 1) % 8;
      this.nextBeatTime += period;
    }
  }

  private triggerBeat(beat: number, when: number): void {
    if (!this.ctx) return;
    const modeInfo = COUNT_MODES[this.countMode];
    const isSpoken = modeInfo.spokenBeats.includes(beat);
    const isAccent = modeInfo.accentBeats.includes(beat);

    if (isSpoken && this.voiceVolume > 0.01) {
      const dur = this.voiceBank.playBeatVoice(
        this.ctx,
        this.language,
        beat,
        when,
        this.voiceVolume,
        this.bpm,
        isAccent
      );
      this.tracker?.notifyVoicePlayback(when, dur);
    }

    if (this.claveEnabled) {
      this.voiceBank.playClaveClick(this.ctx, beat, when, this.voiceVolume, isAccent);
    }

    this.scheduleUiUpdate(beat, isSpoken, when);
  }

  private scheduleUiUpdate(beat: number, isSpoken: boolean, when: number): void {
    if (!this.ctx) return;
    const delayMs = Math.max(0, (when - this.ctx.currentTime) * 1000);
    const id = window.setTimeout(() => {
      if (!this.isRunning) return;
      this.currentBeat = beat;
      this.isSpokenBeat = isSpoken;
      this.emit();
      this.uiTimers = this.uiTimers.filter((t) => t !== id);
    }, delayMs);
    this.uiTimers.push(id);
  }
}
