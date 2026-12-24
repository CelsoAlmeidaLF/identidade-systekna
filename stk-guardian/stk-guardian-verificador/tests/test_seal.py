import copy
import hashlib

import factory
import pytest


@pytest.fixture
def seal_case(tmp_path):
    key = factory.Key()
    record = factory.seal(key, 1, factory.ZEROS, envelope_sha256=hashlib.sha256(b"conteudo").hexdigest())
    ring = factory.write_json(tmp_path / "keyring.json", factory.keyring([(key, 1)]))

    def save(document, name="selo.json"):
        return factory.write_json(tmp_path / name, document)

    return key, record, ring, save, tmp_path


def test_valid_v2_warns_about_presence_and_key_origin(run, seal_case):
    key, record, ring, save, _ = seal_case
    code, report = run("selo", save(record), "--chaveiro", ring)
    assert (code, report["result"]) == (0, "valid")
    assert report["checks"]["signature"] == "pass"
    assert report["checks"]["in_ledger"] == "not_checked"
    assert any("NÃO confirmada" in w for w in report["warnings"])
    assert any("presença no livro" in w for w in report["warnings"])


def test_pinned_first_key(run, seal_case):
    key, record, ring, save, _ = seal_case
    code, report = run("selo", save(record), "--chaveiro", ring, "--primeira-chave", key.key_id)
    assert code == 0 and not any("NÃO confirmada" in w for w in report["warnings"])
    code, report = run("selo", save(record), "--chaveiro", ring, "--primeira-chave", factory.Key().key_id)
    assert (code, report["reason_code"]) == (1, "first_key_mismatch")


def test_key_id_and_envelope(run, seal_case):
    key, record, ring, save, tmp = seal_case
    good, bad = tmp / "a.envc", tmp / "b.envc"
    good.write_bytes(b"conteudo")
    bad.write_bytes(b"outro")
    path = save(record)
    code, report = run("selo", path, "--chaveiro", ring, "--key-id", key.key_id, "--envelope", good)
    assert code == 0 and report["checks"]["envelope"] == "pass"
    assert run("selo", path, "--chaveiro", ring, "--envelope", bad)[1]["reason_code"] == "envelope_mismatch"
    assert run("selo", path, "--chaveiro", ring, "--key-id", factory.Key().key_id)[0] == 1
    assert run("selo", path, "--chaveiro", ring, "--envelope", tmp / "nao-existe")[0] == 2


@pytest.mark.parametrize("field,value,reason", [
    ("guardian_did", "did:web:outro", "record_hash_mismatch"),
    ("ledger_sequence", "1", "format"),
    ("ledger_sequence", True, "format"),
    ("guardian_service_id", "serviço", "format"),
    ("nonce", "curto", "format"),
    ("origin", "operator", "format"),
    ("extra", 1, "format"),
])
def test_altered_payload(run, seal_case, field, value, reason):
    _, record, ring, save, _ = seal_case
    record = copy.deepcopy(record)
    record["payload"][field] = value
    code, report = run("selo", save(record), "--chaveiro", ring)
    assert (code, report["reason_code"]) == (1, reason)


def test_altered_hash_and_signature(run, seal_case):
    key, record, ring, save, _ = seal_case
    assert run("selo", save({**record, "record_hash": "f" * 64}), "--chaveiro", ring)[1]["reason_code"] == "record_hash_mismatch"
    forged = {**record, "signature_b64": factory.Key().sign(factory.canonical(record["payload"]))}
    code, report = run("selo", save(forged), "--chaveiro", ring)
    assert (code, report["reason_code"], report["checks"]["signature"]) == (1, "bad_signature", "fail")
    assert run("selo", save({**record, "signature_b64": "!!!"}), "--chaveiro", ring)[0] == 1


@pytest.mark.parametrize("raw", [
    b'{"payload":{},"payload":{},"record_hash":"","signature_b64":""}',
    b"nao e json", b"[" * 100000, b"\xff\xfe", b'{"payload":1.5}', b"x" * 70000,
])
def test_hostile_files_are_invalid_never_crash(run, seal_case, raw):
    _, _, ring, _, tmp = seal_case
    (tmp / "h.json").write_bytes(raw)
    code, report = run("selo", tmp / "h.json", "--chaveiro", ring)
    assert code == 1 and report["reason_code"] != "internal_error"


def test_cannot_verify(run, seal_case):
    _, record, ring, save, tmp = seal_case
    path = save(record)
    assert run("selo", path)[0] == 2
    assert run("selo", tmp / "nada.json", "--chaveiro", ring)[0] == 2
    other = factory.write_json(tmp / "other.json", factory.keyring([(factory.Key(), 1)]))
    code, report = run("selo", path, "--chaveiro", other)
    assert (code, report["reason_code"]) == (2, "unknown_key")


def test_v1_without_key_is_never_valid(run, tmp_path):
    key = factory.Key()
    line = factory.ledger_v1(key, 1)[0]
    for document in (line, line["seal"], {"legacy": True, "record": line["seal"]}):
        code, report = run("selo", factory.write_json(tmp_path / "v1.json", document))
        assert (code, report["result"], report["checks"]["record_hash"]) == (2, "not_verifiable", "pass")


def test_v1_with_public_key(run, tmp_path):
    key = factory.Key()
    line = factory.ledger_v1(key, 1)[0]
    path = factory.write_json(tmp_path / "v1.json", line)
    (tmp_path / "pub.pem.txt").write_text(key.pem)
    (tmp_path / "other.pem.txt").write_text(factory.Key().pem)
    assert run("selo", path, "--chave-publica", tmp_path / "pub.pem.txt")[0] == 0
    assert run("selo", path, "--chave-publica", tmp_path / "other.pem.txt")[0] == 1
    line["seal"]["client_did"] = "did:key:outro"
    assert run("selo", factory.write_json(tmp_path / "v1.json", line))[0] == 1
