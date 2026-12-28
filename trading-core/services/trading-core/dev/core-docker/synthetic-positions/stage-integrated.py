"""Verify and assemble the integrated candidate inputs without running any service."""

import argparse
import json
import os
from pathlib import Path
import runpy

HERE = Path(__file__).resolve().parent
COMPONENTS = "trading-positions-components.OA4NbOas"
COMPONENT_SPEC = "0e66835cc39d2cad337e451d3f971bc8885d92ef96103569e39e1e342a8cec83"
PRODUCT = "opt/axodus-trial/product/trading-core/services/trading-core"
NEGATIVE_REF = "trading-synthetic-positions-trial-20261228"
NEGATIVE_MANIFEST = "420c28dd2bb0972044a30f692fcb4dc9e89138b9f052070de0d03baa1a4b595f"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("state", type=Path)
    parser.add_argument("overlay", type=Path)
    parser.add_argument("overlay_sha256")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    state, overlay = (p.resolve(strict=True) for p in (args.state, args.overlay))
    out = args.output.resolve()
    common = runpy.run_path(str(HERE / "prepare.py"))
    manifest, pinned, put, require, sha = (common[k] for k in ("manifest", "pinned", "put", "require", "sha"))

    source = state / COMPONENTS / "staging"
    component = json.loads(pinned(source, "input.json", COMPONENT_SPEC))
    changes = manifest(overlay, "SHA256SUMS", args.overlay_sha256)
    negative = state / NEGATIVE_REF
    negative_files = manifest(negative, "SHA256SUMS", NEGATIVE_MANIFEST)
    require("producer/inputs/source-m1.json" in changes and "trajectory/advisory.json" in changes
            and "dev/core-docker/core-dev-worker.mjs" in changes
            and "dev/dashboard/current-position.mjs" in changes, "Incomplete integrated overlay")
    os.umask(0o077)
    out.mkdir(mode=0o700)

    images = {item["role"]: item for item in component["images"]}
    for role, item in images.items():
        base_files = {pin["target"]: pin for pin in item["files"]}
        item["files"] = []

        def add(target, data, mode="0444"):
            path = f"payload/{role}/{target}"
            put(out, path, data)
            item["files"].append({"source": path, "target": target, "sha256": sha(data), "mode": mode})

        for target, pin in sorted(base_files.items()):
            raw = pinned(source, pin["source"], pin["sha256"])
            relative = target.removeprefix(PRODUCT + "/")
            if role == "core" and target.startswith(PRODUCT + "/") and relative in changes:
                raw = pinned(overlay, relative, changes[relative])
            add(target, raw, pin["mode"])

        if role == "core":
            for name, digest in sorted(changes.items()):
                target = f"{PRODUCT}/{name}"
                if name.startswith("dev/") and target not in base_files:
                    add(target, pinned(overlay, name, digest))
            add(f"{PRODUCT}/dev/dashboard/verify-positions.mjs", (HERE / "verify-positions.mjs").read_bytes())
            item["entrypoint"] = [
                "/usr/local/bin/node", "--permission", "--allow-fs-read=/opt/axodus-trial/product",
                "--allow-fs-read=/publication", "--allow-fs-read=/producer", "--allow-fs-read=/trajectory",
                "--allow-fs-read=/replies", "--allow-fs-read=/out/pcm.ready.json.tmp",
                "--allow-fs-read=/out/lifecycle.ready.json.tmp", "--allow-fs-write=/out",
                f"/{PRODUCT}/dev/core-docker/core-dev-worker.mjs",
                "--qualification-readonly", "--synthetic-positions",
            ]
        else:
            folder = f"{PRODUCT}/dev/white-rabbit"
            test_tape = "references/native/standalone-ne-test/simulation.py"
            add(f"{folder}/simulation.py", pinned(negative, test_tape, negative_files[test_tape]))
            add(f"{folder}/position-simulator.py", (HERE / "position-simulator.py").read_bytes())
            item["entrypoint"] = ["/runtime/bin/python3", "-I", "-S", "-B", f"/{folder}/position-simulator.py"]

    manifest_rows = []
    for relative, digest in sorted(changes.items()):
        raw = pinned(overlay, relative, digest)
        if relative.startswith(("producer/", "trajectory/")):
            put(out, relative, raw)
            manifest_rows.append(f"{digest}  {relative}\n")
    source_m1 = "producer/inputs/source-m1.json"
    put(out, "trajectory/source-m1.json", pinned(overlay, source_m1, changes[source_m1]))
    manifest_rows.append(f"{changes[source_m1]}  trajectory/source-m1.json\n")
    scenario = "".join(manifest_rows).encode()
    put(out, "SCENARIO.sha256", scenario)
    origins = json.dumps({"componentInputSha256": COMPONENT_SPEC, "productOverlaySha256": args.overlay_sha256,
                          "negativeReferenceSha256": NEGATIVE_MANIFEST}, indent=2).encode() + b"\n"
    put(out, "source-pins.json", origins)
    component["stage"] = "INTEGRATED_REVIEW_REQUIRED"
    component["sourceManifest"] = {"path": "source-pins.json", "sha256": sha(origins)}
    component["scenarioManifest"] = {"path": "SCENARIO.sha256", "sha256": sha(scenario)}
    final_spec = json.dumps(component, indent=2).encode() + b"\n"
    put(out, "input.json", final_spec)
    print(f"{sha(final_spec)}  {out / 'input.json'}")


if __name__ == "__main__":
    main()
