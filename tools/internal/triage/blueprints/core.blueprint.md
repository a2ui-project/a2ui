# Core triage definitions

The triage process is described in [triage.md](../../../../docs/contributing/triage/triage.md), and its labels in [labels.md](../../../../docs/contributing/triage/labels.md). The blueprints in this folder describe the automation that supports it.

## Contributors

1. A **team member** is anyone with the `OWNER`, `MEMBER` or `COLLABORATOR` association on the repository.
2. An **out-of-team contributor** is anyone else. Bots are out-of-team contributors, so an issue filed by a workflow or a PR opened by dependabot needs triage like any other.
3. The **triage bot** is the author of every comment that starts with `**From triage bot`, such as `**From triage bot, analysis:**`, and is posted from a team member's or bot's account. The [flagger](features/flagger.blueprint.md) recognizes triage bot comments by this prefix, so that they do not count as a team reply.

## Draft PRs

A draft PR is still in its author's hands, so it is not triage work until the author marks it ready for review. Every triage job ignores draft PRs:

1. The flagger does not flag them, and removes `status: needs-triage` from a PR converted to a draft.
2. The staleness pinger does not ping their assignees.
3. The triage analyzer and the triage assistant do not comment on them.
4. The triage UI does not list them in its groups.

To take an unfinished PR off the triage queue, the triager converts it to a draft.

## PR changes

The [triage UI](features/ui.blueprint.md#details) and the [analysis comments](features/triage_bot/analysis.blueprint.md#the-analysis-comment) say what a PR changes in the same two lines:

1. The lines that the PR adds and removes, as in "Lines: +25 / -11".
2. How many files of each extension it changes, the most frequent extension first, as in "Files: 25 ts, 11 json". A file without an extension, such as `LICENSE`, counts under "without extension".

[pr_changes.dart](../pkgs/shared/lib/src/shared/pr_changes.dart) writes the lines for both, so they always agree.

## Triage jobs

1. The [flagger](features/flagger.blueprint.md) adds `status: needs-triage` to the items that need triage, and removes it from the rest.

   1. Runs: when an item changes, and daily.
   2. Started by: a GitHub workflow.
   3. Needs to: listen to item changes, and add and remove labels.

2. The [staleness pinger](features/triage_bot/staleness_ping.blueprint.md) asks the assignees of stale items to act, before the flagger flags those items.

   1. Runs: hourly.
   2. Started by: a scheduled agent that runs the [a2ui-triage-bot](../../../../.agents/skills/a2ui-triage-bot/SKILL.md) skill.
   3. Needs to: comment on items, and send messages to team members.

3. The **triage analyzer** posts a [triage analysis](features/triage_bot/analysis.blueprint.md) on each item with `status: needs-triage` or `status: needs-team-input`.

   1. Runs: hourly.
   2. Started by: a scheduled agent that runs the [a2ui-triage-bot](../../../../.agents/skills/a2ui-triage-bot/SKILL.md) skill.
   3. Needs to: query an AI agent, and comment on items.

4. The **triage assistant** answers [requests to the triage bot](features/triage_bot/requests.blueprint.md) from team members, in the next analysis of the item.

   1. Runs: hourly.
   2. Started by: a scheduled agent that runs the [a2ui-triage-bot](../../../../.agents/skills/a2ui-triage-bot/SKILL.md) skill.
   3. Needs to: query an AI agent, and comment on items.

5. The **triage reporter** writes the [triage report](features/triage_bot/report.blueprint.md) of a period for the triager, to post to the team's chat space and the triage log.

   1. Runs: when the triager asks for the triage report, usually at the end of their triage week.
   2. Started by: the triager, with the [a2ui-triage-bot](../../../../.agents/skills/a2ui-triage-bot/SKILL.md) skill.
   3. Needs to: query an AI agent, read the activity on items, unsubscribe the triager from items, post to the team's chat space, and edit the triage log doc.

6. The [triage UI](features/ui.blueprint.md) helps the triager finalize the analyses and apply their suggestions, or postpone the items till the team discussion with `status: needs-team-input`. Once an item is triaged, the flagger removes its `status: needs-triage`.

   1. Runs: weekly.
   2. Started by: the triager, a person.
   3. Needs to: show a UI, and update items.
