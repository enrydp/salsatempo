const DB_NAME = 'salsatempo-custom-voices';
const STORE_NAME = 'samples';
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveCustomSample(beat: number, data: ArrayBuffer): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(data, `beat-${beat}`);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadCustomSample(beat: number): Promise<ArrayBuffer | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(`beat-${beat}`);
    req.onsuccess = () => resolve((req.result as ArrayBuffer | undefined) ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function listCustomSampleBeats(): Promise<number[]> {
  try {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAllKeys();
      req.onsuccess = () => {
        const beats = (req.result as string[])
          .map((k) => parseInt(String(k).replace('beat-', ''), 10))
          .filter((n) => n >= 1 && n <= 8)
          .sort((a, b) => a - b);
        resolve(beats);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function clearCustomSamples(): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Trims leading & trailing silence cleanly and peak-normalizes a recorded AudioBuffer
 * so custom voice samples hit right on the beat with natural, unclipped endings.
 */
export function trimAndNormalizeBuffer(ctx: AudioContext, raw: AudioBuffer): AudioBuffer {
  const sr = raw.sampleRate;
  const ch = raw.getChannelData(0);
  const len = ch.length;

  let peak = 0;
  for (let i = 0; i < len; i++) {
    const a = Math.abs(ch[i]);
    if (a > peak) peak = a;
  }
  if (peak < 0.005) return raw;

  const startThresh = peak * 0.08;
  const endThresh = peak * 0.04;

  let startIdx = 0;
  for (let i = 0; i < len; i++) {
    if (Math.abs(ch[i]) >= startThresh) {
      startIdx = Math.max(0, i - Math.floor(sr * 0.008)); // 8ms pre-roll
      break;
    }
  }

  let endIdx = len - 1;
  for (let i = len - 1; i > startIdx; i--) {
    if (Math.abs(ch[i]) >= endThresh) {
      endIdx = Math.min(len - 1, i + Math.floor(sr * 0.04)); // 40ms natural tail
      break;
    }
  }

  const outLen = Math.max(1, endIdx - startIdx + 1);
  const out = ctx.createBuffer(1, outLen, sr);
  const dst = out.getChannelData(0);
  const gain = 0.88 / peak;
  const fadeSamples = Math.min(Math.floor(sr * 0.01), Math.floor(outLen / 4));

  for (let i = 0; i < outLen; i++) {
    let s = ch[startIdx + i] * gain;
    if (i < fadeSamples) {
      s *= i / fadeSamples;
    } else if (i > outLen - fadeSamples) {
      s *= (outLen - i) / fadeSamples;
    }
    dst[i] = s;
  }

  return out;
}
