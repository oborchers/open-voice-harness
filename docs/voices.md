# Voices

Both providers describe a voice with the same fields: ID, name, language, accent and a short
description. A field that no source states is left out. `GET /v1/settings/voices` lists them by
language. The OpenAI list is the documented one. The Gemini list comes from
[`voices.list`](https://ai.google.dev/api/voices) with the server's key, is kept for an hour and
falls back to the built-in names when Google cannot be read. Neither provider offers a ready sample
of a voice, so OVH plays none: a sample would be a paid call.

A voice that you choose, or that the profile names, stays. Without a choice a call takes the voice
of its configured language:

| Provider    | Language                                | Voice                                                                                                                                                                                                                                                                             |
| ----------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GPT-Live    | a language with a documented voice      | One fixed voice, such as `juni` for German and `gleam` for English                                                                                                                                                                                                                |
| GPT-Live    | none configured, or no documented voice | Provider default                                                                                                                                                                                                                                                                  |
| Gemini Live | none configured                         | Provider default                                                                                                                                                                                                                                                                  |
| Gemini Live | German, any region                      | `de-de-assistant-5`, chosen by ear                                                                                                                                                                                                                                                |
| Gemini Live | every other language                    | The first voice by ID of that language and region that Google recommends for "Conversational / Edu", else the first by ID. A language without a region stands for `en-US`, `es-ES`, `fr-FR`, `pt-BR` or its only SpeechConfig code. Without a readable list the provider decides. |

When Google no longer lists the library voice of a Gemini call, the call uses another voice of the
same language and region and says so in a note on the screen. The saved choice stays as it is. A
list that cannot be read within 2.5 seconds changes nothing. Built-in voices and own `voice_` IDs
are not checked.
