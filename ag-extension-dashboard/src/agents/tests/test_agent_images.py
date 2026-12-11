"""
The agent images: each ships every local module its service imports (a missing one only
fails when the container starts in production), and each runs as an unprivileged user.
"""
import ast
from pathlib import Path

import pytest

AGENTS = Path(__file__).resolve().parent.parent
IMAGES = [("Dockerfile.agent-zero", "main.py"), ("Dockerfile.crew-ai", "crew_main.py")]


def local_imports(entry: Path) -> set:
    """Files under src/agents that `entry` imports, directly or through them."""
    found, todo = set(), [entry]
    while todo:
        module = todo.pop()
        for node in ast.walk(ast.parse(module.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Import):
                names = [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                names = [node.module]
            elif isinstance(node, ast.ImportFrom) and node.level > 0:
                base = module.parent
                for _ in range(node.level - 1):
                    base = base.parent
                names = [str((base / (node.module or "").replace(".", "/")).relative_to(AGENTS)).replace("/", ".")]
            else:
                continue
            for name in names:
                path = AGENTS / name.replace(".", "/")
                for candidate in (path.with_suffix(".py"), path / "__init__.py"):
                    if candidate.is_file() and candidate not in found:
                        found.add(candidate)
                        todo.append(candidate)
    return {str(path.relative_to(AGENTS)) for path in found}


def instructions(dockerfile: str):
    """(instruction, argument) pairs, with continuation lines joined and comments dropped."""
    text = (AGENTS / dockerfile).read_text(encoding="utf-8").replace("\\\n", " ")
    for line in text.splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            word, _, rest = line.partition(" ")
            yield word.upper(), rest.strip()


def copied(dockerfile: str) -> list:
    sources = []
    for word, rest in instructions(dockerfile):
        if word == "COPY":
            parts = [p for p in rest.split() if not p.startswith("--")]
            sources += [p.rstrip("/") for p in parts[:-1]]
    return sources


@pytest.mark.parametrize("dockerfile, entry", IMAGES)
def test_every_imported_local_module_is_copied(dockerfile, entry):
    sources = copied(dockerfile)
    assert entry in sources
    needed = local_imports(AGENTS / entry)
    assert "agent_security.py" in needed  # The guard itself must see the shared module.
    missing = [path for path in needed
               if path not in sources and not any(path.startswith(source + "/") for source in sources)]
    assert missing == [], f"{dockerfile} does not copy {missing}"


@pytest.mark.parametrize("dockerfile, entry", IMAGES)
def test_the_service_runs_as_an_unprivileged_user(dockerfile, entry):
    users = [rest for word, rest in instructions(dockerfile) if word == "USER"]
    assert users, f"{dockerfile} never leaves root"
    assert users[-1].split(":")[0] not in ("root", "0")
