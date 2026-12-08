/**
 * 107 settings version display.
 * Browser Extension: the Current Version section is gone; setup and bridge-address controls behave as before.
 * General: the build environment carries the public release ID separately from the build identity.
 * Run: node --experimental-strip-types --test tests/migration/settings-version-display.test.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

const root = new URL('../../', import.meta.url)
const BRIDGE = 'ws://127.0.0.1:43110/ext/bridge'
const RELEASE_ID = 'huizuo-source-a91c3873866d'

/** Minimal hook runtime: enough to drive the page's state, refs and effects without a DOM. */
function hookRuntime() {
  let cells = []
  let cursor = 0
  let dirty = false
  let pending = []
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
    useState(initial) {
      const cell = cells[cursor++] ??= { value: initial }
      return [cell.value, (next) => { cell.value = typeof next === 'function' ? next(cell.value) : next; dirty = true }]
    },
    useRef(initial) { return cells[cursor++] ??= { current: initial } },
    useEffect(run, deps) {
      const cell = cells[cursor++] ??= {}
      if (cell.deps !== undefined && deps.every((dep, index) => dep === cell.deps[index])) return
      cell.deps = deps
      pending.push(() => { cell.cleanup?.(); cell.cleanup = run() })
    },
  }
  function render(Component, props) {
    let tree
    do {
      dirty = false
      cursor = 0
      tree = Component(props)
      for (const effect of pending.splice(0)) effect()
    } while (dirty)
    return tree
  }
  return { React, render }
}

