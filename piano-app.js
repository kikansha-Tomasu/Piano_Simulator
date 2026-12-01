/* piano-app.js — Interactive iPad-optimized Piano UI, multi-touch, PC keyboard, recording & persistence */
(function () {
  'use strict';

  const Theory = window.PianoTheory;
  const AudioEngineClass = window.PianoAudioEngine;
  if (!Theory || !AudioEngineClass) return;

  const SETTINGS_KEY = 'ipad_piano_settings_v2';
  const RECORDINGS_KEY = 'ipad_piano_recordings_v2';
  const MAX_SAVED_RECORDINGS = 10;
  const SPEEDS = [0.5, 0.75, 1.0, 1.25];

  // PC keyboard mapping relative to base octave (default base = C4 = 60, lower row = C3 = 48)
  const PC_KEY_OFFSETS = {
    // Lower octave (C3–B3 when baseOctave=4)
    KeyZ: -12, KeyS: -11, KeyX: -10, KeyD: -9, KeyC: -8,
    KeyV: -7,  KeyG: -6,  KeyB: -5,  KeyH: -4, KeyN: -3, KeyJ: -2, KeyM: -1,
    // Upper octave (C4–E5 when baseOctave=4)
    KeyQ: 0,   Digit2: 1, KeyW: 2,   Digit3: 3, KeyE: 4,
    KeyR: 5,   Digit5: 6, KeyT: 7,   Digit6: 8, KeyY: 9, Digit7: 10, KeyU: 11,
    KeyI: 12,  Digit9: 13, KeyO: 14, Digit0: 15, KeyP: 16,
  };

  const PC_KEY_LABELS = {
    KeyZ: 'Z', KeyS: 'S', KeyX: 'X', KeyD: 'D', KeyC: 'C',
    KeyV: 'V', KeyG: 'G', KeyB: 'B', KeyH: 'H', KeyN: 'N', KeyJ: 'J', KeyM: 'M',
    KeyQ: 'Q', Digit2: '2', KeyW: 'W', Digit3: '3', KeyE: 'E',
    KeyR: 'R', Digit5: '5', KeyT: 'T', Digit6: '6', KeyY: 'Y', Digit7: '7', KeyU: 'U',
    KeyI: 'I', Digit9: '9', KeyO: 'O', Digit0: '0', KeyP: 'P',
  };

  // ---- STATE & PERSISTENCE ----
  const defaultSettings = {
    preset: 'grand',
    volume: 80,
    reverb: 25,
    labelMode: 'en', // 'en' | 'doremi' | 'c-only' | 'none'
    velocityEnabled: true,
    pcGuide: false,
    darkMode: false,
    spanOctaves: 3,  // 2 | 3 | 5
    bpm: 100,
    beatsPerBar: 4,
    pcBaseOctave: 4,
  };

  function loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return Object.assign({}, defaultSettings);
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return Object.assign({}, defaultSettings);
      const merged = Object.assign({}, defaultSettings, parsed);
      // Sanitize values against corrupted storage
      if (!AudioEngineClass.PRESETS[merged.preset]) merged.preset = defaultSettings.preset;
      merged.volume = Math.min(100, Math.max(0, Number(merged.volume) || 0));
      merged.reverb = Math.min(80, Math.max(0, Number(merged.reverb) || 0));
      if (!['en', 'doremi', 'c-only', 'none'].includes(merged.labelMode)) merged.labelMode = 'en';
      if (![2, 3, 5].includes(Number(merged.spanOctaves))) merged.spanOctaves = 3;
      else merged.spanOctaves = Number(merged.spanOctaves);
      merged.bpm = Math.min(220, Math.max(40, Math.round(Number(merged.bpm) || 100)));
      if (![2, 3, 4, 6].includes(Number(merged.beatsPerBar))) merged.beatsPerBar = 4;
      else merged.beatsPerBar = Number(merged.beatsPerBar);
      merged.pcBaseOctave = Math.min(5, Math.max(3, Math.round(Number(merged.pcBaseOctave) || 4)));
      merged.velocityEnabled = Boolean(merged.velocityEnabled);
      merged.pcGuide = Boolean(merged.pcGuide);
      merged.darkMode = Boolean(merged.darkMode);
      return merged;
    } catch (_) {
      return Object.assign({}, defaultSettings);
    }
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (_) {}
  }

  function loadRecordings() {
    try {
      const raw = localStorage.getItem(RECORDINGS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter(item => item && typeof item === 'object' && Array.isArray(item.events) && item.events.length > 0)
        .slice(0, MAX_SAVED_RECORDINGS);
    } catch (_) {
      return [];
    }
  }

  function saveRecordings(list) {
    let trimmed = list.slice(0, MAX_SAVED_RECORDINGS);
    while (trimmed.length >= 0) {
      try {
        localStorage.setItem(RECORDINGS_KEY, JSON.stringify(trimmed));
        return true;
      } catch (_) {
        if (trimmed.length <= 1) return false;
        trimmed = trimmed.slice(0, trimmed.length - 1);
      }
    }
    return false;
  }

  const settings = loadSettings();
  let savedRecordings = loadRecordings();

  // Catalog (C2–C7, 61 keys)
  const catalog = Theory.buildNoteCatalog(Theory.MIN_MIDI, Theory.MAX_MIDI);
  const { notes, noteByMidi, totalWhite } = catalog;

  // Audio Engine
  const engine = new AudioEngineClass({
    preset: settings.preset,
    volume: settings.volume / 100,
    reverbMix: settings.reverb / 100,
    onActiveNotesChange: handleActiveNotesChange,
  });

  // DOM References
  const kbEl = document.getElementById('keyboard');
  const scrollEl = document.getElementById('keyboard-scroll');
  const minimapEl = document.getElementById('minimap');
  const minimapKeysEl = document.getElementById('minimap-keys');
  const minimapViewportEl = document.getElementById('minimap-viewport');

  const presetSelect = document.getElementById('preset-select');
  const btnRecord = document.getElementById('btn-record');
  const btnStop = document.getElementById('btn-stop');
  const btnPlay = document.getElementById('btn-play');
  const btnLoop = document.getElementById('btn-loop');
  const btnSpeed = document.getElementById('btn-speed');
  const btnClear = document.getElementById('btn-clear');
  const btnSustain = document.getElementById('btn-sustain');
  const btnMetro = document.getElementById('btn-metro');
  const metroDot = document.getElementById('metro-dot');
  const metroLabel = document.getElementById('metro-label');
  const btnSettings = document.getElementById('btn-settings');
  const btnCloseSettings = document.getElementById('btn-close-settings');
  const drawerEl = document.getElementById('settings-drawer');
  const backdropEl = document.getElementById('drawer-backdrop');

  const chordBadgeEl = document.getElementById('chord-badge');
  const notesDisplayEl = document.getElementById('notes-display');
  const statusEl = document.getElementById('status');
  const progressWrapEl = document.getElementById('progress-wrap');
  const progressFillEl = document.getElementById('progress-fill');
  const progressTimeEl = document.getElementById('progress-time');

  const btnOctDown = document.getElementById('btn-oct-down');
  const btnOctUp = document.getElementById('btn-oct-up');
  const spanBtns = Array.from(document.querySelectorAll('.span-btn'));

  const inputVolume = document.getElementById('input-volume');
  const valVolume = document.getElementById('val-volume');
  const inputReverb = document.getElementById('input-reverb');
  const valReverb = document.getElementById('val-reverb');
  const inputVelocity = document.getElementById('input-velocity');
  const inputPcGuide = document.getElementById('input-pc-guide');
  const inputDark = document.getElementById('input-dark');
  const inputBpm = document.getElementById('input-bpm');
  const valBpm = document.getElementById('val-bpm');
  const labelModeBtns = Array.from(document.querySelectorAll('[data-label-mode]'));
  const beatsBtns = Array.from(document.querySelectorAll('[data-beats]'));
  const savedListEl = document.getElementById('saved-recordings-list');

  const toastEl = document.getElementById('toast');
  const toastMsgEl = document.getElementById('toast-msg');
  const toastActionEl = document.getElementById('toast-action');

  // Key DOM maps
  const keyEls = new Map();
  const keyLabelEls = new Map();
  const keyPcHintEls = new Map();
  const mmKeyEls = new Map();

  let whiteKeyW = 48;
  let blackKeyW = 30;
  let whiteKeyH = 220;
  let blackKeyH = 138;
  let kbTotalW = totalWhite * whiteKeyW;

  // ---- KEYBOARD & MINIMAP BUILD ----
  function buildDOM() {
    kbEl.innerHTML = '';
    minimapKeysEl.innerHTML = '';
    keyEls.clear();
    keyLabelEls.clear();
    keyPcHintEls.clear();
    mmKeyEls.clear();

    const sorted = [...notes].sort((a, b) => Number(a.isBlack) - Number(b.isBlack));
    for (const note of sorted) {
      // Main key
      const el = document.createElement('div');
      el.className = 'key ' + (note.isBlack ? 'black' : 'white') + (note.semi === 0 ? ' is-c' : '');
      el.dataset.midi = String(note.midi);
      el.setAttribute('role', 'button');
      el.setAttribute('aria-label', note.nameEn);

      const pcHint = document.createElement('span');
      pcHint.className = 'pc-hint';
      el.appendChild(pcHint);

      const lbl = document.createElement('span');
      lbl.className = 'key-label';
      el.appendChild(lbl);

      kbEl.appendChild(el);
      keyEls.set(note.midi, el);
      keyLabelEls.set(note.midi, lbl);
      keyPcHintEls.set(note.midi, pcHint);

      // Minimap key
      const mm = document.createElement('div');
      mm.className = note.isBlack ? 'mm-black' : 'mm-white';
      if (note.isBlack) {
        const wPct = (0.64 / totalWhite) * 100;
        const leftPct = (note.unitPos / totalWhite) * 100 - wPct / 2;
        mm.style.left = leftPct + '%';
        mm.style.width = wPct + '%';
      } else {
        mm.style.left = (note.unitPos / totalWhite) * 100 + '%';
        mm.style.width = (1 / totalWhite) * 100 + '%';
      }
      minimapKeysEl.appendChild(mm);
      mmKeyEls.set(note.midi, mm);
    }

    refreshKeyLabels();
    refreshPcHints();
  }

  function layoutKeyboard(preserveCenter = true) {
    const areaRect = scrollEl.getBoundingClientRect();
    const availW = Math.max(300, areaRect.width - 24);
    const availH = Math.max(180, areaRect.height - 32);

    // Remember current center ratio to keep view stable across resize/rotation
    const prevCenterRatio = (preserveCenter && kbTotalW > 0)
      ? (scrollEl.scrollLeft + scrollEl.clientWidth / 2) / kbTotalW
      : null;

    // Determine visible white keys based on spanOctaves
    const visibleWhite = settings.spanOctaves === 5
      ? totalWhite
      : settings.spanOctaves * 7;

    const minWhiteW = settings.spanOctaves === 5 ? 24 : 42;
    whiteKeyW = Math.max(minWhiteW, Math.floor(availW / visibleWhite));
    blackKeyW = Math.round(whiteKeyW * 0.62);

    // Responsive height: fill available vertical space comfortably
    whiteKeyH = Math.round(Math.min(360, Math.max(175, availH * 0.92)));
    blackKeyH = Math.round(whiteKeyH * 0.62);
    kbTotalW = totalWhite * whiteKeyW;

    kbEl.style.width = kbTotalW + 'px';
    kbEl.style.height = whiteKeyH + 'px';

    for (const note of notes) {
      const el = keyEls.get(note.midi);
      if (!el) continue;
      if (note.isBlack) {
        const left = Math.round(note.unitPos * whiteKeyW - blackKeyW / 2);
        el.style.left = left + 'px';
        el.style.width = blackKeyW + 'px';
        el.style.height = blackKeyH + 'px';
      } else {
        el.style.left = Math.round(note.unitPos * whiteKeyW) + 'px';
        el.style.width = whiteKeyW + 'px';
        el.style.height = whiteKeyH + 'px';
      }
    }

    if (prevCenterRatio !== null && Number.isFinite(prevCenterRatio)) {
      scrollEl.scrollLeft = Math.max(0, prevCenterRatio * kbTotalW - scrollEl.clientWidth / 2);
    }
    updateMinimapViewport();
  }

  function scrollToMidiCenter(midi) {
    const note = noteByMidi.get(midi);
    if (!note) return;
    const targetX = note.unitPos * whiteKeyW;
    scrollEl.scrollTo({
      left: Math.max(0, targetX - scrollEl.clientWidth / 2),
      behavior: 'smooth',
    });
  }

  function updateMinimapViewport() {
    const maxScroll = Math.max(0, scrollEl.scrollWidth - scrollEl.clientWidth);
    const totalW = Math.max(1, scrollEl.scrollWidth);
    const leftPct = (scrollEl.scrollLeft / totalW) * 100;
    const widthPct = Math.min(100, (scrollEl.clientWidth / totalW) * 100);
    minimapViewportEl.style.left = leftPct + '%';
    minimapViewportEl.style.width = widthPct + '%';
    const pct = maxScroll > 0 ? Math.round((scrollEl.scrollLeft / maxScroll) * 100) : 0;
    minimapEl.setAttribute('aria-valuenow', String(pct));
  }

  function refreshKeyLabels() {
    for (const note of notes) {
      const lbl = keyLabelEls.get(note.midi);
      if (lbl) {
        lbl.textContent = Theory.formatKeyLabel(note, settings.labelMode);
      }
    }
  }

  function refreshPcHints() {
    for (const hint of keyPcHintEls.values()) {
      hint.textContent = '';
    }
    const baseMidi = (settings.pcBaseOctave + 1) * 12;
    for (const [code, offset] of Object.entries(PC_KEY_OFFSETS)) {
      const midi = baseMidi + offset;
      const hint = keyPcHintEls.get(midi);
      if (hint) {
        hint.textContent = PC_KEY_LABELS[code] || '';
      }
    }
  }

  // ---- ACTIVE NOTE VISUALIZATION & CHORD MONITOR (differential DOM updates) ----
  let prevHeldSet = new Set();
  let prevSustSet = new Set();

  function handleActiveNotesChange(heldMidis, sustainedMidis) {
    const heldSet = new Set(heldMidis);
    const sustSet = new Set(sustainedMidis);

    const dirty = new Set([...prevHeldSet, ...prevSustSet, ...heldSet, ...sustSet]);
    for (const midi of dirty) {
      const el = keyEls.get(midi);
      const mm = mmKeyEls.get(midi);
      const isHeld = heldSet.has(midi);
      const isSust = !isHeld && sustSet.has(midi);
      if (el) {
        el.classList.toggle('active', isHeld);
        el.classList.toggle('sustained', isSust);
      }
      if (mm) {
        mm.classList.toggle('active', isHeld || isSust);
      }
    }
    prevHeldSet = heldSet;
    prevSustSet = sustSet;

    const sounding = Array.from(new Set([...heldMidis, ...sustainedMidis])).sort((a, b) => a - b);
    if (sounding.length === 0) {
      chordBadgeEl.classList.add('hidden');
      notesDisplayEl.textContent = '鍵盤をタップして演奏';
      return;
    }

    const chord = Theory.detectChord(sounding);
    if (chord) {
      chordBadgeEl.textContent = chord;
      chordBadgeEl.classList.remove('hidden');
    } else {
      chordBadgeEl.classList.add('hidden');
    }

    const names = sounding.slice(0, 6).map(m => {
      const info = noteByMidi.get(m);
      if (!info) return '';
      return settings.labelMode === 'doremi' ? info.nameDoremi : info.nameEn;
    }).filter(Boolean);
    notesDisplayEl.textContent = names.join(' · ') + (sounding.length > 6 ? ' …' : '');
  }

  // ---- PLAY NOTE HELPERS (with recording hook) ----
  const rec = {
    active: false,
    t0: 0,
    events: [],
    current: savedRecordings.length > 0 ? savedRecordings[0].events.slice() : [],
    lastCleared: null,
  };

  let appState = 'idle'; // 'idle' | 'recording' | 'playing'
  let recTimerInt = null;
  let playback = {
    loop: false,
    speedIdx: 2, // 1.0x
    timeouts: [],
    rafId: null,
    startWall: 0,
    duration: 0,
  };

  function triggerNoteOn(midi, velocity, sourceId) {
    if (!noteByMidi.has(midi)) return;
    const triggered = engine.noteOn(midi, velocity, sourceId);
    if (triggered && rec.active && sourceId !== 'playback') {
      rec.events.push({
        t: engine.getCurrentTime() - rec.t0,
        type: 'on',
        midi,
        vel: Number(velocity.toFixed(2)),
      });
    }
  }

  function triggerNoteOff(midi, sourceId) {
    if (!noteByMidi.has(midi)) return;
    const released = engine.noteOff(midi, sourceId);
    if (released && rec.active && sourceId !== 'playback') {
      rec.events.push({
        t: engine.getCurrentTime() - rec.t0,
        type: 'off',
        midi,
      });
    }
  }

  let userSustain = false;
  let playbackSustain = false;

  function syncSustainToEngine() {
    const effective = userSustain || playbackSustain;
    engine.setSustain(effective);
    btnSustain.classList.toggle('active', effective);
    btnSustain.setAttribute('aria-pressed', String(userSustain));
  }

  function setSustainState(enabled, fromPlayback = false) {
    const next = Boolean(enabled);
    if (fromPlayback) {
      playbackSustain = next;
    } else {
      userSustain = next;
      if (rec.active) {
        rec.events.push({
          t: engine.getCurrentTime() - rec.t0,
          type: 'sustain',
          value: next,
        });
      }
    }
    syncSustainToEngine();
  }

  function recordOpenNoteOffs() {
    if (!rec.active) return;
    const t = engine.getCurrentTime() - rec.t0;
    for (const midi of engine.getHeldMidis()) {
      rec.events.push({ t, type: 'off', midi });
    }
    if (userSustain) {
      rec.events.push({ t, type: 'sustain', value: false });
    }
  }

  // ---- RECORDING & PLAYBACK ----
  function startRec() {
    if (appState !== 'idle') return;
    engine.unlock();
    engine.allOff();
    rec.active = true;
    rec.t0 = engine.getCurrentTime();
    rec.events = [];
    if (userSustain) {
      rec.events.push({ t: 0, type: 'sustain', value: true });
    }
    appState = 'recording';
    progressWrapEl.classList.add('hidden');

    let sec = 0;
    setStatus('● 録音中 0:00', 'rec');
    recTimerInt = setInterval(() => {
      sec++;
      setStatus('● 録音中 ' + Theory.formatTime(sec), 'rec');
    }, 1000);
    syncButtons();
  }

  function stopRec() {
    if (appState !== 'recording') return;
    recordOpenNoteOffs();
    engine.allOff();
    rec.active = false;
    clearInterval(recTimerInt);
    recTimerInt = null;
    appState = 'idle';

    const normalized = Theory.normalizeRecordingEvents(rec.events);
    if (normalized.length > 0 && normalized.some(e => e.type === 'on')) {
      rec.current = normalized;
      const dur = Theory.getRecordingDuration(normalized);
      const now = new Date();
      const label =
        (now.getMonth() + 1) + '/' + now.getDate() + ' ' +
        String(now.getHours()).padStart(2, '0') + ':' +
        String(now.getMinutes()).padStart(2, '0') + ' (' +
        (AudioEngineClass.PRESETS[settings.preset]?.shortLabel || 'ピアノ') + ')';
      savedRecordings.unshift({
        id: 'rec_' + Date.now(),
        title: label,
        preset: settings.preset,
        duration: dur,
        noteCount: normalized.filter(e => e.type === 'on').length,
        events: normalized,
      });
      if (savedRecordings.length > MAX_SAVED_RECORDINGS) {
        savedRecordings = savedRecordings.slice(0, MAX_SAVED_RECORDINGS);
      }
      const persisted = saveRecordings(savedRecordings);
      renderSavedRecordings();
      setStatus('録音保存 (' + Theory.formatTime(dur) + ')', '');
      showToast(persisted ? '録音を保存しました' : '録音しました（保存容量の上限に達しています）');
    } else {
      setStatus(rec.current.length ? '録音待機' : '', '');
      showToast('音が記録されませんでした');
    }
    syncButtons();
  }

  function startPlay(eventsOverride) {
    const events = eventsOverride || rec.current;
    if (!events || events.length === 0) return;
    if (appState === 'playing') stopPlay(true);
    if (appState !== 'idle') return;

    engine.unlock();
    engine.releaseSource('playback');
    appState = 'playing';
    const speed = SPEEDS[playback.speedIdx];
    const rawDuration = Math.max(0.4, Theory.getRecordingDuration(events));
    playback.duration = rawDuration / speed;
    playback.startWall = performance.now();
    playback.timeouts = [];

    setStatus('▶ 再生中', 'play');
    progressWrapEl.classList.remove('hidden');
    syncButtons();

    events.forEach(ev => {
      const delayMs = Math.max(0, (ev.t / speed) * 1000);
      const id = setTimeout(() => {
        if (appState !== 'playing') return;
        if (ev.type === 'on') {
          engine.noteOn(ev.midi, ev.vel || 0.85, 'playback');
        } else if (ev.type === 'off') {
          engine.noteOff(ev.midi, 'playback');
        } else if (ev.type === 'sustain') {
          setSustainState(ev.value, true);
        }
      }, delayMs);
      playback.timeouts.push(id);
    });

    const tailPad = playback.loop ? 0.25 : 0.75;
    const endDelayMs = Math.max(250, (rawDuration / speed + tailPad) * 1000);
    const endId = setTimeout(() => {
      engine.releaseSource('playback');
      setSustainState(false, true);
      if (playback.loop && appState === 'playing') {
        appState = 'idle';
        startPlay(events);
      } else {
        stopPlay(false);
      }
    }, endDelayMs);
    playback.timeouts.push(endId);

    const tickProgress = () => {
      if (appState !== 'playing') return;
      const elapsed = (performance.now() - playback.startWall) / 1000;
      const clamped = Math.min(playback.duration, elapsed);
      const pct = playback.duration > 0 ? (clamped / playback.duration) * 100 : 100;
      progressFillEl.style.width = pct.toFixed(1) + '%';
      progressTimeEl.textContent = Theory.formatTime(clamped) + ' / ' + Theory.formatTime(playback.duration);
      playback.rafId = requestAnimationFrame(tickProgress);
    };
    playback.rafId = requestAnimationFrame(tickProgress);
  }

  function stopPlay(silent = false) {
    playback.timeouts.forEach(clearTimeout);
    playback.timeouts = [];
    if (playback.rafId) {
      cancelAnimationFrame(playback.rafId);
      playback.rafId = null;
    }
    engine.releaseSource('playback');
    setSustainState(false, true);
    appState = 'idle';
    progressWrapEl.classList.add('hidden');
    progressFillEl.style.width = '0%';
    if (!silent) {
      const dur = Theory.getRecordingDuration(rec.current);
      setStatus(rec.current.length ? '録音待機 (' + Theory.formatTime(dur) + ')' : '', '');
    }
    syncButtons();
  }

  function clearRec() {
    if (appState !== 'idle' || rec.current.length === 0) return;
    rec.lastCleared = rec.current.slice();
    rec.current = [];
    setStatus('', '');
    syncButtons();
    showToast('現在の録音を消去しました', () => {
      if (rec.lastCleared) {
        rec.current = rec.lastCleared;
        rec.lastCleared = null;
        const dur = Theory.getRecordingDuration(rec.current);
        setStatus('録音復元 (' + Theory.formatTime(dur) + ')', '');
        syncButtons();
      }
    });
  }

  function setStatus(text, cls) {
    statusEl.textContent = text;
    statusEl.className = 'status-text' + (cls ? ' ' + cls : '');
  }

  function syncButtons() {
    const has = rec.current.length > 0;
    btnRecord.disabled = appState !== 'idle';
    btnRecord.classList.toggle('recording', appState === 'recording');
    btnStop.disabled = appState === 'idle';
    btnPlay.disabled = appState !== 'idle' || !has;
    btnLoop.disabled = !has;
    btnLoop.classList.toggle('active', playback.loop);
    btnLoop.setAttribute('aria-pressed', String(playback.loop));
    btnSpeed.disabled = appState === 'recording' || !has;
    btnSpeed.textContent = SPEEDS[playback.speedIdx].toFixed(2).replace(/0$/, '') + 'x';
    btnClear.disabled = appState !== 'idle' || !has;
  }

  // ---- TOAST ----
  let toastTimer = null;
  let toastCallback = null;

  function showToast(msg, onUndo) {
    toastMsgEl.textContent = msg;
    toastCallback = onUndo || null;
    toastActionEl.classList.toggle('hidden', !onUndo);
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.add('hidden');
      toastCallback = null;
    }, onUndo ? 5000 : 2400);
  }

  toastActionEl.addEventListener('click', () => {
    const cb = toastCallback;
    toastEl.classList.add('hidden');
    clearTimeout(toastTimer);
    toastCallback = null;
    if (cb) cb();
  });

  // ---- TOUCH & MOUSE INPUT ----
  const touchMap = new Map(); // touchId -> midi

  function hitTestKey(clientX, clientY) {
    const els = document.elementsFromPoint(clientX, clientY);
    for (const el of els) {
      if (el.dataset && el.dataset.midi) {
        const midi = Number(el.dataset.midi);
        let velocity = 0.85;
        if (settings.velocityEnabled) {
          const rect = el.getBoundingClientRect();
          if (rect.height > 0) {
            const ratio = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
            velocity = 0.52 + ratio * 0.48;
          }
        }
        return { midi, velocity };
      }
    }
    return null;
  }

  function unlockAudioOnce() {
    engine.unlock();
  }

  kbEl.addEventListener('touchstart', e => {
    e.preventDefault();
    unlockAudioOnce();
    for (const t of e.changedTouches) {
      const hit = hitTestKey(t.clientX, t.clientY);
      if (hit) {
        touchMap.set(t.identifier, hit.midi);
        triggerNoteOn(hit.midi, hit.velocity, 'touch-' + t.identifier);
      }
    }
  }, { passive: false });

  kbEl.addEventListener('touchmove', e => {
    e.preventDefault();
    for (const t of e.changedTouches) {
      const hit = hitTestKey(t.clientX, t.clientY);
      const oldMidi = touchMap.get(t.identifier);
      const newMidi = hit ? hit.midi : null;
      if (newMidi !== oldMidi) {
        if (oldMidi !== undefined) {
          triggerNoteOff(oldMidi, 'touch-' + t.identifier);
        }
        if (newMidi !== null) {
          touchMap.set(t.identifier, newMidi);
          triggerNoteOn(newMidi, hit.velocity, 'touch-' + t.identifier);
        } else {
          touchMap.delete(t.identifier);
        }
      }
    }
  }, { passive: false });

  function handleTouchEnd(e) {
    e.preventDefault();
    for (const t of e.changedTouches) {
      const oldMidi = touchMap.get(t.identifier);
      if (oldMidi !== undefined) {
        triggerNoteOff(oldMidi, 'touch-' + t.identifier);
        touchMap.delete(t.identifier);
      }
    }
  }
  kbEl.addEventListener('touchend', handleTouchEnd, { passive: false });
  kbEl.addEventListener('touchcancel', handleTouchEnd, { passive: false });

  // Mouse support
  let mouseMidi = null;
  kbEl.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    unlockAudioOnce();
    const hit = hitTestKey(e.clientX, e.clientY);
    if (!hit) return;
    mouseMidi = hit.midi;
    triggerNoteOn(hit.midi, hit.velocity, 'mouse');
  });

  kbEl.addEventListener('mousemove', e => {
    if (mouseMidi === null) return;
    const hit = hitTestKey(e.clientX, e.clientY);
    const nextMidi = hit ? hit.midi : null;
    if (nextMidi !== mouseMidi) {
      triggerNoteOff(mouseMidi, 'mouse');
      mouseMidi = nextMidi;
      if (nextMidi !== null) {
        triggerNoteOn(nextMidi, hit.velocity, 'mouse');
      }
    }
  });

  window.addEventListener('mouseup', () => {
    if (mouseMidi !== null) {
      triggerNoteOff(mouseMidi, 'mouse');
      mouseMidi = null;
    }
  });

  // PC Keyboard support
  const pcActiveKeys = new Map(); // code -> midi
  let spaceHoldSustain = false;

  window.addEventListener('keydown', e => {
    if (e.code === 'Escape' && !drawerEl.classList.contains('hidden')) {
      closeDrawer();
      return;
    }
    if (!drawerEl.classList.contains('hidden')) return;
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

    if (e.code === 'Space') {
      e.preventDefault();
      if (!spaceHoldSustain) {
        spaceHoldSustain = true;
        setSustainState(true);
      }
      return;
    }
    if (e.code === 'BracketLeft') {
      settings.pcBaseOctave = Math.max(3, settings.pcBaseOctave - 1);
      saveSettings();
      refreshPcHints();
      scrollToMidiCenter((settings.pcBaseOctave + 1) * 12);
      showToast('オクターブ: C' + settings.pcBaseOctave);
      return;
    }
    if (e.code === 'BracketRight') {
      settings.pcBaseOctave = Math.min(5, settings.pcBaseOctave + 1);
      saveSettings();
      refreshPcHints();
      scrollToMidiCenter((settings.pcBaseOctave + 1) * 12);
      showToast('オクターブ: C' + settings.pcBaseOctave);
      return;
    }

    if (Object.prototype.hasOwnProperty.call(PC_KEY_OFFSETS, e.code)) {
      unlockAudioOnce();
      const baseMidi = (settings.pcBaseOctave + 1) * 12;
      const midi = baseMidi + PC_KEY_OFFSETS[e.code];
      if (noteByMidi.has(midi)) {
        pcActiveKeys.set(e.code, midi);
        triggerNoteOn(midi, 0.85, 'pc-' + e.code);
      }
    }
  });

  window.addEventListener('keyup', e => {
    if (e.code === 'Space') {
      if (spaceHoldSustain) {
        spaceHoldSustain = false;
        setSustainState(false);
      }
      return;
    }
    const midi = pcActiveKeys.get(e.code);
    if (midi !== undefined) {
      pcActiveKeys.delete(e.code);
      triggerNoteOff(midi, 'pc-' + e.code);
    }
  });

  // Safety cleanup when tab loses focus
  function releaseAllInputs() {
    recordOpenNoteOffs();
    touchMap.clear();
    mouseMidi = null;
    pcActiveKeys.clear();
    if (spaceHoldSustain) {
      spaceHoldSustain = false;
      setSustainState(false);
    }
    engine.allOff();
  }
  window.addEventListener('blur', releaseAllInputs);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) releaseAllInputs();
  });

  // ---- MINIMAP & SCROLL NAVIGATION ----
  scrollEl.addEventListener('scroll', updateMinimapViewport, { passive: true });

  let minimapDragging = false;
  function scrollFromMinimap(clientX) {
    const rect = minimapEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const targetLeft = ratio * scrollEl.scrollWidth - scrollEl.clientWidth / 2;
    scrollEl.scrollLeft = Math.max(0, Math.min(scrollEl.scrollWidth - scrollEl.clientWidth, targetLeft));
    updateMinimapViewport();
  }

  minimapEl.addEventListener('pointerdown', e => {
    minimapDragging = true;
    minimapEl.setPointerCapture(e.pointerId);
    scrollFromMinimap(e.clientX);
  });
  minimapEl.addEventListener('pointermove', e => {
    if (!minimapDragging) return;
    scrollFromMinimap(e.clientX);
  });
  minimapEl.addEventListener('pointerup', () => { minimapDragging = false; });
  minimapEl.addEventListener('pointercancel', () => { minimapDragging = false; });
  minimapEl.addEventListener('lostpointercapture', () => { minimapDragging = false; });
  minimapEl.addEventListener('keydown', e => {
    const step = whiteKeyW * 3;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      scrollEl.scrollBy({ left: -step, behavior: 'smooth' });
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      scrollEl.scrollBy({ left: step, behavior: 'smooth' });
    } else if (e.key === 'Home') {
      e.preventDefault();
      scrollEl.scrollTo({ left: 0, behavior: 'smooth' });
    } else if (e.key === 'End') {
      e.preventDefault();
      scrollEl.scrollTo({ left: scrollEl.scrollWidth, behavior: 'smooth' });
    }
  });

  btnOctDown.addEventListener('click', () => {
    scrollEl.scrollBy({ left: -whiteKeyW * 7, behavior: 'smooth' });
  });
  btnOctUp.addEventListener('click', () => {
    scrollEl.scrollBy({ left: whiteKeyW * 7, behavior: 'smooth' });
  });

  spanBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const span = Number(btn.dataset.span);
      if (!span) return;
      settings.spanOctaves = span;
      saveSettings();
      syncSpanButtons();
      layoutKeyboard(true);
    });
  });

  function syncSpanButtons() {
    spanBtns.forEach(btn => {
      const active = Number(btn.dataset.span) === settings.spanOctaves;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  // ---- HEADER & SETTINGS EVENTS ----
  presetSelect.addEventListener('change', () => {
    settings.preset = presetSelect.value;
    engine.setPreset(settings.preset);
    saveSettings();
  });

  btnRecord.addEventListener('click', startRec);
  btnStop.addEventListener('click', () => {
    if (appState === 'recording') stopRec();
    else if (appState === 'playing') stopPlay(false);
  });
  btnPlay.addEventListener('click', () => startPlay());
  btnLoop.addEventListener('click', () => {
    playback.loop = !playback.loop;
    syncButtons();
  });
  btnSpeed.addEventListener('click', () => {
    playback.speedIdx = (playback.speedIdx + 1) % SPEEDS.length;
    syncButtons();
    if (appState === 'playing') {
      startPlay();
    }
  });
  btnClear.addEventListener('click', clearRec);

  btnSustain.addEventListener('click', () => {
    unlockAudioOnce();
    setSustainState(!userSustain);
  });

  // Metronome toggle
  let metroRunning = false;
  btnMetro.addEventListener('click', () => {
    unlockAudioOnce();
    metroRunning = !metroRunning;
    btnMetro.classList.toggle('active', metroRunning);
    btnMetro.setAttribute('aria-pressed', String(metroRunning));
    if (metroRunning) {
      engine.setMetronomeBpm(settings.bpm);
      engine.setMetronomeBeatsPerBar(settings.beatsPerBar);
      engine.startMetronome((beat) => {
        metroDot.classList.remove('beat-accent', 'beat-normal');
        void metroDot.offsetWidth; // trigger reflow for visual pulse
        metroDot.classList.add(beat === 0 ? 'beat-accent' : 'beat-normal');
        setTimeout(() => metroDot.classList.remove('beat-accent', 'beat-normal'), 120);
      });
    } else {
      engine.stopMetronome();
      metroDot.classList.remove('beat-accent', 'beat-normal');
    }
  });

  // Settings drawer
  let lastFocusedBeforeDrawer = null;
  function openDrawer() {
    lastFocusedBeforeDrawer = document.activeElement;
    drawerEl.classList.remove('hidden');
    backdropEl.classList.remove('hidden');
    drawerEl.setAttribute('aria-hidden', 'false');
    btnSettings.setAttribute('aria-expanded', 'true');
    btnCloseSettings.focus();
  }
  function closeDrawer() {
    drawerEl.classList.add('hidden');
    backdropEl.classList.add('hidden');
    drawerEl.setAttribute('aria-hidden', 'true');
    btnSettings.setAttribute('aria-expanded', 'false');
    if (lastFocusedBeforeDrawer && typeof lastFocusedBeforeDrawer.focus === 'function') {
      lastFocusedBeforeDrawer.focus();
    }
  }

  btnSettings.addEventListener('click', openDrawer);
  btnCloseSettings.addEventListener('click', closeDrawer);
  backdropEl.addEventListener('click', closeDrawer);

  inputVolume.addEventListener('input', () => {
    settings.volume = Number(inputVolume.value);
    valVolume.textContent = settings.volume + '%';
    engine.setVolume(settings.volume / 100);
    saveSettings();
  });

  inputReverb.addEventListener('input', () => {
    settings.reverb = Number(inputReverb.value);
    valReverb.textContent = settings.reverb + '%';
    engine.setReverbMix(settings.reverb / 100);
    saveSettings();
  });

  inputVelocity.addEventListener('change', () => {
    settings.velocityEnabled = inputVelocity.checked;
    saveSettings();
  });

  inputPcGuide.addEventListener('change', () => {
    settings.pcGuide = inputPcGuide.checked;
    document.body.classList.toggle('show-pc-guide', settings.pcGuide);
    saveSettings();
  });

  inputDark.addEventListener('change', () => {
    settings.darkMode = inputDark.checked;
    document.body.classList.toggle('dark', settings.darkMode);
    saveSettings();
  });

  labelModeBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      settings.labelMode = btn.dataset.labelMode;
      saveSettings();
      syncLabelModeButtons();
      refreshKeyLabels();
    });
  });

  function syncLabelModeButtons() {
    labelModeBtns.forEach(btn => {
      btn.classList.toggle('active', btn.dataset.labelMode === settings.labelMode);
    });
  }

  inputBpm.addEventListener('input', () => {
    settings.bpm = Number(inputBpm.value);
    valBpm.textContent = String(settings.bpm);
    metroLabel.textContent = String(settings.bpm);
    engine.setMetronomeBpm(settings.bpm);
    saveSettings();
  });

  beatsBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      settings.beatsPerBar = Number(btn.dataset.beats);
      engine.setMetronomeBeatsPerBar(settings.beatsPerBar);
      saveSettings();
      syncBeatsButtons();
    });
  });

  function syncBeatsButtons() {
    beatsBtns.forEach(btn => {
      btn.classList.toggle('active', Number(btn.dataset.beats) === settings.beatsPerBar);
    });
  }

  // ---- SAVED RECORDINGS LIST ----
  function renderSavedRecordings() {
    savedListEl.innerHTML = '';
    if (savedRecordings.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty-hint';
      p.textContent = 'まだ保存された録音はありません。';
      savedListEl.appendChild(p);
      return;
    }

    savedRecordings.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = 'rec-item';

      const meta = document.createElement('div');
      meta.className = 'rec-meta';
      const title = document.createElement('span');
      title.className = 'rec-title';
      title.textContent = item.title || ('録音 ' + (idx + 1));
      const sub = document.createElement('span');
      sub.className = 'rec-sub';
      sub.textContent = Theory.formatTime(item.duration || 0) + ' · ' + (item.noteCount || 0) + '音';
      meta.appendChild(title);
      meta.appendChild(sub);

      const actions = document.createElement('div');
      actions.className = 'rec-actions';

      const playBtn = document.createElement('button');
      playBtn.className = 'rec-mini-btn play';
      playBtn.textContent = '▶ 再生';
      playBtn.addEventListener('click', () => {
        if (appState === 'recording') stopRec();
        rec.current = item.events.slice();
        if (item.preset && AudioEngineClass.PRESETS[item.preset]) {
          settings.preset = item.preset;
          presetSelect.value = item.preset;
          engine.setPreset(item.preset);
          saveSettings();
        }
        closeDrawer();
        syncButtons();
        startPlay(rec.current);
      });

      const delBtn = document.createElement('button');
      delBtn.className = 'rec-mini-btn del';
      delBtn.textContent = '削除';
      delBtn.addEventListener('click', () => {
        const removed = savedRecordings.splice(idx, 1)[0];
        saveRecordings(savedRecordings);
        renderSavedRecordings();
        if (removed) {
          showToast('録音を削除しました', () => {
            savedRecordings.splice(Math.min(idx, savedRecordings.length), 0, removed);
            saveRecordings(savedRecordings);
            renderSavedRecordings();
          });
        }
      });

      actions.appendChild(playBtn);
      actions.appendChild(delBtn);
      row.appendChild(meta);
      row.appendChild(actions);
      savedListEl.appendChild(row);
    });
  }

  // ---- APPLY INITIAL SETTINGS & INIT ----
  function applyInitialSettings() {
    presetSelect.value = settings.preset;
    inputVolume.value = String(settings.volume);
    valVolume.textContent = settings.volume + '%';
    inputReverb.value = String(settings.reverb);
    valReverb.textContent = settings.reverb + '%';
    inputVelocity.checked = settings.velocityEnabled;
    inputPcGuide.checked = settings.pcGuide;
    document.body.classList.toggle('show-pc-guide', settings.pcGuide);
    inputDark.checked = settings.darkMode;
    document.body.classList.toggle('dark', settings.darkMode);
    inputBpm.value = String(settings.bpm);
    valBpm.textContent = String(settings.bpm);
    metroLabel.textContent = String(settings.bpm);
    syncLabelModeButtons();
    syncBeatsButtons();
    syncSpanButtons();
    renderSavedRecordings();

    if (rec.current.length > 0) {
      const dur = Theory.getRecordingDuration(rec.current);
      setStatus('前回の録音 (' + Theory.formatTime(dur) + ')', '');
    }
    syncButtons();
  }

  buildDOM();
  applyInitialSettings();

  requestAnimationFrame(() => {
    layoutKeyboard(false);
    // Center around C4 (MIDI 60) initially
    const c4 = noteByMidi.get(60);
    if (c4) {
      scrollEl.scrollLeft = Math.max(0, c4.unitPos * whiteKeyW - scrollEl.clientWidth / 2);
      updateMinimapViewport();
    }
  });

  // Responsive resize & orientation change
  let resizeTimer = null;
  function scheduleLayout() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => layoutKeyboard(true), 60);
  }
  window.addEventListener('resize', scheduleLayout);
  window.addEventListener('orientationchange', () => setTimeout(() => layoutKeyboard(true), 180));
})();
