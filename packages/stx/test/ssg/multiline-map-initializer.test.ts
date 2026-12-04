import { expect, it } from 'bun:test'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { generateStaticSite } from '../../src/ssg'
import { createTempDir } from '../../src/temp-dir'

it.each(['const', 'export const'])('builds a page using a multiline %s map initializer (#2331)', async (declaration) => {
  const root = createTempDir('stx-ssg-multiline-map-')
  try {
    await Bun.write(path.join(root, 'pages/index.stx'), `<script server>
${declaration} sections = ['a', 'b'].map(section => ({
  title: section,
  body: section,
}))
const count = sections.length
</script>
@foreach (sections as section)
  <p>{{ section.title }}: {{ section.body }}</p>
@endforeach
<footer>{{ count }} sections</footer>`)

    const result = await generateStaticSite({
      pagesDir: path.join(root, 'pages'),
      outputDir: path.join(root, 'dist'),
      componentsDir: path.join(root, 'components'),
      layoutsDir: path.join(root, 'layouts'),
      partialsDir: path.join(root, 'partials'),
      cache: false,
      sitemap: false,
      robots: false,
      failOnServerScriptError: true,
    })
    expect(result.errors).toEqual([])
    expect(result.failedCount).toBe(0)
    expect(result.successCount).toBe(1)
    const html = await Bun.file(path.join(root, 'dist/index.html')).text()
    expect(html).toContain('<p>a: a</p>')
    expect(html).toContain('<p>b: b</p>')
    expect(html).toContain('<footer>2 sections</footer>')
  }
  finally {
    await rm(root, { recursive: true, force: true })
  }
})
