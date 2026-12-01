/* audio-engine.js — High-quality zero-dependency Web Audio API piano synth & metronome */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PianoAudioEngine = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MAX_POLYPHONY = 32;

  const PRESETS = {
    grand: {
      id: 'grand',
      label: 'グランドピアノ',
      shortLabel: 'ピアノ',
    },
    epiano: {
      id: 'epiano',
      label: 'エレクトリックピアノ',
      shortLabel: 'エレピ',
    },
    organ: {
      id: 'organ',
      label: 'オルガン',
      shortLabel: 'オルガン',
    },
    musicbox: {
      id: 'musicbox',
      label: 'オルゴール',
      shortLabel: 'オルゴール',
    },
  };

  function midiToFreq(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  /**
   * Procedurally generate a warm concert hall stereo impulse response (no external audio files).
   */
  function createReverbImpulse(ctx, duration = 1.9, decay = 2.6) {
    const rate = ctx.sampleRate;
    const length = Math.floor(rate * duration);
    const impulse = ctx.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const env = Math.pow(1 - t, decay);
        const white = Math.random() * 2 - 1;
        // One-pole lowpass so reverb tail sounds warm, not harsh
        lp = lp * 0.72 + white * 0.28;
        data[i] = lp * env;
      }
    }
    return impulse;
  }

  /**
   * Create a short noise buffer for acoustic hammer attack transient.
   */
  function createHammerNoiseBuffer(ctx) {
    const length = Math.floor(ctx.sampleRate * 0.045);
    const buf = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < length; i++) {
      const env = Math.pow(1 - i / length, 3.0);
      data[i] = (Math.random() * 2 - 1) * env;
    }
    return buf;
  }

  function safeCancelAndHold(param, now) {
    if (typeof param.cancelAndHoldAtTime === 'function') {
      try {
        param.cancelAndHoldAtTime(now);
        return Math.max(0.0001, param.value);
      } catch (_) {
        // fallback below
      }
    }
    const val = Math.max(0.0001, param.value);
    param.cancelScheduledValues(now);
    param.setValueAtTime(val, now);
    return val;
  }

  class PianoAudioEngine {
    constructor(options = {}) {
      this.ctx = null;
      this.masterGain = null;
      this.dryGain = null;
      this.wetGain = null;
      this.convolver = null;
      this.compressor = null;
      this.hammerBuffer = null;

      this.preset = options.preset || 'grand';
      this.volume = typeof options.volume === 'number' ? options.volume : 0.8;
      this.reverbMix = typeof options.reverbMix === 'number' ? options.reverbMix : 0.25;
      this.sustain = false;

      // Active voice tracking with multi-source reference counting
      this.voices = new Map();        // midi -> voice object
      this.activeSources = new Map(); // midi -> Set<sourceId>
      this.sustainedNotes = new Set();
      this.voiceOrder = [];           // FIFO order for polyphony stealing

      // Callbacks
      this.onActiveNotesChange = options.onActiveNotesChange || null;

      // Metronome state
      this.metro = {
        running: false,
        bpm: 100,
        beatsPerBar: 4,
        currentBeat: 0,
        nextNoteTime: 0,
        timerId: null,
        onBeat: null,
      };
    }

    ensureContext() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx({ latencyHint: 'interactive' });

        this.compressor = this.ctx.createDynamicsCompressor();
        this.compressor.threshold.value = -10;
        this.compressor.knee.value = 18;
        this.compressor.ratio.value = 6;
        this.compressor.attack.value = 0.003;
        this.compressor.release.value = 0.15;

        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.volume;

        this.dryGain = this.ctx.createGain();
        this.wetGain = this.ctx.createGain();
        this.convolver = this.ctx.createConvolver();
        this.convolver.buffer = createReverbImpulse(this.ctx);
        this.hammerBuffer = createHammerNoiseBuffer(this.ctx);

        this._applyReverbMix();

        this.dryGain.connect(this.compressor);
        this.convolver.connect(this.wetGain);
        this.wetGain.connect(this.compressor);
        this.compressor.connect(this.masterGain);
        this.masterGain.connect(this.ctx.destination);
      }

      if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    unlock() {
      const ctx = this.ensureContext();
      if (!ctx) return;
      if (ctx.state === 'running') return;
      try {
        ctx.resume().catch(() => {});
        const buf = ctx.createBuffer(1, 1, ctx.sampleRate);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.start(0);
      } catch (_) {
        // ignore unlock errors
      }
    }

    setPreset(presetId) {
      if (PRESETS[presetId]) {
        this.preset = presetId;
      }
    }

    setVolume(vol) {
      this.volume = Math.min(1, Math.max(0, vol));
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
      }
    }

    setReverbMix(mix) {
      this.reverbMix = Math.min(0.8, Math.max(0, mix));
      this._applyReverbMix();
    }

    _applyReverbMix() {
      if (!this.dryGain || !this.wetGain || !this.ctx) return;
      const now = this.ctx.currentTime;
      this.dryGain.gain.setTargetAtTime(1 - this.reverbMix * 0.35, now, 0.02);
      this.wetGain.gain.setTargetAtTime(this.reverbMix * 0.75, now, 0.02);
    }

    setSustain(enabled) {
      const next = Boolean(enabled);
      if (this.sustain === next) return;
      this.sustain = next;
      if (!next) {
        // Release all sustained notes that are no longer physically held
        const toRelease = Array.from(this.sustainedNotes);
        this.sustainedNotes.clear();
        for (const midi of toRelease) {
          const sources = this.activeSources.get(midi);
          if (!sources || sources.size === 0) {
            this._releaseVoice(midi);
          }
        }
        this._emitActiveChange();
      }
    }

    getCurrentTime() {
      const ctx = this.ensureContext();
      return ctx ? ctx.currentTime : performance.now() / 1000;
    }

    getHeldMidis() {
      const held = [];
      for (const [midi, sources] of this.activeSources.entries()) {
        if (sources.size > 0) held.push(midi);
      }
      return held;
    }

    getSoundingMidis() {
      return Array.from(this.voices.keys());
    }

    noteOn(midi, velocity = 0.85, sourceId = 'default') {
      const ctx = this.ensureContext();
      if (!ctx) return false;

      let sources = this.activeSources.get(midi);
      const wasHeld = sources && sources.size > 0;
      if (!sources) {
        sources = new Set();
        this.activeSources.set(midi, sources);
      }

      if (sources.has(sourceId)) {
        return false; // already held by this exact source
      }
      sources.add(sourceId);
      this.sustainedNotes.delete(midi);

      // Re-trigger voice if not currently held (or if coming from playback re-strike)
      if (!wasHeld || sourceId === 'playback') {
        if (this.voices.has(midi)) {
          this._stopVoiceQuickly(midi);
        }
        this._enforcePolyphonyLimit();
        const voice = this._createVoice(ctx, midi, Math.min(1, Math.max(0.15, velocity)));
        this.voices.set(midi, voice);
        this.voiceOrder.push(midi);
      }

      this._emitActiveChange();
      return true;
    }

    noteOff(midi, sourceId = 'default') {
      const sources = this.activeSources.get(midi);
      if (sources) {
        sources.delete(sourceId);
        if (sources.size > 0) {
          // Another finger/source is still holding this key
          return false;
        }
        this.activeSources.delete(midi);
      }

      if (this.sustain && this.voices.has(midi)) {
        this.sustainedNotes.add(midi);
        const voice = this.voices.get(midi);
        if (voice && voice.autoCleanupMs && !voice.cleanupTimer) {
          voice.cleanupTimer = setTimeout(() => {
            if (this.sustainedNotes.has(midi) && !this.activeSources.has(midi)) {
              this.sustainedNotes.delete(midi);
              this._releaseVoice(midi, 0.15);
              this._emitActiveChange();
            }
          }, voice.autoCleanupMs);
        }
        this._emitActiveChange();
        return true;
      }

      this._releaseVoice(midi);
      this._emitActiveChange();
      return true;
    }

    releaseSource(sourceId) {
      const midis = [];
      for (const [midi, sources] of this.activeSources.entries()) {
        if (sources.has(sourceId)) midis.push(midi);
      }
      for (const midi of midis) {
        this.noteOff(midi, sourceId);
      }
    }

    allOff() {
      this.activeSources.clear();
      this.sustainedNotes.clear();
      const midis = Array.from(this.voices.keys());
      for (const midi of midis) {
        this._releaseVoice(midi, 0.08);
      }
      this._emitActiveChange();
    }

    _enforcePolyphonyLimit() {
      while (this.voices.size >= MAX_POLYPHONY && this.voiceOrder.length > 0) {
        const oldest = this.voiceOrder.shift();
        if (this.voices.has(oldest)) {
          this._stopVoiceQuickly(oldest);
        }
      }
    }

    _createVoice(ctx, midi, vel) {
      const now = ctx.currentTime;
      const freq = midiToFreq(midi);
      // Pitch factor: 0 at C2 (36), 1 at C7 (96)
      const pitchNorm = Math.min(1, Math.max(0, (midi - 36) / 60));

      const outGain = ctx.createGain();
      outGain.connect(this.dryGain);
      outGain.connect(this.convolver);

      const nodesToClean = [outGain];
      const stoppables = [];
      let releaseTime = 0.45;

      if (this.preset === 'grand') {
        // Acoustic piano synthesis: warm fundamental + harmonic partials + hammer transient + dynamic LPF
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        const peakCutoff = Math.min(14000, freq * (4.5 + vel * 6.5) * (1.15 - pitchNorm * 0.3));
        const sustainCutoff = Math.min(6000, freq * (2.2 + vel * 1.4));
        filter.frequency.setValueAtTime(peakCutoff, now);
        filter.frequency.exponentialRampToValueAtTime(Math.max(250, sustainCutoff), now + 0.45 + (1 - pitchNorm) * 0.6);
        filter.Q.value = 0.7;
        filter.connect(outGain);
        nodesToClean.push(filter);

        // Fundamental + slightly detuned unison string
        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        const osc3 = ctx.createOscillator(); // 2nd harmonic
        osc1.type = 'triangle';
        osc2.type = 'sawtooth';
        osc3.type = 'sine';

        osc1.frequency.setValueAtTime(freq, now);
        osc2.frequency.setValueAtTime(freq * 1.0018, now);
        osc3.frequency.setValueAtTime(freq * 2, now);

        const g1 = ctx.createGain();
        const g2 = ctx.createGain();
        const g3 = ctx.createGain();
        g1.gain.value = 0.68;
        g2.gain.value = 0.14 * (0.6 + vel * 0.5);
        g3.gain.setValueAtTime(0.22 * vel, now);
        g3.gain.exponentialRampToValueAtTime(0.03, now + 0.35 + (1 - pitchNorm) * 0.4);

        osc1.connect(g1); g1.connect(filter);
        osc2.connect(g2); g2.connect(filter);
        osc3.connect(g3); g3.connect(filter);

        // Subtle hammer strike noise
        if (this.hammerBuffer) {
          const noise = ctx.createBufferSource();
          noise.buffer = this.hammerBuffer;
          const nFilter = ctx.createBiquadFilter();
          nFilter.type = 'bandpass';
          nFilter.frequency.value = Math.min(5000, 900 + freq * 1.8);
          nFilter.Q.value = 1.4;
          const nGain = ctx.createGain();
          nGain.gain.value = 0.09 * vel;
          noise.connect(nFilter);
          nFilter.connect(nGain);
          nGain.connect(outGain);
          noise.start(now);
          stoppables.push(noise);
          nodesToClean.push(noise, nFilter, nGain);
        }

        const peakAmp = 0.42 * (0.45 + vel * 0.55);
        const decayDur = 1.6 + (1 - pitchNorm) * 2.4; // bass notes decay slower
        const sustainAmp = peakAmp * (0.28 + (1 - pitchNorm) * 0.18);
        releaseTime = 0.28 + (1 - pitchNorm) * 0.42;

        outGain.gain.setValueAtTime(0.0001, now);
        outGain.gain.linearRampToValueAtTime(peakAmp, now + 0.006);
        outGain.gain.exponentialRampToValueAtTime(Math.max(0.001, sustainAmp), now + decayDur);

        osc1.start(now); osc2.start(now); osc3.start(now);
        stoppables.push(osc1, osc2, osc3);
        nodesToClean.push(osc1, osc2, osc3, g1, g2, g3);

      } else if (this.preset === 'epiano') {
        // Rhodes-inspired electric piano: warm sine body + bell-like tine overtone
        const body = ctx.createOscillator();
        const tine = ctx.createOscillator();
        body.type = 'sine';
        tine.type = 'triangle';
        body.frequency.setValueAtTime(freq, now);
        tine.frequency.setValueAtTime(freq * 4, now);

        const bodyG = ctx.createGain();
        const tineG = ctx.createGain();
        bodyG.gain.value = 0.78;
        tineG.gain.setValueAtTime(0.24 * vel, now);
        tineG.gain.exponentialRampToValueAtTime(0.001, now + 0.22);

        body.connect(bodyG); bodyG.connect(outGain);
        tine.connect(tineG); tineG.connect(outGain);

        const peakAmp = 0.40 * (0.45 + vel * 0.55);
        outGain.gain.setValueAtTime(0.0001, now);
        outGain.gain.linearRampToValueAtTime(peakAmp, now + 0.008);
        outGain.gain.exponentialRampToValueAtTime(peakAmp * 0.35, now + 1.5);
        releaseTime = 0.38;

        body.start(now); tine.start(now);
        stoppables.push(body, tine);
        nodesToClean.push(body, tine, bodyG, tineG);

      } else if (this.preset === 'organ') {
        // Drawbar organ: 8' + 4' + 2' harmonics with steady sustain
        const ratios = [1, 2, 3, 4];
        const weights = [0.55, 0.30, 0.12, 0.10];
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = Math.min(8000, freq * 8);
        filter.connect(outGain);
        nodesToClean.push(filter);

        ratios.forEach((r, idx) => {
          const osc = ctx.createOscillator();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq * r, now);
          const g = ctx.createGain();
          g.gain.value = weights[idx];
          osc.connect(g);
          g.connect(filter);
          osc.start(now);
          stoppables.push(osc);
          nodesToClean.push(osc, g);
        });

        const peakAmp = 0.32 * (0.55 + vel * 0.45);
        outGain.gain.setValueAtTime(0.0001, now);
        outGain.gain.linearRampToValueAtTime(peakAmp, now + 0.012);
        releaseTime = 0.14;

      } else {
        // Music box: crystalline high overtones with bell decay
        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        osc1.type = 'sine';
        osc2.type = 'sine';
        osc1.frequency.setValueAtTime(freq, now);
        osc2.frequency.setValueAtTime(freq * 2.756, now); // metallic bell partial

        const g1 = ctx.createGain();
        const g2 = ctx.createGain();
        g1.gain.value = 0.75;
        g2.gain.setValueAtTime(0.28 * vel, now);
        g2.gain.exponentialRampToValueAtTime(0.001, now + 0.35);

        osc1.connect(g1); g1.connect(outGain);
        osc2.connect(g2); g2.connect(outGain);

        const peakAmp = 0.38 * (0.45 + vel * 0.55);
        outGain.gain.setValueAtTime(0.0001, now);
        outGain.gain.linearRampToValueAtTime(peakAmp, now + 0.003);
        outGain.gain.exponentialRampToValueAtTime(0.001, now + 2.4);
        releaseTime = 0.55;

        osc1.start(now); osc2.start(now);
        stoppables.push(osc1, osc2);
        nodesToClean.push(osc1, osc2, g1, g2);
      }

      const autoCleanupMs = this.preset === 'organ'
        ? 0
        : Math.round((this.preset === 'musicbox' ? 2800 : 4200 + (1 - pitchNorm) * 2000));

      return {
        midi,
        outGain,
        stoppables,
        nodesToClean,
        releaseTime,
        autoCleanupMs,
        cleanupTimer: null,
        released: false,
      };
    }

    _releaseVoice(midi, overrideRelease) {
      const voice = this.voices.get(midi);
      if (!voice || voice.released) return;
      if (voice.cleanupTimer) {
        clearTimeout(voice.cleanupTimer);
        voice.cleanupTimer = null;
      }
      voice.released = true;
      this.voices.delete(midi);
      this.voiceOrder = this.voiceOrder.filter(m => m !== midi);

      const ctx = this.ctx;
      if (!ctx) return;

      const now = ctx.currentTime;
      const rel = typeof overrideRelease === 'number' ? overrideRelease : voice.releaseTime;

      safeCancelAndHold(voice.outGain.gain, now);
      voice.outGain.gain.exponentialRampToValueAtTime(0.0001, now + rel);

      const stopAt = now + rel + 0.03;
      for (const s of voice.stoppables) {
        try {
          s.stop(stopAt);
        } catch (_) {
          // already stopped
        }
      }

      setTimeout(() => {
        for (const n of voice.nodesToClean) {
          try { n.disconnect(); } catch (_) {}
        }
      }, Math.ceil((rel + 0.08) * 1000));
    }

    _stopVoiceQuickly(midi) {
      this._releaseVoice(midi, 0.025);
    }

    _emitActiveChange() {
      if (typeof this.onActiveNotesChange === 'function') {
        this.onActiveNotesChange(this.getHeldMidis(), Array.from(this.sustainedNotes));
      }
    }

    // ---- METRONOME (Web Audio lookahead scheduler) ----
    setMetronomeBpm(bpm) {
      this.metro.bpm = Math.min(220, Math.max(40, Math.round(bpm)));
    }

    setMetronomeBeatsPerBar(beats) {
      this.metro.beatsPerBar = Math.min(6, Math.max(2, Math.round(beats)));
    }

    startMetronome(onBeat) {
      const ctx = this.ensureContext();
      if (!ctx) return;
      this.stopMetronome();
      this.metro.running = true;
      this.metro.currentBeat = 0;
      this.metro.nextNoteTime = ctx.currentTime + 0.04;
      this.metro.onBeat = onBeat || null;
      this._scheduleMetronome();
      this.metro.timerId = setInterval(() => this._scheduleMetronome(), 25);
    }

    stopMetronome() {
      this.metro.running = false;
      if (this.metro.timerId) {
        clearInterval(this.metro.timerId);
        this.metro.timerId = null;
      }
    }

    _scheduleMetronome() {
      if (!this.metro.running || !this.ctx) return;
      // Prevent catch-up burst after tab backgrounding or device sleep
      if (this.metro.nextNoteTime < this.ctx.currentTime - 0.5) {
        this.metro.nextNoteTime = this.ctx.currentTime + 0.05;
      }
      const lookahead = 0.1;
      while (this.metro.nextNoteTime < this.ctx.currentTime + lookahead) {
        const beat = this.metro.currentBeat;
        const time = this.metro.nextNoteTime;
        this._playMetronomeClick(time, beat === 0);

        if (this.metro.onBeat) {
          const delayMs = Math.max(0, (time - this.ctx.currentTime) * 1000);
          const cb = this.metro.onBeat;
          setTimeout(() => {
            if (this.metro.running) cb(beat, this.metro.beatsPerBar);
          }, delayMs);
        }

        this.metro.nextNoteTime += 60.0 / this.metro.bpm;
        this.metro.currentBeat = (this.metro.currentBeat + 1) % this.metro.beatsPerBar;
      }
    }

    _playMetronomeClick(time, isAccent) {
      const ctx = this.ctx;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(isAccent ? 1200 : 880, time);
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.linearRampToValueAtTime(isAccent ? 0.35 : 0.22, time + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.045);

      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(time);
      osc.stop(time + 0.05);
      osc.onended = () => {
        try { osc.disconnect(); gain.disconnect(); } catch (_) {}
      };
    }
  }

  PianoAudioEngine.PRESETS = PRESETS;
  return PianoAudioEngine;
}));
