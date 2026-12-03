# Copyright 2024 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Reusable A2UI v1.0 Basic catalog layout block macros."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from types import MappingProxyType
from typing import Annotated, Any, Literal

from a2ui.builder.v1_0 import (
    Action,
    ActionEvent,
    Button,
    Card,
    CheckBox,
    ChoicePicker,
    ChoicePickerOption,
    Column,
    ComponentBuilderNode,
    DataBinding,
    Divider,
    DynamicBoolean,
    DynamicChildList,
    DynamicNumber,
    DynamicString,
    DynamicStringList,
    FormatNumber,
    Icon,
    IconName,
    Image,
    List,
    Row,
    TabItem,
    Tabs,
    Text,
    TextField,
)
from a2ui.agent import macro

from ...format import ComponentSlotHints

_TONE_ICONS: Mapping[str, IconName] = {
    "info": "info",
    "warning": "warning",
    "error": "error",
    "success": "check",
}

_COMMON_CONTAINER_PARENTS: tuple[str, ...] = (
    "Surface",
    "Column",
    "Card",
    "Modal",
    "Tabs",
)


def _action_label(action: Action) -> DynamicString:
    """Derives a fallback display label from an `Action` event or call."""
    if action.event is not None:
        if action.event.user_message is not None:
            return action.event.user_message
        label = action.event.name.replace("_", " ").strip().title()
        return label or "Action"
    if action.function_call is not None:
        label = action.function_call.call.replace("_", " ").strip().title()
        return label or "Run"
    return "Action"


@macro(allowed_parents=("Surface", "Column", "Card", "Row", "Modal"))  # type: ignore[untyped-decorator]
def banner(
    title: Annotated[DynamicString, "Primary banner headline or alert text."] = "",
    message: Annotated[
        DynamicString | None, "Optional supporting banner details."
    ] = None,
    tone: Annotated[
        Literal["info", "warning", "error", "success"],
        "Visual tone selecting the leading status icon.",
    ] = "info",
    action: Annotated[Action | None, "Optional call-to-action button."] = None,
    action_label: Annotated[
        DynamicString | None, "Optional label override for `action`."
    ] = None,
) -> Card:
    """Highlighted alert or status banner with tone icon, text, and optional action."""
    icon_name: IconName = _TONE_ICONS.get(tone, "info")
    children: list[ComponentBuilderNode] = [
        Row(
            children=[Icon(name=icon_name), Text(text=title)],
            align="center",
        )
    ]
    if message is not None:
        children.append(Text(text=message, variant="caption"))
    if action is not None:
        label = action_label if action_label is not None else _action_label(action)
        children.append(
            Row(
                children=[Button(child=Text(text=label), action=action)],
                justify="end",
            )
        )
    return Card(child=Column(children=children))


@macro(allowed_parents=("Surface", "Column", "Card", "Row", "Modal"))  # type: ignore[untyped-decorator]
def headline(
    title: Annotated[DynamicString, "Main surface or section title."] = "",
    subtitle: Annotated[
        DynamicString | None, "Optional secondary subtitle text."
    ] = None,
    kicker: Annotated[
        DynamicString | None, "Optional eyebrow caption above the title."
    ] = None,
    badge: Annotated[
        DynamicString | None, "Optional trailing status or tag caption."
    ] = None,
    show_divider: Annotated[
        bool, "Whether to render a horizontal divider below the header."
    ] = True,
) -> Column:
    """Primary header block with optional kicker, trailing badge, subtitle, and divider."""
    children: list[ComponentBuilderNode] = []
    if kicker is not None:
        children.append(Text(text=kicker, variant="caption"))
    title_row: list[ComponentBuilderNode] = [Text(text=title)]
    if badge is not None:
        title_row.append(Text(text=badge, variant="caption"))
    children.append(Row(children=title_row, justify="spaceBetween", align="center"))
    if subtitle is not None:
        children.append(Text(text=subtitle, variant="caption"))
    if show_divider:
        children.append(Divider())
    return Column(children=children)


