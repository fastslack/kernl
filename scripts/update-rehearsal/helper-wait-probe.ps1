<#
.SYNOPSIS
  Does the update helper's wait-for-exit loop finish when the kernel starts it?

.DESCRIPTION
  The update rehearsal showed the helper stuck in its first
  `tasklist /FI "PID eq <kernel>" | find "<kernel>"`: tasklist ran once and the
  helper then sat for minutes with no further step. This reproduces that loop
  outside LifeKernl, started the way install.ts startDetached starts it (ComSpec
  /d /c <script>, detached, stdio ignored, windowsHide, unref), from a bun
  parent that exits a few seconds later, and compares ways of writing the wait.

  Each variant writes a marker when its loop ends. Runs on a throwaway CI
  machine.
#>
param([Parameter(Mandatory)][string]$Bun, [Parameter(Mandatory)][string]$Work)

$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force -Path $Work | Out-Null

$variants = [ordered]@{
  # What v0.5.2 generates.
  "pipe-find" = '"%SYS%\tasklist.exe" /FI "PID eq %PARENT%" 2>nul | "%SYS%\find.exe" "%PARENT%" >nul'
  # Same pipe, no quotes around the executables.
  "pipe-find-unquoted" = 'tasklist.exe /FI "PID eq %PARENT%" 2>nul | find.exe "%PARENT%" >nul'
  # No pipe: tasklist's output to a file, then find on the file.
  "file-find" = '"%SYS%\tasklist.exe" /FI "PID eq %PARENT%" /NH >"%WORK%\tl-%NAME%-%tries%.txt" 2>&1 & "%SYS%\find.exe" "%PARENT%" "%WORK%\tl-%NAME%-%tries%.txt" >nul'
  # No tasklist: PowerShell asks for the process and exits 1 once it is gone.
  "ps-poll" = '"%SYS%\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "if (Get-Process -Id %PARENT% -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }" <nul >nul 2>&1'
  # Same, blocking on the exit for up to 60 s instead of polling.
  "ps-waitforexit" = '"%SYS%\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$p = Get-Process -Id %PARENT% -ErrorAction SilentlyContinue; if ($null -eq $p -or $p.WaitForExit(60000)) { exit 1 } else { exit 0 }" <nul >nul 2>&1'
}

$parent = Join-Path $Work "parent.mjs"
Set-Content -Path $parent -Encoding ascii -Value @(
  'import { spawn } from "node:child_process";',
  'const [script, name, work] = process.argv.slice(2);',
  'const c = spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", script], {',
  '  detached: true, stdio: "ignore", windowsHide: true,',
  '  env: { ...process.env, PARENT: String(process.pid), NAME: name, WORK: work },',
  '});',
  'c.once("error", (e) => { console.log("spawn failed: " + e.message); process.exit(1); });',
  'c.once("spawn", () => { c.unref(); console.log(name + ": parent " + process.pid + ", helper " + c.pid + ", spawned " + new Date().toISOString()); setTimeout(() => { console.log(name + ": parent exits " + new Date().toISOString()); process.exit(0); }, 8000); });')

foreach ($name in $variants.Keys) {
  $script = Join-Path $Work "$name.cmd"
  $marker = Join-Path $Work "$name.done"
  Set-Content -Path $script -Encoding ascii -Value @(
    "@echo off",
    "setlocal EnableExtensions",
    "set `"SYS=%SystemRoot%\System32`"",
    "set /a tries=0",
    ":wait",
    "echo %time% try %tries% >> `"%WORK%\%NAME%.trace`"",
    $variants[$name],
    "if errorlevel 1 goto gone",
    "set /a tries+=1",
    "if %tries% GEQ 60 goto gave_up",
    "`"%SYS%\ping.exe`" -n 2 127.0.0.1 >nul",
    "goto wait",
    ":gave_up",
    "echo gave-up after %tries% > `"$marker`"",
    "exit /b 1",
    ":gone",
    "echo parent-gone after %tries% at %time% > `"$marker`"",
    "exit /b 0")
  & $Bun $parent $script $name $Work 2>&1 | ForEach-Object { Write-Host "  $_" }
}

Write-Host "waiting 40 s for the helpers"
Start-Sleep -Seconds 40

$bad = 0
foreach ($name in $variants.Keys) {
  $marker = Join-Path $Work "$name.done"
  $trace = Join-Path $Work "$name.trace"
  $tries = if (Test-Path $trace) { (Get-Content $trace).Count } else { 0 }
  if (Test-Path $marker) {
    Write-Host ("{0,-20} FINISHED: {1} (loop ran {2} times)" -f $name, (Get-Content $marker -Raw).Trim(), $tries)
  } else {
    $bad++
    Write-Host ("{0,-20} STUCK (loop ran {1} times)" -f $name, $tries)
  }
}
Get-ChildItem $Work -Filter "tl-*.txt" | ForEach-Object { Write-Host "--- $($_.Name)"; Get-Content $_.FullName | Write-Host }
Get-CimInstance Win32_Process | Where-Object { $_.Name -in "cmd.exe", "find.exe", "tasklist.exe", "ping.exe" } |
  Select-Object ProcessId, ParentProcessId, Name, CommandLine | Format-Table -AutoSize | Out-String -Width 300 | Write-Host
exit 0
