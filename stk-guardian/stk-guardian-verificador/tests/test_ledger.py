import json

import factory
import pytest


def check(run, book, *extra):
    return run("livro", book.folder, "--chaveiro", book.ring, *extra)


def point(book, sequence, records=None, key=None, **kwargs):
    document = factory.point_of(key or book.key, records or book.records, sequence, **kwargs)
    return factory.write_json(book.tmp / "checkpoint.json", document)


def test_intact_without_checkpoint_states_the_limit(run, book):
    code, report = check(run, book)
    assert code == 0 and report["details"]["records"] == 5
    assert any("corte no final" in w for w in report["warnings"])


def test_file_argument(run, book):
    assert run("livro", book.file, "--chaveiro", book.ring)[0] == 0


@pytest.mark.parametrize("mutate,sequence,reason", [
    (lambda r: r.pop(2), 3, "sequence_mismatch"),
    (lambda r: r.__setitem__(slice(1, 3), [r[2], r[1]]), 2, "sequence_mismatch"),
    (lambda r: r[3]["payload"].__setitem__("envelope_sha256", "0" * 64), 4, "record_hash_mismatch"),
    (lambda r: r[1].__setitem__("record_hash", "a" * 64), 2, "record_hash_mismatch"),
    (lambda r: r[1].__setitem__("signature_b64", r[0]["signature_b64"]), 2, "bad_signature"),
])
def test_tampering_reports_first_divergence(run, book, mutate, sequence, reason):
    records = json.loads(json.dumps(book.records))
    mutate(records)
    factory.write_lines(book.file, records)
    code, report = check(run, book)
    assert code == 1
    assert (report["details"]["first_divergent_sequence"], report["reason_code"]) == (sequence, reason)


def test_rechained_record_is_caught_by_the_chain(run, book):
    records = json.loads(json.dumps(book.records))
    records[2] = factory.seal(book.key, 3, records[1]["record_hash"], guardian_service_id="trocado")
    factory.write_lines(book.file, records)
    report = check(run, book)[1]
    assert (report["details"]["first_divergent_sequence"], report["reason_code"]) == (4, "chain_broken")


def test_cut_at_the_end_needs_the_checkpoint(run, book):
    saved = point(book, 5)
    factory.write_lines(book.file, book.records[:3])
    assert check(run, book)[0] == 0
    code, report = check(run, book, "--checkpoint", saved)
    assert (code, report["reason_code"]) == (1, "ledger_truncated")
    assert report["details"]["first_divergent_sequence"] == 4
    assert report["details"]["checkpoint_status"] == "mismatch"


def test_empty_file(run, book):
    saved = point(book, 5)
    book.file.write_bytes(b"")
    assert check(run, book)[0] == 2
    assert check(run, book, "--checkpoint", saved)[0] == 1
    assert check(run, book, "--checkpoint", point(book, 0))[0] == 0


def test_missing_ledger(run, book):
    saved = point(book, 5)
    book.file.unlink()
    assert check(run, book)[0] == 2
    assert check(run, book, "--checkpoint", saved)[0] == 1


@pytest.mark.parametrize("sequence,status", [(3, "behind"), (5, "match"), (0, "behind")])
def test_checkpoint_behind_and_equal(run, book, sequence, status):
    code, report = check(run, book, "--checkpoint", point(book, sequence))
    assert (code, report["details"]["checkpoint_status"]) == (0, status)


def test_checkpoint_divergent(run, book):
    saved = factory.write_json(book.tmp / "c.json", factory.checkpoint(book.key, 3, "c" * 64))
    code, report = check(run, book, "--checkpoint", saved)
    assert (code, report["reason_code"], report["details"]["first_divergent_sequence"]) == (1, "checkpoint_mismatch", 3)


@pytest.mark.parametrize("document", [
    lambda b: factory.point_of(factory.Key(), b.records, 5),
    lambda b: factory.point_of(b.key, b.records, 5, ledger_id="00000000-0000-0000-0000-000000000000"),
    lambda b: {**factory.point_of(b.key, b.records, 5), "signature_b64": b.records[0]["signature_b64"]},
    lambda b: {"payload": {}},
])
def test_bad_checkpoint(run, book, document):
    saved = factory.write_json(book.tmp / "c.json", document(book))
    assert check(run, book, "--checkpoint", saved)[0] == 1


def test_duplicate_nonce(run, book):
    records = book.records[:4] + [
        factory.seal(book.key, 5, book.records[3]["record_hash"], nonce=book.records[0]["payload"]["nonce"])
    ]
    factory.write_lines(book.file, records)
    report = check(run, book)[1]
    assert (report["reason_code"], report["details"]["first_divergent_sequence"]) == ("duplicate_nonce", 5)


