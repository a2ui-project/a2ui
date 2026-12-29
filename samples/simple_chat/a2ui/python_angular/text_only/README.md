# Text-only chat, in Python and Angular

The text-only chat of the [prototype](../../../prototype/README.md), ported to
a Python server and an Angular client, so that the A2UI example in this
technology, the [agent](../agent/README.md) and the
[renderer](../renderer/README.md), has a text-only starting point in the same
languages.

1. [server](server/README.md) streams Gemini's answers over Server-Sent
   Events, on port 8001.
2. [client](client/README.md) keeps the conversation and shows it, on port 4201.

The conversation lives in the client; the server is stateless. See the two
READMEs for how to run and test each half.
