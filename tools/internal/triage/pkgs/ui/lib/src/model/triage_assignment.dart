// Copyright 2024 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     https://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import 'package:shared/shared.dart';

import 'analysis_draft.dart';
import 'triage_item.dart';

/// The person that [item] is assigned to for triage now: its only assignee,
/// if it has [assignedForTriageLabel]. Null if it does not have the label,
/// or has no assignee or several.
String? triageAssignee(TriageItem item) => _onlyAssignee(
  labeled: item.labels.contains(assignedForTriageLabel),
  assignees: item.assignees,
);

/// The person that [item] is assigned to for triage once [draft] is applied,
/// as [triageAssignee] is for the item now.
String? draftedTriageAssignee(TriageItem item, AnalysisDraft draft) =>
    _onlyAssignee(
      labeled:
          draft.addedLabels.contains(assignedForTriageLabel) ||
          item.labels.contains(assignedForTriageLabel) &&
              !draft.removedLabels.contains(assignedForTriageLabel),
      assignees: [
        for (final a in item.assignees)
          if (!draft.removedAssignees.contains(a)) a,
        for (final a in draft.newAssignees)
          if (!item.assignees.contains(a)) a,
      ],
    );

String? _onlyAssignee({
  required bool labeled,
  required List<String> assignees,
}) => labeled && assignees.length == 1 ? assignees.single : null;

/// The reply that says that [item] is assigned to [login] for triage.
String triageAssignmentReply(TriageItem item, String login) =>
    'Assigning this ${item.isPullRequest ? 'PR' : 'issue'} to `$login` to '
    'finish the triage.';

/// Changes [draft] so that applying it assigns [item] for triage to [login]
/// alone:
///
/// 1. The item gets [assignedForTriageLabel] and loses
///    [needsTeamInputLabel], as `docs/contributing/triage/triage.md` says.
/// 2. [login] is its only assignee.
/// 3. The reply names [login]: it stays as it is if it does already, names
///    [login] in place of the person the draft assigned for triage before,
///    or else becomes [triageAssignmentReply], which replaces what it said.
///    An item that is assigned to [login] for triage already gets no such
///    reply.
///
/// A draft that assigns the item for triage to [login] already stays as it
/// is.
void assignForTriage(TriageItem item, AnalysisDraft draft, String login) {
  final String? was = draftedTriageAssignee(item, draft);
  if (login == was) return;
  final bool labeled = item.labels.contains(assignedForTriageLabel);
  draft
    ..addedLabels = labeled
        ? _without(draft.addedLabels, needsTeamInputLabel)
        : _with(
            _without(draft.addedLabels, needsTeamInputLabel),
            assignedForTriageLabel,
          )
    ..removedLabels = item.needsTeamInput
        ? _with(
            _without(draft.removedLabels, assignedForTriageLabel),
            needsTeamInputLabel,
          )
        : _without(draft.removedLabels, assignedForTriageLabel)
    ..newAssignees = [if (!item.assignees.contains(login)) login]
    ..removedAssignees = _without(item.assignees, login)
    ..reply.text = _replyNaming(item, draft.reply.text, was: was, login: login);
}

List<String> _with(List<String> names, String name) =>
    names.contains(name) ? names : [...names, name];

List<String> _without(List<String> names, String name) => [
  for (final n in names)
    if (n != name) n,
];

/// [reply] without the [triageAssignmentReply] of [item] to [login].
String _withoutAssignmentReply(TriageItem item, String reply, String login) =>
    reply.replaceAll(triageAssignmentReply(item, login), '').trim();

/// [reply], changed to name [login] as the person [item] is assigned to for
/// triage, in place of [was].
String _replyNaming(
  TriageItem item,
  String reply, {
  required String? was,
  required String login,
}) {
  if (login == triageAssignee(item)) {
    return was == null ? reply : _withoutAssignmentReply(item, reply, was);
  }
  if (_name(login).hasMatch(reply)) return reply;
  if (was != null && _name(was).hasMatch(reply)) {
    return reply.replaceAllMapped(_name(was), (m) => '${m[1]}$login');
  }
  return triageAssignmentReply(item, login);
}

/// Matches [login] as a whole GitHub login, with the character before it,
/// if any, as the first group.
RegExp _name(String login) => RegExp(
  '(^|[^A-Za-z0-9-])${RegExp.escape(login)}(?![A-Za-z0-9-])',
  caseSensitive: false,
);