@macro(allowed_parents=_COMMON_CONTAINER_PARENTS)  # type: ignore[untyped-decorator]
def prose(
    body: Annotated[DynamicString, "Main narrative or markdown body text."] = "",
    heading: Annotated[
        DynamicString | None, "Optional section heading above the prose."
    ] = None,
    caption: Annotated[
        DynamicString | None, "Optional footnote or attribution caption."
    ] = None,
) -> Column:
    """Narrative text block with optional heading and footnote caption."""
    children: list[ComponentBuilderNode] = []
    if heading is not None:
        children.append(Text(text=heading, variant="caption"))
    children.append(Text(text=body, variant="body"))
    if caption is not None:
        children.append(Text(text=caption, variant="caption"))
    return Column(children=children)


@macro(allowed_parents=_COMMON_CONTAINER_PARENTS)  # type: ignore[untyped-decorator]
def facts(
    values: Annotated[
        list[DynamicString] | None, "Ordered list of fact values."
    ] = None,
    labels: Annotated[
        list[str] | None, "Ordered display labels for each fact value."
    ] = None,
    heading: Annotated[
        DynamicString | None, "Optional section heading above the key-value rows."
    ] = None,
) -> Column:
    """Key-value summary rows pairing fact labels with pointer-bound or literal values."""
    label_list = list(labels or ())
    value_list = list(values or ())
    children: list[ComponentBuilderNode] = []
    if heading is not None:
        children.append(Text(text=heading, variant="caption"))
    count = max(len(label_list), len(value_list))
    for idx in range(count):
        lbl: DynamicString = (
            label_list[idx] if idx < len(label_list) else f"Item {idx + 1}"
        )
        val: DynamicString = value_list[idx] if idx < len(value_list) else ""
        children.append(
            Row(
                children=[
                    Text(text=lbl, variant="caption"),
                    Text(text=val),
                ],
                justify="spaceBetween",
            )
        )
    return Column(children=children)


@macro(allowed_parents=_COMMON_CONTAINER_PARENTS)  # type: ignore[untyped-decorator]
def collection(
    items: Annotated[
        list[DynamicString] | None, "Primary text entries for each item."
    ] = None,
    labels: Annotated[
        list[str] | None, "Optional secondary labels paired with each item."
    ] = None,
    title: Annotated[
        DynamicString | None, "Optional heading displayed above the list."
    ] = None,
    direction: Annotated[
        Literal["vertical", "horizontal"], "List scroll and layout axis."
    ] = "vertical",
    template_path: Annotated[
        str | None,
        "Optional data-model array path rendered via a native ChildList template.",
    ] = None,
    template_fields: Annotated[
        list[str] | None,
        "Relative field paths rendered inside each template item card.",
    ] = None,
    template_field_labels: Annotated[
        list[str] | None,
        "Optional caption labels paired with `template_fields`.",
    ] = None,
) -> Column:
    """List of item cards displaying primary values and optional caption labels."""
    children: list[ComponentBuilderNode] = []
    if title is not None:
        children.append(Text(text=title, variant="caption"))
    field_list = [
        f
        for f in template_fields or ()
        if isinstance(f, str) and f and not f.startswith("/")
    ]
    if template_path and field_list:
        field_label_list = list(template_field_labels or ())
        template_children: list[ComponentBuilderNode] = []
        for idx, field_name in enumerate(field_list):
            if idx < len(field_label_list):
                template_children.append(
                    Text(text=field_label_list[idx], variant="caption")
                )
            template_children.append(
                Text(text=DataBinding.model_validate({"@path": field_name}))
            )
        template_card = Card(child=Column(children=template_children))
        children.append(
            List(
                children=DynamicChildList(path=template_path, template=template_card),
                direction=direction,
            )
        )
        return Column(children=children)
    item_list = list(items or ())
    label_list = list(labels or ())
    cards: list[ComponentBuilderNode] = []
    for idx, item in enumerate(item_list):
        card_children: list[ComponentBuilderNode] = []
        if idx < len(label_list):
            card_children.append(Text(text=label_list[idx], variant="caption"))
        card_children.append(Text(text=item))
        cards.append(Card(child=Column(children=card_children)))
    children.append(List(children=cards, direction=direction))
    return Column(children=children)


