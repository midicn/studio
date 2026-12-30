#!/usr/bin/env bash
# midicn Studio - local machine check (macOS / Linux). Read-only.
# Usage: bash deploy-check.sh [--output /path/to/report.json]
set -u
OUT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --output) OUT="${2:-}"; shift 2 ;;
    -h|--help) echo "Usage: bash deploy-check.sh [--output report.json]"; exit 0 ;;
    *) shift ;;
  esac
done
if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 is required for deploy-check.sh. Please install Python 3 and retry." >&2
  exit 1
fi
python3 - "$OUT" <<'PY'
import json, os, platform, shutil, socket, subprocess, sys, tempfile, time

out_path = sys.argv[1] if len(sys.argv) > 1 else ""

def run(args, timeout=4):
    try:
        p = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
        return (p.stdout or p.stderr or "").strip()
    except Exception:
        return ""

def tool(name, args):
    path = shutil.which(name)
    if not path:
        return {"found": False, "path": None, "version": None}
    return {"found": True, "path": path, "version": run([name] + args).splitlines()[0] if run([name] + args).splitlines() else ""}

def port_open(port):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(0.35)
    try:
        return s.connect_ex(("127.0.0.1", int(port))) == 0
    except Exception:
        return False
    finally:
        s.close()

gpus = []
smi = shutil.which("nvidia-smi")
if smi:
    for line in run(["nvidia-smi", "--query-gpu=name,memory.total,driver_version", "--format=csv,noheader,nounits"]).splitlines():
        parts = [x.strip() for x in line.split(",")]
        if len(parts) >= 3:
            try: mb = int(float(parts[1]))
            except Exception: mb = None
            gpus.append({"name": parts[0], "vram_mb": mb, "driver": parts[2], "source": "nvidia-smi"})
if not gpus and platform.system() == "Darwin":
    chip = run(["sysctl", "-n", "machdep.cpu.brand_string"])
    gpus.append({"name": chip or "Apple Silicon GPU", "vram_mb": None, "driver": None, "source": "macOS unified memory (VRAM shared; no discrete VRAM reading)"})

max_vram = max([g.get("vram_mb") or 0 for g in gpus] or [0])
tier = "cpu-or-unknown"
if max_vram >= 23000: tier = "24gb-plus"
elif max_vram >= 15000: tier = "16gb"
elif max_vram >= 7000: tier = "8-12gb"
elif platform.system() == "Darwin" and platform.machine() in ("arm64", "aarch64"):
    tier = "apple-silicon-unified-memory"
advice = {
    "24gb-plus": "Can try the full batch-01 local music pool one model at a time (watch disk and model size); still start with a single model smoke test.",
    "16gb": "Try smaller quantized models such as ACE Music V1 Flash INT8; the full 24GB batch pool may not fit. Third-party API (BYOK) is the easiest alternative.",
    "8-12gb": "Prefer third-party API (BYOK) or small quantized models; the full 4-model local pool is not expected to fit comfortably.",
    "apple-silicon-unified-memory": "Apple Silicon uses unified memory; available memory depends on the Mac model and other apps. Start with small quantized models or third-party API (BYOK).",
    "cpu-or-unknown": "No dedicated NVIDIA GPU detected; use third-party API (BYOK) or a CPU-friendly small model. Expect slow generation if running locally.",
}[tier]

mem_total = None
try:
    if platform.system() == "Linux":
        for line in open("/proc/meminfo"):
            if line.startswith("MemTotal:"):
                mem_total = round(int(line.split()[1]) / 1024 / 1024, 1); break
    elif platform.system() == "Darwin":
        mem_total = round(int(run(["sysctl", "-n", "hw.memsize"]) or 0) / 1024**3, 1) or None
except Exception:
    pass

disks = []
for pth in ["/", os.path.expanduser("~")]:
    try:
        u = shutil.disk_usage(pth)
        disks.append({"path": pth, "size_gb": round(u.total / 1024**3, 1), "free_gb": round(u.free / 1024**3, 1)})
    except Exception:
        pass

port_defs = [("8188", "ComfyUI default"), ("8001", "ACE-Step REST default"), ("23765", "acemusic default"), ("7790", "midicn local Runner (Phase 4, not shipped yet)"), ("11434", "Ollama default"), ("1234", "LM Studio default")]
ports = {p: {"open": port_open(p), "service": name} for p, name in port_defs}
demo_models = os.path.expanduser("~/comfyui-models")
report = {
    "schema": "midicn.studio.deploy-check/v1",
    "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
    "machine_name": platform.node(),
    "os": {"caption": platform.system(), "version": platform.release(), "architecture": platform.machine()},
    "cpu": {"name": platform.processor() or run(["uname", "-m"])},
    "memory": {"total_gb": mem_total, "free_gb": None},
    "gpus": gpus, "max_vram_mb": max_vram, "hardware_tier": tier, "recommendation": advice,
    "disks": disks,
    "tools": {"python": tool("python3", ["--version"]), "pip": tool("pip3", ["--version"]), "ffmpeg": tool("ffmpeg", ["-version"]), "git": tool("git", ["--version"]), "node": tool("node", ["--version"])},
    "local_ports": ports,
    "model_hints": {"root": demo_models, "exists": os.path.isdir(demo_models), "note": "Set STUDIO_MODELS_DIR to a custom model folder; this check only reports whether the default folder exists."},
    "privacy": "Runs locally; no data is uploaded. Review the JSON before sharing."
}
text = json.dumps(report, ensure_ascii=False, indent=2)
if not out_path:
    out_path = os.path.join(tempfile.gettempdir(), "midicn-studio-deploy-check-" + time.strftime("%Y%m%d-%H%M%S") + ".json")
with open(out_path, "w", encoding="utf-8") as f:
    f.write(text + "\n")
print(text)
print("\nReport saved: " + out_path)
print("Copy the JSON back into the workbench/deploy page or keep it with your project notes. Nothing was uploaded.")
PY