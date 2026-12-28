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

import 'dart:math' as math;

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared/shared.dart';

import '../model/analysis_draft.dart';
import '../model/item_context.dart';
import '../model/triage_controller.dart';
import '../model/triage_item.dart';
import 'analysis_editor.dart';
import 'analysis_surface.dart';
import 'assign_for_triage_button.dart';
import 'column_divider.dart';
import 'group_actions.dart';
import 'item_info.dart';
import 'item_list.dart';
import 'multi_selection_view.dart';
import 'triage_scope.dart';

/// The selected item and the items linked to it, in a grid with a column for
/// each item, and rows below the grid for what the items share:
///
/// 1. The buttons: **Locate in the list**, which shows the selected item in
///    the list, and on the right **Refresh**, which loads the items from
///    GitHub again, **Copy context**, which copies what the tool knows about
///    the items, for a prompt to an agent, and **Remove from the list**,
///    which takes the selected item out of the list.
/// 2. The grid, with what the triager should know about each item in one
///    row, and each item's editable analysis in the next.
/// 3. The buttons that act on all the items, in the center: the
///    [AssignForTriageButton], which assigns them for triage to one person,
///    and **Apply**, which applies their analyses.
class ItemDetails extends StatefulWidget {
  const ItemDetails({super.key});

  @override
  State<ItemDetails> createState() => _ItemDetailsState();
}

class _ItemDetailsState extends State<ItemDetails> {
  /// The share of the height of the grid's two rows that the first row
  /// takes, which the triager changes by dragging the divider between them.
  /// Every item uses the same share.
  double _infoShare = 0.45;

  @override
  Widget build(BuildContext context) {
    final TriageController controller = TriageScope.of(context);
    final List<TriageItem> multiSelection = controller.multiSelection;
    if (multiSelection.isNotEmpty) {
      return MultiSelectionView(items: multiSelection);
    }
    final TriageItem? item = controller.selected;
    if (item == null) {
      return const Center(child: Text('Select an item.'));
    }
    final List<TriageItem> items = controller.group(item);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
          child: Row(
            children: [
              IconButton(
                onPressed: controller.reveal,
                icon: const Icon(Icons.my_location),
                tooltip: 'Locate in the list',
              ),
              const Spacer(),
              _RefreshItemsButton(items),
              _CopyContextButton(items),
              IconButton(
                tooltip:
                    'Remove the item from the list, without changing it on '
                    'GitHub',
                onPressed: () => controller.removeFromList(item),
                icon: const Icon(Icons.close),
              ),
            ],
          ),
        ),
        const Divider(height: 1),
        Expanded(
          child: _ItemGrid(
            items: items,
            infoShare: _infoShare,
            onResize: (double share) => setState(() => _infoShare = share),
          ),
        ),
        const Divider(height: 1),
        GroupActions(
          items: items,
          leading: AssignForTriageButton(items: items),
        ),
      ],
    );
  }
}

/// Loads [items] from GitHub again. Disabled while the items load or one of
/// [items] is being applied, so that the tool does not take the triager's
/// own changes for someone else's.
class _RefreshItemsButton extends StatelessWidget {
  const _RefreshItemsButton(this.items);

  /// The items in the columns.
  final List<TriageItem> items;

  @override
  Widget build(BuildContext context) {
    final TriageController controller = TriageScope.of(context);
    final bool enabled =
        !controller.loading && !items.any((i) => controller.isApplying(i.ref));
    return IconButton(
      tooltip: 'Refresh the items in the columns from GitHub',
      onPressed: enabled ? () => controller.refreshItems(items) : null,
      icon: const Icon(Icons.refresh),
    );
  }
}

/// Copies [itemContext] of [items] to the clipboard.
class _CopyContextButton extends StatelessWidget {
  const _CopyContextButton(this.items);

  /// The items in the columns, the selected item first.
  final List<TriageItem> items;

  @override
  Widget build(BuildContext context) => IconButton(
    tooltip:
        'Copy context: what the tool knows about the items in the columns, '
        'to paste at the start of a prompt to an agent',
    onPressed: () async {
      await Clipboard.setData(
        ClipboardData(text: itemContext(TriageScope.of(context), items)),
      );
      if (!context.mounted) return;
      ScaffoldMessenger.maybeOf(context)
        ?..hideCurrentSnackBar()
        ..showSnackBar(
          SnackBar(
            content: Text(
              'Copied the context of '
              '${items.map((i) => i.shortName).join(', ')}',
            ),
            duration: const Duration(seconds: 2),
          ),
        );
    },
    icon: const Icon(Icons.content_copy),
  );
}

