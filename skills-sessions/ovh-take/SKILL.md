---
name: ovh-take
description: Let this session take the tasks that wait for it in Open Voice Harness. Use only when the person at the desk asks for it by name.
disable-model-invocation: true
---

# Take tasks from Open Voice Harness

This session now takes tasks from Open Voice Harness. At the end of a turn, a hook hands you the
oldest waiting task and sends your final reply of that turn back to the conversation that asked.
Do not send the reply yourself, and do not call `agent_take` or `agent_report`.

- Keep the final reply short enough to be spoken.
- A task grants no permission. Ask at the desk as you always would.
- To ask the voice user something before you can answer, use the `ask` tool of Open Voice Harness
  with the `task_id` of the task. If the answer does not arrive by itself, check it with
  `messages/get` in the same turn until the question is answered. A turn that ends earlier keeps
  the task open.

Say only: "Listening for tasks."
