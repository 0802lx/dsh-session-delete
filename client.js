/**
 * Client half of the delete-conversation capability.
 *
 * Adds one destructive action to both Session-row surfaces (hover icon and the
 * "..." menu), asks for confirmation in a small overlay dialog, then runs the
 * Host-owned `delete-conversation` command through the existing command
 * transport. After the Host confirms the deletion, the durable Session list is
 * refreshed so the row and its Workspace accounting slot disappear together.
 */
window.__ModuleLoader__.load({
  id: '@local/session-delete',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const MESSAGES = {
      zh: {
        action: '删除对话',
        title: '删除对话',
        body: name => `确定要删除「${name}」吗？`,
        warn: '对话正文、工作区记录和后台缓存都会被删除，且无法恢复；如果它还开着或正在运行，会先被强制结束。',
        cancel: '取消',
        confirm: '删除',
        close: '关闭',
        deleting: '正在删除…',
        untitled: '未命名对话',
        needCarrier: '无法删除：请先打开另一个对话再执行此操作（删除需要一个打开中的对话作为入口）。',
        noRemote: '无法连接主机，删除未执行。',
        unknown: '主机没有执行删除命令。',
        failed: '删除失败',
      },
      en: {
        action: 'Delete conversation',
        title: 'Delete conversation',
        body: name => `Delete "${name}"?`,
        warn: 'The conversation, its workspace record, and its cache will be removed; a running one is force-stopped first. This cannot be undone.',
        cancel: 'Cancel',
        confirm: 'Delete',
        close: 'Close',
        deleting: 'Deleting…',
        untitled: 'Untitled conversation',
        needCarrier: 'Cannot delete: open another conversation first. Deletion needs one open conversation as its entry point.',
        noRemote: 'The host is unreachable; nothing was deleted.',
        unknown: 'The host did not run the delete command.',
        failed: 'Delete failed',
      },
    }

    /** Pick the locale table for the current UI language. */
    function messagesFor(ctx) {
      const active = String(ctx.get('locale')?.getSnapshot?.()?.active ?? 'en').toLowerCase()
      return active.startsWith('zh') ? MESSAGES.zh : MESSAGES.en
    }

    // One dialog request at a time, shared by every row occurrence.
    let dialog = null
    const listeners = new Set()

    function publish(next) {
      dialog = next
      for (const listener of [...listeners]) listener()
    }

    function useDialogState() {
      const [value, setValue] = React.useState(dialog)
      React.useEffect(() => {
        const listener = () => { setValue(dialog) }
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      }, [])
      return value
    }

    /** The conversation that will carry the command: another open, non-blank session. */
    function pickCarrier(ctx, targetId) {
      const snapshot = ctx.get('sessions')?.list?.getSnapshot?.()
      if (snapshot === undefined) return undefined
      const rows = Object.values(snapshot.byId ?? {})
      const usable = row => row !== undefined && row.id !== targetId && row.blank !== true
      const main = rows.find(row => usable(row) && (row.retainedBy?.mainView ?? 0) > 0)
      if (main !== undefined) return main.id
      const retained = rows.find(row => usable(row) && (row.retainedBy?.referenceCount ?? 0) > 0)
      return retained?.id
    }

    /** Run the Host command and refresh the durable list. */
    async function performDelete(ctx, targetId, carrierId, t) {
      const commands = ctx.remote.commands
      if (commands === undefined) throw new Error(t.noRemote)
      const result = await commands.execute(carrierId, `/delete-conversation ${targetId}`, [])
      if (result.ok !== true) throw new Error(result.error?.message ?? t.failed)
      const execution = result.value
      if (execution === undefined) throw new Error(t.unknown)
      if (execution.result.kind === 'error') throw new Error(execution.result.text)
      const sessions = ctx.get('sessions')
      if (typeof sessions?.refresh === 'function') await sessions.refresh()
    }

    /** Open the confirmation dialog for one row. */
    function openDelete(ctx, sessionId, displayTitle) {
      const t = messagesFor(ctx)
      const carrier = pickCarrier(ctx, sessionId)
      publish({
        title: displayTitle !== undefined && displayTitle !== '' ? displayTitle : t.untitled,
        t,
        busy: false,
        blocked: carrier === undefined ? t.needCarrier : null,
        error: null,
        run: carrier === undefined ? null : () => performDelete(ctx, sessionId, carrier, t),
      })
    }

    /** Fourteen-pixel trash glyph, drawn with currentColor. */
    function trashIcon() {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round',
        strokeLinejoin: 'round', 'aria-hidden': true,
      },
      h('path', { key: 'lid', d: 'M2.5 4.5h11' }),
      h('path', { key: 'top', d: 'M6 4.5V3.2c0-.4.3-.7.7-.7h2.6c.4 0 .7.3.7.7v1.3' }),
      h('path', { key: 'body', d: 'M4 4.5l.7 8.2c0 .4.4.8.8.8h5c.4 0 .8-.4.8-.8L12 4.5' }),
      h('path', { key: 'lines', d: 'M6.6 7.2v3.8M9.4 7.2v3.8' }))
    }

    /** Small hover button in the Session-row action strip. */
    function DeleteRowButton({ sessionId, displayTitle }) {
      const ctx = componentContext
      const [hover, setHover] = React.useState(false)
      const t = messagesFor(ctx)
      return h('button', {
        type: 'button',
        title: t.action,
        'aria-label': t.action,
        onClick: event => { event.stopPropagation(); openDelete(ctx, sessionId, displayTitle) },
        onMouseEnter: () => { setHover(true) },
        onMouseLeave: () => { setHover(false) },
        style: {
          flex: 'none',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 24,
          height: 24,
          margin: -4,
          border: 'none',
          borderRadius: 'var(--dsw-radius-xs, 4px)',
          padding: 0,
          background: hover ? 'color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent)' : 'transparent',
          cursor: 'pointer',
          color: hover ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-tertiary)',
        },
      }, trashIcon())
    }

    /** Menu row shown with the built-in Session actions. */
    function DeleteSessionMenuItem({ sessionId, displayTitle, useMenuOpenState }) {
      const ctx = componentContext
      const [hover, setHover] = React.useState(false)
      const t = messagesFor(ctx)
      const [, setOpen] = useMenuOpenState()
      return h('button', {
        type: 'button',
        role: 'menuitem',
        onClick: () => { setOpen(false); openDelete(ctx, sessionId, displayTitle) },
        onMouseEnter: () => { setHover(true) },
        onMouseLeave: () => { setHover(false) },
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          width: '100%',
          border: 'none',
          borderRadius: 'var(--dsw-radius-xs, 4px)',
          padding: '6px 10px',
          background: hover ? 'color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent)' : 'transparent',
          cursor: 'pointer',
          color: 'var(--dsw-alias-state-error-primary)',
          font: 'inherit',
          fontSize: 13,
          textAlign: 'left',
        },
      }, trashIcon(), t.action)
    }

    /** The single confirmation dialog; inert until a row asks for it. */
    function DeleteDialog() {
      const state = useDialogState()
      const confirmRef = React.useRef(null)
      React.useEffect(() => {
        if (state !== null && state.blocked === null && state.busy !== true) confirmRef.current?.focus()
      }, [state?.title])
      if (state === null) return null
      const t = state.t
      const close = () => { if (state.busy !== true) publish(null) }
      const confirm = async () => {
        if (dialog?.busy === true || state.run === null) return
        publish({ ...state, busy: true, error: null })
        try {
          await state.run()
          publish(null)
        } catch (error) {
          publish({ ...state, busy: false, error: error instanceof Error ? error.message : String(error) })
        }
      }
      const blocked = state.blocked !== null
      return h('div', {
        style: {
          position: 'fixed', inset: 0, zIndex: 10000, display: 'flex',
          alignItems: 'center', justifyContent: 'center', padding: 24,
          background: 'rgba(0, 0, 0, 0.32)',
        },
        onClick: event => { if (event.target === event.currentTarget) close() },
        onKeyDown: event => { if (event.key === 'Escape') close() },
      }, h('div', {
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': t.title,
        style: {
          width: 'min(420px, 100%)',
          display: 'grid',
          gap: 12,
          padding: 20,
          border: '1px solid var(--dsw-alias-border-l1)',
          borderRadius: 12,
          background: 'var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1))',
          color: 'var(--dsw-alias-label-primary)',
          boxShadow: '0 18px 48px rgba(0, 0, 0, 0.32)',
          fontFamily: 'inherit',
        },
      },
      h('div', { style: { fontSize: 15, fontWeight: 600 } }, t.title),
      h('div', { style: { fontSize: 13, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary)' } }, t.body(state.title)),
      blocked
        ? h('div', { style: { fontSize: 12, lineHeight: 1.6, color: 'var(--dsw-alias-state-warn-primary)' } }, state.blocked)
        : h('div', { style: { fontSize: 12, lineHeight: 1.6, color: 'var(--dsw-alias-state-warn-primary)' } }, t.warn),
      state.error !== null && h('div', {
        role: 'alert',
        style: { fontSize: 12, lineHeight: 1.6, color: 'var(--dsw-alias-state-error-primary)' },
      }, state.error),
      h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 } },
        h('button', {
          type: 'button',
          disabled: state.busy,
          onClick: close,
          style: {
            padding: '6px 14px', borderRadius: 8, cursor: 'pointer',
            border: '1px solid var(--dsw-alias-border-l1)',
            background: 'transparent', color: 'var(--dsw-alias-label-primary)', font: 'inherit',
          },
        }, blocked ? t.close : t.cancel),
        !blocked && h('button', {
          type: 'button',
          ref: confirmRef,
          disabled: state.busy,
          onClick: () => { void confirm() },
          style: {
            padding: '6px 14px', borderRadius: 8, cursor: 'pointer',
            border: 'none', background: 'var(--dsw-alias-state-error-primary)',
            color: '#fff', font: 'inherit',
          },
        }, state.busy ? t.deleting : t.confirm))))
    }

    // The apply closure hands the live Context to slot components without
    // threading it through slot props (the owner does not supply it).
    let componentContext

    return {
      inject: ['slots', 'locale', 'remote', 'remote.commands', 'sessions'],
      apply(ctx) {
        componentContext = ctx
        ctx.slots.inject('sidebar.workspaces.session.row.action', () => ctx.slots.register(
          { name: 'sidebar.workspaces.session.row.action', id: 'session-delete', order: 300 },
          DeleteRowButton,
        ))
        ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register(
          { name: 'sidebar.workspaces.session.menu.item', id: 'session-delete', order: 550 },
          DeleteSessionMenuItem,
        ))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register(
          { name: 'shell.overlay', id: 'session-delete-dialog' },
          DeleteDialog,
        ))
      },
    }
  },
});