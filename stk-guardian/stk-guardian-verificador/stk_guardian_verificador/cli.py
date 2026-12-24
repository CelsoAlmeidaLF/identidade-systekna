"""Command line. Exit code: 0 valid, 1 invalid, 2 it was not possible to verify."""

from __future__ import annotations

import argparse
import json
import sys

from . import __version__
from .fetch import DEFAULT_TIMEOUT, fetch_point
from .ledger import verify_ledger
from .report import INVALID, NOT_VERIFIABLE, VALID, Invalid, Report, Unverifiable
from .seal import verify_seal

_TITLES = {VALID: "VÁLIDO", INVALID: "INVÁLIDO", NOT_VERIFIABLE: "NÃO VERIFICÁVEL"}


def _parser() -> argparse.ArgumentParser:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--json", action="store_true", help="saída em JSON")
    common.add_argument("--primeira-chave", metavar="KEY_ID", help="fixa a primeira chave do chaveiro")

    parser = argparse.ArgumentParser(
        prog="stk_guardian_verificador",
        description="Verificador independente do STK VPS Guardian. "
        "Saída: 0 válido, 1 inválido, 2 não foi possível verificar.",
    )
    parser.add_argument("--version", action="version", version=__version__)
    commands = parser.add_subparsers(dest="command", required=True)

    seal = commands.add_parser("selo", parents=[common], help="verifica um selo v1 ou v2")
    seal.add_argument("file", metavar="selo.json")
    seal.add_argument("--chaveiro", help="keyring.json (obrigatório para v2)")
    seal.add_argument("--key-id", help="chave que deveria ter assinado")
    seal.add_argument("--envelope", help="arquivo selado, para conferir o envelope_sha256")
    seal.add_argument("--chave-publica", help="PEM da chave pública (somente v1)")

    ledger = commands.add_parser("livro", parents=[common], help="verifica o livro inteiro")
    ledger.add_argument("source", metavar="pasta-ou-arquivo")
    ledger.add_argument("--chaveiro", help="keyring.json (obrigatório para v2)")
    ledger.add_argument("--checkpoint", help="checkpoint.json ou pasta de pontos guardados")
    ledger.add_argument("--chave-publica", help="PEM da chave pública do histórico v1")

    point = commands.add_parser("buscar-ponto", parents=[common], help="busca e guarda o último registro assinado")
    point.add_argument("--url", required=True, help="endereço do serviço (https://...)")
    point.add_argument("--destino", required=True, help="pasta dos pontos, fora do servidor")
    point.add_argument("--chaveiro", help="keyring.json local; sem ele, usa as chaves de /metadata")
    point.add_argument("--tempo-limite", type=float, default=DEFAULT_TIMEOUT, help="segundos por pedido")
    return parser


def _run(args: argparse.Namespace) -> Report:
    if args.command == "selo":
        return verify_seal(
            args.file, args.chaveiro, args.key_id, args.envelope, args.chave_publica, args.primeira_chave
        )
    if args.command == "livro":
        return verify_ledger(args.source, args.chaveiro, args.checkpoint, args.chave_publica, args.primeira_chave)
    if not 0 < args.tempo_limite <= 300:
        raise Unverifiable("bad_argument", "--tempo-limite deve estar entre 0 e 300 segundos")
    return fetch_point(args.url, args.destino, args.chaveiro, args.primeira_chave, args.tempo_limite)


def _print(report: Report) -> None:
    print(f"{_TITLES[report.result]}: {report.message}")
    if report.reason_code:
        print(f"  motivo: {report.reason_code}")
    for name, value in report.checks.items():
        print(f"  {name}: {value}")
    for name, value in report.details.items():
        if value is not None:
            print(f"  {name}: {value}")
    for warning in report.warnings:
        print(f"AVISO: {warning}")


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="backslashreplace")
    args = _parser().parse_args(argv)
    try:
        report = _run(args)
    except (Invalid, Unverifiable) as error:
        report = Report(error.result, error.message, error.code)
    except Exception as error:  # a crash must never look like a verdict (Python would exit 1)
        print(f"erro inesperado: {type(error).__name__}", file=sys.stderr)
        report = Report(NOT_VERIFIABLE, f"erro inesperado: {type(error).__name__}", "internal_error")
    try:
        if args.json:
            print(json.dumps(report.to_dict(), ensure_ascii=False, indent=2))
        else:
            _print(report)
        sys.stdout.flush()
    except OSError:  # closed pipe: the verdict was not delivered
        return 2
    return report.exit_code
