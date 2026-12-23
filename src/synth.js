// 小さな自前シンセ。superdough (Web Audio) は使わず、Node とブラウザで PCM を直接作る。
//
// 対応する音:
//   オシレータ: sine / sawtooth (saw) / square / triangle (tri)。s 無しは triangle
//   ノイズ:     white / pink / brown
//   ドラム:     bd sd hh oh cp rim lt mt ht cr rd (合成音)
// 効果: lpf/hpf (状態変数フィルタ), shape, pan, room (リバーブ), delay
import { envAt } from './events.js';

const TAU = Math.PI * 2;
const MAX_VOICES = 40;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function polyBlep(t, dt) {
  if (t < dt) {
    t /= dt;
    return t + t - t * t - 1;
  }
  if (t > 1 - dt) {
    t = (t - 1) / dt;
    return t * t + t + t + 1;
  }
  return 0;
}

// TPT 状態変数フィルタ (Zavalishin)。cutoff は発音時に固定
class SVF {
  constructor(sr, fc, q) {
    const g = Math.tan(Math.PI * Math.min(fc, sr * 0.45) / sr);
    const k = 1 / q;
    this.a1 = 1 / (1 + g * (g + k));
    this.a2 = g * this.a1;
    this.a3 = g * this.a2;
    this.k = k;
    this.ic1 = 0;
    this.ic2 = 0;
  }
  run(x) {
    const v3 = x - this.ic2;
    const v1 = this.a1 * this.ic1 + this.a2 * v3;
    const v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3;
    this.ic1 = 2 * v1 - this.ic1;
    this.ic2 = 2 * v2 - this.ic2;
    this.lp = v2;
    this.bp = v1;
    this.hp = x - this.k * v1 - v2;
    return v2;
  }
}

class Voice {
  constructor(ev, sr) {
    this.ev = ev;
    this.sr = sr;
    this.start = Math.round(ev.t0 * sr);
    this.end = this.start + Math.ceil(ev.life * sr);
    this.phase = 0;
    this.modPhase = 0;
    this.modStep = 0;
    if (ev.fmi > 0 && (ev.s === 'sine' || ev.s === 'triangle')) {
      // 主な上側波帯 (fc + (指数 + 1) × fm) がナイキスト周波数に近づきすぎないようにする。
      const dt = ev.freq / sr;
      this.modStep = Math.min(dt * ev.fmh, Math.max(0, 0.45 - dt) / (ev.fmi + 1));
    }
    this.rand = mulberry32(ev.id * 2654435761);
    this.pink = [0, 0, 0, 0, 0, 0, 0];
    this.brown = 0;
    this.lp = ev.cutoff !== undefined ? new SVF(sr, ev.cutoff, ev.resonance) : null;
    this.hp = ev.hcutoff !== undefined ? new SVF(sr, ev.hcutoff, ev.hresonance) : null;
    const p = ev.pan * Math.PI / 2;
    this.gl = Math.cos(p);
    this.gr = Math.sin(p);
    if (ev.kind === 'drum') this.initDrum();
  }

  initDrum() {
    const s = this.ev.s;
    const sp = this.ev.speed;
    this.dhp = new SVF(this.sr, { hh: 7000, oh: 6500, cr: 5000, rd: 6000, sd: 1500, cp: 900, rim: 2000 }[s] ?? 1000, 0.8);
    this.base = { bd: 52, lt: 80, mt: 115, ht: 165, sd: 185, rim: 1700 }[s] * sp || 0;
  }

  noise() {
    return this.rand() * 2 - 1;
  }

