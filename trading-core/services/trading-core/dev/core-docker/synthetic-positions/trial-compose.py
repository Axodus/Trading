"""Render the disconnected trial model from its final OCI receipt."""

import json
from pathlib import Path
import re
import sys

BASE = "sha256:40168539433ce47c04c4106f8ca42aee6f493cff42c08dede9e1f2ca0398b05b"
CORE = "/opt/axodus-trial/product/trading-core/services/trading-core"
COMPILED = "/opt/axodus-trial/product/dist/services/trading-core/trading-core/services/trading-core/src/"


def model(oci, run_id):
    if oci["stage"] != "INTEGRATED_REVIEW_REQUIRED" or not re.fullmatch("[0-9a-f]{32}", run_id):
        raise ValueError("Invalid integrated trial seal")
    def service(image, mounts, **options):
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", image):
            raise ValueError("Invalid image pin")
        return {
            "image": image, "platform": "linux/amd64", "user": "1001:1001",
            "network_mode": "none", "read_only": True, "cap_drop": ["ALL"],
            "security_opt": ["no-new-privileges:true"], "pull_policy": "never", "restart": "no",
            "volumes": [{"type": "bind", "source": source, "target": dest, "read_only": not write,
                         "bind": {"create_host_path": False}} for source, dest, write in mounts],
            **options,
        }

    images = oci["images"]
    core, simulator = (images[role]["manifest"] for role in ("core", "simulator"))
    return {
        "name": "axodus-positions-" + run_id,
        "services": {
            "producer": service(BASE, [
                ("./staging/producer", "/producer", False),
                ("./run/publication", "/publication", True),
            ], entrypoint=["/usr/local/bin/node", "/producer/produce.mjs",
                           "--synthetic-positions-producer", "/publication", run_id]),
            "core": service(core, [
                ("./staging/producer", "/producer", False),
                ("./staging/trajectory", "/trajectory", False),
                ("./run/publication", "/publication", False),
                ("./run/out", "/out", True),
                ("./run/replies", "/replies", False),
            ], entrypoint=images["core"]["entrypoint"], environment={
                "AXODUS_CAUSAL_RUN_ID": run_id, "AXODUS_CORE_DEV_MODE": "simulation_only",
                "AXODUS_FED_M1_TRANSPORT_ENABLED": "0", "AXODUS_RUNTIME_READONLY": "1",
                "AXODUS_WR_QUALIFICATION_PROFILE": "M15", "AXODUS_WR_QUALIFICATION_READS": "1",
                "TRADING_ENV": "local", "WR_COMPILED_ROOT": COMPILED,
            }),
            "pcm": service(simulator, [
                ("./run/pcm", "/out", True),
            ], entrypoint=["/runtime/bin/python3", "-I", "-S", "-B",
                           CORE + "/dev/white-rabbit/microtrend_inert/receive.py", "--vertical"]),
            "lifecycle": service(simulator, [
                ("./run/out/lifecycle-tape.json", "/trajectory/lifecycle-tape.json", False),
            ], entrypoint=images["simulator"]["entrypoint"]),
            "positions": service(core, [
                ("./run/out", "/core-result", False),
            ], entrypoint=["/usr/local/bin/node", "--permission", "--allow-fs-read=/opt/axodus-trial/product",
                           "--allow-fs-read=/core-result", CORE + "/dev/dashboard/verify-positions.mjs"],
                environment={"AXODUS_CAUSAL_RUN_ID": run_id}),
        },
    }


if __name__ == "__main__":
    print(json.dumps(model(json.loads(Path(sys.argv[1]).read_bytes()), sys.argv[2]), indent=2))
