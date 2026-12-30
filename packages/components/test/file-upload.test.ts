import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { defaultConfig } from '../../stx/src/config'
import { processDirectives } from '../../stx/src/process'

const root = join(import.meta.dir, '..')
const upload = join(root, 'src/ui/file-upload/FileUpload.stx')

test('FileUpload renders a form-ready file input with dropzone and accessibility hooks', async () => {
  const html = await processDirectives(
    `@import('FileUpload', '${upload}')
<form method="POST" enctype="multipart/form-data">
  <FileUpload name="photo" accept="image/*" label="Drop a photo here" hint="JPEG or PNG up to 2 MB" />
</form>`,
    {},
    join(root, 'file-upload-fixture.stx'),
    { ...defaultConfig, root, cache: false, debug: false },
    new Set(),
  )

  expect(html).toContain('data-file-upload')
  expect(html).toContain('data-file-upload-zone')
  expect(html).toContain('data-file-upload-input')
  expect(html).toContain('type="file"')
  expect(html).toContain('Drop a photo here')
  expect(html).toContain('JPEG or PNG up to 2 MB')
})
