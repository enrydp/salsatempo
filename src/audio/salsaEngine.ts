import {
  COUNT_MODES,
  type CountMode,
  type EngineSnapshot,
  type InputSource,
  type ListeningState,
  type VoiceGender,
  type VoiceLang,
} from '../types';
import { analyzeAudioBuffer } from './offlineAnalyzer';
import { SalsaBeatTracker } from './salsaBeatTracker';
import { VoiceBank } from './voiceBank';

type SnapshotListener = (snapshot: EngineSnapshot) => void;

const LOOKAHEAD_SEC = 0.085;
const SCHEDULER_INTERVAL_MS = 22;
const ANALYSIS_INTERVAL_MS = 20;
const MIN_USER_BPM = 100;
const MAX_USER_BPM = 240;

export class SalsaEngine {
  private ctx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private tracker: SalsaBeatTracker | null = null;
  private voiceBank = new VoiceBank();

  // MP3 / Audio file playback nodes & state
  private trackBuffer: AudioBuffer | null = null;
  private trackSourceNode: AudioBufferSourceNode | null = null;
  private trackGainNode: GainNode | null = null;
  private trackAnalyser: AnalyserNode | null = null;
  private trackTimeData: Uint8Array<ArrayBuffer> | null = null;
  private trackName: string | null = null;
  private trackDuration = 0;
  private trackStartCtxTime = 0;
  private trackStartOffsetSec = 0;
  private trackPosition = 0;
  private trackLoading = false;
  private playbackRate = 1.0;
  private musicVolume = 0.72;
  private beatOneAnchorSec = 0;
  private lastScheduledTrackBeatIndex = -999999;

  private schedulerTimer: number | null = null;
  private analysisTimer: number | null = null;
  private uiTimers: number[] = [];

