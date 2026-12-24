import json
from types import SimpleNamespace

import factory
import pytest

from stk_guardian_verificador.cli import main


@pytest.fixture
def run(capsys):
    """Run the CLI with --json and return (exit_code, report)."""

    def invoke(*args):
        code = main([str(a) for a in args] + ["--json"])
        return code, json.loads(capsys.readouterr().out)

    return invoke


@pytest.fixture
def book(tmp_path):
    """A healthy 5-record ledger in the service folder layout."""
    key = factory.Key()
    records = factory.ledger(5, key=key)
    folder = tmp_path / "data"
    folder.mkdir()
    factory.write_lines(folder / "ledger-v2.jsonl", records)
    ring = factory.write_json(tmp_path / "keyring.json", factory.keyring([(key, 1)]))
    return SimpleNamespace(key=key, records=records, folder=folder, ring=ring,
                           file=folder / "ledger-v2.jsonl", tmp=tmp_path)