@macro(allowed_parents=_COMMON_CONTAINER_PARENTS)  # type: ignore[untyped-decorator]
def comparison(
    options: Annotated[
        list[DynamicString] | None, "Values or summaries for each compared option."
    ] = None,
    labels: Annotated[
        list[str] | None, "Optional display labels for each compared option."
    ] = None,
    title: Annotated[
        DynamicString | None, "Optional heading above the comparison row."
    ] = None,
) -> Column:
    """Side-by-side comparison cards arranged horizontally."""
    option_list = list(options or ())
    label_list = list(labels or ())
    count = max(len(option_list), len(label_list))
    cards: list[ComponentBuilderNode] = []
    for idx in range(count):
        card_children: list[ComponentBuilderNode] = []
        if idx < len(label_list):
            card_children.append(Text(text=label_list[idx], variant="caption"))
        opt: DynamicString = (
            option_list[idx] if idx < len(option_list) else f"Option {idx + 1}"
        )
        card_children.append(Text(text=opt))
        cards.append(Card(child=Column(children=card_children)))
    children: list[ComponentBuilderNode] = []
    if title is not None:
        children.append(Text(text=title, variant="caption"))
    children.append(Row(children=cards, justify="spaceBetween"))
    return Column(children=children)


@macro(allowed_parents=_COMMON_CONTAINER_PARENTS)  # type: ignore[untyped-decorator]
def form(
    title: Annotated[
        DynamicString | None, "Optional heading above the form inputs."
    ] = None,
    field_values: Annotated[
        list[DynamicString] | None, "Bound or initial values for text input fields."
    ] = None,
    field_labels: Annotated[list[str] | None, "Labels for text input fields."] = None,
    numeric_values: Annotated[
        list[DynamicNumber] | None,
        "Bound or initial numeric values for numeric input fields.",
    ] = None,
    numeric_labels: Annotated[
        list[str] | None, "Labels for numeric input fields."
    ] = None,
    toggle: Annotated[
        DynamicBoolean | None, "Optional bound or initial boolean checkbox value."
    ] = None,
    toggle_label: Annotated[
        DynamicString, "Label for the optional boolean checkbox."
    ] = "Enabled",
    submit_action: Annotated[
        Action | None, "Optional submit action rendered as a primary button."
    ] = None,
    submit_label: Annotated[
        DynamicString, "Label for the submit button when `submit_action` is set."
    ] = "Submit",
) -> Column:
    """Interactive form combining text fields, numeric fields, a checkbox, and submit button."""
    f_labels = list(field_labels or ())
    f_values = list(field_values or ())
    n_labels = list(numeric_labels or ())
    n_values = list(numeric_values or ())
    children: list[ComponentBuilderNode] = []
    if title is not None:
        children.append(Text(text=title, variant="caption"))
    for idx in range(max(len(f_labels), len(f_values))):
        lbl: DynamicString = (
            f_labels[idx] if idx < len(f_labels) else f"Field {idx + 1}"
        )
        val: DynamicString = f_values[idx] if idx < len(f_values) else ""
        children.append(TextField(label=lbl, value=val))
    for idx in range(max(len(n_labels), len(n_values))):
        n_lbl: DynamicString = (
            n_labels[idx] if idx < len(n_labels) else f"Value {idx + 1}"
        )
        raw_num: DynamicNumber | None = n_values[idx] if idx < len(n_values) else None
        num_val: DynamicString = (
            ""
            if raw_num is None
            else str(raw_num)
            if isinstance(raw_num, (int, float))
            else raw_num
            if isinstance(raw_num, DataBinding)
            else FormatNumber(value=raw_num)
        )
        children.append(TextField(label=n_lbl, value=num_val, variant="number"))
    if toggle is not None:
        children.append(CheckBox(label=toggle_label, value=toggle))
    if submit_action is not None:
        children.append(
            Row(
                children=[
                    Button(
                        child=Text(text=submit_label),
                        variant="primary",
                        action=submit_action,
                    )
                ],
                justify="end",
            )
        )
    return Column(children=children)


