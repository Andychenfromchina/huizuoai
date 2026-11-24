import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const dist = fileURLToPath(new URL('../../apps/web/dist/', import.meta.url))

test('Huizuo product identity reaches both built HTML pages', async () => {
  for (const page of ['index.html', 'preview.html']) {
    const html = await readFile(new URL(page, `file://${dist}/`), 'utf8')
    assert.match(html, /<title>汇作AI<\/title>/, page)
    assert.match(html, /<meta name="apple-mobile-web-app-title" content="汇作AI" \/>/, page)
    assert.doesNotMatch(html, /<title>(?:DSH|DeepSeek Harness)/, page)
  }
})

test('Huizuo product identity reaches the built Web manifest', async () => {
  const manifest = JSON.parse(await readFile(new URL('manifest.webmanifest', `file://${dist}/`), 'utf8'))
  assert.equal(manifest.name, '汇作AI')
  assert.equal(manifest.short_name, '汇作AI')
})
