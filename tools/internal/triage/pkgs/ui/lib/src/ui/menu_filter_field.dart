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

/// A dropdown has a [MenuFilterField] when it has more choices than this.
const int menuFilterThreshold = 7;

/// The search field at the top of a dropdown, whose text, in [controller],
/// filters the dropdown's choices.
///
/// A choice under the mouse would take the cursor from the field, so the
/// choices below it should not request the focus on hover.
class MenuFilterField extends StatelessWidget {
  const MenuFilterField({super.key, required this.controller});

  final TextEditingController controller;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(8, 4, 8, 8),
    child: SizedBox(
      width: 280,
      child: TextField(
        controller: controller,
        autofocus: true,
        decoration: const InputDecoration(
          hintText: 'Filter',
          prefixIcon: Icon(Icons.search, size: 20),
          isDense: true,
          border: OutlineInputBorder(),
        ),
      ),
    ),
  );
}

/// The [choices] that contain the text of [filter], whatever the case, or
/// all of them if they are too few for a [MenuFilterField].
List<String> filteredChoices(
  List<String> choices,
  TextEditingController filter,
) {
  if (choices.length <= menuFilterThreshold) return choices;
  final String query = filter.text.trim().toLowerCase();
  return [
    for (final c in choices)
      if (c.toLowerCase().contains(query)) c,
  ];
}
