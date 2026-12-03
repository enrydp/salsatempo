import { getVoiceOption, VOICE_WORDS, type VoiceId } from '../types';
import { loadCustomSample, trimAndNormalizeBuffer } from './customVoiceStore';

interface ActiveVoice {
  source: AudioBufferSourceNode;
  gain: GainNode;
  endTime: number;
}

export class VoiceBank {
  private buffers = new Map<string, AudioBuffer>();
  private loading = new Map<string, Promise<AudioBuffer | null>>();
  private activeVoice: ActiveVoice | null = null;
  private previewTimers: number[] = [];

  private key(voiceId: VoiceId, beat: number): string {
    return `${voiceId}-${beat}`;
  }

  invalidateCustomBeat(beat?: number): void {
    if (beat !== undefined) {
      this.buffers.delete(`custom-${beat}`);
    } else {
      for (let b = 1; b <= 8; b++) this.buffers.delete(`custom-${b}`);
    }
  }

  async preloadVoice(ctx: AudioContext, voiceId: VoiceId): Promise<void> {
    const tasks: Promise<AudioBuffer | null>[] = [];
    for (let beat = 1; beat <= 8; beat++) {
      tasks.push(this.loadSample(ctx, voiceId, beat));
      if (voiceId === 'custom') {
        tasks.push(this.loadSample(ctx, 'it-giuseppe', beat));
      }
    }
    await Promise.all(tasks);
  }

  private async loadSample(ctx: AudioContext, voiceId: VoiceId, beat: number): Promise<AudioBuffer | null> {
    const k = this.key(voiceId, beat);
    const existing = this.buffers.get(k);
    if (existing) return existing;

    const inflight = this.loading.get(k);
    if (inflight) return inflight;

    const promise = (async () => {
      try {
        if (voiceId === 'custom') {
          const rawBytes = await loadCustomSample(beat);
          if (!rawBytes) return null;
          const decoded = await ctx.decodeAudioData(rawBytes.slice(0));
          const clean = trimAndNormalizeBuffer(ctx, decoded);
          this.buffers.set(k, clean);
          return clean;
        }

        const base = import.meta.env.BASE_URL || './';
        const response = await fetch(`${base}audio/voices/${voiceId}/${beat}.mp3`);
        if (!response.ok) return null;
        const arrayBuffer = await response.arrayBuffer();
        const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
        this.buffers.set(k, audioBuffer);
        return audioBuffer;
      } catch {
        return null;
      } finally {
        this.loading.delete(k);
      }
    })();

    this.loading.set(k, promise);
    return promise;
  }

  stopPreview(): void {
    this.previewTimers.forEach((id) => clearTimeout(id));
    this.previewTimers = [];
  }

  /**
   * Plays a crisp rhythmic "1 · 2 · 3" salsa preview so the user can genuinely hear
   * how a voice counts before selecting it.
   */
  async previewSalsaCount(ctx: AudioContext, voiceId: VoiceId, volume: number): Promise<void> {
    this.stopPreview();
    await Promise.all([
      this.loadSample(ctx, voiceId, 1),
      this.loadSample(ctx, voiceId, 2),
      this.loadSample(ctx, voiceId, 3),
    ]);
    const stepMs = 365; // ~164 BPM pleasant salsa audition tempo
    [1, 2, 3].forEach((beat, idx) => {
      const id = window.setTimeout(() => {
        this.playBeatVoice(ctx, voiceId, beat, ctx.currentTime + 0.01, volume, 164, beat === 1);
      }, idx * stepMs);
      this.previewTimers.push(id);
    });
  }

  async previewSingleBeat(ctx: AudioContext, voiceId: VoiceId, beat: number, volume: number): Promise<void> {
    this.stopPreview();
    await this.loadSample(ctx, voiceId, beat);
    this.playBeatVoice(ctx, voiceId, beat, ctx.currentTime + 0.01, volume, 165, true);
  }

  /**
   * Schedules a natural, un-pitch-shifted spoken beat number with sub-millisecond Web Audio precision.
   * NEVER alters pitch (playbackRate is always 1.0) and NEVER chops syllables mid-word.
   */
  playBeatVoice(
    ctx: AudioContext,
    voiceId: VoiceId,
    beat: number,
    when: number,
    volume: number,
    _bpm: number,
    isAccent: boolean
  ): number {
    let buffer = this.buffers.get(this.key(voiceId, beat));
    if (!buffer && voiceId === 'custom') {
      buffer = this.buffers.get(this.key('it-giuseppe', beat));
    }

    if (buffer) {
      if (this.activeVoice && this.activeVoice.endTime > when) {
        try {
          const prev = this.activeVoice;
          const fadeAt = Math.max(ctx.currentTime, when - 0.005);
          prev.gain.gain.cancelScheduledValues(fadeAt);
          prev.gain.gain.setTargetAtTime(0.0001, fadeAt, 0.008);
          prev.source.stop(fadeAt + 0.035);
        } catch {
          // ignore
        }
      }

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.setValueAtTime(1.0, when);

      const gain = ctx.createGain();
      const targetGain = Math.min(1.25, volume * (isAccent ? 1.06 : 0.96));
      gain.gain.setValueAtTime(targetGain, when);

      source.connect(gain);
      gain.connect(ctx.destination);

      const endTime = when + buffer.duration;
      source.start(when);
      this.activeVoice = { source, gain, endTime };
      return buffer.duration;
    }

    this.speakFallback(voiceId, beat, volume);
    return 0.28;
  }

  playClaveClick(ctx: AudioContext, beat: number, when: number, volume: number, isAccent: boolean): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();

    const isOne = beat === 1;
    const isFive = beat === 5;
    const baseFreq = isOne ? 2550 : isFive ? 2150 : isAccent ? 1950 : 1450;
    const clickVol = Math.max(0.04, volume * (isOne ? 0.32 : isFive ? 0.26 : 0.14));

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(baseFreq, when);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.65, when + 0.032);

    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(baseFreq, when);
    filter.Q.setValueAtTime(4.5, when);

    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.linearRampToValueAtTime(clickVol, when + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.042);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    osc.start(when);
    osc.stop(when + 0.05);
  }

  private speakFallback(voiceId: VoiceId, beat: number, volume: number): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      const opt = getVoiceOption(voiceId);
      const word = VOICE_WORDS[opt.lang][beat];
      if (!word) return;
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(word);
      utter.lang = opt.lang === 'es' ? 'es-ES' : opt.lang === 'en' ? 'en-US' : 'it-IT';
      utter.volume = Math.min(1, volume);
      utter.rate = 1.15;
      window.speechSynthesis.speak(utter);
    } catch {
      // ignore
    }
  }
}
