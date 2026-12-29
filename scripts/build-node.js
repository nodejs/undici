'use strict'

const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { Buffer, transcode } = require('node:buffer')
const { rolldown } = require('rolldown')

const root = join(__dirname, '..')
const outputPath = join(root, 'undici-fetch.js')

function toLatin1 (str) {
  if (transcode) {
    return transcode(Buffer.from(str, 'utf8'), 'utf8', 'latin1').toString('latin1')
  }

  let result = ''
  for (const ch of str) {
    result += ch.codePointAt(0) > 0xff ? '?' : ch
  }
  return result
}

async function build () {
  const bundle = await rolldown({
    input: join(root, 'index-fetch.js'),
    cwd: root,
    platform: 'node',
    transform: {
      define: {
        esbuildDetection: '1'
      }
    }
  })

  try {
    const { output } = await bundle.generate({
      format: 'cjs',
      keepNames: true,
      charset: 'ascii',
      comments: {
        legal: true,
        annotation: true,
        jsdoc: false
      }
    })

    if (output.length !== 1 || output[0].type !== 'chunk') {
      throw new Error(`Expected a single chunk output, received ${output.length}`)
    }

    writeFileSync(outputPath, toLatin1(output[0].code), 'utf8')
  } finally {
    await bundle.close()
  }
}

build().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
