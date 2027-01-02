/* Generated from schemas/runtime.json. Do not edit. */
export const canvasTools = [
  {
    name: 'canvas',
    description:
      "Read and arrange the user's canvas: the things that stay in view in this working folder, across conversations. Each item has a short number; name items by it. Start with action list: it returns every item with its number, title, kind, sender and place, and the counts. A new artifact or decision of yours waits in the inbox with a number; leave it there. Use open only when the user wanted to see it. Nothing here answers, approves, sends or deletes anything: close only takes an item off the canvas, and a decision that you close stays open. Give list the seq of an earlier result as since to read only what others changed. move, resize, tile, swap, raise, lower, fold, pin, zoom, shelve, group and tidy arrange windows that are on the canvas. undo takes back the latest change, of one author with by. focus, enlarge, restore and overview only change how a screen looks and are not stored.",
    inputSchema: {
      description: 'One command for the canvas. Hand, MCP, REST and voice send the same shape.',
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: [
            'list',
            'open',
            'close',
            'move',
            'resize',
            'tile',
            'swap',
            'raise',
            'lower',
            'fold',
            'unfold',
            'pin',
            'unpin',
            'group',
            'ungroup',
            'shelve',
            'zoom',
            'enlarge',
            'restore',
            'focus',
            'overview',
            'tidy',
            'undo',
            'redo',
          ],
          description: 'What to do. No action answers, approves, sends or deletes anything.',
        },
        item: {
          description:
            'The one item the action is about. Omit for list, overview, undo, redo, for actions that take items, with focus to clear the focus and with tidy to arrange every topic.',
          anyOf: [
            { type: 'integer', minimum: 1 },
            { type: 'string', minLength: 1 },
          ],
        },
        items: {
          type: 'array',
          items: {
            description:
              'An item on the canvas: its number, its itm_ ID or the name of a fixed window (inbox, sessions).',
            anyOf: [
              { type: 'integer', minimum: 1 },
              { type: 'string', minLength: 1 },
            ],
          },
          description:
            'The items for close, shelve, fold, unfold, pin, unpin, group and ungroup, and the two items for swap. Omit for other actions.',
          minItems: 1,
        },
        set: {
          type: 'string',
          description:
            'A named group of items to act on, instead of item or items. Omit otherwise.',
          minLength: 1,
          maxLength: 80,
        },
        name: {
          type: 'string',
          description:
            'With group: name of the set that the items form. With ungroup: the set to dissolve. Omit otherwise.',
          minLength: 1,
          maxLength: 80,
        },
        ref: {
          type: 'string',
          description:
            'With open: dec_, doc_ or art_ ID, series as key#edition or fixed name of what to put on the canvas. Omit when item names it.',
          minLength: 1,
          maxLength: 401,
        },
        beside: {
          description:
            'With open and move: place the item next to this one. A neighbor in another topic is passed over: the item takes a free place in its own. Omit without a neighbor.',
          anyOf: [
            { type: 'integer', minimum: 1 },
            { type: 'string', minLength: 1 },
          ],
        },
        x: {
          type: 'integer',
          description:
            'With move: column of the left edge in the topic, from 0 to 95. Omit with edge or beside.',
          minimum: 0,
        },
        y: {
          type: 'integer',
          description:
            'With move: row of the top edge in the topic, 0 is the first. A topic grows downward past the 54 rows of one screen page. Omit with edge or beside.',
          minimum: 0,
        },
        edge: {
          type: 'string',
          enum: ['left', 'right', 'top', 'bottom'],
          description: 'With move: the edge to move to. Omit otherwise.',
        },
        zone: {
          type: 'string',
          enum: [
            'left',
            'right',
            'top',
            'bottom',
            'top_left',
            'top_right',
            'bottom_left',
            'bottom_right',
            'left_third',
            'center_third',
            'right_third',
            'left_two_thirds',
            'center_two_thirds',
            'right_two_thirds',
            'all',
            'center',
          ],
          description:
            'With tile: the part of one screen page of the topic to fill, counted from the row of the item. Omit with restore.',
        },
        w: {
          type: 'integer',
          description: 'With resize: width in columns, at least 12. Omit with scale or fit.',
          minimum: 1,
        },
        h: {
          type: 'integer',
          description: 'With resize: height in rows, at least 8. Omit with scale or fit.',
          minimum: 1,
        },
        scale: {
          type: 'number',
          exclusiveMinimum: 0,
          description:
            'With resize: factor for width and height, such as 1.25. Omit with w, h and fit.',
        },
        fit: {
          type: 'integer',
          minimum: 1,
          description:
            'With resize: measured height of the content in rows; the window takes it at its width. Omit with w, h and scale.',
        },
        others: {
          const: true,
          description:
            'With shelve: put everything into the shelf except the named items or set. Omit to shelve the named ones.',
        },
        restore: {
          const: true,
          description: 'With tile: return to the size before tiling. Omit with zone.',
        },
        over: {
          description:
            'With raise: lay the item in front of this one and keep its head free. Omit to raise above all.',
          anyOf: [
            { type: 'integer', minimum: 1 },
            { type: 'string', minLength: 1 },
          ],
        },
        under: {
          description: 'With lower: lay the item behind this one. Omit to lower below all.',
          anyOf: [
            { type: 'integer', minimum: 1 },
            { type: 'string', minLength: 1 },
          ],
        },
        percent: {
          type: 'integer',
          description: 'With zoom: size of the content in percent. Omit with step.',
          minimum: 75,
          maximum: 300,
        },
        by_percent: {
          type: 'integer',
          description:
            'With zoom: make the content this many percent larger than it is now, or smaller with a negative number. Omit with percent and step.',
        },
        step: {
          type: 'integer',
          enum: [-1, 1],
          description: 'With zoom: one step smaller (-1) or larger (1). Omit with percent.',
        },
        screen: {
          type: 'string',
          description:
            'With enlarge, restore, focus and overview: desk, phone, call or the ID of one browser. Omit for the desk.',
          minLength: 1,
          maxLength: 200,
        },
        show: {
          type: 'boolean',
          description:
            'With overview: true shows all windows side by side, false goes back. Omit for other actions.',
        },
        sizes: {
          type: 'string',
          enum: ['keep', 'default'],
          description:
            'With tidy: keep the window sizes or use the default arrangement. Omit to keep them.',
        },
        by: {
          type: 'string',
          description:
            'With undo: take back only what this author did. Omit for the last change of anyone.',
          minLength: 1,
          maxLength: 200,
        },
        since: {
          type: 'integer',
          description:
            'With list: only changes by others after this seq. With undo: take back everything by others since this seq. Omit otherwise.',
          minimum: 0,
        },
        after: {
          type: 'string',
          description:
            'With list: next of the last result, to read the rest. Omit for the first part.',
        },
        class: {
          type: 'string',
          enum: ['desk', 'phone'],
          description: 'The screen kind that places and sizes are meant for. Omit for desk.',
        },
        sender: {
          type: 'string',
          description:
            'Your name, shown with what you send. Omit to use the name of your credential.',
          minLength: 1,
          maxLength: 200,
        },
        host: {
          type: 'string',
          description: 'Name of the machine you run on. Omit if it does not matter.',
          minLength: 1,
          maxLength: 200,
        },
        request_id: {
          type: 'string',
          description:
            'Unique value of this call. Repeat it only to retry the same call. Omit without retries.',
          minLength: 1,
          maxLength: 200,
        },
      },
      required: ['action'],
    },
  },
];