@pytest.mark.parametrize("tail,reason", [
    (b'{"payload":{},"payload":{}}\n', "duplicate_key"),
    (b'{"payload":1}\n', "format"),
    (b"\n", "format"),
    (b'{"a":"' + b"x" * 200_000 + b'"}\n', "line_too_long"),
    (b'{"payload"', "truncated_line"),
])
def test_hostile_lines(run, book, tail, reason):
    with book.file.open("ab") as handle:
        handle.write(tail)
    code, report = check(run, book)
    assert (code, report["reason_code"], report["details"]["first_divergent_sequence"]) == (1, reason, 6)


def test_non_ascii_field(run, book):
    records = book.records[:4] + [factory.seal(book.key, 5, book.records[3]["record_hash"], guardian_service_id="é")]
    factory.write_lines(book.file, records)
    assert check(run, book)[1]["reason_code"] == "format"


def rotated(book, start=4, **ring_args):
    new = factory.Key()
    records = factory.ledger(5, key_for=lambda s: new if s >= start else book.key)
    factory.write_lines(book.file, records)
    factory.write_json(book.tmp / "keyring.json", factory.keyring([(book.key, 1), (new, start)], **ring_args))
    return new, records


def test_authorized_rotation(run, book):
    new, records = rotated(book)
    assert check(run, book)[0] == 0
    assert check(run, book, "--primeira-chave", book.key.key_id)[0] == 0
    assert check(run, book, "--checkpoint", point(book, 5, records, new))[0] == 0
    # old head signed by the newer key is fine; a replaced key signing a newer head is not
    assert check(run, book, "--checkpoint", point(book, 2, records, new))[0] == 0
    assert check(run, book, "--checkpoint", point(book, 5, records))[1]["reason_code"] == "key_out_of_range"


def test_unauthorized_rotation(run, book):
    rotated(book, signers={1: factory.Key()})
    code, report = check(run, book)
    assert (code, report["reason_code"]) == (1, "key_not_authorized")


def test_key_outside_its_interval(run, book):
    new = factory.Key()
    factory.write_json(book.tmp / "keyring.json", factory.keyring([(book.key, 1), (new, 4)]))
    report = check(run, book)[1]
    assert (report["reason_code"], report["details"]["first_divergent_sequence"]) == ("key_out_of_range", 4)
    factory.write_lines(book.file, factory.ledger(5, key_for=lambda s: new if s >= 3 else book.key))
    assert check(run, book)[1]["details"]["first_divergent_sequence"] == 3


def test_checkpoint_folder_detects_rewrite(run, book, tmp_path):
    folder = tmp_path / "pontos"
    folder.mkdir()
    factory.write_json(folder / "ponto-0000000000000002-20261223T180000000Z.json",
                       factory.point_of(book.key, book.records, 2))
    assert check(run, book, "--checkpoint", folder)[0] == 0
    # same length, every signature genuine, different content: only the stored point can tell
    rewritten, head = [], factory.ZEROS
    for sequence in range(1, 6):
        rewritten.append(factory.seal(book.key, sequence, head, guardian_service_id="outro"))
        head = rewritten[-1]["record_hash"]
    factory.write_lines(book.file, rewritten)
    assert check(run, book)[0] == 0
    code, report = check(run, book, "--checkpoint", folder)
    assert (code, report["reason_code"]) == (1, "checkpoint_mismatch")


def test_history_inside_the_folder(run, book):
    old = factory.Key()
    (book.folder / "historico").mkdir()
    history = book.folder / "historico" / "guardian-ledger-v1.jsonl"
    lines = factory.ledger_v1(old, 3)
    factory.write_lines(history, lines)
    code, report = check(run, book)
    assert code == 0 and report["details"]["history_v1"]["signature"] == "not_verifiable"
    assert run("livro", history)[0] == 2
    (book.tmp / "old.pub.txt").write_text(old.pem)
    assert run("livro", history, "--chave-publica", book.tmp / "old.pub.txt")[0] == 0
    del lines[1]
    factory.write_lines(history, lines)
    code, report = check(run, book)
    assert (code, report["details"]["first_divergent_sequence"]) == (1, 2)


def test_usage_and_human_output(run, book, capsys):
    from stk_guardian_verificador.cli import main

    with pytest.raises(SystemExit) as error:
        main(["livro"])
    assert error.value.code == 2
    assert main(["livro", str(book.folder), "--chaveiro", book.ring]) == 0
    assert capsys.readouterr().out.startswith("VÁLIDO: Livro íntegro")
