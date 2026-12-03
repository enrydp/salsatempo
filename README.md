# SalsaTempo — Contatempo Vocale per Salsa (PWA)

Web App mobile (PWA) che ascolta la musica salsa dal microfono del telefono e conta i tempi **a voce alta** con precisione ritmica.

## Funzionalità principali
- **Stili di conteggio**:
  - **On1 (Cubana / LA)**: `1 · 2 · 3 — 5 · 6 · 7` (pausa sul 4 e 8)
  - **On2 (NY / Clásica)**: `2 · 3 — 6 · 7` (pausa su 4-5 e 8-1)
  - **Tutti i tempi**: `1 · 2 · 3 · 4 — 5 · 6 · 7 · 8`
- **Voci HD selezionabili (Donna / Uomo · IT / ES Cuba / EN)**: 48 campioni vocali masterizzati con EQ presenza e riprodotti via Web Audio API senza latenza (anche sopra i 200 BPM).
- **Modalità Brano MP3 / WAV / M4A**: carica una canzone dal telefono o dal PC, rileva automaticamente BPM e primo battito in locale, rallenta il brano (`0.8×` / `0.9×` / `1×`) per esercitarti e regola indipendentemente il volume di voce e musica.
- **Ascolto dal microfono (ibrido)**:
  - Rilevamento automatico dei BPM nella fascia salsa (140–225 BPM) e aggancio di fase sul battito.
  - Filtro anti-rientro sulla voce parlata + cancellazione eco hardware (`echoCancellation`).
  - Tasto rapido **SEGNA 1** per sincronizzare istantaneamente l'1 della canzone.
  - Tasto **1 ↔ 5** per invertire la frase di mezza battuta al volo.
  - Micro-regolazione **-25 ms / +25 ms**, **TAP BPM** e blocco **Auto / Fisso**.
- **Modalità Pratica**: conta i tempi senza microfono per esercitarti ovunque (con click clave opzionale).

## Avvio in locale

```bash
npm install
npm run dev
```

### Come usarla dal cellulare sulla stessa rete Wi-Fi (Microfono richiede HTTPS)
I browser mobile (Safari su iPhone e Chrome su Android) consentono l'accesso al microfono solo su `localhost` o su **HTTPS**. Per provarla subito sul tuo telefono in rete locale:

```bash
npm run dev:https
```

1. Apri dal telefono l'indirizzo `https://<IP-DEL-PC>:5173` mostrato nel terminale.
2. Accetta il certificato locale autofirmato del browser (solo per test in rete locale).
3. **Installa come app**:
   - **Android (Chrome)**: Menu `⋮` → *Aggiungi a schermata Home* / *Installa app*.
   - **iPhone (Safari)**: Tasto Condividi → *Aggiungi alla schermata Home*.

> Per l'uso definitivo da qualsiasi luogo senza avvisi SSL, distribuisci la cartella `dist/` (`npm run build`) su un hosting HTTPS gratuito come Netlify, Vercel o Cloudflare Pages.
