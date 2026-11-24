import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import { installConnection } from '@deepseek-ai/dsh-client-connection/client'
import { createWebConnectionRpc } from '@deepseek-ai/dsh-client-connection/src/client/rpc.ts'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import RemoteAccessService from '@deepseek-ai/dsh-api-remote-access'
import TypertGateway from '../../packages/api/gateway/src/index.ts'
import { apply as applyRemote, inject as remoteInject } from '../../packages/api/gateway/src/client/index.ts'
import VideoSettingsService from '../../packages/settings/video-settings/src/index.ts'
import { TYPERT } from '../../packages/settings/video-settings/lib/typert.host.js'
import remoteContribution from '../../packages/settings/video-settings/lib/typert.remote-client.js'

test('PR01: real videoSettings.call strips extra input and nested private output fields', async t => {
  const root = await mkdtemp(join(tmpdir(), 'huizuo-pr01-remote-'))
  const host = new Context()
  const client = new Context()
  t.after(async () => {
    await client.fiber.dispose()
    await host.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const owner = { platformOrigin: 'https://fixture.invalid', memberId: 'offline-fixture' }
  const received = []
  const bindings = {
    root,
    captureOwner: () => ({ accountOwner: owner, generation: 'offline-generation', ownerEpoch: 'offline-epoch', assertCurrent() {} }),
    capabilities: async () => ({
      rendererIdentity: { name: 'offline-fixture', revision: 'offline' },
      fonts: [],
      limits: {},
      samples: [],
      sampleAvailability: { status: 'UNKNOWN', code: null, privatePath: '/private/nested' },
    }),
    session: () => { throw new Error('session access is not expected') },
    injectContext: async () => { throw new Error('context writes are not expected') },
    requestSha256: () => { throw new Error('render hashing is not expected') },
    runtime: {},
    allocateRun: async () => { throw new Error('render allocation is not expected') },
    finishRun: async () => { throw new Error('render completion is not expected') },
    inspectSource: async () => { throw new Error('media inspection is not expected') },
    verifyIngest: async () => { throw new Error('media verification is not expected') },
    prepareExecution: async () => { throw new Error('render preparation is not expected') },
    releaseExecution: () => { throw new Error('render release is not expected') },
    render: async () => { throw new Error('render execution is not expected') },
  }
  host.provide('videoSettingsBindings', bindings)
  host.provide('tools', { register: () => () => {} })
  await host.plugin(TypertRegistry)
  await host.plugin(RemoteAccessService)
  new HostConnectionService(host, [], {})
  await host.plugin(TypertGateway)
  host.effect(() => host.typert.register(TYPERT), 'PR01 generated Host descriptors')
  const service = new VideoSettingsService(host)
  const originalCall = service.engine.call.bind(service.engine)
  service.engine.call = (request, caller, signal) => {
    received.push(structuredClone(request))
    return originalCall(request, caller, signal)
  }
  const fetch = host.connection.createSharedFetchHandler('/api')
  installConnection(client, {
    interactions: 'none',
    transport: {
      ownsHost: true,
      rpc: createWebConnectionRpc((input, init) => fetch.fetch(new Request(new URL(input, 'http://offline.invalid'), init), host.connection.browserPeer)),
    },
  })
  await client.plugin(TypertRegistry)
  await client.plugin({ inject: remoteInject, apply: applyRemote })
  await client.remote.$mount(remoteContribution)
  const response = await client.remote.videoSettings.call({
    action: 'read', ownerEpoch: 'offline-epoch', projection: 'capabilities', privatePath: '/private/input',
  })
  assert.equal(response.ok, true, JSON.stringify(response))
  assert.equal(received.length, 1)
  assert.deepEqual(received[0], { action: 'read', projection: 'capabilities' })
  assert.equal(Object.hasOwn(received[0], 'privatePath'), false)
  assert.equal(response.value.ok, true)
  assert.equal(response.value.action, 'read')
  assert.deepEqual(response.value.sampleAvailability, { status: 'UNKNOWN', code: null })
  assert.equal(Object.hasOwn(response.value.sampleAvailability, 'privatePath'), false)
  assert.equal(JSON.stringify(response.value).includes('/private/'), false)
  const descriptor = remoteContribution.descriptors.find(item => item.method === 'call')
  assert.equal(typeof descriptor.result.encode, 'function')
  assert.equal(typeof descriptor.result.decode, 'function')
  assert.equal(descriptor.parameters[0].codec.create().parse({ action: 'readIdentity', privatePath: '/private/input' }).privatePath, undefined)
})
