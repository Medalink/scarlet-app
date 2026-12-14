#Requires -Version 7
<#
.SYNOPSIS
Builds, signs and publishes Scarlet (the Windows app and the addon zip) to GitHub releases on Medalink/scarlet-app.

.DESCRIPTION
  release.ps1 -Lane beta [-AppSha <40-hex>] [-Version x.y.z]
                                              build remote main of both repos as <next>-beta, publish a prerelease;
                                              <next> is the highest x.y.z of any tag plus one patch (1.1.7 -> 1.1.8);
                                              -Version sets <next>; it stops if <next> already has a beta;
                                              -AppSha builds that app commit (an ancestor of main, e.g. one the edge
                                              ring passed) instead of main, the addon stays at main
  release.ps1 -Lane release [-From v1.1.115-beta]
                                              rebuild the SAME two commits as that beta (default: the newest beta
                                              for the next version) at <x> and publish the latest release v<x>
  -DryRun                                     build and sign into <Root>\<version>; publish nothing
  -Stores auto|yes|no                         after publishing a release, upload the addon zip to CurseForge and
                                              Wago with publish-stores.ps1: auto and yes do it (default), no
                                              skips it; a beta is never uploaded

Versions come from tags only; no committed file holds one. The app version is passed to tauri with --config at
build time and the addon version is stamped into the TOC inside the zip. The next version is the highest x.y.z over
every version tag (releases, betas, drafts, bare tags) plus one patch, so betas keep counting 1.1.X upward (the first
is 0.4.0); -Version x.y.z sets it by hand for the beta lane.

The installer and the app exe are signed with the Azure Artifact Signing setup that signs the owner's other
products: the sign command comes from -SignCommand (default: the file the Whisper release lane uses) and
authenticates through the cached `az login`. Nothing is published unless the installer and the app exe verify as
Valid with a timestamp, both before upload and again after downloading the published installer.

The app updates itself from GitHub: after the Authenticode signing, the installer and the addon zip are signed with
the updater key (minisign, `tauri signer sign`; the key's place is in docs/RELEASING.md) and `latest.json` lists
them. It is attached to the release, and the release lane makes it the latest release's feed. The fixed
`beta-channel` release holds the feed for the Beta track, replaced whenever the new version is newer than the one
in it. -DryRun builds all of it into <Root>\<version> and publishes nothing.

The installer carries the detail files of the four outdoor cities. Before the build, tools/city-detail.mjs makes them
in app\detail from the website (checked against the pins in app/detail-pins.json), and an extra --config adds
`detail/*.detail` to the bundle's resources beside the maps-dark sheets. If a file cannot be fetched or is not the
pinned one, the lane stops before the build. A commit from before the tool existed builds without the cities.
See docs/RELEASING.md.

A release is created as a draft, filled, then published, so a failed upload never leaves a half release.
See docs/RELEASING.md.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('beta', 'release')][string]$Lane,
    [string]$From,
    [string]$Version,
    [string]$AppSha,
    [switch]$DryRun,
    [ValidateSet('auto', 'yes', 'no')][string]$Stores = 'auto',
    [string]$Root = 'E:\Dev\scratch\scarlet-release',
    [string]$AppRepo = 'Medalink/scarlet-app',
    [string]$AddonRepo = 'Medalink/scarlet',
    [string]$SignCommand = $(if ($env:SCARLET_SIGN_COMMAND) { $env:SCARLET_SIGN_COMMAND } else { 'C:\Users\medal\.whisper-release-keys\rewrite\windows\sign-command.json' }),
    [string]$TargetDir = 'E:\Dev\caches\scarlet\target-release',
    [string]$ToolCache,
    [switch]$AllowToolCacheOnC,
    [string]$UpdaterKey = $(if ($env:SCARLET_UPDATER_KEY) { $env:SCARLET_UPDATER_KEY } else { 'E:\Dev\secrets\scarlet-updater\scarlet-updater.key' }),
    # Text the notes may hold although it looks like a character name (Name-Surname).
    [string[]]$AllowNotesText = @(),
    # -DryRun only, for trying the updater: another tauri config merged over the build (a test copy of the app
    # with its own name and identifier, so it never touches a real install) and the address the manifest names
    # the installer and the zip at (a local server).
    [string]$TestConfig,
    [string]$TestUrlBase
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$FirstVersion = '0.4.0'
$TimestampUrl = 'http://timestamp.acs.microsoft.com'
$BetaPattern = '^v(\d+\.\d+\.\d+)-beta(?:\.(\d+))?$'
$StablePattern = '^v(\d+\.\d+\.\d+)$'
# The fixed release whose latest.json is the Beta track's feed. Its tag matches neither pattern above.
$FeedTag = 'beta-channel'

function Write-Step([string]$Text) { Write-Host "==> $Text" -ForegroundColor Cyan }

# Runs a native tool; returns its stdout lines and throws with its stderr on a non-zero exit.
function Invoke-Tool([string]$Exe, [string[]]$Arguments) {
    $errPath = (New-TemporaryFile).FullName
    try {
        $out = & $Exe @Arguments 2>$errPath
        if ($LASTEXITCODE -ne 0) {
            $why = (Get-Content -Raw -LiteralPath $errPath)
            throw "$Exe $($Arguments -join ' ') exited $LASTEXITCODE`: $($why ?? '')".Trim()
        }
        return , @($out)
    }
    finally { Remove-Item -LiteralPath $errPath -Force -ErrorAction SilentlyContinue }
}

function Get-Gh([string[]]$Arguments) { Invoke-Tool 'gh' $Arguments }

function ConvertTo-VersionKey([string]$Text) { [version]$Text }

function Get-VersionOrder([string]$Text) {
    if ($Text -notmatch '^(\d+)\.(\d+)\.(\d+)(-beta(?:\.(\d+))?)?$') { throw "'$Text' is not x.y.z, x.y.z-beta or x.y.z-beta.N" }
    $pre = if ($Matches[4]) { '0' + ([int]($Matches[5] ?? 0)).ToString('D6') } else { '1000000' }
    return '{0:D6}.{1:D6}.{2:D6}.{3}' -f [int]$Matches[1], [int]$Matches[2], [int]$Matches[3], $pre
}

