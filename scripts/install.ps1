param(
  [string]$VsixPath = ""
)

if (-not $VsixPath) {
  $latest = Get-ChildItem -Path (Join-Path $PSScriptRoot "..") -Filter "*.vsix" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $latest) {
    Write-Error "Khong tim thay file .vsix. Hay chay 'npm run package' truoc."
    exit 1
  }
  $VsixPath = $latest.FullName
}

Write-Host "Installing: $VsixPath" -ForegroundColor Cyan

$targets = @(
  @{ Name = "Antigravity IDE"; Cmd = "$env:LOCALAPPDATA\Programs\Antigravity IDE\bin\antigravity-ide.cmd" },
  @{ Name = "VS Code"; Cmd = "code" },
  @{ Name = "Cursor"; Cmd = "cursor" },
  @{ Name = "Windsurf"; Cmd = "windsurf" }
)

$installedCount = 0
foreach ($t in $targets) {
  $exe = $null
  if (Test-Path $t.Cmd) {
    $exe = $t.Cmd
  } else {
    $found = Get-Command $t.Cmd -ErrorAction SilentlyContinue
    if ($found) { $exe = $found.Source }
  }

  if ($exe) {
    Write-Host "-> Installing into $($t.Name)..." -ForegroundColor Green
    & $exe --install-extension $VsixPath --force
    if ($LASTEXITCODE -eq 0) { $installedCount++ }
  }
}

if ($installedCount -eq 0) {
  Write-Warning "Khong tim thay CLI cua IDE nao trong PATH. Hay cai thu cong qua Extensions -> Install from VSIX."
} else {
  Write-Host "`nDone! Da cai vao $installedCount IDE. Hay nhan Ctrl+Shift+P -> Developer: Reload Window." -ForegroundColor Cyan
}
