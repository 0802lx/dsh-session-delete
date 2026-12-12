/**
 * Host half of the delete-conversation capability.
 *
 * One command, `delete-conversation`, owns the whole destructive operation so
 * the UI button and a typed slash command run identical logic:
 *   1. resolve the target (exact session id or an unambiguous title fragment);
 *   2. refuse the current session, subagents, and records that are not persisted;
 *   3. if the conversation is still open or running, force-stop its work
 *      (archive with stopActivity, cancel the live agent, wait for the open
 *      turn to close) instead of refusing the deletion;
 *   4. drop archive/pin state and detach the session from every Workspace;
 *   5. remove the session's own storage directory and its projection cache.
 * The Workspace entity and the persistence listing are the only authorities;
 * the returning result tells the Client whether it may refresh its row list.
 */
import { rm } from 'node:fs/promises'
import { readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

export const name = 'session-delete'
export const inject = ['commands', 'sessionPersistence', 'sessionQuery', 'workspaceRegistry']

const COMMAND = 'delete-conversation'

/** How long a force stop waits for the open turn to close before deleting anyway. */
const TURN_CLOSE_TIMEOUT_MS = 5000

/**
 * Register the command on the composing Host context.
 * @param ctx - Host context carrying commands, persistence, query, and Workspaces.
 */
export function apply(ctx) {
  ctx.commands.register({
    name: COMMAND,
    description: '删除一段历史对话（运行中的会先强行结束），并清理它的工作区记录与后台缓存（不可恢复）',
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

  // A conversation that is still open in a window, or whose agent is running,
  // keeps a live session in this process. Stopping that work is part of the
  // request, so force it instead of asking the user to close the window first.
  const forced = await forceStopIfLive(ctx, id)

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
  await removeProjectionCache(id)

  const stillLive = ctx.get('agents')?.get(id) !== undefined || ctx.get('sessions')?.get(id) !== undefined
  const suffix = forced
    ? '已强制结束它的运行任务。'
    : ''
  const residue = stillLive
    ? '该对话仍开在某个窗口里：关掉那个窗口后这一行才会消失，之后不会再写回磁盘。'
    : ''
  return { kind: 'success', text: `已删除对话「${display}」及其工作区记录和后台缓存。${suffix}${residue}` }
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
 * Force-stop the work of one conversation that this process still holds.
 * Archive-with-stop makes the durable archive set block every further step and
 * asks the registered stop providers to end the session's current work; the
 * live agent is then cancelled directly, and the call waits for the open turn
 * to close. The temporary archive mark is lifted once the stop settles.
 * @param ctx - Host context.
 * @param id - the session being deleted.
 * @returns whether any work or live handle had to be stopped.
 */
async function forceStopIfLive(ctx, id) {
  const registry = ctx.workspaceRegistry
  const agent = ctx.get('agents')?.get(id)
  const session = ctx.get('sessions')?.get(id)
  if (agent === undefined && session === undefined) return false

  if (!registry.archivedSessionIds.includes(id)) {
    try {
      await registry.archiveSession(id, { stopActivity: true })
    } catch {
      // The stop providers are best-effort: a failure here must not turn a
      // deletion of an already-idle conversation into an error.
    }
  }

  if (agent !== undefined) await cancelAgent(agent)
  await waitForTurnToClose(ctx, id)
  return true
}

/**
 * Call whichever cancel entry the live agent object exposes.
 * @param agent - the live agent handle for the target session.
 */
async function cancelAgent(agent) {
  const attempts = [
    () => agent.cancel?.({ kind: 'user' }),
    () => agent.abort?.(),
    () => agent.turn?.cancel?.({ kind: 'user' }),
    () => agent.interrupt?.(),
  ]
  for (const attempt of attempts) {
    try {
      await attempt()
    } catch {
      // An unavailable shape is expected across versions; try the next one.
    }
  }
}

/**
 * Wait until the target session has no open turn, bounded by a timeout.
 * @param ctx - Host context.
 * @param id - the session being deleted.
 */
async function waitForTurnToClose(ctx, id) {
  const deadline = Date.now() + TURN_CLOSE_TIMEOUT_MS
  while (Date.now() < deadline) {
    const session = ctx.get('sessions')?.get(id)
    if (session === undefined) return
    let open = false
    try {
      const boundary = ctx.get('agents')?.turnBoundaryOf(session)
      open = boundary?.openTurnStartSeq !== null && boundary?.openTurnStartSeq !== undefined
    } catch {
      open = false
    }
    if (!open) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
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

/**
 * Remove the per-session projection cache shards under the DSH home, whose
 * names start with the exact session id and a dot.
 * @param id - the exact session identity being deleted.
 */
async function removeProjectionCache(id) {
  const home = process.env.DSH_HOME
  if (typeof home !== 'string' || home === '') return
  const directory = join(home, 'storages', 'session_projcache', 'sessions')
  let names
  try {
    names = await readdir(directory)
  } catch {
    return
  }
  const prefix = `${id}.`
  await Promise.all(names
    .filter(name => name.startsWith(prefix))
    .map(name => rm(join(directory, name), { recursive: true, force: true })))
}

/** Render any thrown value as a stable message. */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}