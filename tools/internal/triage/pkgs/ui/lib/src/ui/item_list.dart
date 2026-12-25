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

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../model/triage_controller.dart';
import '../model/triage_item.dart';
import 'triage_scope.dart';

/// [color] in the shade that suits the theme of [context].
Color _shade(BuildContext context, MaterialColor color) =>
    Theme.of(context).brightness == Brightness.dark
    ? color.shade300
    : color.shade700;

/// How the list shows an item of [kind]: its name, icon and color.
///
/// Issues are green and PRs are orange. An item without linked items has
/// an icon that shows the missing link: an empty circle for an issue, a
/// broken link for a PR. An approved PR has a thumbs-up.
(String, IconData, Color) kindStyle(BuildContext context, ItemKind kind) {
  Color shade(MaterialColor color) => _shade(context, color);
  return switch (kind) {
    ItemKind.issueWithPrs => (
      'Issue with open PRs',
      Icons.adjust,
      shade(Colors.green),
    ),
    ItemKind.issueWithoutPrs => (
      'Issue without open PRs',
      Icons.radio_button_unchecked,
      shade(Colors.green),
    ),
    ItemKind.prWithIssues => (
      'PR with issues',
      Icons.call_merge,
      shade(Colors.orange),
    ),
    ItemKind.prWithoutIssues => (
      'PR without issues',
      Icons.link_off,
      shade(Colors.orange),
    ),
    ItemKind.approvedPr => (
      'Approved PR',
      Icons.thumb_up_outlined,
      shade(Colors.orange),
    ),
  };
}

/// How the tool shows that [item] is closed, or null while it is open: the
/// name of its state, and the color that GitHub gives the state, which is
/// purple once the item is merged, or closed for an issue, and red for a PR
/// closed without merging.
(String, Color)? closedStyle(BuildContext context, TriageItem item) =>
    switch (item) {
      TriageItem(isOpen: true) => null,
      TriageItem(isMerged: true) => ('Merged', _shade(context, Colors.purple)),
      TriageItem(isPullRequest: true) => (
        'Closed',
        _shade(context, Colors.red),
      ),
      TriageItem() => ('Closed', _shade(context, Colors.purple)),
    };

/// How the tool shows [item]: as [kindStyle] shows its kind, while the item
/// is open. Once the item is closed, the name says so, and the color is the
/// one of its state (see [closedStyle]), so that the triager sees it on the
/// item's icon.
(String, IconData, Color) itemStyle(BuildContext context, TriageItem item) {
  final (String kind, IconData icon, Color color) = kindStyle(
    context,
    item.kind,
  );
  return switch (closedStyle(context, item)) {
    null => (kind, icon, color),
    (final String state, final Color stateColor) => (
      '$kind, ${state.toLowerCase()}',
      icon,
      stateColor,
    ),
  };
}

/// The background of an item of a kind with [color].
Color kindBackground(Color color) => color.withValues(alpha: 0.08);

/// The items, in the groups `ui.blueprint.md` describes: **Needs triage**,
/// **Needs team input**, and the items opened by URL that are not in the
/// queue. An item that the triager sent to the team is in its own group and
/// in **Needs team input**. The triager selects an item in one of its groups,
/// and only that tile shows as selected.
///
/// The groups start collapsed, unless [openFirstItem]. When the controller
/// selects an item on its own, such as an item opened by URL, the list
/// expands the item's group and scrolls to the item.
///
/// Once the triager clicks an item, Down or J selects the next item in the
/// list, and Up or K the one before, expanding its group as needed.
class ItemList extends StatefulWidget {
  const ItemList({super.key, this.openFirstItem = false});

  /// Whether the list starts with **Needs triage** and its subgroups
  /// expanded, and the first item that the triager has not handled yet
  /// selected. The app does this when it loads the items after the sign-in.
  final bool openFirstItem;

  @override
  State<ItemList> createState() => _ItemListState();
}

const String _needsTriage = 'Needs triage';

/// The groups of the list, with their titles and items.
List<(ItemGroup, String, List<TriageItem>)> _sections(
  TriageController controller,
) => [
  (ItemGroup.newItems, _needsTriage, controller.newItems),
  (ItemGroup.teamInput, 'Needs team input', controller.teamInputItems),
  if (controller.opened.isNotEmpty)
    (ItemGroup.notInQueue, 'Not in the queue', controller.opened),
];

