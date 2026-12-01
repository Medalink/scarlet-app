# Reads and resets the Windows clipboard for e2e/run.mjs, which shares it with the owner's session.
param(
  [Parameter(Mandatory)][ValidateSet("snapshot", "restore", "clear", "read")][string]$Action,
  [string]$File
)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

switch ($Action) {
  "snapshot" {
    $text = if ([Windows.Forms.Clipboard]::ContainsText()) { [Windows.Forms.Clipboard]::GetText() } else { $null }
    [IO.File]::WriteAllText($File, (ConvertTo-Json @{ text = $text }), [Text.UTF8Encoding]::new($false))
  }
  "restore" {
    $saved = Get-Content -Raw -LiteralPath $File | ConvertFrom-Json
    if ($null -ne $saved.text -and $saved.text -ne "") { [Windows.Forms.Clipboard]::SetText($saved.text) } else { [Windows.Forms.Clipboard]::Clear() }
  }
  "clear" { [Windows.Forms.Clipboard]::Clear() }
  "read" {
    $image = $null
    $png = [Windows.Forms.Clipboard]::GetData("PNG")
    if ($png -is [IO.Stream]) { $image = [Drawing.Image]::FromStream($png) }
    elseif ([Windows.Forms.Clipboard]::ContainsImage()) { $image = [Windows.Forms.Clipboard]::GetImage() }
    if ($null -eq $image) { ConvertTo-Json @{ width = 0; height = 0 } -Compress }
    else { ConvertTo-Json @{ width = $image.Width; height = $image.Height } -Compress }
  }
}
