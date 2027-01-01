# Canvas

Everything here needs the setting **Canvas preview** (Settings, Advanced). While it is off, every
route below answers 404 with `code: canvas_off`, the tool does not exist and nothing enters the
inbox. Stored items stay.

## Canvas

The **canvas** holds the things that the user keeps in view in one working folder, across
conversations and restarts. Each item has a short number. The user and other programs name it by that
number. No screen shows the canvas yet.

A new artifact waits in the **inbox** with a number, whoever created it. It stays there until someone
opens it. Open an item only when the user wanted to see it. Nothing on the canvas answers, approves,
sends or deletes anything: `close` takes an item off and leaves a question open.

| MCP tool `canvas`           | REST                       |
| --------------------------- | -------------------------- |
| `{"action": "list"}`        | `GET /v1/canvas`           |
| any command, `list` as well | `POST /v1/canvas/commands` |

Both take the same command (`CanvasCommand`) and return the same result. A sender uses its agent
token, as for a notice.

```sh
curl -sS http://127.0.0.1:4766/v1/canvas/commands \
  -H "Authorization: Bearer $OVH_SENDER_TOKEN" -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: open-plan-1' \
  -d '{"action":"open","item":3,"beside":1}'
```

Over MCP, `canvas` takes the same object as its arguments:

```json
canvas {"action": "open", "item": 3, "beside": 1}
```

| `action`                         | Input                                                 | Effect                                                 |
| -------------------------------- | ----------------------------------------------------- | ------------------------------------------------------ |
| `list`                           | `since`, `after`, `class`                             | Items, counts; with `since` only what others changed   |
| `open`                           | `item`, `ref` or `set`, `beside`                      | Lays it into a free place, also from the shelf         |
| `close`                          | `item`, `items` or `set`                              | Takes it off the canvas                                |
| `move`                           | `item` or `set` with `x` and `y`, `edge` or `beside`  | New place; may cover another window                    |
| `resize`                         | `item` with `w` and `h`, `scale` or `fit`             | New size                                               |
| `tile`                           | `item` with `zone` or `restore`                       | Fills a part of the canvas, or goes back               |
| `swap`                           | two `items`                                           | They trade places and sizes                            |
| `raise`, `lower`                 | `item`, `over` or `under`                             | Order of the windows                                   |
| `fold`, `unfold`, `pin`, `unpin` | `item`, `items` or `set`                              | Only the head shows; keeps its place on tidy           |
| `group`, `ungroup`               | `items` with `name`; `ungroup` also `name` alone      | Makes or dissolves a named set                         |
| `shelve`                         | `item`, `items` or `set`; `others` for all the others | Minimizes into the shelf                               |
| `zoom`                           | `item` with `percent`, `step` or `by_percent`         | Size of the content                                    |
| `tidy`                           | `sizes`                                               | Arranges everything without a pin, without overlap     |
| `undo`, `redo`                   | `by`, `since`                                         | Takes back arrangements and restores them              |
| `focus`, `enlarge`, `restore`    | `item`, `screen`                                      | Changes how a screen looks; not stored, not undone     |
| `overview`                       | `show`, `screen`                                      | Shows all windows side by side; not stored, not undone |

The desk screen has 96 columns and 54 rows; a window is at least 12 by 8. With `class: "phone"` only
`list`, `open`, `close`, `pin`, `unpin`, `zoom`, `focus`, `enlarge`, `restore`, `undo` and `redo`
work. `undo` never touches the answer to a question.

A `list` result holds `seq`. Pass it as `since` to read only what other authors changed after it.
`next` means that more follow: pass it as `after`. A retry is safe with the same `Idempotency-Key`
(REST) or `request_id`. The same key with another command answers 409.

The event `canvas.changed` says to read again. It also comes when the text of an artifact on the
canvas changes.
