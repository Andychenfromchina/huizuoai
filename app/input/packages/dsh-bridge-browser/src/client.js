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
        'runtimeIdentity.title': '当前版本',
        'runtimeIdentity.buildNumber': '产品版本',
        'runtimeIdentity.buildId': '完整构建 ID',
        'runtimeIdentity.missing': '未记录',
        'runtimeIdentity.loading': '正在读取…',
        'runtimeIdentity.unsupported': '当前桌面版本不支持读取版本信息。',
        'runtimeIdentity.incomplete': '信息不完整，缺失字段已标注。',
        'runtimeIdentity.mismatch': '版本元数据不一致，无法确认产品版本。',
        'runtimeIdentity.unavailable': '版本信息暂时无法读取。',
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
        'runtimeIdentity.title': 'Current version',
        'runtimeIdentity.buildNumber': 'Product version',
        'runtimeIdentity.buildId': 'Full build ID',
        'runtimeIdentity.missing': 'Not recorded',
        'runtimeIdentity.loading': 'Reading…',
        'runtimeIdentity.unsupported': 'This desktop version does not support reading version information.',
        'runtimeIdentity.incomplete': 'Version information is incomplete; missing fields are marked.',
        'runtimeIdentity.mismatch': 'Version metadata does not match; the product version cannot be confirmed.',
        'runtimeIdentity.unavailable': 'Version information is unavailable.',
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
      const response = await fetch('/ext/bridge-config', {
        signal: AbortSignal.any([signal, AbortSignal.timeout(1_500)]),
        credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      })
      if (!response.ok) throw new Error('BRIDGE_ADDRESS_UNAVAILABLE')
      const body = await response.json()
      if (typeof body?.wsUrl !== 'string' || body.wsUrl.length > 4096) throw new Error('BRIDGE_ADDRESS_INVALID')
      const url = new URL(body.wsUrl)
      if (!['ws:', 'wss:'].includes(url.protocol) || !url.hostname || url.pathname !== '/ext/bridge'
        || url.username || url.password || url.search || url.hash) throw new Error('BRIDGE_ADDRESS_INVALID')
      return url.href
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
        '.dshRuntimeIdentityValue{display:block;min-width:0;margin:4px 0 12px;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;-webkit-user-select:text;font:400 13px/20px ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}',
        '@media(max-width:600px){.dshExtensionInstall{align-items:flex-start;flex-direction:column}}',
      ].join('')
      document.head.append(style)
      return () => style.remove()
    }

    function BrowserExtensionPage({ t, readAddress, readIdentity, installExtension, copyAddress }) {
      const [read, setRead] = React.useState({ status: 'loading', address: '' })
      const [identity, setIdentity] = React.useState({ status: 'loading', value: null })
      const [attempt, setAttempt] = React.useState(0)
      const [copy, setCopy] = React.useState('idle')
      const [setup, setSetup] = React.useState('idle')
      const alive = React.useRef(false)
      const installLocked = React.useRef(false)
      const copyLocked = React.useRef(false)
      const addressNode = React.useRef(null)
      React.useEffect(() => {
        let active = true
        setIdentity({ status: readIdentity ? 'loading' : 'unsupported', value: null })
        if (readIdentity) Promise.resolve().then(() => readIdentity()).then(value => {
          if (active) setIdentity({ status: 'ready', value })
        }).catch(() => {
          if (active) setIdentity({ status: 'unavailable', value: null })
        })
        return () => { active = false }
      }, [readIdentity])
      React.useEffect(() => {
        alive.current = true
        return () => { alive.current = false }
      }, [])
      React.useEffect(() => {
        const controller = new AbortController()
        setRead({ status: 'loading', address: '' })
        setCopy('idle')
        Promise.resolve().then(() => readAddress(controller.signal)).then(address => {
          if (!controller.signal.aborted) setRead({ status: 'ready', address })
        }).catch(() => {
          if (!controller.signal.aborted) setRead({ status: 'error', address: '' })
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
        try {
          const result = await installExtension()
          if (!alive.current) return
          setSetup(!result.chromeAvailable
            ? result.opened ? 'chromeMissing' : 'chromeMissingOpenFailed'
            : result.opened ? 'pending' : 'openFailed')
        } catch {
          if (alive.current) setSetup('failed')
        } finally { installLocked.current = false }
      }

      return React.createElement('section', { className: 'dshExtensionPage', 'aria-label': t('extension.title') },
        React.createElement('h2', null, t('extension.title')),
        React.createElement('section', { className: 'dshExtensionSection', 'aria-label': t('runtimeIdentity.title') },
          React.createElement('h3', null, t('runtimeIdentity.title')),
          ...['buildNumber', 'buildId'].map(field => React.createElement('div', { key: field },
            React.createElement('div', null, t(`runtimeIdentity.${field}`)),
            React.createElement('code', { className: 'dshRuntimeIdentityValue', 'data-runtime-identity': field, tabIndex: 0 },
              identity.value?.[field] ?? t('runtimeIdentity.missing')))),
          identity.value?.status !== 'recorded' && React.createElement('p', { className: 'dshExtensionFeedback', role: 'status' },
            t(`runtimeIdentity.${identity.status === 'ready' ? identity.value.status : identity.status}`))),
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
          !installExtension ? t('extension.unsupported') : setup !== 'idle' && setup !== 'preparing' ? t(`extension.${setup}`) : '')),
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
      const readIdentity = desktop?.protocolVersion === 1 && typeof desktop.runtimeIdentity?.read === 'function'
        ? async () => {
          const value = await desktop.runtimeIdentity.read()
          const number = typeof value?.buildNumber === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/u.test(value.buildNumber)
          const id = typeof value?.buildId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+-]{0,511}$/u.test(value.buildId)
          if (!value || Object.keys(value).length !== 3
            || !['recorded', 'incomplete', 'unavailable', 'mismatch'].includes(value.status)
            || value.buildNumber !== null && !number || value.buildId !== null && !id
            || value.status === 'recorded' && (!number || !id)
            || value.status !== 'recorded' && value.buildNumber !== null
            || value.status === 'mismatch' && !id) throw new Error('RUNTIME_IDENTITY_INVALID_RESULT')
          return { status: value.status, buildNumber: value.buildNumber, buildId: value.buildId }
        } : undefined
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
        inject: () => ({ readAddress, readIdentity, installExtension, copyAddress: text => navigator.clipboard.writeText(text) }),
      }, BrowserExtensionPage))
    }
    return { apply, inject }
  },
})
