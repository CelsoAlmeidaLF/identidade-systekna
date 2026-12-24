"""Verification outcome shared by every command."""

from __future__ import annotations

from dataclasses import dataclass, field

VALID = "valid"
INVALID = "invalid"
NOT_VERIFIABLE = "not_verifiable"

EXIT_CODES = {VALID: 0, INVALID: 1, NOT_VERIFIABLE: 2}


class VerifierError(Exception):
    """Base error. `result` decides the exit code."""

    result = INVALID

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class Invalid(VerifierError):
    """The evidence was read and it does not hold."""


class Unverifiable(VerifierError):
    """It was not possible to reach a conclusion (missing file, key, network)."""

    result = NOT_VERIFIABLE


@dataclass
class Report:
    result: str
    message: str
    reason_code: str | None = None
    checks: dict[str, str] = field(default_factory=dict)
    details: dict[str, object] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)

    @property
    def exit_code(self) -> int:
        return EXIT_CODES[self.result]

    def to_dict(self) -> dict[str, object]:
        return {
            "result": self.result,
            "exit_code": self.exit_code,
            "reason_code": self.reason_code,
            "message": self.message,
            "checks": self.checks,
            "details": self.details,
            "warnings": self.warnings,
        }
