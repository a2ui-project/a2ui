---
name: a2ui-refresh-samples
description: >
  Helps create PR that refresh auto-generated samples.
---

When this skill is invoked, it helps create a PR that refreshes auto-generated samples in the repository, following [requirements.md](requirements.md).

Improve this skill when you see opportunities to do the work more efficiently, by adding details to [implementation_details.md](implementation_details.md), and maybe adding other relevant documentation or scripts/apps. If working in IDE, just change the skill, otherwise create a PR.

## Videos

Record a video of each refreshed app with the
[record-app-video](../record-app-video/SKILL.md) skill, and attach it to the
PR. Use the scenario in [video/simple-chat.mjs](video/simple-chat.mjs), at
phone size:

```bash
node .agents/skills/record-app-video/tools/record.mjs \
  <url> <scratchpad>/videos/<app>.webm \
  --scenario .agents/skills/a2ui-refresh-samples/video/simple-chat.mjs \
  --shots <scratchpad>/shots/<app>
```

The scenario takes a chat app under `samples/simple_chat` through its main
flow. Jane, described in
[video/simple-chat-persona.mjs](video/simple-chat-persona.mjs), sends the
default prompt and answers the assistant's questions. She presses the options
the assistant offers, types one answer next to them to show that typing still
works, and types every answer when there are no options. After answering how
many people eat at home, she pauses the answer, adds that the kitchen is open
to the living room, and resumes. The run ends on the recommendation. To show
more after it, pass `-- --then <message>`, once per message.

The app needs the chat's buttons, named Send, Pause, Resume and "Send and
resume", so the scenario can find them. Every app recorded with the same
scenario shows the same flow, so the apps can be compared by watching.
