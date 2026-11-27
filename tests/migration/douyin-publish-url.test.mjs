import test from 'node:test'
import assert from 'node:assert/strict'
import { createDouyinDriver } from '../../app/input/packages/dsh-platform-publish/lib/adapters/douyin.js'

const EXPECTED_URL = 'https://creator.douyin.com/creator-micro/content/manage?enter_from=publish_page'

test('Douyin account inspection opens the publish_page management URL', async () => {
  const urls = []
  const page = {}
  const session = {
    async newInspectionPage({ url }) { urls.push(url); return page },
    async getPage({ url }) { urls.push(url); return page },
    async closeInspectionPage() {},
    async currentUrl() { return EXPECTED_URL },
    async visibleText() { return '作品管理 内容管理 全部作品 抖音号：5923' },
    async accountIdentity() { return { id: '5923' } },
    async screenshotEvidence() { return null },
    async inspectDouyinUploadSurface() { return null },
    async uploadFile() { throw new Error('not expected in this URL test') },
    async typeText() { throw new Error('not expected in this URL test') },
    async readValue() { return null },
    async readEditorText() { return '' },
    async readEditorSnapshot() { return null },
    async clickText() { throw new Error('not expected in this URL test') },
  }
  const driver = createDouyinDriver({ session })
  const result = await driver.readAccountIdentity({ platform: 'douyin', origin: 'https://creator.douyin.com', account: '5923', identityCheckMode: 'EXPLICIT_SINGLE_USE' })
  assert.deepEqual(urls, [EXPECTED_URL])
  assert.equal(result.accountVerified, true)
  assert.equal(result.sessionVerified, true)
})
