# midicn Studio - local machine check (Windows PowerShell 5.1+ / PowerShell 7+)
# Read-only: detects GPU / RAM / disk / tools / local AI ports and prints a JSON report.
# Usage:
#   powershell -ExecutionPolicy Bypass -File .\deploy-check.ps1
#   powershell -ExecutionPolicy Bypass -File .\deploy-check.ps1 -OutputPath .\my-machine.json
param([string]$OutputPath = "")

$ErrorActionPreference = "SilentlyContinue"
function Test-TcpPort([int]$Port) {
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $iar = $client.BeginConnect("127.0.0.1", $Port, $null, $null)
    if (-not $iar.AsyncWaitHandle.WaitOne(350, $false)) { return $false }
    $client.EndConnect($iar)
    return $true
  } catch { return $false } finally { $client.Close() }
}
function Get-Tool([string]$Name, [string]$VersionArgs) {
  $cmd = Get-Command $Name -ErrorAction SilentlyContinue
  if (-not $cmd) { return @{ found = $false; path = $null; version = $null } }
  $ver = $null
  try {
    $out = & $Name $VersionArgs 2>&1 | Select-Object -First 1
    if ($out) { $ver = ([string]$out).Trim() }
  } catch {}
  return @{ found = $true; path = $cmd.Source; version = $ver }
}

# --- OS / CPU / RAM
$os = Get-CimInstance Win32_OperatingSystem
$cs = Get-CimInstance Win32_ComputerSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$ramTotalGb = [math]::Round(($cs.TotalPhysicalMemory / 1GB), 1)
$ramFreeGb = if ($os.FreePhysicalMemory) { [math]::Round(($os.FreePhysicalMemory / 1MB), 1) } else { $null }

# --- GPU: prefer nvidia-smi, fall back to WMI adapter names (VRAM may be approximate)
$gpus = @()
$smi = Get-Command nvidia-smi -ErrorAction SilentlyContinue
if ($smi) {
  $lines = & nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader,nounits 2>$null
  foreach ($line in $lines) {
    $parts = ([string]$line).Split(",") | ForEach-Object { $_.Trim() }
    if ($parts.Count -ge 3) {
      $gpus += @{ name = $parts[0]; vram_mb = [int]$parts[1]; driver = $parts[2]; source = "nvidia-smi" }
    }
  }
}
if ($gpus.Count -eq 0) {
  foreach ($v in (Get-CimInstance Win32_VideoController)) {
    $mb = if ($v.AdapterRAM) { [math]::Round($v.AdapterRAM / 1MB) } else { $null }
    $gpus += @{ name = $v.Name; vram_mb = $mb; driver = $v.DriverVersion; source = "WMI (VRAM may be under-reported on >4GB cards)" }
  }
}
$maxVramMb = ($gpus | ForEach-Object { if ($_.vram_mb) { [int]$_.vram_mb } else { 0 } } | Measure-Object -Maximum).Maximum
$tier = "cpu-or-unknown"
if ($maxVramMb -ge 23000) { $tier = "24gb-plus" }
elseif ($maxVramMb -ge 15000) { $tier = "16gb" }
elseif ($maxVramMb -ge 7000) { $tier = "8-12gb" }

# --- disk free (script drive + C:)
$drives = @()
foreach ($d in (Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DriveType -eq 3 })) {
  $drives += @{
    drive = $d.DeviceID; size_gb = [math]::Round($d.Size / 1GB, 1);
    free_gb = [math]::Round($d.FreeSpace / 1GB, 1)
  }
}

# --- tools
$tools = @{
  powershell = @{ version = $PSVersionTable.PSVersion.ToString() }
  python = Get-Tool "python" "--version"
  pip = Get-Tool "pip" "--version"
  ffmpeg = Get-Tool "ffmpeg" "-version"
  git = Get-Tool "git" "--version"
  node = Get-Tool "node" "--version"
}

# --- local ports used by common music/image/LLM backends
$portDefs = [ordered]@{
  "8188" = "ComfyUI default"; "8001" = "ACE-Step REST default"; "23765" = "acemusic default";
  "7790" = "midicn local Runner (Phase 4, not shipped yet)"; "11434" = "Ollama default"; "1234" = "LM Studio default"
}
$ports = [ordered]@{}
foreach ($p in $portDefs.Keys) {
  $ports[$p] = @{ open = (Test-TcpPort ([int]$p)); service = $portDefs[$p] }
}

# --- optional model directory hints (does not scan huge trees)
$modelRoot = if ($env:STUDIO_MODELS_DIR) { $env:STUDIO_MODELS_DIR } else { "C:\comfyui-models" }
$modelHints = [ordered]@{
  root = $modelRoot; exists = (Test-Path $modelRoot);
  ace_step_1_5_xl_turbo = (Test-Path (Join-Path $modelRoot "diffusion_models\acestep_v1.5_xl_turbo_bf16.safetensors"));
  minimax_music_3 = (Test-Path (Join-Path $modelRoot "diffusion_models\minimax_music3_dit_int8_convrot.safetensors"));
  ace_music_v1_flash = (Test-Path (Join-Path $modelRoot "checkpoints\ace_music_v1_flash_int8_convrot.safetensors"));
  stable_audio_3_medium_base = (Test-Path (Join-Path $modelRoot "checkpoints\stable_audio_3_medium_base.safetensors"));
  faster_whisper_small = (Test-Path (Join-Path $modelRoot "faster-whisper\small"))
}

$advice = switch ($tier) {
  "24gb-plus" { "Can try the full batch-01 local music pool one model at a time (watch disk and model size); still start with a single model smoke test." }
  "16gb" { "Try smaller quantized models such as ACE Music V1 Flash INT8; the full 24GB batch pool may not fit. Third-party API (BYOK) is the easiest alternative." }
  "8-12gb" { "Prefer third-party API (BYOK) or small quantized models; the full 4-model local pool is not expected to fit comfortably." }
  default { "No dedicated GPU detected; use third-party API (BYOK) or a CPU-friendly small model. Expect slow generation if running locally." }
}

$report = [ordered]@{
  schema = "midicn.studio.deploy-check/v1"
  generated_at = (Get-Date).ToString("o")
  machine_name = $env:COMPUTERNAME
  os = @{ caption = [string]$os.Caption; version = [string]$os.Version; architecture = [string]$os.OSArchitecture }
  cpu = @{ name = [string]$cpu.Name; cores = [int]$cpu.NumberOfCores; logical = [int]$cpu.NumberOfLogicalProcessors }
  memory = @{ total_gb = $ramTotalGb; free_gb = $ramFreeGb }
  gpus = $gpus
  max_vram_mb = $maxVramMb
  hardware_tier = $tier
  recommendation = $advice
  disks = $drives
  tools = $tools
  local_ports = $ports
  model_hints = $modelHints
  privacy = "Runs locally; no data is uploaded. Review the JSON before sharing."
}

$json = $report | ConvertTo-Json -Depth 8
if (-not $OutputPath) {
  $stamp = (Get-Date).ToString("yyyyMMdd-HHmmss")
  $OutputPath = Join-Path $env:TEMP ("midicn-studio-deploy-check-" + $stamp + ".json")
}
[System.IO.File]::WriteAllText($OutputPath, $json, (New-Object System.Text.UTF8Encoding($false)))
Write-Output $json
Write-Output ""
Write-Output ("Report saved: " + $OutputPath)
Write-Output "Copy the JSON back into the workbench/deploy page or keep it with your project notes. Nothing was uploaded."