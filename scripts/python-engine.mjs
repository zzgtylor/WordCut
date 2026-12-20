import { build } from 'esbuild'

export async function buildPythonEngine(outfile) {
  const engine = await build({
    entryPoints: ['tools/cli.ts'],
    outfile,
    platform: 'node',
    format: 'esm',
    bundle: true,
    target: 'node22',
    metafile: true,
  })
  for (const item of Object.values(engine.metafile.outputs))
    for (const [name, file] of Object.entries(item.inputs)) {
      if (
        name.startsWith('node_modules/') &&
        !name.startsWith('node_modules/zod/') &&
        file.bytesInOutput > 0
      )
        throw Error('Check third-party license for ' + name)
    }
}