/// [items] in the order of the list, subgroup by subgroup.
List<TriageItem> _inListOrder(List<TriageItem> items) => [
  for (final ItemKind kind in ItemKind.values)
    for (final i in items)
      if (i.kind == kind) i,
];

class _ItemListState extends State<ItemList> {
  final Set<String> _expanded = {};

  /// The key of each tile, by group and item, to scroll to the selected one.
  final Map<(ItemGroup, ItemRef), GlobalKey> _tileKeys = {};

  final FocusNode _focus = FocusNode(debugLabel: 'Item list');
  var _revealCount = 0;

  @override
  void initState() {
    super.initState();
    if (!widget.openFirstItem) return;
    _expanded.addAll([
      _needsTriage,
      for (final ItemKind kind in ItemKind.values)
        _subgroupKey(_needsTriage, kind),
    ]);
    // Selecting notifies the controller's listeners, which must wait until
    // the frame is built.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final TriageController controller = TriageScope.read(context);
      if (controller.selected == null) {
        final TriageItem? first = _inListOrder(
          controller.newItems,
        ).where((i) => !controller.isHandled(i.ref)).firstOrNull;
        if (first != null) {
          controller.select(first.ref, group: ItemGroup.newItems);
        }
      }
      _focus.requestFocus();
    });
  }

  @override
  void dispose() {
    _focus.dispose();
    super.dispose();
  }

  KeyEventResult _onKey(FocusNode node, KeyEvent event) {
    if (event is! KeyDownEvent && event is! KeyRepeatEvent) {
      return KeyEventResult.ignored;
    }
    final HardwareKeyboard keyboard = HardwareKeyboard.instance;
    if (keyboard.isShiftPressed ||
        keyboard.isControlPressed ||
        keyboard.isMetaPressed ||
        keyboard.isAltPressed) {
      return KeyEventResult.ignored;
    }
    final int? step = switch (event.logicalKey) {
      LogicalKeyboardKey.arrowDown || LogicalKeyboardKey.keyJ => 1,
      LogicalKeyboardKey.arrowUp || LogicalKeyboardKey.keyK => -1,
      _ => null,
    };
    if (step == null) return KeyEventResult.ignored;
    _move(step);
    return KeyEventResult.handled;
  }

  /// Selects the item [step] places after the selected one in the list, or
  /// the first or the last item if none is selected.
  void _move(int step) {
    final TriageController controller = TriageScope.read(context);
    final List<(ItemGroup, TriageItem)> order = [
      for (final (ItemGroup group, _, List<TriageItem> items) in _sections(
        controller,
      ))
        for (final i in _inListOrder(items)) (group, i),
    ];
    if (order.isEmpty) return;
    final ItemGroup? group = controller.selectedGroup;
    final int current = order.indexWhere(
      (e) =>
          e.$2.ref == controller.selected?.ref &&
          (group == null || e.$1 == group),
    );
    final int next = current < 0
        ? (step > 0 ? 0 : order.length - 1)
        : (current + step).clamp(0, order.length - 1);
    if (next == current) return;
    final (ItemGroup nextGroup, TriageItem item) = order[next];
    controller
      ..select(item.ref, group: nextGroup)
      ..reveal();
  }

  @override
  Widget build(BuildContext context) {
    final TriageController controller = TriageScope.of(context);
    final ItemRef? selected = controller.selected?.ref;
    final ItemGroup? selectedGroup = controller.selectedGroup;
    final List<(ItemGroup, String, List<TriageItem>)> sections = _sections(
      controller,
    );
    if (controller.revealCount != _revealCount) {
      _revealCount = controller.revealCount;
      for (final (ItemGroup group, String title, List<TriageItem> items)
          in sections) {
        if (group != selectedGroup) continue;
        for (final i in items) {
          if (i.ref == selected) {
            _expanded.addAll([title, _subgroupKey(title, i.kind)]);
          }
        }
      }
      WidgetsBinding.instance.addPostFrameCallback((_) {
        final BuildContext? tile = selectedGroup == null || selected == null
            ? null
            : _tileKeys[(selectedGroup, selected)]?.currentContext;
        if (tile != null && tile.mounted) {
          Scrollable.ensureVisible(
            tile,
            alignment: 0.3,
            duration: const Duration(milliseconds: 200),
          );
        }
      });
    }

    // Not a lazy list, so that every tile exists to scroll to.
    return Focus(
      focusNode: _focus,
      onKeyEvent: _onKey,
      child: SingleChildScrollView(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            for (final (ItemGroup group, String title, List<TriageItem> items)
                in sections) ...[
              _GroupHeader(
                '$title (${_progress(controller, items)})',
                expanded: _expanded.contains(title),
                onTap: () => setState(() {
                  if (!_expanded.remove(title)) _expanded.add(title);
                }),
              ),
              if (_expanded.contains(title))
                for (final ItemKind kind in ItemKind.values)
                  ..._subgroup(group, title, kind, [
                    for (final i in items)
                      if (i.kind == kind) i,
                  ]),
            ],
          ],
        ),
      ),
    );
  }

  /// The header of the subgroup of [kind] in [group], titled [title], and
  /// its [items] if it is expanded. Nothing if there are no [items].
  List<Widget> _subgroup(
    ItemGroup group,
    String title,
    ItemKind kind,
    List<TriageItem> items,
  ) {
    if (items.isEmpty) return const [];
    final String key = _subgroupKey(title, kind);
    final bool expanded = _expanded.contains(key);
    final (_, IconData icon, Color color) = kindStyle(context, kind);
    return [
      _GroupHeader(
        '${switch (kind) {
          ItemKind.issueWithPrs => 'Issues with open PRs',
          ItemKind.issueWithoutPrs => 'Issues without open PRs',
          ItemKind.prWithIssues => 'PRs with issues',
          ItemKind.prWithoutIssues => 'PRs without issues',
          ItemKind.approvedPr => 'Approved PRs',
        }} (${_progress(TriageScope.of(context), items)})',
        expanded: expanded,
        indent: 24,
        icon: Icon(icon, size: 18, color: color),
        onTap: () => setState(() {
          if (!_expanded.remove(key)) _expanded.add(key);
        }),
      ),
      if (expanded)
        for (final TriageItem item in items)
          _ItemTile(
            item,
            group,
            listFocus: _focus,
            key: _tileKeys.putIfAbsent((group, item.ref), GlobalKey.new),
          ),
    ];
  }
}

