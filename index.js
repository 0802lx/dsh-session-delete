/**
 * Host half of the delete-conversation capability.
 *
 * One command, `delete-conversation`, owns the whole destructive operation so
 * the UI button and a typed slash command run identical logic:
 *   1. resolve the target (exact session id or an unambiguous title fragment);
 *   2. refuse the current, open, running, or subagent session;
 *   3. drop archive/pin state and detach the session from every Workspace;
 *   4. remove the session's own storage directory.
 * The Workspace entity and the persistence listing are the only authorities;
 * the returning result tells the Client whether it may refresh its row list.
 */
import { rm } from 'node:fs/promises'
import { basename, dirname } from 'node:path'

export const name = 'session-delete'
export const inject = ['commands', 'sessionPersistence', 'sessionQuery', 'workspaceRegistry']

const COMMAND = 'delete-conversation'

/**
 * Register the command on the composing Host context.
 * @param ctx - Host context carrying commands, persistence, query, and Workspaces.
 */
export function apply(ctx) {
  ctx.commands.register({
    name: COMMAND,
    description: '删除一段历史对话，并清理它在工作区中的记录（不可恢复）',
    input: { hint: '对话 ID 或标题关键字' },
    recordInput: true,
    handler: async (invocation) => {
      try {
        return await executeDeletion(ctx, invocation)
      } catch (error) {
        return { kind: 'error', text: messageOf(error) }
      }
    },
  })
}

/**
 * Execute one deletion request.
 * @param ctx - Host context.
 * @param invocation - command invocation (receiving agent plus raw arguments).
 * @returns a success result naming the deleted conversation.
 */
export async function executeDeletion(ctx, invocation) {
  const receiver = invocation.agent
  const argument = invocation.rawInput.trim()
  if (argument === '') {
    throw new Error('用法：/delete-conversation <对话 ID 或标题关键字>')
  }

  const records = await ctx.sessionQuery.listSessions()
  const titles = await ctx.sessionQuery.readTitleSnapshots(records.map(record => record.header.id))
  const titleById = new Map()
  for (const entry of titles) {
    if (entry.status !== 'fulfilled') continue
    const title = entry.value.title?.title
    if (typeof title === 'string' && title !== '') titleById.set(entry.sessionId, title)
  }

  const target = resolveTarget(records, titleById, argument)
  const id = target.header.id
  const display = titleById.get(id) ?? id

  if (id === receiver.id) {
    throw new Error('不能删除当前正在使用的对话；请先切换到别的对话，再删除它')
  }
  if (ctx.get('agents')?.get(id) !== undefined || ctx.get('sessions')?.get(id) !== undefined) {
    throw new Error(`对话「${display}」仍在打开或运行中，请先关闭它再删除`)
  }
  if (target.header.origin === 'subagent') {
    throw new Error('这是子代理会话，不能单独删除；请删除它的父对话')
  }
  if (target.persisted !== true) {
    throw new Error(`对话「${display}」没有可删除的持久化记录`)
  }

  const snapshot = await ctx.sessionPersistence.stat(id)
  if (snapshot === undefined) {
    throw new Error(`对话「${display}」的存储记录已不存在`)
  }

  if (ctx.workspaceRegistry.archivedSessionIds.includes(id)) {
    await ctx.workspaceRegistry.unarchiveSession(id)
  }
  if (ctx.workspaceRegistry.pinnedSessionIds.includes(id)) {
    await ctx.workspaceRegistry.unpinSession(id)
  }
  for (const workspace of ctx.workspaceRegistry.list()) {
    if (workspace.sessionIds.includes(id)) await workspace.detachSession(id)
  }

  await removeSessionDirectory(snapshot, id)
  return { kind: 'success', text: `已删除对话「${display}」及其工作区记录。` }
}

/**
 * Resolve exactly one target: an exact id first, then a unique title fragment.
 * @param records - persisted session records.
 * @param titleById - latest durable titles.
 * @param argument - raw command argument.
 * @returns the single matching record.
 */
function resolveTarget(records, titleById, argument) {
  const exact = records.find(record => String(record.header.id) === argument)
  if (exact !== undefined) return exact
  const needle = argument.toLowerCase()
  const matches = records.filter((record) => {
    const title = titleById.get(record.header.id)
    return typeof title === 'string' && title.toLowerCase().includes(needle)
  })
  if (matches.length === 0) {
    throw new Error(`找不到 ID 或标题包含「${argument}」的对话`)
  }
  if (matches.length > 1) {
    const listed = matches.slice(0, 8)
      .map(record => `· ${titleById.get(record.header.id) ?? record.header.id}`)
      .join('\n')
    const suffix = matches.length > listed.length ? '\n…' : ''
    throw new Error(`匹配到 ${matches.length} 个对话，请使用更精确的标题或直接使用 ID：\n${listed}${suffix}`)
  }
  return matches[0]
}

/**
 * Remove the backend-owned session directory after proving the artifact path
 * still belongs to this exact session.
 * @param snapshot - persistence snapshot carrying the selected artifact location.
 * @param id - the exact session identity being deleted.
 */
async function removeSessionDirectory(snapshot, id) {
  const location = snapshot.location
  if (location === undefined || typeof location.path !== 'string') {
    throw new Error('该对话尚未落盘，暂时无法删除')
  }
  const directory = dirname(location.path)
  if (basename(directory) !== String(id)) {
    throw new Error('会话存储路径校验失败，已取消删除')
  }
  await rm(directory, { recursive: true, force: true })
}

/** Render any thrown value as a stable message. */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}