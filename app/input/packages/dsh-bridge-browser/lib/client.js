/** Browser extension settings: native setup and the Host's read-only bridge address. */
window.__ModuleLoader__.load({
  id: '@yuxianglin/dsh-bridge-browser',
  factory: (require) => {
    const React = require('react')
    const { Button } = require('@deepseek-ai/dsh-client-ui-primitives')
    const LOCALE_NS = 'bridge-browser'
    const STYLE_ID = '@yuxianglin/dsh-bridge-browser/BridgeAddressRow'
    const inject = ['slots', 'locale']
    const dictionaries = {
      zh: {
        'extension.title': '浏览器扩展',
        'extension.installTitle': '扩展安装',
        'extension.name': '汇作浏览器助手',
        'extension.help': '打开安装指引，在 Chrome 中完成安装',
        'extension.install': '安装浏览器扩展',
        'extension.preparing': '正在准备…',
        'extension.unsupported': '此客户端不支持安装入口，请使用支持此功能的桌面版本',
        'extension.failed': '未能打开安装指引，请重试',
        'extension.pending': '扩展文件已准备，请按指引手动加载；连接尚未验证',
        'extension.chromeMissing': '未找到 Chrome，请安装后重新打开指引；扩展仍需手动加载',
        'extension.openFailed': '扩展文件已准备，但安装指引未能完整打开，请重试',
        'extension.chromeMissingOpenFailed': '未找到 Chrome，安装指引也未完整打开；请安装 Chrome 后重试',
        'extension.note': '安装和连接状态以实际结果为准',
        'extension.preparedBuild': '已准备构建',
        'extension.packaged': '随桌面包提供',
        'extension.distributionPending': 'Chrome 安装来源待核验',
        'extension.copyMatch.MATCH': '准备目录与随包文件一致',
        'extension.copyMatch.NAME_ONLY_DIFFERENCE': '准备目录与随包仅标识不同',
        'extension.copyMatch.CONTENT_DIFFERENCE': '准备目录与随包内容不同',
        'extension.copyMatch.PENDING_VERIFICATION': '准备目录内容待核验',
        'extension.copyEvidence': '查看文件校验详情',
        'extension.loadingUnverified': 'Chrome 加载待核验',
        'extension.connectionUnverified': 'Host 连接待核验',
        'bridgeAddress.title': '浏览器桥地址',
        'bridgeAddress.help': '复制到本机 Chrome 扩展的「桥地址」设置',
        'bridgeAddress.copy': '复制',
        'bridgeAddress.copied': '已复制',
        'bridgeAddress.copyFailed': '复制失败，请选中地址后手动复制',
        'bridgeAddress.loading': '正在读取…',
        'bridgeAddress.unavailable': '暂时无法读取桥地址',
        'bridgeAddress.retry': '重试读取',
      },
      en: {
        'extension.title': 'Browser extension',
        'extension.installTitle': 'Extension setup',
        'extension.name': '汇作浏览器助手',
        'extension.help': 'Open the setup guide and finish installation in Chrome.',
        'extension.install': 'Install browser extension',
        'extension.preparing': 'Preparing…',
        'extension.unsupported': 'This client has no setup entry. Use a supported desktop version.',
        'extension.failed': 'Could not open the setup guide. Try again.',
        'extension.pending': 'Files are ready. Follow the guide to load the extension manually; connectivity is unverified.',
        'extension.chromeMissing': 'Chrome was not found. Install Chrome and reopen the guide; manual extension loading is still required.',
        'extension.openFailed': 'Files are ready, but the complete setup guide could not be opened. Try again.',
        'extension.chromeMissingOpenFailed': 'Chrome was not found and the setup guide could not be fully opened. Install Chrome and try again.',
        'extension.note': 'Installation and connectivity require separate verification.',
        'extension.preparedBuild': 'Prepared build',
        'extension.packaged': 'Included with the desktop app',
        'extension.distributionPending': 'Chrome installation source unverified',
        'extension.copyMatch.MATCH': 'Prepared files match the packaged copy',
        'extension.copyMatch.NAME_ONLY_DIFFERENCE': 'Only the prepared copy identity differs',
        'extension.copyMatch.CONTENT_DIFFERENCE': 'Prepared copy content differs',
        'extension.copyMatch.PENDING_VERIFICATION': 'Prepared copy content unverified',
        'extension.copyEvidence': 'View file verification details',
        'extension.loadingUnverified': 'Chrome load unverified',
        'extension.connectionUnverified': 'Host connection unverified',
        'bridgeAddress.title': 'Browser bridge address',
        'bridgeAddress.help': 'Copy into the local Chrome extension’s Bridge address setting.',
        'bridgeAddress.copy': 'Copy',
        'bridgeAddress.copied': 'Copied',
        'bridgeAddress.copyFailed': 'Copy failed. Select the address and copy it manually.',
        'bridgeAddress.loading': 'Loading…',
        'bridgeAddress.unavailable': 'Bridge address unavailable',
        'bridgeAddress.retry': 'Retry reading',
      },
    }

    async function readAddress(signal) {
      const started = performance.now()
      let response
      try {
        response = await fetch('/ext/bridge-config', {
          signal: AbortSignal.any([signal, AbortSignal.timeout(1_500)]),
          credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        })
      } catch (cause) {
        const code = signal?.aborted ? 'BRIDGE_ADDRESS_ABORTED' : cause?.name === 'TimeoutError'
          ? 'BRIDGE_ADDRESS_TIMEOUT' : 'BRIDGE_ADDRESS_FETCH_FAILED'
        const error = new Error(code, { cause })
        error.elapsedMs = Math.round(performance.now() - started)
        throw error
      }
      if (!response.ok) {
        const error = new Error('BRIDGE_ADDRESS_HTTP_' + response.status)
        error.elapsedMs = Math.round(performance.now() - started)
        throw error
      }
      const body = await response.json()
      if (typeof body?.wsUrl !== 'string' || body.wsUrl.length > 4096) throw new Error('BRIDGE_ADDRESS_INVALID')
      const url = new URL(body.wsUrl)
      if (!['ws:', 'wss:'].includes(url.protocol) || !url.hostname || url.pathname !== '/ext/bridge'
        || url.username || url.password || url.search || url.hash) throw new Error('BRIDGE_ADDRESS_INVALID')
      return url.href
    }

    async function readPrepared(signal) {
      const response = await fetch('/api/baishangBrowserExtension/status', {
        signal: AbortSignal.any([signal, AbortSignal.timeout(1_500)]),
        credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      })
      if (!response.ok) return null
      const body = await response.json()
      if (!['PREPARED_DIRECTORY_FOUND', 'FILES_PREPARED_PENDING_MANUAL_LOAD'].includes(body?.status)
        || body.packagedChannel !== 'BUNDLED_DESKTOP_PACKAGE'
        || typeof body.bundledVersion !== 'string' || !/^[a-f0-9]{64}$/.test(body.bundledTreeSha256 ?? '')) return null
      return { extensionVersion: body.bundledVersion, treeSha256: body.bundledTreeSha256,
        bundleMatch: body.bundleMatch, bundleMatchEvidence: body.bundleMatchEvidence }
    }

    function installStyle() {
      if (typeof document === 'undefined') return () => {}
      if (document.querySelector(`style[data-plugin-css=${JSON.stringify(STYLE_ID)}]`)) return () => {}
      const style = document.createElement('style')
      style.dataset.pluginCss = STYLE_ID
      style.textContent = [
        '.dshExtensionPage{color:var(--dsw-alias-label-primary);font-size:14px;line-height:22px;min-width:0}',
        '.dshExtensionPage h2,.dshExtensionPage h3{margin:0 0 16px;font-size:14px;font-weight:500;line-height:22px}',
        '.dshExtensionSection{padding:20px 0;border-bottom:0.5px solid var(--dsw-alias-border-l2)}',
        '.dshExtensionInstall,.dshBridgeAddressBody{display:flex;align-items:center;gap:12px;min-width:0}',
        '.dshExtensionText{flex:1;min-width:0}',
        '.dshExtensionHelp{color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;margin:4px 0 12px;overflow-wrap:anywhere}',
        '.dshBridgeAddressValue{flex:1;min-width:0;margin:0;padding:8px 12px;border-radius:8px;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:400 13px/20px ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;user-select:all;-webkit-user-select:all;overflow-x:auto;white-space:nowrap}',
        '.dshExtensionAction{flex:none;max-width:100%;font-size:13px;line-height:20px}',
        '.dshExtensionFeedback{min-height:20px;margin:8px 0 0;font-size:13px;line-height:20px;overflow-wrap:anywhere}',
        '@media(max-width:600px){.dshExtensionInstall{align-items:flex-start;flex-direction:column}}',
      ].join('')
      document.head.append(style)
      return () => style.remove()
    }

    function BrowserExtensionPage({ t, readAddress, readPrepared, installExtension, copyAddress }) {
      const [read, setRead] = React.useState({ status: 'loading', address: '' })
      const [attempt, setAttempt] = React.useState(0)
      const [copy, setCopy] = React.useState('idle')
      const [setup, setSetup] = React.useState('idle')
      const [prepared, setPrepared] = React.useState(null)
      const alive = React.useRef(false)
      const installLocked = React.useRef(false)
      const copyLocked = React.useRef(false)
      const addressNode = React.useRef(null)
      React.useEffect(() => {
        alive.current = true
        return () => { alive.current = false }
      }, [])
      React.useEffect(() => {
        if (!installExtension) return
        const controller = new AbortController()
        readPrepared(controller.signal).then(value => {
          if (value && !controller.signal.aborted && !installLocked.current) setPrepared(previous => previous ?? value)
        }).catch(() => { /* Setup remains available when the Host cannot recheck the prepared copy. */ })
        return () => controller.abort()
      }, [installExtension, readPrepared])
      React.useEffect(() => {
        const controller = new AbortController()
        setRead({ status: 'loading', address: '' })
        setCopy('idle')
        Promise.resolve().then(() => readAddress(controller.signal)).then(address => {
          if (!controller.signal.aborted) setRead({ status: 'ready', address })
        }).catch(error => {
          if (controller.signal.aborted) return
          console.warn('[BRIDGE_ADDRESS]', JSON.stringify({ code: typeof error?.message === 'string' && /^BRIDGE_ADDRESS_[A-Z0-9_]+$/.test(error.message) ? error.message : 'BRIDGE_ADDRESS_UNAVAILABLE', elapsedMs: Number.isSafeInteger(error?.elapsedMs) ? error.elapsedMs : null }))
          setRead({ status: 'error', address: '' })
        })
        return () => controller.abort()
      }, [readAddress, attempt])
      React.useEffect(() => {
        if (copy !== 'copied') return undefined
        const timer = window.setTimeout(() => setCopy('idle'), 1_500)
        return () => window.clearTimeout(timer)
      }, [copy])

      async function onCopy() {
        if (read.status !== 'ready' || copyLocked.current) return
        copyLocked.current = true
        setCopy('pending')
        try {
          await copyAddress(read.address)
          if (alive.current) setCopy('copied')
        } catch {
          if (!alive.current) return
          setCopy('failed')
          const selection = window.getSelection()
          if (selection && addressNode.current) {
            const range = document.createRange()
            range.selectNodeContents(addressNode.current)
            selection.removeAllRanges()
            selection.addRange(range)
          }
        } finally { copyLocked.current = false }
      }
      async function onInstall() {
        if (!installExtension || installLocked.current) return
        installLocked.current = true
        setSetup('preparing')
        setPrepared(null)
        try {
          const result = await installExtension()
          if (!alive.current) return
          if (result.packagedChannel === 'BUNDLED_DESKTOP_PACKAGE'
            && typeof result.extensionVersion === 'string' && /^[a-f0-9]{64}$/.test(result.treeSha256 ?? '')) setPrepared(result)
          setSetup(!result.chromeAvailable
            ? result.opened ? 'chromeMissing' : 'chromeMissingOpenFailed'
            : result.opened ? 'pending' : 'openFailed')
        } catch {
          if (alive.current) setSetup('failed')
        } finally { installLocked.current = false }
      }

      const bundleMatch = ['MATCH', 'NAME_ONLY_DIFFERENCE', 'CONTENT_DIFFERENCE'].includes(prepared?.bundleMatch)
        ? prepared.bundleMatch : 'PENDING_VERIFICATION'
      const evidence = prepared?.bundleMatchEvidence
      return React.createElement('section', { className: 'dshExtensionPage', 'aria-label': t('extension.title') },
        React.createElement('h2', null, t('extension.title')),
        React.createElement('section', { className: 'dshExtensionSection', 'aria-label': t('extension.installTitle') },
          React.createElement('h3', null, t('extension.installTitle')),
          React.createElement('div', { className: 'dshExtensionInstall' },
            React.createElement('div', { className: 'dshExtensionText' },
              React.createElement('div', null, t('extension.name')),
              React.createElement('p', { className: 'dshExtensionHelp' }, t('extension.help'))),
            React.createElement(Button, { variant: 'primary', className: 'dshExtensionAction',
              disabled: !installExtension || setup === 'preparing', 'aria-busy': setup === 'preparing',
              onClick: () => void onInstall() }, t(setup === 'preparing' ? 'extension.preparing' : 'extension.install'))),
          React.createElement('p', { className: 'dshExtensionFeedback',
            role: ['failed', 'openFailed', 'chromeMissingOpenFailed'].includes(setup) ? 'alert' : 'status' },
          !installExtension ? t('extension.unsupported') : setup !== 'idle' && setup !== 'preparing' ? t(`extension.${setup}`) : ''),
          prepared ? React.createElement('div', { className: 'dshExtensionHelp' },
            React.createElement('div', null, t('extension.preparedBuild'), ' ', prepared.extensionVersion, ' · ', t('extension.packaged')),
            React.createElement('div', null, t('extension.distributionPending'), ' · ', t(`extension.copyMatch.${bundleMatch}`)),
            React.createElement('div', null, t('extension.loadingUnverified'), ' · ', t('extension.connectionUnverified')),
            React.createElement('details', null, React.createElement('summary', null, t('extension.copyEvidence')),
              React.createElement('code', null, prepared.treeSha256),
              React.createElement('div', null, [...(evidence?.differing ?? []), ...(evidence?.extra ?? []), ...(evidence?.changedFields ?? [])].join(' · ')))) : null),
        React.createElement('section', { className: 'dshExtensionSection', 'aria-label': t('bridgeAddress.title') },
          React.createElement('h3', null, t('bridgeAddress.title')),
          React.createElement('p', { className: 'dshExtensionHelp' }, t('bridgeAddress.help')),
          React.createElement('div', { className: 'dshBridgeAddressBody' },
            React.createElement('code', { ref: addressNode, className: 'dshBridgeAddressValue', tabIndex: 0 },
              read.status === 'ready' ? read.address : t(read.status === 'loading' ? 'bridgeAddress.loading' : 'bridgeAddress.unavailable')),
            read.status === 'error' ? React.createElement(Button, { className: 'dshExtensionAction',
              onClick: () => { setRead({ status: 'loading', address: '' }); setAttempt(value => value + 1) } }, t('bridgeAddress.retry'))
              : React.createElement(Button, { className: 'dshExtensionAction', disabled: read.status !== 'ready' || copy === 'pending',
                'aria-busy': copy === 'pending', onClick: () => void onCopy() }, t(copy === 'copied' ? 'bridgeAddress.copied' : 'bridgeAddress.copy'))),
          React.createElement('p', { className: 'dshExtensionFeedback', role: read.status === 'error' || copy === 'failed' ? 'alert' : 'status' },
            read.status === 'error' ? t('bridgeAddress.unavailable') : copy === 'failed' ? t('bridgeAddress.copyFailed') : '')),
        React.createElement('p', { className: 'dshExtensionHelp' }, t('extension.note')))
    }

    function apply(ctx) {
      ctx.effect(installStyle, 'bridge-browser: extension settings styles')
      ctx.effect(() => ctx.locale.register(LOCALE_NS, dictionaries), 'bridge-browser: settings dictionaries')
      const t = ctx.locale.bind(LOCALE_NS)
      const desktop = globalThis.dshDesktop
      const installExtension = desktop?.protocolVersion === 1 && typeof desktop.extensionSetup?.install === 'function'
        ? async () => {
          const result = await desktop.extensionSetup.install()
          if (!result || result.status !== 'PENDING_MANUAL_LOAD_UNPACKED'
            || typeof result.chromeAvailable !== 'boolean' || typeof result.opened !== 'boolean') {
            throw new Error('EXTENSION_SETUP_INVALID_RESULT')
          }
          return result
        } : undefined
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section', id: 'browser-extension', order: 60, locale: LOCALE_NS,
        label: () => t('extension.title'),
        inject: () => ({ readAddress, readPrepared, installExtension, copyAddress: text => navigator.clipboard.writeText(text) }),
      }, BrowserExtensionPage))
    }
    return { apply, inject }
  },
})
