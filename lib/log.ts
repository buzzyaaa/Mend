/** 本地诊断日志。
 *
 *  行格式是 Markdown 列表项：`- YYYY-MM-DD HH:mm:ss [LEVEL] [scope] message`，
 *  落在数据目录的 `logs/log-YYYY-MM-DD.md`（按天分文件），文件开头有
 *  `# Mend 诊断日志` 标题，编辑器里可直接阅读和编辑；原生侧负责同一天内
 *  的大小轮转与 30 天过期清理。
 *
 *  安全约定：调用方只传阶段、错误文本、路径等元信息，**绝不传密码、
 *  密钥、备注或任何条目内容**（AGENTS.md 的日志红线）。换行会被压平，
 *  防止一条消息伪造出多行日志。
 */
import * as native from './native'

export type LogLevel = 'INFO' | 'WARN' | 'ERROR'

/** 单行上限：避免异常长的错误文本把日志文件撑爆。 */
const MAX_LINE = 2000

function timestamp(): string {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
}

function clean(message: string): string {
  const flat = message.replace(/[\r\n]+/g, ' ').trim()
  return flat.length > MAX_LINE ? `${flat.slice(0, MAX_LINE)}…` : flat
}

export function log(level: LogLevel, scope: string, message: string): void {
  native.writeLog(`- ${timestamp()} [${level}] [${scope}] ${clean(message)}\n`)
}

export function logInfo(scope: string, message: string): void {
  log('INFO', scope, message)
}

export function logWarn(scope: string, message: string): void {
  log('WARN', scope, message)
}

export function logError(scope: string, message: string): void {
  log('ERROR', scope, message)
}
