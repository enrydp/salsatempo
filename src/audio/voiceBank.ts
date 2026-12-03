import { VOICE_LANG_META, VOICE_WORDS, type VoiceGender, type VoiceLang } from '../types';

export class VoiceBank {
  private buffers = new Map<string, AudioBuffer>();
  private loading = new Map<string, Promise<AudioBuffer | null>>();

  private key(lang: VoiceLang, gender: VoiceGender, beat: number): string {
    return `${lang}-${gender}-${beat}`;
  }

  async preloadVoice(ctx: AudioContext, lang: VoiceLang, gender: VoiceGender): Promise<void> {
    const tasks: Promise<AudioBuffer | null>[] = [];
    for (let beat = 1; beat <= 8; beat++) {
      tasks.push(this.loadSample(ctx, lang, gender, beat));
    }
    await Promise.all(tasks);
  }

  private async loadSample(
    ctx: AudioContext,
    lang: VoiceLang,
    gender: VoiceGender,
    beat: number
  ): Promise<AudioBuffer | null> {
    const k = this.key(lang, gender, beat);
    const existing = this.buffers.get(k);
    if (existing) return existing;

    const inflight = this.loading.get(k);
    if (inflight) return inflight;

    const promise = (async () => {
      try {
        const base = import.meta.env.BASE_URL || './';
        const response = await fetch(`${base}audio/${lang}/${gender}/${beat}.mp3`);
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

  /**
   * Plays a quick natural voice preview ("Uno" / "One") when switching voice or language.
   */
  async previewVoice(ctx: AudioContext, lang: VoiceLang, gender: VoiceGender, volume: number): Promise<void> {
    await this.loadSample(ctx, lang, gender, 1);
    this.playBeatVoice(ctx, lang, gender, 1, ctx.currentTime + 0.01, volume, 165, true);
  }

  /**
   * Schedules a studio-mastered spoken beat number with sub-millisecond Web Audio precision.
   * Returns the effective playback duration in seconds (used for mic self-voice gating).
   */
  playBeatVoice(
    ctx: AudioContext,
    lang: VoiceLang,
    gender: VoiceGender,
    beat: number,
    when: number,
    volume: number,
    bpm: number,
    isAccent: boolean
  ): number {
    const k = this.key(lang, gender, beat);
    const buffer = this.buffers.get(k);
    const beatDur = 60 / Math.max(60, bpm);

    if (buffer) {
      const source = ctx.createBufferSource();
      source.buffer = buffer;

      // Preserve natural vocal timber as much as possible; only gently tighten at fast tempos
      const maxAllowedDur = Math.max(0.22, beatDur * 0.94);
      let playbackRate = 1.0;
      if (buffer.duration > maxAllowedDur) {
        playbackRate = Math.min(1.22, buffer.duration / maxAllowedDur);
      } else if (bpm > 196) {
        playbackRate = Math.min(1.12, 1 + (bpm - 196) * 0.003);
      }
      source.playbackRate.setValueAtTime(playbackRate, when);

      const effectiveDur = Math.min(buffer.duration / playbackRate, beatDur * 0.96);

      const gain = ctx.createGain();
      const targetGain = Math.min(1.35, volume * (isAccent ? 1.1 : 0.96));
      gain.gain.setValueAtTime(targetGain, when);

      // Smooth 22ms tail fade so endings never clip or click
      const fadeStart = when + Math.max(0.06, effectiveDur - 0.022);
      gain.gain.setValueAtTime(targetGain, fadeStart);
      gain.gain.linearRampToValueAtTime(0.0001, when + effectiveDur + 0.008);

      source.connect(gain);
      gain.connect(ctx.destination);

      source.start(when);
      source.stop(when + effectiveDur + 0.015);
      return effectiveDur;
    }

    // Fallback to browser Web Speech API if buffer isn't decoded yet
    this.speakFallback(lang, beat, volume, bpm);
    return Math.min(0.28, beatDur * 0.75);
  }

  /**
   * Synthesizes a crisp wooden clave / rim click for optional rhythmic reinforcement.
   */
  playClaveClick(ctx: AudioContext, beat: number, when: number, volume: number, isAccent: boolean): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();

    const isOne = beat === 1;
    const isFive = beat === 5;
    const baseFreq = isOne ? 2550 : isFive ? 2150 : isAccent ? 1950 : 1450;
    const clickVol = Math.max(0.04, volume * (isOne ? 0.34 : isFive ? 0.28 : 0.16));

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

  private speakFallback(lang: VoiceLang, beat: number, volume: number, bpm: number): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      const word = VOICE_WORDS[lang][beat];
      if (!word) return;
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(word);
      utter.lang = VOICE_LANG_META[lang].speechCode;
      utter.volume = Math.min(1, volume);
      utter.rate = bpm > 180 ? 1.4 : 1.15;
      window.speechSynthesis.speak(utter);
    } catch {
      // Ignore speech fallback errors
    }
  }
}
