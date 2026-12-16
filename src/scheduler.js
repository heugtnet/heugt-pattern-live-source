// パターンからフレームごとのイベントを切り出す。
//
// 時刻 t (秒) とサイクル位置 c は cycleAt / timeAt で相互変換する。
// パターンの差し替えは次のサイクル境界で行い、そのフレームは境界の前後で
// 旧パターンと新パターンに分けてクエリするので、境界上の音は落ちない。
import { silence } from '@strudel/core';
import { makeEvent } from './events.js';

const MAX_HAPS_PER_FRAME = 64;
const CHUNK = 1 / 8;

export class Scheduler {
  constructor({ cps = 0.5 } = {}) {
    this.pattern = silence;
    this.code = '';
    this.cps = cps;
    this.defaultCps = cps;
    this.tOffset = 0;
    this.cycleOffset = 0;
    this.pending = null;
    this.onSwitch = null;
  }

  cycleAt(t) {
    return this.cycleOffset + (t - this.tOffset) * this.cps;
  }

  timeAt(c) {
    return this.tOffset + (c - this.cycleOffset) / this.cps;
  }

  /** 次のサイクル境界から pattern に切り替える。id は投稿キューの番号 (ローカルのファイルなら null) */
  queue(pattern, cps, code, id = null) {
    this.pending = { pattern, cps: cps ?? this.defaultCps, code, id };
  }

  /** [t0, t1) に発音するイベントを返す */
  step(t0, t1) {
    const c0 = this.cycleAt(t0);
    let c1 = this.cycleAt(t1);
    const out = [];
    const b = Math.ceil(c0);
    if (this.pending && b < c1) {
      this.collect(c0, b, out);
      const tb = this.timeAt(b);
      const p = this.pending;
      this.pending = null;
      this.pattern = p.pattern;
      this.code = p.code;
      this.cps = p.cps;
      this.tOffset = tb;
      this.cycleOffset = b;
      this.buffer = [];
      this.bufferEnd = b;
      this.onSwitch?.(p);
      c1 = this.cycleAt(t1);
      this.collect(b, c1, out);
    } else {
      this.collect(c0, c1, out);
    }
    return out;
  }

  // Strudel への問い合わせは毎フレームではなく CHUNK サイクル単位にまとめ、取り出した音を
  // buffer に溜めてフレームごとに配る (問い合わせの回数が数分の一になる)。
  // CHUNK の区切りはサイクル境界にそろうので、境界での差し替えとぶつからない
  collect(c0, c1, out) {
    if (c1 <= c0) return;
    if (this.bufferEnd === undefined || this.bufferEnd < c0) {
      this.buffer = [];
      this.bufferEnd = c0;
    }
    while (this.bufferEnd < c1) {
      const from = this.bufferEnd;
      const to = (Math.floor(from / CHUNK + 1e-9) + 1) * CHUNK;
      this.query(from, to);
      this.bufferEnd = to;
    }
    let n = 0;
    const rest = [];
    for (const h of this.buffer) {
      if (h.begin >= c1) {
        rest.push(h);
        continue;
      }
      if (h.begin < c0 || ++n > MAX_HAPS_PER_FRAME) continue;
      const ev = makeEvent(h.value, this.timeAt(h.begin), (h.end - h.begin) / this.cps, h.begin - Math.floor(h.begin));
      ev.cycle = h.begin;
      ev.durCycles = h.end - h.begin;
      out.push(ev);
    }
    this.buffer = rest;
  }

  query(c0, c1) {
    let haps;
    try {
      haps = this.pattern.queryArc(c0, c1);
    } catch (e) {
      console.error(`パターンのクエリに失敗したので無音にします: ${e.message}`);
      this.pattern = silence;
      return;
    }
    for (const h of haps) {
      if (!h.whole || !h.hasOnset()) continue;
      const begin = h.whole.begin.valueOf();
      if (begin < c0 || begin >= c1) continue;
      this.buffer.push({ begin, end: h.whole.end.valueOf(), value: h.value });
    }
    this.buffer.sort((a, b) => a.begin - b.begin);
  }
}
