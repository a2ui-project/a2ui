# shared

Dart code for triaging GitHub items in the A2UI repository. The blueprints in
[`../../blueprints/`](../../blueprints/) describe the triage process.

## Features

- `shared`: what the other triage packages and the triage bot have in
  common: the labels, the repository, the check for triage bot comments,
  the GitHub client with the lookup of the person's token, and the two
  lines that say what a PR changes, which `bin/pr_changes.dart` prints for
  the triage bot.
- `triage_bot`: the `TriageAnalysis` A2UI component, which the triage bot
  posts on a GitHub item and the triage UI shows to the triager, and
  `AnalysisPayload`, which reads it from an analysis comment, the experts
  to assign an item to for triage, which `bin/triage_experts.dart` ranks
  for the triage bot, and the triage report that `bin/triage_report.dart`
  writes for the triage bot.

The library `package:shared/shared.dart` exports the first feature and the
analysis. The experts and the report have their own libraries,
`package:shared/triage_experts.dart` and
`package:shared/triage_report.dart`, so that the packages that do not use
them do not import them.

## Testing

```bash
dart test
```