/// A column for each of [items], with a border between two columns, in
/// three rows: the item's [_ColumnHeader], what the triager should know
/// about the item, and its editable analysis. Each cell of the last two rows
/// scrolls on its own, and the triager drags the divider between these rows
/// to resize them. When the columns do not fit side by side, the grid
/// scrolls sideways.
class _ItemGrid extends StatelessWidget {
  const _ItemGrid({
    required this.items,
    required this.infoShare,
    required this.onResize,
  });

  /// The selected item, and the items linked to it.
  final List<TriageItem> items;

  /// The share of the height of the last two rows that the first of them
  /// takes.
  final double infoShare;

  /// Called with the new [infoShare] when the triager drags the divider.
  final void Function(double share) onResize;

  /// The narrowest that a column can be.
  static const double _minColumnWidth = 400;

  static const double _headerHeight = 40;
  static const double _borderWidth = 1;

  /// A row with [cell] of each item, and a border between two cells.
  Widget _row(Widget Function(TriageItem item) cell) => Row(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      for (final (int k, TriageItem i) in items.indexed) ...[
        if (k > 0) const VerticalDivider(width: _borderWidth),
        Expanded(key: ValueKey(i.ref), child: cell(i)),
      ],
    ],
  );

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, constraints) {
      final int count = items.length;
      final double width = math.max(
        constraints.maxWidth,
        count * _minColumnWidth + (count - 1) * _borderWidth,
      );
      final double rowsHeight =
          constraints.maxHeight -
          _headerHeight -
          _borderWidth -
          RowDivider.height;
      final double infoHeight = clampRowHeight(
        infoShare * rowsHeight,
        rowsHeight,
      );
      return SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: SizedBox(
          width: width,
          height: constraints.maxHeight,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              SizedBox(
                height: _headerHeight,
                // Not selectable: a drag on the text below selected the
                // headers instead.
                child: SelectionContainer.disabled(
                  child: _row(
                    (i) => _ColumnHeader(i, linked: i.ref != items.first.ref),
                  ),
                ),
              ),
              const Divider(height: _borderWidth),
              SizedBox(
                height: infoHeight,
                child: _row(
                  (i) => ListView(
                    padding: const EdgeInsets.all(24),
                    children: [ItemInfo(item: i)],
                  ),
                ),
              ),
              // The borders between the columns run on through the divider,
              // so that they cross its line without a gap.
              Stack(
                children: [
                  Positioned.fill(child: _row((_) => const SizedBox())),
                  RowDivider(
                    label: 'Resize the rows',
                    onDrag: (double delta) =>
                        onResize((infoHeight + delta) / rowsHeight),
                  ),
                ],
              ),
              Expanded(
                child: _row(
                  (i) => ListView(
                    padding: const EdgeInsets.all(24),
                    children: [
                      if (i.analysis case final AnalysisPayload payload)
                        AnalysisSurface(item: i, payload: payload)
                      else
                        AnalysisEditor(item: i),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      );
    },
  );
}

/// The header of the column of [item]: its icon and short name, and a blue
/// dot if the triager edited its analysis. The header of a [linked] item
/// says so, since the item is shown because GitHub links it to the selected
/// item.
class _ColumnHeader extends StatelessWidget {
  const _ColumnHeader(this.item, {required this.linked});

  final TriageItem item;
  final bool linked;

  @override
  Widget build(BuildContext context) {
    final TriageController controller = TriageScope.of(context);
    final AnalysisDraft draft = controller.draftFor(item);
    final (String kind, IconData icon, Color color) = itemStyle(context, item);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 24),
      child: ListenableBuilder(
        listenable: draft,
        builder: (context, _) => Row(
          spacing: 6,
          children: [
            Icon(icon, size: 18, color: color, semanticLabel: kind),
            Flexible(
              child: Text(
                linked
                    ? 'Linked ${item.isPullRequest ? 'PR' : 'issue'} · '
                          '${item.shortName}'
                    : item.shortName,
                overflow: TextOverflow.ellipsis,
                style: Theme.of(context).textTheme.titleSmall,
              ),
            ),
            if (draft.isEdited)
              const Tooltip(
                message: 'Edited',
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    color: Colors.blue,
                    shape: BoxShape.circle,
                  ),
                  child: SizedBox.square(dimension: 8),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
