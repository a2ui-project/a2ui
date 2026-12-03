# shared

Dart code for triaging GitHub items in the A2UI repository. The blueprints in
[`../../blueprints/`](../../blueprints/) describe the triage process.

## Features

- `shared`: what the other triage packages and the triage bot have in
  common: the labels, the repository, the check for triage bot comments,
  and the GitHub client with the lookup of the person's token.
- `triage_bot`: the `TriageAnalysis` A2UI component, which the triage bot
  posts on a GitHub item and the triage UI shows to the triager, and
  `AnalysisPayload`, which reads it from an analysis comment, the people
  whom the analyses of the triage queue suggest to assign for triage, which
  `bin/suggested_assignments.dart` prints for the triage bot, and the
  triage report that `bin/triage_report.dart` writes for the triage bot.

The library `package:shared/shared.dart` exports the first feature, the
analysis and the suggested assignments. The report has its own library,
`package:shared/triage_report.dart`, so that the packages that do not write
it do not import it.

## Testing

```bash
dart test
```