# ---- tags -> versions ---------------------------------------------------------------------------------------

function Get-Releases {
    $json = (Get-Gh @('release', 'list', '-R', $AppRepo, '--limit', '1000', '--json', 'tagName,isDraft,isPrerelease,createdAt')) -join "`n"
    if (-not $json) { return , @() }
    return , @($json | ConvertFrom-Json | Where-Object { $_ })
}

function Get-LatestStable([object[]]$Releases) {
    $stable = @($Releases | Where-Object { -not $_.isDraft -and -not $_.isPrerelease -and $_.tagName -match $StablePattern })
    if ($stable.Count -eq 0) { return $null }
    return ($stable | Sort-Object { ConvertTo-VersionKey $_.tagName.TrimStart('v') } -Descending | Select-Object -First 1)
}

function Get-NextVersion([object[]]$Releases) {
    if ($Version) {
        if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "-Version must look like 0.5.0, not '$Version'" }
        return $Version
    }
    $names = @($Releases | ForEach-Object { $_.tagName })
    $names += @(Get-Gh @('api', "repos/$AppRepo/git/matching-refs/tags/v", '--paginate', '--jq', '.[].ref') | ForEach-Object { "$_" -replace '^refs/tags/', '' })
    $top = $null
    foreach ($name in $names) {
        if ($name -notmatch '^v(\d+\.\d+\.\d+)(?:-beta(?:\.\d+)?)?$') { continue }
        $v = ConvertTo-VersionKey $Matches[1]
        if (-not $top -or $v -gt $top) { $top = $v }
    }
    if (-not $top) { return $FirstVersion }
    return "$($top.Major).$($top.Minor).$($top.Build + 1)"
}

function Assert-BetaUnused([object[]]$Releases, [string]$Next) {
    $taken = @($Releases | Where-Object { $_.tagName -match $BetaPattern -and $Matches[1] -eq $Next } | ForEach-Object { $_.tagName })
    $taken += @(Get-Gh @('api', "repos/$AppRepo/git/matching-refs/tags/v$Next-beta", '--jq', '.[].ref') | ForEach-Object { "$_" -replace '^refs/tags/', '' } | Where-Object { $_ -match $BetaPattern })
    if ($taken.Count) { throw "A beta of $Next already exists ($($taken[0])). Pass a newer -Version, or leave it out." }
}

function Get-NewestBeta([object[]]$Releases) {
    $latest = Get-LatestStable $Releases
    $floor = if ($latest) { ConvertTo-VersionKey ($latest.tagName.TrimStart('v')) } else { [version]'0.0.0' }
    $betas = foreach ($r in $Releases) {
        if ($r.isDraft -or $r.tagName -notmatch $BetaPattern) { continue }
        if ((ConvertTo-VersionKey $Matches[1]) -le $floor) { continue }
        [pscustomobject]@{ Tag = $r.tagName; Version = ConvertTo-VersionKey $Matches[1]; Number = [int]($Matches[2] ?? 0) }
    }
    $pick = @($betas | Sort-Object Version, Number -Descending | Select-Object -First 1)
    if ($pick.Count -eq 0) { throw 'There is no published beta newer than the latest release. Cut one with -Lane beta first.' }
    return $pick[0].Tag
}

# The two commits a release was built from, read back from its notes (fixed lines, see New-Notes).
function Get-ReleaseShas([string]$Tag) {
    $body = (Get-Gh @('release', 'view', $Tag, '-R', $AppRepo, '--json', 'body', '--jq', '.body')) -join "`n"
    if ($body -notmatch '(?m)^App commit: ([0-9a-f]{40})\s*$') { return $null }
    $app = $Matches[1]
    if ($body -notmatch '(?m)^Addon commit: ([0-9a-f]{40})\s*$') { return $null }
    return [pscustomobject]@{ App = $app; Addon = $Matches[1] }
}

# ---- sources ------------------------------------------------------------------------------------------------

function Sync-Repo([string]$Repo, [string]$Name) {
    $dir = Join-Path $Root "repos\$Name"
    if (-not (Test-Path -LiteralPath (Join-Path $dir '.git'))) {
        New-Item -ItemType Directory -Force (Split-Path $dir) | Out-Null
        Invoke-Tool 'git' @('clone', '--quiet', "https://github.com/$Repo.git", $dir) | Out-Null
    }
    Invoke-Tool 'git' @('-C', $dir, 'fetch', '--quiet', '--tags', '--force', 'origin', '+refs/heads/main:refs/remotes/origin/main') | Out-Null
    return $dir
}

function Get-MainHead([string]$Repo) { (Get-Gh @('api', "repos/$Repo/commits/main", '--jq', '.sha'))[0].Trim() }

function Assert-OnMain([string]$Repo, [string]$Sha) {
    try { $status = (Get-Gh @('api', "repos/$Repo/compare/main...$Sha", '--jq', '.status'))[0].Trim() }
    catch { throw "-AppSha $Sha is not a commit of $Repo." }
    if ($status -notin @('behind', 'identical')) { throw "-AppSha $Sha is not an ancestor of $Repo main." }
}

# git archive of one commit (optionally one folder) extracted to $Dest.
function Export-Tree([string]$RepoDir, [string]$Sha, [string]$Dest, [string]$Subpath) {
    if (Test-Path -LiteralPath $Dest) { Remove-Item -LiteralPath $Dest -Recurse -Force }
    New-Item -ItemType Directory -Force $Dest | Out-Null
    $zip = [IO.Path]::GetFullPath((Join-Path $Dest '..\tree.zip'))
    $gitArgs = @('-C', $RepoDir, 'archive', '--format=zip', '-o', $zip, $Sha)
    if ($Subpath) { $gitArgs += $Subpath }
    Invoke-Tool 'git' $gitArgs | Out-Null
    Expand-Archive -LiteralPath $zip -DestinationPath $Dest -Force
    Remove-Item -LiteralPath $zip -Force
}

