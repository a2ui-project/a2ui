# Python SDKs

## Documentation

- [Developer Guide: Extending A2UI with the Public APIs](extending_a2ui.md): How to build third-party A2UI extensions using `commit_or_validate_messages`, `MacroExpander`, `@experimental` `CatalogSchemaInspector`, and optional ADK UI callback hooks.
- [A2A Agent Development Guide](a2ui_agent/agent_development.md): Building AI agents with `a2ui-agent-sdk`.

## Detect non-released changes

To check if there are new changes after [last release](https://pypi.org/project/a2ui-agent-sdk/#history), run the command from any directory:

```bash
export LAST_RELEASE_TIME=$(curl -s "https://pypi.org/pypi/a2ui-agent-sdk/json" | python3 -c "
import sys, json
d = json.load(sys.stdin)
v = d['info']['version']
print(max(f['upload_time_iso_8601'] for f in d['releases'][v]))
")

echo "LAST_RELEASE_TIME=$LAST_RELEASE_TIME"

curl -s "https://api.github.com/repos/a2ui-project/a2ui/commits?path=python&since=$LAST_RELEASE_TIME"
```

The command will return an empty list if no changes are related to the Python SDKs, otherwise, it returns a list of commits.
