"""Derive the volume-corrected synthetic Positions overlay from its sealed predecessor."""

import argparse
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys

HERE = Path(__file__).resolve().parent
MATERIALIZER = "trajectory/materialize.py"
SOURCE = "producer/inputs/source-m1.json"
ADVISORY = "trajectory/advisory.json"


def replace_once(raw, before, after):
    if raw.count(before) != 1:
        raise ValueError(f"Unexpected predecessor binding: {before!r}")
    return raw.replace(before, after, 1)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("predecessor", type=Path)
    parser.add_argument("predecessor_sha256")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    helpers = runpy.run_path(str(HERE / "prepare.py"))
    manifest, pinned, put, sha = (helpers[name] for name in ("manifest", "pinned", "put", "sha"))

    predecessor = args.predecessor.resolve(strict=True)
    entries = manifest(predecessor, "SHA256SUMS", args.predecessor_sha256)
    files = {name: pinned(predecessor, name, checksum) for name, checksum in entries.items()}
    output = args.output.resolve()
    os.umask(0o077)
    output.mkdir(mode=0o700)
    put(output, MATERIALIZER, replace_once(
        files[MATERIALIZER], b"baseVolume=400, quoteVolume=sum(ticks)/10",
        b"baseVolume=409, quoteVolume=sum(ticks)*409/4000",
    ))
    (output / SOURCE).parent.mkdir(parents=True)
    subprocess.run([sys.executable, "-I", str(output / MATERIALIZER)], check=True)
    corrected_source = (output / SOURCE).read_bytes()
    before, after = map(json.loads, (files[SOURCE], corrected_source))
    old_bars, new_bars = before.pop("bars"), after.pop("bars")
    if before != after or before["domain"] != "SYNTHETIC_DEV_FIXTURE":
        raise ValueError("Unexpected synthetic source metadata")
    for old, new in zip(old_bars, new_bars, strict=True):
        old_quantity, old_quote = old.pop("baseVolume"), old.pop("quoteVolume")
        quantity, quote = new.pop("baseVolume"), new.pop("quoteVolume")
        if old != new or old_quantity != 400 or quantity != 409 or abs(quote - old_quote * 409 / 400) > 1e-8:
            raise ValueError("Unexpected non-volume trajectory change")

    source_pin = entries[SOURCE].encode()
    source_sha = sha(corrected_source).encode()
    for name in ("producer/produce.mjs", "dev/white-rabbit/positions-trajectory.mjs", ADVISORY):
        files[name] = replace_once(files[name], source_pin, source_sha)
    proof = "dev/white-rabbit/microtrend-parameter-proof.mjs"
    files[proof] = replace_once(files[proof], entries[ADVISORY].encode(), sha(files[ADVISORY]).encode())

    for name, raw in sorted(files.items()):
        if name not in (MATERIALIZER, SOURCE):
            put(output, name, raw)
    seal = "".join(f"{sha((output / name).read_bytes())}  ./{name}\n" for name in sorted(files))
    put(output, "SHA256SUMS", seal.encode())
    print(sha(seal.encode()))


if __name__ == "__main__":
    main()