/** Load one client.js build and mount its settings page with scripted desktop and Host seams. */
function mountPage(path, { fetch, desktop }) {
  const runtime = hookRuntime()
  const registered = {}
  const timers = []
  const copied = []
  const sandbox = {
    window: { __ModuleLoader__: { load: (module) => { registered.module = module } }, setTimeout: (run) => { timers.push(run); return timers.length }, clearTimeout: () => {}, getSelection: () => null },
    globalThis: undefined, fetch, performance, AbortSignal, AbortController, URL, Promise, JSON, Math, Number, Object, Error, console: { warn: () => {} },
    navigator: { clipboard: { writeText: async (text) => { copied.push(text) } } },
    dshDesktop: desktop,
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(readFileSync(new URL(path, root), 'utf8'), sandbox)
  const plugin = registered.module.factory(id => id === 'react' ? runtime.React : { Button: 'Button' })
  const dictionaries = {}
  const ctx = {
    effect: (run) => { run() },
    locale: { register: (ns, value) => { Object.assign(dictionaries, value) }, bind: () => (key) => dictionaries.zh[key] ?? key },
    slots: {
      inject: (name, run) => { run() },
      register: (options, Component) => { registered.options = options; registered.Component = Component },
    },
  }
  plugin.apply(ctx)
  const props = { t: ctx.locale.bind(), ...registered.options.inject() }
  const view = () => runtime.render(registered.Component, props)
  const settle = async () => { view(); await new Promise(resolve => setImmediate(resolve)); return view() }
  return { view, settle, dictionaries, options: registered.options, copied, timers }
}

const text = node => typeof node === 'string' ? node : node && typeof node === 'object' ? node.children.map(text).join('') : ''
const all = (node, match, found = []) => {
  if (node && typeof node === 'object') { if (match(node)) found.push(node); node.children.forEach(child => all(child, match, found)) }
  return found
}
const buttons = tree => all(tree, node => node.type === 'Button')
const okFetch = async () => ({ ok: true, json: async () => ({ wsUrl: BRIDGE }) })

for (const path of ['app/input/packages/dsh-bridge-browser/src/client.js', 'app/input/packages/dsh-bridge-browser/lib/client.js']) {
  test(`${path}: extension setup is the first block and no version section remains`, async () => {
    let identityReads = 0
    const page = mountPage(path, { fetch: okFetch, desktop: {
      protocolVersion: 1,
      runtimeIdentity: { read: async () => { identityReads += 1; return { status: 'recorded', buildNumber: '107', buildId: RELEASE_ID } } },
      extensionSetup: { install: async () => ({ status: 'PENDING_MANUAL_LOAD_UNPACKED', chromeAvailable: true, opened: true }) },
    } })
    const tree = await page.settle()
    assert.equal(page.options.id, 'browser-extension')
    assert.equal(page.options.order, 60)
    assert.deepEqual(tree.children.map(child => child.type), ['h2', 'section', 'section', 'p'])
    assert.equal(text(tree.children[0]), '浏览器扩展')
    assert.deepEqual(tree.children.filter(child => child.type === 'section').map(child => child.props['aria-label']), ['扩展安装', '浏览器桥地址'])
    for (const gone of ['当前版本', '产品版本', '完整构建', '107', RELEASE_ID]) assert.equal(text(tree).includes(gone), false, gone)
    assert.equal(identityReads, 0)
    for (const dictionary of Object.values(page.dictionaries)) {
      assert.deepEqual(Object.keys(dictionary).filter(key => key.startsWith('runtimeIdentity.')), [])
    }
    assert.equal(readFileSync(new URL(path, root), 'utf8').includes('dshRuntimeIdentityValue'), false)
  })

  test(`${path}: install opens the guide once and reports the pending manual load`, async () => {
    let installs = 0
    const page = mountPage(path, { fetch: okFetch, desktop: { protocolVersion: 1, extensionSetup: { install: async () => {
      installs += 1
      return { status: 'PENDING_MANUAL_LOAD_UNPACKED', chromeAvailable: true, opened: true }
    } } } })
    let tree = await page.settle()
    const [install] = buttons(tree)
    assert.equal(text(install), '安装浏览器扩展')
    assert.equal(install.props.disabled, false)
    install.props.onClick()
    install.props.onClick()
    tree = await page.settle()
    assert.equal(installs, 1)
    assert.equal(text(tree.children[1]).includes('扩展文件已准备，请按指引手动加载；连接尚未验证'), true)
  })

  test(`${path}: prepared files, distribution and the Chrome connection are shown separately`, async () => {
    const desktop = { protocolVersion: 1, extensionSetup: { install: async () => ({
      status: 'PENDING_MANUAL_LOAD_UNPACKED', chromeAvailable: true, opened: true,
      extensionVersion: '0.1.4', treeSha256: 'f'.repeat(64), distributionChannel: 'PENDING_VERIFICATION',
      packagedChannel: 'BUNDLED_DESKTOP_PACKAGE', bundleMatch: 'MATCH', connection: 'UNVERIFIED',
      loaded: 'UNVERIFIED', connected: 'UNVERIFIED', bridgePort: 19387,
    }) } }
    const page = mountPage(path, { fetch: okFetch, desktop })
    const initial = await page.settle()
    assert.ok(!text(initial.children[1]).includes('0.1.4'))
    buttons(initial)[0].props.onClick()
    const install = text((await page.settle()).children[1])
    for (const value of ['随桌面包提供', 'Chrome 安装来源待核验', '准备目录与随包文件一致', '0.1.4', 'Chrome 加载待核验', 'Host 连接待核验']) {
      assert.ok(install.includes(value), value)
    }
    assert.ok(!install.includes('已连接'))
    assert.ok(!text((await mountPage(path, { fetch: okFetch, desktop }).settle()).children[1]).includes('0.1.4'))
  })

  test(`${path}: reopening settings rechecks prepared files without opening Chrome`, async () => {
    let calls = 0
    const fetch = async url => {
      if (url === '/ext/bridge-config') return okFetch()
      assert.equal(url, '/api/baishangBrowserExtension/status')
      calls++
      return { ok: true, json: async () => ({
        status: 'PREPARED_DIRECTORY_FOUND', bundledVersion: '0.1.4', bundledTreeSha256: 'f'.repeat(64),
        packagedChannel: 'BUNDLED_DESKTOP_PACKAGE', bundleMatch: 'CONTENT_DIFFERENCE',
        bundleMatchEvidence: { differing: ['content.js'] }, connection: 'UNVERIFIED',
      }) }
    }
    for (let opens = 0; opens < 2; opens++) {
      const desktop = { protocolVersion: 1, extensionSetup: { install: () => assert.fail('no setup on open') } }
      const tree = await mountPage(path, { fetch, desktop }).settle()
      const install = text(tree.children[1])
      assert.ok(install.includes('准备目录与随包内容不同'))
      assert.ok(install.includes('content.js'))
      assert.ok(install.includes('Host 连接待核验'))
    }
    assert.equal(calls, 2)
  })

  test(`${path}: a client without the setup entry keeps the install button disabled`, async () => {
    const tree = await mountPage(path, { fetch: okFetch, desktop: undefined }).settle()
    assert.equal(buttons(tree)[0].props.disabled, true)
    assert.equal(text(tree.children[1]).includes('此客户端不支持安装入口'), true)
  })

  test(`${path}: the bridge address is shown and copied`, async () => {
    const page = mountPage(path, { fetch: okFetch, desktop: undefined })
    assert.equal(text(page.view().children[2]).includes('正在读取…'), true)
    let tree = await page.settle()
    assert.equal(text(all(tree, node => node.props.className === 'dshBridgeAddressValue')[0]), BRIDGE)
    const copy = buttons(tree)[1]
    assert.equal(text(copy), '复制')
    copy.props.onClick()
    tree = await page.settle()
    assert.deepEqual(page.copied, [BRIDGE])
    assert.equal(text(buttons(tree)[1]), '已复制')
  })

  test(`${path}: an unreadable bridge address offers a retry that reads again`, async () => {
    let reads = 0
    const page = mountPage(path, { desktop: undefined, fetch: async () => {
      reads += 1
      return reads === 1 ? { ok: false, status: 503 } : okFetch()
    } })
    let tree = await page.settle()
    const retry = buttons(tree)[1]
    assert.equal(text(retry), '重试读取')
    assert.equal(text(tree.children[2]).includes('暂时无法读取桥地址'), true)
    retry.props.onClick()
    tree = await page.settle()
    assert.equal(reads, 2)
    assert.equal(text(all(tree, node => node.props.className === 'dshBridgeAddressValue')[0]), BRIDGE)
  })
}

test('the product release ID reaches the client build separately from version, build number and commit', async () => {
  const build = await import(new URL('scripts/client-build-environment.ts', root).href)
  const product = {
    DSH_CLIENT_COMMIT_HASH: '0123abc', HUIZUO_PRODUCT_CONFIG: 'product.json', HUIZUO_DISPLAY_VERSION: '0.2.2.1.107',
    HUIZUO_BUILD_NUMBER: '107', HUIZUO_RELEASE_ID: RELEASE_ID,
  }
  const official = build.officialClientBuildEnvironment('.', product)
  assert.deepEqual(official, {
    DSH_CLIENT_COMMIT_HASH: '0123abc', DSH_CLIENT_VERSION: '0.2.2.1.107', DSH_CLIENT_BUILD_PROFILE: 'official',
    DSH_CLIENT_TITLE: 'Huizuo Harness', DSH_CLIENT_BUILD_NUMBER: '107', DSH_CLIENT_RELEASE_ID: RELEASE_ID,
  })
  assert.deepEqual(build.resolveClientBuildEnvironment({ ...official, DSH_CLIENT_EXTRA: 'dropped' }, 'official'), official)
  assert.equal(build.clientBuildEnvironmentDefines(official)['process.env.DSH_CLIENT_RELEASE_ID'], JSON.stringify(RELEASE_ID))

  const { HUIZUO_RELEASE_ID: _, ...unnamed } = product
  assert.equal('DSH_CLIENT_RELEASE_ID' in build.officialClientBuildEnvironment('.', unnamed), false)
  assert.equal('DSH_CLIENT_RELEASE_ID' in build.resolveClientBuildEnvironment(
    { DSH_CLIENT_COMMIT_HASH: '0123abc', DSH_CLIENT_VERSION: '0.2.2.1.107' }, 'local'), false)
  assert.throws(() => build.officialClientBuildEnvironment('.', { ...product, HUIZUO_RELEASE_ID: 'two words' }), /HUIZUO_RELEASE_ID/u)
})

test('an inherited public release ID never survives a repository build that names none', async () => {
  const build = await import(new URL('scripts/client-build-environment.ts', root).href)
  const environment = build.repositoryClientBuildEnvironment(new URL('.', root).pathname, {
    DSH_CLIENT_COMMIT_HASH: '0123abc', DSH_CLIENT_RELEASE_ID: 'stale', HUIZUO_PRODUCT_CONFIG: 'product.json', HUIZUO_DISPLAY_VERSION: '0.2.2.1.107',
  })
  assert.equal('DSH_CLIENT_RELEASE_ID' in environment, false)
})
