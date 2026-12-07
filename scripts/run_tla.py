#!/usr/bin/env python3
"""
TLA+ Model Checking Runner for model-intelligence-mcp.

Resolves immutable tla2tools v1.7.4 JAR via:
  1. $TLA2TOOLS_JAR
  2. $HOME/.local/share/tla/tla2tools-v1.7.4.jar
  3. /usr/local/share/tla/tla2tools-v1.7.4.jar

Verifies exact SHA256 digest before running TLC.
Asserts exit code 0 + 0 dead actions (-coverage 1) on every *_Fixed.cfg,
and exit code 12 + exact expected safety invariant violation on every *_Buggy*.cfg.
"""

from __future__ import annotations

import hashlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path

EXPECTED_JAR_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"

REPO_ROOT = Path(__file__).resolve().parent.parent
TLA_DIR = REPO_ROOT / "formal" / "tla"


@dataclass(frozen=True)
class ModelRun:
    spec: str
    cfg: str
    expected_rc: int
    expected_invariant: str | None  # None for passing Fixed models


MODEL_RUNS: tuple[ModelRun, ...] = (
    ModelRun(
        spec="CacheRefreshSingleFlight.tla",
        cfg="CacheRefreshSingleFlight_Fixed.cfg",
        expected_rc=0,
        expected_invariant=None,
    ),
    ModelRun(
        spec="CacheRefreshSingleFlight.tla",
        cfg="CacheRefreshSingleFlight_BuggyStampede.cfg",
        expected_rc=12,
        expected_invariant="AtMostOneConcurrentFetch",
    ),
    ModelRun(
        spec="CacheRefreshSingleFlight.tla",
        cfg="CacheRefreshSingleFlight_BuggyStaleOverwrite.cfg",
        expected_rc=12,
        expected_invariant="NoStaleEpochOverwrite",
    ),
    ModelRun(
        spec="CacheRefreshSingleFlight.tla",
        cfg="CacheRefreshSingleFlight_BuggyInFlightLeak.cfg",
        expected_rc=12,
        expected_invariant="InFlightMatchesActiveFetch",
    ),
    ModelRun(
        spec="CacheRefreshSingleFlight.tla",
        cfg="CacheRefreshSingleFlight_BuggyStaleJoin.cfg",
        expected_rc=12,
        expected_invariant="NoStaleInFlightJoin",
    ),
    ModelRun(
        spec="FileCacheAtomicPersistence.tla",
        cfg="FileCacheAtomicPersistence_Fixed.cfg",
        expected_rc=0,
        expected_invariant=None,
    ),
    ModelRun(
        spec="FileCacheAtomicPersistence.tla",
        cfg="FileCacheAtomicPersistence_BuggyTornWrite.cfg",
        expected_rc=12,
        expected_invariant="ReaderNeverSeesTornWrite",
    ),
    ModelRun(
        spec="FileCacheAtomicPersistence.tla",
        cfg="FileCacheAtomicPersistence_BuggyTempCollision.cfg",
        expected_rc=12,
        expected_invariant="DiskNeverPartial",
    ),
    ModelRun(
        spec="FileCacheAtomicPersistence.tla",
        cfg="FileCacheAtomicPersistence_BuggyTempLeak.cfg",
        expected_rc=12,
        expected_invariant="NoOrphanedTempFile",
    ),
)


def resolve_tla_jar() -> Path:
    candidates: list[Path] = []
    env_jar = os.environ.get("TLA2TOOLS_JAR")
    if env_jar:
        candidates.append(Path(env_jar))
    candidates.append(Path.home() / ".local" / "share" / "tla" / "tla2tools-v1.7.4.jar")
    candidates.append(Path("/usr/local/share/tla/tla2tools-v1.7.4.jar"))

    for path in candidates:
        if path.is_file():
            return path

    searched = ", ".join(str(p) for p in candidates)
    raise FileNotFoundError(
        f"Immutable tla2tools-v1.7.4.jar not found. Searched: {searched}"
    )


def verify_sha256(jar_path: Path) -> str:
    h = hashlib.sha256()
    with jar_path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    digest = h.hexdigest()
    if digest != EXPECTED_JAR_SHA256:
        raise RuntimeError(
            f"SHA256 mismatch for {jar_path}:\n"
            f"  expected: {EXPECTED_JAR_SHA256}\n"
            f"  actual:   {digest}"
        )
    return digest


def resolve_java() -> str:
    env_java = os.environ.get("JAVA_BIN")
    if env_java and Path(env_java).is_file():
        return env_java
    found = shutil.which("java")
    if found:
        return found
    local_java = Path.home() / ".local" / "bin" / "java"
    if local_java.is_file():
        return str(local_java)
    raise FileNotFoundError("Java runtime not found in PATH or $HOME/.local/bin/java")


