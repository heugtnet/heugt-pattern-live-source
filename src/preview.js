import { evaluate } from './evaluate.js';
import { SR, LOOP_DEFAULTS, loopLength } from './loop.js';
import { Scheduler } from './scheduler.js';
import { Synth } from './synth.js';

/** 配信の AAC 化直前に相当するステレオ PCM を 1 周分作る。 */
export function renderPreview(code, options = {}) {
  const { minSeconds = LOOP_DEFAULTS.minSeconds, maxSeconds = LOOP_DEFAULTS.maxSeconds } = options;
  const { pattern, cps } = evaluate(code);
  const { fps, prerollSeconds } = LOOP_DEFAULTS;
  const len = loopLength(cps ?? LOOP_DEFAULTS.cps, fps, { minSeconds, maxSeconds });
  const frames = Math.round(len.seconds * fps);
  const spf = SR / fps;
  const prerollFrames = Math.ceil(Math.max(prerollSeconds, 1 / len.cps) * fps);
  const sched = new Scheduler({ cps: len.cps });
  sched.pattern = pattern;
  sched.cycleOffset = -(prerollFrames / fps) * len.cps;

  const synth = new Synth(SR);
  const pcm = new Int16Array(frames * spf * 2);
  const counts = new Uint32Array(len.cycles);
  let notesPerCycle = 0;
  let eventId = 0;
  let totalNotes = 0;
  for (let k = 0; k < prerollFrames + frames; k++) {
    for (const ev of sched.step(k / fps, (k + 1) / fps)) {
      // 配信では毎回新しい子プロセスで書き出す。ノイズの種になる ID も助走から振り直す。
      ev.id = eventId++;
      synth.trigger(ev);
      // フレームの途中でサイクルが切り替わる場合も、発音開始位置で数える。
      if (ev.cycle >= 0 && ev.cycle < len.cycles) {
        const cycle = Math.floor(ev.cycle);
        notesPerCycle = Math.max(notesPerCycle, ++counts[cycle]);
        totalNotes++;
      }
    }
    const chunk = synth.processSamples(spf);
    if (k >= prerollFrames) pcm.set(chunk, (k - prerollFrames) * spf * 2);
  }
  return { pcm, sampleRate: SR, ...len, notesPerCycle, totalNotes };
}
