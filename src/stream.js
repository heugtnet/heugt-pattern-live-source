#!/usr/bin/env node
// 書き出し済みのループ動画をつないで YouTube Live に流し続ける。
//
//   LIVE_TOKEN=... node src/stream.js --code examples/01-clock.js \
//     --queue https://heugt.net/api/live --out rtmp://a.rtmp.youtube.com/live2/<KEY>
//
// 2 つの仕事を並行してする:
//   配信: 書き出し済みの .ts を -c copy で 1 本の配信につなぐ。CPU はほとんど使わない。
//         今のループを最低 --min-air 秒流し、放送待ちがあればループの切れ目で次へ。無ければ今のを繰り返す
//   書き出し: キューから 1 件ずつ取り出し、検査して segment.js で書き出す (nice 19 の子プロセス)。
//         実時間に縛られないので、e2-micro で CPU を絞られても配信は途切れない。遅れるのは放送開始だけ
// 投稿の状態 (書き出し中・放送待ち・放送中・不採用) はキューに報告し、heugt.net/live に表示される。
// --code は最初と、投稿が無いときに流すパターン。
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { validate } from './validate.js';
import { QueueApi } from './queue.js';

const { values: opt } = parseArgs({
  options: {
    code: { type: 'string' },
    queue: { type: 'string' },
    out: { type: 'string' },
    dir: { type: 'string', default: 'segments' },
    'min-air': { type: 'string', default: '60' },
    'max-ready': { type: 'string', default: '2' },
    poll: { type: 'string', default: '10' },
    duration: { type: 'string' }, // 確認用: 流す長さ (秒)。指定しなければ止めるまで
    realtime: { type: 'boolean', default: false }, // 確認用: ファイルに出すときも実時間で流す
    ffmpeg: { type: 'string', default: 'ffmpeg' },
  },
});
if (!opt.code || !opt.out) {
  console.error('使い方: node src/stream.js --code <idle.js> --out <rtmp://...|file.flv> [--queue URL] [--dir segments]');
  process.exit(1);
}
if (opt.queue && !process.env.LIVE_TOKEN) {
  console.error('--queue には環境変数 LIVE_TOKEN が要ります');
  process.exit(1);
}

const SEGMENT_JS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'segment.js');
const live = /^rtmps?:\/\//.test(opt.out);
const minAir = Number(opt['min-air']);
const maxReady = Number(opt['max-ready']);
const limit = opt.duration ? Number(opt.duration) : Infinity;
const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);
fs.mkdirSync(opt.dir, { recursive: true });

const api = opt.queue ? new QueueApi({ baseUrl: opt.queue, token: process.env.LIVE_TOKEN }) : null;
const report = (id, status, error) => api?.report(id, status, error).catch((e) => log(`報告に失敗 (#${id} ${status}): ${e.message}`));

