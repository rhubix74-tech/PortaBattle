# Rebuilds the sprite list that index.html embeds (the block between /*SPRITES-START*/ and /*SPRITES-END*/).
# Run it from your PortaBattle folder (the one that contains index.html and sprites\) whenever you add or remove sprites:
#
#     powershell -ExecutionPolicy Bypass -File tools\update-sprite-manifest.ps1
#
# Optional: -Html path\to\index.html  -Dir path\to\sprites
param(
  [string]$Html = "index.html",
  [string]$Dir  = "sprites"
)
$ErrorActionPreference = "Stop"

$htmlPath = (Resolve-Path -LiteralPath $Html).Path
$dirPath  = (Resolve-Path -LiteralPath $Dir).Path

$parts = @()
$summary = @()
foreach ($d in (Get-ChildItem -LiteralPath $dirPath -Directory | Sort-Object Name)) {
  $files = @(Get-ChildItem -LiteralPath $d.FullName -File | Where-Object { $_.Extension -match '^\.(gif|png)$' })
  if ($files.Count -eq 0) { continue }
  $exts = @($files | ForEach-Object { $_.Extension.ToLower().TrimStart('.') } | Sort-Object -Unique)
  if ($exts.Count -gt 1) { throw "sprites\$($d.Name) mixes file types ($($exts -join ', ')); keep one type per folder" }
  $names = ($files | ForEach-Object { $_.BaseName } | Sort-Object) -join ','
  $parts += '"' + $d.Name + '":{"e":"' + $exts[0] + '","n":"' + $names + '"}'
  $summary += ($d.Name + " " + $files.Count)
}
$block = '/*SPRITES-START*/const SPRM={' + ($parts -join ',') + '};/*SPRITES-END*/'

$utf8 = New-Object System.Text.UTF8Encoding($false)
$text = [System.IO.File]::ReadAllText($htmlPath, $utf8)
$pattern = '(?s)/\*SPRITES-START\*/.*?/\*SPRITES-END\*/'
if (-not [regex]::IsMatch($text, $pattern)) { throw "markers not found in $htmlPath" }
$text = [regex]::Replace($text, $pattern, { param($m) $block })
[System.IO.File]::WriteAllText($htmlPath, $text, $utf8)

Write-Host ("sprite list updated: " + ($summary -join ", "))
