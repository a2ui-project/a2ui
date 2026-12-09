from simple_chat_text_only import ChatMessage, contents_of


def roles(contents):
    return [content["role"] for content in contents]


def texts_of(content):
    return [part["text"] for part in content["parts"]]


def test_alternates_user_and_model_turns():
    contents = contents_of([
        ChatMessage("user", "hi"),
        ChatMessage("model", "Hello"),
        ChatMessage("user", "a dishwasher"),
    ])

    assert roles(contents) == ["user", "model", "user"]


def test_asks_to_continue_an_answer_paused_with_nothing_added():
    contents = contents_of(
        [ChatMessage("user", "hi"), ChatMessage("model", "Hel", interrupted=True)]
    )

    assert roles(contents) == ["user", "model", "user"]
    (note,) = texts_of(contents[-1])
    assert "Continue" in note


def test_merges_added_context_into_one_turn_after_a_note():
    contents = contents_of([
        ChatMessage("user", "hi"),
        ChatMessage("model", "Hel", interrupted=True),
        ChatMessage("user", "45 cm"),
        ChatMessage("user", "two people"),
    ])

    assert roles(contents) == ["user", "model", "user"]
    added = texts_of(contents[-1])
    assert len(added) == 3
    assert "stopped" in added[0]
    assert added[1:] == ["45 cm", "two people"]


def test_skips_an_answer_nothing_was_written_to():
    contents = contents_of([ChatMessage("user", "hi"), ChatMessage("model", "")])

    assert roles(contents) == ["user"]
