# Copyright 2024 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#      https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

# Automated test suite for scripts/public/install_cli.ps1 under Windows PowerShell 5.1 and PowerShell 7.

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$InstallerPath = Join-Path $ScriptDir "public\install_cli.ps1"
if (-not (Test-Path -LiteralPath $InstallerPath -PathType Leaf)) {
    throw "Installer script not found at $InstallerPath"
}
$InstallerSource = Get-Content -LiteralPath $InstallerPath -Raw

Write-Host "=== Running A2UI CLI Windows Installer Test Suite (PowerShell $($PSVersionTable.PSVersion)) ==="

$TempRoot = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [System.IO.Path]::GetTempPath() }
$TempRoot = (Get-Item -LiteralPath $TempRoot).FullName
$TestTmp = Join-Path $TempRoot ("a2ui-ps-test-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TestTmp -Force | Out-Null

# Save ambient environment and HKCU\Environment\Path so every mutation is restored in finally
$SavedEnv = @{
    Path               = $env:Path
    A2UI_VERSION       = $env:A2UI_VERSION
    A2UI_INSTALL_DIR   = $env:A2UI_INSTALL_DIR
    A2UI_REPO          = $env:A2UI_REPO
    A2UI_SKIP_CHECKSUM = $env:A2UI_SKIP_CHECKSUM
}

$EnvKeyRead = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Environment", $false)
$HadRegPath = $false
$SavedRegPath = $null
$SavedRegKind = [Microsoft.Win32.RegistryValueKind]::ExpandString
if ($EnvKeyRead) {
    try {
        if ($EnvKeyRead.GetValueNames() -contains "Path") {
            $HadRegPath = $true
            $SavedRegPath = [string]$EnvKeyRead.GetValue("Path", "", [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            $SavedRegKind = $EnvKeyRead.GetValueKind("Path")
        }
    } finally {
        $EnvKeyRead.Dispose()
    }
}

function Reset-CaseEnv {
    param([string]$PathValue)
    $env:Path = $PathValue
    Remove-Item Env:A2UI_VERSION -ErrorAction SilentlyContinue
    Remove-Item Env:A2UI_INSTALL_DIR -ErrorAction SilentlyContinue
    Remove-Item Env:A2UI_REPO -ErrorAction SilentlyContinue
    Remove-Item Env:A2UI_SKIP_CHECKSUM -ErrorAction SilentlyContinue
}

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) {
        throw "FAIL: $Message"
    }
}

function Assert-Contains {
    param([string]$Haystack, [string]$Needle, [string]$Label)
    if ($null -eq $Haystack -or $Haystack.IndexOf($Needle, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
        throw "FAIL ($Label): expected output to contain '$Needle', got:`n$Haystack"
    }
}

function Assert-NotContains {
    param([string]$Haystack, [string]$Needle, [string]$Label)
    if ($null -ne $Haystack -and $Haystack.IndexOf($Needle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
        throw "FAIL ($Label): did not expect output to contain '$Needle', got:`n$Haystack"
    }
}

function Get-UserPathRegistryInfo {
    $Key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Environment", $false)
    try {
        $Value = [string]$Key.GetValue("Path", "", [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        $Kind = $Key.GetValueKind("Path")
        return [PSCustomObject]@{ Value = $Value; Kind = $Kind }
    } finally {
        if ($Key) { $Key.Dispose() }
    }
}

function Build-FixtureExe {
    param([string]$CscPath, [string]$SourceCode, [string]$OutExe)
    $CsPath = "$OutExe.cs"
    Set-Content -LiteralPath $CsPath -Value $SourceCode -Encoding ASCII
    $Out = & $CscPath /nologo /target:exe "/out:$OutExe" $CsPath 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to compile fixture $OutExe with ${CscPath}: $Out"
    }
    $global:LASTEXITCODE = 0
}

# Network mocks resolved by the installer's & { ... } child scope
$script:MockArchiveFile = $null
$script:MockChecksumsFile = $null
$script:MockReleasesJson = $null

function Invoke-WebRequest {
    param(
        [Parameter(Mandatory = $true)][string]$Uri,
        [Parameter(Mandatory = $true)][string]$OutFile,
        [switch]$UseBasicParsing
    )
    if ($Uri -like "*checksums.txt") {
        if ($script:MockChecksumsFile -and (Test-Path -LiteralPath $script:MockChecksumsFile -PathType Leaf)) {
            Copy-Item -LiteralPath $script:MockChecksumsFile -Destination $OutFile -Force
            return
        }
        throw "Mock HTTP 404 for $Uri"
    }
    if ($Uri -like "*.zip") {
        if ($script:MockArchiveFile -and (Test-Path -LiteralPath $script:MockArchiveFile -PathType Leaf)) {
            Copy-Item -LiteralPath $script:MockArchiveFile -Destination $OutFile -Force
            return
        }
        throw "Mock HTTP 404 for $Uri"
    }
    throw "Unexpected Invoke-WebRequest URI: $Uri"
}

function Invoke-RestMethod {
    param(
        [Parameter(Mandatory = $true)][string]$Uri,
        [hashtable]$Headers
    )
    if ($Uri -like "*api.github.com/repos/*/releases*") {
        if ($Uri -match "[?&]page=1(&|$)" -and $script:MockReleasesJson) {
            return ($script:MockReleasesJson | ConvertFrom-Json)
        }
        return @()
    }
    throw "Unexpected Invoke-RestMethod URI: $Uri"
}

function Invoke-InstallerScript {
    $Caught = $null
    $Output = ""
    try {
        $Output = (Invoke-Expression $InstallerSource *>&1 | Out-String)
    } catch {
        $Caught = $_
        $Output = $_.Exception.Message
    }
    $ExitCode = if (Test-Path -LiteralPath variable:global:LASTEXITCODE) { $global:LASTEXITCODE } else { $null }
    return [PSCustomObject]@{
        Succeeded = ($null -eq $Caught)
        Error     = $Caught
        Output    = $Output
        ExitCode  = $ExitCode
    }
}

try {
    $CscCandidates = @(
        (Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"),
        (Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe")
    )
    $CscExe = $CscCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (-not $CscExe) {
        throw "Could not locate .NET Framework csc.exe under $env:WINDIR\Microsoft.NET"
    }

    $FixturesDir = Join-Path $TestTmp "fixtures"
    $StagingDir = Join-Path $TestTmp "staging"
    $AssetsDir = Join-Path $TestTmp "assets"
    $InstallDir = Join-Path $TestTmp "install_bin"
    $ShadowDir = Join-Path $TestTmp "shadow_bin"
    New-Item -ItemType Directory -Path $FixturesDir, $StagingDir, $AssetsDir, $InstallDir, $ShadowDir -Force | Out-Null

    $Exe080 = Join-Path $FixturesDir "a2ui-0.8.0.exe"
    $Exe099 = Join-Path $FixturesDir "a2ui-0.9.9.exe"
    $Exe099Old = Join-Path $FixturesDir "a2ui-0.9.9-old.exe"
    $Exe100 = Join-Path $FixturesDir "a2ui-1.0.0.exe"
    $ExeNoisy = Join-Path $FixturesDir "a2ui-noisy.exe"
    $ExeBroken = Join-Path $FixturesDir "a2ui-broken.exe"

    $Src080 = @'
using System;
class Program {
    static void Main(string[] args) {
        Console.WriteLine((args.Length > 0 && args[0] == "--version") ? "0.8.0" : "a2ui mock 0.8.0");
    }
}
'@
    Build-FixtureExe $CscExe $Src080 $Exe080

    $Src099 = @'
using System;
class Program {
    static void Main(string[] args) {
        Console.WriteLine((args.Length > 0 && args[0] == "--version") ? "0.9.9" : "a2ui mock 0.9.9");
    }
}
'@
    Build-FixtureExe $CscExe $Src099 $Exe099

    $Src099Old = @'
using System;
class Program {
    static void Main(string[] args) {
        Console.WriteLine((args.Length > 0 && args[0] == "--version") ? "0.9.9" : "stale 0.9.9 copy");
    }
}
'@
    Build-FixtureExe $CscExe $Src099Old $Exe099Old

    $Src100 = @'
using System;
class Program {
    static void Main(string[] args) {
        Console.WriteLine((args.Length > 0 && args[0] == "--version") ? "1.0.0" : "a2ui mock 1.0.0");
    }
}
'@
    Build-FixtureExe $CscExe $Src100 $Exe100

    $SrcNoisy = @'
using System;
class Program {
    static void Main(string[] args) {
        Console.Error.WriteLine("non-fatal stderr notice");
        Console.WriteLine("0.8.0");
    }
}
'@
    Build-FixtureExe $CscExe $SrcNoisy $ExeNoisy

    $SrcBroken = @'
using System;
class Program {
    static void Main(string[] args) {
        Console.Error.WriteLine("fatal: corrupted binary");
        Environment.Exit(1);
    }
}
'@
    Build-FixtureExe $CscExe $SrcBroken $ExeBroken

    $Version = "0.9.9"
    $ArchiveName = "a2ui-v$Version-windows-x64.zip"
    $ArchivePath = Join-Path $AssetsDir $ArchiveName
    $ChecksumsPath = Join-Path $AssetsDir "checksums.txt"
    $BadChecksumsPath = Join-Path $AssetsDir "bad_checksums.txt"

    Copy-Item -LiteralPath $Exe099 -Destination (Join-Path $StagingDir "a2ui.exe") -Force
    Compress-Archive -LiteralPath (Join-Path $StagingDir "a2ui.exe") -DestinationPath $ArchivePath -Force
    $ArchiveHash = (Get-FileHash -LiteralPath $ArchivePath -Algorithm SHA256).Hash.ToLower()
    Set-Content -LiteralPath $ChecksumsPath -Value "$ArchiveHash  $ArchiveName" -Encoding ASCII
    Set-Content -LiteralPath $BadChecksumsPath -Value ("0" * 64 + "  $ArchiveName") -Encoding ASCII

    $ReleasesJson = @"
[
  { "tag_name": "python/a2ui-core/v0.8.0", "prerelease": false, "draft": false },
  { "tag_name": "cli-v9.9.9-rc.1", "prerelease": true, "draft": false },
  { "tag_name": "cli-v$Version", "prerelease": false, "draft": false }
]
"@

    # Strip any ambient host a2ui directory from PATH for deterministic shadow tests
    $CleanBasePath = ($SavedEnv.Path -split ";" | Where-Object {
        $Entry = $_.Trim().Trim('"')
        $Entry -and -not (Test-Path -LiteralPath (Join-Path $Entry "a2ui.exe") -PathType Leaf)
    }) -join ";"

    # Test 1: Fresh install via mocked latest release API and registry PATH registration
    Write-Host "Test 1: Fresh install via latest API and registry PATH update"
    Reset-CaseEnv $CleanBasePath
    $env:A2UI_INSTALL_DIR = $InstallDir
    $script:MockArchiveFile = $ArchivePath
    $script:MockChecksumsFile = $ChecksumsPath
    $script:MockReleasesJson = $ReleasesJson

    $Res1 = Invoke-InstallerScript
    Assert-True $Res1.Succeeded "Test 1 failed: $($Res1.Output)"
    Assert-Contains $Res1.Output "Successfully installed A2UI CLI (cli-v$Version)" "Test 1 fresh install"
    Assert-Contains $Res1.Output "Get started by opening a new terminal" "Test 1 get started"
    Assert-NotContains $Res1.Output "Another 'a2ui'" "Test 1 no shadow"
    $InstalledExe = Join-Path $InstallDir "a2ui.exe"
    $VerOut1 = (& $InstalledExe --version).Trim()
    Assert-True ($VerOut1 -eq $Version) "Expected installed version $Version, got $VerOut1"
    $Reg1 = Get-UserPathRegistryInfo
    $RegEntries1 = @($Reg1.Value -split ";" | Where-Object { $_ -eq $InstallDir })
    Assert-True ($RegEntries1.Count -eq 1) "Expected $InstallDir once in HKCU Path, got $($RegEntries1.Count)"
    Assert-True ($Reg1.Kind -eq [Microsoft.Win32.RegistryValueKind]::ExpandString) "Expected ExpandString registry kind, got $($Reg1.Kind)"
    Write-Host "[OK] Test 1 passed"

    # Test 2: Upgrade 0.8.0 -> 0.9.9 reports Replaced and keeps registry PATH idempotent
    Write-Host "Test 2: Upgrade 0.8.0 to 0.9.9 and registry PATH idempotency"
    Reset-CaseEnv "$InstallDir;$CleanBasePath"
    Copy-Item -LiteralPath $Exe080 -Destination $InstalledExe -Force
    $env:A2UI_INSTALL_DIR = $InstallDir
    $env:A2UI_VERSION = $Version
    $script:MockReleasesJson = $null

    $Res2 = Invoke-InstallerScript
    Assert-True $Res2.Succeeded "Test 2 failed: $($Res2.Output)"
    Assert-Contains $Res2.Output "Replaced a2ui 0.8.0 with $Version (cli-v$Version)" "Test 2 replaced"
    Assert-NotContains $Res2.Output "Get started" "Test 2 no get started"
    $VerOut2 = (& $InstalledExe --version).Trim()
    Assert-True ($VerOut2 -eq $Version) "Expected $Version after upgrade, got $VerOut2"
    $Reg2 = Get-UserPathRegistryInfo
    $RegEntries2 = @($Reg2.Value -split ";" | Where-Object { $_ -eq $InstallDir })
    Assert-True ($RegEntries2.Count -eq 1) "Expected $InstallDir still once in HKCU Path, got $($RegEntries2.Count)"
    Write-Host "[OK] Test 2 passed"

    # Test 3: Downgrade 1.0.0 -> 0.9.9 reports neutral Replaced wording
    Write-Host "Test 3: Downgrade 1.0.0 to 0.9.9"
    Reset-CaseEnv "$InstallDir;$CleanBasePath"
    Copy-Item -LiteralPath $Exe100 -Destination $InstalledExe -Force
    $env:A2UI_INSTALL_DIR = $InstallDir
    $env:A2UI_VERSION = $Version

    $Res3 = Invoke-InstallerScript
    Assert-True $Res3.Succeeded "Test 3 failed: $($Res3.Output)"
    Assert-Contains $Res3.Output "Replaced a2ui 1.0.0 with $Version (cli-v$Version)" "Test 3 downgrade"
    Write-Host "[OK] Test 3 passed"

    # Test 4: Same-version reinstall downloads, verifies, and replaces the binary
    Write-Host "Test 4: Same-version reinstall replaces existing binary"
    Reset-CaseEnv "$InstallDir;$CleanBasePath"
    Copy-Item -LiteralPath $Exe099Old -Destination $InstalledExe -Force
    $env:A2UI_INSTALL_DIR = $InstallDir
    $env:A2UI_VERSION = $Version

    $Res4 = Invoke-InstallerScript
    Assert-True $Res4.Succeeded "Test 4 failed: $($Res4.Output)"
    Assert-Contains $Res4.Output "Downloading A2UI CLI" "Test 4 download"
    Assert-Contains $Res4.Output "Reinstalled a2ui $Version (cli-v$Version)" "Test 4 reinstalled"
    Assert-NotContains $Res4.Output "Get started" "Test 4 no get started"
    $RunOut4 = (& $InstalledExe).Trim()
    Assert-True ($RunOut4 -eq "a2ui mock 0.9.9") "Expected stale 0.9.9 copy to be replaced, got: $RunOut4"
    Write-Host "[OK] Test 4 passed"

    # Test 5: Existing binary writing to stderr with exit 0 still detects version under PS 5.1 and 7
    Write-Host "Test 5: Existing binary with stderr output and exit 0"
    Reset-CaseEnv "$InstallDir;$CleanBasePath"
    Copy-Item -LiteralPath $ExeNoisy -Destination $InstalledExe -Force
    $env:A2UI_INSTALL_DIR = $InstallDir
    $env:A2UI_VERSION = $Version

    $Res5 = Invoke-InstallerScript
    Assert-True $Res5.Succeeded "Test 5 failed: $($Res5.Output)"
    Assert-Contains $Res5.Output "Replaced a2ui 0.8.0 with $Version (cli-v$Version)" "Test 5 noisy binary"
    Assert-True ($Res5.ExitCode -eq 0) "Expected LASTEXITCODE 0 after Test 5, got $($Res5.ExitCode)"
    Write-Host "[OK] Test 5 passed"

    # Test 6: Broken existing binary (stderr + exit 1) is overwritten and LASTEXITCODE is reset to 0
    Write-Host "Test 6: Broken existing binary is overwritten without leaking LASTEXITCODE"
    Reset-CaseEnv "$InstallDir;$CleanBasePath"
    Copy-Item -LiteralPath $ExeBroken -Destination $InstalledExe -Force
    $env:A2UI_INSTALL_DIR = $InstallDir
    $env:A2UI_VERSION = $Version

    $Res6 = Invoke-InstallerScript
    Assert-True $Res6.Succeeded "Test 6 failed: $($Res6.Output)"
    Assert-Contains $Res6.Output "Successfully installed A2UI CLI (cli-v$Version)" "Test 6 broken binary"
    Assert-True ($Res6.ExitCode -eq 0) "Expected LASTEXITCODE 0 after replacing broken binary, got $($Res6.ExitCode)"
    $VerOut6 = (& $InstalledExe --version).Trim()
    Assert-True ($VerOut6 -eq $Version) "Expected $Version after replacing broken binary, got $VerOut6"
    Write-Host "[OK] Test 6 passed"

    # Test 7: Checksum mismatch during update preserves existing binary
    Write-Host "Test 7: Checksum mismatch preserves existing binary"
    Reset-CaseEnv "$InstallDir;$CleanBasePath"
    Copy-Item -LiteralPath $Exe080 -Destination $InstalledExe -Force
    $env:A2UI_INSTALL_DIR = $InstallDir
    $env:A2UI_VERSION = $Version
    $script:MockChecksumsFile = $BadChecksumsPath

    $Res7 = Invoke-InstallerScript
    Assert-True (-not $Res7.Succeeded) "Expected failure on checksum mismatch"
    Assert-Contains $Res7.Output "Cryptographic checksum mismatch" "Test 7 checksum mismatch"
    $VerOut7 = (& $InstalledExe --version).Trim()
    Assert-True ($VerOut7 -eq "0.8.0") "Expected existing 0.8.0 binary to stay intact, got $VerOut7"
    $script:MockChecksumsFile = $ChecksumsPath
    Write-Host "[OK] Test 7 passed"

    # Test 8: PATH shadowing warning, unshadowed PATH, and NTFS directory junction
    Write-Host "Test 8: PATH shadowing warning and NTFS junction handling"
    $ShadowExe = Join-Path $ShadowDir "a2ui.exe"
    Copy-Item -LiteralPath $Exe080 -Destination $ShadowExe -Force

    # 8a: Shadow binary earlier on PATH triggers warning and suppresses Get started
    Reset-CaseEnv "$ShadowDir;$InstallDir;$CleanBasePath"
    Remove-Item -LiteralPath $InstalledExe -Force -ErrorAction SilentlyContinue
    $env:A2UI_INSTALL_DIR = $InstallDir
    $env:A2UI_VERSION = $Version

    $Res8a = Invoke-InstallerScript
    Assert-True $Res8a.Succeeded "Test 8a failed: $($Res8a.Output)"
    Assert-Contains $Res8a.Output "[WARN] Another 'a2ui' executable comes earlier on your PATH:" "Test 8a warning"
    Assert-Contains $Res8a.Output $ShadowExe "Test 8a shadow path"
    Assert-Contains $Res8a.Output "where.exe a2ui" "Test 8a where.exe hint"
    Assert-NotContains $Res8a.Output "Get started" "Test 8a no get started"

    # 8b: Install directory ahead of shadow directory emits no warning
    Reset-CaseEnv "$InstallDir;$ShadowDir;$CleanBasePath"
    $env:A2UI_INSTALL_DIR = $InstallDir
    $env:A2UI_VERSION = $Version

    $Res8b = Invoke-InstallerScript
    Assert-True $Res8b.Succeeded "Test 8b failed: $($Res8b.Output)"
    Assert-NotContains $Res8b.Output "Another 'a2ui'" "Test 8b unshadowed"

    # 8c: NTFS directory junction pointing to install dir emits no false shadow warning
    $JunctionDir = Join-Path $TestTmp "junction_bin"
    New-Item -ItemType Junction -Path $JunctionDir -Target $InstallDir | Out-Null
    Reset-CaseEnv "$JunctionDir;$CleanBasePath"
    $env:A2UI_INSTALL_DIR = $InstallDir
    $env:A2UI_VERSION = $Version

    $Res8c = Invoke-InstallerScript
    Assert-True $Res8c.Succeeded "Test 8c failed: $($Res8c.Output)"
    Assert-NotContains $Res8c.Output "Another 'a2ui'" "Test 8c junction"
    Write-Host "[OK] Test 8 passed"

    # Test 9: Install directory containing square brackets works with -LiteralPath
    Write-Host "Test 9: Install directory with square brackets"
    $BracketDir = Join-Path $TestTmp "a2ui[test]"
    New-Item -ItemType Directory -Path $BracketDir -Force | Out-Null
    $BracketExe = Join-Path $BracketDir "a2ui.exe"
    Copy-Item -LiteralPath $Exe080 -Destination $BracketExe -Force
    Reset-CaseEnv "$BracketDir;$CleanBasePath"
    $env:A2UI_INSTALL_DIR = $BracketDir
    $env:A2UI_VERSION = $Version

    $Res9 = Invoke-InstallerScript
    Assert-True $Res9.Succeeded "Test 9 failed: $($Res9.Output)"
    Assert-Contains $Res9.Output "Replaced a2ui 0.8.0 with $Version (cli-v$Version)" "Test 9 bracketed path"
    Write-Host "[OK] Test 9 passed"

    Write-Host "=== All A2UI CLI Windows Installer tests passed successfully! ==="
} finally {
    # Restore HKCU\Environment\Path
    $EnvKeyRestore = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Environment")
    if ($EnvKeyRestore) {
        try {
            if ($HadRegPath) {
                $EnvKeyRestore.SetValue("Path", $SavedRegPath, $SavedRegKind)
            } elseif ($EnvKeyRestore.GetValueNames() -contains "Path") {
                $EnvKeyRestore.DeleteValue("Path", $false)
            }
        } finally {
            $EnvKeyRestore.Dispose()
        }
    }

    # Restore environment variables
    $env:Path = $SavedEnv.Path
    foreach ($VarName in @("A2UI_VERSION", "A2UI_INSTALL_DIR", "A2UI_REPO", "A2UI_SKIP_CHECKSUM")) {
        if ($null -ne $SavedEnv[$VarName]) {
            [Environment]::SetEnvironmentVariable($VarName, $SavedEnv[$VarName], "Process")
        } else {
            Remove-Item "Env:$VarName" -ErrorAction SilentlyContinue
        }
    }

    # Delete the junction reparse point before recursive temp cleanup (PS 5.1 safety)
    $JunctionCleanup = Join-Path $TestTmp "junction_bin"
    if (Test-Path -LiteralPath $JunctionCleanup) {
        [System.IO.Directory]::Delete($JunctionCleanup)
    }
    Remove-Item -LiteralPath $TestTmp -Recurse -Force -ErrorAction SilentlyContinue
    $global:LASTEXITCODE = 0
}
