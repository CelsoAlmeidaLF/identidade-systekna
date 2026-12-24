"""The 5 real v1 records of the current installation, strictly read only."""

import hashlib
from pathlib import Path

import pytest

REAL = (Path(__file__).resolve().parents[2]
        / "stk-api-vps-guardian/src/Stk.Api.VpsGuardian/App_Data/guardian-ledger.jsonl")
SHA256 = "c10f8281962bb22aafb4d405faaa26b86a3892320f7ccf0061740fc1f4970424"


@pytest.mark.skipif(not REAL.is_file(), reason="livro v1 real indisponível")
def test_real_records(run):
    assert hashlib.sha256(REAL.read_bytes()).hexdigest() == SHA256
    code, report = run("livro", REAL)
    assert (code, report["result"]) == (2, "not_verifiable")
    assert report["details"]["history_v1"] == {
        "records": 5, "record_hash_ok": True, "chain_ok": True, "signature": "not_verifiable"}
    assert hashlib.sha256(REAL.read_bytes()).hexdigest() == SHA256
