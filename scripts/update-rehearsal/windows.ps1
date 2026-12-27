<#
.SYNOPSIS
  Rehearse the in-app update on Windows: install the published release, press
  the update button, and check the candidate comes up in its place.

.DESCRIPTION
  The updater that runs is the one already installed — the published release's,
  not the candidate's — so this installs that release exactly as a user has it
  and drives it through the same calls the dashboard's button makes:

    1. install the baseline (.msi through msiexec, or the .zip unpacked)
    2. point api.github.com and github.com at fake-github.ts (hosts file and a
       throwaway CA), which offers the candidate as the latest release
    3. start LifeKernl through start.bat, as the Start Menu shortcut does
    4. GET /api/update/status?fresh=1  -> the candidate must be offered
    5. POST /api/update/apply          -> 202, the kernel exits
    6. wait until the kernel answers again and reports the candidate version
    7. check the install: one MSI product at the new version, or the same
       folder holding the new version; the data directory untouched

  Everything it saw goes to <Work>\evidence, which the workflow uploads.

  Runs on a throwaway CI machine: it edits the hosts file, trusts a CA in the
  machine's Root store and installs software. Do not run it on your own PC.
#>
param(
  [Parameter(Mandatory)][ValidateSet("msi", "zip")][string]$Kind,
  [Parameter(Mandatory)][string]$Baseline,      # the published .msi or .zip
  [Parameter(Mandatory)][string]$FromVersion,   # its version, e.g. 0.5.2
  [Parameter(Mandatory)][string]$Version,       # the candidate's, e.g. 0.6.0
  [Parameter(Mandatory)][string]$CandidateDir,  # the candidate's release files
  [Parameter(Mandatory)][string]$Work,
  # The installed copy must refuse the update and keep running: 0.5.2, whose
  # helper hangs, offered a release that publishes no asset under its names.
  [switch]$ExpectRefusal
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$Repo = "kernl-rehearsal/kernl"   # not a real repo: if the hosts file is ignored, the check finds nothing
$Port = 3086
$Evidence = Join-Path $Work "evidence"
New-Item -ItemType Directory -Force -Path $Work, $Evidence | Out-Null
$HostsFile = "$env:SystemRoot\System32\drivers\etc\hosts"
$HostsMark = "# kernl-update-rehearsal"
# The Kernl names: the install under test may predate the rename, a later one
# keeps using the folders it finds, and a new one leaves junctions there.
$DataDir = Join-Path $env:LOCALAPPDATA "Kernl"
$ConfigDir = Join-Path $env:APPDATA "Kernl"
$KernlLog = Join-Path $Evidence "kernl-start.log"
$failed = $null
$watch = $null
$server = $null
$InstallDir = $null

function Step([string]$t) { Write-Host ""; Write-Host "==> $t" }
function Fail([string]$m) { throw $m }

function Get-Health {
  try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/health" -UseBasicParsing -TimeoutSec 5 -SkipHttpErrorCheck
    return $r.StatusCode
  } catch { return 0 }
}

function Wait-Health([int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if ((Get-Health) -eq 200) { return $true }
    Start-Sleep -Seconds 2
  }
  return $false
}

function Get-Token {
  $f = Join-Path $DataDir "data\.kernel-auth-token"
  if (Test-Path $f) { return (Get-Content $f -Raw).Trim() }
  return $null
}

function Get-UpdateStatus([switch]$Fresh) {
  $q = if ($Fresh) { "?fresh=1" } else { "" }
  return Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/update/status$q" -TimeoutSec 60 `
    -Headers @{ Authorization = "Bearer $(Get-Token)" }
}

$TaskTitle = "written-before-the-update"

