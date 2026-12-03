import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  Check,
  ChevronDown,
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
  getVoiceOption,
  VOICE_CATALOG,
  VOICE_WORDS,
  type CountMode,
  type EngineSnapshot,
  type InputSource,
  type VoiceId,
  type VoiceLang,
} from './types';

const VOICE_STORAGE_KEY = 'salsatempo-voice-id';

function loadSavedVoiceId(): VoiceId {
  try {
    const raw = localStorage.getItem(VOICE_STORAGE_KEY) as VoiceId | null;
    if (raw === 'custom' || VOICE_CATALOG.some((v) => v.id === raw)) {
      return raw as VoiceId;
    }
  } catch {
    // ignore storage errors
  }
  return 'it-giuseppe';
}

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
  const [voiceId, setVoiceId] = useState<VoiceId>(() => loadSavedVoiceId());
  const [voicePickerOpen, setVoicePickerOpen] = useState<boolean>(false);
  const [voiceFilter, setVoiceFilter] = useState<'all' | VoiceLang>('all');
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
    void engine.setVoiceId(voiceId, false);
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
  const activeVoice = getVoiceOption(voiceId);

  const handleModeChange = (mode: CountMode) => {
    setCountMode(mode);
    engineRef.current?.setCountMode(mode);
  };

  const handleSelectVoice = (nextId: VoiceId, closePicker = false) => {
    setVoiceId(nextId);
    try {
      localStorage.setItem(VOICE_STORAGE_KEY, nextId);
    } catch {
      // ignore
    }
    void engineRef.current?.setVoiceId(nextId, true);
    if (closePicker) {
      setVoicePickerOpen(false);
    }
  };

  const handlePreviewVoice = (id: VoiceId) => {
    void engineRef.current?.previewVoiceId(id);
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
          setVoiceId('custom');
          try {
            localStorage.setItem(VOICE_STORAGE_KEY, 'custom');
          } catch {
            // ignore
          }
          void engineRef.current?.setVoiceId('custom', false);
          await engineRef.current?.reloadCustomBeat(beat, true);
        } catch {
          setRecordError('Errore nel salvataggio della registrazione.');
        }
      };

      rec.start();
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
    if (voiceId === 'custom') {
      handleSelectVoice('it-giuseppe', false);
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
    void engineRef.current?.setVoiceId(voiceId, false);
    engineRef.current?.setVoiceVolume(voiceVolume);
    engineRef.current?.setMusicVolume(musicVolume);
    engineRef.current?.setClaveEnabled(claveEnabled);
    void engineRef.current?.loadAudioFile(file);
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
    void engineRef.current?.setVoiceId(voiceId, false);
    engineRef.current?.setVoiceVolume(voiceVolume);
    engineRef.current?.setMusicVolume(musicVolume);
    engineRef.current?.setClaveEnabled(claveEnabled);
    void engineRef.current?.start(source);
  };

  const handleStop = () => {
    engineRef.current?.stop(source === 'file');
  };

  const filteredVoices = useMemo(() => {
    if (voiceFilter === 'all') return VOICE_CATALOG;
    return VOICE_CATALOG.filter((v) => v.lang === voiceFilter);
  }, [voiceFilter]);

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
          ? VOICE_WORDS[activeVoice.lang][snap.currentBeat]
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

      {/* Top Bar — clean & spacious */}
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
            title="Impostazioni, volumi e registra voce"
          >
            <Settings2 size={18} />
          </button>
        </div>
      </header>

      {/* Clickable Voice Selector Bar — opens the full 12+ Voice List */}
      <button
        type="button"
        className="voice-bar"
        onClick={() => setVoicePickerOpen(true)}
        aria-label="Apri elenco voci"
      >
        <div className="voice-bar-left">
          <Volume2 size={16} color="#ff5436" style={{ flexShrink: 0 }} />
          <span className="voice-bar-name">{activeVoice.name}</span>
          <span className="voice-bar-tag">
            {voiceId === 'custom' ? 'TUA' : `${activeVoice.lang.toUpperCase()} · ${activeVoice.genderLabel}`}
          </span>
        </div>
        <span className="voice-bar-cta">
          Elenco voci
          <ChevronDown size={14} />
        </span>
      </button>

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
                : `${activeVoice.name} · ${modeInfo.shortLabel}`}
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

      {/* MP3 Track Bar */}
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

      {/* Interactive Voice List Picker Sheet (12 voices + Custom Voice) */}
      {voicePickerOpen && (
        <div className="sheet-backdrop" onClick={() => setVoicePickerOpen(false)}>
          <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-header">
              <span className="sheet-title">Elenco Voci ({VOICE_CATALOG.length} + tua)</span>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setVoicePickerOpen(false)}
                aria-label="Chiudi elenco voci"
              >
                <X size={17} />
              </button>
            </div>

            <div className="voice-filter-tabs" role="tablist" aria-label="Filtra per lingua">
              {(
                [
                  ['all', 'Tutte (12)'],
                  ['it', 'Italiano'],
                  ['es', 'Spagnolo'],
                  ['en', 'Inglese'],
                ] as const
              ).map(([code, label]) => (
                <button
                  key={code}
                  type="button"
                  role="tab"
                  aria-selected={voiceFilter === code}
                  className={`voice-filter-tab ${voiceFilter === code ? 'active' : ''}`}
                  onClick={() => setVoiceFilter(code)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="voice-list">
              {filteredVoices.map((v) => {
                const selected = voiceId === v.id;
                return (
                  <div key={v.id} className={`voice-row ${selected ? 'selected' : ''}`}>
                    <button
                      type="button"
                      className="voice-row-main"
                      onClick={() => handleSelectVoice(v.id, true)}
                    >
                      <span className="voice-row-check">
                        <Check size={13} strokeWidth={3} />
                      </span>
                      <span className="voice-row-info">
                        <span className="voice-row-title">
                          {v.name}
                          <span className="voice-row-lang">{v.lang}</span>
                        </span>
                        <span className="voice-row-sub">
                          {v.genderLabel} · {v.style}
                        </span>
                      </span>
                    </button>

                    <button
                      type="button"
                      className="voice-preview-btn"
                      onClick={() => handlePreviewVoice(v.id)}
                      title={`Ascolta anteprima 1-2-3 di ${v.name}`}
                    >
                      <Play size={11} fill="currentColor" />
                      Prova
                    </button>
                  </div>
                );
              })}

              {/* Custom Recorded Voice row */}
              <div className={`voice-row ${voiceId === 'custom' ? 'selected' : ''}`}>
                <button
                  type="button"
                  className="voice-row-main"
                  onClick={() => {
                    if (recordedBeats.length === 0) {
                      setVoicePickerOpen(false);
                      setSettingsOpen(true);
                    } else {
                      handleSelectVoice('custom', true);
                    }
                  }}
                >
                  <span className="voice-row-check">
                    <Check size={13} strokeWidth={3} />
                  </span>
                  <span className="voice-row-info">
                    <span className="voice-row-title">
                      La mia voce
                      <span className="voice-row-lang">REC</span>
                    </span>
                    <span className="voice-row-sub">
                      {recordedBeats.length > 0
                        ? `${recordedBeats.length}/8 tempi registrati dal microfono`
                        : 'Tocca per registrare la tua voce (1–8)'}
                    </span>
                  </span>
                </button>

                <button
                  type="button"
                  className="voice-preview-btn"
                  onClick={() => {
                    setVoicePickerOpen(false);
                    setSettingsOpen(true);
                  }}
                >
                  <Mic size={11} />
                  {recordedBeats.length > 0 ? 'Modifica' : 'Registra'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Settings & Custom Recorder Sheet */}
      {settingsOpen && (
        <div className="sheet-backdrop" onClick={() => setSettingsOpen(false)}>
          <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-header">
              <span className="sheet-title">Impostazioni &amp; Registra Voce</span>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setSettingsOpen(false)}
                aria-label="Chiudi"
              >
                <X size={17} />
              </button>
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

              {recordError && <div style={{ fontSize: 11, color: '#ff8da1' }}>{recordError}</div>}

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
                        {isRec ? 'Parla!' : hasSample ? 'Salvato' : VOICE_WORDS[activeVoice.lang][b]}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