@macro(allowed_parents=("Surface", "Column", "Card", "Modal"))  # type: ignore[untyped-decorator]
def groups(
    group_bodies: Annotated[
        list[DynamicString] | None, "Body content shown inside each tab."
    ] = None,
    group_titles: Annotated[list[str] | None, "Titles for each tab group."] = None,
    title: Annotated[
        DynamicString | None, "Optional heading above the tabbed groups."
    ] = None,
) -> Column:
    """Tabbed content groups ensuring at least one valid tab panel."""
    titles = list(group_titles or ())
    bodies = list(group_bodies or ())
    count = max(len(titles), len(bodies))
    tab_items: list[TabItem] = []
    if count == 0:
        tab_items.append(
            TabItem(title="Overview", child=Column(children=[Text(text="")]))
        )
    else:
        for idx in range(count):
            t_title: DynamicString = (
                titles[idx] if idx < len(titles) else f"Group {idx + 1}"
            )
            t_body: DynamicString = bodies[idx] if idx < len(bodies) else ""
            tab_items.append(
                TabItem(title=t_title, child=Column(children=[Text(text=t_body)]))
            )
    children: list[ComponentBuilderNode] = []
    if title is not None:
        children.append(Text(text=title, variant="caption"))
    children.append(Tabs(tabs=tab_items))
    return Column(children=children)


@macro(allowed_parents=_COMMON_CONTAINER_PARENTS)  # type: ignore[untyped-decorator]
def steps(
    steps: Annotated[
        list[DynamicString] | None, "Ordered step instructions or values."
    ] = None,
    labels: Annotated[
        list[str] | None, "Optional step headings paired with `steps`."
    ] = None,
    title: Annotated[
        DynamicString | None, "Optional heading above the step sequence."
    ] = None,
) -> Column:
    """Ordered checklist or procedural step rows."""
    step_list = list(steps or ())
    label_list = list(labels or ())
    children: list[ComponentBuilderNode] = []
    if title is not None:
        children.append(Text(text=title, variant="caption"))
    for idx in range(max(len(step_list), len(label_list))):
        col_children: list[ComponentBuilderNode] = []
        if idx < len(label_list):
            col_children.append(Text(text=label_list[idx], variant="caption"))
        step_text: DynamicString = (
            step_list[idx] if idx < len(step_list) else f"Step {idx + 1}"
        )
        col_children.append(Text(text=step_text))
        children.append(
            Row(
                children=[
                    Icon(name="check"),
                    Column(children=col_children),
                ],
                align="start",
            )
        )
    return Column(children=children)


@macro(allowed_parents=_COMMON_CONTAINER_PARENTS)  # type: ignore[untyped-decorator]
def timeline(
    events: Annotated[
        list[DynamicString] | None, "Ordered timeline event descriptions."
    ] = None,
    labels: Annotated[
        list[str] | None,
        "Optional labels or timestamps paired with each event.",
    ] = None,
    title: Annotated[
        DynamicString | None, "Optional heading above the timeline."
    ] = None,
) -> Column:
    """Chronological timeline of labeled events."""
    event_list = list(events or ())
    label_list = list(labels or ())
    children: list[ComponentBuilderNode] = []
    if title is not None:
        children.append(Text(text=title, variant="caption"))
    count = max(len(event_list), len(label_list))
    for idx in range(count):
        if idx > 0:
            children.append(Divider())
        ev_children: list[ComponentBuilderNode] = []
        if idx < len(label_list):
            ev_children.append(Text(text=label_list[idx], variant="caption"))
        ev_text: DynamicString = (
            event_list[idx] if idx < len(event_list) else f"Event {idx + 1}"
        )
        ev_children.append(Text(text=ev_text))
        children.append(
            Row(
                children=[
                    Icon(name="event"),
                    Column(children=ev_children),
                ],
                align="start",
            )
        )
    return Column(children=children)


