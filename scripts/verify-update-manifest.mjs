#!/usr/bin/env node
// 用仓库里的公钥离线校验更新清单签名。
// 用法：node scripts/verify-update-manifest.mjs <manifest.json> <manifest.json.sig> [keys/update.pub]
import { readFileSync } from 'node:fs'
import { createPublicKey, verify } from 'node:crypto'

const [manifestPath, sigPath, pubPath = 'keys/update.pub'] = process.argv.slice(2)
if (!manifestPath || !sigPath) {
  console.error('Usage: node scripts/verify-update-manifest.mjs <manifest> <sig> [publicKey]')
  process.exit(1)
}

// keys/update.pub 是 Ed25519 原始 32 字节的 Base64；Node 需要 DER SPKI 包装。
const rawKey = Buffer.from(readFileSync(pubPath, 'utf8').trim(), 'base64')
const publicKey = createPublicKey({
  key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), rawKey]),
  format: 'der',
  type: 'spki',
})
// nsh 的清单签名覆盖固定前缀 + 清单原文；`.sig` 文件本身是 Base64 文本。
const signature = Buffer.from(readFileSync(sigPath, 'utf8').trim(), 'base64')
const payload = Buffer.concat([Buffer.from('nsh-updater-manifest\0'), readFileSync(manifestPath)])

if (!verify(null, payload, publicKey, signature)) {
  console.error(`bad signature: ${manifestPath}`)
  process.exit(1)
}
console.log(`signature ok: ${manifestPath}`)
