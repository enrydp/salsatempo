export type CountMode = 'on1' | 'on2' | 'all';

export type VoiceLang = 'it' | 'es' | 'en';

export type VoiceId =
  | 'it-isabella'
  | 'it-elsa'
  | 'it-giuseppe'
  | 'it-diego'
  | 'es-belkys'
  | 'es-dalia'
  | 'es-alvaro'
  | 'es-manuel'
  | 'en-ava'
  | 'en-emma'
  | 'en-andrew'
  | 'en-brian'
  | 'custom';

export interface VoiceOption {
  id: VoiceId;
  name: string;
  lang: VoiceLang;
  genderLabel: 'Donna' | 'Uomo' | 'Personale';
  style: string;
}

export const VOICE_CATALOG: VoiceOption[] = [
  // Italiano
  { id: 'it-giuseppe', name: 'Giuseppe', lang: 'it', genderLabel: 'Uomo', style: 'Calda, stile maestro' },
  { id: 'it-isabella', name: 'Isabella', lang: 'it', genderLabel: 'Donna', style: 'Chiara e brillante' },
  { id: 'it-diego', name: 'Diego', lang: 'it', genderLabel: 'Uomo', style: 'Energica e ritmica' },
  { id: 'it-elsa', name: 'Elsa', lang: 'it', genderLabel: 'Donna', style: 'Morbida e pulita' },
  // Spagnolo / Latino
  { id: 'es-belkys', name: 'Belkys (Cuba)', lang: 'es', genderLabel: 'Donna', style: 'Accento cubano' },
  { id: 'es-manuel', name: 'Manuel (Cuba)', lang: 'es', genderLabel: 'Uomo', style: 'Accento cubano' },
  { id: 'es-alvaro', name: 'Álvaro', lang: 'es', genderLabel: 'Uomo', style: 'Spagnolo deciso' },
  { id: 'es-dalia', name: 'Dalia (MX)', lang: 'es', genderLabel: 'Donna', style: 'Latina brillante' },
  // Inglese
  { id: 'en-ava', name: 'Ava', lang: 'en', genderLabel: 'Donna', style: 'Naturale e chiara' },
  { id: 'en-andrew', name: 'Andrew', lang: 'en', genderLabel: 'Uomo', style: 'Pulita e ritmica' },
  { id: 'en-emma', name: 'Emma', lang: 'en', genderLabel: 'Donna', style: 'Vivace' },
  { id: 'en-brian', name: 'Brian', lang: 'en', genderLabel: 'Uomo', style: 'Profonda' },
];

export function getVoiceOption(id: VoiceId): VoiceOption {
  if (id === 'custom') {
    return {
      id: 'custom',
      name: 'La mia voce',
      lang: 'it',
      genderLabel: 'Personale',
      style: 'Registrata dal tuo microfono',
    };
  }
  return VOICE_CATALOG.find((v) => v.id === id) ?? VOICE_CATALOG[0];
}

export type InputSource = 'mic' | 'file' | 'practice';

export type ListeningState = 'idle' | 'listening' | 'locked' | 'silence' | 'analyzing' | 'error';

export interface CountModeInfo {
  id: CountMode;
  label: string;
  shortLabel: string;
  description: string;
  spokenBeats: number[];
  accentBeats: number[];
}

export const COUNT_MODES: Record<CountMode, CountModeInfo> = {
  on1: {
    id: 'on1',
    label: '1 · 2 · 3 — 5 · 6 · 7',
    shortLabel: 'On1',
    description: 'Salsa Cubana / LA (pausa sul 4 e 8)',
    spokenBeats: [1, 2, 3, 5, 6, 7],
    accentBeats: [1, 5],
  },
  on2: {
    id: 'on2',
    label: '2 · 3 — 6 · 7',
    shortLabel: 'On2',
    description: 'Salsa On2 / NY (pausa 4-5 e 8-1)',
    spokenBeats: [2, 3, 6, 7],
    accentBeats: [2, 6],
  },
  all: {
    id: 'all',
    label: '1 · 2 · 3 · 4 — 5 · 6 · 7 · 8',
    shortLabel: '1–8',
    description: 'Conteggio completo di tutti gli 8 tempi',
    spokenBeats: [1, 2, 3, 4, 5, 6, 7, 8],
    accentBeats: [1, 5],
  },
};

export const VOICE_WORDS: Record<VoiceLang, Record<number, string>> = {
  it: {
    1: 'Uno',
    2: 'Due',
    3: 'Tre',
    4: 'Quattro',
    5: 'Cinque',
    6: 'Sei',
    7: 'Sette',
    8: 'Otto',
  },
  es: {
    1: 'Uno',
    2: 'Dos',
    3: 'Tres',
    4: 'Cuatro',
    5: 'Cinco',
    6: 'Seis',
    7: 'Siete',
    8: 'Ocho',
  },
  en: {
    1: 'One',
    2: 'Two',
    3: 'Three',
    4: 'Four',
    5: 'Five',
    6: 'Six',
    7: 'Seven',
    8: 'Eight',
  },
};

export const LANG_LABELS: Record<VoiceLang, string> = {
  it: 'Italiano',
  es: 'Spagnolo / Latino',
  en: 'Inglese',
};

export interface EngineSnapshot {
  isRunning: boolean;
  source: InputSource;
  listeningState: ListeningState;
  currentBeat: number; // 0 when idle, 1..8 when running
  isSpokenBeat: boolean;
  bpm: number;
  detectedBpm: number | null;
  confidence: number; // 0..1
  bpmLocked: boolean;
  inputLevel: number; // 0..1
  bassLevel: number; // 0..1
  phaseOffsetMs: number;
  errorMessage: string | null;
  // MP3 / Audio file playback state
  trackName: string | null;
  trackDuration: number;
  trackPosition: number;
  trackLoading: boolean;
  playbackRate: number;
}
