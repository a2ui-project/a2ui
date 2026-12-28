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

import 'package:material_ui/material_ui.dart';

import '../model/triage_controller.dart';
import '../model/triage_item.dart';
import 'menu_filter_field.dart';
import 'triage_scope.dart';

/// **Assign all for triage**, or **Assign for triage** for one item: a
/// button that opens a dropdown of the people who can be assigned to every
/// one of [items].
///
/// Choosing a person changes the analysis of each item to assign it for
/// triage to that person alone, with
/// [TriageController.assignAllForTriage]. The button is disabled while one
/// of the items applies, and when nobody can be assigned to all of them.
class AssignForTriageButton extends StatefulWidget {
  const AssignForTriageButton({super.key, required this.items});

  /// The items in the details' columns.
  final List<TriageItem> items;

  @override
  State<AssignForTriageButton> createState() => _AssignForTriageButtonState();
}

class _AssignForTriageButtonState extends State<AssignForTriageButton> {
  final MenuController _menu = MenuController();

  /// The text in the dropdown's search field.
  final TextEditingController _search = TextEditingController();

  @override
  void initState() {
    super.initState();
    _search.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final TriageController controller = TriageScope.of(context);
    final List<TriageItem> items = widget.items;
    final List<List<String>> assignable = [
      for (final i in items)
        controller.repositoryInfo(i.repository).assignableUsers,
    ];
    final List<String> people = [
      for (final login in assignable.first)
        if (assignable.every((logins) => logins.contains(login))) login,
    ];
    final bool searchable = people.length > menuFilterThreshold;
    final List<String> shown = filteredChoices(people, _search);
    final bool several = items.length > 1;
    final each = several ? 'each item in the columns' : 'the item';
    return MenuAnchor(
      controller: _menu,
      onClose: _search.clear,
      menuChildren: [
        if (searchable) MenuFilterField(controller: _search),
        if (shown.isEmpty)
          const Padding(
            padding: EdgeInsets.symmetric(horizontal: 16, vertical: 8),
            child: Text('Nothing matches'),
          ),
        for (final String login in shown)
          MenuItemButton(
            requestFocusOnHover: !searchable,
            onPressed: () => controller.assignAllForTriage(items, login),
            child: Text(login),
          ),
      ],
      builder: (context, _, _) => Tooltip(
        message:
            'Choose who finishes the triage. Apply then adds '
            'status: assigned-for-triage to $each, makes this person its '
            'only assignee, and posts a reply that names them',
        child: OutlinedButton(
          onPressed:
              people.isEmpty || items.any((i) => controller.isApplying(i.ref))
              ? null
              : () => _menu.isOpen ? _menu.close() : _menu.open(),
          child: Text(several ? 'Assign all for triage' : 'Assign for triage'),
        ),
      ),
    );
  }
}
