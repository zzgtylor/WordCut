import { execFileSync } from 'node:child_process'
import { buildPythonEngine } from './python-engine.mjs'
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises'
import pkg from '../package.json' with { type: 'json' }

const stage = 'build/python'
const dir = stage + '/wordcut'
await rm(stage, { recursive: true, force: true })
await mkdir(dir, { recursive: true })
await mkdir('build/release', { recursive: true })
await copyFile('python/wordcut/__init__.py', dir + '/__init__.py')
await writeFile(dir + '/py.typed', '')
await copyFile('python/README.md', stage + '/README.md')
await copyFile('python/pyproject.toml', stage + '/pyproject.toml')
await copyFile('LICENSE', stage + '/LICENSE')
await copyFile('node_modules/zod/LICENSE', dir + '/ZOD-LICENSE.txt')
await writeFile(stage + '/VERSION', pkg.version + '\n')
await buildPythonEngine(dir + '/engine.mjs')
execFileSync(
  process.env.PYTHON || 'python3',
  [
    '-m',
    'pip',
    'wheel',
    '--no-deps',
    '--no-index',
    '--no-build-isolation',
    '--disable-pip-version-check',
    '--wheel-dir',
    'build/release',
    stage,
  ],
  { stdio: 'inherit' },
)