/// How many of [items] the triager has not handled yet, out of all of
/// them, as in "40/45".
String _progress(TriageController controller, List<TriageItem> items) {
  final int remaining = items.where((i) => !controller.isHandled(i.ref)).length;
  return '$remaining/${items.length}';
}

/// The key of the subgroup of [kind] in the group [title], in
/// `_ItemListState._expanded`.
String _subgroupKey(String title, ItemKind kind) => '$title/${kind.name}';

class _GroupHeader extends StatelessWidget {
  const _GroupHeader(
    this.title, {
    required this.expanded,
    required this.onTap,
    this.indent = 0,
    this.icon,
  });

  final String title;
  final bool expanded;
  final VoidCallback onTap;

  /// How far the header is indented, for a subgroup.
  final double indent;

  /// The icon of the subgroup's kind of items.
  final Widget? icon;

  @override
  Widget build(BuildContext context) => Tooltip(
    message: expanded ? 'Collapse the group' : 'Expand the group',
    child: InkWell(
      onTap: onTap,
      child: Padding(
        padding: EdgeInsets.fromLTRB(8 + indent, indent > 0 ? 6 : 12, 16, 6),
        child: Row(
          spacing: 4,
          children: [
            Icon(expanded ? Icons.expand_more : Icons.chevron_right),
            ?icon,
            Flexible(
              child: Text(
                title,
                overflow: TextOverflow.ellipsis,
                style: indent > 0
                    ? Theme.of(context).textTheme.labelLarge
                    : Theme.of(context).textTheme.titleSmall,
              ),
            ),
          ],
        ),
      ),
    ),
  );
}

class _ItemTile extends StatelessWidget {
  const _ItemTile(this.item, this.group, {required this.listFocus, super.key});

  final TriageItem item;

  /// The group that lists this tile.
  final ItemGroup group;

  /// The focus of the list, which a click moves to the list, so that the
  /// arrow keys move through it.
  final FocusNode listFocus;