  sampleTone(dt) {
    const ev = this.ev;
    let ph = this.phase;
    this.phase += dt;
    if (this.phase >= 1) this.phase -= 1;
    if (this.modStep > 0) {
      ph += ev.fmi * Math.sin(TAU * this.modPhase) / TAU;
      ph -= Math.floor(ph); // 負の位相も [0, 1) に戻す
      this.modPhase += this.modStep;
      if (this.modPhase >= 1) this.modPhase -= 1;
    }
    switch (ev.s) {
      case 'sine': return Math.sin(TAU * ph);
      case 'sawtooth': return 2 * ph - 1 - polyBlep(ph, dt);
      case 'square': {
        let v = ph < 0.5 ? 1 : -1;
        v += polyBlep(ph, dt);
        v -= polyBlep((ph + 0.5) % 1, dt);
        return v;
      }
      case 'white': return this.noise();
      case 'pink': {
        const w = this.noise();
        const b = this.pink;
        b[0] = 0.99886 * b[0] + w * 0.0555179;
        b[1] = 0.99332 * b[1] + w * 0.0750759;
        b[2] = 0.969 * b[2] + w * 0.153852;
        b[3] = 0.8665 * b[3] + w * 0.3104856;
        b[4] = 0.55 * b[4] + w * 0.5329522;
        b[5] = -0.7616 * b[5] - w * 0.016898;
        const v = b[0] + b[1] + b[2] + b[3] + b[4] + b[5] + b[6] + w * 0.5362;
        b[6] = w * 0.115926;
        return v * 0.11;
      }
      case 'brown': {
        this.brown = (this.brown + 0.02 * this.noise()) / 1.02;
        return this.brown * 3.5;
      }
      default: return 1 - 4 * Math.abs(ph - 0.5); // triangle
    }
  }

  sampleDrum(t) {
    const s = this.ev.s;
    switch (s) {
      case 'bd':
      case 'lt':
      case 'mt':
      case 'ht': {
        const sweep = s === 'bd' ? 3 : 0.6;
        const f = this.base * (1 + sweep * Math.exp(-t / 0.03));
        this.phase += f / this.sr;
        const click = s === 'bd' ? this.noise() * Math.exp(-t / 0.002) * 0.3 : 0;
        return Math.sin(TAU * this.phase) + click;
      }
      case 'sd': {
        this.phase += this.base / this.sr;
        this.dhp.run(this.noise());
        return 0.45 * Math.sin(TAU * this.phase) * Math.exp(-t / 0.05) + 0.8 * this.dhp.hp;
      }
      case 'cp': {
        this.dhp.run(this.noise());
        const burst = t < 0.03 ? (Math.floor(t / 0.01) % 2 === 0 ? 1.3 : 0.4) : 1;
        return 1.6 * this.dhp.bp * burst;
      }
      case 'rim': {
        this.phase += this.base / this.sr;
        this.dhp.run(this.noise());
        return 0.7 * Math.sin(TAU * this.phase) + 0.4 * this.dhp.hp;
      }
      default: { // hh oh cr rd
        this.dhp.run(this.noise());
        return 0.7 * this.dhp.hp;
      }
    }
  }

  /** [from, to) の絶対サンプルを L/R に足し込む。room / delay の送りにも足す */
  render(L, R, sendRoom, sendDelay, offset, from, to) {
    const ev = this.ev;
    const sr = this.sr;
    const a = Math.max(from, this.start);
    const b = Math.min(to, this.end);
    const dt = ev.freq / sr;
    const sh = ev.shape > 0 ? (2 * ev.shape) / (1 - ev.shape) : 0;
    const level = ev.gain * (ev.kind === 'drum' ? 0.9 : 0.35);
    for (let i = a; i < b; i++) {
      const t = (i - this.start) / sr;
      const env = envAt(ev, t);
      let x;
      if (ev.kind === 'drum') x = this.sampleDrum(t);
      else if (ev.kind === 'unknown') x = this.noise();
      else x = this.sampleTone(dt);
      if (this.hp) { this.hp.run(x); x = this.hp.hp; }
      if (this.lp) x = this.lp.run(x);
      if (sh) x = ((1 + sh) * x) / (1 + sh * Math.abs(x));
      x *= env * level;
      const j = i - offset;
      const l = x * this.gl;
      const r = x * this.gr;
      L[j] += l;
      R[j] += r;
      if (ev.room) { sendRoom[0][j] += l * ev.room; sendRoom[1][j] += r * ev.room; }
      if (ev.delay) { sendDelay[0][j] += l * ev.delay; sendDelay[1][j] += r * ev.delay; }
    }
  }
}

