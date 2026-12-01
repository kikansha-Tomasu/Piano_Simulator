/* music-theory.js — Pure music theory, keyboard layout, chord detection & recording utilities */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PianoTheory = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const NOTE_NAMES_EN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const NOTE_NAMES_DOREMI = ['ド', 'ド#', 'レ', 'レ#', 'ミ', 'ファ', 'ファ#', 'ソ', 'ソ#', 'ラ', 'ラ#', 'シ'];
  const BLACK_SEMIS = new Set([1, 3, 6, 8, 10]);
  const WHITE_POS = { 0: 0, 2: 1, 4: 2, 5: 3, 7: 4, 9: 5, 11: 6 };

  // Realistic piano black-key horizontal centers (in white-key-width units from octave start)
  // C# slightly left, D# slightly right, F# left, G# center, A# right
  const BLACK_FRAC = { 1: 0.62, 3: 1.72, 6: 3.60, 8: 4.67, 10: 5.74 };

  const MIN_MIDI = 36; // C2
  const MAX_MIDI = 96; // C7 (61 keys, 5 full octaves + top C)

  function midiToFreq(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  function midiToNoteInfo(midi) {
    const semi = ((midi % 12) + 12) % 12;
    const octave = Math.floor(midi / 12) - 1;
    return {
      midi,
      semi,
      octave,
      isBlack: BLACK_SEMIS.has(semi),
      nameEn: NOTE_NAMES_EN[semi] + octave,
      nameDoremi: NOTE_NAMES_DOREMI[semi] + octave,
      pitchClassEn: NOTE_NAMES_EN[semi],
      pitchClassDoremi: NOTE_NAMES_DOREMI[semi],
      freq: midiToFreq(midi),
    };
  }

  function formatKeyLabel(note, mode) {
    if (mode === 'none') return '';
    if (mode === 'c-only') {
      return note.semi === 0 ? note.nameEn : '';
    }
    if (mode === 'doremi') {
      return note.semi === 0 ? note.nameDoremi : note.pitchClassDoremi;
    }
    // default 'en'
    return note.nameEn;
  }

  /**
   * Build keyboard note definitions from minMidi to maxMidi (inclusive).
   * Returns { notes, noteByMidi, totalWhite }.
   */
  function buildNoteCatalog(minMidi = MIN_MIDI, maxMidi = MAX_MIDI) {
    const notes = [];
    const noteByMidi = new Map();
    let whiteIndex = 0;

    const minInfo = midiToNoteInfo(minMidi);
    const minOct = minInfo.octave;
    const baseUnitOffset = minInfo.isBlack ? BLACK_FRAC[minInfo.semi] : WHITE_POS[minInfo.semi];

    for (let midi = minMidi; midi <= maxMidi; midi++) {
      const info = midiToNoteInfo(midi);
      const octOffset = (info.octave - minOct) * 7;
      let unitPos;
      if (info.isBlack) {
        unitPos = octOffset + BLACK_FRAC[info.semi] - baseUnitOffset;
      } else {
        unitPos = octOffset + WHITE_POS[info.semi] - baseUnitOffset;
        whiteIndex++;
      }
      const note = Object.assign({}, info, {
        unitPos, // in white-key-width units (left edge for white, center for black)
      });
      notes.push(note);
      noteByMidi.set(midi, note);
    }

    return { notes, noteByMidi, totalWhite: whiteIndex };
  }

  // Chord templates: sorted intervals from root (excluding 0)
  const CHORD_PATTERNS = [
    { name: '',      intervals: [4, 7] },
    { name: 'm',     intervals: [3, 7] },
    { name: 'dim',   intervals: [3, 6] },
    { name: 'aug',   intervals: [4, 8] },
    { name: 'sus4',  intervals: [5, 7] },
    { name: 'sus2',  intervals: [2, 7] },
    { name: '5',     intervals: [7] },
    { name: '7',     intervals: [4, 7, 10] },
    { name: 'maj7',  intervals: [4, 7, 11] },
    { name: 'm7',    intervals: [3, 7, 10] },
    { name: 'mMaj7', intervals: [3, 7, 11] },
    { name: 'dim7',  intervals: [3, 6, 9] },
    { name: 'm7b5',  intervals: [3, 6, 10] },
    { name: '6',     intervals: [4, 7, 9] },
    { name: 'm6',    intervals: [3, 7, 9] },
    { name: 'add9',  intervals: [2, 4, 7] },
    { name: 'madd9', intervals: [2, 3, 7] },
    { name: '9',     intervals: [2, 4, 7, 10] },
    { name: 'maj9',  intervals: [2, 4, 7, 11] },
    { name: 'm9',    intervals: [2, 3, 7, 10] },
  ];

  /**
   * Detect chord name from an array/set of active MIDI numbers.
   * Returns null if fewer than 2 distinct pitch classes or no match.
   */
  function detectChord(midiNumbers) {
    const arr = Array.from(midiNumbers).sort((a, b) => a - b);
    if (arr.length < 2) return null;

    const bassMidi = arr[0];
    const bassPc = ((bassMidi % 12) + 12) % 12;
    const pcs = Array.from(new Set(arr.map(m => ((m % 12) + 12) % 12)));
    if (pcs.length < 2) return null;

    // Try bass pitch class as root first (prefer root position over inversions)
    const candidateRoots = [bassPc].concat(pcs.filter(pc => pc !== bassPc));

    for (const root of candidateRoots) {
      const intervals = pcs
        .filter(pc => pc !== root)
        .map(pc => (pc - root + 12) % 12)
        .sort((a, b) => a - b);

      for (const pattern of CHORD_PATTERNS) {
        if (pattern.intervals.length !== intervals.length) continue;
        let match = true;
        for (let i = 0; i < intervals.length; i++) {
          if (pattern.intervals[i] !== intervals[i]) {
            match = false;
            break;
          }
        }
        if (match) {
          const rootName = NOTE_NAMES_EN[root];
          const chordName = rootName + pattern.name;
          if (root !== bassPc) {
            return chordName + '/' + NOTE_NAMES_EN[bassPc];
          }
          return chordName;
        }
      }
    }
    return null;
  }

  /**
   * Normalize recorded events:
   * - Sort by time
   * - Trim leading silence so first event starts at t = 0
   * - Clamp invalid values
   */
  function normalizeRecordingEvents(events) {
    if (!Array.isArray(events) || events.length === 0) return [];
    const valid = events
      .filter(ev => ev && typeof ev.t === 'number' && Number.isFinite(ev.t) && ev.t >= 0)
      .map(ev => {
        if (ev.type === 'on' || ev.type === 'off') {
          return {
            t: ev.t,
            type: ev.type,
            midi: Math.round(ev.midi),
            vel: typeof ev.vel === 'number' ? Math.min(1, Math.max(0.1, ev.vel)) : 0.85,
          };
        }
        if (ev.type === 'sustain') {
          return {
            t: ev.t,
            type: 'sustain',
            value: Boolean(ev.value),
          };
        }
        return null;
      })
      .filter(Boolean)
      .sort((a, b) => a.t - b.t);

    if (valid.length === 0) return [];

    // Find first note-on (or first event) to trim leading silence
    const firstNoteOn = valid.find(ev => ev.type === 'on');
    const offset = firstNoteOn ? firstNoteOn.t : valid[0].t;
    const trimmed = valid
      .filter(ev => ev.t >= offset || ev.type === 'sustain')
      .map(ev => Object.assign({}, ev, { t: Math.max(0, Number((ev.t - offset).toFixed(4))) }));

    // Ensure every unclosed note-on gets a closing note-off to prevent stuck notes on playback
    const openNotes = new Set();
    let maxT = 0;
    for (const ev of trimmed) {
      if (ev.t > maxT) maxT = ev.t;
      if (ev.type === 'on') openNotes.add(ev.midi);
      else if (ev.type === 'off') openNotes.delete(ev.midi);
    }
    if (openNotes.size > 0) {
      const closeT = Number((maxT + 0.1).toFixed(4));
      for (const midi of openNotes) {
        trimmed.push({ t: closeT, type: 'off', midi, vel: 0.85 });
      }
    }

    return trimmed;
  }

  function getRecordingDuration(events) {
    if (!Array.isArray(events) || events.length === 0) return 0;
    let maxT = 0;
    for (const ev of events) {
      if (ev && typeof ev.t === 'number' && ev.t > maxT) maxT = ev.t;
    }
    return maxT;
  }

  function formatTime(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return m + ':' + String(rem).padStart(2, '0');
  }

  return {
    NOTE_NAMES_EN,
    NOTE_NAMES_DOREMI,
    BLACK_SEMIS,
    WHITE_POS,
    BLACK_FRAC,
    MIN_MIDI,
    MAX_MIDI,
    midiToFreq,
    midiToNoteInfo,
    formatKeyLabel,
    buildNoteCatalog,
    detectChord,
    normalizeRecordingEvents,
    getRecordingDuration,
    formatTime,
  };
}));