  private isRunning = false;
  private source: InputSource = 'mic';
  private listeningState: ListeningState = 'idle';
  private countMode: CountMode = 'on1';
  private language: VoiceLang = 'it';
  private voiceGender: VoiceGender = 'f';
  private voiceVolume = 1.0;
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
      trackName: this.trackName,
      trackDuration: this.trackDuration,
      trackPosition: this.trackPosition,
      trackLoading: this.trackLoading,
      playbackRate: this.playbackRate,
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snap));
  }

  private async ensureAudioContext(): Promise<AudioContext> {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });
    }
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    return this.ctx;
  }

  async setLanguage(lang: VoiceLang, previewIfIdle = false): Promise<void> {
    this.language = lang;
    if (previewIfIdle && !this.isRunning) {
      const ctx = await this.ensureAudioContext();
      void this.voiceBank.previewVoice(ctx, this.language, this.voiceGender, this.voiceVolume);
      void this.voiceBank.preloadVoice(ctx, this.language, this.voiceGender);
    } else if (this.ctx) {
      void this.voiceBank.preloadVoice(this.ctx, this.language, this.voiceGender);
    }
  }

  async setVoiceGender(gender: VoiceGender, previewIfIdle = true): Promise<void> {
    this.voiceGender = gender;
    if (previewIfIdle && !this.isRunning) {
      const ctx = await this.ensureAudioContext();
      void this.voiceBank.previewVoice(ctx, this.language, this.voiceGender, this.voiceVolume);
      void this.voiceBank.preloadVoice(ctx, this.language, this.voiceGender);
    } else if (this.ctx) {
      void this.voiceBank.preloadVoice(this.ctx, this.language, this.voiceGender);
    }
  }

  async reloadCustomBeat(beat: number, preview = true): Promise<void> {
    this.voiceBank.invalidateCustomBeat(beat);
    const ctx = await this.ensureAudioContext();
    if (preview) {
      await this.voiceBank.previewVoice(ctx, this.language, 'custom', this.voiceVolume, beat);
    } else {
      await this.voiceBank.preloadVoice(ctx, this.language, 'custom');
    }
  }

  invalidateAllCustomBeats(): void {
    this.voiceBank.invalidateCustomBeat();
  }

  setCountMode(mode: CountMode): void {
    this.countMode = mode;
    this.emit();
  }

  setVoiceVolume(volume: number): void {
    this.voiceVolume = Math.max(0, Math.min(1.25, volume));
  }

  setMusicVolume(volume: number): void {
    this.musicVolume = Math.max(0, Math.min(1.0, volume));
    if (this.trackGainNode && this.ctx) {
      this.trackGainNode.gain.setTargetAtTime(this.musicVolume, this.ctx.currentTime, 0.03);
    }
  }

  setClaveEnabled(enabled: boolean): void {
    this.claveEnabled = enabled;
  }

  setBpm(newBpm: number, lock = true): void {
    const clamped = Math.max(MIN_USER_BPM, Math.min(MAX_USER_BPM, newBpm));
    if (this.source === 'file' && this.isRunning && this.ctx) {
      // Keep current beat aligned to song position when nudging BPM manually
      const songNow = this.getCurrentTrackPosition(this.ctx.currentTime);
      const oldPeriod = 60 / this.bpm;
      const beatsElapsed = (songNow - this.beatOneAnchorSec) / oldPeriod;
      const newPeriod = 60 / clamped;
      this.beatOneAnchorSec = songNow - beatsElapsed * newPeriod;
      this.lastScheduledTrackBeatIndex = Math.floor((songNow - this.beatOneAnchorSec) / newPeriod);
    }
    this.bpm = clamped;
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

  /**
   * Loads an MP3/WAV/M4A file locally in browser memory, analyzes its Salsa BPM & Beat-1 anchor,
   * and starts synchronized playback + voice counting immediately.
   */
  async loadAudioFile(file: File): Promise<void> {
    this.stop();
    this.source = 'file';
    this.errorMessage = null;
    this.trackLoading = true;
    this.listeningState = 'analyzing';
    this.trackName = file.name.replace(/\.[^.]+$/, '');
    this.trackPosition = 0;
    this.emit();

    try {
      const ctx = await this.ensureAudioContext();
      const [arrayBuf] = await Promise.all([
        file.arrayBuffer(),
        this.voiceBank.preloadVoice(ctx, this.language, this.voiceGender),
      ]);

      const decoded = await ctx.decodeAudioData(arrayBuf);
      const analysis = analyzeAudioBuffer(decoded);

      this.trackBuffer = decoded;
      this.trackDuration = decoded.duration;
      this.trackStartOffsetSec = 0;
      this.trackPosition = 0;
      this.bpm = analysis.bpm;
      this.detectedBpm = analysis.bpm;
      this.confidence = analysis.confidence;
      this.beatOneAnchorSec = analysis.beatOneAnchorSec;
      this.bpmLocked = true;
      this.trackLoading = false;
      this.emit();

      // Start playback right away!
      await this.start('file');
    } catch (err) {
      this.trackLoading = false;
      this.listeningState = 'error';
      this.errorMessage =
        err instanceof Error
          ? `Impossibile leggere il file audio: ${err.message}`
          : 'Formato audio non supportato dal browser. Prova con un file MP3, WAV o M4A.';
      this.emit();
    }
  }

  private getCurrentTrackPosition(ctxNow: number): number {
    if (!this.isRunning || this.source !== 'file') return this.trackStartOffsetSec;
    const pos = this.trackStartOffsetSec + (ctxNow - this.trackStartCtxTime) * this.playbackRate;
    return Math.max(0, Math.min(this.trackDuration, pos));
  }

  private startTrackBufferAt(ctx: AudioContext, offsetSec: number): void {
    this.stopTrackSourceOnly();
    if (!this.trackBuffer) return;

    const safeOffset = Math.max(0, Math.min(this.trackBuffer.duration - 0.05, offsetSec));
    const srcNode = ctx.createBufferSource();
    srcNode.buffer = this.trackBuffer;
    srcNode.playbackRate.setValueAtTime(this.playbackRate, ctx.currentTime);

    const gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(this.musicVolume, ctx.currentTime);

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.25;
    this.trackTimeData = new Uint8Array(new ArrayBuffer(analyser.fftSize));

    srcNode.connect(gainNode);
    gainNode.connect(analyser);
    analyser.connect(ctx.destination);

    const startAt = ctx.currentTime + 0.03;
    this.trackStartCtxTime = startAt;
    this.trackStartOffsetSec = safeOffset;
    this.trackPosition = safeOffset;

    const period = 60 / this.bpm;
    this.lastScheduledTrackBeatIndex = Math.floor((safeOffset - this.beatOneAnchorSec) / period) - 1;

    srcNode.onended = () => {
      // Only handle natural end-of-song (not manual stop/seek)
      if (this.trackSourceNode === srcNode && this.isRunning && this.source === 'file') {
        this.stop();
        this.trackStartOffsetSec = 0;
        this.trackPosition = 0;
        this.emit();
      }
    };

    srcNode.start(startAt, safeOffset);
    this.trackSourceNode = srcNode;
    this.trackGainNode = gainNode;
    this.trackAnalyser = analyser;
  }

  private stopTrackSourceOnly(): void {
    if (this.trackSourceNode) {
      const old = this.trackSourceNode;
      this.trackSourceNode = null;
      old.onended = null;
      try {
        old.stop();
        old.disconnect();
      } catch {
        // ignore already stopped
      }
    }
    if (this.trackGainNode) {
      try {
        this.trackGainNode.disconnect();
      } catch {
        // ignore
      }
      this.trackGainNode = null;
    }
    if (this.trackAnalyser) {
      try {
        this.trackAnalyser.disconnect();
      } catch {
        // ignore
      }
      this.trackAnalyser = null;
    }
  }

  seekTrack(seconds: number): void {
    if (!this.trackBuffer) return;
    const clamped = Math.max(0, Math.min(this.trackDuration - 0.05, seconds));
    this.trackStartOffsetSec = clamped;
    this.trackPosition = clamped;

    if (this.isRunning && this.source === 'file' && this.ctx) {
      this.clearUiTimers();
      this.startTrackBufferAt(this.ctx, clamped);
    }
    this.emit();
  }

  setPlaybackRate(rate: number): void {
    const clamped = Math.max(0.75, Math.min(1.15, rate));
    if (this.isRunning && this.source === 'file' && this.ctx) {
      const currentPos = this.getCurrentTrackPosition(this.ctx.currentTime);
      this.playbackRate = clamped;
      this.clearUiTimers();
      this.startTrackBufferAt(this.ctx, currentPos);
    } else {
      this.playbackRate = clamped;
    }
    this.emit();
  }

  async start(source: InputSource): Promise<void> {
    this.stop(source === 'file'); // Preserve track position if resuming file
    this.errorMessage = null;
    this.source = source;
    this.userMarkedOne = false;
    this.autoOneApplied = false;
    this.phaseOffsetMs = 0;

    try {
      const ctx = await this.ensureAudioContext();
      await this.voiceBank.preloadVoice(ctx, this.language, this.voiceGender);

      if (source === 'mic') {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          throw new Error(
            'Microfono non disponibile. Su cellulare apri la pagina in HTTPS (o localhost) e consenti l\'accesso al microfono.'
          );
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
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
      } else if (source === 'file') {
        if (!this.trackBuffer) {
          this.listeningState = 'idle';
          this.emit();
          return;
        }
        this.listeningState = 'locked';
        this.startTrackBufferAt(ctx, this.trackStartOffsetSec);
      } else {
        this.listeningState = 'locked';
      }

      this.isRunning = true;
      this.nextBeatIndex = 0;
      this.nextBeatTime = ctx.currentTime + 0.08;

      this.schedulerTimer = window.setInterval(() => this.runScheduler(), SCHEDULER_INTERVAL_MS);
      if (source === 'mic') {
        this.analysisTimer = window.setInterval(() => this.runMicAnalysis(), ANALYSIS_INTERVAL_MS);
      } else if (source === 'file') {
        this.analysisTimer = window.setInterval(() => this.runFileMeterTick(), 50);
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

  stop(preserveTrackPosition = false): void {
    if (this.source === 'file' && this.isRunning && this.ctx && preserveTrackPosition) {
      this.trackStartOffsetSec = this.getCurrentTrackPosition(this.ctx.currentTime);
      this.trackPosition = this.trackStartOffsetSec;
    }

    if (this.schedulerTimer !== null) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    if (this.analysisTimer !== null) {
      clearInterval(this.analysisTimer);
      this.analysisTimer = null;
    }
    this.clearUiTimers();
    this.stopTrackSourceOnly();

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
    if (this.source !== 'file') {
      this.confidence = 0;
      this.detectedBpm = null;
    }
    this.emit();
  }

  private clearUiTimers(): void {
    this.uiTimers.forEach((id) => clearTimeout(id));
    this.uiTimers = [];
  }

  /**
   * "SEGNA 1" — Instantly snaps beat 1 to NOW (and persists the exact Beat 1 anchor for MP3 seeking).
   */
  markBeatOne(): void {
    if (!this.isRunning || !this.ctx) return;

    const now = this.ctx.currentTime;
    this.userMarkedOne = true;
    this.autoOneApplied = true;
    this.phaseOffsetMs = 0;
    this.clearUiTimers();

    if (this.source === 'file') {
      const songNow = this.getCurrentTrackPosition(now);
      this.beatOneAnchorSec = songNow;
      this.lastScheduledTrackBeatIndex = 0;
      this.triggerBeat(1, now + 0.004, this.bpm * this.playbackRate);
      this.emit();
      return;
    }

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

    this.triggerBeat(1, now + 0.004, this.bpm);
    this.nextBeatIndex = 1;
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

    if (this.source === 'file' && this.ctx) {
      const period = 60 / this.bpm;
      this.beatOneAnchorSec += 4 * period;
      const songNow = this.getCurrentTrackPosition(this.ctx.currentTime);
      this.lastScheduledTrackBeatIndex = Math.floor((songNow - this.beatOneAnchorSec) / period);
      if (this.currentBeat >= 1) {
        this.currentBeat = ((this.currentBeat - 1 + 4) % 8) + 1;
      }
      this.emit();
      return;
    }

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

    if (this.source === 'file') {
      this.beatOneAnchorSec += (deltaMs / 1000) * this.playbackRate;
      const songNow = this.getCurrentTrackPosition(this.ctx.currentTime);
      this.lastScheduledTrackBeatIndex = Math.floor((songNow - this.beatOneAnchorSec) / (60 / this.bpm));
      this.phaseOffsetMs += deltaMs;
      this.emit();
      return;
    }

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
        if (tappedBpm < 105) {
          tappedBpm *= 2;
        }
        this.setBpm(tappedBpm, true);
        if (this.isRunning && this.source !== 'file' && this.ctx) {
          this.nextBeatTime = this.ctx.currentTime + 60 / this.bpm;
        }
      }
    }
  }

  private runFileMeterTick(): void {
    if (!this.isRunning || this.source !== 'file' || !this.ctx) return;
    this.trackPosition = this.getCurrentTrackPosition(this.ctx.currentTime);

    if (this.trackAnalyser && this.trackTimeData) {
      this.trackAnalyser.getByteTimeDomainData(this.trackTimeData);
      let sumSq = 0;
      for (let i = 0; i < this.trackTimeData.length; i++) {
        const v = (this.trackTimeData[i] - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / this.trackTimeData.length);
      this.inputLevel = this.inputLevel * 0.65 + Math.min(1, rms * 3.8) * 0.35;
    }

    this.emit();
  }

  private runMicAnalysis(): void {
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
      if (!this.bpmLocked && res.estimatedBpm !== null && res.confidence > 0.25) {
        const diff = Math.abs(res.estimatedBpm - this.bpm);
        const alpha = this.listeningState === 'listening' ? 0.28 : diff > 8 ? 0.14 : 0.08;
        this.bpm = this.bpm * (1 - alpha) + res.estimatedBpm * alpha;
      }

      if (this.listeningState !== 'locked' && res.confidence >= 0.34) {
        this.listeningState = 'locked';
        if (!this.userMarkedOne && !this.autoOneApplied) {
          const bestSlot = this.tracker.estimateBestBeatOneSlot(this.nextBeatTime, this.bpm);
          this.nextBeatIndex = (((this.nextBeatIndex - bestSlot) % 8) + 8) % 8;
          this.autoOneApplied = true;
        }
      } else if (this.listeningState === 'silence') {
        this.listeningState = this.userMarkedOne ? 'locked' : 'listening';
      }

      if (!this.bpmLocked && res.onsetDetected) {
        const period = 60 / this.bpm;
        let err = now - this.nextBeatTime;
        while (err < -period / 2) err += period;
        while (err > period / 2) err -= period;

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

    // Sample-accurate MP3 file beat grid scheduling
    if (this.source === 'file') {
      if (!this.trackBuffer) return;
      const songNow = this.getCurrentTrackPosition(now);
      const songHorizon = songNow + LOOKAHEAD_SEC * this.playbackRate;
      const period = 60 / Math.max(MIN_USER_BPM, this.bpm);

      let k = Math.max(
        this.lastScheduledTrackBeatIndex + 1,
        Math.ceil((songNow - this.beatOneAnchorSec - 0.004) / period)
      );

      while (true) {
        const beatSongTime = this.beatOneAnchorSec + k * period;
        if (beatSongTime > songHorizon || beatSongTime >= this.trackBuffer.duration) break;
        const audioWhen = Math.max(
          now + 0.002,
          this.trackStartCtxTime + (beatSongTime - this.trackStartOffsetSec) / this.playbackRate
        );
        const beatNumber = (((k % 8) + 8) % 8) + 1;
        this.triggerBeat(beatNumber, audioWhen, this.bpm * this.playbackRate);
        this.lastScheduledTrackBeatIndex = k;
        k++;
      }
      return;
    }

    // Mic & Practice mode beat scheduling
    const period = 60 / Math.max(MIN_USER_BPM, this.bpm);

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
        this.triggerBeat(beatNumber, this.nextBeatTime, this.bpm);
      } else {
        this.scheduleUiUpdate(beatNumber, false, this.nextBeatTime);
      }

      this.nextBeatIndex = (this.nextBeatIndex + 1) % 8;
      this.nextBeatTime += period;
    }
  }

  private triggerBeat(beat: number, when: number, effectiveBpm: number): void {
    if (!this.ctx) return;
    const modeInfo = COUNT_MODES[this.countMode];
    const isSpoken = modeInfo.spokenBeats.includes(beat);
    const isAccent = modeInfo.accentBeats.includes(beat);

    if (isSpoken && this.voiceVolume > 0.01) {
      const dur = this.voiceBank.playBeatVoice(
        this.ctx,
        this.language,
        this.voiceGender,
        beat,
        when,
        this.voiceVolume,
        effectiveBpm,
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