# One MCP tool call, as a client makes it.
function Invoke-Tool([string]$Name, [hashtable]$Arguments) {
  $h = @{ Authorization = "Bearer $(Get-Token)"; Accept = "application/json, text/event-stream" }
  $uri = "http://127.0.0.1:$Port/mcp"
  $init = @{ jsonrpc = "2.0"; id = 1; method = "initialize"; params = @{ protocolVersion = "2025-06-18"; capabilities = @{}; clientInfo = @{ name = "rehearsal"; version = "1" } } }
  $r = Invoke-WebRequest -Method Post -Uri $uri -Headers $h -ContentType "application/json" -Body ($init | ConvertTo-Json -Depth 6 -Compress) -UseBasicParsing -TimeoutSec 60
  $h["mcp-session-id"] = "$($r.Headers['mcp-session-id'])"
  Invoke-WebRequest -Method Post -Uri $uri -Headers $h -ContentType "application/json" -Body '{"jsonrpc":"2.0","method":"notifications/initialized"}' -UseBasicParsing -TimeoutSec 60 | Out-Null
  $call = @{ jsonrpc = "2.0"; id = 2; method = "tools/call"; params = @{ name = $Name; arguments = $Arguments } }
  $r = Invoke-WebRequest -Method Post -Uri $uri -Headers $h -ContentType "application/json" -Body ($call | ConvertTo-Json -Depth 6 -Compress) -UseBasicParsing -TimeoutSec 60
  $text = if ($r.Content -is [byte[]]) { [Text.Encoding]::UTF8.GetString($r.Content) } else { "$($r.Content)" }
  if ($text -match '"isError":true') { Fail "$Name failed: $text" }
  return $text
}

# An install that began as Kernl keeps that folder and gets no other; one that
# began as LifeKernl has the real folder there and Kernl as a junction to it.
function Check-Folders {
  foreach ($root in @($env:LOCALAPPDATA, $env:APPDATA)) {
    $old = Get-Item (Join-Path $root "Kernl") -Force -ErrorAction SilentlyContinue
    $new = Get-Item (Join-Path $root "LifeKernl") -Force -ErrorAction SilentlyContinue
    Write-Host "  $root\: Kernl=$(if ($old) { if ($old.LinkType) { $old.LinkType } else { 'folder' } } else { 'none' }) LifeKernl=$(if ($new) { 'folder' } else { 'none' })"
    if (-not $old) { Fail "no Kernl in $root" }
    if ($Renamed -and (-not $new -or $old.LinkType -ne "Junction")) { Fail "a new install must have LifeKernl in $root, with Kernl as a junction to it" }
    if (-not $Renamed -and ($new -or $old.LinkType)) { Fail "an install from before the rename must keep its Kernl folder in $root, and only that" }
  }
}