  @override
  Widget build(BuildContext context) {
    final TriageController controller = TriageScope.of(context);
    final ThemeData theme = Theme.of(context);
    final bool applied = controller.session.isApplied(item.ref);
    final bool sentToTeam = controller.session.isSentToTeam(item.ref);
    // The triager is on another item by the time an apply fails.
    final failed = controller.lastResult(item.ref)?.succeeded == false;
    final (String kind, IconData icon, Color iconColor) = itemStyle(
      context,
      item,
    );
    // The background keeps the color of the kind when the item is closed.
    final (_, _, Color kindColor) = kindStyle(context, item.kind);
    final bool selected =
        controller.selected?.ref == item.ref &&
            controller.selectedGroup == group ||
        controller.isInMultiSelection(item.ref, group);
    final flags = <Widget>[
      // Most items have a current analysis, so only the others
      // are flagged.
      ?switch (item.analysisStatus) {
        AnalysisStatus.current => null,
        AnalysisStatus.outdated => const _Flag(
          'outdated analysis',
          warning: true,
        ),
        AnalysisStatus.invalid => const _Flag(
          'invalid analysis',
          warning: true,
        ),
        AnalysisStatus.none => const _Flag('no analysis', warning: true),
      },
      for (final ItemRef r in item.linkedAndTargetedItems)
        _Flag('${item.isPullRequest ? 'issue' : 'PR'} ${shortNameOf(r)}'),
      if (item.needsTeamInput && group != ItemGroup.teamInput)
        const _Flag('needs team input'),
    ];
    // The selected item has a border. Its colors stay the same, so that the
    // kind's background still shows; ListTile.selected would change them.
    // Every tile has the border's width, so that the text does not move when
    // the selection does.
    final tile = ListTile(
      tileColor: kindBackground(kindColor),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(6),
        side: BorderSide(
          color: selected ? theme.colorScheme.primary : Colors.transparent,
          width: 2,
        ),
      ),
      leading: Tooltip(
        message: kind,
        child: Icon(icon, color: iconColor, semanticLabel: kind),
      ),
      // The same size as the rest of the text, not ListTile's larger title.
      titleTextStyle: theme.textTheme.bodyMedium,
      title: Text(item.longName, maxLines: 2, overflow: TextOverflow.ellipsis),
      subtitle: flags.isEmpty
          ? null
          : Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Wrap(
                spacing: 6,
                runSpacing: 4,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: flags,
              ),
            ),
      trailing: controller.isApplying(item.ref)
          ? const SizedBox.square(
              dimension: 24,
              child: Padding(
                padding: EdgeInsets.all(2),
                child: CircularProgressIndicator(
                  strokeWidth: 2,
                  semanticsLabel: 'Applying',
                ),
              ),
            )
          : failed
          ? Tooltip(
              message: 'Some changes failed. Select the item to see which.',
              child: Icon(
                Icons.error,
                color: theme.colorScheme.error,
                semanticLabel: 'Apply failed',
              ),
            )
          : applied
          ? Icon(
              Icons.check_circle,
              color: theme.colorScheme.primary,
              semanticLabel: 'Applied',
            )
          : sentToTeam
          ? Icon(
              Icons.groups,
              color: theme.colorScheme.primary,
              semanticLabel: 'Sent to the team',
            )
          : controller.leftOnGitHub(item.ref)
          ? Tooltip(
              message: 'The item no longer belongs to this group on GitHub.',
              child: Icon(
                Icons.check_circle,
                color: theme.colorScheme.primary,
                semanticLabel: 'Left the group on GitHub',
              ),
            )
          : null,
      onTap: () {
        listFocus.requestFocus();
        if (HardwareKeyboard.instance.isShiftPressed) {
          controller.toggleInSelection(item.ref, group);
          _clearTextSelection(context);
        } else if (selected && controller.multiSelection.isEmpty) {
          // A second click on the selected item deselects it.
          controller.deselect();
        } else {
          controller.select(item.ref, group: group);
        }
      },
    );
    return Semantics(
      selected: selected,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 4),
        child: tile,
      ),
    );
  }

  /// Clears the text that a Shift-click selected in the list's
  /// [SelectionArea], which extends the text selection to the click.
  static void _clearTextSelection(BuildContext context) {
    final SelectionAreaState? area = context
        .findAncestorStateOfType<SelectionAreaState>();
    // After the frame, since the selection area can handle the same click
    // after this callback.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (area != null && area.mounted) area.selectableRegion.clearSelection();
    });
  }
}

class _Flag extends StatelessWidget {
  const _Flag(this.text, {this.warning = false});

  final String text;
  final bool warning;

  @override
  Widget build(BuildContext context) {
    final ColorScheme colors = Theme.of(context).colorScheme;
    return DecoratedBox(
      decoration: BoxDecoration(
        color: warning ? colors.tertiaryContainer : colors.secondaryContainer,
        borderRadius: BorderRadius.circular(4),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
        child: Text(
          text,
          style: Theme.of(context).textTheme.labelSmall?.copyWith(
            color: warning
                ? colors.onTertiaryContainer
                : colors.onSecondaryContainer,
          ),
        ),
      ),
    );
  }
}