def extract_action_coverage(output: str) -> tuple[list[tuple[str, int, int]], list[str]]:
    """
    Parse TLC `-coverage 1` action coverage report.
    Format: `<ActionName line X, col Y to line Z, col W of module M>: <distinct>:<total>`
    Returns (all_actions, dead_actions) where a dead action has total_hits == 0.
    """
    actions: list[tuple[str, int, int]] = []
    dead: list[str] = []
    in_coverage = False
    action_line = re.compile(r"^<(\w+)\s+line\s+\d+.*?>:\s*(\d+):(\d+)\s*$")

    for raw_line in output.splitlines():
        line = raw_line.strip()
        if "The coverage statistics at" in line:
            in_coverage = True
            actions = []
            dead = []
            continue
        if in_coverage and line.startswith("End of statistics."):
            in_coverage = False
            continue
        if not in_coverage:
            continue
        m = action_line.match(line)
        if m:
            action_name = m.group(1)
            distinct_hits = int(m.group(2))
            total_hits = int(m.group(3))
            actions.append((action_name, distinct_hits, total_hits))
            if total_hits == 0:
                dead.append(f"{action_name} ({distinct_hits}:{total_hits})")

    return actions, dead


def parse_state_summary(output: str) -> str:
    m = re.search(
        r"(\d+)\s+states generated,\s+(\d+)\s+distinct states found,\s+(\d+)\s+states left on queue",
        output,
    )
    if not m:
        return "states=unknown"
    return f"generated={m.group(1)}, distinct={m.group(2)}"


def run_model(java_bin: str, jar_path: Path, run: ModelRun) -> None:
    spec_path = TLA_DIR / run.spec
    cfg_path = TLA_DIR / run.cfg

    if not spec_path.is_file():
        raise FileNotFoundError(f"Missing spec: {spec_path}")
    if not cfg_path.is_file():
        raise FileNotFoundError(f"Missing cfg: {cfg_path}")

    with tempfile.TemporaryDirectory(prefix="tlc-meta-") as meta_dir:
        cmd = [
            java_bin,
            "-XX:+UseParallelGC",
            "-cp",
            str(jar_path),
            "tlc2.TLC",
            "-workers",
            "auto",
            "-cleanup",
            "-metadir",
            meta_dir,
            "-config",
            str(cfg_path),
        ]
        if run.expected_rc == 0:
            cmd.extend(["-coverage", "1"])
        cmd.append(str(spec_path))

        t0 = time.monotonic()
        proc = subprocess.run(
            cmd,
            cwd=str(TLA_DIR),
            capture_output=True,
            text=True,
            check=False,
        )
        elapsed_ms = int((time.monotonic() - t0) * 1000)
        combined = proc.stdout + "\n" + proc.stderr

        if proc.returncode != run.expected_rc:
            print(combined, file=sys.stderr)
            raise RuntimeError(
                f"TLC FAILED for {run.cfg}: expected rc={run.expected_rc}, got rc={proc.returncode}"
            )

        summary = parse_state_summary(combined)

        if run.expected_rc == 0:
            if "The coverage statistics at" not in combined:
                raise RuntimeError(f"TLC coverage statistics missing for {run.cfg}")
            actions, dead = extract_action_coverage(combined)
            if len(actions) < 8:
                print(combined, file=sys.stderr)
                raise RuntimeError(
                    f"Expected at least 8 parsed action coverage entries for {run.cfg}, got {len(actions)}"
                )
            if dead:
                print(combined, file=sys.stderr)
                raise RuntimeError(
                    f"Dead actions detected in {run.cfg}: {', '.join(dead)}"
                )
            covered = len(actions) - len(dead)
            print(
                f"PASS [Fixed]  {run.cfg:52s} rc=0  actions={covered}/{len(actions)} dead=0 ({summary}, {elapsed_ms}ms)"
            )
        else:
            expected_msg = f"Error: Invariant {run.expected_invariant} is violated."
            if expected_msg not in combined:
                print(combined, file=sys.stderr)
                raise RuntimeError(
                    f"Buggy model {run.cfg} failed with wrong invariant.\n"
                    f"  Expected: {expected_msg}"
                )
            if "Error: Invariant TypeOK is violated." in combined:
                raise RuntimeError(f"Buggy model {run.cfg} unexpectedly violated TypeOK!")
            print(
                f"PASS [Buggy]  {run.cfg:52s} rc=12 caught={run.expected_invariant} ({summary}, {elapsed_ms}ms)"
            )


def main() -> int:
    jar_path = resolve_tla_jar()
    digest = verify_sha256(jar_path)
    java_bin = resolve_java()

    print(f"Using TLA+ v1.7.4 JAR: {jar_path.name} (sha256={digest[:16]}...)")
    t_start = time.monotonic()

    for run in MODEL_RUNS:
        run_model(java_bin, jar_path, run)

    total_ms = int((time.monotonic() - t_start) * 1000)
    print(f"All {len(MODEL_RUNS)} TLA+ model checks passed in {total_ms}ms.")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        sys.exit(1)