@macro(allowed_parents=("Surface", "Column", "Card", "Modal"))  # type: ignore[untyped-decorator]
def outcome(
    title: Annotated[DynamicString, "Primary outcome headline."] = "",
    status: Annotated[
        Literal["success", "warning", "error", "info"],
        "Outcome status controlling the leading icon.",
    ] = "success",
    summary: Annotated[
        DynamicString | None, "Optional supporting outcome summary."
    ] = None,
    action: Annotated[Action | None, "Optional primary follow-up action."] = None,
    action_label: Annotated[
        DynamicString | None, "Optional label override for `action`."
    ] = None,
) -> Card:
    """Completion or result card with status icon, summary, and optional primary button."""
    icon_name: IconName = _TONE_ICONS.get(status, "check")
    children: list[ComponentBuilderNode] = [
        Row(children=[Icon(name=icon_name), Text(text=title)], align="center")
    ]
    if summary is not None:
        children.append(Text(text=summary, variant="caption"))
    if action is not None:
        label = action_label if action_label is not None else _action_label(action)
        children.append(
            Row(
                children=[
                    Button(
                        child=Text(text=label),
                        variant="primary",
                        action=action,
                    )
                ],
                justify="end",
            )
        )
    return Card(child=Column(children=children))


@macro(allowed_parents=("Column", "Row", "Card", "Modal", "Tabs"))  # type: ignore[untyped-decorator]
def actions(
    actions: Annotated[
        list[Action] | None, "Ordered list of user actions to render as buttons."
    ] = None,
    labels: Annotated[
        list[str] | None,
        "Optional display labels paired positionally with `actions`.",
    ] = None,
    primary_first: Annotated[
        bool, "Whether the first action button uses the primary style."
    ] = True,
    justify: Annotated[
        Literal["start", "center", "end", "spaceBetween"],
        "Horizontal alignment of the action buttons.",
    ] = "end",
) -> Row:
    """Horizontal action bar rendering a list of interactive buttons."""
    action_list = list(actions or ())
    label_list = list(labels or ())
    buttons: list[ComponentBuilderNode] = []
    for idx, act in enumerate(action_list):
        lbl: DynamicString = (
            label_list[idx] if idx < len(label_list) else _action_label(act)
        )
        variant: Literal["primary", "default"] = (
            "primary" if primary_first and idx == 0 else "default"
        )
        buttons.append(Button(child=Text(text=lbl), variant=variant, action=act))
    return Row(children=buttons, justify=justify)


@macro(allowed_parents=("Surface", "Column", "Row", "Card", "List", "Modal", "Tabs"))  # type: ignore[untyped-decorator]
def picture(
    url: Annotated[DynamicString, "URL or data binding for the image."] = "",
    description: Annotated[
        DynamicString | None, "Accessibility description of the image."
    ] = None,
    caption: Annotated[
        DynamicString | None, "Optional visible caption beneath the image."
    ] = None,
    variant: Annotated[
        Literal[
            "icon",
            "avatar",
            "smallFeature",
            "mediumFeature",
            "largeFeature",
            "header",
        ],
        "Visual size and framing hint for the image.",
    ] = "mediumFeature",
    fit: Annotated[
        Literal["contain", "cover", "fill", "none", "scaleDown"],
        "Image scaling behavior within its bounds.",
    ] = "cover",
) -> Column:
    """Media image block with optional accessibility description and visible caption."""
    children: list[ComponentBuilderNode] = [
        Image(url=url, description=description, variant=variant, fit=fit)
    ]
    if caption is not None:
        children.append(Text(text=caption, variant="caption"))
    return Column(children=children)


