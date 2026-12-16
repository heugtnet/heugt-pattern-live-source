// 継ぎ目なくループできる AAC を作る (noise/make-noise-live.sh と同じ方法)。
//
// AAC は前後のフレームを重ねて波形を戻すので、1 周分だけをエンコードするとループの継ぎ目で
// 重ね合わせの相手がおらず、1 フレーム (21.3ms) だけ音が欠ける。そこで PCM を 3 周つないで
// エンコードし、真ん中の 1 周に当たる AAC フレームだけを取り出す。継ぎ目の両側に本物の
// 重ね合わせ相手が入る。条件: 1 周のサンプル数が 1024 の倍数であること。
import { spawn } from 'node:child_process';

export const AAC_FRAME = 1024;

/**
 * pcm: 1 周分の s16le ステレオ 48kHz。返り値は 1 周分の ADTS フレームを並べた Buffer
 */
export async function encodeLoopAac(pcm, { ffmpeg = 'ffmpeg', bitrate = '128k' } = {}) {
  const samples = pcm.length / 4;
  if (samples % AAC_FRAME) throw new Error(`ループのサンプル数 ${samples} が ${AAC_FRAME} の倍数ではありません`);
  const frames = samples / AAC_FRAME;

  const ff = spawn(ffmpeg, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 's16le', '-ar', '48000', '-ac', '2', '-i', 'pipe:0',
    '-c:a', 'aac', '-b:a', bitrate, '-f', 'adts', 'pipe:1',
  ], { stdio: ['pipe', 'pipe', 'inherit'] });
  const chunks = [];
  ff.stdout.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve, reject) => {
    ff.on('error', reject);
    ff.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`AAC のエンコードに失敗 (ffmpeg ${code})`))));
  });
  for (let i = 0; i < 3; i++) {
    if (!ff.stdin.write(pcm)) await new Promise((r) => ff.stdin.once('drain', r));
  }
  ff.stdin.end();
  await done;

  // ADTS フレームに切り分ける。索引 i のフレームは入力サンプル [(i-1)*1024, i*1024) を持つ
  // (先頭に priming が 1 枚ある)。2 周目の先頭は索引 frames + 1
  const data = Buffer.concat(chunks);
  const list = [];
  for (let pos = 0; pos + 7 <= data.length;) {
    if (data[pos] !== 0xff || (data[pos + 1] & 0xf0) !== 0xf0) throw new Error(`ADTS の同期を ${pos} バイト目で見失いました`);
    const size = ((data[pos + 3] & 0x03) << 11) | (data[pos + 4] << 3) | (data[pos + 5] >> 5);
    list.push(data.subarray(pos, pos + size));
    pos += size;
  }
  const middle = list.slice(frames + 1, frames + 1 + frames);
  if (middle.length !== frames) throw new Error(`AAC フレームが足りません (${list.length} 枚から ${frames} 枚を取れない)`);
  return Buffer.concat(middle);
}
