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

import '../model/applier.dart';
import 'links.dart';

/// The steps of an apply: an icon for how each went, its description, why
/// it failed, and the text it posted.
class StepList extends StatelessWidget {
  const StepList(this.steps, {super.key});

  final List<StepResult> steps;

  @override
  Widget build(BuildContext context) {
    final ColorScheme colors = Theme.of(context).colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 6,
      children: [
        for (final StepResult step in steps)
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 8,
            children: [
              switch (step.status) {
                StepStatus.done => Icon(
                  Icons.check,
                  size: 18,
                  color: colors.primary,
                  semanticLabel: 'Done',
                ),
                StepStatus.skipped => const Icon(
                  Icons.redo,
                  size: 18,
                  semanticLabel: 'Skipped',
                ),
                StepStatus.failed => Icon(
                  Icons.error_outline,
                  size: 18,
                  color: colors.error,
                  semanticLabel: 'Failed',
                ),
                StepStatus.notRun => const Icon(
                  Icons.remove,
                  size: 18,
                  semanticLabel: 'Not run',
                ),
              },
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  spacing: 4,
                  children: [
                    Text(
                      [
                        step.description,
                        if (step.status == StepStatus.notRun) '(not run)',
                      ].join(' '),
                    ),
                    if (step.error case final String error)
                      Text(error, style: TextStyle(color: colors.error)),
                    if (step.text case final String text) _Quote(text),
                  ],
                ),
              ),
            ],
          ),
      ],
    );
  }
}

/// A text that a step posted, set off from the steps.
class _Quote extends StatelessWidget {
  const _Quote(this.text);

  final String text;

  @override
  Widget build(BuildContext context) {
    final ColorScheme colors = Theme.of(context).colorScheme;
    return DecoratedBox(
      decoration: BoxDecoration(
        border: Border(
          left: BorderSide(color: colors.outlineVariant, width: 3),
        ),
      ),
      child: Padding(
        padding: const EdgeInsets.only(left: 12, top: 2, bottom: 2),
        child: LinkifiedText(text),
      ),
    );
  }
}
