"""Seal reviewed synthetic DEV payloads as Linux amd64 OCI archives, without Docker."""

import argparse
import gzip
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import tarfile

HERE = Path(__file__).resolve().parent
MEDIA = "application/vnd.oci.image."
ROLES = {"core", "simulator"}
HEX = re.compile(r"[0-9a-f]{64}")
OCI_DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
PINNED_ENV = {"PATH", "NODE_VERSION", "YARN_VERSION"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def enc(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode()


def checksum(data):
    return hashlib.sha256(data).hexdigest()


def digest(data):
    return "sha256:" + checksum(data)


def file_sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def pinned_file(path, expected):
    require(path.resolve() == path and path.is_file(), f"Nonregular input: {path}")
    raw = path.read_bytes()
    require(checksum(raw) == expected, f"Input hash mismatch: {path}")
    return raw


def parse_relative(name):
    path = PurePosixPath(name)
    require(not path.is_absolute() and path.parts and path.as_posix() == name
            and ".." not in path.parts, f"Invalid file path: {name}")
    return path


def archive_member(archive, name):
    member = archive.getmember(name)
    require(member.isfile(), f"Invalid archive member: {name}")
    with archive.extractfile(member) as stream:
        return stream.read()


def blob(archive, descriptor):
    value = descriptor["digest"]
    require(OCI_DIGEST.fullmatch(value), "Invalid OCI digest")
    raw = archive_member(archive, f"blobs/sha256/{value[7:]}")
    require(len(raw) == descriptor["size"] and digest(raw) == value, f"OCI blob mismatch: {value}")
    return raw


def verify_oci(archive, expected):
    names = archive.getnames()
    require(len(set(names)) == len(names), "Duplicate archive members")
    [desc] = json.loads(archive_member(archive, "index.json"))["manifests"]
    require(desc["digest"] == expected, "Unexpected OCI manifest")
    manifest = json.loads(blob(archive, desc))
    config = json.loads(blob(archive, manifest["config"]))
    require((config["os"], config["architecture"]) == ("linux", "amd64"), "Unexpected platform")
    layers = manifest["layers"]
    diffs = config["rootfs"]["diff_ids"]
    require(len(layers) == len(diffs), "OCI layer count mismatch")
    for layer, diff in zip(layers, diffs):
        data = blob(archive, layer)
        if layer["mediaType"] == MEDIA + "layer.v1.tar+gzip":
            data = gzip.decompress(data)
        else:
            require(layer["mediaType"] == MEDIA + "layer.v1.tar", "Unsupported OCI layer compression")
        require(digest(data) == diff, "OCI layer diff mismatch")
    return manifest, config


def payload(root, spec):
    files = {}
    prefixes = ("opt/axodus-trial/",)
    if spec["role"] == "simulator":
        prefixes += ("runtime/", "native/")
    for item in spec["files"]:
        source = parse_relative(item["source"])
        dest = str(parse_relative(item["target"]))
        require(dest.startswith(prefixes) and dest not in files,
                f"Invalid or duplicate payload target: {dest}")
        require(HEX.fullmatch(item["sha256"]) and item["mode"] in ("0444", "0555"),
                f"Invalid payload pin: {dest}")
        files[dest] = pinned_file(root / source, item["sha256"]), int(item["mode"], 8)
    return files


def put(tar, name, raw=None, mode=0o444):
    member = tarfile.TarInfo(name)
    member.mode = mode
    if raw is None:
        member.type = tarfile.DIRTYPE
        tar.addfile(member)
    else:
        member.size = len(raw)
        tar.addfile(member, io.BytesIO(raw))


def layer_bytes(files):
    directories = {str(parent) for name in files for parent in Path(name).parents}
    directories.difference_update({".", "opt"})
    require(not (directories & files.keys()), "File conflicts with directory")
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w") as archive:
        for directory in sorted(directories):
            put(archive, directory, mode=0o555)
        for name, (raw, mode) in sorted(files.items()):
            put(archive, name, raw, mode)
    return buffer.getvalue()


def descriptor(raw, media_type):
    return {"mediaType": MEDIA + media_type, "digest": digest(raw), "size": len(raw)}


def store_blob(archive, raw, ref):
    put(archive, f"blobs/sha256/{ref['digest'][7:]}", raw)


def verify_payload(raw, files):
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as layer:
        found = set()
        for member in layer:
            require(member.uid == 0 and member.gid == 0, "Invalid payload ownership")
            if member.isdir():
                require(member.mode == 0o555, "Invalid payload directory mode")
                continue
            require(member.isfile() and member.name not in found and member.name in files,
                    "Unexpected payload member")
            content, mode = files[member.name]
            require(member.mode == mode and layer.extractfile(member).read() == content,
                    f"Payload bytes or mode mismatch: {member.name}")
            found.add(member.name)
        require(found == files.keys(), "Incomplete image payload")


def build_image(base, image, base_config, root, spec, output, stage):
    role = spec["role"]
    files = payload(root, spec)
    entry = spec["entrypoint"]
    executable = entry[0]
    if role == "core":
        require(executable == "/usr/local/bin/node", "Unexpected Core executable")
    else:
        require(executable == "/runtime/bin/python3" and executable[1:] in files
                and files[executable[1:]][1] == 0o555, "Missing pinned simulator interpreter")
    script_extension = ".mjs" if role == "core" else ".py"
    scripts = [arg for arg in entry[1:] if arg.endswith(script_extension)]
    require(len(scripts) == 1 and scripts[0].startswith("/opt/axodus-trial/")
            and scripts[0][1:] in files, f"{role} entrypoint script is missing")
    require(("--permission" in entry and not any(arg.startswith("--allow-net") for arg in entry))
            if role == "core" else all(flag in entry for flag in ("-I", "-S", "-B")),
            f"{role} interpreter isolation flags are missing")
    workdir = spec["workingDir"]
    require(workdir.startswith("/opt/axodus-trial") and
            any(name.startswith(workdir.lstrip("/") + "/") for name in files), f"Missing {role} working directory")

    raw = layer_bytes(files)
    extra = descriptor(raw, "layer.v1.tar")
    config = json.loads(enc(base_config))
    env = config["config"].get("Env", [])
    require(all(item.partition("=")[0] in PINNED_ENV for item in env), "Unexpected base environment")
    config["config"] = {
        "User": "1001:1001", "WorkingDir": workdir, "Entrypoint": entry, "Env": env,
        "Labels": {"io.axodus.trading.scope": "DEV_OFFLINE_SYNTHETIC",
                   "io.axodus.trading.role": role, "io.axodus.trading.stage": stage},
    }
    config["rootfs"]["diff_ids"].append(extra["digest"])
    config["history"].append({"created_by": f"Package sealed Axodus synthetic {role}"})
    cfg = enc(config)
    config_pin = descriptor(cfg, "config.v1+json")
    manifest_raw = enc({"schemaVersion": 2, "mediaType": MEDIA + "manifest.v1+json",
                        "config": config_pin, "layers": [*image["layers"], extra]})
    manifest = descriptor(manifest_raw, "manifest.v1+json")
    final = output / f"{role}.oci.tar"
    with tarfile.open(final, "x") as archive:
        put(archive, "oci-layout", enc({"imageLayoutVersion": "1.0.0"}))
        put(archive, "index.json", enc({"schemaVersion": 2, "manifests": [manifest]}))
        for layer in image["layers"]:
            store_blob(archive, blob(base, layer), layer)
        for data, ref in ((cfg, config_pin), (raw, extra), (manifest_raw, manifest)):
            store_blob(archive, data, ref)
    with tarfile.open(final, "r:") as archive:
        verified, verified_config = verify_oci(archive, manifest["digest"])
        require(verified["config"] == config_pin and verified_config == config, "OCI config drift")
        verify_payload(blob(archive, verified["layers"][-1]), files)
    return {"archive": final.name, "archiveSha256": file_sha(final),
            "manifest": manifest["digest"], "config": config_pin["digest"],
            "entrypoint": entry, "user": config["config"]["User"], "files": len(files)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", type=Path, required=True)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--input-sha256", required=True)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    os.umask(0o077)

    spec_path = args.input.resolve(strict=True)
    spec = json.loads(pinned_file(spec_path, args.input_sha256))
    specs = spec["images"]
    require(spec["schemaVersion"] == 1 and spec["scope"] == "DEV_OFFLINE_SYNTHETIC"
            and len(specs) == 2 and {item["role"] for item in specs} == ROLES,
            "Expected the two synthetic payloads")
    stage = spec["stage"]
    scenario = spec["scenarioManifest"]
    require(stage in ("COMPONENTS_HOLD", "INTEGRATED_REVIEW_REQUIRED")
            and ((stage == "COMPONENTS_HOLD" and scenario is None)
                 or (stage == "INTEGRATED_REVIEW_REQUIRED" and scenario is not None)),
            "Scenario seal does not match package stage")

    def verify_input_seal(ref):
        path = parse_relative(ref["path"])
        require(HEX.fullmatch(ref["sha256"]), "Invalid input seal")
        pinned_file(spec_path.parent / path, ref["sha256"])
        return ref["sha256"]
    source_sha = verify_input_seal(spec["sourceManifest"])
    scenario_sha = verify_input_seal(scenario) if scenario is not None else None
    base_pin = json.loads((HERE / "pins.json").read_bytes())["verifiedArchives"]["node26"]
    require(file_sha(args.base) == base_pin["archiveSha256"], "Unexpected base archive hash")
    output = args.output.resolve()
    output.mkdir(mode=0o700)
    results = {}
    with tarfile.open(args.base, "r:*") as base:
        image, config = verify_oci(base, base_pin["manifestDigest"])
        require(image["config"]["digest"] == base_pin["configDigest"], "Base config mismatch")
        for item in specs:
            results[item["role"]] = build_image(base, image, config, spec_path.parent, item, output, stage)
    result = {"scope": spec["scope"], "stage": stage, "inputSha256": args.input_sha256,
              "baseManifest": base_pin["manifestDigest"], "scenarioManifestSha256": scenario_sha,
              "sourceManifestSha256": source_sha, "images": results}
    (output / "images.json").write_bytes(enc(result) + b"\n")
    print((output / "images.json").read_text(), end="")


if __name__ == "__main__":
    main()
