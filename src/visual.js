// イベントを絵にする。サイクル = 時計の 1 周。
//
//   角度   … サイクル内の位置 (12 時が 0、時計回り)。針が今の位置
//   半径   … 音の高さ (midi 24..96)
//   明るさ … envAt (シンセと同じエンベロープ)
//   色     … 音色 (s)。.color("...") で上書き可
// 鳴り終わった音は点として 1 サイクル残り、同じ音色どうしを線でつなぐ。
// パターンの形がそのまま図形として見える。
// ドラムは中心 (bd, タム) と外周 (sd, cp, hh, …) に出す。
//
// 配信のエンコード負荷を下げるため、背景は平坦な暗色で、ノイズ状の描画はしない。
import { envAt } from './events.js';

const TAU = Math.PI * 2;

const PALETTE = {
  sine: [90, 220, 255],
  triangle: [120, 255, 170],
  sawtooth: [255, 150, 60],
  square: [255, 80, 200],
  white: [230, 230, 230],
  pink: [255, 190, 210],
  brown: [200, 150, 110],
  bd: [255, 70, 60],
  sd: [255, 230, 120],
  hh: [190, 200, 255],
  oh: [160, 180, 255],
  cp: [255, 170, 230],
  rim: [170, 255, 255],
  lt: [255, 140, 90],
  mt: [255, 160, 100],
  ht: [255, 180, 110],
  cr: [230, 230, 200],
  rd: [210, 220, 200],
  unknown: [150, 150, 150],
};
const NAMED = {
  red: [255, 60, 60], orange: [255, 150, 40], yellow: [255, 230, 60], green: [80, 255, 120],
  cyan: [60, 230, 255], blue: [70, 120, 255], purple: [170, 90, 255], magenta: [255, 70, 220],
  pink: [255, 150, 200], white: [240, 240, 240], gray: [140, 140, 140], grey: [140, 140, 140],
};

function colorOf(ev) {
  if (ev.color) {
    const c = ev.color.trim().toLowerCase();
    if (NAMED[c]) return NAMED[c];
    const m = /^#?([0-9a-f]{6})$/.exec(c);
    if (m) {
      const v = parseInt(m[1], 16);
      return [v >> 16, (v >> 8) & 255, v & 255];
    }
  }
  return PALETTE[ev.kind === 'unknown' ? 'unknown' : ev.s] ?? PALETTE.triangle;
}

