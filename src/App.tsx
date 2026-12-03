import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  Disc3,
  FileAudio,
  Lock,
  Mic,
  Minus,
  Music2,
  Pause,
  Play,
  Plus,
  Radio,
  Settings2,
  Square,
  Unlock,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import {
  clearCustomSamples,
  listCustomSampleBeats,
  saveCustomSample,
} from './audio/customVoiceStore';
import { SalsaEngine } from './audio/salsaEngine';
import {
  COUNT_MODES,
  VOICE_LANG_META,
  VOICE_WORDS,
  type CountMode,
  type EngineSnapshot,
  type InputSource,
  type VoiceGender,
  type VoiceLang,
} from './types';

const INITIAL_SNAPSHOT: EngineSnapshot = {
  isRunning: false,
  source: 'mic',
  listeningState: 'idle',
  currentBeat: 0,
  isSpokenBeat: false,
  bpm: 178,
  detectedBpm: null,
  confidence: 0,
  bpmLocked: false,
  inputLevel: 0,
  bassLevel: 0,
  phaseOffsetMs: 0,
  errorMessage: null,
  trackName: null,
  trackDuration: 0,
  trackPosition: 0,
  trackLoading: false,
  playbackRate: 1.0,
};

function formatTime(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

export default function App() {
  const engineRef = useRef<SalsaEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new SalsaEngine();
  }
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [snap, setSnap] = useState<EngineSnapshot>(INITIAL_SNAPSHOT);
  const [countMode, setCountMode] = useState<CountMode>('on1');
  const [language, setLanguage] = useState<VoiceLang>('it');
  const [voiceGender, setVoiceGender] = useState<VoiceGender>('f');
  const [source, setSource] = useState<InputSource>('mic');
  const [voiceVolume, setVoiceVolume] = useState<number>(1.0);
  const [musicVolume, setMusicVolume] = useState<number>(0.72);
  const [claveEnabled, setClaveEnabled] = useState<boolean>(false);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [recordedBeats, setRecordedBeats] = useState<number[]>([]);
  const [recordingBeat, setRecordingBeat] = useState<number | null>(null);
  const [recordError, setRecordError] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);

  const wakeLockRef = useRef<WakeLockSentinel | null>(null);

  useEffect(() => {
    void listCustomSampleBeats().then(setRecordedBeats);
  }, []);

  useEffect(() => {
    const engine = engineRef.current!;
    const unsubscribe = engine.subscribe(setSnap);
    return () => {
      unsubscribe();
      engine.stop();
    };
  }, []);

  // Keep phone screen awake while counting/listening/playing
  useEffect(() => {
    let active = true;
    const acquireWakeLock = async () => {
      if (!snap.isRunning || !('wakeLock' in navigator)) return;
      try {
        const lock = await navigator.wakeLock.request('screen');
        if (active) {
          wakeLockRef.current = lock;
        } else {
          void lock.release();
        }
      } catch {
        // Ignore unsupported wake lock
      }
    };

    const releaseWakeLock = () => {
      if (wakeLockRef.current) {
        void wakeLockRef.current.release();
        wakeLockRef.current = null;
      }
    };

    if (snap.isRunning) {
      void acquireWakeLock();
    } else {
      releaseWakeLock();
    }

    const onVisChange = () => {
      if (document.visibilityState === 'visible' && snap.isRunning) {
        void acquireWakeLock();
      }
    };
    document.addEventListener('visibilitychange', onVisChange);

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisChange);
      releaseWakeLock();
    };
  }, [snap.isRunning]);

  const modeInfo = COUNT_MODES[countMode];
  const langMeta = VOICE_LANG_META[language];

  const handleModeChange = (mode: CountMode) => {
    setCountMode(mode);
    engineRef.current?.setCountMode(mode);
  };

  const handleLangChange = (lang: VoiceLang) => {
    setLanguage(lang);
    void engineRef.current?.setLanguage(lang, true);
  };

  const handleGenderChange = (gender: VoiceGender) => {
    setVoiceGender(gender);
    void engineRef.current?.setVoiceGender(gender, true);
  };

  const handleRecordBeat = async (beat: number) => {
    if (recordingBeat !== null) {
      recorderRef.current?.stop();
      return;
    }
    setRecordError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
      setRecordError('Registrazione microfono non supportata su questo browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: BlobPart[] = [];
      const rec = new MediaRecorder(stream);
      recorderRef.current = rec;
      setRecordingBeat(beat);

      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        recorderRef.current = null;
        setRecordingBeat(null);
        try {
          const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
          const bytes = await blob.arrayBuffer();
          await saveCustomSample(beat, bytes);
          const updated = await listCustomSampleBeats();
          setRecordedBeats(updated);
          setVoiceGender('custom');
          void engineRef.current?.setVoiceGender('custom', false);
          await engineRef.current?.reloadCustomBeat(beat, true);
        } catch {
          setRecordError('Errore nel salvataggio della registrazione.');
        }
      };

      rec.start();
      // Auto-stop after 1.1s so the user just taps the number and says "Uno!"
      window.setTimeout(() => {
        if (rec.state === 'recording') {
          rec.stop();
        }
      }, 1100);
    } catch {
      setRecordingBeat(null);
      setRecordError('Permesso microfono negato per la registrazione.');
    }
  };

  const handleClearCustomVoice = async () => {
    await clearCustomSamples();
    engineRef.current?.invalidateAllCustomBeats();
    setRecordedBeats([]);
    if (voiceGender === 'custom') {
      handleGenderChange('m');
    }
  };

  const handleSourceChange = (nextSource: InputSource) => {
    setSource(nextSource);
    if (snap.isRunning) {
      if (nextSource === 'file' && !snap.trackName) {
        engineRef.current?.stop();
      } else {
        void engineRef.current?.start(nextSource);
      }
    }
  };

  const handleFileSelected = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSource('file');
    engineRef.current?.setCountMode(countMode);
    void engineRef.current?.setLanguage(language, false);
    void engineRef.current?.setVoiceGender(voiceGender, false);
    engineRef.current?.setVoiceVolume(voiceVolume);
    engineRef.current?.setMusicVolume(musicVolume);
    engineRef.current?.setClaveEnabled(claveEnabled);
    void engineRef.current?.loadAudioFile(file);
    // Reset input so choosing the same file again still triggers onChange
    e.target.value = '';
  };

  const triggerFilePicker = () => {
    fileInputRef.current?.click();
  };

  const handleVolumeChange = (val: number) => {
    setVoiceVolume(val);
    engineRef.current?.setVoiceVolume(val);
  };

  const handleMusicVolumeChange = (val: number) => {
    setMusicVolume(val);
    engineRef.current?.setMusicVolume(val);
  };

  const handleToggleClave = () => {
    const next = !claveEnabled;
    setClaveEnabled(next);
    engineRef.current?.setClaveEnabled(next);
  };

  const handleStart = () => {
    if (source === 'file' && !snap.trackName) {
      triggerFilePicker();
      return;
    }
    engineRef.current?.setCountMode(countMode);
    void engineRef.current?.setLanguage(language, false);
    void engineRef.current?.setVoiceGender(voiceGender, false);
    engineRef.current?.setVoiceVolume(voiceVolume);
    engineRef.current?.setMusicVolume(musicVolume);
    engineRef.current?.setClaveEnabled(claveEnabled);
    void engineRef.current?.start(source);
  };

  const handleStop = () => {
    engineRef.current?.stop(source === 'file');
  };

  const statusText = useMemo(() => {
    if (snap.trackLoading || snap.listeningState === 'analyzing') return 'Analisi ritmo MP3...';
    if (!snap.isRunning) {
      if (snap.listeningState === 'error') return 'Errore audio';
      if (source === 'file') return snap.trackName ? 'Brano pronto' : 'Carica un MP3';
      return source === 'mic' ? 'Pronto all\'ascolto' : 'Modalità pratica';
    }
    if (snap.source === 'file') return 'MP3 sincronizzato';
    if (snap.source === 'practice') return 'Conteggio attivo';
    if (snap.listeningState === 'locked') {
      return snap.bpmLocked ? 'Tempo bloccato' : 'Ritmo agganciato';
    }
    if (snap.listeningState === 'silence') return 'In attesa di musica...';
    return 'Ascolto ritmo...';
  }, [snap.isRunning, snap.listeningState, snap.source, snap.bpmLocked, snap.trackLoading, snap.trackName, source]);

  const isSecondHalf = snap.currentBeat >= 5;
  const isSpoken = snap.currentBeat > 0 && modeInfo.spokenBeats.includes(snap.currentBeat);
  const currentWord =
    snap.trackLoading
      ? 'ANALISI...'
      : snap.currentBeat === 0
        ? source === 'mic'
          ? 'ASCOLTA'
          : source === 'file'
            ? 'MP3'
            : 'PRATICA'
        : isSpoken
          ? VOICE_WORDS[language][snap.currentBeat]
          : 'PAUSA';

  const dialRingClass = useMemo(() => {
    if (!snap.isRunning || snap.currentBeat === 0) return 'dial-ring';
    if (!isSpoken) return 'dial-ring beat-pause';
    return isSecondHalf ? 'dial-ring beat-hit-second' : 'dial-ring beat-hit-first';
  }, [snap.isRunning, snap.currentBeat, isSpoken, isSecondHalf]);

  const dialNumClass = useMemo(() => {
    if (!snap.isRunning || snap.currentBeat === 0) return 'dial-number muted';
    if (!isSpoken) return 'dial-number muted';
    return isSecondHalf ? 'dial-number second-half' : 'dial-number first-half';
  }, [snap.isRunning, snap.currentBeat, isSpoken, isSecondHalf]);

  const glowScale = 1 + snap.inputLevel * 0.24 + (isSpoken ? 0.1 : 0);
  const glowOpacity = snap.isRunning
    ? Math.min(0.95, 0.22 + snap.inputLevel * 0.55 + (isSpoken ? 0.28 : 0))
    : 0.18;

  const effectiveBpm = source === 'file' ? Math.round(snap.bpm * snap.playbackRate) : snap.bpm;

  return (
    <main className="app-shell">
      {/* Hidden native audio file picker */}
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg"
        style={{ display: 'none' }}
        onChange={handleFileSelected}
      />

      {/* Top Bar — clean & spacious so Settings button is never clipped */}
      <header className="top-bar">
        <div className="brand">
          <div className="brand-mark">1</div>
          <div className="brand-text">
            <span className="brand-title">SalsaTempo</span>
            <span className="status-row">
              <span className={`status-dot ${snap.listeningState}`} />
              {statusText}
            </span>
          </div>
        </div>

        <div className="header-actions">
          <button
            type="button"
            className={`icon-btn ${claveEnabled ? 'active' : ''}`}
            onClick={handleToggleClave}
            aria-label="Attiva click clave"
            title={claveEnabled ? 'Click Clave attivo' : 'Attiva click Clave'}
          >
            <Music2 size={16} />
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={() => setSettingsOpen(true)}
            aria-label="Impostazioni"
            title="Impostazioni, volume e registra voce"
          >
            <Settings2 size={18} />
          </button>
        </div>
      </header>

      {/* Dedicated Voice & Language Bar — always visible & clear */}
      <section className="voice-bar" aria-label="Lingua e scelta voce">
        <div className="lang-group" role="group" aria-label="Lingua voce">
          {(['it', 'es', 'en'] as VoiceLang[]).map((l) => (
            <button
              key={l}
              type="button"
              className={`lang-btn ${language === l ? 'active' : ''}`}
              onClick={() => handleLangChange(l)}
            >
              {l.toUpperCase()}
            </button>
          ))}
        </div>

        <div className="gender-group" role="group" aria-label="Scelta voce">
          <button
            type="button"
            className={`gender-btn ${voiceGender === 'f' ? 'active' : ''}`}
            onClick={() => handleGenderChange('f')}
            title={`Voce Donna (${langMeta.voices.f})`}
          >
            Donna
          </button>
          <button
            type="button"
            className={`gender-btn ${voiceGender === 'm' ? 'active' : ''}`}
            onClick={() => handleGenderChange('m')}
            title={`Voce Uomo (${langMeta.voices.m})`}
          >
            Uomo
          </button>
          <button
            type="button"
            className={`gender-btn ${voiceGender === 'custom' ? 'active' : ''}`}
            onClick={() => {
              if (recordedBeats.length === 0) {
                setSettingsOpen(true);
              } else {
                handleGenderChange('custom');
              }
            }}
            title={recordedBeats.length > 0 ? 'Usa la tua voce registrata' : 'Registra la tua voce'}
          >
            Mia
          </button>
        </div>
      </section>

      {/* Counting Style Selector */}
      <section className="mode-tabs" role="tablist" aria-label="Stile di conteggio">
        {(['on1', 'on2', 'all'] as CountMode[]).map((m) => {
          const info = COUNT_MODES[m];
          const active = countMode === m;
          return (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={active}
              className={`mode-tab ${active ? 'active' : ''}`}
              onClick={() => handleModeChange(m)}
            >
              <span className="mode-tab-main">
                {m === 'on1' ? '1·2·3 — 5·6·7' : m === 'on2' ? '2·3 — 6·7' : '1 — 8'}
              </span>
              <span className="mode-tab-sub">{info.shortLabel}</span>
            </button>
          );
        })}
      </section>

      {/* Error Message */}
      {snap.errorMessage && (
        <div className="error-banner" role="alert">
          <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>{snap.errorMessage}</span>
        </div>
      )}

      {/* Main Beat Dial + 8-Step Strip */}
      <section className="stage">
        <div className="dial-wrap">
          <div
            className={`dial-glow ${isSecondHalf ? 'second-half' : ''}`}
            style={{
              transform: `scale(${glowScale.toFixed(3)})`,
              opacity: glowOpacity,
            }}
          />
          <div className={dialRingClass}>
            <span className={dialNumClass}>{snap.currentBeat === 0 ? '—' : snap.currentBeat}</span>
            <span className="dial-word">{currentWord}</span>
            <span className="dial-hint">
              {snap.isRunning && snap.source === 'mic' && snap.listeningState === 'listening'
                ? 'Tocca "Segna 1" sul primo battito'
                : `${voiceGender === 'custom' ? 'La mia voce' : langMeta.voices[voiceGender]} · ${modeInfo.shortLabel}`}
            </span>
          </div>
        </div>

        <div className="beat-strip" aria-label="Sequenza 8 tempi">
          {[1, 2, 3, 4].map((beat) => {
            const spoken = modeInfo.spokenBeats.includes(beat);
            const active = snap.currentBeat === beat;
            const cls = [
              'beat-cell',
              !spoken ? 'pause-slot' : '',
              active ? (spoken ? 'active-first' : 'active-pause') : '',
            ]
              .filter(Boolean)
              .join(' ');
            return (
              <div key={beat} className={cls}>
                {beat}
              </div>
            );
          })}
          <div className="beat-divider" />
          {[5, 6, 7, 8].map((beat) => {
            const spoken = modeInfo.spokenBeats.includes(beat);
            const active = snap.currentBeat === beat;
            const cls = [
              'beat-cell',
              !spoken ? 'pause-slot' : '',
              active ? (spoken ? 'active-second' : 'active-pause') : '',
            ]
              .filter(Boolean)
              .join(' ');
            return (
              <div key={beat} className={cls}>
                {beat}
              </div>
            );
          })}
        </div>
      </section>

      {/* MP3 Track Bar (visible when MP3 source is active) */}
      {source === 'file' && (
        <section>
          {!snap.trackName ? (
            <button type="button" className="track-empty" onClick={triggerFilePicker}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <FileAudio size={20} color="#ffb830" />
                <div>
                  <div className="track-empty-title">Scegli una salsa MP3 / WAV / M4A</div>
                  <div className="track-empty-sub">Analizza BPM e sincronizza la voce in locale</div>
                </div>
              </div>
              <Upload size={17} color="#ffb830" />
            </button>
          ) : (
            <div className="track-card">
              <div className="track-top">
                <Disc3 size={15} color="#ffb830" style={{ flexShrink: 0 }} />
                <span className="track-title" title={snap.trackName}>
                  {snap.trackName}
                </span>

                <div className="speed-pills" title="Velocità riproduzione per esercitarti">
                  {[0.8, 0.9, 1.0].map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      className={`speed-btn ${Math.abs(snap.playbackRate - rate) < 0.01 ? 'active' : ''}`}
                      onClick={() => engineRef.current?.setPlaybackRate(rate)}
                    >
                      {rate === 1 ? '1×' : `${rate}×`}
                    </button>
                  ))}
                </div>

                <button type="button" className="track-change-btn" onClick={triggerFilePicker}>
                  <Upload size={11} />
                  Cambia
                </button>
              </div>

              <div className="scrubber-row">
                <span className="time-label">{formatTime(snap.trackPosition)}</span>
                <input
                  type="range"
                  className="scrubber"
                  min={0}
                  max={Math.max(1, snap.trackDuration)}
                  step={0.25}
                  value={snap.trackPosition}
                  onChange={(e) => engineRef.current?.seekTrack(parseFloat(e.target.value))}
                  aria-label="Posizione brano"
                />
                <span className="time-label" style={{ textAlign: 'right' }}>
                  {formatTime(snap.trackDuration)}
                </span>
              </div>
            </div>
          )}
        </section>
      )}

      {/* BPM & Input Source Controls */}
      <section className="tempo-card">
        <div className="tempo-top">
          <div className="bpm-controls">
            <button
              type="button"
              className="step-btn"
              onClick={() => engineRef.current?.adjustBpm(-1)}
              aria-label="Riduci BPM"
            >
              <Minus size={16} />
            </button>
            <div className="bpm-readout">
              <div className="bpm-value">{effectiveBpm}</div>
              <div className="bpm-unit">BPM</div>
            </div>
            <button
              type="button"
              className="step-btn"
              onClick={() => engineRef.current?.adjustBpm(1)}
              aria-label="Aumenta BPM"
            >
              <Plus size={16} />
            </button>
          </div>

          <div className="tempo-pills">
            <button
              type="button"
              className="pill-btn"
              onClick={() => engineRef.current?.tapTempo()}
              title="Batti a tempo per impostare i BPM manualmente"
            >
              TAP
            </button>
            <button
              type="button"
              className={`pill-btn ${snap.bpmLocked ? 'locked' : 'auto-active'}`}
              onClick={() => engineRef.current?.toggleBpmLock()}
              title={snap.bpmLocked ? 'Sblocca auto-BPM dal microfono' : 'Blocca il BPM attuale'}
            >
              {snap.bpmLocked ? <Lock size={13} /> : <Unlock size={13} />}
              {snap.bpmLocked ? 'Fisso' : 'Auto'}
            </button>
          </div>
        </div>

        <div className="source-row">
          <div className="source-switch" role="group" aria-label="Sorgente">
            <button
              type="button"
              className={`source-opt ${source === 'mic' ? 'active' : ''}`}
              onClick={() => handleSourceChange('mic')}
            >
              <Mic size={12} />
              Mic
            </button>
            <button
              type="button"
              className={`source-opt ${source === 'file' ? 'active' : ''}`}
              onClick={() => handleSourceChange('file')}
            >
              <FileAudio size={12} />
              MP3
            </button>
            <button
              type="button"
              className={`source-opt ${source === 'practice' ? 'active' : ''}`}
              onClick={() => handleSourceChange('practice')}
            >
              <Radio size={12} />
              Pratica
            </button>
          </div>

          <div className="mic-meter" title="Livello audio">
            <span>{source === 'practice' ? 'Off' : 'Audio'}</span>
            <div className="meter-bar">
              <div
                className="meter-fill"
                style={{ width: `${Math.round((source === 'practice' ? 0 : snap.inputLevel) * 100)}%` }}
              />
            </div>
          </div>
        </div>
      </section>

      {/* Bottom Action Dock */}
      <section className="action-dock">
        {!snap.isRunning ? (
          <button
            type="button"
            className="primary-cta"
            onClick={handleStart}
            disabled={snap.trackLoading}
          >
            {source === 'mic' ? (
              <>
                <Mic size={22} />
                ASCOLTA SALSA
              </>
            ) : source === 'file' ? (
              snap.trackName ? (
                <>
                  <Play size={22} fill="currentColor" />
                  {snap.trackPosition > 1 ? 'RIPRENDI BRANO' : 'AVVIA BRANO'}
                </>
              ) : (
                <>
                  <Upload size={22} />
                  CARICA BRANO MP3
                </>
              )
            ) : (
              <>
                <Radio size={22} />
                AVVIA CONTEGGIO
              </>
            )}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="primary-cta mark-one"
              onClick={() => engineRef.current?.markBeatOne()}
            >
              <span>SEGNA 1</span>
              <span className="primary-cta-sub">Tocca sull&apos;1 della musica per sincronizzare</span>
            </button>

            <div className="fine-controls">
              <button
                type="button"
                className="fine-btn flip"
                onClick={() => engineRef.current?.flipOneFive()}
                title="Scambia il tempo 1 con il 5"
              >
                <ArrowLeftRight size={15} />
                <span>1 ↔ 5</span>
              </button>

              <button
                type="button"
                className="fine-btn"
                onClick={() => engineRef.current?.nudgePhase(-25)}
                title="Anticipa leggermente la voce"
              >
                <span>-25 ms</span>
                <span className="fine-sub">Anticipa</span>
              </button>

              <button
                type="button"
                className="fine-btn"
                onClick={() => engineRef.current?.nudgePhase(25)}
                title="Ritarda leggermente la voce"
              >
                <span>+25 ms</span>
                <span className="fine-sub">Ritarda</span>
              </button>

              <button
                type="button"
                className="fine-btn stop"
                onClick={handleStop}
                aria-label={source === 'file' ? 'Pausa' : 'Ferma'}
              >
                {source === 'file' ? <Pause size={15} fill="currentColor" /> : <Square size={15} fill="currentColor" />}
                <span>{source === 'file' ? 'Pausa' : 'Stop'}</span>
              </button>
            </div>
          </>
        )}
      </section>

      {/* Settings & Voice Picker Sheet */}
      {settingsOpen && (
        <div className="sheet-backdrop" onClick={() => setSettingsOpen(false)}>
          <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-header">
              <span className="sheet-title">Voce, Audio &amp; Guida</span>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setSettingsOpen(false)}
                aria-label="Chiudi"
              >
                <X size={17} />
              </button>
            </div>

            {/* Voice Selection with Natural Rhythmic Voices + Custom Recorder */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="setting-label" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                Voce Contatempo ({langMeta.label}) — tocca per anteprima
              </span>
              <div className="voice-picker-grid">
                <button
                  type="button"
                  className={`voice-choice ${voiceGender === 'f' ? 'active' : ''}`}
                  onClick={() => handleGenderChange('f')}
                >
                  <span className="voice-choice-title">Donna</span>
                  <span className="voice-choice-sub">{langMeta.voices.f}</span>
                </button>
                <button
                  type="button"
                  className={`voice-choice ${voiceGender === 'm' ? 'active' : ''}`}
                  onClick={() => handleGenderChange('m')}
                >
                  <span className="voice-choice-title">Uomo</span>
                  <span className="voice-choice-sub">{langMeta.voices.m}</span>
                </button>
                <button
                  type="button"
                  className={`voice-choice ${voiceGender === 'custom' ? 'active' : ''}`}
                  onClick={() => handleGenderChange('custom')}
                >
                  <span className="voice-choice-title">La mia</span>
                  <span className="voice-choice-sub">
                    {recordedBeats.length > 0 ? `${recordedBeats.length}/8 registrati` : 'Registra qui'}
                  </span>
                </button>
              </div>
            </div>

            {/* Custom Voice Recorder */}
            <div className="recorder-box">
              <div className="recorder-head">
                <div className="setting-info">
                  <span className="setting-label" style={{ fontSize: 13 }}>
                    Registra la tua voce (1–8)
                  </span>
                  <span className="setting-desc">
                    Tocca un numero e pronuncialo subito (1 secondo)
                  </span>
                </div>
                {recordedBeats.length > 0 && (
                  <button type="button" className="clear-rec-btn" onClick={() => void handleClearCustomVoice()}>
                    Cancella
                  </button>
                )}
              </div>

              {recordError && (
                <div style={{ fontSize: 11, color: '#ff8da1' }}>{recordError}</div>
              )}

              <div className="recorder-grid">
                {[1, 2, 3, 4, 5, 6, 7, 8].map((b) => {
                  const isRec = recordingBeat === b;
                  const hasSample = recordedBeats.includes(b);
                  return (
                    <button
                      key={b}
                      type="button"
                      className={`rec-beat-btn ${isRec ? 'recording' : hasSample ? 'recorded' : ''}`}
                      onClick={() => void handleRecordBeat(b)}
                    >
                      <span>{isRec ? '● REC' : b}</span>
                      <span className="rec-beat-sub">
                        {isRec ? 'Parla!' : hasSample ? 'Salvato' : VOICE_WORDS[language][b]}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="setting-row">
              <div className="setting-info">
                <span className="setting-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Volume2 size={15} /> Volume voce ({Math.round(voiceVolume * 100)}%)
                </span>
                <span className="setting-desc">Bilancia la voce che conta i tempi</span>
              </div>
              <input
                type="range"
                className="slider"
                min={0}
                max={1.25}
                step={0.05}
                value={voiceVolume}
                onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
              />
            </div>

            <div className="setting-row">
              <div className="setting-info">
                <span className="setting-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <FileAudio size={15} /> Volume musica MP3 ({Math.round(musicVolume * 100)}%)
                </span>
                <span className="setting-desc">Abbassa leggermente il brano per sentire meglio la voce</span>
              </div>
              <input
                type="range"
                className="slider"
                min={0}
                max={1.0}
                step={0.05}
                value={musicVolume}
                onChange={(e) => handleMusicVolumeChange(parseFloat(e.target.value))}
              />
            </div>

            <div className="setting-row">
              <div className="setting-info">
                <span className="setting-label">Click Clave / Legnetto</span>
                <span className="setting-desc">Aggiunge un leggero tic ritmico su ogni battito</span>
              </div>
              <button
                type="button"
                className={`toggle-switch ${claveEnabled ? 'on' : ''}`}
                onClick={handleToggleClave}
                aria-pressed={claveEnabled}
              >
                <span className="toggle-knob" />
              </button>
            </div>

            <div className="tips-box">
              <strong>Consigli rapidi per la Salsa:</strong>
              <ul>
                <li>
                  <strong>Modalità MP3:</strong> carica una tua canzone salsa per avere rilevamento BPM ultra-preciso, rallentatore <strong>0.8× / 0.9×</strong> e sincronizzazione perfetta anche saltando avanti nel brano.
                </li>
                <li>
                  <strong>Segna 1 &amp; 1 ↔ 5:</strong> tocca <strong>SEGNA 1</strong> sul primo battito della canzone (o <strong>1 ↔ 5</strong> se è invertito di mezza battuta) — resta salvato su tutto il brano!
                </li>
              </ul>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
