import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  Lock,
  Mic,
  Minus,
  Music2,
  Plus,
  Radio,
  Settings2,
  Square,
  Unlock,
  Volume2,
  X,
} from 'lucide-react';
import { SalsaEngine } from './audio/salsaEngine';
import {
  COUNT_MODES,
  VOICE_WORDS,
  type CountMode,
  type EngineSnapshot,
  type InputSource,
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
};

export default function App() {
  const engineRef = useRef<SalsaEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new SalsaEngine();
  }

  const [snap, setSnap] = useState<EngineSnapshot>(INITIAL_SNAPSHOT);
  const [countMode, setCountMode] = useState<CountMode>('on1');
  const [language, setLanguage] = useState<VoiceLang>('it');
  const [source, setSource] = useState<InputSource>('mic');
  const [voiceVolume, setVoiceVolume] = useState<number>(0.95);
  const [claveEnabled, setClaveEnabled] = useState<boolean>(false);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);

  const wakeLockRef = useRef<WakeLockSentinel | null>(null);

  useEffect(() => {
    const engine = engineRef.current!;
    const unsubscribe = engine.subscribe(setSnap);
    return () => {
      unsubscribe();
      engine.stop();
    };
  }, []);

  // Keep phone screen awake while counting/listening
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
        // WakeLock may fail on battery saver or unsupported browsers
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

  const handleModeChange = (mode: CountMode) => {
    setCountMode(mode);
    engineRef.current?.setCountMode(mode);
  };

  const handleLangChange = (lang: VoiceLang) => {
    setLanguage(lang);
    void engineRef.current?.setLanguage(lang);
  };

  const handleSourceChange = (nextSource: InputSource) => {
    setSource(nextSource);
    if (snap.isRunning) {
      void engineRef.current?.start(nextSource);
    }
  };

  const handleVolumeChange = (val: number) => {
    setVoiceVolume(val);
    engineRef.current?.setVoiceVolume(val);
  };

  const handleToggleClave = () => {
    const next = !claveEnabled;
    setClaveEnabled(next);
    engineRef.current?.setClaveEnabled(next);
  };

  const handleStart = () => {
    engineRef.current?.setCountMode(countMode);
    void engineRef.current?.setLanguage(language);
    engineRef.current?.setVoiceVolume(voiceVolume);
    engineRef.current?.setClaveEnabled(claveEnabled);
    void engineRef.current?.start(source);
  };

  const handleStop = () => {
    engineRef.current?.stop();
  };

  const statusText = useMemo(() => {
    if (!snap.isRunning) {
      if (snap.listeningState === 'error') return 'Errore microfono';
      return source === 'mic' ? 'Pronto all\'ascolto' : 'Modalità pratica';
    }
    if (snap.source === 'practice') return 'Conteggio attivo';
    if (snap.listeningState === 'locked') {
      return snap.bpmLocked ? 'Tempo bloccato' : 'Ritmo agganciato';
    }
    if (snap.listeningState === 'silence') return 'In attesa di musica...';
    return 'Ascolto ritmo...';
  }, [snap.isRunning, snap.listeningState, snap.source, snap.bpmLocked, source]);

  const isSecondHalf = snap.currentBeat >= 5;
  const isSpoken = snap.currentBeat > 0 && modeInfo.spokenBeats.includes(snap.currentBeat);
  const currentWord =
    snap.currentBeat === 0
      ? source === 'mic'
        ? 'ASCOLTA'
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
  const glowOpacity = snap.isRunning ? Math.min(0.95, 0.22 + snap.inputLevel * 0.55 + (isSpoken ? 0.28 : 0)) : 0.18;

  return (
    <main className="app-shell">
      {/* Top Bar */}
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
            title="Impostazioni e guida"
          >
            <Settings2 size={17} />
          </button>
        </div>
      </header>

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
                ? 'Premi "Segna 1" sul primo battito'
                : modeInfo.shortLabel === 'On2'
                  ? 'Stile On2 (2-3, 6-7)'
                  : modeInfo.shortLabel === 'On1'
                    ? 'Stile On1 (1-2-3, 5-6-7)'
                    : 'Tutti gli 8 tempi'}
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
              <div className="bpm-value">{snap.bpm}</div>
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
              Microfono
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

          <div className="mic-meter" title="Livello audio microfono">
            <span>{source === 'mic' ? 'Mic' : 'Off'}</span>
            <div className="meter-bar">
              <div
                className="meter-fill"
                style={{ width: `${Math.round((source === 'mic' ? snap.inputLevel : 0) * 100)}%` }}
              />
            </div>
          </div>
        </div>
      </section>

      {/* Bottom Action Dock */}
      <section className="action-dock">
        {!snap.isRunning ? (
          <button type="button" className="primary-cta" onClick={handleStart}>
            {source === 'mic' ? <Mic size={22} /> : <Radio size={22} />}
            {source === 'mic' ? 'ASCOLTA SALSA' : 'AVVIA CONTEGGIO'}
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

              <button type="button" className="fine-btn stop" onClick={handleStop} aria-label="Ferma">
                <Square size={15} fill="currentColor" />
                <span>Stop</span>
              </button>
            </div>
          </>
        )}
      </section>

      {/* Settings & Dancer Guide Sheet */}
      {settingsOpen && (
        <div className="sheet-backdrop" onClick={() => setSettingsOpen(false)}>
          <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-header">
              <span className="sheet-title">Impostazioni &amp; Guida</span>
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
                <span className="setting-desc">Regola la voce rispetto alla musica in sala</span>
              </div>
              <input
                type="range"
                className="slider"
                min={0}
                max={1.2}
                step={0.05}
                value={voiceVolume}
                onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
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
              <strong>Come ottenere il massimo sulla musica Salsa:</strong>
              <ul>
                <li>
                  Premi <strong>ASCOLTA SALSA</strong>: l&apos;app rileva automaticamente i BPM (140–225) e aggancia il battito dal microfono.
                </li>
                <li>
                  Se il brano parte a metà frase, tocca <strong>SEGNA 1</strong> sul primo battito (oppure <strong>1 ↔ 5</strong> se è invertito di mezza battuta).
                </li>
                <li>
                  Una volta agganciata la canzone, puoi toccare <strong>Auto → Fisso</strong> così pause musicali o chiacchiere non spostano il tempo!
                </li>
                <li>
                  <strong>Consiglio pro:</strong> con un auricolare singolo all&apos;orecchio il microfono ascolta solo la musica della sala senza rientro della voce.
                </li>
              </ul>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
