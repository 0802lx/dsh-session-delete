# dsh-session-delete

A [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) plugin that deletes one historical conversation and cleans up its record in the Workspace at the same time.

Unlike **Archive**, which only hides a session, this plugin removes the session log directory, detaches the session from every Workspace, and clears its archive/pin state. It is irreversible.

## Features

- **Hover button** and **`...` menu entry** in the left Session list, with a confirmation dialog.
- **Slash command**: `/delete-conversation <session id or title fragment>`.
- Cleans up:
  - `sessions/<project>/<session id>/` storage;
  - the Workspace `sessionIds` accounting entry;
  - archive and pin membership.
- Refreshes the Session list immediately after deletion.

## Requirements

- DeepSeek Harness `0.2.2-rc.5` (tested; other versions may work).
- A DSH profile with the bundled Web client (the Desktop app qualifies).

## Install

1. Download or clone this repository.
2. In DSH, open **Plugins → Add plugin** and select the repository folder.
3. Alternatively, install it from a terminal:

   ```
   dsh plugin install <path-to-this-folder>
   ```

The folder must stay in place after installation: the profile links to it.

## Usage

1. Hover a Session row in the left sidebar and click the trash icon, or open the row's `...` menu and choose **Delete conversation**.
2. Confirm in the dialog.
3. The conversation log and its Workspace record are removed, and the list refreshes.

Command form:

```
/delete-conversation 3f2a9c1e-...
/delete-conversation 迁移插件
```

A unique title fragment works; multiple matches return the candidate list.

## Limitations

- The conversation currently in use cannot delete itself: switch to another conversation first. Deletion needs one open conversation as its entry point.
- Sessions that are open or running, and subagent sessions, are refused.
- Image/file attachment objects are not deleted (content-addressed storage may be shared with other messages).
- There is no recycle bin: deletion is permanent.
- The deletion is recorded as a `/delete-conversation` command lifecycle in the conversation that served as the entry point.

## How it works

| File | Role |
|---|---|
| `index.js` | Host half: registers the `delete-conversation` command; validates the target, clears archive/pin state, detaches from Workspaces, and removes the session directory. |
| `client.js` | Client half: hover button, menu entry, confirmation dialog, then calls the Host command and refreshes the Session list. |
| `cordis.patch.yml` | Bundle patch that inserts the Host row. |
| `locale/*.json` | Plugin display metadata. |
| `docs/DETAIL.md` | Chinese detail page (usage and limitations). |

## License

[MIT](LICENSE)