// ---- 書き出し ---------------------------------------------------------------
/** segment.js を低い優先度で動かす。返り値は segment.js が出す JSON */
function renderFile(codeFile, outFile, id) {
  return new Promise((resolve) => {
    const args = [SEGMENT_JS, '--code', codeFile, '--out', outFile, '--ffmpeg', opt.ffmpeg];
    if (id) args.push('--id', String(id));
    const child = spawn('nice', ['-n', '19', process.execPath, ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
    let stdout = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.on('exit', () => {
      const line = stdout.trim().split('\n').reverse().find((l) => l.startsWith('{'));
      try {
        resolve(JSON.parse(line));
      } catch {
        resolve({ ok: false, error: 'Rendering failed.' });
      }
    });
  });
}

// 投稿が無いときのパターン。コードが変わっていなければ前回の書き出しを使う
async function idleSegment() {
  const code = fs.readFileSync(opt.code, 'utf8');
  const hash = crypto.createHash('sha256').update(code).digest('hex');
  const file = path.join(opt.dir, 'idle.ts');
  const metaFile = path.join(opt.dir, 'idle.json');
  try {
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    if (meta.hash === hash && fs.existsSync(file)) return { id: null, file, seconds: meta.seconds };
  } catch {}
  log('待機用のパターンを書き出しています…');
  const r = await renderFile(opt.code, file, null);
  if (!r.ok) throw new Error(`待機用のパターンを書き出せません: ${r.error}`);
  fs.writeFileSync(metaFile, JSON.stringify({ hash, seconds: r.seconds }));
  log(`待機用のパターン: ${r.seconds.toFixed(2)} 秒 (書き出し ${r.renderSeconds.toFixed(0)} 秒)`);
  return { id: null, file, seconds: r.seconds };
}

const ready = []; // 放送待ち { id, file, seconds }
let rendering = null;
let polling = false;

async function renderItem(item) {
  const v = await validate(item.code);
  if (!v.ok) {
    log(`#${item.id} を却下: ${v.error}`);
    await report(item.id, 'rejected', v.error);
    return;
  }
  const codeFile = path.join(opt.dir, `${item.id}.js`);
  const outFile = path.join(opt.dir, `${item.id}.ts`);
  fs.writeFileSync(codeFile, item.code);
  log(`#${item.id} を書き出しています…`);
  const r = await renderFile(codeFile, outFile, item.id);
  fs.rmSync(codeFile, { force: true });
  if (!r.ok) {
    log(`#${item.id} の書き出しに失敗: ${r.error}`);
    fs.rmSync(outFile, { force: true });
    await report(item.id, 'rejected', `Rendering failed: ${r.error}`);
    return;
  }
  log(`#${item.id} を書き出しました: ${r.seconds.toFixed(2)} 秒のループ (書き出し ${r.renderSeconds.toFixed(0)} 秒)`);
  ready.push({ id: item.id, file: outFile, seconds: r.seconds });
  await report(item.id, 'ready');
}

async function poll() {
  if (!api || polling) return;
  polling = true;
  try {
    const claim = !rendering && ready.length < maxReady;
    const r = await api.next(claim);
    if (r.item) {
      rendering = r.item;
      renderItem(r.item)
        .catch((e) => log(`#${r.item.id} の処理に失敗: ${e.message}`))
        .finally(() => {
          rendering = null;
          poll(); // 次をすぐ取りにいく
        });
    }
  } catch (e) {
    log(`キューとの通信に失敗: ${e.message}`);
  } finally {
    polling = false;
  }
}

// ---- 配信 -------------------------------------------------------------------
// ループ 1 回分を、時刻を offset だけずらして配信用 ffmpeg に渡す (-c copy なので軽い)。
// ループごとに TS の continuity counter が 0 に戻るので、配信用 ffmpeg は継ぎ目ごとに
// "Packet corrupt" と警告するが、フレームは欠けない (3 周で 896 × 3 フレームを確認済み)。
// 継ぎ目に discontinuity の印を付ける (-mpegts_flags +initial_discontinuity) と配信用 ffmpeg が終了するので付けない
function pushSegment(main, file, offset) {
  return new Promise((resolve, reject) => {
    const rem = spawn(opt.ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-i', file, '-map', '0', '-c', 'copy',
      '-output_ts_offset', offset.toFixed(6), '-muxdelay', '0', '-muxpreload', '0', '-f', 'mpegts', 'pipe:1',
    ], { stdio: ['ignore', 'pipe', 'inherit'] });
    rem.stdout.pipe(main.stdin, { end: false });
    // 配信用の ffmpeg が落ちたら、書き込み先が無くなって止まるので送出も止める
    const onMainExit = () => rem.kill('SIGKILL');
    main.once('exit', onMainExit);
    rem.on('close', () => main.off('exit', onMainExit));
    rem.on('error', reject);
    rem.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ループの送出に失敗 (ffmpeg ${code})`))));
  });
}

async function main() {
  if (api) {
    await api.reset().catch((e) => log(`キューの初期化に失敗: ${e.message}`));
  }
  let current = await idleSegment();
  const out = spawn(opt.ffmpeg, [
    '-hide_banner', '-loglevel', 'warning', '-y',
    ...(live || opt.realtime ? ['-re'] : []), '-f', 'mpegts', '-i', 'pipe:0',
    '-map', '0', '-c', 'copy', '-bsf:a', 'aac_adtstoasc', '-f', 'flv', opt.out,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  let outExited = false;
  out.on('exit', (code) => {
    outExited = true;
    log(`配信用の ffmpeg が終了しました (code ${code})`);
  });
  out.stdin.on('error', (e) => log(`配信用の ffmpeg への書き込みに失敗: ${e.message}`));

  let stopping = false;
  process.on('SIGINT', () => { stopping = true; });
  process.on('SIGTERM', () => { stopping = true; });
  if (api) {
    poll();
    setInterval(poll, Number(opt.poll) * 1000).unref();
  }

  let offset = 0;
  let aired = 0;
  log(`配信を始めます (${live ? 'RTMP' : opt.out})`);
  while (!stopping && !outExited && offset < limit) {
    await pushSegment(out, current.file, offset);
    offset += current.seconds;
    aired += current.seconds;
    if (ready.length && aired >= minAir) {
      const prev = current;
      current = ready.shift();
      aired = 0;
      log(`次のループ: #${current.id}`);
      report(current.id, 'playing');
      if (prev.id) fs.rmSync(prev.file, { force: true });
    }
  }
  out.stdin.end();
  await new Promise((r) => (outExited ? r() : out.on('exit', r)));
  process.exit(0);
}

main().catch((e) => {
  log(e.message);
  process.exit(1);
});
