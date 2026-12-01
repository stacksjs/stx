import type { StxOptions } from '@stacksjs/stx'
import { afterAll, describe, expect, it } from 'bun:test'
import { mkdir, rm, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { IMAGE_BUILTIN_PATTERN, servedTemplatesUseImageBuiltins } from '../src/image-warmup-scope'

const tempDirs: string[] = []

async function makeTempRoot(prefix = 'stx-img-warmup-edge-'): Promise<string> {
  const dir = path.join(os.tmpdir(), `${prefix}${Date.now()}-${Math.random().toString(36).slice(2)}`)
  await mkdir(dir, { recursive: true })
  tempDirs.push(dir)
  return dir
}

async function writeTree(root: string, files: Record<string, string>): Promise<void> {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(root, relPath)
    await mkdir(path.dirname(abs), { recursive: true })
    await Bun.write(abs, content)
  }
}

async function scan(
  files: Record<string, string>,
  options: Partial<StxOptions> = {},
  pages: string[] = ['views/index.stx'],
  pluginComponentDirs?: string[],
): Promise<boolean> {
  const root = await makeTempRoot()
  await writeTree(root, files)
  return servedTemplatesUseImageBuiltins(root, {
    pages,
    options: {
      componentsDir: 'components',
      layoutsDir: 'layouts',
      partialsDir: 'partials',
      ...options,
    },
    pluginComponentDirs: pluginComponentDirs?.map(d => path.resolve(root, d)),
  })
}

afterAll(async () => {
  await Promise.all(tempDirs.map(dir => rm(dir, { recursive: true, force: true })))
})

// =============================================================================
// 1. IMAGE_BUILTIN_PATTERN unit & false-positive tests
// =============================================================================

describe('IMAGE_BUILTIN_PATTERN', () => {
  it('matches all supported image builtin tags and directives', () => {
    const positives = [
      '<StxImage src="/hero.jpg" />',
      '<StxImage/>',
      '<StxImage>',
      '<StxImage\n  src="/hero.jpg"\n/>',
      '<Image src="/hero.jpg" />',
      '<Image/>',
      '<Image>',
      '<stx-image src="/hero.jpg"></stx-image>',
      '<stx-image/>',
      '<stx-img src="/hero.jpg" />',
      '<stx-img>',
      '@image("/hero.jpg")',
      '@image(\'/hero.jpg\', { width: 400 })',
      '@image   ("/hero.jpg")',
      '@image\t("/hero.jpg")',
    ]

    for (const sample of positives) {
      expect(IMAGE_BUILTIN_PATTERN.test(sample)).toBe(true)
    }
  })

  it('rejects false positives with similar tag or directive prefixes', () => {
    const negatives = [
      '<ImageGallery src="/hero.jpg" />',
      '<MyImage src="/hero.jpg" />',
      '<StxImageWrapper />',
      '<StxImage2 />',
      '<stx-image-gallery />',
      '<stx-image2 />',
      '<stx-img-card />',
      '<img src="/hero.jpg" />',
      '<image src="/hero.jpg" />',
      '@images("/hero.jpg")',
      '@imageUrl("/hero.jpg")',
      'const fn = image("/hero.jpg")',
      '<div data-tag="Image">text</div>',
      'StxImage without brackets',
    ]

    for (const sample of negatives) {
      expect(IMAGE_BUILTIN_PATTERN.test(sample)).toBe(false)
    }
  })
})

// =============================================================================
// 2. Direct detection and empty / missing inputs
// =============================================================================

