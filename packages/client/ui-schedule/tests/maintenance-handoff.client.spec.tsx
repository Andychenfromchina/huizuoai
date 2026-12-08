// @vitest-environment jsdom
import * as React from 'react'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
import { defineStore } from '@deepseek-ai/dsh-client-store'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'

afterEach(cleanup)
it('exports only on a click and retains the original unsent handoff on reopening', async () => {
  const writeText = vi.fn(async () => {})
  type Card = React.ComponentType<{
    block: { content: { type: string; text: string }[] }
    phase: 'result'
    sessionId: string
    exportDiagnostics: (sessionId: string) => Promise<string>
  }>
  type Module = { factory(load: (id: string) => unknown): { technicalFailureUi: { MaintenanceHandoffCard: Card } } }
  let Component: Card
  const source = readFileSync(resolve('app/input/packages/dsh-delivery-results/lib/client.js'), 'utf8')
  runInNewContext(source, { navigator:{ clipboard:{ writeText } }, window:{ __ModuleLoader__: { load(def: Module) {
    Component = def.factory((id: string) => id === 'react' ? React : id === 'react/jsx-runtime' ? { Fragment, jsx, jsxs }
      : id === '@deepseek-ai/dsh-client-store' ? { defineStore } : primitives).technicalFailureUi.MaintenanceHandoffCard
  } } } })
  const sid = 'session-offline', exportDiagnostics = vi.fn(async () => '已导出诊断信息，文件 SHA 已验证')
  const block = { content:[{ type:'text',text:JSON.stringify({ schema_version:'baishang-maintenance-handoff.v2',
    source:{ session_id:sid },status:'GENERATED', handoff_id:'b'.repeat(64), external_delivery:'NOT_SENT',
    acknowledgement:'NOT_ACKNOWLEDGED',deployment:'NOT_APPLIED', summary:'Authorization: should-not-leak',
    diagnostic:{ task_id:'op1',build_id:'huizuo-source-12345',source_revision:'a'.repeat(64),turn:4,error_codes:['STOPPED'] } }) }] }
  const mount = () => render(React.createElement(Component!, { block,phase:'result',sessionId:sid,exportDiagnostics }))
  const first = mount()
  expect(screen.getByText('技术人员尚未确认接收')).toBeTruthy()
  expect(screen.getByText('修复尚未部署')).toBeTruthy()
  expect(exportDiagnostics).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('复制脱敏诊断'))
  await waitFor(() => { expect(writeText).toHaveBeenCalledTimes(1) })
  expect(JSON.stringify(writeText.mock.calls)).not.toContain('should-not-leak')
  fireEvent.click(screen.getByText('导出诊断信息'))
  expect(await screen.findByText('已导出诊断信息，文件 SHA 已验证')).toBeTruthy()
  expect(exportDiagnostics).toHaveBeenCalledWith(sid)
  first.unmount(); mount()
  expect(exportDiagnostics).toHaveBeenCalledTimes(1)
  expect(screen.getByText('尚未发送给技术人员')).toBeTruthy()
})