function Get-CommitTitles([string]$RepoDir, [string]$Base, [string]$Tip) {
    $range = if ($Base) { "$Base..$Tip" } else { $Tip }
    try { $lines = Invoke-Tool 'git' @('-C', $RepoDir, 'log', '--no-merges', '--max-count=60', '--format=- %s (%h)', $range) }
    catch { $lines = Invoke-Tool 'git' @('-C', $RepoDir, 'log', '--no-merges', '--max-count=30', '--format=- %s (%h)', $Tip) }
    if ($lines.Count -eq 0) { return @('- no commits') }
    return $lines
}

# ---- signing ------------------------------------------------------------------------------------------------

function Read-SignCommand {
    if (-not (Test-Path -LiteralPath $SignCommand)) {
        throw "Signing is not set up: $SignCommand does not exist. Set SCARLET_SIGN_COMMAND or -SignCommand to a sign-command.json ({cmd, args with one %1})."
    }
    $sign = Get-Content -Raw -LiteralPath $SignCommand | ConvertFrom-Json -AsHashtable
    if ($sign -isnot [hashtable] -or $sign['cmd'] -isnot [string] -or $sign['args'] -isnot [object[]] -or @($sign['args'] | Where-Object { $_ -ceq '%1' }).Count -ne 1) {
        throw "$SignCommand must be {`"cmd`": `"<tool>`", `"args`": [..., `"%1`"]} with %1 as one argument"
    }
    if (-not (Test-Path -LiteralPath $sign['cmd'])) { throw "The sign tool $($sign['cmd']) does not exist." }
    $signArgs = [string[]]$sign['args']
    if ($signArgs -notcontains $TimestampUrl) { throw "$SignCommand must timestamp with $TimestampUrl (Azure signing certificates last three days, so an untimestamped signature expires)." }
    for ($i = 0; $i -lt $signArgs.Count - 1; $i++) {
        if (($signArgs[$i] -in @('/dlib', '/dmdf')) -and -not (Test-Path -LiteralPath $signArgs[$i + 1])) { throw "Signing needs $($signArgs[$i + 1]) (named by $SignCommand), which does not exist." }
    }
    return $sign
}

# The dlib signs through the cached Azure CLI login. Check it before a long build, never print the token.
function Get-AzTokenExpiry([string]$Resource) {
    [datetime]::Parse((Invoke-Tool 'az' @('account', 'get-access-token', '--resource', $Resource, '--query', 'expiresOn', '-o', 'tsv'))[0])
}

function Test-SignLogin {
    try {
        $expires = Get-AzTokenExpiry 'https://codesigning.azure.net'
        if ($expires -lt (Get-Date).AddMinutes(30)) { $null = Get-AzTokenExpiry 'https://management.azure.com' }
    }
    catch { throw "Signing cannot get an Azure token: $($_.Exception.Message). Run `az login` as the account that owns the signing profile, then rerun." }
    Write-Host "signing login valid; az renews the signing token as it signs"
}

# Throws unless the file carries a trusted, timestamped Authenticode signature; returns the signer.
function Assert-Signed([string]$Path) {
    $s = Get-AuthenticodeSignature -LiteralPath $Path
    if ($s.Status -ne 'Valid') { throw "$(Split-Path $Path -Leaf) is not signed with a certificate Windows trusts: $($s.Status), $($s.StatusMessage)" }
    if (-not $s.TimeStamperCertificate) { throw "$(Split-Path $Path -Leaf) is signed without a timestamp, so it stops verifying when the certificate expires." }
    return $s.SignerCertificate.Subject
}

function Assert-ToolCacheOffC {
    $dir = Join-Path $TargetDir '.tauri'
    if (-not $AllowToolCacheOnC -and $dir -like 'C:*') {
        throw "Tauri would cache NSIS in $dir. Set -TargetDir to a folder off C: or pass -AllowToolCacheOnC on a PC where C: is fine."
    }
    if ($ToolCache -and [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($ToolCache, $PWD.ProviderPath)) -ne $dir) {
        throw "Tauri caches its tools under -TargetDir. Set -ToolCache to $dir or omit it."
    }
}

# ---- updater signature --------------------------------------------------------------------------------------

# The key id of a minisign public key or signature given as the base64 text Tauri uses for both: the 8 bytes after
# the 2-byte algorithm in the second line of the decoded text.
function Get-MinisignKeyId([string]$Base64Text) {
    $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Base64Text.Trim()))
    $line = @($text -split '\r?\n' | Where-Object { $_ })[1]
    return [BitConverter]::ToString([Convert]::FromBase64String($line)[2..9])
}

function Read-UpdaterPubkey([string]$ConfigPath) {
    $conf = Get-Content -Raw -LiteralPath $ConfigPath | ConvertFrom-Json
    $key = $conf.plugins.updater.pubkey
    if (-not $key) { throw "$ConfigPath has no plugins.updater.pubkey, so the app cannot verify an update." }
    return $key
}

# Signs a file with the updater key and returns the signature (the text of the .sig file). Throws unless the key is
# the one whose public half is in the app: an update signed with another key would fail on every PC.
function New-UpdaterSignature([string]$File, [string]$Pubkey) {
    if (-not (Test-Path -LiteralPath $UpdaterKey)) {
        throw "The updater key $UpdaterKey does not exist. Set SCARLET_UPDATER_KEY or -UpdaterKey to it (docs/RELEASING.md)."
    }
    $null = Invoke-Tool 'cargo-tauri' @('signer', 'sign', '-f', $UpdaterKey, '-p', '', $File)
    $sig = (Get-Content -Raw -LiteralPath "$File.sig").Trim()
    if ((Get-MinisignKeyId $sig) -ne (Get-MinisignKeyId $Pubkey)) {
        throw "$UpdaterKey is not the key of the public key in app/tauri.conf.json, so no installed Scarlet would accept this update."
    }
    return $sig
}

# The notes go into the app. A character is named Name-Surname, so nothing like that may be in them, and no name
# the owner's data folder holds.
function Assert-NoCharacterNames([string]$Notes, [string]$Path) {
    $names = @()
    foreach ($root in @($env:SCARLET_OUT, 'E:\wow\Scarlet\out') | Where-Object { $_ -and (Test-Path -LiteralPath $_) }) {
        $names += @(Get-ChildItem -LiteralPath $root -Directory | ForEach-Object Name | Where-Object { $_ -match '^[A-Z][a-z]+-[A-Z][a-z]+$' })
    }
    $bad = @()
    $lineNo = 0
    foreach ($line in ($Notes -split '\r?\n')) {
        $lineNo++
        $hit = @($names | Where-Object { $line.Contains($_) }).Count -gt 0
        foreach ($m in [regex]::Matches($line, '\b[A-Z][a-z]{2,}-[A-Z][a-z]{2,}\b')) {
            if ($m.Value -notin $AllowNotesText) { $hit = $true }
        }
        if ($hit) { $bad += $lineNo }
    }
    if ($bad.Count) {
        throw "The release notes ($Path) hold something that looks like a character name on line(s) $($bad -join ', '). Reword the commit title, or pass -AllowNotesText with the exact text if it is not a name."
    }
}

function Get-FeedVersion($Feed) {
    $v = [string]$Feed.version
    if ($Feed.PSObject.Properties['addon'] -and $Feed.addon -and $Feed.addon.version) {
        $av = [string]$Feed.addon.version
        if ((Get-VersionOrder $av) -gt (Get-VersionOrder $v)) { return $av }
    }
    return $v
}

function Test-AppInputsUnchanged([string]$RepoDir, [string]$BaseSha, [string]$TipSha) {
    if (-not $BaseSha) { return $false }
    if ($BaseSha -eq $TipSha) { return $true }
    try {
        $changed = Invoke-Tool 'git' @('-C', $RepoDir, 'diff', '--name-only', $BaseSha, $TipSha, '--', 'app/', 'companion/', 'rust-toolchain.toml', 'tools/city-detail.mjs')
        return (@($changed | Where-Object { $_ -and $_.Trim() }).Count -eq 0)
    }
    catch { return $false }
}

function Get-ReusableInstaller([string]$Tag, [string]$Pubkey) {
    if (-not $Tag) { return $null }
    try {
        $raw = (Get-Gh @('release', 'download', $Tag, '-R', $AppRepo, '-p', 'latest.json', '-O', '-')) -join "`n"
        $feed = $raw | ConvertFrom-Json
        $win = $feed.platforms.'windows-x86_64'
        if (-not $feed.version -or -not $win -or -not $win.url -or -not $win.signature) { return $null }
        if ((Get-MinisignKeyId $win.signature) -ne (Get-MinisignKeyId $Pubkey)) { return $null }
        return [pscustomobject]@{
            Version   = [string]$feed.version
            Url       = [string]$win.url
            Signature = [string]$win.signature
            SourceTag = $Tag
        }
    }
    catch { return $null }
}

