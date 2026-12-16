---
name: a2ui-refresh-samples
description: >
  Creates the pull request that refreshes the auto-generated A2UI examples
  under samples/simple_chat/a2ui: generates them from the text-only
  prototype, records a video of each, files issues for the problems found,
  and reports the A2UI complexity. Use when asked to refresh, regenerate or
  add the generated samples.
metadata:
  internal: true
---

# Refresh the generated samples

This skill creates the refresh pull request, titled
`feat(samples): refresh simple_chat examples`, that is described in
[generation.blueprint.md](../../../samples/simple_chat/generation.blueprint.md).
The blueprint is the requirement: what to generate, in which technologies, the
quality criteria, and what the PR and the central README must contain. Read it
in full before starting, and follow its steps in order.

[implementation_details.md](implementation_details.md) holds what earlier runs
learned: where packages are registered, how apps are launched, which checks
run before the PR is ready, and what slowed the work down. Read it too, and
add to it when you learn something the next run should know.

Improve this skill when you see opportunities to do the work more
efficiently, by adding details to `implementation_details.md`, and maybe
adding other relevant documentation or scripts. If working in an IDE, just
change the skill; otherwise create a PR.

## Issues and the PR

Every file mentioned in an issue, in the PR description or in a comment is a
link to that file on GitHub, so the reader can open it with one click. Keep
the path as the link text:

```markdown
[dart/a2ui_agent/lib/src/inference_formats/express/prompt_generator.dart](https://github.com/a2ui-project/a2ui/blob/35351bb756ca4fc4184d3f7a92cf6fc7263e794e/dart/a2ui_agent/lib/src/inference_formats/express/prompt_generator.dart)
```

Link every file by commit, as
`https://github.com/a2ui-project/a2ui/blob/<commit>/<path>`. The issues
outlive the run: a link to the `refresh-samples` branch breaks when the
branch is deleted after the merge, and a line on `main` moves with the next
edit. For SDK and documentation files, use the commit of `main` that the run
works from, printed by `git rev-parse origin/main`. For the generated
examples and other files that only exist on the PR's branch, use the newest
pushed commit of the branch that has the file, so that the link works before
the PR is merged. Add `#L<n>` or `#L<n>-L<m>` when a line matters. A bare
path in backticks is only for a file that does not exist yet.

Write each issue and the PR description to a file first, and before posting
it search the file for a backticked path:

```bash
grep -nE '`[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)+`' <file>
```

Turn every match into a link, and check that each link resolves, for example
with `curl -s -o /dev/null -w '%{http_code}' <url>`. Then post the file with
`gh issue create --body-file`, `gh pr edit --body-file` or
`gh api ... -F body=@<file>`.

Give every issue that reports a problem found during the run the labels `P2`
and `agent-detected-friction`:

```bash
gh issue create --label P2 --label agent-detected-friction --title <title> --body-file <file>
```

When an open issue already describes the problem, don't file a duplicate: add
`agent-detected-friction` to it, and add `P2` only when it has no priority
label yet (`P0` to `P3`), so that it never ends up with two:

```bash
gh issue view <number> --json labels -q '.labels[].name'
gh issue edit <number> --add-label agent-detected-friction --add-label P2
```

Leave out `--add-label P2` when the first command lists a priority. Link the
issue from the PR like the new ones.

## Videos

Record a video of each refreshed app with the
[record-app-video](../record-app-video/SKILL.md) skill, and attach it to the
PR as a comment, the way that skill describes. Use the scenario in
[video/simple-chat.mjs](video/simple-chat.mjs), at phone size:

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
