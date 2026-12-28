"""Assemble the review-only inputs for the synthetic Core and native PCM images."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import runpy

HERE = Path(__file__).resolve().parent
PRODUCT = "trading-core/services/trading-core"
TRIAL = "opt/axodus-trial"
CORE = f"{TRIAL}/product/{PRODUCT}"
SOURCE = {
    "reference": "420c28dd2bb0972044a30f692fcb4dc9e89138b9f052070de0d03baa1a4b595f",
    "overlay": "e6854bedb71738341f363d96d5e1c3f9ab345a4cb36a000ddb2115a61c3c919c",
    "python": "9299338a586f2f21f6dfb9d297465d4cba0d16a960ad231db710df4c68d28c3f",
}
OVERLAY = {
    "dev/dashboard/app.js", "dev/dashboard/current-position.mjs", "dev/dashboard/decimal.js",
    "dev/dashboard/routes.mjs", "dev/white-rabbit/current-position.ts",
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def stage(state, output):
    common = runpy.run_path(str(HERE / "prepare.py"))
    manifest, pinned, put, require = (common[k] for k in ("manifest", "pinned", "put", "require"))
    reference = state / "trading-synthetic-positions-trial-20261228"
    overlay = state / "trading-positions-current.1TPMmDS1"
    native = state / "trading-standalone-core.YGwznB5m/package"
    ref_manifest = manifest(reference, "SHA256SUMS", SOURCE["reference"])
    overlay_manifest = manifest(overlay, "SHA256SUMS", SOURCE["overlay"])
    require(set(overlay_manifest) == OVERLAY | {"HANDOFF.md"}, "Unexpected product overlay")
    runtime = json.loads(pinned(native, "inert-python-pins.json", SOURCE["python"]))
    runtime_dir = Path(runtime["source"]).resolve(strict=True)
    os.umask(0o077)
    output.mkdir(mode=0o700)
    descriptors = {}
    for role in ("core", "simulator"):
        descriptors[role] = []

    def add(role, target, raw, mode="0444"):
        relative = f"payload/{role}/{target}"
        digest = sha(raw)
        put(output, relative, raw)
        descriptors[role].append({"source": relative, "target": target,
                                  "sha256": digest, "mode": mode})

    for relative, digest in sorted(ref_manifest.items()):
        prefix = "assets/product/"
        if not relative.startswith(prefix):
            continue
        name = relative.removeprefix(prefix)
        overlay_name = name.removeprefix(PRODUCT + "/")
        if overlay_name not in OVERLAY:
            add("core", f"{TRIAL}/product/{name}", pinned(reference, relative, digest))

    for name in sorted(OVERLAY):
        add("core", f"{CORE}/{name}", pinned(overlay, name, overlay_manifest[name]))
    # The current-run overlay retains the archived PS option. Keep its reader
    # in the image without staging the old run as an input to the new path.
    for name in ("position-return.mjs",):
        relative = f"references/positions/core/{name}"
        add("core", f"{CORE}/dev/dashboard/{name}", pinned(reference, relative, ref_manifest[relative]))

    pcmdir = f"{CORE}/dev/white-rabbit/microtrend_inert"
    pcm_sources = "assets/product/" + pcmdir.removeprefix(f"{TRIAL}/product/") + "/"
    for relative, digest in sorted(ref_manifest.items()):
        if relative.startswith(pcm_sources):
            add("simulator", f"{pcmdir}/{relative.removeprefix(pcm_sources)}",
                pinned(reference, relative, digest))
    native_ref = pcm_sources + "pins.json"
    native_pins = json.loads(pinned(reference, native_ref, ref_manifest[native_ref]))
    for name, digest in sorted(native_pins["sources"].items()):
        add("simulator", "native/" + name, pinned(native, "native/" + name, digest))

    for name, digest in sorted(runtime["hashes"].items()):
        if name == "bin/python3":
            executable = runtime_dir / "bin/python3"
            resolved = executable.resolve(strict=True)
            require(resolved == runtime_dir / "bin/python3.12", "Unexpected Python executable")
            add("simulator", "runtime/" + name, pinned(runtime_dir, "bin/python3.12", digest), "0555")
            continue
        path = Path(name)
        # No Tcl, command-line UI modules, bundled installers, trust data or
        # build files are needed by the isolated PCM Python receiver.
        if (path.suffix not in (".py", ".so") or
                {"ensurepip", "tkinter", "idlelib", "turtle", "venv", "distutils"} & set(path.parts) or
                (path.name.startswith(("_tkinter.", "_curses.", "_curses_panel.", "readline.", "_crypt.")) and path.suffix == ".so")):
            continue
        add("simulator", "runtime/" + name, pinned(runtime_dir, name, digest))

    source_data = (json.dumps(SOURCE, indent=2) + "\n").encode()
    put(output, "source-pins.json", source_data)
    spec = {
        "schemaVersion": 1, "scope": "DEV_OFFLINE_SYNTHETIC", "stage": "COMPONENTS_HOLD",
        "sourceManifest": {"path": "source-pins.json", "sha256": sha(source_data)},
        "scenarioManifest": None,
        "images": [
            {"role": "core", "workingDir": "/" + CORE, "files": descriptors["core"],
             "entrypoint": ["/usr/local/bin/node", "--permission",
                            "--allow-fs-read=/" + TRIAL + "/product",
                            "--allow-fs-read=/cp01/cp01.json", "--allow-fs-read=/trajectory",
                            f"/{CORE}/dev/core-docker/core-dev-worker.mjs",
                            "--qualification-readonly", "--synthetic-causal"]},
            {"role": "simulator", "workingDir": "/" + pcmdir, "files": descriptors["simulator"],
             "entrypoint": ["/runtime/bin/python3", "-I", "-S", "-B", f"/{pcmdir}/receive.py", "--vertical"]},
        ],
    }
    raw = (json.dumps(spec, indent=2) + "\n").encode()
    put(output, "input.json", raw)
    print(f"{sha(raw)}  {output / 'input.json'}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("state", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    stage(args.state.resolve(strict=True), args.output.resolve())


if __name__ == "__main__":
    main()