describe('servedTemplatesUseImageBuiltins — direct detection & edge inputs', () => {
  it('returns false for empty pages list', async () => {
    expect(await scan({ 'components/Hero.stx': '<StxImage src="/a.png" />' }, {}, [])).toBe(false)
  })

  it('returns false when listed page file does not exist on disk', async () => {
    expect(await scan({}, {}, ['views/nonexistent.stx'])).toBe(false)
  })

  it('detects every direct builtin form on a page', async () => {
    for (const snippet of [
      '<StxImage src="/a.jpg" />',
      '<Image src="/a.jpg" />',
      '<stx-image src="/a.jpg"></stx-image>',
      '<stx-img src="/a.jpg" />',
      '@image("/a.jpg")',
    ]) {
      expect(await scan({ 'views/index.stx': snippet })).toBe(true)
    }
  })

  it('does not trigger on false positive component tags like <ImageGallery> or <MyImage>', async () => {
    expect(await scan({
      'views/index.stx': '<ImageGallery /><MyImage /><img src="/a.jpg" />',
      'components/ImageGallery.stx': '<figure><img src="/b.jpg" /></figure>',
      'components/MyImage.stx': '<picture><img src="/c.jpg" /></picture>',
    })).toBe(false)
  })

  it('ignores unused components, partials, and layouts containing image builtins', async () => {
    expect(await scan({
      'views/index.stx': '<main>plain page</main>',
      'components/UnusedHero.stx': '<StxImage src="/a.jpg" />',
      'partials/unused.stx': '<stx-img src="/a.jpg" />',
      'layouts/unused.stx': '@image("/a.jpg")',
    })).toBe(false)
  })
})

// =============================================================================
// 3. Transitive directive discovery
// =============================================================================

describe('servedTemplatesUseImageBuiltins — transitive directives', () => {
  it('discovers images through @extends and @layout', async () => {
    expect(await scan({
      'views/index.stx': '@extends("app")<p>hi</p>',
      'layouts/app.stx': '<header><Image src="/logo.png" /></header>@yield("content")',
    })).toBe(true)

    expect(await scan({
      'views/index.stx': '@layout("shell")<p>hi</p>',
      'layouts/shell.stx': '<stx-image src="/bg.webp"></stx-image>',
    })).toBe(true)
  })

  it('discovers images through @include, @partial, @includeIf, @includeWhen, and @includeUnless', async () => {
    expect(await scan({
      'views/index.stx': '@include("banner")',
      'partials/banner.stx': '<StxImage src="/b.jpg" />',
    })).toBe(true)

    expect(await scan({
      'views/index.stx': '@partial("footer")',
      'partials/footer.stx': '<stx-img src="/f.png" />',
    })).toBe(true)

    expect(await scan({
      'views/index.stx': '@includeIf("promo")',
      'partials/promo.stx': '@image("/p.jpg")',
    })).toBe(true)

    expect(await scan({
      'views/index.stx': '@includeWhen(user && isReady(1, "a,b"), "avatar", { size: 32 })',
      'partials/avatar.stx': '<Image src="/u.jpg" />',
    })).toBe(true)

    expect(await scan({
      'views/index.stx': '@includeUnless(isMinimal("x,y"), "hero-banner")',
      'partials/hero-banner.stx': '<StxImage src="/h.jpg" />',
    })).toBe(true)
  })

  it('resolves @includeFirst array fallback in order and stops at the first existing partial', async () => {
    // First missing, second exists with image -> true
    expect(await scan({
      'views/index.stx': '@includeFirst(["missing-a", "missing-b", "fallback"])',
      'partials/fallback.stx': '<StxImage src="/ok.jpg" />',
    })).toBe(true)

    // First exists without image, second has image -> stops at first, so false
    expect(await scan({
      'views/index.stx': '@includeFirst(["first-plain", "second-image"])',
      'partials/first-plain.stx': '<div>no images here</div>',
      'partials/second-image.stx': '<StxImage src="/never-reached.jpg" />',
    })).toBe(false)

    // All missing -> false
    expect(await scan({
      'views/index.stx': '@includeFirst(["nope1", "nope2"])',
    })).toBe(false)
  })

  it('handles @import aliasing between kebab-case, PascalCase, and lowercase, ignoring unused imports', async () => {
    // Imported as kebab-case, used as PascalCase
    expect(await scan({
      'views/index.stx': '@import("./widgets/hero-banner")<HeroBanner />',
      'views/widgets/hero-banner.stx': '<StxImage src="/hero.jpg" />',
    })).toBe(true)

    // Imported as PascalCase, used as kebab-case
    expect(await scan({
      'views/index.stx': '@import("./widgets/HeroBanner.stx")<hero-banner />',
      'views/widgets/HeroBanner.stx': '<stx-image src="/hero.jpg"></stx-image>',
    })).toBe(true)

    // Multiple arguments in a single @import
    expect(await scan({
      'views/index.stx': '@import("./widgets/plain", "./widgets/media-box")<MediaBox />',
      'views/widgets/plain.stx': '<div>plain</div>',
      'views/widgets/media-box.stx': '@image("/m.png")',
    })).toBe(true)

    // Imported but never rendered -> false
    expect(await scan({
      'views/index.stx': '@import("./widgets/hero-banner")<div>unused</div>',
      'views/widgets/hero-banner.stx': '<StxImage src="/hero.jpg" />',
    })).toBe(false)
  })

  it('supports @component with relative ./ and ../ paths as well as named components', async () => {
    expect(await scan({
      'views/blog/post.stx': '@component("./parts/Figure")@endcomponent',
      'views/blog/parts/Figure.stx': '<StxImage src="/fig.png" />',
    }, {}, ['views/blog/post.stx'])).toBe(true)

    expect(await scan({
      'views/blog/post.stx': '@component("../shared/Cover.stx")@endcomponent',
      'views/shared/Cover.stx': '<Image src="/cover.jpg" />',
    }, {}, ['views/blog/post.stx'])).toBe(true)

    expect(await scan({
      'views/index.stx': '@component("CardHeader")@endcomponent',
      'components/card-header.stx': '<stx-img src="/ch.png" />',
    })).toBe(true)
  })

  it('handles malformed, unclosed, and non-literal directive arguments gracefully', async () => {
    expect(await scan({
      'views/index.stx': [
        '@include(dynamicPartialName)',
        '@includeWhen(cond, getPartial())',
        '@import(dynamicComp)',
        '@includeFirst([dynamicOne])',
        '@include("unterminated',
      ].join('\n'),
      'partials/something.stx': '<StxImage src="/x.jpg" />',
    })).toBe(false)
  })
})

