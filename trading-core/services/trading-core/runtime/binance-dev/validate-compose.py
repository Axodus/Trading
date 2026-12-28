"""Static Compose validation only. Does not access the Docker daemon or launch services."""
import json
import subprocess
from pathlib import Path


def validate(configuration):
    assert set(configuration["services"]) == {"collector", "gateway"}
    for name, cpu, ram, pids, targets in [
        ("collector", 2, 1073741824, 32, {"/control", "/gateway", "/artifacts"}),
        ("gateway", .5, 268435456, 32, {"/control", "/gateway"}),
    ]:
        item = configuration["services"][name]
        assert item["network_mode"] == "none" and item["read_only"] and item["restart"] == "no"
        assert float(item["cpus"]) == cpu and int(item["mem_limit"]) == ram and int(item["memswap_limit"]) == ram and item["pids_limit"] == pids
        assert item["cap_drop"] == ["ALL"] and "no-new-privileges:true" in item["security_opt"]
        assert item["pull_policy"] == "never" and item["logging"]["driver"] == "none"
        assert item["user"].split(":")[0] != "0"
        assert not item.get("ports") and not item.get("privileged") and not item.get("devices")
        assert {mount["target"] for mount in item["volumes"]} == targets
        for mount in item["volumes"]:
            assert mount["type"] == "bind" and "docker.sock" not in mount["source"]
            assert not mount["bind"].get("create_host_path", False)
            if mount["target"] == "/control" or (name == "collector" and mount["target"] == "/gateway"):
                assert mount["read_only"]


if __name__ == "__main__":
    command = ["docker", "compose", "-f", str(Path(__file__).with_name("compose.offline.yml")), "config", "--format", "json"]
    result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=True)
    configuration = json.loads(result.stdout)
    validate(configuration)
    print(json.dumps({"staticOnly": True, "assertions": "PASS", "configuration": configuration}, indent=2))
