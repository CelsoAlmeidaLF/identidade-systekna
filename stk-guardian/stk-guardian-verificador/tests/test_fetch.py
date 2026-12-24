import json
import stat
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import factory
import pytest


class Fake:
    """Local server whose answers the test changes between runs."""

    def __init__(self):
        self.routes = {}
        self.delay = 0.0
        self.drip = 0.0
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                time.sleep(fake.delay)
                status, body, headers = fake.routes.get(self.path, (404, b"", {}))
                self.send_response(status)
                for name, value in headers.items():
                    self.send_header(name, value)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                if not fake.drip:
                    self.wfile.write(body)
                    return
                try:
                    for byte in body:
                        self.wfile.write(bytes([byte]))
                        time.sleep(fake.drip)
                except OSError:
                    pass  # the client gave up, which is the point of the test

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def serve(self, path, document, status=200, headers=None):
        body = document if isinstance(document, bytes) else json.dumps(document).encode()
        self.routes[path] = (status, body, headers or {})

    def checkpoint(self, document):
        self.serve("/api/v2/guardian/ledger/checkpoint", document)

    def metadata(self, ring):
        self.serve("/api/v2/guardian/metadata", {"service": "g", "ledger_id": ring["ledger_id"], "keys": ring["keys"]})


@pytest.fixture
def world(tmp_path):
    fake = Fake()
    key = factory.Key()
    records = factory.ledger(5, key=key)
    fake.metadata(factory.keyring([(key, 1)]))
    fake.checkpoint(factory.point_of(key, records, 3))
    yield fake, key, records, tmp_path / "pontos"
    fake.server.shutdown()
    fake.server.server_close()


def fetch(run, fake, destination, *extra):
    return run("buscar-ponto", "--url", fake.url, "--destino", destination, *extra)


def saved(destination):
    return sorted(p.name for p in destination.glob("ponto-*.json"))


def test_stores_with_mode_600_and_is_idempotent(run, world):
    fake, key, records, destination = world
    code, report = fetch(run, fake, destination)
    assert code == 0, report
    name = "ponto-0000000000000003-20261223T180000000Z.json"
    assert saved(destination) == [name]
    assert stat.S_IMODE((destination / name).stat().st_mode) == 0o600
    assert fetch(run, fake, destination)[0] == 0
    fake.checkpoint(factory.point_of(key, records, 5))
    assert fetch(run, fake, destination)[0] == 0
    assert len(saved(destination)) == 2
    assert not list(destination.glob(".tmp-*"))


def test_stored_points_verify_the_ledger(run, world, tmp_path):
    fake, key, records, destination = world
    fetch(run, fake, destination)
    ledger = factory.write_lines(tmp_path / "l.jsonl", records)
    ring = factory.write_json(tmp_path / "k.json", factory.keyring([(key, 1)]))
    assert run("livro", ledger, "--chaveiro", ring, "--checkpoint", destination)[0] == 0


@pytest.mark.parametrize("document,reason", [
    (lambda key, records: factory.point_of(key, records, 2), "sequence_rollback"),
    (lambda key, records: factory.checkpoint(key, 3, "d" * 64), "record_hash_changed"),
    (lambda key, records: {**factory.point_of(key, records, 5),
                           "signature_b64": records[0]["signature_b64"]}, "bad_signature"),
    (lambda key, records: factory.point_of(factory.Key(), records, 5), "unknown_key"),
    (lambda key, records: {"payload": {**factory.point_of(key, records, 5)["payload"], "sequence": 9},
                           "signature_b64": factory.point_of(key, records, 5)["signature_b64"]}, "bad_signature"),
])
def test_refusals_keep_previous_points(run, world, document, reason):
    fake, key, records, destination = world
    fetch(run, fake, destination)
    before = saved(destination)
    fake.checkpoint(document(key, records))
    code, report = fetch(run, fake, destination)
    assert (code, report["reason_code"]) == (1, reason)
    assert saved(destination) == before


def test_new_ledger_id_is_refused(run, world):
    fake, key, records, destination = world
    fetch(run, fake, destination)
    other = "11111111-2222-3333-4444-555555555555"
    fake.metadata(factory.keyring([(key, 1)], ledger_id=other))
    fake.checkpoint(factory.point_of(key, records, 5, ledger_id=other))
    assert fetch(run, fake, destination)[1]["reason_code"] == "ledger_id_changed"


def test_replaced_key_chain_is_refused(run, world):
    fake, _, records, destination = world
    fetch(run, fake, destination)
    intruder = factory.Key()
    fake.metadata(factory.keyring([(intruder, 1)]))
    fake.checkpoint(factory.point_of(intruder, records, 5))
    assert fetch(run, fake, destination)[1]["reason_code"] == "first_key_changed"


def test_pinned_key_and_local_keyring(run, world, tmp_path):
    fake, key, _, destination = world
    assert fetch(run, fake, destination, "--primeira-chave", factory.Key().key_id)[0] == 1
    assert saved(destination) == []
    ring = factory.write_json(tmp_path / "k.json", factory.keyring([(key, 1)]))
    del fake.routes["/api/v2/guardian/metadata"]
    code, report = fetch(run, fake, destination, "--chaveiro", ring, "--primeira-chave", key.key_id)
    assert code == 0 and report["warnings"] == []


def test_empty_ledger_point(run, world):
    fake, key, records, destination = world
    fake.checkpoint(factory.point_of(key, records, 0))
    assert fetch(run, fake, destination)[0] == 0


def test_redirect_is_not_followed(run, world):
    fake, _, _, destination = world
    fake.serve("/api/v2/guardian/ledger/checkpoint", b"", 302, {"Location": "/outro"})
    code, report = fetch(run, fake, destination)
    assert (code, report["reason_code"]) == (2, "http_status")


def test_size_timeout_and_network_limits(run, world):
    fake, _, _, destination = world
    fake.checkpoint(b"x" * 20000)
    assert fetch(run, fake, destination)[1]["reason_code"] == "too_large"
    fake.delay = 1.0
    assert fetch(run, fake, destination, "--tempo-limite", "0.2")[1]["reason_code"] == "timeout"
    assert run("buscar-ponto", "--url", "http://127.0.0.1:1", "--destino", destination)[0] == 2
    assert saved(destination) == []


@pytest.mark.parametrize("url", [
    "http://example.com", "http://127.0.0.1.example.com", "ftp://localhost", "https://u:p@localhost",
    "https://localhost?x=1", "https://localhost:abc",
])
def test_unsafe_urls(run, tmp_path, url):
    assert run("buscar-ponto", "--url", url, "--destino", tmp_path / "p")[0] == 2


def test_corrupted_stored_point_stops(run, world):
    fake, _, _, destination = world
    fetch(run, fake, destination)
    (destination / saved(destination)[0]).write_text("{}")
    code, report = fetch(run, fake, destination)
    assert (code, report["reason_code"]) == (2, "stored_data")


def test_total_time_limit_also_bounds_a_slow_body(run, world):
    fake, _, _, destination = world
    fake.drip = 0.05  # each byte arrives in time, the whole answer does not
    started = time.monotonic()
    code, report = fetch(run, fake, destination, "--tempo-limite", "0.5")
    assert (code, report["reason_code"]) == (2, "timeout")
    assert time.monotonic() - started < 5


def test_extra_public_fields_in_metadata_are_ignored(run, world):
    fake, key, _, destination = world
    ring = factory.keyring([(key, 1)])
    ring["keys"][0]["status"] = "active"
    fake.metadata(ring)
    assert fetch(run, fake, destination)[0] == 0
