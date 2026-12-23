# heugt Pattern Live

Pattern Live turns [Strudel](https://strudel.cc/) patterns into looping videos with synchronized sound and animation. Each note appears on a clock face when it plays. The renderer can stream the loops to YouTube Live or write them to a file.

This is an independent heugt.net project. It uses Strudel and is unaffiliated with the Strudel project.

## Render a pattern

On Linux, install Node.js 22 or later, npm, `nice`, and FFmpeg with libx264, AAC and drawtext support. The renderer expects DejaVu Sans Mono at `/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf`. On Debian, the relevant system packages are `coreutils`, `ffmpeg` and `fonts-dejavu-core`.

Run these commands from the repository root. No compilation, account or stream key is needed for file output.

```sh
npm ci
mkdir -p out
node src/check.js examples/01-clock.js
node src/segment.js --code examples/01-clock.js --out out/clock.ts
node src/stream.js --code examples/01-clock.js --out out/stream.flv --duration 120
```

The first output is a single loop. The second repeats it for approximately two minutes. Try a different file from [examples](examples/) or run `npm test` to check the renderer.

## Build the browser preview

The [submission page](https://heugt.net/live/) plays a pattern in the browser before it is sent. The script it loads, `strudel-preview.js`, is an unminified bundle of [src/preview.js](src/preview.js), the renderer modules it shares with the stream, and Strudel. To build it, run these commands from the repository root. FFmpeg is not needed.

```sh
npm ci --include=dev
npm run build:preview
```

The result is `preview/strudel-preview.js`, a single ES module. [package-lock.json](package-lock.json) pins the versions of esbuild and the bundled packages. To compare your build with the script the site serves:

```sh
curl -fsS https://heugt.net/live/strudel-preview.js | cmp - preview/strudel-preview.js
```

No output means that the files are identical. The site links to the tag its script was built from, so check out that tag before comparing.

## Stream to YouTube Live

Set `STREAM_KEY` in your environment. The key appears in the FFmpeg process arguments, so restrict access to process listings and logs. Keep credentials out of Git.

```sh
node src/stream.js --code examples/01-clock.js --dir segments \
  --out "rtmp://a.rtmp.youtube.com/live2/${STREAM_KEY}"
```

Without `--duration`, the stream runs until stopped. The pattern supplied with `--code` plays at startup and whenever the queue is empty.

For systemd, adapt [pattern-live.service](pattern-live.service) to your service account, installation directory and writable segment directory. Use [stream.env.example](stream.env.example) as a template for `/etc/pattern-live.env`. Set its owner to root and its permissions to 600.

## Optional queue

The renderer works standalone. The submission website and queue server are separate services and are outside this repository.

To connect your own queue, add `--queue https://example.invalid/api/live` with your server's URL and set `LIVE_TOKEN` to the shared secret. Use a dedicated queue because the renderer resets its state on startup.

[The queue client](src/queue.js) sends JSON via HTTP POST with Bearer authentication. Each successful response must contain `"ok": true`.

| Path | Example request | Expected behavior |
| --- | --- | --- |
| `/reset` | `{}` | Requeue unfinished work and mark the currently playing item as done. |
| `/next` | `{"claim":true}` | Return `queued` (waiting count) and `item` (an object with `id` and `code`, or null). With `claim: false`, record a heartbeat without taking an item. |
| `/report` | `{"id":1,"status":"ready"}` | Record `ready`, `playing` or `rejected`. Rejections can include an `error` message. |

## License

Copyright © 2026 heugtnet contributors. Licensed under the [GNU Affero General Public License, version 3 or later](LICENSE), without warranty.

Strudel is copyright its contributors and licensed under AGPL-3.0-or-later. Dependencies are installed separately. See [package-lock.json](package-lock.json) for versions and licenses and the installed packages for their copyright notices.