try {
  # ── 1. The baseline, installed the way a user installs it ─────────────────
  Step "Install the baseline v$FromVersion ($Kind)"
  if ($Kind -eq "msi") {
    $p = Start-Process msiexec.exe -Wait -PassThru `
      -ArgumentList "/i", "`"$Baseline`"", "/quiet", "/norestart", "/l*v", "`"$Evidence\msi-install-baseline.log`""
    if ($p.ExitCode -ne 0) { Fail "msiexec installing the baseline exited $($p.ExitCode)" }
    $InstallDir = "C:\Program Files\Kernl"
  } else {
    $unpack = Join-Path $Work "portable"
    Expand-Archive -Path $Baseline -DestinationPath $unpack -Force
    $bat = Get-ChildItem $unpack -Recurse -Filter start.bat | Select-Object -First 1
    if (-not $bat) { Fail "no start.bat inside $Baseline" }
    $InstallDir = $bat.DirectoryName
  }
  Write-Host "installed at $InstallDir"
  # Which name this release gives its folders on a machine that has none.
  $Renamed = [bool](Select-String -Path (Join-Path $InstallDir "start.bat") -Pattern "LOCALAPPDATA%\LifeKernl" -SimpleMatch -Quiet)
  if ($Renamed) { $ConfigDir = Join-Path $env:APPDATA "LifeKernl" }
  Write-Host "a new install of it uses: $(if ($Renamed) { 'LifeKernl' } else { 'Kernl' })"
  foreach ($f in @("bun.exe", "mcp-server.js", "start.bat")) {
    if (-not (Test-Path (Join-Path $InstallDir $f))) { Fail "baseline install lacks $f" }
  }

  # ── 2. GitHub, as far as this machine can tell ────────────────────────────
  Step "Throwaway CA and a certificate for api.github.com + github.com"
  $openssl = "C:\Program Files\Git\usr\bin\openssl.exe"
  if (-not (Test-Path $openssl)) { $openssl = (Get-Command openssl.exe).Source }
  Push-Location $Work
  & $openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.crt -days 2 `
    -subj "/CN=Kernl update rehearsal CA" `
    -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" 2>&1 | Out-Null
  & $openssl req -newkey rsa:2048 -nodes -keyout server.key -out server.csr -subj "/CN=api.github.com" 2>&1 | Out-Null
  Set-Content -Path ext.cnf -Encoding ascii -Value @(
    "subjectAltName=DNS:api.github.com,DNS:github.com",
    "basicConstraints=CA:FALSE",
    "keyUsage=critical,digitalSignature,keyEncipherment",
    "extendedKeyUsage=serverAuth")
  & $openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out server.crt -days 2 -extfile ext.cnf 2>&1 | Out-Null
  Pop-Location
  foreach ($f in @("ca.crt", "server.crt", "server.key")) {
    if (-not (Test-Path (Join-Path $Work $f))) { Fail "openssl did not produce $f" }
  }
  $Ca = Join-Path $Work "ca.crt"
  certutil.exe -addstore -f Root $Ca | Out-Null

  Step "Fake GitHub offering v$Version"
  $env:REHEARSAL_VERSION = $Version
  $env:REHEARSAL_REPO = $Repo
  $env:REHEARSAL_ASSETS = $CandidateDir
  $env:REHEARSAL_CERT = Join-Path $Work "server.crt"
  $env:REHEARSAL_KEY = Join-Path $Work "server.key"
  $env:REHEARSAL_LOG = Join-Path $Evidence "fake-github.log"
  $server = Start-Process bun -PassThru -WindowStyle Hidden `
    -ArgumentList "`"$PSScriptRoot\fake-github.ts`"" `
    -RedirectStandardOutput (Join-Path $Evidence "fake-github.out") `
    -RedirectStandardError (Join-Path $Evidence "fake-github.err")

  Add-Content -Path $HostsFile -Encoding ascii -Value "`r`n127.0.0.1 api.github.com $HostsMark`r`n127.0.0.1 github.com $HostsMark"
  ipconfig /flushdns | Out-Null

  # curl.exe uses Schannel and the machine's Root store: this proves the hosts
  # entry and the CA, independently of what the kernel's runtime trusts.
  # --ssl-no-revoke: Schannel also asks the CA whether the certificate was
  # revoked, and a throwaway CA publishes no revocation list, so without it
  # every handshake fails (curl exit 35) before a request is sent.
  Write-Host "api.github.com resolves to: $(([System.Net.Dns]::GetHostAddresses('api.github.com') | ForEach-Object { $_.IPAddressToString }) -join ', ')"
  $latest = $null
  $lastErr = ""
  foreach ($i in 1..30) {
    $out = & curl.exe -sS --ssl-no-revoke "https://api.github.com/repos/$Repo/releases/latest" 2>&1
    if ($LASTEXITCODE -eq 0 -and "$out" -match "v$([regex]::Escape($Version))") { $latest = "$out"; break }
    $lastErr = "curl exit $LASTEXITCODE`: $out"
    Start-Sleep -Seconds 2
  }
  if (-not $latest) { Fail "the fake GitHub never answered on https://api.github.com ($lastErr)" }
  Write-Host "api.github.com answers: v$Version is the latest release"

  # The kernel runs on the bun.exe inside the install, which keeps its own CA
  # list. Ask the installed runtime itself, so a refusal here reads as "the
  # rehearsal could not reach it", not as an updater bug.
  $env:NODE_EXTRA_CA_CERTS = $Ca
  $env:NODE_USE_SYSTEM_CA = "1"
  $probe = & "$InstallDir\bun.exe" -e "const r = await fetch('https://api.github.com/repos/$Repo/releases/latest'); console.log(r.status + ' ' + (await r.json()).tag_name)" 2>&1
  Write-Host "installed bun.exe sees: $probe"
  if ("$probe" -notmatch "200 v$([regex]::Escape($Version))") {
    Fail "the installed bun.exe does not trust the rehearsal CA ($probe); the rehearsal cannot reach the updater"
  }

  # ── Does a detached child outlive the installed runtime? ─────────────────
  # The updater hands off to a helper started exactly like this
  # (install.ts startDetached: ComSpec /d /c <script>, detached, stdio ignored,
  # unref) and then exits. If the runtime takes its children down with it, no
  # update can finish. Asked here in isolation, so the answer does not depend
  # on the rest of the run.
  Step "Detached-child probe with the installed bun.exe"
  $probeDir = Join-Path $Work "probe"
  New-Item -ItemType Directory -Force -Path $probeDir | Out-Null
  $marker = Join-Path $probeDir "survived.txt"
  Set-Content -Path (Join-Path $probeDir "child.cmd") -Encoding ascii -Value @(
    "@echo off",
    "`"%SystemRoot%\System32\ping.exe`" -n 8 127.0.0.1 >nul",
    "echo survived> `"$marker`"")
  Set-Content -Path (Join-Path $probeDir "parent.mjs") -Encoding ascii -Value @(
    'import { spawn } from "node:child_process";',
    'const c = spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", process.argv[2]], { detached: true, stdio: "ignore", windowsHide: true });',
    'c.once("error", (e) => { console.log("spawn failed: " + e.message); process.exit(1); });',
    'c.once("spawn", () => { c.unref(); console.log("child pid " + c.pid); setTimeout(() => process.exit(0), 1000); });')
  & "$InstallDir\bun.exe" (Join-Path $probeDir "parent.mjs") (Join-Path $probeDir "child.cmd") 2>&1 | ForEach-Object { Write-Host "  parent: $_" }
  Start-Sleep -Seconds 15
  if (Test-Path $marker) {
    Write-Host "PROBE: the detached child outlived bun.exe"
    "survived" | Set-Content (Join-Path $Evidence "probe-detached.txt")
  } else {
    Write-Host "::warning::PROBE: the detached child died with bun.exe: the runtime takes its children down when it exits"
    "killed" | Set-Content (Join-Path $Evidence "probe-detached.txt")
  }

  # ── 3. LifeKernl, started the way the shortcut starts it ──────────────────────
  Step "Point the installed LifeKernl at the fake release and start it"
  New-Item -ItemType Directory -Force -Path $ConfigDir | Out-Null
  $envFile = Join-Path $ConfigDir ".env"
  $example = Join-Path $InstallDir "env.example"
  if ((Test-Path $example) -and -not (Test-Path $envFile)) { Copy-Item $example $envFile }
  # start.bat reads KEY=value lines from this file into the kernel's
  # environment, on the first start and on the relaunch after the update.
  Add-Content -Path $envFile -Encoding ascii -Value @(
    "",
    "KERNEL_UPDATE_REPO=$Repo",
    "NODE_EXTRA_CA_CERTS=$Ca",
    "NODE_USE_SYSTEM_CA=1")
  Remove-Item Env:NODE_EXTRA_CA_CERTS, Env:NODE_USE_SYSTEM_CA -ErrorAction SilentlyContinue

  Start-Process cmd.exe -WindowStyle Hidden `
    -ArgumentList "/c", "`"`"$InstallDir\start.bat`" > `"$KernlLog`" 2>&1`""
  if (-not (Wait-Health 300)) { Fail "v$FromVersion never answered /api/health within 5 minutes" }
  if (-not (Get-Token)) { Fail "no API token in $DataDir\data after the first boot" }
  Write-Host "v$FromVersion is up"

  Check-Folders
  $tokenBefore = Get-Token
  if (-not $ExpectRefusal) {
    Invoke-Tool "kernel_tasks_create" @{ title = $TaskTitle } | Out-Null
    if ((Invoke-Tool "kernel_tasks_list" @{}) -notmatch $TaskTitle) { Fail "the task written before the update cannot be read back" }
    Write-Host "wrote a task to look for after the update"
  }

  # ── 4. The notice ─────────────────────────────────────────────────────────
  Step "Ask for updates, as the dashboard does"
  $status = Get-UpdateStatus -Fresh
  $status | ConvertTo-Json -Depth 6 | Tee-Object -FilePath (Join-Path $Evidence "status-before.json")
  if ($status.current -ne $FromVersion) { Fail "the installed copy reports $($status.current), expected $FromVersion" }
  if (-not $status.updateAvailable -or $status.latest -ne $Version) {
    Fail "v$FromVersion was not offered v$Version (latest=$($status.latest), reason=$($status.reason))"
  }

  # ── 5. The button ─────────────────────────────────────────────────────────
  Step "Press the update button"
  # Who is running, every 2 s for 4 minutes from here: shows whether the
  # helper started, outlived the kernel, ran msiexec or the swap, and relaunched.
  $procLog = Join-Path $Evidence "processes.log"
  $watch = Start-Job -ArgumentList $procLog -ScriptBlock {
    param($out)
    $names = "bun.exe", "cmd.exe", "powershell.exe", "pwsh.exe", "msiexec.exe", "tasklist.exe", "ping.exe", "robocopy.exe", "curl.exe", "mtw-server.exe"
    foreach ($i in 1..120) {
      $stamp = (Get-Date).ToString("HH:mm:ss")
      Get-CimInstance Win32_Process | Where-Object { $names -contains $_.Name } | ForEach-Object {
        $cl = "$($_.CommandLine)"; if ($cl.Length -gt 220) { $cl = $cl.Substring(0, 220) }
        "$stamp pid=$($_.ProcessId) ppid=$($_.ParentProcessId) $($_.Name) $cl"
      } | Add-Content -Path $out
      "$stamp ----" | Add-Content -Path $out
      Start-Sleep -Seconds 2
    }
  }
  $t0 = Get-Date
  $apply = Invoke-WebRequest -Method Post -Uri "http://127.0.0.1:$Port/api/update/apply" -UseBasicParsing `
    -Headers @{ Authorization = "Bearer $(Get-Token)" } -TimeoutSec 1200 -SkipHttpErrorCheck
  $apply.Content | Tee-Object -FilePath (Join-Path $Evidence "apply-response.json")
  if ($ExpectRefusal) {
    if ($apply.StatusCode -eq 202) { Fail "v$FromVersion accepted the update (202): it would run its helper" }
    Write-Host "refused with $($apply.StatusCode): $($apply.Content)"
    Step "Check v$FromVersion is still up, 30 s later"
    Start-Sleep -Seconds 30
    if ((Get-Health) -ne 200) { Fail "v$FromVersion stopped answering after refusing the update" }
    $s = Get-UpdateStatus
    $s | ConvertTo-Json -Depth 6 | Tee-Object -FilePath (Join-Path $Evidence "status-after.json")
    if ($s.current -ne $FromVersion) { Fail "answering as $($s.current), expected $FromVersion" }
    if (-not (Get-Token)) { Fail "the API token is gone" }
    Write-Host ""
    Write-Host "PASS: v$FromVersion refused v$Version and kept running ($Kind)"
    # Leaves the script through finally; the caller reads $LASTEXITCODE,
    # which still holds whatever native command ran last.
    $global:LASTEXITCODE = 0
    return
  }
  if ($apply.StatusCode -ne 202) { Fail "/api/update/apply answered $($apply.StatusCode): $($apply.Content)" }
  Write-Host "202 after $([int]((Get-Date) - $t0).TotalSeconds)s: the kernel is handing over to the helper"

  # ── 6. Down, then up as the candidate ─────────────────────────────────────
  Step "Wait for v$Version to answer"
  $sawDown = $false
  $upAs = $null
  $deadline = (Get-Date).AddMinutes(10)
  while ((Get-Date) -lt $deadline) {
    if ((Get-Health) -ne 200) { $sawDown = $true }
    elseif ($sawDown) {
      try {
        $s = Get-UpdateStatus
        if ($s.current -eq $Version) { $upAs = $s; break }
        Write-Host "  answering as $($s.current)"
      } catch { }
    }
    Start-Sleep -Seconds 3
  }
  if (-not $sawDown) { Fail "the kernel never went down after the 202: the helper did not take over" }
  if (-not $upAs) { Fail "v$Version did not come up within 10 minutes of the button" }
  $secs = [int]((Get-Date) - $t0).TotalSeconds
  Write-Host "v$Version answered $secs s after the button"
  Get-UpdateStatus -Fresh | ConvertTo-Json -Depth 6 | Tee-Object -FilePath (Join-Path $Evidence "status-after.json")

  # ── 7. What the machine looks like now ────────────────────────────────────
  Step "Check the install"
  if ($Kind -eq "msi") {
    $keys = "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*",
            "HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*"
    $entries = @(Get-ItemProperty $keys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match "^(Life)?Kernl" })
    $entries | Select-Object DisplayName, DisplayVersion, InstallLocation, PSChildName |
      Format-Table -AutoSize | Out-String | Tee-Object -FilePath (Join-Path $Evidence "installed-products.txt")
    if ($entries.Count -ne 1) { Fail "$($entries.Count) LifeKernl entries in Programs and Features, expected exactly 1" }
    $msiVersion = ($Version -split "-")[0]
    if (-not "$($entries[0].DisplayVersion)".StartsWith($msiVersion)) {
      Fail "Programs and Features lists $($entries[0].DisplayVersion), expected $msiVersion"
    }
    if ("$($entries[0].DisplayName)" -notmatch "^LifeKernl") { Fail "Programs and Features still says $($entries[0].DisplayName)" }
    $links = @(Get-ChildItem "$env:ProgramData\Microsoft\Windows\Start Menu\Programs" -Recurse -Filter "*Kernl*.lnk" | ForEach-Object { $_.FullName })
    Write-Host "Start Menu: $($links -join '; ')"
    if (-not ($links -match "LifeKernl")) { Fail "no LifeKernl shortcut in the Start Menu" }
    if ($links -match "\\Kernl\.lnk$") { Fail "the old Kernl shortcut is still in the Start Menu" }
  } else {
    $pkg = Get-Content (Join-Path $InstallDir "package.json") -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
    Write-Host "package.json in $InstallDir says $($pkg.version)"
    Get-ChildItem (Split-Path $InstallDir) | Format-Table Name, LastWriteTime -AutoSize |
      Out-String | Tee-Object -FilePath (Join-Path $Evidence "install-parent.txt")
  }
  if ((Get-Token) -ne $tokenBefore) { Fail "the API token changed: the update touched the data directory" }
  if ((Invoke-Tool "kernel_tasks_list" @{}) -notmatch $TaskTitle) { Fail "the task written before the update is gone" }
  Write-Host "token and data kept"
  Check-Folders
  $printed = (& cmd.exe /d /c "`"$InstallDir\start.bat`" token" 2>$null | Out-String).Trim()
  if ($printed -ne $tokenBefore) { Fail "start.bat token does not print the API token" }

  Write-Host ""
  Write-Host "PASS: v$FromVersion -> v$Version through the update button ($Kind), $secs s"
} catch {
  $failed = "$_"
  Write-Host "::error::update rehearsal ($Kind): $failed"
} finally {
  # ── Evidence, and the machine put back ────────────────────────────────────
  Step "Collect evidence"
  Get-Process bun, mtw-server, whisper-cli -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  if (Test-Path $HostsFile) {
    (Get-Content $HostsFile) | Where-Object { $_ -notmatch [regex]::Escape($HostsMark) } | Set-Content $HostsFile -Encoding ascii
  }
  foreach ($src in @(
      (Join-Path $DataDir "logs"),
      (Join-Path $ConfigDir ".env"))) {
    if (Test-Path $src) { Copy-Item $src -Destination $Evidence -Recurse -Force -ErrorAction SilentlyContinue }
  }
  Get-ChildItem (Join-Path $DataDir "data") -Filter "update*" -ErrorAction SilentlyContinue |
    Copy-Item -Destination $Evidence -Force -ErrorAction SilentlyContinue
  if ($watch) { Stop-Job $watch -ErrorAction SilentlyContinue; Remove-Job $watch -Force -ErrorAction SilentlyContinue }
  # What the install looks like now, whichever way the run ended.
  if ($InstallDir) {
    Get-ChildItem -Force (Split-Path $InstallDir) -ErrorAction SilentlyContinue | Format-Table Mode, Name, LastWriteTime -AutoSize |
      Out-String | Set-Content (Join-Path $Evidence "install-parent-final.txt")
    Get-ItemProperty "HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*", "HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*" -ErrorAction SilentlyContinue |
      Where-Object { $_.DisplayName -match "^(Life)?Kernl" } | Select-Object DisplayName, DisplayVersion, PSChildName |
      Format-Table -AutoSize | Out-String | Set-Content (Join-Path $Evidence "installed-products-final.txt")
  }
  # The helper and its log live in a staging folder under TEMP or next to the
  # install; the one next to the install starts with a dot.
  $staging = Join-Path $Evidence "staging"
  New-Item -ItemType Directory -Force -Path $staging | Out-Null
  foreach ($root in @($env:TEMP, (Split-Path $InstallDir -ErrorAction SilentlyContinue))) {
    if (-not $root -or -not (Test-Path $root)) { continue }
    Get-ChildItem $root -Directory -Force -Filter "*kernl-update*" -ErrorAction SilentlyContinue | ForEach-Object {
      Get-ChildItem $_.FullName -Recurse -Include *.log, *.ps1, *.cmd, *.json, *.txt -ErrorAction SilentlyContinue |
        Where-Object { $_.Length -lt 5MB } |
        Copy-Item -Destination $staging -Force -ErrorAction SilentlyContinue
    }
  }
  Get-ChildItem $env:TEMP -Filter "MSI*.LOG" -ErrorAction SilentlyContinue |
    Copy-Item -Destination $Evidence -Force -ErrorAction SilentlyContinue
  if ($server) { Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue }
}

if ($failed) { exit 1 }
exit 0
