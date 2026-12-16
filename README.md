# heugt Pattern Live

[Strudel](https://strudel.cc/) を使い、投稿されたパターンを音と映像のループに変換して配信する heugt.net の独立したプロジェクトです。Strudel 公式の配布物ではありません。

## レンダラー

Linux、Node.js 22 以上、npm、nice、FFmpeg（libx264、AAC、drawtext）と
`/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf` を用意します。
Debian 系のパッケージは coreutils、ffmpeg、fonts-dejavu-core です。
このディレクトリで実行します。JavaScript のコンパイルは不要です。

```sh
npm ci
mkdir -p out
node src/check.js examples/01-clock.js
node src/segment.js --code examples/01-clock.js --out out/clock.ts
node src/stream.js --code examples/01-clock.js --out out/stream.flv --duration 120
```

## 配信

`--duration` を省くと停止するまで待機パターンを繰り返します。自分の配信環境の
STREAM_KEY を設定して実行します。キーを含むプロセス引数の閲覧権限とログに注意してください。

```sh
node src/stream.js --code examples/01-clock.js --dir segments \
  --out "rtmp://a.rtmp.youtube.com/live2/${STREAM_KEY}"
```

systemd を使う場合は pattern-live.service を参考に、実行ユーザー、配置先、書き込み可能な
セグメント保存先を指定します。stream.env.example を参考に環境ファイルを作り、
root 所有、モード 600 で管理します。実値は Git に保存しないでください。

## 任意の外部キュー

投稿サイトとそのサーバーはこの配布物に含みません。自分で互換 API を用意する場合だけ
`--queue https://example.invalid/api/live` を追加し、サーバーと同じ LIVE_TOKEN を設定します。
起動時にキューの状態をリセットするため、専用の接続先を使ってください。

[src/queue.js](src/queue.js) は各エンドポイントに Bearer 認証で JSON を POST し、
成功時に `{"ok":true}` を期待します。

| パス | リクエスト例 | 動作 |
| --- | --- | --- |
| /reset | `{}` | 処理途中を待機に戻し、放送中を完了にする |
| /next | `{"claim":true}` | 応答に queued（待ち件数）と item（id と code を持つ投稿または null）を追加。false は生存通知のみ |
| /report | `{"id":1,"status":"ready"}` | ready、playing、rejected を報告。拒否時は error を添える |

## License

Copyright © 2026 heugtnet contributors. [GNU AGPL v3 or later](LICENSE), without warranty.
This project uses Strudel (copyright the Strudel contributors, AGPL-3.0-or-later).
Dependencies are installed separately. See package-lock.json for versions and licenses
and the installed packages for their respective copyright notices.
