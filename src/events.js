// hap を「音と絵の両方が使うイベント」に正規化する。
//
// 音と絵を同期させる要は、両者が同じイベントと同じエンベロープ (envAt) を見ること。
// シンセはエンベロープで振幅を、ビジュアルは同じ値で明るさと大きさを決める。
import { noteToMidi } from '@strudel/core';

export const DRUMS = {
  // 名前: { decay: 振幅の減衰時定数 (秒), life: 鳴っている長さ (秒) }
  bd: { decay: 0.22, life: 0.6 },
  sd: { decay: 0.11, life: 0.4 },
  hh: { decay: 0.03, life: 0.12 },
  oh: { decay: 0.22, life: 0.7 },
  cp: { decay: 0.1, life: 0.4 },
  rim: { decay: 0.015, life: 0.08 },
  lt: { decay: 0.2, life: 0.6 },
  mt: { decay: 0.17, life: 0.5 },
  ht: { decay: 0.14, life: 0.45 },
  cr: { decay: 0.8, life: 2.5 },
  rd: { decay: 0.5, life: 1.5 },
};
export const OSCS = new Set(['sine', 'sawtooth', 'saw', 'square', 'triangle', 'tri']);
export const NOISES = new Set(['white', 'pink', 'brown']);

const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function toMidi(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    try {
      return noteToMidi(v);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

let seq = 0;

/**
 * hap.value と時刻から 1 イベントを作る。
 * t0: 発音時刻 (秒), dur: 音価 (秒), cyclePos: サイクル内の位置 (0..1)
 */
export function makeEvent(value, t0, dur, cyclePos) {
  if (typeof value !== 'object' || value === null) value = { note: value };

  let s = typeof value.s === 'string' ? value.s.split(':')[0] : undefined;
  if (s === 'saw') s = 'sawtooth';
  if (s === 'tri') s = 'triangle';

  let kind;
  if (s && DRUMS[s]) kind = 'drum';
  else if (s && NOISES.has(s)) kind = 'noise';
  else if (!s || OSCS.has(s)) kind = 'tone';
  else kind = 'unknown'; // 未対応の音名 (サンプル名など) は小さなクリックにする

  let midi = toMidi(value.note);
  if (midi === undefined && value.freq !== undefined) midi = 69 + 12 * Math.log2(num(value.freq, 440) / 440);
  if (midi === undefined && typeof value.n === 'number' && kind !== 'drum') midi = 48 + value.n;
  if (midi === undefined) midi = 48;
  midi = clamp(midi, 0, 127);

  const tone = kind === 'tone' || kind === 'noise';
  const ev = {
    id: seq++,
    t0,
    dur: Math.max(0.01, dur * num(value.legato, 1) * num(value.clip, 1)),
    cyclePos,
    s: s ?? 'triangle',
    kind,
    midi,
    freq: 440 * 2 ** ((midi - 69) / 12),
    fmi: clamp(num(value.fmi, 0), 0, 16),
    fmh: clamp(num(value.fmh, 1), 0, 16),
    gain: clamp(num(value.gain, 0.8) * num(value.velocity, 1), 0, 2),
    attack: clamp(num(value.attack, tone ? 0.003 : 0), 0, 4),
    decay: clamp(num(value.decay, tone ? 0.1 : 0), 0, 4),
    sustain: clamp(num(value.sustain, tone ? 0.65 : 1), 0, 1),
    release: clamp(num(value.release, tone ? 0.08 : 0), 0, 8),
    cutoff: value.cutoff !== undefined ? clamp(num(value.cutoff, 20000), 30, 20000) : undefined,
    resonance: clamp(num(value.resonance, 1), 0.3, 30),
    hcutoff: value.hcutoff !== undefined ? clamp(num(value.hcutoff, 20), 20, 20000) : undefined,
    hresonance: clamp(num(value.hresonance, 0.7), 0.3, 30),
    pan: clamp(num(value.pan, 0.5), 0, 1),
    room: clamp(num(value.room, 0), 0, 1),
    roomsize: clamp(num(value.roomsize ?? value.size, 0.5), 0, 1),
    delay: clamp(num(value.delay, 0), 0, 1),
    delaytime: clamp(num(value.delaytime, 0.25), 0.01, 2),
    delayfeedback: clamp(num(value.delayfeedback, 0.5), 0, 0.95),
    shape: clamp(num(value.shape, 0), 0, 0.99),
    speed: clamp(Math.abs(num(value.speed, 1)), 0.1, 8),
    color: typeof value.color === 'string' ? value.color : undefined,
  };
  ev.life = lifeOf(ev);
  return ev;
}

function lifeOf(ev) {
  if (ev.kind === 'drum') return DRUMS[ev.s].life / Math.sqrt(ev.speed);
  if (ev.kind === 'unknown') return 0.06;
  return Math.max(ev.dur, ev.attack + ev.decay) + ev.release;
}

/** 発音から t 秒後のエンベロープ (0..1)。シンセとビジュアルが共有する */
export function envAt(ev, t) {
  if (t < 0 || t >= ev.life) return 0;
  if (ev.kind === 'drum') return Math.exp(-t * Math.sqrt(ev.speed) / DRUMS[ev.s].decay);
  if (ev.kind === 'unknown') return Math.exp(-t / 0.012);
  const hold = Math.max(ev.dur, 1e-4);
  if (t < hold) return adsr(ev, t);
  const level = adsr(ev, hold);
  return ev.release > 0 ? level * (1 - (t - hold) / ev.release) : 0;
}

function adsr(ev, t) {
  if (t < ev.attack) return t / ev.attack;
  const td = t - ev.attack;
  if (td < ev.decay) return 1 - (1 - ev.sustain) * (td / ev.decay);
  return ev.sustain;
}
