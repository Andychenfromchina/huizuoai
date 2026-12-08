import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import ts from 'typescript'

// TypeScript prints declaration parameter lists on one line. Insert breaks at AST
// boundaries before the repository's normal formatter applies the declaration style.
const root = fileURLToPath(new URL('../', import.meta.url))
const output = process.argv[2]
if (output !== 'packages/harness-membership/dist' && output !== 'packages/dsh-horizon-membership-rc2/dist') {
  throw new Error('Expected a membership declaration output directory')
}
const declarations = readdirSync(join(root, output)).filter(name => name.endsWith('.d.ts')).sort()
if (!declarations.length) throw new Error('No membership declaration files were emitted')
for (const name of declarations) {
  const path = join(root, output, name)
  const text = readFileSync(path, 'utf8')
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true)
  const lines = text.split('\n')
  const breaks = new Set<number>()
  const visit = (node: ts.Node): void => {
    if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isMethodSignature(node) || ts.isFunctionTypeNode(node))
      && node.parameters.length > 0) {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart(file))
      if ((lines[line]?.length ?? 0) > 140 && file.getLineAndCharacterOfPosition(node.parameters.end).line === line) {
        for (const parameter of node.parameters) breaks.add(parameter.getStart(file))
        breaks.add(node.parameters.end)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  let formatted = text
  for (const position of [...breaks].sort((a, b) => b - a)) formatted = formatted.slice(0, position).trimEnd() + '\n' + formatted.slice(position)
  if (text !== formatted) writeFileSync(path, formatted)
}
const formatter = fileURLToPath(new URL('./run-oxlint.ts', import.meta.url))
const result = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), formatter, '--fix',
  ...declarations.map(name => join(output, name))], { cwd: root, stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
