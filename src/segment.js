#!/usr/bin/env node
// 1 つのパターンを、継ぎ目なくループできる動画 (MPEG-TS) に書き出す。
//
//   node src/segment.js --code examples/01-clock.js --out out/01.ts
//
// 配信 (stream.js) はこの .ts を -c copy でつないで流すだけなので、ここは実時間で回る必要がない。
// e2-micro では CPU を絞られながら数分かけて書き出してよい。
//
// ループにするための作り:
//   - 長さは整数サイクル (minSeconds 以上)。ループの切れ目がサイクル境界にそろう
//   - 長さを映像フレームと AAC フレーム (1024 サンプル) の両方で割り切れる値に丸める。
//     そのためにテンポをわずかに (1% 未満) 変える
//   - 先頭の前に数秒の助走を回して捨てる。ループ先頭の時点で、直前のサイクルの残響・ディレイ・
//     残像がすでにある (周期がループ長を割り切るパターンなら、ループ末尾から戻ったときと同じ状態)
//   - 音声は aac-loop.js で継ぎ目を作る
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { evaluate } from './evaluate.js';
import { Scheduler } from './scheduler.js';
import { Synth } from './synth.js';
import { Visual } from './visual.js';
import { encodeLoopAac, AAC_FRAME } from './aac-loop.js';

const SR = 48000;
const gcd = (a, b) => (b ? gcd(b, a % b) : a);

export const SEGMENT_DEFAULTS = {
  size: '640x360',
  fps: 30,
  vbitrate: '1000k',
  abitrate: '128k',
  preset: 'veryfast',
  minSeconds: 30,
  maxSeconds: 90,
  prerollSeconds: 4,
  cps: 0.5,
  caption: 'write a pattern: heugt.net/live',
  font: '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf',
  ffmpeg: 'ffmpeg',
};

/** ループの長さを決める: { cycles, seconds, cps } */
export function loopLength(cps, fps, { minSeconds, maxSeconds }) {
  // Strudel のパターンは 4 や 8 サイクルで一巡するものが多いので、長さに収まるなら 4 の倍数、
  // 次に 2 の倍数のサイクル数にする (和音進行などがループの途中で切れないように)
  const shortest = Math.max(1, Math.ceil(minSeconds * cps - 1e-9));
  let cycles = [4, 2, 1].map((m) => Math.ceil(shortest / m) * m).find((n) => n / cps <= maxSeconds);
  if (cycles === undefined) cycles = Math.max(1, Math.floor(maxSeconds * cps));
  // 1/fps 秒と 1024/48000 (= 8/375) 秒の最小公倍数 = 8 / gcd(fps, 375) 秒
  if (!Number.isInteger(fps) || SR % fps) throw new Error(`fps (${fps}) は 48000 を割り切る整数にしてください`);
  const grid = 8 / gcd(fps, 375);
  const seconds = Math.max(grid, Math.round(cycles / cps / grid) * grid);
  return { cycles, seconds, cps: cycles / seconds };
}

/**
 * code を書き出す。返り値 { seconds, cycles, cps, frames }
 */
