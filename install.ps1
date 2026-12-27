# DuckView 1-line installer for Windows (PowerShell)
# Usage: irm https://raw.githubusercontent.com/Duckkiru/duckview/main/install.ps1 | iex
# Copyright (c) 2026 Duckkiru (https://github.com/Duckkiru) - SPDX-License-Identifier: MIT

$ErrorActionPreference = 'Stop'

function Find-IdeClis {
  $found = [System.Collections.Generic.List[object]]::new()
  $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)

  $addIfFound = {
    param([string]$Name, [string]$Path)
    if ($Path -and (Test-Path $Path) -and $seen.Add($Path)) {
      $found.Add([pscustomobject]@{ Name = $Name; Exe = $Path })
    }
  }

  # 1. Check commands already in PATH
  $pathCandidates = @(
    @{ Name = 'Antigravity IDE'; Cmd = 'antigravity-ide' },
    @{ Name = 'Antigravity IDE'; Cmd = 'antigravity' },
    @{ Name = 'VS Code';         Cmd = 'code' },
    @{ Name = 'Cursor';          Cmd = 'cursor' },
    @{ Name = 'Windsurf';        Cmd = 'windsurf' }
  )
  foreach ($item in $pathCandidates) {
    $cmd = Get-Command $item.Cmd -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd -and $cmd.Source) {
      & $addIfFound $item.Name $cmd.Source
    }
  }

  # 2. Search common per-user & system install roots (works even when CLI is not in PATH or drive differs)
  $roots = @(
    "$env:LOCALAPPDATA\Programs",
    $env:ProgramFiles,
    ${env:ProgramFiles(x86)}
  ) | Where-Object { $_ -and (Test-Path $_) }

  $folderSpecs = @(
    @{ Name = 'Antigravity IDE'; Dir = 'Antigravity IDE';   Rel = 'bin\antigravity-ide.cmd' },
    @{ Name = 'Antigravity IDE'; Dir = 'Antigravity';       Rel = 'bin\antigravity.cmd' },
    @{ Name = 'VS Code';         Dir = 'Microsoft VS Code'; Rel = 'bin\code.cmd' },
    @{ Name = 'Cursor';          Dir = 'cursor';            Rel = 'resources\app\bin\cursor.cmd' },
    @{ Name = 'Cursor';          Dir = 'Cursor';            Rel = 'resources\app\bin\cursor.cmd' },
    @{ Name = 'Windsurf';        Dir = 'Windsurf';          Rel = 'bin\windsurf.cmd' }
  )
  foreach ($root in $roots) {
    foreach ($spec in $folderSpecs) {
      & $addIfFound $spec.Name (Join-Path (Join-Path $root $spec.Dir) $spec.Rel)
    }
  }

  # 3. Check Windows Uninstall Registry (handles custom install drives like D:\, E:\)
  $regPaths = @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
  )
  foreach ($rp in $regPaths) {
    Get-ItemProperty $rp -ErrorAction SilentlyContinue | Where-Object {
      $_.DisplayName -match 'Antigravity IDE|Visual Studio Code|Cursor|Windsurf' -and $_.InstallLocation
    } | ForEach-Object {
      $loc = $_.InstallLocation
      $dn = $_.DisplayName
      foreach ($rel in @('bin\antigravity-ide.cmd', 'bin\antigravity.cmd', 'bin\code.cmd', 'bin\cursor.cmd', 'resources\app\bin\cursor.cmd', 'bin\windsurf.cmd')) {
        $candidate = Join-Path $loc $rel
        if (Test-Path $candidate) {
          & $addIfFound $dn $candidate
        }
      }
    }
  }

  return $found
}

$ides = Find-IdeClis
if ($ides.Count -eq 0) {
  Write-Warning 'Khong tim thay Antigravity IDE / VS Code / Cursor / Windsurf tren may nay.'
  return
}

Write-Host 'Dang tai DuckView ban moi nhat tu GitHub Releases...' -ForegroundColor Cyan
$release = Invoke-RestMethod 'https://api.github.com/repos/Duckkiru/duckview/releases/latest'
$asset = $release.assets | Where-Object { $_.name -like '*.vsix' } | Select-Object -First 1
if (-not $asset) {
  throw 'Chua tim thay file .vsix trong GitHub Release moi nhat. Hay cho GitHub Actions build xong.'
}

$tmpVsix = Join-Path $env:TEMP ("duckview-" + [guid]::NewGuid().ToString('N') + '.vsix')
try {
  Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $tmpVsix
  foreach ($ide in $ides) {
    Write-Host "-> Dang cai vao $($ide.Name) ($($ide.Exe))..." -ForegroundColor Green
    & $ide.Exe --install-extension $tmpVsix --force
  }
  Write-Host "`nHoan tat! Nhan Ctrl+Shift+P -> Developer: Reload Window de dung DuckView." -ForegroundColor Cyan
} finally {
  if (Test-Path $tmpVsix) { Remove-Item $tmpVsix -Force -ErrorAction SilentlyContinue }
}
