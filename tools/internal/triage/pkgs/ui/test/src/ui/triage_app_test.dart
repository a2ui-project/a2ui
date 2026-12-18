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

import 'dart:async';
import 'dart:ui';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared/shared.dart';
import 'package:ui/src/model/github_item.dart';
import 'package:ui/src/model/item_context.dart';
import 'package:ui/src/model/report_prompt.dart';
import 'package:ui/src/model/triage_controller.dart';
import 'package:ui/src/model/triage_item.dart';
import 'package:ui/src/model/triage_session.dart';
import 'package:ui/src/ui/analysis_editor.dart';
import 'package:ui/src/ui/assign_for_triage_button.dart';
import 'package:ui/src/ui/chip_list_field.dart';
import 'package:ui/src/ui/item_details.dart';
import 'package:ui/src/ui/item_info.dart';
import 'package:ui/src/ui/item_list.dart';
import 'package:ui/src/ui/label_colors.dart';
import 'package:ui/src/ui/links.dart';
import 'package:ui/src/ui/multi_selection_view.dart';
import 'package:ui/src/ui/step_list.dart';
import 'package:ui/src/ui/triage_app.dart';

import '../../support/fake_github.dart';

void main() {
  late FakeGitHub github;
  late TriageController controller;
  late List<String> clipboard;

  setUp(() {
    github = FakeGitHub([
      itemNode(
        10,
        title: 'Flutter renderer crashes on an empty Row',
        createdAt: day(1),
        linked: [20],
        comments: [
          commentNode(
            analysisComment(
              'root = TriageAnalysis(tldr="""Case: a crash.\n'
              'Suggestion: set P1.""", summary="""A crash on an **empty** '
              'Row.""", reason="Priority is not set.", '
              'suggestion="""Set P1 and assign octocat.""", '
              'reply="""Thanks for the report.""", added_labels=["P1"], '
              'new_assignees=["octocat"], targeting_prs=[20, 21], '
              'related_items=[1234])',
            ),
            at: day(2),
          ),
        ],
      ),
      itemNode(11, title: 'Docs are unclear', createdAt: day(3)),
      itemNode(
        20,
        pr: true,
        title: 'Fix the Row crash',
        createdAt: day(2),
        linked: [10],
      ),
    ]);
    controller = TriageController(connect: () async => github.service());
    clipboard = [];
  });

  /// Starts the app, and selects item 10 unless [selectFirst] is false.
  Future<void> pumpApp(WidgetTester tester, {bool selectFirst = true}) async {
    tester.view
      ..physicalSize = const Size(1600, 1400)
      ..devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (MethodCall call) async {
        if (call.method == 'Clipboard.setData') {
          clipboard.add(
            (call.arguments as Map<Object?, Object?>)['text']! as String,
          );
        }
        return null;
      },
    );
    await tester.runAsync(controller.start);
    if (selectFirst) controller.select(a2ui(10));
    await tester.pumpWidget(TriageApp(controller: controller));
    await tester.pumpAndSettle();
  }

  /// Runs [action], which talks to the fake GitHub, and waits for the UI.
  Future<void> settle(
    WidgetTester tester,
    Future<void> Function() action,
  ) async {
    await tester.runAsync(action);
    await tester.pumpAndSettle();
  }

  /// Expands [group], a group or a subgroup. When several headers read the
  /// same, expands the last one.
  Future<void> expand(WidgetTester tester, String group) async {
    await tester.tap(find.text(group).last);
    await tester.pumpAndSettle();
  }

  /// The selected priority of the first item card.
  Set<String> priorityOf(WidgetTester tester) => tester
      .widget<SegmentedButton<String>>(
        find
            .ancestor(
              of: find.text('P0').first,
              matching: find.byWidgetPredicate(
                (w) => w is SegmentedButton<String>,
              ),
            )
            .first,
      )
      .selected;

  Finder inList(String text) =>
      find.descendant(of: find.byType(ListTile), matching: find.text(text));

  /// Whether the tile with [text] in the list has the border of a selected
  /// item. Every tile has a border of the same width, transparent unless
  /// the item is selected.
  bool hasSelectionBorder(WidgetTester tester, String text) {
    final ListTile tile = tester.widget(
      find.ancestor(of: inList(text), matching: find.byType(ListTile)),
    );
    final BorderSide side = (tile.shape! as RoundedRectangleBorder).side;
    return side.style != BorderStyle.none && side.color.a > 0;
  }

  /// The header of the column of the item with [name], such as "#20",
  /// whether it is the selected item or a linked one, such as
  /// "Linked PR · #20".
  Finder header(String name) => find.byWidgetPredicate(
    (w) => w is Text && (w.data == name || (w.data ?? '').endsWith(' · $name')),
  );

  /// What the column of the item with [number] says about it.
  Finder infoOf(int number) =>
      find.byWidgetPredicate((w) => w is ItemInfo && w.item.number == number);

  /// The editor of the item with [number], in the item's column.
  Finder editorOf(int number) => find.byWidgetPredicate(
    (w) => w is AnalysisEditor && w.item.number == number,
  );

  /// [finder] in the editor of the item with [number].
  Finder inEditor(int number, Finder finder) =>
      find.descendant(of: editorOf(number), matching: finder);

  Future<void> tapVisible(WidgetTester tester, Finder finder) async {
    await tester.ensureVisible(finder);
    await tester.pumpAndSettle();
    await tester.tap(finder);
    await tester.pumpAndSettle();
  }

  testWidgets('shows the queue, and the analysis of the first item', (
    tester,
  ) async {
    await pumpApp(tester);

    expect(find.text('3/3'), findsOneWidget);
    expect(find.text('Needs team input (0/0)'), findsOneWidget);
    // The groups start collapsed.
    expect(find.byType(ListTile), findsNothing);

    await expand(tester, 'Needs triage (3/3)');
    // So do the subgroups, which only show the kinds the group has.
    expect(find.byType(ListTile), findsNothing);
    expect(find.text('PRs without issues (0/0)'), findsNothing);
    await expand(tester, 'Issues with open PRs (1/1)');
    await expand(tester, 'Issues without open PRs (1/1)');
    await expand(tester, 'PRs with issues (1/1)');
    expect(find.byTooltip('Issue with open PRs'), findsOneWidget);
    expect(find.byTooltip('Issue without open PRs'), findsOneWidget);
    expect(find.byTooltip('PR with issues'), findsOneWidget);
    expect(inList('analysis'), findsNothing);
    expect(inList('no analysis'), findsNWidgets(2));
    expect(inList('PR #20'), findsOneWidget);
    expect(inList('issue #10'), findsOneWidget);

    // The analysis, rendered by the TriageAnalysis component.
    // The TL;DR keeps its line break, as GitHub shows it.
    expect(find.text('TL;DR'), findsOneWidget);
    expect(find.text('Case: a crash.\nSuggestion: set P1.'), findsOneWidget);
    // The summary is rendered as Markdown: "empty" is bold.
    expect(find.text('A crash on an empty Row.'), findsOneWidget);
    final bold = <String>[];
    tester
        .widget<RichText>(
          find.descendant(
            of: find.text('A crash on an empty Row.'),
            matching: find.byType(RichText),
          ),
        )
        .text
        .visitChildren((InlineSpan span) {
          if (span is TextSpan && span.style?.fontWeight == FontWeight.bold) {
            bold.add(span.text ?? '');
          }
          return true;
        });
    expect(bold, ['empty']);
    expect(find.text('Why flagged for triage'), findsOneWidget);
    expect(find.text('Priority is not set.'), findsOneWidget);
    expect(find.text('Set P1 and assign octocat.'), findsOneWidget);
    expect(find.text('Outdated'), findsNothing);
    expect(
      find.widgetWithText(TextField, 'Thanks for the report.'),
      findsOneWidget,
    );
    // The priority is a segmented button, not a label chip.
    expect(priorityOf(tester), {'P1'});
    expect(find.widgetWithText(InputChip, 'P1'), findsNothing);
    expect(find.widgetWithText(InputChip, 'octocat'), findsOneWidget);
    // Item 10 has only `status: needs-triage`, which apply removes whatever
    // the triager does, so it is struck through and cannot be kept.
    expect(
      inEditor(10, find.byTooltip('Apply removes $needsTriageLabel')),
      findsOneWidget,
    );
    expect(find.byTooltip('Keep $needsTriageLabel'), findsNothing);
    // The assignee to add is marked as added.
    expect(find.byTooltip('Apply adds octocat'), findsOneWidget);
    expect(find.widgetWithText(ActionChip, '#1234'), findsOneWidget);
    // PR #20 is linked to close the issue, so it has only the GitHub link.
    expect(
      find.widgetWithText(ActionChip, 'Targeted by PR #21'),
      findsOneWidget,
    );
    expect(find.widgetWithText(ActionChip, 'Targeted by PR #20'), findsNothing);
    expect(find.widgetWithText(ActionChip, 'Fixed by PR #20'), findsOneWidget);

    // The item's age and author, on rows of their own.
    expect(find.textContaining(RegExp(r'^Age: \d+ days\.$')), findsWidgets);
    expect(find.text('Author: author10.'), findsOneWidget);
    // The texts can be selected: the list and the details each have a
    // selection area of their own, and no selection area is inside another,
    // which would take the focus, and so Cmd+C, from the inner one.
    for (final text in ['#10 Flutter renderer', 'Author: author10.']) {
      expect(
        find.ancestor(
          of: find.textContaining(text).first,
          matching: find.byType(SelectionArea),
        ),
        findsOneWidget,
      );
    }
    expect(
      find.descendant(
        of: find.byType(SelectionArea),
        matching: find.byType(SelectionArea),
      ),
      findsNothing,
    );
    // The label and assignee fields have no text box, only the dropdown.
    expect(
      find.descendant(
        of: find.byType(ChipListField),
        matching: find.byType(TextField),
      ),
      findsNothing,
    );

    // The linked PR needs triage too, so it has a column next to the
    // issue's, with what GitHub says about it above its editor.
    expect(header('#10'), findsOneWidget);
    expect(find.text('Linked PR · #20'), findsOneWidget);
    final Offset issue = tester.getTopLeft(infoOf(10));
    final Offset pr = tester.getTopLeft(infoOf(20));
    expect(
      find.descendant(
        of: infoOf(20),
        matching: find.text('PR #20: Fix the Row crash'),
      ),
      findsOneWidget,
    );
    expect(pr.dy, issue.dy);
    expect(pr.dx, greaterThan(issue.dx));
    final Offset prEditor = tester.getTopLeft(editorOf(20));
    expect(prEditor.dy, greaterThan(pr.dy));
    expect(prEditor.dx, pr.dx);
    expect(prEditor.dy, tester.getTopLeft(editorOf(10)).dy);

    // Below the columns, the buttons that act on all the items, side by
    // side in the center of the details.
    final Rect assign = tester.getRect(
      find.widgetWithText(OutlinedButton, 'Assign all for triage'),
    );
    final Rect apply = tester.getRect(
      find.widgetWithText(FilledButton, 'Apply to 2 items'),
    );
    final Rect details = tester.getRect(find.byType(ItemDetails));
    expect(assign.top, greaterThan(tester.getBottomLeft(editorOf(20)).dy));
    expect(assign.center.dy, moreOrLessEquals(apply.center.dy));
    expect(assign.right, lessThan(apply.left));
    expect(
      (assign.left + apply.right) / 2,
      moreOrLessEquals(details.center.dx),
    );
    // What Apply will change is under the buttons, from the left edge.
    final Rect summary = tester.getRect(find.textContaining('#10: reply'));
    expect(summary.top, greaterThan(apply.bottom));
    expect(summary.left, details.left + 24);
    expect(find.byType(Tab), findsNothing);
  });

  testWidgets('lists the approved PRs of a group in a subgroup of their '
      'own', (tester) async {
    github.items[20]!['reviewDecision'] = 'APPROVED';
    await pumpApp(tester, selectFirst: false);

    await expand(tester, 'Needs triage (3/3)');
    expect(find.text('PRs with issues (1/1)'), findsNothing);
    await expand(tester, 'Approved PRs (1/1)');

    expect(inList('author20, #20 Fix the Row crash'), findsOneWidget);
    expect(find.byTooltip('Approved PR'), findsOneWidget);
  });

  testWidgets('does not flag "$needsTeamInputLabel" in its own group', (
    tester,
  ) async {
    github.items[11]!['labels'] = {
      'nodes': [
        {'name': needsTriageLabel},
        {'name': needsTeamInputLabel},
      ],
    };
    await pumpApp(tester, selectFirst: false);
    await expand(tester, 'Needs team input (1/1)');
    await expand(tester, 'Issues without open PRs (1/1)');

    expect(inList('author11, #11 Docs are unclear'), findsOneWidget);
    expect(inList('needs team input'), findsNothing);
  });

  testWidgets('applies the edited analysis and moves to the next item', (
    tester,
  ) async {
    await pumpApp(tester);

    // P2 instead of the suggested P1.
    await tester.tap(find.text('P2').first);
    await tester.pumpAndSettle();
    expect(priorityOf(tester), {'P2'});
    await tester.tap(find.byTooltip('Choose the milestone').first);
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(MenuItemButton, 'November launch'));
    await tester.tapAt(Offset.zero);
    await tester.pumpAndSettle();

    await tester.tap(
      find.widgetWithText(FilledButton, 'Apply to 2 items').first,
    );
    await tester.pump();
    for (var i = 0; i < 100 && controller.isApplying(a2ui(10)); i++) {
      await tester.pump(const Duration(milliseconds: 10));
    }
    await tester.pumpAndSettle();

    expect(github.calls, [
      'POST issues/10/comments '
          '{"body":"**From triage:**\\n\\nThanks for the report."}',
      'DELETE issues/10/labels/status%3A%20needs-triage',
      'POST issues/10/labels {"labels":["P2"]}',
      'POST issues/10/assignees {"assignees":["octocat"]}',
      'PATCH issues/10 {"milestone":10}',
      'DELETE issues/20/labels/status%3A%20needs-triage',
    ]);
    // Apply handles both tabs, the issue and its PR #20.
    expect(find.text('1/3'), findsOneWidget);
    // The list shows the next item, #11, which is in another subgroup.
    await expand(tester, 'Issues with open PRs (0/1)');
    expect(find.byIcon(Icons.check_circle), findsOneWidget);
    expect(find.text('Issue #11: Docs are unclear'), findsOneWidget);
  });

  testWidgets('shows a spinner on the item in the list while it applies', (
    tester,
  ) async {
    await pumpApp(tester);
    await expand(tester, 'Needs triage (3/3)');
    await expand(tester, 'Issues with open PRs (1/1)');
    final Finder spinner = find.descendant(
      of: find.widgetWithText(
        ListTile,
        'author10, #10 Flutter renderer crashes on an empty Row',
      ),
      matching: find.byType(CircularProgressIndicator),
    );
    expect(spinner, findsNothing);

    final Finder apply = find
        .widgetWithText(FilledButton, 'Apply to 2 items')
        .first;
    await tester.ensureVisible(apply);
    await tester.pumpAndSettle();
    final Completer<void> hold = github.hold = Completer<void>();
    await tester.tap(apply);
    await tester.pump();
    expect(spinner, findsOneWidget);
    // The next item is selected while the apply runs.
    expect(controller.selected!.number, 11);
    expect(find.text('Issue #11: Docs are unclear'), findsOneWidget);
    // A refresh now would take the apply's changes for someone else's.
    final Finder refresh = find.ancestor(
      of: find.descendant(
        of: find.byType(AppBar),
        matching: find.text('Refresh'),
      ),
      matching: find.byWidgetPredicate((w) => w is ButtonStyleButton),
    );
    expect(tester.widget<ButtonStyleButton>(refresh).onPressed, isNull);

    hold.complete();
    github.hold = null;
    for (var i = 0; i < 100 && controller.isApplying(a2ui(10)); i++) {
      await tester.pump(const Duration(milliseconds: 10));
    }
    await tester.pumpAndSettle();
    expect(spinner, findsNothing);
    expect(tester.widget<ButtonStyleButton>(refresh).onPressed, isNotNull);
    expect(find.byIcon(Icons.check_circle), findsOneWidget);
    expect(find.text('1/3'), findsOneWidget);
    expect(find.text('Needs triage (1/3)'), findsOneWidget);
    expect(find.text('Issues with open PRs (0/1)'), findsOneWidget);
  });

  testWidgets('removes labels from the dropdown, an assignee and the '
      'milestone with their chips, and clears the priority', (tester) async {
    github.items[10]!
      ..['labels'] = {
        'nodes': [
          {'name': needsTriageLabel},
          {'name': 'type: bug'},
          {'name': 'P2'},
        ],
      }
      ..['assignees'] = {
        'nodes': [
          {'login': 'hubot'},
        ],
      }
      ..['milestone'] = {'title': 'November launch'};
    await pumpApp(tester);

    // The priority and `status: needs-triage` are not among the labels to
    // choose; apply removes `status: needs-triage` anyway.
    await tester.tap(find.byTooltip('Choose labels').first);
    await tester.pumpAndSettle();
    expect(find.widgetWithText(MenuItemButton, 'type: bug'), findsOneWidget);
    expect(find.widgetWithText(MenuItemButton, 'P2'), findsNothing);
    expect(find.widgetWithText(MenuItemButton, needsTriageLabel), findsNothing);
    await tester.tap(find.widgetWithText(MenuItemButton, 'type: bug'));
    await tester.tapAt(Offset.zero);
    await tester.pumpAndSettle();
    expect(find.byTooltip('Keep type: bug'), findsOneWidget);
    expect(find.byTooltip('Keep $needsTriageLabel'), findsNothing);
    for (final name in ['hubot', 'November launch']) {
      await tester.ensureVisible(find.byTooltip('Remove $name'));
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('Remove $name'));
      await tester.pumpAndSettle();
    }
    // The suggestion sets P1; clicking it again sets no priority, which
    // removes the item's P2.
    await tester.ensureVisible(find.text('P1').first);
    await tester.pumpAndSettle();
    await tester.tap(find.text('P1').first);
    await tester.pumpAndSettle();
    expect(priorityOf(tester), isEmpty);

    final Finder apply = find
        .widgetWithText(FilledButton, 'Apply to 2 items')
        .first;
    await tester.ensureVisible(apply);
    await tester.pumpAndSettle();
    await tester.tap(apply);
    await tester.pump();
    for (var i = 0; i < 100 && controller.isApplying(a2ui(10)); i++) {
      await tester.pump(const Duration(milliseconds: 10));
    }
    await tester.pumpAndSettle();

    expect(github.calls, [
      'POST issues/10/comments '
          '{"body":"**From triage:**\\n\\nThanks for the report."}',
      'DELETE issues/10/labels/status%3A%20needs-triage',
      'DELETE issues/10/labels/type%3A%20bug',
      'DELETE issues/10/labels/P2',
      'DELETE issues/10/assignees {"assignees":["hubot"]}',
      'POST issues/10/assignees {"assignees":["octocat"]}',
      'PATCH issues/10 {"milestone":null}',
      'DELETE issues/20/labels/status%3A%20needs-triage',
    ]);
  });

  testWidgets('shows labels in their GitHub colors', (tester) async {
    github.items[10]!['labels'] = {
      'nodes': [
        {'name': needsTriageLabel},
        {'name': 'type: bug'},
      ],
    };
    github.labelColors['area: docs'] = '1d76db';
    await pumpApp(tester);

    // The dropdown shows a dot of the label's color.
    await tester.tap(find.byTooltip('Choose labels').first);
    await tester.pumpAndSettle();
    // The predicate runs on every box in the app, and not all of them have a
    // BoxDecoration: on macOS, the page transition draws its shadow with a
    // decoration of its own.
    expect(
      find.descendant(
        of: find.widgetWithText(MenuItemButton, 'area: docs'),
        matching: find.byWidgetPredicate(
          (w) => switch (w) {
            DecoratedBox(decoration: BoxDecoration(:final Color? color)) =>
              color == const Color(0xFF1D76DB),
            _ => false,
          },
        ),
      ),
      findsOneWidget,
    );
    await tester.tap(find.widgetWithText(MenuItemButton, 'area: docs'));
    await tester.tapAt(Offset.zero);
    await tester.pumpAndSettle();

    // The label is dark, so its name on the chip is white.
    final InputChip docs = tester.widget(
      find.widgetWithText(InputChip, 'area: docs'),
    );
    expect(docs.backgroundColor, const Color(0xFF1D76DB));
    expect(docs.labelStyle!.color, Colors.white);

    // On the item card, a light label has black text, and a label without a
    // color has the theme's colors.
    final DecoratedBox bug = tester.widget(
      find
          .ancestor(
            of: find.text('type: bug'),
            matching: find.byType(DecoratedBox),
          )
          .first,
    );
    expect((bug.decoration as BoxDecoration).color, const Color(0xFFFBCA04));
    expect(
      tester.widget<Text>(find.text('type: bug').first).style!.color,
      Colors.black,
    );
    // In the labels of the item, and not in the labels to remove.
    expect(
      find.descendant(
        of: infoOf(10),
        matching: find.widgetWithText(LabelPill, needsTriageLabel),
      ),
      findsOneWidget,
    );
  });

  testWidgets('picks labels from the dropdown', (tester) async {
    await pumpApp(tester);

    List<String> choices() => [
      for (final Text text in tester.widgetList(
        find.descendant(
          of: find.byType(MenuItemButton),
          matching: find.byType(Text),
        ),
      ))
        text.data!,
    ];
    await tester.tap(find.byTooltip('Choose labels').first);
    await tester.pumpAndSettle();
    // The priorities have a field of their own, and
    // `status: needs-team-input` comes first.
    expect(choices(), [needsTeamInputLabel, 'area: docs', 'type: bug']);
    await tester.tap(find.widgetWithText(MenuItemButton, 'type: bug'));
    await tester.pumpAndSettle();

    // The dropdown stays open, shows what is checked, and keeps the
    // choices in their places.
    expect(
      find.descendant(
        of: find.widgetWithText(MenuItemButton, 'type: bug'),
        matching: find.byIcon(Icons.check_box),
      ),
      findsOneWidget,
    );
    expect(find.widgetWithText(InputChip, 'type: bug'), findsOneWidget);
    expect(choices(), [needsTeamInputLabel, 'area: docs', 'type: bug']);

    // Opened again, the dropdown lists the checked label first.
    await tester.tapAt(Offset.zero);
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Choose labels').first);
    await tester.pumpAndSettle();
    expect(choices(), ['type: bug', needsTeamInputLabel, 'area: docs']);
  });

  testWidgets('filters a dropdown with more than 7 choices', (tester) async {
    github.labels.addAll([
      'area: lit',
      'area: angular',
      'area: react',
      'area: swift',
      'area: vue',
    ]);
    await pumpApp(tester);
    Finder filter() => find.widgetWithText(TextField, 'Filter');

    // There are two milestones, so there is nothing to filter.
    await tester.tap(find.byTooltip('Choose the milestone').first);
    await tester.pumpAndSettle();
    expect(filter(), findsNothing);
    await tester.tapAt(Offset.zero);
    await tester.pumpAndSettle();

    // Another field has the cursor when the triager opens the dropdown.
    await tester.tap(find.widgetWithText(TextField, 'Reply').first);
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Choose labels').first);
    await tester.pumpAndSettle();
    expect(filter(), findsOneWidget);
    // The cursor is in the search field, so the triager can type right away.
    final EditableText search = tester.widget(
      find.descendant(of: filter(), matching: find.byType(EditableText)),
    );
    expect(search.focusNode.hasFocus, isTrue);
    // It keeps the cursor when the mouse moves over the choices.
    final TestGesture mouse = await tester.createGesture(
      kind: PointerDeviceKind.mouse,
    );
    addTearDown(mouse.removePointer);
    await mouse.addPointer(location: Offset.zero);
    await mouse.moveTo(
      tester.getCenter(find.widgetWithText(MenuItemButton, 'type: bug')),
    );
    await tester.pumpAndSettle();
    expect(search.focusNode.hasFocus, isTrue);
    await tester.enterText(filter(), 'AREA');
    await tester.pumpAndSettle();
    expect(find.byType(MenuItemButton), findsNWidgets(6));

    await tester.tap(find.widgetWithText(MenuItemButton, 'area: lit'));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(InputChip, 'area: lit'), findsOneWidget);

    await tester.enterText(filter(), 'nothing like this');
    await tester.pumpAndSettle();
    expect(find.text('Nothing matches'), findsOneWidget);

    // Closing the dropdown clears the filter.
    await tester.tapAt(Offset.zero);
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Choose labels').first);
    await tester.pumpAndSettle();
    expect(find.byType(MenuItemButton), findsNWidgets(8));
  }, variant: TargetPlatformVariant.desktop());

  testWidgets('applying suggestions that add "$needsTeamInputLabel" lists '
      'the items under Needs team input too', (tester) async {
    await pumpApp(tester, selectFirst: false);
    controller
      ..draftFor(
        controller.item(a2ui(10))!,
        const TriageAnalysis(
          addedLabels: [needsTeamInputLabel],
          reply: 'Is this a P0?',
        ),
      )
      ..draftFor(
        controller.item(a2ui(20))!,
        const TriageAnalysis(addedLabels: [needsTeamInputLabel]),
      )
      ..select(a2ui(10));
    await tester.pumpAndSettle();

    await tester.tap(find.widgetWithText(FilledButton, 'Apply to 2 items'));
    await tester.pump();
    for (
      var i = 0;
      i < 100 &&
          (controller.isApplying(a2ui(10)) || controller.isApplying(a2ui(20)));
      i++
    ) {
      await tester.pump(const Duration(milliseconds: 10));
    }
    await tester.pumpAndSettle();

    expect(
      github.calls,
      containsAll([
        'POST issues/10/labels {"labels":["status: needs-team-input"]}',
        'POST issues/10/comments '
            '{"body":"**Requires team input. Note for the discussion:**'
            '\\n\\nIs this a P0?"}',
        'POST issues/20/labels {"labels":["status: needs-team-input"]}',
      ]),
    );
    // The items stay in their group, and are also under Needs team input,
    // marked as sent to the team in both.
    expect(find.text('Needs triage (1/3)'), findsOneWidget);
    expect(find.text('Issue #11: Docs are unclear'), findsOneWidget);
    await expand(tester, 'Needs team input (0/2)');
    await expand(tester, 'Issues with open PRs (0/1)');
    expect(find.byIcon(Icons.groups), findsOneWidget);
    await tester.tap(find.text('Issues with open PRs (0/1)').first);
    await tester.pumpAndSettle();
    final Finder sent = inList(
      'author10, #10 Flutter renderer crashes on an empty Row',
    );
    expect(sent, findsNWidgets(2));
    expect(find.byIcon(Icons.groups), findsNWidgets(2));

    // The reply, posted under the heading for the team, shows as the
    // comment for the team.
    await tester.tap(sent.last);
    await tester.pumpAndSettle();
    expect(sent, findsNWidgets(2));
    expect(controller.selectedGroup, ItemGroup.teamInput);
    expect(find.text('From @octocat for team discussion'), findsOneWidget);
    // As the note for the team, and as the comment it is.
    expect(
      find.descendant(
        of: find.byType(ItemInfo),
        matching: find.text('Is this a P0?'),
      ),
      findsNWidgets(2),
    );
  });

  testWidgets('marks edited items, reverts them, and applies all the items '
      'together', (tester) async {
    await pumpApp(tester);
    TextButton revert(int number) => tester.widget(
      inEditor(number, find.widgetWithText(TextButton, 'Revert')),
    );
    final Finder edited = find.byTooltip('Edited');
    expect(edited, findsNothing);
    expect(revert(10).onPressed, isNull);
    expect(revert(20).onPressed, isNull);

    Future<void> addBugLabelToThePr() async {
      await tapVisible(tester, inEditor(20, find.byTooltip('Choose labels')));
      await tester.tap(find.widgetWithText(MenuItemButton, 'type: bug'));
      await tester.tapAt(Offset.zero);
      await tester.pumpAndSettle();
    }

    await addBugLabelToThePr();
    // The dot is in the header of the PR's column.
    expect(edited, findsOneWidget);
    expect(
      tester.getCenter(edited).dx,
      greaterThan(tester.getCenter(header('#20')).dx),
    );
    expect(find.widgetWithText(InputChip, 'type: bug'), findsOneWidget);

    // Each editor has its own Revert, for its own analysis.
    expect(revert(10).onPressed, isNull);
    await tapVisible(
      tester,
      inEditor(20, find.widgetWithText(TextButton, 'Revert')),
    );
    expect(edited, findsNothing);
    expect(find.widgetWithText(InputChip, 'type: bug'), findsNothing);

    await addBugLabelToThePr();
    await tester.tap(find.widgetWithText(FilledButton, 'Apply to 2 items'));
    await tester.pump();
    for (
      var i = 0;
      i < 100 &&
          (controller.isApplying(a2ui(10)) || controller.isApplying(a2ui(20)));
      i++
    ) {
      await tester.pump(const Duration(milliseconds: 10));
    }
    await tester.pumpAndSettle();

    // The issue's analysis and the PR's edits, in one click.
    expect(github.calls, [
      'POST issues/10/comments '
          '{"body":"**From triage:**\\n\\nThanks for the report."}',
      'DELETE issues/10/labels/status%3A%20needs-triage',
      'POST issues/10/labels {"labels":["P1"]}',
      'POST issues/10/assignees {"assignees":["octocat"]}',
      'DELETE issues/20/labels/status%3A%20needs-triage',
      'POST issues/20/labels {"labels":["type: bug"]}',
    ]);
    expect(controller.selected!.number, 11);
  });

  testWidgets('Assign all for triage, next to Apply, assigns every item to '
      'the chosen person, alone, with the label and a reply', (tester) async {
    github.change(20, (item) {
      item['assignees'] = {
        'nodes': [
          {'login': 'stranger'},
        ],
      };
    });
    await pumpApp(tester);

    await tester.tap(find.text('Assign all for triage'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(MenuItemButton, 'hubot'));
    await tester.pumpAndSettle();

    // Choosing the person closes the dropdown, and each editor shows the
    // person as the only assignee, and in the reply.
    expect(find.byType(MenuItemButton), findsNothing);
    expect(inEditor(10, find.byTooltip('Apply adds hubot')), findsOneWidget);
    expect(inEditor(20, find.byTooltip('Apply adds hubot')), findsOneWidget);
    expect(find.byTooltip('Apply adds octocat'), findsNothing);
    expect(inEditor(20, find.byTooltip('Keep stranger')), findsOneWidget);
    expect(
      inEditor(
        20,
        find.widgetWithText(
          TextField,
          'Assigning this PR to `hubot` to finish the triage.',
        ),
      ),
      findsOneWidget,
    );

    await tester.tap(find.widgetWithText(FilledButton, 'Apply to 2 items'));
    await tester.pump();
    for (var i = 0; i < 100 && controller.isApplyingAny; i++) {
      await tester.pump(const Duration(milliseconds: 10));
    }
    await tester.pumpAndSettle();

    expect(github.calls, [
      'POST issues/10/comments {"body":"**From triage:**\\n\\nAssigning this '
          'issue to `hubot` to finish the triage."}',
      'DELETE issues/10/labels/status%3A%20needs-triage',
      'POST issues/10/labels {"labels":["P1","status: assigned-for-triage"]}',
      'POST issues/10/assignees {"assignees":["hubot"]}',
      'POST issues/20/comments {"body":"**From triage:**\\n\\nAssigning this '
          'PR to `hubot` to finish the triage."}',
      'DELETE issues/20/labels/status%3A%20needs-triage',
      'POST issues/20/labels {"labels":["status: assigned-for-triage"]}',
      'DELETE issues/20/assignees {"assignees":["stranger"]}',
      'POST issues/20/assignees {"assignees":["hubot"]}',
      'POST pulls/20/requested_reviewers {"reviewers":["hubot"]}',
    ]);
  });

  testWidgets('a PR has no priority control, and its priority labels are '
      'among its labels', (tester) async {
    await pumpApp(tester);

    expect(inEditor(10, find.text('Priority')), findsOneWidget);
    expect(inEditor(20, find.text('Priority')), findsNothing);
    expect(inEditor(20, find.byType(SegmentedButton<String>)), findsOneWidget);

    await tapVisible(tester, inEditor(20, find.byTooltip('Choose labels')));
    await tester.tap(find.widgetWithText(MenuItemButton, 'P1'));
    await tester.tapAt(Offset.zero);
    await tester.pumpAndSettle();
    expect(inEditor(20, find.widgetWithText(InputChip, 'P1')), findsOneWidget);
    expect(controller.draftFor(controller.item(a2ui(20))!).addedLabels, ['P1']);
  });

  testWidgets('one item has Assign for triage instead', (tester) async {
    await pumpApp(tester, selectFirst: false);
    await expand(tester, 'Needs triage (3/3)');
    await expand(tester, 'Issues without open PRs (1/1)');
    await tester.tap(inList('author11, #11 Docs are unclear'));
    await tester.pumpAndSettle();

    expect(find.text('Assign all for triage'), findsNothing);
    await tester.tap(find.text('Assign for triage'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(MenuItemButton, 'hubot'));
    await tester.pumpAndSettle();
    expect(controller.draftFor(controller.selected!).newAssignees, ['hubot']);
  });

  testWidgets('shows the steps of a failed apply in the editor of the '
      'item', (tester) async {
    github.unassignable.add('octocat');
    await pumpApp(tester);

    await tester.tap(find.widgetWithText(FilledButton, 'Apply to 2 items'));
    await tester.pump();
    for (
      var i = 0;
      i < 100 &&
          (controller.isApplying(a2ui(10)) || controller.isApplying(a2ui(20)));
      i++
    ) {
      await tester.pump(const Duration(milliseconds: 10));
    }
    await tester.pumpAndSettle();

    // The next item is selected, which expands its group, and the list
    // marks the issue as failed.
    expect(controller.selected!.number, 11);
    await expand(tester, 'Issues with open PRs (1/1)');
    expect(
      find.byTooltip('Some changes failed. Select the item to see which.'),
      findsOneWidget,
    );

    // Back on the issue, its editor says what failed.
    await tester.tap(
      inList('author10, #10 Flutter renderer crashes on an empty Row'),
    );
    await tester.pumpAndSettle();
    Finder inSteps(Finder finder) =>
        find.descendant(of: find.byType(StepList), matching: finder);
    expect(find.textContaining('Some changes failed.'), findsOneWidget);
    expect(inSteps(find.text('Post the reply')), findsOneWidget);
    // The posted reply, in full.
    expect(
      inSteps(find.textContaining('Thanks for the report.')),
      findsOneWidget,
    );
    expect(inSteps(find.text('Add labels: P1')), findsOneWidget);
    expect(inSteps(find.text('Assign: octocat')), findsOneWidget);
    expect(inSteps(find.byIcon(Icons.error_outline)), findsOneWidget);

    // The PR's apply succeeded, so its editor shows no steps.
    expect(inEditor(10, find.byType(StepList)), findsOneWidget);
    expect(inEditor(20, find.byType(StepList)), findsNothing);
  });

  testWidgets('shows the type and state of related items', (tester) async {
    // The analysis names PR #1234 as related, and the issue is linked to
    // PR #20, which this test merges.
    github
      ..items[1234] = itemNode(1234, pr: true, state: 'CLOSED', labels: [])
      ..items[20]!['state'] = 'MERGED';
    await pumpApp(tester);

    Icon iconOf(String link) => tester.widget<Icon>(
      find.descendant(
        of: find.widgetWithText(ActionChip, link),
        matching: find.byType(Icon),
      ),
    );
    // Loads #1234, which is not in the queue.
    await settle(
      tester,
      () => Future<void>.delayed(const Duration(milliseconds: 10)),
    );

    expect(find.textContaining('(closed)'), findsNothing);
    expect(find.textContaining('(merged)'), findsNothing);
    expect(iconOf('#1234').icon, Icons.call_merge);
    expect(iconOf('#1234').color, Colors.red.shade700);
    expect(iconOf('#1234').semanticLabel, 'Closed PR');
    expect(iconOf('Fixed by PR #20').icon, Icons.call_merge);
    expect(iconOf('Fixed by PR #20').color, Colors.purple.shade700);
    expect(iconOf('Fixed by PR #20').semanticLabel, 'Merged PR');
  });

  testWidgets('shows open related issues in green', (tester) async {
    await pumpApp(tester, selectFirst: false);
    controller.select(a2ui(20));
    await tester.pumpAndSettle();

    final Icon icon = tester.widget<Icon>(
      find.descendant(
        of: find.widgetWithText(ActionChip, 'Fixes issue #10'),
        matching: find.byType(Icon),
      ),
    );
    expect(icon.icon, Icons.adjust);
    expect(icon.color, Colors.green.shade700);
    expect(icon.semanticLabel, 'Open issue');
  });

  testWidgets('shows the lines and the files that a PR changes, below its '
      'author', (tester) async {
    github
      ..items[20] = itemNode(
        20,
        pr: true,
        createdAt: day(2),
        additions: 25,
        deletions: 11,
        files: [
          'lib/row.dart',
          'test/row_test.dart',
          'CHANGELOG.md',
          'LICENSE',
        ],
      )
      ..items[21] = itemNode(21, pr: true, createdAt: day(2));
    await pumpApp(tester, selectFirst: false);

    controller.select(a2ui(20));
    await tester.pumpAndSettle();
    final List<double> tops = [
      for (final text in [
        'Author: author20.',
        'Lines: +25 / -11',
        'Files: 2 dart, 1 without extension, 1 md',
        'Labels:',
      ])
        tester.getTopLeft(find.text(text)).dy,
    ];
    // Each on a line of its own, in this order from the top.
    expect(tops, {...tops}.toList()..sort());

    // A PR that changes nothing.
    controller.select(a2ui(21));
    await tester.pumpAndSettle();
    expect(find.text('Lines: +0 / -0'), findsOneWidget);
    expect(find.text('Files: none'), findsOneWidget);

    // An issue has no lines or files.
    controller.select(a2ui(11));
    await tester.pumpAndSettle();
    expect(find.text('Author: author11.'), findsOneWidget);
    expect(find.textContaining('Lines:'), findsNothing);
    expect(find.textContaining('Files:'), findsNothing);
  });

  testWidgets('copies links with the button to their right', (tester) async {
    await pumpApp(tester);

    Finder copyNextTo(Finder link) => find.descendant(
      of: find.ancestor(of: link, matching: find.byType(Row)).first,
      matching: find.byTooltip('Copy link'),
    );

    await tapVisible(
      tester,
      copyNextTo(find.widgetWithText(ActionChip, 'Fixed by PR #20')),
    );
    expect(clipboard.last, 'https://github.com/a2ui-project/a2ui/pull/20');
    expect(
      find.text('Copied https://github.com/a2ui-project/a2ui/pull/20'),
      findsOneWidget,
    );

    await tapVisible(
      tester,
      copyNextTo(
        find.text('Issue #10: Flutter renderer crashes on an empty Row'),
      ),
    );
    expect(clipboard.last, 'https://github.com/a2ui-project/a2ui/issues/10');
  });

  testWidgets('starts with nothing selected, and a second click on an item '
      'deselects it', (tester) async {
    await pumpApp(tester, selectFirst: false);
    expect(controller.selected, isNull);
    expect(find.text('Select an item.'), findsOneWidget);

    await expand(tester, 'Needs triage (3/3)');
    await expand(tester, 'Issues without open PRs (1/1)');
    final Rect unselected = tester.getRect(
      inList('author11, #11 Docs are unclear'),
    );
    expect(
      hasSelectionBorder(tester, 'author11, #11 Docs are unclear'),
      isFalse,
    );
    await tester.tap(inList('author11, #11 Docs are unclear'));
    await tester.pumpAndSettle();
    expect(controller.selected!.number, 11);
    expect(find.text('Issue #11: Docs are unclear'), findsOneWidget);
    // The border of the selected item does not move its text.
    expect(
      hasSelectionBorder(tester, 'author11, #11 Docs are unclear'),
      isTrue,
    );
    expect(
      tester.getRect(inList('author11, #11 Docs are unclear')),
      unselected,
    );

    await tester.tap(inList('author11, #11 Docs are unclear'));
    await tester.pumpAndSettle();
    expect(controller.selected, isNull);
    expect(find.text('Select an item.'), findsOneWidget);
  });

  testWidgets('shows the analysis in a box of its own, apart from the '
      'description and comments', (tester) async {
    github = FakeGitHub([
      itemNode(
        12,
        body: 'The Row crashes when it is empty.',
        comments: [
          commentNode('Same here.', at: day(2), login: 'hubot'),
          commentNode(
            analysisComment(
              'root = TriageAnalysis(tldr="""Case: a crash.""", '
              'summary="""A crash.""", suggestion="""Set P1.""")',
            ),
            at: day(3),
          ),
        ],
      ),
    ]);
    controller = TriageController(connect: () async => github.service());
    await pumpApp(tester, selectFirst: false);
    controller.select(a2ui(12));
    await tester.pumpAndSettle();

    final Finder box = find.ancestor(
      of: find.text('Triage bot analysis'),
      matching: find.byType(DecoratedBox),
    );
    Finder inBox(String text) =>
        find.descendant(of: box.first, matching: find.text(text));
    expect(inBox('(agent-generated)'), findsOneWidget);
    expect(inBox('Current'), findsOneWidget);
    expect(inBox('Open the comment'), findsOneWidget);
    expect(inBox('TL;DR'), findsOneWidget);
    expect(inBox('Summary'), findsOneWidget);
    expect(inBox('Suggestion'), findsOneWidget);
    expect(inBox('Same here.'), findsNothing);

    // The analysis comment is not repeated as a comment.
    expect(find.text('Description and 1 comment'), findsOneWidget);
    expect(find.text('The Row crashes when it is empty.'), findsOneWidget);
    expect(find.text('Same here.'), findsOneWidget);
    expect(find.textContaining('@hubot, '), findsOneWidget);

    await tester.tap(find.text('Description and 1 comment'));
    await tester.pumpAndSettle();
    expect(find.text('The Row crashes when it is empty.'), findsNothing);
    expect(find.text('Same here.'), findsNothing);
  });

  testWidgets('Shift-click selects several items, shows their shared and '
      'individual changes, and applies them all', (tester) async {
    await pumpApp(tester, selectFirst: false);
    await expand(tester, 'Needs triage (3/3)');
    await expand(tester, 'Issues with open PRs (1/1)');
    await expand(tester, 'Issues without open PRs (1/1)');

    Future<void> shiftTap(String text) async {
      await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
      await tester.tap(inList(text));
      await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
      await tester.pumpAndSettle();
    }

    await tester.tap(
      inList('author10, #10 Flutter renderer crashes on an empty Row'),
    );
    await tester.pumpAndSettle();
    await shiftTap('author11, #11 Docs are unclear');

    expect([for (final i in controller.multiSelection) i.number], [10, 11]);
    // The items' analyses are not editable here.
    expect(find.byType(AssignForTriageButton), findsNothing);
    expect(find.text('2 items selected'), findsOneWidget);
    // Both tiles have the border of a selected item.
    expect(
      hasSelectionBorder(
        tester,
        'author10, #10 Flutter renderer crashes on an empty Row',
      ),
      isTrue,
    );
    expect(
      hasSelectionBorder(tester, 'author11, #11 Docs are unclear'),
      isTrue,
    );
    final Finder view = find.byType(MultiSelectionView);
    Finder inView(Finder finder) => find.descendant(of: view, matching: finder);
    // Not editable.
    expect(inView(find.byType(TextField)), findsNothing);
    expect(inView(find.byType(SegmentedButton<String>)), findsNothing);

    // Both drafts remove `status: needs-triage`.
    final Rect shared = tester.getRect(inView(find.text('Shared changes')));
    final Rect individual = tester.getRect(
      inView(find.text('Individual changes')),
    );
    final Rect needsTriage = tester.getRect(
      inView(find.text(needsTriageLabel)),
    );
    expect(needsTriage.top, inExclusiveRange(shared.top, individual.top));
    // Only #10 has the rest of the analysis.
    expect(inView(find.text('Thanks for the report.')), findsOneWidget);
    expect(inView(find.text('P1')), findsOneWidget);
    expect(inView(find.text('Assign: octocat')), findsOneWidget);
    // Both items are listed by number at the top, as links.
    for (final name in ['#10', '#11']) {
      expect(inView(find.widgetWithText(LinkText, name)), findsOneWidget);
    }
    // #11 has no other changes, so only #10 is listed under them.
    expect(
      inView(
        find.widgetWithText(
          LinkText,
          'author10, #10 Flutter renderer crashes on an empty Row',
        ),
      ),
      findsOneWidget,
    );
    expect(inView(find.textContaining('#11 Docs are unclear')), findsNothing);

    // Open all opens every selected item in the browser.
    final launched = <Object?>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('plugins.flutter.io/url_launcher'),
      (MethodCall call) async {
        launched.add((call.arguments as Map)['url']);
        return true;
      },
    );
    await tester.tap(inView(find.widgetWithText(OutlinedButton, 'Open all')));
    await tester.pumpAndSettle();
    expect(launched, [
      'https://github.com/a2ui-project/a2ui/issues/10',
      'https://github.com/a2ui-project/a2ui/issues/11',
    ]);

    await tester.tap(find.widgetWithText(FilledButton, 'Apply to 2 items'));
    await tester.pump();
    for (
      var i = 0;
      i < 100 &&
          (controller.isApplying(a2ui(10)) || controller.isApplying(a2ui(11)));
      i++
    ) {
      await tester.pump(const Duration(milliseconds: 10));
    }
    await tester.pumpAndSettle();

    expect(github.calls, [
      'POST issues/10/comments '
          '{"body":"**From triage:**\\n\\nThanks for the report."}',
      'DELETE issues/10/labels/status%3A%20needs-triage',
      'POST issues/10/labels {"labels":["P1"]}',
      'POST issues/10/assignees {"assignees":["octocat"]}',
      'DELETE issues/11/labels/status%3A%20needs-triage',
    ]);
    // The next item after #10, the first selected item in the list.
    expect(controller.multiSelection, isEmpty);
    expect(controller.selected!.number, 20);
    expect(find.byType(MultiSelectionView), findsNothing);

    // Shift-click takes an item out of the selection.
    await shiftTap('author11, #11 Docs are unclear');
    await shiftTap('author10, #10 Flutter renderer crashes on an empty Row');
    expect([for (final i in controller.multiSelection) i.number], [20, 11, 10]);
    await shiftTap('author11, #11 Docs are unclear');
    expect([for (final i in controller.multiSelection) i.number], [20, 10]);
    // A plain click selects one item.
    await tester.tap(
      inList('author10, #10 Flutter renderer crashes on an empty Row'),
    );
    await tester.pumpAndSettle();
    expect(controller.multiSelection, isEmpty);
    expect(controller.selected!.number, 10);
  });

  testWidgets('says when no selected item has individual changes', (
    tester,
  ) async {
    await pumpApp(tester, selectFirst: false);
    await expand(tester, 'Needs triage (3/3)');
    await expand(tester, 'Issues with open PRs (1/1)');
    await expand(tester, 'Issues without open PRs (1/1)');
    await tester.tap(
      inList('author10, #10 Flutter renderer crashes on an empty Row'),
    );
    await tester.pumpAndSettle();
    await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
    await tester.tap(inList('author11, #11 Docs are unclear'));
    await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
    await tester.pumpAndSettle();

    // Leave #10 with only the removal of `status: needs-triage`, as #11.
    controller.draftFor(controller.multiSelection.first)
      ..reply.text = ''
      ..addedLabels = []
      ..newAssignees = [];
    await tester.pumpAndSettle();

    final Finder view = find.byType(MultiSelectionView);
    Finder inView(Finder finder) => find.descendant(of: view, matching: finder);
    expect(
      inView(find.text('No items with individual changes.')),
      findsOneWidget,
    );
    expect(inView(find.textContaining('Flutter renderer')), findsNothing);
    expect(inView(find.textContaining('Docs are unclear')), findsNothing);
  });

  testWidgets('shows an item opened by URL in its group', (tester) async {
    await pumpApp(tester);
    expect(controller.selected!.number, 10);

    await settle(
      tester,
      () => controller.open(
        GitHubItem.tryParse('https://github.com/a2ui-project/a2ui/pull/20')!,
      ),
    );

    expect(controller.selected!.number, 20);
    expect(find.text('PR #20: Fix the Row crash'), findsOneWidget);
    final ListTile tile = tester.widget(
      find.ancestor(
        of: find.text('author20, #20 Fix the Row crash'),
        matching: find.byType(ListTile),
      ),
    );
    expect((tile.shape! as RoundedRectangleBorder).side.width, 2);
  });

  testWidgets('Locate in the list expands the groups of the selected item '
      'and shows it', (tester) async {
    await pumpApp(tester);
    expect(find.byType(ListTile), findsNothing);

    Future<void> locate() async {
      await tester.tap(find.byTooltip('Locate in the list'));
      await tester.pumpAndSettle();
    }

    await locate();
    final Finder tile = find.ancestor(
      of: find.text('author10, #10 Flutter renderer crashes on an empty Row'),
      matching: find.byType(ListTile),
    );
    expect(tile, findsOneWidget);
    expect(
      (tester.widget<ListTile>(tile).shape! as RoundedRectangleBorder)
          .side
          .width,
      2,
    );
    // Only the item's subgroup expands.
    expect(find.text('author11, #11 Docs are unclear'), findsNothing);

    // Again after the triager collapses the group.
    await expand(tester, 'Needs triage (3/3)');
    expect(find.byType(ListTile), findsNothing);
    await locate();
    expect(tile, findsOneWidget);
  });

  testWidgets('Copy context copies the items in the columns', (tester) async {
    await pumpApp(tester);

    await tester.tap(find.byTooltip(RegExp('^Copy context')));
    await tester.pump();

    expect(
      clipboard.last,
      itemContext(controller, controller.group(controller.selected!)),
    );
    expect(
      clipboard.last,
      allOf(
        startsWith(
          'Context: I am triaging Issue #10 in a2ui-project/a2ui, with PR '
          '#20 linked to it.',
        ),
        contains('# PR #20: Fix the Row crash'),
      ),
    );
    expect(find.text('Copied the context of #10, #20'), findsOneWidget);
  });

  testWidgets('triages a PR on genui in the same groups as the items of '
      'a2ui', (tester) async {
    github.genuiItems[7] = itemNode(
      7,
      repository: genuiRepository,
      pr: true,
      title: 'Add a Slider',
      createdAt: day(3),
    );
    await pumpApp(tester, selectFirst: false);

    expect(find.text('4/4'), findsOneWidget);
    await expand(tester, 'Needs triage (4/4)');
    await expand(tester, 'PRs without issues (1/1)');
    await tester.tap(inList('author7, genui #7 Add a Slider'));
    await tester.pumpAndSettle();

    expect(controller.selected!.ref, genui(7));
    expect(header('genui #7'), findsOneWidget);
    expect(find.text('genui PR #7: Add a Slider'), findsOneWidget);

    await tapVisible(tester, find.byTooltip('Choose labels'));
    await tester.tap(find.widgetWithText(MenuItemButton, 'P1'));
    await tester.tapAt(Offset.zero);
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Apply').first);
    await tester.pump();
    for (var i = 0; i < 100 && controller.isApplying(genui(7)); i++) {
      await tester.pump(const Duration(milliseconds: 10));
    }
    await tester.pumpAndSettle();

    expect(github.calls, [
      'DELETE flutter/genui/issues/7/labels/status%3A%20needs-triage',
      'POST flutter/genui/issues/7/labels {"labels":["P1"]}',
    ]);
    expect(find.text('3/4'), findsOneWidget);
  });

  testWidgets('the divider resizes the item list', (tester) async {
    await pumpApp(tester);
    final Finder list = find.byType(ItemList);
    expect(tester.getSize(list).width, 400);

    await tester.drag(
      find.bySemanticsLabel('Resize the item list'),
      const Offset(150, 0),
    );
    await tester.pumpAndSettle();

    expect(tester.getSize(list).width, greaterThan(500));
  });

  testWidgets('the divider resizes the rows of the columns, for every item', (
    tester,
  ) async {
    await pumpApp(tester);
    double editorTop(int number) => tester.getTopLeft(editorOf(number)).dy;
    final double before = editorTop(10);

    await tester.drag(
      find.bySemanticsLabel('Resize the rows'),
      const Offset(0, 100),
    );
    await tester.pumpAndSettle();
    final double after = editorTop(10);
    expect(after, greaterThan(before + 50));
    // The linked item's column has the same rows.
    expect(editorTop(20), after);

    // Another item keeps the new share of the height.
    await expand(tester, 'Needs triage (3/3)');
    await expand(tester, 'Issues without open PRs (1/1)');
    await tester.tap(inList('author11, #11 Docs are unclear'));
    await tester.pumpAndSettle();
    expect(editorTop(11), after);
  });

  testWidgets('labels an outdated analysis "Outdated", without a warning', (
    tester,
  ) async {
    github = FakeGitHub([
      itemNode(
        12,
        comments: [
          commentNode(
            analysisComment(
              'root = TriageAnalysis(summary="""A question.""", '
              'suggestion="""Answer it.""")',
            ),
            at: day(2),
          ),
          commentNode('More details.', at: day(3), association: 'NONE'),
        ],
      ),
    ]);
    controller = TriageController(connect: () async => github.service());
    await pumpApp(tester, selectFirst: false);
    controller.select(a2ui(12));
    await tester.pumpAndSettle();

    final Finder heading = find.ancestor(
      of: find.text('Triage bot analysis'),
      matching: find.byType(Wrap),
    );
    expect(
      find.descendant(of: heading.first, matching: find.text('Outdated')),
      findsOneWidget,
    );
    expect(find.byIcon(Icons.warning_amber), findsNothing);
    expect(find.textContaining('outdated'), findsNothing);
  });

  testWidgets('an item without an analysis removes only '
      '"$needsTriageLabel"', (tester) async {
    await pumpApp(tester);
    await expand(tester, 'Needs triage (3/3)');
    await expand(tester, 'Issues without open PRs (1/1)');
    await tester.tap(inList('author11, #11 Docs are unclear'));
    await tester.pumpAndSettle();

    expect(find.textContaining('no analysis yet'), findsNothing);
    expect(find.byTooltip('Apply removes $needsTriageLabel'), findsOneWidget);
    expect(find.byType(InputChip), findsNothing);
    final Finder apply = find.widgetWithText(FilledButton, 'Apply');
    expect(tester.widget<FilledButton>(apply).onPressed, isNotNull);

    await tester.tap(find.text('Close as duplicate'));
    await tester.pump();
    expect(
      find.text('Enter the number of the issue that this one duplicates.'),
      findsOneWidget,
    );

    await tester.enterText(find.widgetWithText(TextField, 'Duplicate of'), '7');
    await tester.pump();
    expect(tester.widget<FilledButton>(apply).onPressed, isNotNull);
    expect(find.widgetWithText(ActionChip, 'Duplicate of #7'), findsOneWidget);
  });

  testWidgets('Create report shows the prompt for the session, to copy', (
    tester,
  ) async {
    final DateTime started = DateTime.now().subtract(const Duration(days: 3));
    controller = TriageController(
      connect: () async => github.service(),
      session: TriageSession(started: started),
    );
    await pumpApp(tester, selectFirst: false);

    Future<void> openDialog() async {
      await tester.tap(find.byTooltip('Menu'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Create report'));
      await tester.pumpAndSettle();
    }

    await openDialog();
    final String prompt = reportPrompt(controller.session, DateTime.now());
    expect(find.text(prompt.trimRight()), findsOneWidget);
    expect(
      find.textContaining(
        'in this session, from ${isoDate(started)} to '
        '${isoDate(DateTime.now())}',
      ),
      findsOneWidget,
    );
    expect(
      find.textContaining('the agent will ask you whether to'),
      findsOneWidget,
    );
    expect(find.textContaining('go/a2ui-triage-log'), findsOneWidget);

    await tester.tap(find.text('Close'));
    await tester.pumpAndSettle();
    expect(find.text('Create report'), findsNothing);
    expect(clipboard, isEmpty);

    await openDialog();
    await tester.tap(find.text('Copy and close'));
    await tester.pumpAndSettle();

    expect(clipboard.last, prompt);
    expect(find.text('Create report'), findsNothing);
    expect(
      find.text('Copied the prompt for the triage report'),
      findsOneWidget,
    );
  });

  testWidgets('says when a refresh found that the item changed', (
    tester,
  ) async {
    await pumpApp(tester);
    github.change(10, (item) => item['title'] = 'Renamed');

    await settle(tester, () async {
      await tester.tap(find.text('Refresh'));
      await Future<void>.delayed(const Duration(milliseconds: 10));
    });

    expect(find.text('Issue #10: Renamed'), findsOneWidget);
    expect(find.textContaining('The item changed on GitHub'), findsOneWidget);
  });
  testWidgets('Refresh above the columns loads their items again', (
    tester,
  ) async {
    await pumpApp(tester);
    github
      ..change(10, (item) => item['title'] = 'Renamed')
      ..change(20, (item) => item['title'] = 'Also renamed');

    await settle(tester, () async {
      await tester.tap(find.byTooltip(RegExp('^Refresh the items')));
      await Future<void>.delayed(const Duration(milliseconds: 10));
    });

    expect(find.text('Issue #10: Renamed'), findsOneWidget);
    expect(find.text('PR #20: Also renamed'), findsOneWidget);
    // Both items changed.
    expect(find.textContaining('The item changed on GitHub'), findsNWidgets(2));
  });

  testWidgets('marks an item that left its group on GitHub after Refresh '
      'above the columns', (tester) async {
    await pumpApp(tester);
    github.change(10, (item) => item['labels'] = {'nodes': <Object?>[]});

    await settle(tester, () async {
      await tester.tap(find.byTooltip(RegExp('^Refresh the items')));
      await Future<void>.delayed(const Duration(milliseconds: 10));
    });

    await tester.tap(find.byTooltip('Locate in the list'));
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.check_circle), findsOneWidget);
    expect(find.byTooltip(RegExp('no longer belongs')), findsOneWidget);
    expect(find.text('Needs triage (2/3)'), findsOneWidget);
  });

  group('after Refresh above the columns, a closed item', () {
    /// The colors of the item icons that [label] names.
    List<Color?> colorsOf(WidgetTester tester, String label) => [
      for (final Icon icon in tester.widgetList<Icon>(
        find.byWidgetPredicate((w) => w is Icon && w.semanticLabel == label),
      ))
        icon.color,
    ];

    Future<void> refreshTabs(WidgetTester tester) => settle(tester, () async {
      await tester.tap(find.byTooltip(RegExp('^Refresh the items')));
      await Future<void>.delayed(const Duration(milliseconds: 10));
    });

    testWidgets('has a purple icon in the list and above its column, for '
        'an issue', (tester) async {
      await pumpApp(tester);
      await tester.tap(find.byTooltip('Locate in the list'));
      await tester.pumpAndSettle();
      // One icon in the list, and one above the item's column.
      expect(colorsOf(tester, 'Issue with open PRs'), [
        Colors.green.shade700,
        Colors.green.shade700,
      ]);

      github.change(10, (item) => item['state'] = 'CLOSED');
      await refreshTabs(tester);

      expect(colorsOf(tester, 'Issue with open PRs'), isEmpty);
      expect(colorsOf(tester, 'Issue with open PRs, closed'), [
        Colors.purple.shade700,
        Colors.purple.shade700,
      ]);
      expect(find.byTooltip('Issue with open PRs, closed'), findsOneWidget);
    });

    testWidgets('has a red icon for a PR closed without merging, and a '
        'purple one for a merged PR', (tester) async {
      await pumpApp(tester, selectFirst: false);
      controller.select(a2ui(20));
      await tester.pumpAndSettle();
      expect(
        colorsOf(tester, 'PR with issues'),
        contains(Colors.orange.shade700),
      );

      github.change(20, (item) => item['state'] = 'CLOSED');
      await refreshTabs(tester);
      expect(colorsOf(tester, 'PR with issues'), isEmpty);
      expect(
        colorsOf(tester, 'PR with issues, closed'),
        allOf(isNotEmpty, everyElement(Colors.red.shade700)),
      );

      github.change(20, (item) => item['state'] = 'MERGED');
      await refreshTabs(tester);
      expect(
        colorsOf(tester, 'PR with issues, merged'),
        allOf(isNotEmpty, everyElement(Colors.purple.shade700)),
      );
    });
  });

  testWidgets('X removes the selected item from the list', (tester) async {
    await pumpApp(tester);
    expect(find.text('Needs triage (3/3)'), findsOneWidget);

    await tester.tap(find.byTooltip(RegExp('^Remove the item from the list')));
    await tester.pumpAndSettle();

    expect(find.text('Needs triage (2/2)'), findsOneWidget);
    expect(controller.selected?.number, isNot(10));
    expect(github.calls, isEmpty);
  });

  testWidgets('Hide triaged takes the applied items out of the list', (
    tester,
  ) async {
    await pumpApp(tester);
    TextButton hideButton() =>
        tester.widget(find.widgetWithText(TextButton, 'Hide triaged'));
    expect(hideButton().onPressed, isNull);

    // Applies #10 and its PR #20.
    await settle(
      tester,
      () => controller.applyAll(controller.group(controller.selected!)),
    );
    expect(find.text('Needs triage (1/3)'), findsOneWidget);
    expect(hideButton().onPressed, isNotNull);

    await tester.tap(find.text('Hide triaged'));
    await tester.pumpAndSettle();

    expect(find.text('Needs triage (1/1)'), findsOneWidget);
    expect(hideButton().onPressed, isNull);
  });
}
