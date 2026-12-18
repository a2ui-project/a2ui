# Catalog Skill Generator

Generates freestanding dev-time A2UI JSON skills from A2UI catalog schemas so external teams can author new A2UI JSON payloads or adapt existing payloads from older protocol versions or other catalogs.

Each checked-in catalog skill is written inside its catalog folder next to `catalog.json` (`<catalog-dir>/skills/<skill-name>/SKILL.md`), keeping external partner-facing skills co-located with their catalog schema rather than in the repository's top-level `skills/` directory.

## Usage

Regenerate all checked-in catalog skills registered in [`catalog_skills.json`](catalog_skills.json):

```bash
uv run --package a2ui-agent-sdk python tools/catalog_skills/generate_catalog_skills.py
```

Verify checked-in skills are in sync with the current protocol and catalog schemas (enforced in CI by `.github/workflows/validate_skills.yml`):

```bash
uv run --package a2ui-agent-sdk python tools/catalog_skills/generate_catalog_skills.py --check
```

Generate a freestanding skill for any catalog JSON file in standalone mode:

```bash
uv run --package a2ui-agent-sdk python tools/catalog_skills/generate_catalog_skills.py \
  --catalog catalogs/basic/v1/catalog.json \
  --output-dir /tmp/my_skills
```

## Adding a Catalog to Sync Checks

Add an entry to [`catalog_skills.json`](catalog_skills.json):

```json
{
  "name": "a2ui-my-catalog",
  "catalog": "catalogs/my_catalog/v1/catalog.json",
  "description": "Author and migrate A2UI v1.0 JSON payloads for My Catalog.",
  "examples": ["catalogs/my_catalog/v1/examples/example.json"]
}
```

Then run the generator and add `<catalog-dir>/skills` to `skills_lint.yaml` so `skills_lint` validates the generated skill in CI.

## Tests

```bash
uv run --package a2ui-agent-sdk python -m unittest discover -s tools/catalog_skills/tests
```
