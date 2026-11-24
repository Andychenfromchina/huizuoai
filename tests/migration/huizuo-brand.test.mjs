import test from 'node:test'
import assert from 'node:assert/strict'

test('Huizuo hero copy declares the membership locale and renders through its translator', async () => {
  let declaration
  globalThis.window = { __ModuleLoader__: { load(value) { declaration = value } } }
  await import('../../app/input/packages/dsh-brand/lib/client.js')
  const module = declaration.factory((id) => {
    if (id === 'react/jsx-runtime') return {
      jsx: (type, props) => ({ type, props }),
      Fragment: 'fragment',
    }
    if (id === '@deepseek-ai/dsh-client-ui-sidebar') return { HuizuoLogo: () => null }
    throw new Error(`unexpected module: ${id}`)
  })
  const registrations = []
  const slots = {
    inject(_name, callback) {
      const result = callback()
      if (result && typeof result.next === 'function') for (const step of result) registrations.push(step)
      else if (result) registrations.push(result)
      return result
    },
    register(options, component) { return { options, component } },
  }
  module.registerBrandSlots(slots)
  const hero = registrations.find(row => row?.options?.name === 'conversation.hero.copy')
  assert.ok(hero, JSON.stringify(registrations))
  assert.equal(hero.options.locale, 'membership')
  const rendered = hero.component({ previewClassName: 'preview', t: key => `translated:${key}` })
  assert.deepEqual(rendered.props.children, [
    { type: 'span', props: { children: 'translated:member.hero.headline' } },
    { type: 'span', props: { className: 'preview', children: 'translated:member.hero.preview' } },
  ])
  delete globalThis.window
})
