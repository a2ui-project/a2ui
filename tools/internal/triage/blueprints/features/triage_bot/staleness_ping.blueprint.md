# Staleness pinger

The staleness pinger asks the assignees of [stale items](#stale-items) to act before the [flagger](../flagger.blueprint.md) flags the item for triage. The terms are defined in [core.blueprint.md](../../core.blueprint.md).

The [triage bot](../../../../../../.agents/skills/a2ui-triage-bot/SKILL.md) runs the pinger hourly. For each stale item without a [current ping](#staleness-pings) that is not [overdue](#staleness-pings), the pinger:

1. Posts a [triage bot](../../core.blueprint.md#contributors) comment on the issue or PR.
2. Sends each assignee a [direct message](#the-direct-message) in Google Chat. An assignee of several stale items gets one message per run, with all of them.

The pinger keeps no state between runs. It finds its earlier pings by the marker in its comments, and uses the comment's creation time as the time of the ping.

The code is in [`pkgs/pinger`](../../../pkgs/pinger/). The definitions of stale items and pings are in the [`shared`](../../../pkgs/shared/lib/src/shared/staleness.dart) package, since the flagger uses them too.

## Stale items

An open issue or PR is **stale** when it matches one of these cases. A [draft PR](../../core.blueprint.md#draft-prs) is never stale. Neither is a team member's PR, which the [flagger](../flagger.blueprint.md) never flags, nor an item with `status: waiting-for-author-response`, which waits for its author rather than its assignees. An [approved PR](../flagger.blueprint.md) is not stale either: the flagger flags it 4 hours after its last update, so a ping would ask the assignees to review a PR they approved, and promise a grace period that the flagger does not give.

1. **Triage assignment.** Issue or PR that has `status: assigned-for-triage`, at least one assignee, and the assignment started more than 14 days ago. Grace period: 7 days.
2. **Inactive `P0`.** It is an issue with `P0`, at least one assignee, and no team member contribution for more than 1 day. Grace period: 1 day.
3. **Inactive `P1`.** It is an issue with `P1`, at least one assignee, and no team member contribution for more than 30 days. Grace period: 7 days.
4. **Inactive external PR.** It is a PR opened by an out-of-team contributor, with at least one assignee, and with no team member contribution for more than 14 days. Grace period: 7 days.

An item matches at most one case: case 1 when it has `status: assigned-for-triage`, and otherwise the case of its kind and its most urgent priority.

The **clock** of a case starts at the start of the triage assignment for case 1, and at the latest team member contribution for cases 2, 3 and 4: a comment, a PR review or a review comment, other than a triage bot comment or a bot's. Without such a contribution, the clock starts at the item's creation.

A triage assignment starts when `status: assigned-for-triage` was last added, or when one of the item's current assignees was last assigned, whichever is later. So when the triager hands the item over to another expert, the new assignee gets the whole 14 days, and the triager does not have to remove the label and add it again. Unassigning someone does not restart the clock: whoever stays assigned had the item all along. Neither does the assignment of someone who is no longer assigned.

## Staleness pings

A **staleness ping** is a triage bot comment that the staleness pinger posts on a stale item, marked with the item's case.

A ping is **current** when it was posted for the item's current case after that case's clock started. A ping posted before the clock restarted, by a new `status: assigned-for-triage` labeling, a new assignee of a triage assignment, or a team member's contribution, is no longer current.

A current ping is **expired** when it is older than the grace period of its case and the item is still stale. The [flagger](../flagger.blueprint.md) then flags the item, in its step 3.

A stale item is **overdue** when its clock is older than its case's days plus its grace period, as long as a ping posted the moment it went stale would have taken to expire. An overdue item with no current ping went without a ping because nobody ran the pinger. The flagger flags it in its step 3 without a ping, and the pinger does not ping it, since a ping would promise a grace period that the flagger does not give.

## The GitHub comment

The pinger posts the comment from a team member's account or a bot's, so that the comment is a triage bot comment. The comment mentions every assignee, says why the item is stale, and says what happens if nothing changes. It starts with `**From triage bot, ping:**` and ends with a hidden marker that names the case:

```markdown
**From triage bot, ping:** @{assignee} this `P1` issue has had no update from the team for 30 days. Please post an update, or change the priority or assignee if the plan has changed. If nothing changes in 7 days, the issue gets `status: needs-triage` and goes back to the weekly triage.

<!-- a2ui-triage-ping: p1-inactive -->
```

The marker and the first sentence for each case, where `{days}` is the age of the clock in whole days and `{kind}` is "issue" or "PR":

1. `assigned-for-triage`: "this {kind} was assigned to you for triage {days} ago. Please finish the triage and remove `status: assigned-for-triage`, or unassign yourself if someone else should do it."
2. `p0-inactive`: "this `P0` issue has had no update from the team for {days}. Please post an update."
3. `p1-inactive`: as in the example above.
4. `external-pr-inactive`: "this PR from an out-of-team contributor has had no response from the team for {days}. Please review it, or tell the author what is next."

## The direct message

Each assignee gets a direct message in Google Chat from the triager's Google account, so that the ping reaches them even when they miss GitHub's notifications. The message starts with `From triage bot, ping:` in bold, written `*From triage bot, ping:*` in the Google Chat format, so that readers can tell it from messages that people write.

Each item in the message has a link labeled with the item's number and title, and the text of the comment without its prefix, mentions and marker, starting with a capital letter. So that the title cannot break out of the link, it goes on one line, `&`, `<` and `>` become `&amp;`, `&lt;` and `&gt;`, and `|` becomes `｜`:

```text
*From triage bot, ping:* <https://github.com/a2ui-project/a2ui/issues/123|#123: Row with no children crashes the surface>
This `P1` issue has had no update from the team for 30 days. Please post an update, or change the priority or assignee if the plan has changed. If nothing changes in 7 days, the issue gets `status: needs-triage` and goes back to the weekly triage.
```

An assignee gets one message per run, however many items the run pings them on, rather than a message for each item. With more than one item, the message counts them and lists them, separated by empty lines:

```text
*From triage bot, ping:* 2 items need your action:

• <https://github.com/a2ui-project/a2ui/issues/123|#123: Row with no children crashes the surface>
This `P1` issue has had no update from the team for 30 days. ...

• <https://github.com/a2ui-project/a2ui/pull/456|#456: Add a Slider component>
This PR from an out-of-team contributor has had no response from the team for 14 days. ...
```

The pinger has no Google credentials, so it does not send the messages itself. With `--messages <file>`, it writes them to the file once it has pinged every item, one JSON object per line and per Google account, with the assignee's GitHub login in `login`, their Google account in `to`, and the message in `text`. Assignees whose GitHub logins map to the same Google account share one message, which lists each item once and gives one of their logins in `login`. A message lists its items in ascending order of number. The triage bot then sends each message with its Google Chat tool.

The pinger reads the assignees' Google accounts from `TRIAGE_CHAT_USERS`, a JSON object that maps GitHub logins to Google accounts, such as `{"octocat": "octocat@google.com"}`. Logins match in any case, since GitHub logins are not case-sensitive. Nobody sets it up front: before each run, the triage bot finds the accounts of the assignees that the run pings in the go/github registry, where Googlers link their GitHub accounts, and keeps the accounts it found for later runs. An assignee missing from the map, such as one who has not linked their accounts, gets only the GitHub comment, and the pinger says so.

## Failures

1. If an item's comments, reviews or history fail to load, the pinger skips the item: without them, it could ping an item that is not stale, or ping it twice.
2. Right before it pings an item, the pinger reads the item and its history again, and skips the item if it is no longer due for a ping, as when two runs overlap and the other one pinged it.
3. If a GitHub comment fails, the pinger logs the error and goes on with the next item. The next run tries again, since the item still has no current ping.
4. If a direct message fails, the triage bot reports it, with its recipient and text, and does not retry: the GitHub comment already asks the assignee, and the next run does not message them again.
5. If the first comment turns out to come from an account that is neither a team member's nor a bot's, the pinger deletes it and stops. Such a comment is not a triage bot comment, so the next run would not see it and would ping again.

The pinger exits with code 1 when anything fails, and the triage bot reports the errors, and still sends the direct messages the pinger wrote for the items it pinged. It exits with code 2 for wrong arguments, a missing token, or a messages file it cannot write. It prints each item it pings, the case, and the assignees it mentioned.
