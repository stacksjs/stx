import { WebView } from 'bun'
import { expect, it } from 'bun:test'
import { join } from 'node:path'
import { defaultConfig } from '../../stx/src/config'
import { processDirectives } from '../../stx/src/process'

it('still registers the browser player, forwards events once and pauses when its source clears', async () => {
  const root = join(import.meta.dir, '..')
  const component = join(root, 'src/ui/video/Video.stx')
  const html = await processDirectives(`@import('Video', '${component}')
<!doctype html><html><head></head><body>
<script client>
const url = state('')
const enabled = state(false)
window.probe = { url, enabled, plays: 0 }
</script><section><Video :src="url" :controls="enabled" :autoplay="enabled" :muted="enabled" :loop="enabled" @play="window.probe.plays++" /></section>
</body></html>`, {}, join(root, 'video-browser.stx'), { ...defaultConfig, root, cache: false, debug: false }, new Set())
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: request => new URL(request.url).pathname === '/'
      ? new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
      : new Response('', { status: 404 }),
  })
  const view = new WebView({
    headless: true,
    backend: process.platform !== 'darwin' || process.env.STX_IMAGE_BROWSER === 'chrome' ? { type: 'chrome', url: false } : undefined,
  })
  const ready = `!!window.probe && !!customElements.get('video-player') && !!document.querySelector('video-player').player`
  try {
    await view.navigate(server.url.href)
    for (let i = 0; i < 500; i++) {
      if (await view.evaluate(ready)) break
      await Bun.sleep(20)
    }
    expect(await view.evaluate(ready)).toBe(true)
    expect(await view.evaluate(`!!customElements.get('media-play-button')`)).toBe(true)
    const flags = `(() => {
      const player = document.querySelector('video-player');
      const fallback = player.querySelector('video[data-native-fallback]');
      return [player.hasAttribute('controls'), player.hasAttribute('autoplay'), player.hasAttribute('muted'), player.hasAttribute('loop'), fallback.hasAttribute('controls'), fallback.hasAttribute('muted'), fallback.hasAttribute('loop')];
    })()`
    expect(await view.evaluate(flags)).toEqual([false, false, false, false, false, false, false])
    await view.evaluate('window.probe.enabled.set(true)')
    await Bun.sleep(50)
    expect(await view.evaluate(flags)).toEqual([true, true, true, true, true, true, true])
    await view.evaluate('window.probe.enabled.set(false)')
    await Bun.sleep(50)
    expect(await view.evaluate(flags)).toEqual([false, false, false, false, false, false, false])
    await view.evaluate(`(() => {
      const player = document.querySelector('video-player');
      player.dispatchEvent(new CustomEvent('play', { bubbles: true }));
      window.probe.url.set('/movie.mp4');
    })()`)
    await Bun.sleep(50)
    expect(await view.evaluate('window.probe.plays')).toBe(1)
    expect(await view.evaluate(`document.querySelector('video-player').getAttribute('src')`)).toBe('/movie.mp4')
    await view.evaluate(`(() => {
      window.probe.pauses = 0;
      document.querySelector('video-player').player.pause = () => { window.probe.pauses++ };
      window.probe.url.set(null);
    })()`)
    await Bun.sleep(50)
    expect(await view.evaluate(`document.querySelector('video-player').hasAttribute('src')`)).toBe(false)
    expect(await view.evaluate('window.probe.pauses > 0')).toBe(true)
  }
  finally {
    view.close()
    server.stop(true)
  }
}, 30_000)