export async function renderSegment({ code, out, id = null, ...options }) {
  const o = { ...SEGMENT_DEFAULTS, ...options };
  const [W, H] = o.size.split('x').map(Number);
  const fps = Number(o.fps);
  const spf = SR / fps;
  const { pattern, cps: codeCps } = evaluate(code);
  const len = loopLength(codeCps ?? o.cps, fps, o);
  const frames = Math.round(len.seconds * fps);

  // 助走: prerollSeconds 以上かつ 1 サイクル以上。フレーム単位に切り上げ、サイクル 0 をフレーム境界に置く
  const prerollFrames = Math.ceil(Math.max(o.prerollSeconds, 1 / len.cps) * fps);
  const prerollSec = prerollFrames / fps;

  const sched = new Scheduler({ cps: len.cps });
  sched.pattern = pattern;
  sched.cps = len.cps;
  sched.tOffset = 0;
  sched.cycleOffset = -prerollSec * len.cps;

  // 1 回目: 音。フレームごとのイベントは絵のために取っておく
  const synth = new Synth(SR);
  const eventsByFrame = [];
  const pcm = Buffer.alloc(frames * spf * 4);
  for (let k = 0; k < prerollFrames + frames; k++) {
    const evs = sched.step(k / fps, (k + 1) / fps);
    for (const ev of evs) synth.trigger(ev);
    eventsByFrame.push(evs);
    const chunk = synth.process(spf);
    if (k >= prerollFrames) chunk.copy(pcm, (k - prerollFrames) * spf * 4);
  }
  if ((frames * spf) % AAC_FRAME) throw new Error('ループの長さが AAC フレームで割り切れません');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'strudel-seg-'));
  try {
    const aacFile = path.join(tmp, 'loop.aac');
    fs.writeFileSync(aacFile, await encodeLoopAac(pcm, { ffmpeg: o.ffmpeg, bitrate: o.abitrate }));

    // 画面の文字 (投稿のコードと案内)。円にかからない幅で、. か空白で折り返す
    const margin = Math.round(H / 24);
    const font = Math.max(10, Math.round(H / 34));
    const statusFont = Math.max(10, Math.round(H / 30));
    const spacing = Math.max(2, Math.round(H / 120));
    const cols = Math.max(20, Math.floor((W - 0.98 * H - 2 * margin) / (font * 0.6)));
    const rows = Math.min(14, Math.floor((H - 3 * margin - statusFont) / (font + spacing)));
    const codeFile = path.join(tmp, 'code.txt');
    const statusFile = path.join(tmp, 'status.txt');
    fs.writeFileSync(codeFile, wrapCode(code, cols, rows) || ' ');
    fs.writeFileSync(statusFile, id ? `${o.caption}   #${id}` : o.caption);
    const esc = (p) => p.replace(/\\/g, '/').replace(/:/g, '\\:');
    const vf = [
      `drawtext=fontfile=${esc(o.font)}:textfile=${esc(codeFile)}:expansion=none`
        + `:x=${margin}:y=h-th-${margin}:fontsize=${font}:line_spacing=${spacing}:fontcolor=white@0.72`,
      `drawtext=fontfile=${esc(o.font)}:textfile=${esc(statusFile)}:expansion=none`
        + `:x=${margin}:y=${margin}:fontsize=${statusFont}:fontcolor=white@0.85`,
      'format=yuv420p',
    ].join(',');

    // 2 回目: 絵。音声はできあがったファイルなので、パイプは映像の 1 本だけ
    const gop = fps * 2;
    const ff = spawn(o.ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-r', String(fps), '-i', 'pipe:0',
      '-i', aacFile,
      '-map', '0:v', '-map', '1:a', '-vf', vf,
      '-c:v', 'libx264', '-preset', o.preset, '-profile:v', 'high',
      '-b:v', o.vbitrate, '-maxrate', o.vbitrate, '-bufsize', o.vbitrate,
      '-x264-params', `nal-hrd=cbr:keyint=${gop}:min-keyint=${gop}:scenecut=0:bframes=0:open-gop=0`,
      '-c:a', 'copy', '-frames:v', String(frames),
      '-muxdelay', '0', '-muxpreload', '0', '-f', 'mpegts', out,
    ], { stdio: ['pipe', 'inherit', 'inherit'] });
    const exited = new Promise((resolve) => ff.on('exit', resolve));
    const visual = new Visual(W, H);
    const write = (buf) => new Promise((resolve, reject) => ff.stdin.write(buf, (e) => (e ? reject(e) : resolve())));
    for (let k = 0; k < prerollFrames + frames; k++) {
      for (const ev of eventsByFrame[k]) visual.add(ev);
      if (k < prerollFrames) continue;
      const tv = (k + 0.5) / fps;
      const px = visual.draw(tv, sched.cycleAt(tv));
      await write(Buffer.from(px.buffer, px.byteOffset, px.byteLength));
    }
    ff.stdin.end();
    const status = await exited;
    if (status !== 0) throw new Error(`映像のエンコードに失敗 (ffmpeg ${status})`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const result = { seconds: len.seconds, cycles: len.cycles, cps: len.cps, frames };
  // 確認用: ループ 1 周分の PCM (継ぎ目の検査に使う)
  if (o.keepPcm) result.pcm = pcm;
  return result;
}

export function wrapCode(code, cols, maxRows) {
  const rows = [];
  for (const raw of code.replace(/\t/g, '  ').split('\n')) {
    if (!raw.trim()) continue;
    const indent = raw.match(/^ */)[0].length;
    let rest = raw.trimStart();
    let first = true;
    while (rest.length) {
      const pad = ' '.repeat(first ? indent : indent + 2);
      const room = Math.max(8, cols - pad.length);
      let cut = room;
      if (rest.length > room) {
        const head = rest.slice(0, room + 1);
        const at = Math.max(head.lastIndexOf('.'), head.lastIndexOf(' ') + 1);
        if (at > room / 3) cut = at;
      }
      rows.push(pad + rest.slice(0, cut).trimEnd());
      rest = rest.slice(cut).trimStart();
      first = false;
    }
  }
  if (rows.length > maxRows) rows.splice(maxRows - 1, Infinity, '…');
  return rows.join('\n');
}

// ---- CLI ------------------------------------------------------------------
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { values: a } = parseArgs({
    options: {
      code: { type: 'string' },
      out: { type: 'string' },
      id: { type: 'string' },
      size: { type: 'string' },
      fps: { type: 'string' },
      vbitrate: { type: 'string' },
      preset: { type: 'string' },
      'min-seconds': { type: 'string' },
      'max-seconds': { type: 'string' },
      ffmpeg: { type: 'string' },
    },
  });
  if (!a.code || !a.out) {
    console.error('使い方: node src/segment.js --code <file.js> --out <file.ts> [--id N] [--size 640x360] [--fps 30]');
    process.exit(1);
  }
  const opts = {};
  if (a.size) opts.size = a.size;
  if (a.fps) opts.fps = Number(a.fps);
  if (a.vbitrate) opts.vbitrate = a.vbitrate;
  if (a.preset) opts.preset = a.preset;
  if (a['min-seconds']) opts.minSeconds = Number(a['min-seconds']);
  if (a['max-seconds']) opts.maxSeconds = Number(a['max-seconds']);
  if (a.ffmpeg) opts.ffmpeg = a.ffmpeg;
  const started = Date.now();
  try {
    const r = await renderSegment({ code: fs.readFileSync(a.code, 'utf8'), out: a.out, id: a.id, ...opts });
    // stream.js はこの 1 行 (JSON) を読む
    console.log(JSON.stringify({ ok: true, ...r, renderSeconds: (Date.now() - started) / 1000 }));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: e.message }));
    process.exit(2);
  }
}
