from uuid import UUID

from app.services.markdown_vault.stubs import (
    MANAGED_FILE_COMMENT,
    JournalStubInput,
    PersonStubInput,
    TagStubInput,
    build_journal_stub,
    build_person_stub,
    build_tag_stub,
)

PERSON_ID = UUID(int=1)
TAG_ID = UUID(int=2)
JOURNAL_ID = UUID(int=3)


def test_person_stub_shape():
    content = build_person_stub(PersonStubInput(person_id=PERSON_ID, name="Alice", nickname="Ali"))
    assert f"journiv_person_id: {PERSON_ID}" in content
    assert "journiv_managed: true" in content
    assert "type: person" in content
    assert "name: Alice" in content
    assert "nickname: Ali" in content
    assert content.count("# Alice") == 1
    assert MANAGED_FILE_COMMENT in content


def test_person_stub_omits_nickname_when_absent():
    content = build_person_stub(PersonStubInput(person_id=PERSON_ID, name="Alice"))
    assert "nickname" not in content


def test_tag_stub_shape():
    content = build_tag_stub(TagStubInput(tag_id=TAG_ID, name="family"))
    assert f"journiv_tag_id: {TAG_ID}" in content
    assert "type: tag" in content
    assert "name: family" in content
    assert "# family" in content
    assert MANAGED_FILE_COMMENT in content


def test_journal_stub_shape():
    content = build_journal_stub(JournalStubInput(journal_id=JOURNAL_ID, title="Personal"))
    assert f"journiv_journal_id: {JOURNAL_ID}" in content
    assert "type: journal" in content
    assert "title: Personal" in content
    assert "# Personal" in content
    assert MANAGED_FILE_COMMENT in content


def test_stub_frontmatter_is_well_formed():
    content = build_person_stub(PersonStubInput(person_id=PERSON_ID, name="Alice"))
    lines = content.split("\n")
    assert lines[0] == "---"
    assert "---" in lines[1:]


def test_stub_headings_are_literal_names():
    person = build_person_stub(PersonStubInput(person_id=UUID(int=1), name="A *B* [x](y)"))
    tag = build_tag_stub(TagStubInput(tag_id=UUID(int=2), name="two\nlines"))
    journal = build_journal_stub(JournalStubInput(journal_id=UUID(int=3), title="Trip #2"))
    assert "\n# A \\*B\\* \\[x\\](y)\n" in person
    assert "\n# two lines\n" in tag
    assert "\n# Trip \\#2\n" in journal
