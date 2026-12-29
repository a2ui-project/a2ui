# Triage criteria for the triage bot

This document says how to turn an issue or a PR into a [`TriageAnalysis`](../../../../tools/internal/triage/pkgs/shared/lib/src/triage_bot/triage_analysis.dart). It adds triage bot rules to the canonical sources; where they disagree, the canonical sources win:

1. [triage.md](../../../../docs/contributing/triage/triage.md): goals of triage, priority definitions (`P0` to `P3`), and how to triage a PR.
2. [labels.md](../../../../docs/contributing/triage/labels.md): triage labels and who manages each one.
3. [templates.md](../../../../docs/contributing/triage/templates.md): standard replies.

Triage of an issue is done when the issue has a priority and no comment from an out-of-team contributor is left unanswered. Triage of a PR is done when the team has decided to review it, has assigned it to an expert with `status: assigned-for-triage`, or has closed it with an explanation. Every suggestion should get the item to that state, or say what is missing.

## Rules for every item

1. If an issue has no priority label, suggest one, or suggest closing the issue with `close_as`.
2. If a `P0` issue has no assignee, or a `P1` issue has neither an assignee nor a milestone, suggest an assignee.
3. If an out-of-team contributor asked something that no team member answered, draft an answer in `reply`. If you cannot answer it from the docs and code, say in `suggestion` who could.
4. Add `status: first-line-handled` to an issue that does not have it.
5. Suggest a `component: ...` label and a `type: ...` label when the item has none and the area is clear.
6. Suggest removing labels that no longer apply, such as `status: needs-team-input` after the team answered, or `status: assigned-for-triage` once the item has a priority.
7. Never add or remove `status: needs-triage`. The [flagger](../../../../tools/internal/triage/blueprints/features/flagger.blueprint.md) manages it.
8. If a team member agreed in a comment that a contributor works on the issue, but did not assign them, suggest assigning them in `new_assignees`.
9. If the item cannot be triaged without more expertise, find an expert in the affected area (see [Who to assign for triage](#who-to-assign-for-triage)), and name them in `suggestion` with the evidence, such as "wrote 6 of the last 20 commits to `renderers/lit`". Then follow the [second-line triage](../../../../docs/contributing/triage/triage.md#second-line-triage-weekly-by-triager) steps:
   1. If the item does not have `status: needs-team-input`, suggest adding it, and say which question the team needs to answer.
   2. If it has `status: needs-team-input`, the team is discussing it. Keep the label, and say in `suggestion` what the team still needs to decide. When comments from the team settle the question, suggest the triage they decided on, and removing the label, as rule 6 says.

   If you find no expert who can be assigned, say so, and suggest only `status: needs-team-input`.

   This rule does not apply to a PR that is a good candidate for review or that overlaps with other PRs: for those, follow [Pull requests](#pull-requests).

10. When you suggest an assignee for an item that relates to other open issues or PRs, such as a PR and the issue it targets, or PRs that overlap, suggest the same person for all of them. If one of the related items already has an assignee, suggest that person, unless they cannot be assigned; then say so in `suggestion`. Name the related items in `suggestion`, and list them in `targeted_issues`, `targeting_prs` or `related_items`.

11. Linked items that need triage are assigned for triage together. An issue and a PR are linked when the PR targets the issue: it closes the issue or works on it, so the issue is in the PR's `targeted_issues` and the PR is in the issue's `targeting_prs`. When you suggest `status: assigned-for-triage` for an item with `status: needs-triage`, suggest it for every linked item that also has `status: needs-triage`, and the same expert for all of them, even when a linked item would get another suggestion on its own, such as a priority. Choose the expert in this order:
    1. The assignee of a linked item that already has `status: assigned-for-triage`.
    2. The expert that the latest analysis of a linked item suggests with `status: assigned-for-triage`, or that this run already suggested for a linked item.
    3. Otherwise, the expert for the area of the PR, which the changed files show more precisely than the issue does (see [Who to assign for triage](#who-to-assign-for-triage)). With several PRs, take the area of the one with most of the changed files.

    A team member who started reviewing a linked PR is that PR's assignee (see [Pull requests](#pull-requests)), and is the expert for the other linked items too. If the expert cannot be assigned to one of the items, say so in `suggestion`. When the latest analysis of a linked item suggests something else, redo that analysis in the same run, even when it is current, as [Step 5](../SKILL.md#step-5-decide) of the skill says.

12. `Varun-S10` verifies new issues and PRs and passes them to the team, so an item assigned to them has no owner yet. If `Varun-S10` is assigned to the item, suggest unassigning them in `removed_assignees`, and apply the other rules as if they were not assigned. Never suggest them as an assignee or an expert: under rules 10 and 11, do not count them as the assignee of a related or linked item, and if [triage_experts.dart](../../../../tools/internal/triage/pkgs/shared/bin/triage_experts.dart) lists them, take the next expert.

13. If a team member asked the triage bot for something, answer it at the start of `suggestion`, as [Requests to the triage bot](../SKILL.md#requests-to-the-triage-bot) says. Follow these rules for what the answer suggests: a request does not override them.

## Who to assign for triage

An expert who is assigned with `status: assigned-for-triage` finishes the triage of the item. Someone who commits to many areas would be the first expert for most items, so the items are spread between the team members who know the area. [triage_experts.dart](../../../../tools/internal/triage/pkgs/shared/bin/triage_experts.dart) ranks the experts for it (see step 4 of the [skill](../SKILL.md#step-4-research-the-item)):

1. Find the area of the item: the folder of the package, sample or other part of the repository that the item is about, such as `dart/a2ui_flutter`, `typescript/core/web_core`, `samples/simple_chat` or `docs/site`. For a PR, it is the one with most of the changed files. Do not take a narrower folder or a file: few people commit to it, so it leaves nobody to choose from. When you cannot tell which of two folders is the area, take the wider one.
2. Run the script for the area, and suggest the first expert it prints. The script takes the team members who wrote at least 2 of the last 20 commits to the area, or at least 1 when nobody wrote 2. It puts first the one with the fewest items of the triage queue already suggested for them for triage, then the one with the fewest items already assigned to them for triage, then the one with the most commits, then the one with the latest commit.
3. Name the expert in `suggestion` with the evidence from the output, such as "`abc` wrote 4 of the last 20 commits to `dart/a2ui_flutter`". If later experts in the output wrote more commits, name the one of them with the most commits too, with the reason they are not first, so that the triager can choose them anyway, such as "`xyz` wrote 6, and already has 12 items assigned for triage" or "`xyz` wrote 6, and is already suggested for 2 items of the triage queue". Do not mention it in `reply`.
4. If the script prints no experts, you found no expert: say so in `suggestion`, and suggest `status: needs-team-input` instead, as rule 9 says.

Three rules come before these steps:

1. A team member who started reviewing a PR is its assignee (see [Pull requests](#pull-requests)).
2. Related items get the same person (rules 10 and 11).
3. `Varun-S10` is never suggested (rule 12).

Follow the same steps when you name an expert without assigning them: under rule 9, and when a team member asks the triage bot to suggest an expert.

## Issues

### Duplicates

If another issue reports the same problem or asks for the same change, set `close_as` to `duplicate` and `duplicate_of` to its number, draft a `reply` that links to it, and do not suggest a priority. Open the other issue first: matching titles are not enough.

### Bug reports

1. If the report has no reproduction steps or logs, and you cannot diagnose it without them, add `status: waiting-for-author-response` and use the [Requesting information](../../../../docs/contributing/triage/templates.md#requesting-information) template as the `reply`.
2. Otherwise, add `type: bug`, suggest a priority, and say how you diagnosed it: from the logs, the specification, the code, or a reproduction.
3. For `P0` when the issue has no assignee, and for `P1` when it has neither an assignee nor a milestone, suggest an owner of the affected area as the assignee (see step 4 of the [skill](../SKILL.md#step-4-research-the-item)).

### Feature requests

1. Check the request against the [roadmap](../../../../docs/site/src/content/docs/roadmap.mdx) and the design of the affected area.
2. If it fits, add `type: feature/enhancement` and suggest `P2` or `P3`.
3. If it does not fit, set `close_as` to `not_planned`, use the [Out of Scope](../../../../docs/contributing/triage/templates.md#out-of-scope--roadmap-conflict) template as the `reply`, and do not suggest a priority.

### Questions

If the issue asks how to use or set up A2UI rather than reporting a defect, add `question`, draft an answer in `reply` that links to the relevant guide (such as [quickstart.mdx](../../../../docs/site/src/content/docs/quickstart.mdx)), and set `close_as` to `completed`.

### Standard cases

For the cases in [templates.md](../../../../docs/contributing/triage/templates.md), suggest what the template says, and use its text as the `reply`. These include an assigned issue without a priority (`P2`) and an AI-generated compliance report (close as not planned).

For an assigned issue without a priority, leave out the template's request to adjust the priority, and use only "I assigned a P2 priority to move this out of the triage queue." as the `reply`.

Do not suggest a ping for a stale assigned issue. The [staleness pinger](../../../../tools/internal/triage/blueprints/features/triage_bot/staleness_ping.blueprint.md) does that.

## Pull requests

Follow [Triage a PR](../../../../docs/contributing/triage/triage.md#triage-a-pr), with one change: where it says to review the PR, the triage bot suggests an expert who decides, as the rules below say. Never suggest "review it", and never promise a review.

Until a team member has started reviewing an out-of-team contributor's PR, do not ask its author to resolve merge conflicts, merge `main` or rebase, and do not add `status: waiting-for-author-response` because of conflicts. If the team declines the PR, that work would waste the contributor's time. Mention the conflicts in `suggestion`, for the triager and the expert, and leave them out of `reply`. Once a team member has started reviewing, the reviewer decides when to ask for it.

If Dependabot opened the PR (author `dependabot`, or `dependabot[bot]` in the REST API) and the PR has merge conflicts with `main`, set `close_as` to `not_planned` and skip the rules below. Say in `suggestion` that the PR has conflicts, and list in `related_items` any open Dependabot PR with the same updates. Use this `reply`: "Closing because this PR has merge conflicts with `main`."

If the `reason` from `flag_reason.dart` says that the PR is approved, the team has decided to take it, and the rules below about reviews and assignees do not apply. Say in the `Case:` line of `tldr` who approved it, such as "Case: `xyz` approved this external PR.", and link to the approval in `suggestion`. Then find what keeps the PR from being merged: `mergeable` is `CONFLICTING` when it has merge conflicts, `gh pr checks <number> --required -R a2ui-project/a2ui` lists the required checks that fail or did not run, and `gh pr view <number> --json mergeStateStatus -R a2ui-project/a2ui` prints `CLEAN` when GitHub can merge it now:

1. If nothing blocks it, suggest merging it. `TriageAnalysis` has no property for it, so start `suggestion` with it and give the command that does it: `gh pr merge <number> --squash -R a2ui-project/a2ui`. In `reply`, thank the author and say that the PR is merged.
2. If the author has to act, such as resolve merge conflicts or fix a failing check, suggest `status: waiting-for-author-response`, and say in `reply` what the author needs to do. The approval started the review, so the author can be asked to resolve conflicts.
3. If the team has to act, such as approve as a code owner or rerun a check that failed for a reason the PR did not cause, say in `suggestion` who needs to do what, and say in `reply` that the PR waits for the team. If GitHub blocks the merge for a reason you cannot find, say so in `suggestion`, so that the triager looks at the merge box of the PR.

If a team member other than the PR author submitted a review, in any state, that team member started reviewing the PR, and the team has decided to review it. Suggest assigning the reviewer, say in the `Case:` line of `tldr` that they started reviewing it, such as "Case: `xyz` already started reviewing this external PR.", link to their review in `suggestion`, say it in `reply`, such as "Assigning this PR to `xyz`, because they already started reviewing it.", and skip the review criteria below. If several team members reviewed, suggest the one whose review came first. If the reviewer is already assigned, suggest no assignee. Bots, such as `gemini-code-assist`, are not team members, so their reviews do not count.

Otherwise, the PR is a good candidate for review when all of the following are true. Say which ones you checked:

1. The PR is a minor change, such as a docs fix or a small bug fix with a test, or it addresses an issue that is assigned to the PR author.
2. It does not overlap with open PRs or work in progress. List overlapping PRs in `related_items`.
3. The team can maintain the change long term.

If the PR is a good candidate, suggest assigning it to an expert in the changed files (see [Who to assign for triage](#who-to-assign-for-triage)) and adding `status: assigned-for-triage`. The expert decides whether the team reviews the PR. When the triager applies the label, the triage UI also requests the expert's review, so do not suggest it separately. If the expert is already assigned but has not reviewed the PR, suggest only the label. Name the expert in `suggestion` with the evidence, such as "wrote 9 of the last 20 commits to `typescript/core/web_core`", and list the issues the PR targets in `targeted_issues`.

If the PR meets the other criteria but overlaps with open PRs or work in progress, do the same: suggest assigning an expert and adding `status: assigned-for-triage`. List the overlapping PRs in `related_items`, and say in `suggestion` what the expert needs to decide, such as which of the PRs to take. Do not suggest `status: needs-team-input` for it.

Do not promise a review in `reply` or anywhere else: write nothing like "we will review it". The team has not decided yet, and the expert may close the PR. Say only who the PR is assigned to and why, such as "Assigning this PR to `xyz`, who maintains `web_core`, to decide on it."

Otherwise, set `close_as` to `not_planned` and use the reply from [Triage a PR](../../../../docs/contributing/triage/triage.md#triage-a-pr) as the `reply`.

If the PR is waiting for its author after a review, suggest `status: waiting-for-author-response` instead of a decision.

If the PR is unfinished and waits for its author, suggest converting it to a draft. Every triage tool ignores draft PRs, so the PR leaves the triage queue until its author marks it ready for review. A PR is unfinished when its title or description says it is a draft or work in progress, such as "first draft" or "WIP", or when it has had no commits for 30 days and has merge conflicts with `main`. Merge conflicts make an out-of-team contributor's PR unfinished only after a team member has started reviewing it, as said above. For example, [#2320](https://github.com/a2ui-project/a2ui/pull/2320), titled "first draft", had no commits for three months and had merge conflicts. `TriageAnalysis` has no property for it, so start `suggestion` with it and give the command that does it: `gh pr ready <number> --undo -R a2ui-project/a2ui`. Say it in `reply` too, such as "Converting this PR to a draft, because it has had no commits since August and has merge conflicts with `main`. Mark it ready for review when it is."