// Freeverb を小さくしたもの
class Reverb {
  constructor(sr) {
    const scale = sr / 44100;
    const mk = (n) => ({ buf: new Float32Array(Math.round(n * scale)), i: 0, store: 0 });
    this.combs = [[1116, 1188, 1277, 1356], [1139, 1211, 1300, 1379]].map((ls) => ls.map(mk));
    this.aps = [[556, 441], [579, 464]].map((ls) => ls.map(mk));
    this.size = 0.5;
  }
  process(inL, inR, outL, outR, n) {
    const fb = 0.7 + 0.27 * this.size;
    const damp = 0.3;
    const ins = [inL, inR];
    const outs = [outL, outR];
    for (let ch = 0; ch < 2; ch++) {
      const combs = this.combs[ch];
      const aps = this.aps[ch];
      const inp = ins[ch];
      const out = outs[ch];
      for (let j = 0; j < n; j++) {
        const x = inp[j] * 0.3;
        let y = 0;
        for (const c of combs) {
          const o = c.buf[c.i];
          c.store = o * (1 - damp) + c.store * damp;
          c.buf[c.i] = x + c.store * fb;
          if (++c.i >= c.buf.length) c.i = 0;
          y += o;
        }
        for (const ap of aps) {
          const o = ap.buf[ap.i];
          ap.buf[ap.i] = y + o * 0.5;
          if (++ap.i >= ap.buf.length) ap.i = 0;
          y = o - y;
        }
        out[j] += y;
      }
    }
  }
}

class Delay {
  constructor(sr) {
    this.sr = sr;
    this.bufs = [new Float32Array(sr * 2), new Float32Array(sr * 2)];
    this.i = 0;
    this.time = 0.25;
    this.feedback = 0.5;
  }
  process(inL, inR, outL, outR, n) {
    const len = this.bufs[0].length;
    const d = Math.max(1, Math.min(len - 1, Math.round(this.time * this.sr)));
    const [bl, br] = this.bufs;
    for (let j = 0; j < n; j++) {
      const r = (this.i - d + len) % len;
      const yl = bl[r];
      const yr = br[r];
      // ピンポン: 左右を入れ替えて戻す
      bl[this.i] = inL[j] + yr * this.feedback;
      br[this.i] = inR[j] + yl * this.feedback;
      outL[j] += yl;
      outR[j] += yr;
      if (++this.i >= len) this.i = 0;
    }
  }
}

export class Synth {
  constructor(sampleRate = 48000) {
    this.sr = sampleRate;
    this.voices = [];
    this.reverb = new Reverb(sampleRate);
    this.delay = new Delay(sampleRate);
    this.pos = 0; // 次に出力する絶対サンプル番号
  }

  trigger(ev) {
    this.voices.push(new Voice(ev, this.sr));
    if (ev.room) this.reverb.size = ev.roomsize;
    if (ev.delay) {
      this.delay.time = ev.delaytime;
      this.delay.feedback = ev.delayfeedback;
    }
    if (this.voices.length > MAX_VOICES) this.voices.splice(0, this.voices.length - MAX_VOICES);
  }

  /** 次の n サンプルを作り、インターリーブ済みの s16le バッファで返す */
  process(n) {
    return Buffer.from(this.processSamples(n).buffer);
  }

  /** 左右を交互に並べた Int16Array を返す */
  processSamples(n) {
    const from = this.pos;
    const to = from + n;
    const L = new Float32Array(n);
    const R = new Float32Array(n);
    const room = [new Float32Array(n), new Float32Array(n)];
    const dly = [new Float32Array(n), new Float32Array(n)];
    for (const v of this.voices) v.render(L, R, room, dly, from, from, to);
    this.voices = this.voices.filter((v) => v.end > to);
    this.reverb.process(room[0], room[1], L, R, n);
    this.delay.process(dly[0], dly[1], L, R, n);

    // s16le。Int16Array はプラットフォームのバイト順で書くが、x86 / ARM ともリトルエンディアン
    const pcm = new Int16Array(n * 2);
    for (let j = 0; j < n; j++) {
      pcm[j * 2] = soft(L[j]) * 32767;
      pcm[j * 2 + 1] = soft(R[j]) * 32767;
    }
    this.pos = to;
    return pcm;
  }
}

// やわらかいクリップ (tanh の近似)
function soft(x) {
  x *= 0.8;
  if (x > 3) return 1;
  if (x < -3) return -1;
  const x2 = x * x;
  return (x * (27 + x2)) / (27 + 9 * x2);
}