const BG = [8, 10, 16];
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export class Visual {
  constructor(width, height) {
    this.w = width;
    this.h = height;
    this.px = new Uint8ClampedArray(width * height * 3);
    this.events = [];
    this.cx = width - height * 0.5 - height * 0.04;
    this.cy = height / 2;
    this.rOuter = height * 0.44;
    this.rMin = height * 0.12;
    this.rMax = height * 0.38;
    this.base = null;
  }

  // 背景色と動かない目盛り (オクターブごとの円と外周) は一度だけ描いておき、毎フレームはコピーするだけ
  baseLayer() {
    const px = this.px;
    for (let i = 0; i < px.length; i += 3) {
      px[i] = BG[0];
      px[i + 1] = BG[1];
      px[i + 2] = BG[2];
    }
    for (const m of [36, 48, 60, 72, 84]) this.ring(this.radiusOf(m), 1, [255, 255, 255], 0.05);
    this.ring(this.rOuter, 1, [255, 255, 255], 0.09);
    return new Uint8ClampedArray(px);
  }

  add(ev) {
    ev.rgb = colorOf(ev);
    this.events.push(ev);
  }

  radiusOf(midi) {
    return this.rMin + (this.rMax - this.rMin) * clamp01((midi - 24) / 72);
  }

  pos(cyclePos, r) {
    const a = cyclePos * TAU - Math.PI / 2;
    return [this.cx + Math.cos(a) * r, this.cy + Math.sin(a) * r];
  }

  /** 時刻 t (秒)、サイクル位置 cycle での 1 フレームを描いて RGB24 を返す */
  draw(t, cycle) {
    // 1 サイクルより古く、鳴り終わった音を捨てる
    this.events = this.events.filter((ev) => t < ev.t0 + ev.life || cycle - ev.cycle < 1);
    const sorted = this.events;

    // 背景。bd で少し持ち上がる
    let lift = 0;
    for (const ev of sorted) if (ev.s === 'bd' && ev.kind === 'drum') lift += envAt(ev, t - ev.t0) * ev.gain;
    lift = Math.min(1, lift);
    this.base ??= this.baseLayer();
    const px = this.px;
    px.set(this.base);
    // 全画素への加算は重いので、目に見えるほど明るくなるときだけ
    if (lift > 0.02) {
      const r = 22 * lift;
      const g = 6 * lift;
      const b = 4 * lift;
      for (let i = 0; i < px.length; i += 3) {
        px[i] += r;
        px[i + 1] += g;
        px[i + 2] += b;
      }
    }

    // 残像: 同じ音色の音を発音順に線でつなぐ
    const groups = new Map();
    for (const ev of sorted) {
      if (ev.kind !== 'tone' && ev.kind !== 'noise') continue;
      const fade = 1 - (cycle - ev.cycle);
      if (fade <= 0) continue;
      const key = ev.s + (ev.color ?? '');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(ev);
    }
    for (const evs of groups.values()) {
      evs.sort((a, b) => a.t0 - b.t0);
      for (let i = 0; i < evs.length; i++) {
        const ev = evs[i];
        const fade = 1 - (cycle - ev.cycle);
        const [x, y] = this.pos(ev.cyclePos, this.radiusOf(ev.midi));
        this.disc(x, y, 2.2, ev.rgb, 0.5 * fade);
        if (i > 0) {
          const p = evs[i - 1];
          const [px0, py0] = this.pos(p.cyclePos, this.radiusOf(p.midi));
          this.line(px0, py0, x, y, 1.2, ev.rgb, 0.22 * Math.min(fade, 1 - (cycle - p.cycle)));
        }
      }
    }

    // 針
    const [hx, hy] = this.pos(cycle % 1, this.rOuter);
    this.line(this.cx, this.cy, hx, hy, 1.2, [255, 255, 255], 0.18);
    this.disc(hx, hy, 3, [255, 255, 255], 0.6);

    // 鳴っている音
    for (const ev of sorted) {
      const age = t - ev.t0;
      if (age < 0 || age >= ev.life) continue;
      const env = envAt(ev, age);
      if (env <= 0.002) continue;
      if (ev.kind === 'drum') this.drawDrum(ev, env, t, cycle);
      else if (ev.kind === 'unknown') {
        const [x, y] = this.pos(ev.cyclePos, this.rOuter - 10);
        this.disc(x, y, 3, ev.rgb, env);
      } else this.drawTone(ev, env, cycle);
    }

    return px;
  }

  drawTone(ev, env, cycle) {
    const r = this.radiusOf(ev.midi);
    // フィルタが閉じているほど暗く・小さく
    const bright = ev.cutoff === undefined ? 1 : 0.35 + 0.65 * clamp01(Math.log(ev.cutoff / 80) / Math.log(10000 / 80));
    const a = env * bright;
    // 音価の分だけ円弧を伸ばす
    const span = Math.min(cycle - ev.cycle, ev.durCycles, 1);
    if (span > 0) this.arc(r, ev.cyclePos, ev.cyclePos + span, 2 + 3 * ev.gain, ev.rgb, 0.55 * a);
    const [x, y] = this.pos(ev.cyclePos, r);
    const size = (4 + 10 * ev.gain) * (0.5 + 0.5 * env);
    this.halo(x, y, size * 2.6, ev.rgb, 0.35 * a);
    if (ev.s === 'sawtooth' || ev.s === 'square') this.ringAt(x, y, size, 2.2, ev.rgb, a);
    else this.disc(x, y, size, ev.rgb, a);
  }

  drawDrum(ev, env, t, cycle) {
    const g = ev.gain * env;
    const c = ev.rgb;
    switch (ev.s) {
      case 'bd':
        this.halo(this.cx, this.cy, 30 + 70 * g, c, 0.35 * g);
        this.disc(this.cx, this.cy, 10 + 34 * g, c, g);
        break;
      case 'lt':
      case 'mt':
      case 'ht': {
        const r = { lt: 0.09, mt: 0.07, ht: 0.05 }[ev.s] * this.h;
        this.ring(r + 8 * g, 2 + 3 * g, c, g);
        break;
      }
      case 'sd':
        this.ring(this.rOuter, 1.5 + 7 * g, c, g);
        break;
      case 'cp':
        this.arcDashed(this.rOuter + 6, 2 + 5 * g, c, g);
        break;
      case 'rim': {
        const [x, y] = this.pos(ev.cyclePos, this.rOuter);
        this.disc(x, y, 3 + 5 * g, c, g);
        break;
      }
      case 'cr':
      case 'rd':
        for (let k = 0; k < 16; k++) this.tick(k / 16, 8 + 26 * g, 1.5, c, 0.7 * g);
        break;
      default: // hh oh
        this.tick(ev.cyclePos, (ev.s === 'oh' ? 16 : 8) + 22 * g, 2, c, g);
    }
  }

  // ---- 描画プリミティブ (加算合成、アンチエイリアス付き) -------------------

  plot(i, rgb, a) {
    const px = this.px;
    px[i] += rgb[0] * a;
    px[i + 1] += rgb[1] * a;
    px[i + 2] += rgb[2] * a;
  }

  disc(cx, cy, r, rgb, alpha) {
    if (alpha <= 0.002) return;
    const x0 = Math.max(0, Math.floor(cx - r - 1));
    const x1 = Math.min(this.w - 1, Math.ceil(cx + r + 1));
    const y0 = Math.max(0, Math.floor(cy - r - 1));
    const y1 = Math.min(this.h - 1, Math.ceil(cy + r + 1));
    for (let y = y0; y <= y1; y++) {
      const dy = y + 0.5 - cy;
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - cx;
        const cov = r + 0.5 - Math.sqrt(dx * dx + dy * dy);
        if (cov <= 0) continue;
        this.plot((y * this.w + x) * 3, rgb, alpha * (cov > 1 ? 1 : cov));
      }
    }
  }

  halo(cx, cy, r, rgb, alpha) {
    if (alpha <= 0.002) return;
    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(this.w - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(this.h - 1, Math.ceil(cy + r));
    const inv = 1 / r;
    for (let y = y0; y <= y1; y++) {
      const dy = y + 0.5 - cy;
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - cx;
        const f = 1 - Math.sqrt(dx * dx + dy * dy) * inv;
        if (f <= 0) continue;
        this.plot((y * this.w + x) * 3, rgb, alpha * f * f);
      }
    }
  }

  ringAt(cx, cy, r, width, rgb, alpha) {
    if (alpha <= 0.002) return;
    const R = r + width;
    const x0 = Math.max(0, Math.floor(cx - R));
    const x1 = Math.min(this.w - 1, Math.ceil(cx + R));
    const y0 = Math.max(0, Math.floor(cy - R));
    const y1 = Math.min(this.h - 1, Math.ceil(cy + R));
    const hw = width / 2;
    for (let y = y0; y <= y1; y++) {
      const dy = y + 0.5 - cy;
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - cx;
        const cov = hw + 0.5 - Math.abs(Math.sqrt(dx * dx + dy * dy) - r);
        if (cov <= 0) continue;
        this.plot((y * this.w + x) * 3, rgb, alpha * (cov > 1 ? 1 : cov));
      }
    }
  }

  line(x0, y0, x1, y1, width, rgb, alpha) {
    if (alpha <= 0.002) return;
    const hw = width / 2;
    const bx0 = Math.max(0, Math.floor(Math.min(x0, x1) - hw - 1));
    const bx1 = Math.min(this.w - 1, Math.ceil(Math.max(x0, x1) + hw + 1));
    const by0 = Math.max(0, Math.floor(Math.min(y0, y1) - hw - 1));
    const by1 = Math.min(this.h - 1, Math.ceil(Math.max(y0, y1) + hw + 1));
    const vx = x1 - x0;
    const vy = y1 - y0;
    const len2 = vx * vx + vy * vy || 1e-9;
    for (let y = by0; y <= by1; y++) {
      const py = y + 0.5 - y0;
      for (let x = bx0; x <= bx1; x++) {
        const pxx = x + 0.5 - x0;
        let u = (pxx * vx + py * vy) / len2;
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        const dx = pxx - u * vx;
        const dy = py - u * vy;
        const cov = hw + 0.5 - Math.sqrt(dx * dx + dy * dy);
        if (cov <= 0) continue;
        this.plot((y * this.w + x) * 3, rgb, alpha * (cov > 1 ? 1 : cov));
      }
    }
  }

  // 円弧: 円環に入る画素だけを行ごとに走査する。線分をつなぐと継ぎ目が加算で
  // 明るい粒になるので使わない。p0..p1 はサイクル位置 (12 時が 0、時計回り)
  arc(r, p0, p1, width, rgb, alpha, dashes = 0) {
    if (alpha <= 0.002) return;
    const span = p1 - p0;
    const full = span >= 1 && !dashes;
    const hw = width / 2;
    const ro = r + hw + 1;
    const ri = Math.max(0, r - hw - 1);
    const { cx, cy, w } = this;
    const y0 = Math.max(0, Math.floor(cy - ro));
    const y1 = Math.min(this.h - 1, Math.ceil(cy + ro));
    for (let y = y0; y <= y1; y++) {
      const dy = y + 0.5 - cy;
      if (Math.abs(dy) > ro) continue;
      const xo = Math.sqrt(ro * ro - dy * dy);
      const xi = Math.abs(dy) < ri ? Math.sqrt(ri * ri - dy * dy) : -1;
      const spans = xi < 0 ? [[-xo, xo]] : [[-xo, -xi], [xi, xo]];
      for (const [a, b] of spans) {
        const xa = Math.max(0, Math.floor(cx + a));
        const xb = Math.min(w - 1, Math.ceil(cx + b));
        for (let x = xa; x <= xb; x++) {
          const dx = x + 0.5 - cx;
          const d = Math.sqrt(dx * dx + dy * dy);
          let cov = hw + 0.5 - Math.abs(d - r);
          if (cov <= 0) continue;
          if (cov > 1) cov = 1;
          if (!full) {
            let pos = (Math.atan2(dy, dx) + Math.PI / 2) / TAU;
            pos -= Math.floor(pos);
            let rel;
            let len;
            let scale;
            if (dashes) {
              rel = pos * dashes;
              rel -= Math.floor(rel);
              len = 0.5;
              scale = (TAU * d) / dashes;
            } else {
              rel = pos - p0;
              rel -= Math.floor(rel);
              len = span;
              scale = TAU * d;
            }
            // 端から何画素内側か (外側なら負)
            const inside = rel <= len ? Math.min(rel, len - rel) : -Math.min(rel - len, 1 - rel);
            const ca = inside * scale + 0.5;
            if (ca <= 0) continue;
            if (ca < 1) cov *= ca;
          }
          this.plot((y * w + x) * 3, rgb, alpha * cov);
        }
      }
    }
  }

  ring(r, width, rgb, alpha) {
    this.arc(r, 0, 1, width, rgb, alpha);
  }

  arcDashed(r, width, rgb, alpha) {
    this.arc(r, 0, 1, width, rgb, alpha, 24);
  }

  tick(cyclePos, len, width, rgb, alpha) {
    const [x0, y0] = this.pos(cyclePos, this.rOuter + 2);
    const [x1, y1] = this.pos(cyclePos, this.rOuter + 2 + len);
    this.line(x0, y0, x1, y1, width, rgb, alpha);
  }
}