@macro(allowed_parents=("Surface", "Column", "Row", "Card", "Modal"))  # type: ignore[untyped-decorator]
def filters(
    query: Annotated[
        DynamicString | None, "Bound or initial search query string."
    ] = None,
    query_label: Annotated[
        DynamicString, "Label for the filter input and options."
    ] = "Filter",
    option_labels: Annotated[
        list[str] | None, "Selectable filter option labels and values."
    ] = None,
    selected: Annotated[
        DynamicStringList | None, "Bound or initial list of selected filter values."
    ] = None,
    multiple: Annotated[
        bool, "Whether multiple filter options can be selected simultaneously."
    ] = True,
    display_style: Annotated[
        Literal["chips", "checkbox"], "Visual style of the filter options."
    ] = "chips",
) -> Column:
    """Filter controls combining an optional search field and choice picker."""
    children: list[ComponentBuilderNode] = []
    if query is not None:
        children.append(TextField(label=query_label, value=query))
    opt_list = list(option_labels or ())
    if opt_list:
        picker_options = [ChoicePickerOption(label=opt, value=opt) for opt in opt_list]
        children.append(
            ChoicePicker(
                label=query_label,
                variant="multipleSelection" if multiple else "mutuallyExclusive",
                displayStyle=display_style,
                options=picker_options,
                value=selected if selected is not None else [],
            )
        )
    return Column(children=children)


@macro(allowed_parents=_COMMON_CONTAINER_PARENTS)  # type: ignore[untyped-decorator]
def compose(
    value: Annotated[DynamicString, "Bound or initial draft message value."] = "",
    label: Annotated[DynamicString, "Label for the composer input."] = "Message",
    placeholder: Annotated[
        DynamicString | None, "Optional placeholder prompt inside the composer."
    ] = None,
    send_action: Annotated[
        Action | None, "Action dispatched when the send button is pressed."
    ] = None,
    send_label: Annotated[DynamicString, "Label for the send button."] = "Send",
) -> Column:
    """Message composer with multi-line text input and primary send button."""
    resolved_action = (
        send_action
        if send_action is not None
        else Action(event=ActionEvent(name="send"))
    )
    return Column(
        children=[
            TextField(
                label=label,
                value=value,
                placeholder=placeholder,
                variant="longText",
            ),
            Row(
                children=[
                    Button(
                        child=Text(text=send_label),
                        variant="primary",
                        action=resolved_action,
                    )
                ],
                justify="end",
            ),
        ]
    )


@macro(allowed_parents=_COMMON_CONTAINER_PARENTS)  # type: ignore[untyped-decorator]
def conversation(
    messages: Annotated[
        list[DynamicString] | None, "Ordered message bodies in the thread."
    ] = None,
    senders: Annotated[
        list[str] | None, "Optional sender labels paired with messages."
    ] = None,
    title: Annotated[
        DynamicString | None, "Optional heading above the conversation thread."
    ] = None,
) -> Column:
    """Chronological conversation thread rendering sender labels and message cards."""
    msg_list = list(messages or ())
    sender_list = list(senders or ())
    cards: list[ComponentBuilderNode] = []
    for idx in range(max(len(msg_list), len(sender_list))):
        card_children: list[ComponentBuilderNode] = []
        if idx < len(sender_list):
            card_children.append(Text(text=sender_list[idx], variant="caption"))
        msg_text: DynamicString = msg_list[idx] if idx < len(msg_list) else ""
        card_children.append(Text(text=msg_text))
        cards.append(Card(child=Column(children=card_children)))
    children: list[ComponentBuilderNode] = []
    if title is not None:
        children.append(Text(text=title, variant="caption"))
    children.append(List(children=cards, direction="vertical"))
    return Column(children=children)