function New-RetrySignWrapper([string]$WorkDir, [hashtable]$Sign) {
    $specPath = Join-Path $WorkDir 'sign-spec.json'
    $Sign | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $specPath -Encoding utf8NoBOM
    $wrapperPath = Join-Path $WorkDir 'sign-retry.ps1'
    $body = @'
param([Parameter(Mandatory)][string]$Target)
$spec = Get-Content -Raw -LiteralPath '__SPEC__' | ConvertFrom-Json -AsHashtable
$cmd = [string]$spec['cmd']
$argsList = @($spec['args'] | ForEach-Object { if ($_ -ceq '%1') { $Target } else { [string]$_ } })
$delays = @(10, 20)
for ($attempt = 1; $attempt -le 3; $attempt++) {
    & $cmd @argsList
    if ($LASTEXITCODE -eq 0) { exit 0 }
    if ($attempt -le $delays.Count) {
        Write-Warning "sign attempt $attempt exited $LASTEXITCODE; retrying in $($delays[$attempt - 1])s"
        try { & az account get-access-token --resource https://codesigning.azure.net --query expiresOn -o tsv | Out-Null } catch {}
        Start-Sleep -Seconds $delays[$attempt - 1]
    }
}
exit $LASTEXITCODE
'@.Replace('__SPEC__', $specPath.Replace("'", "''"))
    Set-Content -LiteralPath $wrapperPath -Value $body -Encoding utf8NoBOM
    return @{
        cmd  = 'pwsh'
        args = @('-NoProfile', '-NonInteractive', '-File', $wrapperPath, '%1')
    }
}

# latest.json: what the app reads on its track. The installer's signature is over the file that is uploaded.
function New-Manifest($Plan, [string]$Notes, [string]$InstallerUrl, [string]$InstallerSig, [string]$ZipSig, [string]$BaseUrl) {
    $manifest = [ordered]@{
        version   = $Plan.AppVersion
        notes     = $Notes
        pub_date  = [datetime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
        platforms = [ordered]@{ 'windows-x86_64' = [ordered]@{ signature = $InstallerSig; url = $InstallerUrl } }
        addon     = [ordered]@{ version = $Plan.Version; url = "$BaseUrl/$($Plan.ZipName)"; signature = $ZipSig; folders = @('Scarlet') }
    }
    return ($manifest | ConvertTo-Json -Depth 6) + "`n"
}

# Puts the new manifest in the Beta track's feed unless the feed already names a newer version (a release outranks
# the betas before it). The feed is a fixed prerelease; the first call creates it.
function Update-BetaFeed($Plan, [string]$ManifestPath) {
    $exists = $true
    try { $null = Get-Gh @('release', 'view', $FeedTag, '-R', $AppRepo) } catch { $exists = $false }
    if (-not $exists) {
        $feedNotes = 'The Beta track of the Scarlet app reads latest.json from this release. It names the newest beta or release. There is nothing to install from here.'
        $null = Get-Gh @('release', 'create', $FeedTag, $ManifestPath, '-R', $AppRepo, '--prerelease', '--latest=false', '--target', $Plan.AppSha, '--title', 'Scarlet beta update feed', '--notes', $feedNotes)
        return 'created'
    }
    $current = ((Get-Gh @('release', 'download', $FeedTag, '-R', $AppRepo, '-p', 'latest.json', '-O', '-')) -join "`n") | ConvertFrom-Json
    $currentVer = Get-FeedVersion $current
    if ((Get-VersionOrder $Plan.Version) -le (Get-VersionOrder $currentVer)) { return "kept $currentVer" }
    $null = Get-Gh @('release', 'upload', $FeedTag, $ManifestPath, '-R', $AppRepo, '--clobber')
    return 'replaced'
}

# Reads a feed the way the app does and checks it names this version.
function Assert-Feed([string]$Url, [string]$Version) {
    $last = $null
    foreach ($try in 1..4) {
        try {
            # A release asset comes back as application/octet-stream, which Invoke-RestMethod does not parse.
            $file = Join-Path ([IO.Path]::GetTempPath()) "scarlet-feed-$PID.json"
            Invoke-WebRequest -Uri $Url -Headers @{ 'User-Agent' = 'scarlet-release' } -OutFile $file
            $feed = Get-Content -Raw -LiteralPath $file | ConvertFrom-Json
            Remove-Item -LiteralPath $file -Force
            if ($feed.version -eq $Version) { return }
            $last = "it names $($feed.version)"
        }
        catch { $last = $_.Exception.Message }
        Start-Sleep -Seconds 5
    }
    throw "The feed $Url does not name $Version ($last)."
}

# ---- addon zip ----------------------------------------------------------------------------------------------

function New-AddonZip([string]$AddonDir, [string]$ZipPath, [string]$Stamp, [datetimeoffset]$When) {
    Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
    $latin1 = [Text.Encoding]::Latin1
    $root = (Resolve-Path -LiteralPath $AddonDir).Path
    $files = @(Get-ChildItem -LiteralPath $root -Recurse -File)
    [Array]::Sort($files, [Comparison[IO.FileInfo]] { param($a, $b) [string]::CompareOrdinal($a.FullName, $b.FullName) })
    $stamped = 0
    $fs = [IO.File]::Create($ZipPath)
    try {
        $zip = [IO.Compression.ZipArchive]::new($fs, [IO.Compression.ZipArchiveMode]::Create)
        try {
            foreach ($f in $files) {
                $rel = $f.FullName.Substring($root.Length + 1).Replace('\', '/')
                if ($rel -ieq 'Digest.lua') { continue }
                $bytes = [IO.File]::ReadAllBytes($f.FullName)
                if ($rel -ieq 'Scarlet.toc') {
                    $text = $latin1.GetString($bytes)
                    if ($text -notmatch '(?m)^## Version:') { throw 'The TOC has no "## Version:" line to stamp.' }
                    $text = [regex]::Replace($text, '(?m)^## Version:[^\r\n]*', "## Version: $Stamp")
                    # CurseForge and Wago add their ids to the packages they build. This zip is the app's own, and the
                    # app leaves a folder alone that carries one of them, so it never carries one.
                    $text = [regex]::Replace($text, '(?m)^##[ \t]*X-(Curse-Project-ID|Wago-ID)[ \t]*:[^\r\n]*(\r?\n)?', '')
                    $bytes = $latin1.GetBytes($text)
                    $stamped++
                }
                $entry = $zip.CreateEntry("Scarlet/$rel", [IO.Compression.CompressionLevel]::Optimal)
                $entry.LastWriteTime = $When
                $out = $entry.Open()
                try { $out.Write($bytes, 0, $bytes.Length) } finally { $out.Dispose() }
            }
        }
        finally { $zip.Dispose() }
    }
    finally { $fs.Dispose() }
    if ($stamped -ne 1) { throw "Expected one Scarlet.toc in the addon, found $stamped." }

    # Read it back: the stamped version, the folder layout and no Digest.lua.
    $check = [IO.Compression.ZipFile]::OpenRead($ZipPath)
    try {
        $names = @($check.Entries | ForEach-Object FullName)
        if ($names -contains 'Scarlet/Digest.lua') { throw 'Digest.lua is in the addon zip.' }
        if (@($names | Where-Object { $_ -notlike 'Scarlet/*' }).Count) { throw 'The addon zip has entries outside Scarlet/.' }
        $toc = $check.GetEntry('Scarlet/Scarlet.toc')
        $reader = [IO.StreamReader]::new($toc.Open())
        try { $content = $reader.ReadToEnd() } finally { $reader.Dispose() }
        if ($content -notmatch "(?m)^## Version: $([regex]::Escape($Stamp))\s*$") { throw 'The TOC in the zip does not carry the stamped version.' }
        if ($content -match '(?mi)^##\s*X-(Curse-Project-ID|Wago-ID)\s*:') { throw 'The TOC in the zip carries a CurseForge or Wago id.' }
    }
    finally { $check.Dispose() }
}

# ---- notes --------------------------------------------------------------------------------------------------

function New-Notes($Plan, [string]$AppTitles, [string]$AddonTitles) {
    $since = if ($Plan.Previous) { "since $($Plan.Previous)" } else { 'in the latest commits' }
    $lines = @()
    if ($Plan.Lane -eq 'beta') {
        $lines += "Beta of $($Plan.Next). Try it, then promote it with ``pwsh scripts/release.ps1 -Lane release -From $($Plan.Tag)``."
    }
    else {
        $lines += "Built from the same commits as $($Plan.PromotedFrom)."
    }
    $lines += ''
    if ($Plan.ReusedInstallerFrom) {
        $lines += "Install: reuses the signed installer from $($Plan.ReusedInstallerFrom) (app unchanged). Addon: unzip ``$($Plan.ZipName)`` into ``<WoW folder>\_forever_\Interface\AddOns``."
    }
    else {
        $lines += "Install: run ``$($Plan.InstallerName)`` (per user, no administrator needed). Addon: unzip ``$($Plan.ZipName)`` into ``<WoW folder>\_forever_\Interface\AddOns``."
    }
    $lines += ''
    $lines += "App commit: $($Plan.AppSha)"
    $lines += "Addon commit: $($Plan.AddonSha)"
    $lines += ''
    $lines += "App changes $since"
    $lines += $AppTitles
    $lines += ''
    $lines += "Addon changes $since"
    $lines += $AddonTitles
    return ($lines -join "`n") + "`n"
}

# ---- main ---------------------------------------------------------------------------------------------------

if (($TestConfig -or $TestUrlBase) -and -not $DryRun) { throw '-TestConfig and -TestUrlBase are for -DryRun only: a published release must be the real app.' }
if ($TestConfig -and -not (Test-Path -LiteralPath $TestConfig)) { throw "-TestConfig $TestConfig does not exist." }
if ($AppSha -and $Lane -ne 'beta') { throw '-AppSha is for -Lane beta only: the release lane rebuilds the commits its beta names.' }
if ($AppSha -and $AppSha -cnotmatch '^[0-9a-f]{40}$') { throw "-AppSha must be 40 lowercase hex characters, not '$AppSha'." }
$null = Invoke-Tool 'gh' @('auth', 'status')
if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) { throw 'cargo is not on PATH.' }
if (-not (Get-Command cargo-tauri -ErrorAction SilentlyContinue)) { throw 'cargo-tauri is not on PATH. Install tauri-cli with cargo install tauri-cli --locked.' }
$null = Invoke-Tool 'cargo-tauri' @('--version')
if ($env:TEMP -like 'C:*' -or $env:TMP -like 'C:*') { throw "TEMP is on C: ($env:TEMP). Point it at E:\Temp first." }

Write-Step 'Reading releases'
$releases = [object[]](Get-Releases)
$plan = [ordered]@{ Lane = $Lane; Previous = $null; PromotedFrom = $null }
$latestStable = Get-LatestStable $releases

if ($Lane -eq 'beta') {
    $next = Get-NextVersion $releases
    Assert-BetaUnused $releases $next
    $plan.Next = $next
    $plan.Version = "$next-beta"
    if ($AppSha) { Assert-OnMain $AppRepo $AppSha }
    $plan.AppSha = if ($AppSha) { $AppSha } else { Get-MainHead $AppRepo }
    $plan.AddonSha = Get-MainHead $AddonRepo
    $plan.PromotedFrom = $null
}
else {
    $from = if ($From) { $From } else { Get-NewestBeta $releases }
    if ($from -notmatch $BetaPattern) { throw "-From must be a beta tag like v1.1.115-beta, not '$from'" }
    $plan.Next = $Matches[1]
    $plan.Version = $Matches[1]
    $plan.PromotedFrom = $from
    $shas = Get-ReleaseShas $from
    if (-not $shas) { throw "The notes of $from do not list the app and addon commits (lines 'App commit:' and 'Addon commit:'), so it cannot be promoted." }
    $tagSha = (Get-Gh @('api', "repos/$AppRepo/git/ref/tags/$from", '--jq', '.object.sha'))[0].Trim()
    if ($tagSha -ne $shas.App) { throw "Tag $from points at $tagSha but its notes say the app commit is $($shas.App)." }
    $plan.AppSha = $shas.App
    $plan.AddonSha = $shas.Addon
    if (@($releases | Where-Object { $_.tagName -eq "v$($plan.Version)" }).Count) { throw "Release v$($plan.Version) already exists. Delete it on GitHub first if it must be redone." }
}
$plan.Tag = "v$($plan.Version)"
$plan.AppVersion = $plan.Version
$plan.ReusedInstallerFrom = $null
$plan.Previous = $null
$plan.InstallerName = "Scarlet_$($plan.Version)_x64-setup.exe"
$plan.ZipName = "Scarlet-$($plan.Version).zip"
Write-Host "$Lane $($plan.Version): app $($plan.AppSha.Substring(0, 12)), addon $($plan.AddonSha.Substring(0, 12))"

$out = Join-Path $Root $plan.Version
New-Item -ItemType Directory -Force $out | Out-Null
$work = Join-Path $Root "work\$($plan.Version)"
New-Item -ItemType Directory -Force $work | Out-Null

try {
    Write-Step 'Fetching sources'
    $appRepoDir = Sync-Repo $AppRepo 'scarlet-app'
    $addonRepoDir = Sync-Repo $AddonRepo 'scarlet'
    $src = Join-Path $work 'app-src'
    Export-Tree $appRepoDir $plan.AppSha $src $null
    $addonSrc = Join-Path $work 'addon-src'
    Export-Tree $addonRepoDir $plan.AddonSha $addonSrc 'addon/Scarlet'

    # The updater key must exist and be the app's key before a build that takes minutes.
    $pubkey = Read-UpdaterPubkey (Join-Path $src 'app\tauri.conf.json')
    $probe = Join-Path $work 'key-probe.txt'
    Set-Content -LiteralPath $probe -Value 'probe' -Encoding ascii
    $null = New-UpdaterSignature $probe $pubkey
    Remove-Item -LiteralPath $probe, "$probe.sig" -Force

    # Commit titles since the last release this lane's readers know: the latest published release for a beta,
    # the latest stable one for a release.
    # Only the version releases count: the feed release is not a base for the notes.
    $newest = @($releases | Where-Object { -not $_.isDraft -and ($_.tagName -match $BetaPattern -or $_.tagName -match $StablePattern) } | Sort-Object createdAt -Descending | Select-Object -First 1)
    $baseTag = if ($Lane -eq 'release') { if ($latestStable) { $latestStable.tagName } else { $null } }
    elseif ($newest.Count) { $newest[0].tagName }
    else { $null }
    $baseShas = if ($baseTag) { Get-ReleaseShas $baseTag } else { $null }
    $plan.Previous = if ($baseShas) { $baseTag } else { $null }
    $baseApp = if ($baseShas) { $baseShas.App } else { $null }
    $baseAddon = if ($baseShas) { $baseShas.Addon } else { $null }
    $appTitles = (Get-CommitTitles $appRepoDir $baseApp $plan.AppSha) -join "`n"
    $addonTitles = (Get-CommitTitles $addonRepoDir $baseAddon $plan.AddonSha) -join "`n"

    Write-Step 'Packaging the addon'
    $zipPath = Join-Path $out $plan.ZipName
    if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
    $when = [datetimeoffset]::Parse((Invoke-Tool 'git' @('-C', $addonRepoDir, 'show', '-s', '--format=%cI', $plan.AddonSha))[0])
    New-AddonZip (Join-Path $addonSrc 'addon\Scarlet') $zipPath $plan.Version $when

    $reuseInstaller = $null
    if ($Lane -eq 'beta' -and -not $TestConfig -and -not $TestUrlBase -and $baseTag -and (Test-AppInputsUnchanged $appRepoDir $baseApp $plan.AppSha)) {
        $reuseInstaller = Get-ReusableInstaller $baseTag $pubkey
    }

    $baseUrl = if ($TestUrlBase) { $TestUrlBase.TrimEnd('/') } else { "https://github.com/$AppRepo/releases/download/$($plan.Tag)" }
    $installer = $null
    $installerUrl = "$baseUrl/$($plan.InstallerName)"
    $installerSig = $null

    if ($reuseInstaller) {
        $plan.AppVersion = $reuseInstaller.Version
        $plan.ReusedInstallerFrom = $reuseInstaller.SourceTag
        $installerUrl = $reuseInstaller.Url
        $installerSig = $reuseInstaller.Signature
        Write-Step "Addon-only beta: reusing signed installer from $($reuseInstaller.SourceTag) (app $($reuseInstaller.Version))"
        Write-Step 'Signing addon for the updater'
        $zipSig = New-UpdaterSignature $zipPath $pubkey
        Write-Host "signed $($plan.ZipName) with key $(Get-MinisignKeyId $pubkey)"
        $hashFiles = @($zipPath)
    }
    else {
        $TargetDir = [IO.Path]::GetFullPath($TargetDir, $PWD.ProviderPath)
        Assert-ToolCacheOffC
        $sign = Read-SignCommand
        Test-SignLogin

        $cityTool = Join-Path $src 'tools\city-detail.mjs'
        $detailConfig = $null
        if (Test-Path -LiteralPath $cityTool) {
            if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'node is not on PATH (it fetches the city detail files).' }
            Write-Step 'Fetching the city detail files'
            $cityLines = Invoke-Tool 'node' @($cityTool, '--out', (Join-Path $src 'app\detail'))
            $cityLines | ForEach-Object { Write-Host $_ }
            $detailConfig = Join-Path $work 'detail.json'
            @{ bundle = @{ resources = @{ 'detail/*.detail' = 'detail/' } } } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $detailConfig -Encoding utf8NoBOM
        }
        else { Write-Host 'This commit has no city detail tool: the installer carries no city detail files.' }

        Write-Step "Building the app $($plan.Version) (NSIS, signed)"
        $versionConfig = Join-Path $work 'version.json'
        @{ version = $plan.Version } | ConvertTo-Json | Set-Content -LiteralPath $versionConfig -Encoding utf8NoBOM
        $retrySign = New-RetrySignWrapper $work $sign
        $signConfig = Join-Path $work 'sign.json'
        @{ bundle = @{ windows = @{ signCommand = @{ cmd = $retrySign['cmd']; args = $retrySign['args'] } } } } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $signConfig -Encoding utf8NoBOM
        $bundleDir = Join-Path $TargetDir 'release\bundle\nsis'
        if (Test-Path -LiteralPath $bundleDir) { Remove-Item -LiteralPath $bundleDir -Recurse -Force }
        $log = Join-Path $out 'build.log'
        $previousTarget = $env:CARGO_TARGET_DIR
        $env:CARGO_TARGET_DIR = $TargetDir
        Push-Location (Join-Path $src 'app')
        try {
            $configs = @('--config', $versionConfig, '--config', $signConfig)
            if ($detailConfig) { $configs += @('--config', $detailConfig) }
            if ($TestConfig) { $configs += @('--config', (Resolve-Path -LiteralPath $TestConfig).Path) }
            $configs += @('--config', '{"bundle":{"useLocalToolsDir":true}}')
            & cargo tauri build --ci --bundles nsis @configs 2>&1 | Tee-Object -FilePath $log | ForEach-Object { "$_" }
            if ($LASTEXITCODE -ne 0) { throw "cargo tauri build failed ($LASTEXITCODE); see $log. If the log mentions signing, the signature is the reason." }
        }
        finally {
            Pop-Location
            $env:CARGO_TARGET_DIR = $previousTarget
        }
        $found = @(Get-ChildItem -LiteralPath $bundleDir -Filter "*_$($plan.Version)_x64-setup.exe" -File -ErrorAction SilentlyContinue)
        if ($found.Count -ne 1) { throw "The build did not produce one installer for $($plan.Version) in $bundleDir." }
        $built = $found[0].FullName
        $plan.InstallerName = $found[0].Name
        if (-not $TestConfig -and $plan.InstallerName -ne "Scarlet_$($plan.Version)_x64-setup.exe") { throw "The installer is named $($plan.InstallerName), not Scarlet_$($plan.Version)_x64-setup.exe." }
        $installer = Join-Path $out $plan.InstallerName
        Copy-Item -LiteralPath $built -Destination $installer -Force
        $installerUrl = "$baseUrl/$($plan.InstallerName)"

        Write-Step 'Verifying signatures'
        $installerSigner = Assert-Signed $installer
        Write-Host "$($plan.InstallerName) signed by $installerSigner"

        Write-Step 'Signing for the updater'
        $installerSig = New-UpdaterSignature $installer $pubkey
        $zipSig = New-UpdaterSignature $zipPath $pubkey
        Write-Host "signed $($plan.InstallerName) and $($plan.ZipName) with key $(Get-MinisignKeyId $pubkey)"
        $hashFiles = @($installer, $zipPath)
    }

    $sums = Join-Path $out 'SHA256SUMS.txt'
    $lines = foreach ($f in $hashFiles) { "$((Get-FileHash -Algorithm SHA256 -LiteralPath $f).Hash.ToLower())  $(Split-Path $f -Leaf)" }
    Set-Content -LiteralPath $sums -Value (($lines -join "`n") + "`n") -Encoding utf8NoBOM -NoNewline

    $notes = Join-Path $out 'notes.md'
    $notesText = New-Notes ([pscustomobject]$plan) $appTitles $addonTitles
    Set-Content -LiteralPath $notes -Value $notesText -Encoding utf8NoBOM -NoNewline
    Assert-NoCharacterNames $notesText $notes

    $manifestPath = Join-Path $out 'latest.json'
    Set-Content -LiteralPath $manifestPath -Value (New-Manifest ([pscustomobject]$plan) $notesText $installerUrl $installerSig $zipSig $baseUrl) -Encoding utf8NoBOM -NoNewline

    if ($DryRun) {
        Write-Step "Dry run done; nothing published. Files are in $out"
        Get-ChildItem -LiteralPath $out | Select-Object Name, Length | Format-Table -AutoSize | Out-Host
        return
    }

    Write-Step "Creating draft $($plan.Tag) on $AppRepo"
    $assets = if ($installer) { @($installer, $zipPath, $sums, $manifestPath) } else { @($zipPath, $sums, $manifestPath) }
    $create = @('release', 'create', $plan.Tag) + $assets + @('-R', $AppRepo, '--draft', '--target', $plan.AppSha, '--title', "Scarlet $($plan.Version)", '--notes-file', $notes)
    if ($Lane -eq 'beta') { $create += '--prerelease' }
    $null = Get-Gh $create

    $draftQuery = 'query($owner:String!,$name:String!){repository(owner:$owner,name:$name){releases(first:30,orderBy:{field:CREATED_AT,direction:DESC}){nodes{tagName isDraft databaseId releaseAssets(first:20){nodes{name}}}}}}'
    $repoOwner, $repoName = $AppRepo -split '/', 2
    $draft = $null
    foreach ($try in 1..12) {
        $found = ((Get-Gh @('api', 'graphql', '-f', "owner=$repoOwner", '-f', "name=$repoName", '-f', "query=$draftQuery")) -join "`n") | ConvertFrom-Json
        $draft = $found.data.repository.releases.nodes | Where-Object { $_.tagName -eq $plan.Tag -and $_.isDraft } | Select-Object -First 1
        if ($draft) { break }
        Start-Sleep -Seconds 10
    }
    if (-not $draft) { throw "The draft $($plan.Tag) is not on $AppRepo 120 seconds after creating it." }
    $names = @($draft.releaseAssets.nodes | ForEach-Object name)
    $expectedAssets = if ($installer) { @($plan.InstallerName, $plan.ZipName, 'SHA256SUMS.txt', 'latest.json') } else { @($plan.ZipName, 'SHA256SUMS.txt', 'latest.json') }
    foreach ($want in $expectedAssets) {
        if ($want -notin $names) { throw "The draft is missing $want; it stays a draft for inspection." }
    }

    Write-Step "Publishing $($plan.Tag)"
    $latest = if ($Lane -eq 'release') { 'true' } else { 'false' }
    $null = Get-Gh @('api', '-X', 'PATCH', "repos/$AppRepo/releases/$($draft.databaseId)", '-F', 'draft=false', '-f', "make_latest=$latest")

    Write-Step 'Downloading it back'
    $back = Join-Path $out 'downloaded'
    if (Test-Path -LiteralPath $back) { Remove-Item -LiteralPath $back -Recurse -Force }
    try {
        $null = Get-Gh @('release', 'download', $plan.Tag, '-R', $AppRepo, '-D', $back)
        $tagSha = (Get-Gh @('api', "repos/$AppRepo/git/ref/tags/$($plan.Tag)", '--jq', '.object.sha'))[0].Trim()
        if ($tagSha -ne $plan.AppSha) { throw "Tag $($plan.Tag) points at $tagSha, not the built commit $($plan.AppSha)." }
        foreach ($line in (Get-Content -LiteralPath (Join-Path $back 'SHA256SUMS.txt'))) {
            $hash, $name = $line -split '\s+', 2
            $got = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $back $name)).Hash.ToLower()
            if ($got -ne $hash) { throw "$name downloaded with SHA-256 $got, not $hash." }
        }
        if ($installer) {
            $downloadedSigner = Assert-Signed (Join-Path $back $plan.InstallerName)
            Write-Host "downloaded installer signed by $downloadedSigner"
        }
        $downloaded = Get-Content -Raw -LiteralPath (Join-Path $back 'latest.json') | ConvertFrom-Json
        if ($downloaded.version -ne $plan.AppVersion -or $downloaded.platforms.'windows-x86_64'.url -ne $installerUrl -or $downloaded.addon.version -ne $plan.Version -or $downloaded.addon.url -notlike "*/$($plan.ZipName)") {
            throw "The downloaded latest.json does not name app $($plan.AppVersion) ($installerUrl) and addon $($plan.Version) ($($plan.ZipName))."
        }
    }
    catch {
        $null = Get-Gh @('api', '-X', 'PATCH', "repos/$AppRepo/releases/$($draft.databaseId)", '-F', 'draft=true')
        throw "Published $($plan.Tag), but checking it after download failed, so it is a draft again: $($_.Exception.Message)"
    }

    Write-Step "Updating the Beta feed ($FeedTag)"
    Write-Host "beta feed: $(Update-BetaFeed ([pscustomobject]$plan) $manifestPath)"
    if ($Lane -eq 'release') { Assert-Feed "https://github.com/$AppRepo/releases/latest/download/latest.json" $plan.Version }
    $feedNow = ((Get-Gh @('release', 'download', $FeedTag, '-R', $AppRepo, '-p', 'latest.json', '-O', '-')) -join "`n") | ConvertFrom-Json
    Write-Host "beta feed names app $($feedNow.version), addon $($feedNow.addon.version)"

    Write-Step 'Done'
    Write-Host "https://github.com/$AppRepo/releases/tag/$($plan.Tag)"
    if ($Lane -eq 'beta') { Write-Host "Promote: pwsh scripts/release.ps1 -Lane release -From $($plan.Tag)" }

    if ($Lane -eq 'release' -and $Stores -ne 'no') {
        Write-Step 'Publishing the addon to CurseForge and Wago'
        & pwsh -NoProfile -File (Join-Path $PSScriptRoot 'publish-stores.ps1') -Version $plan.Version -Root $Root -AppRepo $AppRepo -AddonRepo $AddonRepo
        if ($LASTEXITCODE -ne 0) { throw "$($plan.Tag) is published, but the store upload failed. Fix the cause and run: pwsh scripts/publish-stores.ps1 -Version $($plan.Version)" }
    }
}
finally {
    if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
}
