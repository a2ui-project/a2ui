from simple_chat_text_only import load_system_prompt
from simple_chat_text_only.prompt import PROTOTYPE_DIR


def test_reads_the_prototype_documents_in_order():
    prompt = load_system_prompt()

    documents = prompt.split("\n\n---\n\n")
    assert documents[0].startswith("# Chat assistant in general")
    assert documents[1].startswith("# Just shining")
    landing_pages = sorted(
        p.name for p in (PROTOTYPE_DIR / "domain/landing_pages").glob("*.md")
    )
    # One document per landing page and product card, without the READMEs.
    assert len(documents) == 2 + 2 * (len(landing_pages) - 1)
    assert "README" not in prompt