BASIC_BLOCK_MACROS: tuple[Callable[..., Any], ...] = (
    banner,
    headline,
    prose,
    facts,
    collection,
    comparison,
    form,
    groups,
    steps,
    timeline,
    outcome,
    actions,
    picture,
    filters,
    compose,
    conversation,
)

BASIC_BLOCK_REQUIRED_PRIMITIVES: Mapping[str, frozenset[str]] = MappingProxyType({
    "Banner": frozenset({"Button", "Card", "Column", "Icon", "Row", "Text"}),
    "Headline": frozenset({"Column", "Divider", "Row", "Text"}),
    "Prose": frozenset({"Column", "Text"}),
    "Facts": frozenset({"Column", "Row", "Text"}),
    "Collection": frozenset({"Card", "Column", "List", "Text"}),
    "Comparison": frozenset({"Card", "Column", "Row", "Text"}),
    "Form": frozenset({"Button", "CheckBox", "Column", "Row", "Text", "TextField"}),
    "Groups": frozenset({"Column", "Tabs", "Text"}),
    "Steps": frozenset({"Column", "Icon", "Row", "Text"}),
    "Timeline": frozenset({"Column", "Divider", "Icon", "Row", "Text"}),
    "Outcome": frozenset({"Button", "Card", "Column", "Icon", "Row", "Text"}),
    "Actions": frozenset({"Button", "Row", "Text"}),
    "Picture": frozenset({"Column", "Image", "Text"}),
    "Filters": frozenset({"ChoicePicker", "Column", "TextField"}),
    "Compose": frozenset({"Button", "Column", "Row", "Text", "TextField"}),
    "Conversation": frozenset({"Card", "Column", "List", "Text"}),
})

BASIC_BLOCK_SLOT_HINTS: Mapping[str, ComponentSlotHints] = MappingProxyType({
    "Facts": ComponentSlotHints(
        derived_label_slots=MappingProxyType({"labels": "values"}),
        numeric_as_string_slots=frozenset({"values"}),
    ),
    "Collection": ComponentSlotHints(
        derived_label_slots=MappingProxyType({"labels": "items"}),
        numeric_as_string_slots=frozenset({"items"}),
        array_template_slots=MappingProxyType({
            "items": (
                "template_path",
                "template_fields",
                "template_field_labels",
            ),
        }),
    ),
    "Comparison": ComponentSlotHints(
        derived_label_slots=MappingProxyType({"labels": "options"}),
        numeric_as_string_slots=frozenset({"options"}),
    ),
    "Form": ComponentSlotHints(
        derived_label_slots=MappingProxyType({
            "field_labels": "field_values",
            "numeric_labels": "numeric_values",
        }),
    ),
    "Groups": ComponentSlotHints(
        derived_label_slots=MappingProxyType({"group_titles": "group_bodies"}),
        numeric_as_string_slots=frozenset({"group_bodies"}),
    ),
    "Steps": ComponentSlotHints(
        derived_label_slots=MappingProxyType({"labels": "steps"}),
        numeric_as_string_slots=frozenset({"steps"}),
    ),
    "Timeline": ComponentSlotHints(
        derived_label_slots=MappingProxyType({"labels": "events"}),
        numeric_as_string_slots=frozenset({"events"}),
    ),
    "Actions": ComponentSlotHints(
        derived_label_slots=MappingProxyType({"labels": "actions"}),
    ),
    "Conversation": ComponentSlotHints(
        derived_label_slots=MappingProxyType({"senders": "messages"}),
        numeric_as_string_slots=frozenset({"messages"}),
    ),
})

__all__ = [
    "BASIC_BLOCK_MACROS",
    "BASIC_BLOCK_REQUIRED_PRIMITIVES",
    "BASIC_BLOCK_SLOT_HINTS",
    "actions",
    "banner",
    "collection",
    "comparison",
    "compose",
    "conversation",
    "facts",
    "filters",
    "form",
    "groups",
    "headline",
    "outcome",
    "picture",
    "prose",
    "steps",
    "timeline",
]