// =============================================================================
// 4. Component Directory Nesting, Depth Limit, Precedence & Cycles
// =============================================================================

describe('servedTemplatesUseImageBuiltins — directories, depth, precedence, cycles, symlinks', () => {
  it('resolves nested subdirectories inside componentsDir up to depth 8 and skips deeper or hidden dirs', async () => {
    // Depth 7 (within depth < 8 scan limit): 7 nested folders under components/
    const depth7Path = 'components/d1/d2/d3/d4/d5/d6/d7/DeepCard.stx'
    expect(await scan({
      'views/index.stx': '<DeepCard />',
      [depth7Path]: '<StxImage src="/d7.jpg" />',
    })).toBe(true)

    // Depth 9 (exceeds depth < 8 limit): should not be traversed
    const depth9Path = 'components/d1/d2/d3/d4/d5/d6/d7/d8/d9/TooDeep.stx'
    expect(await scan({
      'views/index.stx': '<TooDeep />',
      [depth9Path]: '<StxImage src="/d9.jpg" />',
    })).toBe(false)

    // Dot-directories and node_modules inside componentsDir are skipped
    expect(await scan({
      'views/index.stx': '<HiddenComp /><ModComp />',
      'components/.hidden/HiddenComp.stx': '<StxImage src="/h.jpg" />',
      'components/node_modules/ModComp.stx': '<StxImage src="/m.jpg" />',
    })).toBe(false)
  })

  it('enforces precedence: page components > componentsDir > additionalComponentsDirs > pluginComponentDirs > fallbackComponentsDir', async () => {
    // 1. additionalComponentsDirs used when not in componentsDir
    expect(await scan({
      'views/index.stx': '<Promo />',
      'extra-ui/Promo.stx': '<StxImage src="/extra.jpg" />',
    }, { additionalComponentsDirs: ['extra-ui'] })).toBe(true)

    // 2. componentsDir overrides additionalComponentsDirs
    expect(await scan({
      'views/index.stx': '<Promo />',
      'components/Promo.stx': '<div>plain override</div>',
      'extra-ui/Promo.stx': '<StxImage src="/extra.jpg" />',
    }, { additionalComponentsDirs: ['extra-ui'] })).toBe(false)

    // 3. additionalComponentsDirs overrides pluginComponentDirs
    expect(await scan({
      'views/index.stx': '<Promo />',
      'extra-ui/Promo.stx': '<div>extra override</div>',
      'plugins/ui/Promo.stx': '<StxImage src="/plugin.jpg" />',
    }, { additionalComponentsDirs: ['extra-ui'] }, ['views/index.stx'], ['plugins/ui'])).toBe(false)

    // 4. pluginComponentDirs overrides fallbackComponentsDir
    expect(await scan({
      'views/index.stx': '<Promo />',
      'plugins/ui/Promo.stx': '<div>plugin override</div>',
      'fallback-ui/Promo.stx': '<StxImage src="/fallback.jpg" />',
    }, { fallbackComponentsDir: 'fallback-ui' }, ['views/index.stx'], ['plugins/ui'])).toBe(false)

    // 5. fallbackComponentsDir used when nothing higher defines it
    expect(await scan({
      'views/index.stx': '<Promo />',
      'fallback-ui/Promo.stx': '<StxImage src="/fallback.jpg" />',
    }, { fallbackComponentsDir: 'fallback-ui' })).toBe(true)

    // 6. page-local components/ overrides componentsDir
    expect(await scan({
      'views/shop/index.stx': '<Badge />',
      'views/shop/components/Badge.stx': '<span>local plain</span>',
      'components/Badge.stx': '<StxImage src="/global.jpg" />',
    }, {}, ['views/shop/index.stx'])).toBe(false)
  })

  it('terminates cleanly on circular component tags and circular includes', async () => {
    // Cycle with no image -> false
    expect(await scan({
      'views/index.stx': '<Alpha />',
      'components/Alpha.stx': '<Beta />',
      'components/Beta.stx': '<Gamma />',
      'components/Gamma.stx': '<Alpha />',
    })).toBe(false)

    // Cycle where one node also leads to an image -> true
    expect(await scan({
      'views/index.stx': '<Alpha />',
      'components/Alpha.stx': '<Beta /><Leaf />',
      'components/Beta.stx': '<Alpha />',
      'components/Leaf.stx': '<StxImage src="/leaf.jpg" />',
    })).toBe(true)

    // Direct self-include cycle -> false
    expect(await scan({
      'views/index.stx': '@include("loop")',
      'partials/loop.stx': '@include("loop")<div>done</div>',
    })).toBe(false)
  })

  it('handles valid symlinks and broken symlinks safely', async () => {
    const root = await makeTempRoot('stx-img-symlink-edge-')
    await writeTree(root, {
      'shared/real-photo.stx': '<StxImage src="/sym.jpg" />',
      'views/valid.stx': '<RealPhoto />',
      'views/broken.stx': '<BrokenLink />',
    })
    await mkdir(path.join(root, 'components'), { recursive: true })
    await symlink(
      path.join(root, 'shared/real-photo.stx'),
      path.join(root, 'components/real-photo.stx'),
    )
    await symlink(
      path.join(root, 'shared/does-not-exist.stx'),
      path.join(root, 'components/BrokenLink.stx'),
    )

    expect(await servedTemplatesUseImageBuiltins(root, {
      pages: ['views/valid.stx'],
      options: { componentsDir: 'components' },
    })).toBe(true)

    expect(await servedTemplatesUseImageBuiltins(root, {
      pages: ['views/broken.stx'],
      options: { componentsDir: 'components' },
    })).toBe(false)
  })

  it('scans across multiple pages and returns true when only a later page uses an image', async () => {
    expect(await scan({
      'views/home.stx': '<h1>Home</h1>',
      'views/about.stx': '<p>About</p>',
      'views/gallery.stx': '<GalleryItem />',
      'components/GalleryItem.stx': '<stx-img src="/pic.webp" />',
    }, {}, ['views/home.stx', 'views/about.stx', 'views/gallery.stx'])).toBe(true)
  })
})
