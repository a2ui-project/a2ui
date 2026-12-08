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

# Standalone, user-space installer and updater for the A2UI CLI on Windows.
#
# Usage:
#   irm https://raw.githubusercontent.com/a2ui-project/a2ui/main/scripts/public/install_cli.ps1 | iex
#
# Options (via environment variables):
#   A2UI_VERSION        Version to install (e.g., "0.1.0" or "cli-v0.1.0"). Defaults to latest release.
#   A2UI_INSTALL_DIR    Target install directory. Defaults to %LOCALAPPDATA%\Programs\a2ui\bin.
#   A2UI_REPO           GitHub repository (owner/repo). Defaults to "a2ui-project/a2ui".
#   A2UI_SKIP_CHECKSUM  Set to "1" to bypass SHA-256 cryptographic verification.

& {
    $ErrorActionPreference = "Stop"
    $ProgressPreference = "SilentlyContinue"

    # Ensure TLS 1.2 is enabled for older PowerShell environments without overwriting other protocols
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    $Repo = if ($env:A2UI_REPO) { $env:A2UI_REPO } else { "a2ui-project/a2ui" }
    $InstallDir = if ($env:A2UI_INSTALL_DIR) {
        $env:A2UI_INSTALL_DIR -replace '[\\/]+$', ''
    } else {
        Join-Path $env:LOCALAPPDATA "Programs\a2ui\bin"
    }

    # Release matrix produces windows-x64 executables (supported on x64 and ARM64 via Windows 11 emulation)
    $NativeArch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    if ($NativeArch -ne "AMD64" -and $NativeArch -ne "ARM64") {
        throw "Unsupported Windows architecture: $NativeArch. The A2UI CLI binary requires an x64 or ARM64 host."
    }
    $Target = "windows-x64"

    $Version = $env:A2UI_VERSION
    if (-not $Version -or $Version -eq "latest") {
        Write-Host "Resolving latest A2UI CLI release from https://github.com/$Repo..."
        try {
            $Page = 1
            $Tag = $null
            while ($Page -le 5 -and -not $Tag) {
                $ReleaseUri = "https://api.github.com/repos/$Repo/releases?per_page=100&page=$Page"
                $Releases = Invoke-RestMethod -Uri $ReleaseUri -Headers @{ "Accept" = "application/vnd.github+json" }
                if (-not $Releases -or $Releases.Count -eq 0) {
                    break
                }
                $CliRelease = $Releases | Where-Object { $_.tag_name -like "cli-v*" -and -not $_.prerelease -and -not $_.draft } | Select-Object -First 1
                if ($CliRelease) {
                    $Tag = $CliRelease.tag_name
                }
                $Page++
            }
            if ($Tag) {
                # Found tag
            } else {
                throw "No eligible 'cli-v*' release found in repository $Repo."
            }
        } catch {
            throw "Could not resolve latest release: $($_.Exception.Message). Specify the version explicitly with: `$env:A2UI_VERSION = '0.1.0'"
        }
    } else {
        if ($Version -like "cli-v*") {
            $Tag = $Version
        } elseif ($Version -like "v*") {
            $Tag = "cli-$Version"
        } else {
            $Tag = "cli-v$Version"
        }
    }

    $RawVersion = $Tag -replace "^cli-v", ""
    if ($RawVersion -notmatch '\A[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?\z' -or $RawVersion -match '\.\.') {
        throw "Invalid CLI version '$RawVersion'."
    }
    $Tag = "cli-v$RawVersion"
    $TargetExe = Join-Path $InstallDir "a2ui.exe"

    # Detect existing installation version at the target path
    $InstalledVersion = $null
    if (Test-Path -LiteralPath $TargetExe -PathType Leaf) {
        $PrevErrorActionPreference = $ErrorActionPreference
        try {
            $global:LASTEXITCODE = 0
            $ErrorActionPreference = "Continue"
            $VersionOutput = & $TargetExe --version 2>$null
            if ($LASTEXITCODE -eq 0 -and $VersionOutput) {
                $FirstLine = ([string](@($VersionOutput)[0])).Trim()
                $Candidate = $FirstLine -replace '^(cli-)?v', ''
                if ($Candidate -match '\A[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?\z' -and $Candidate -notmatch '\.\.') {
                    $InstalledVersion = $Candidate
                }
            }
        } catch {
            # Ignore unreadable or broken existing binaries and proceed with install.
        } finally {
            $ErrorActionPreference = $PrevErrorActionPreference
            $global:LASTEXITCODE = 0
        }
    }

    $ArchiveName = "a2ui-v$RawVersion-$Target.zip"
    $DownloadUrl = "https://github.com/$Repo/releases/download/$Tag/$ArchiveName"
    $ChecksumsUrl = "https://github.com/$Repo/releases/download/$Tag/checksums.txt"

    $TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid().ToString())
    New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

    try {
        $ZipPath = Join-Path $TempDir $ArchiveName
        Write-Host "Downloading A2UI CLI ($Tag) for $Target..."
        try {
            Invoke-WebRequest -Uri $DownloadUrl -OutFile $ZipPath -UseBasicParsing
        } catch {
            throw "Failed to download release archive from ${DownloadUrl}: $($_.Exception.Message)"
        }

        if (-not $env:A2UI_SKIP_CHECKSUM -or $env:A2UI_SKIP_CHECKSUM -ne "1") {
            $ChecksumsPath = Join-Path $TempDir "checksums.txt"
            Write-Host "Verifying cryptographic SHA-256 checksum..."
            try {
                Invoke-WebRequest -Uri $ChecksumsUrl -OutFile $ChecksumsPath -UseBasicParsing
            } catch {
                throw "Failed to download checksums.txt from ${ChecksumsUrl}: $($_.Exception.Message). Set `$env:A2UI_SKIP_CHECKSUM = '1' to bypass."
            }

            $ChecksumContent = Get-Content -LiteralPath $ChecksumsPath
            $ExpectedLine = $ChecksumContent | Where-Object { $_ -match "(\s|\*)" + [regex]::Escape($ArchiveName) + "$" } | Select-Object -First 1
            if (-not $ExpectedLine) {
                throw "Archive $ArchiveName not found in checksums.txt!"
            }
            $ExpectedHash = ($ExpectedLine.Trim() -split "\s+")[0].ToLower()
            $ActualHash = (Get-FileHash -LiteralPath $ZipPath -Algorithm SHA256).Hash.ToLower()
            if ($ActualHash -ne $ExpectedHash) {
                throw "Cryptographic checksum mismatch for $ArchiveName!`nExpected: $ExpectedHash`nActual:   $ActualHash"
            }
            Write-Host "[OK] SHA-256 checksum verified."
        } else {
            Write-Warning "A2UI_SKIP_CHECKSUM=1 set; skipping checksum verification."
        }

        Write-Host "Installing to $TargetExe..."
        New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
        Expand-Archive -LiteralPath $ZipPath -DestinationPath $TempDir -Force

        $ExtractedExe = Join-Path $TempDir "a2ui.exe"
        if (-not (Test-Path -LiteralPath $ExtractedExe -PathType Leaf)) {
            throw "Release archive did not contain 'a2ui.exe'."
        }

        # Stage and replace executable with a unique backup name so locked older copies do not block updates
        $StagedExe = Join-Path $InstallDir "a2ui.exe.new"
        $OldExe = Join-Path $InstallDir "a2ui.exe.$([System.Guid]::NewGuid().ToString('N').Substring(0, 8)).old"
        Copy-Item -LiteralPath $ExtractedExe -Destination $StagedExe -Force
        if (Test-Path -LiteralPath $TargetExe -PathType Leaf) { Move-Item -LiteralPath $TargetExe -Destination $OldExe -Force }
        Move-Item -LiteralPath $StagedExe -Destination $TargetExe -Force
        Get-ChildItem -LiteralPath $InstallDir -Filter "a2ui.exe.*.old" -File -ErrorAction SilentlyContinue | ForEach-Object {
            try {
                Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
            } catch {
                # Ignore files still locked by a running process
            }
        }

        if ($InstalledVersion -and $InstalledVersion -eq $RawVersion) {
            Write-Host "[OK] Reinstalled a2ui $RawVersion ($Tag) at $TargetExe"
        } elseif ($InstalledVersion) {
            Write-Host "[OK] Replaced a2ui $InstalledVersion with $RawVersion ($Tag) at $TargetExe"
        } else {
            Write-Host "[OK] Successfully installed A2UI CLI ($Tag) to $TargetExe"
        }
    } finally {
        Remove-Item -LiteralPath $TempDir -Recurse -Force -ErrorAction SilentlyContinue
    }

    # Verify and update User PATH without expanding REG_EXPAND_SZ entries
    $AddedToPath = $false
    $EnvKey = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Environment")
    if (-not $EnvKey) {
        throw "Failed to open or create HKCU\Environment registry key."
    }
    try {
        $UserPath = [string]$EnvKey.GetValue("Path", "", [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        $Normalized = $InstallDir -replace '[\\/]+$', ''
        $AlreadyPresent = $UserPath -split ";" | Where-Object { $_ } |
            Where-Object { ([Environment]::ExpandEnvironmentVariables($_) -replace '[\\/]+$', '') -eq $Normalized }
        if (-not $AlreadyPresent) {
            Write-Host "Adding $InstallDir to user PATH environment variable..."
            $NewUserPath = (@($UserPath.TrimEnd(";"), $InstallDir) | Where-Object { $_ }) -join ";"
            $EnvKey.SetValue("Path", $NewUserPath, [Microsoft.Win32.RegistryValueKind]::ExpandString)
            # Broadcast environment update so newly spawned shells inherit PATH
            [Environment]::SetEnvironmentVariable("A2UI_INSTALLER_REFRESH", "1", "User")
            [Environment]::SetEnvironmentVariable("A2UI_INSTALLER_REFRESH", $null, "User")
            $env:Path = "$env:Path;$InstallDir"
            $AddedToPath = $true
            Write-Host "[OK] Added $InstallDir to PATH."
        }
    } finally {
        if ($EnvKey) { $EnvKey.Dispose() }
    }

    function Resolve-CanonicalPath {
        param([string]$InputPath)
        $FullPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($InputPath)
        try {
            $Item = Get-Item -LiteralPath $FullPath -ErrorAction Stop
            if ($Item.PSObject.Methods.Match("ResolveLinkTarget").Count -gt 0) {
                $Resolved = $Item.ResolveLinkTarget($true)
                if ($Resolved -and $Resolved.FullName) {
                    $FullPath = $Resolved.FullName
                }
            } elseif ($Item.PSObject.Properties.Match("Target").Count -gt 0 -and $Item.Target) {
                $TargetVal = ([string](@($Item.Target)[0])) -replace '^\\\\\?\\', ''
                if ($TargetVal) {
                    if (-not [System.IO.Path]::IsPathRooted($TargetVal)) {
                        $TargetVal = Join-Path (Split-Path -Parent $FullPath) $TargetVal
                    }
                    $FullPath = [System.IO.Path]::GetFullPath($TargetVal)
                }
            }
            $ParentPath = Split-Path -Parent $FullPath
            $LeafName = Split-Path -Leaf $FullPath
            if ($ParentPath) {
                $ParentItem = Get-Item -LiteralPath $ParentPath -ErrorAction Stop
                if ($ParentItem.PSObject.Methods.Match("ResolveLinkTarget").Count -gt 0) {
                    $ResolvedParent = $ParentItem.ResolveLinkTarget($true)
                    if ($ResolvedParent -and $ResolvedParent.FullName) {
                        $FullPath = Join-Path $ResolvedParent.FullName $LeafName
                    }
                } elseif ($ParentItem.PSObject.Properties.Match("Target").Count -gt 0 -and $ParentItem.Target) {
                    $ParentTarget = ([string](@($ParentItem.Target)[0])) -replace '^\\\\\?\\', ''
                    if ($ParentTarget) {
                        if (-not [System.IO.Path]::IsPathRooted($ParentTarget)) {
                            $ParentTarget = Join-Path (Split-Path -Parent $ParentPath) $ParentTarget
                        }
                        $FullPath = Join-Path ([System.IO.Path]::GetFullPath($ParentTarget)) $LeafName
                    }
                }
            }
        } catch {
            # Fall back to the lexically normalized path
        }
        return $FullPath.TrimEnd('\', '/')
    }

    # Warn if another 'a2ui' executable takes precedence on PATH
    $ResolvedCmd = Get-Command a2ui -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $ShadowedBy = $null
    if ($ResolvedCmd -and $ResolvedCmd.Source) {
        $ResolvedCanonical = Resolve-CanonicalPath $ResolvedCmd.Source
        $TargetCanonical = Resolve-CanonicalPath $TargetExe
        if (-not [System.String]::Equals($ResolvedCanonical, $TargetCanonical, [System.StringComparison]::OrdinalIgnoreCase)) {
            $ShadowedBy = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ResolvedCmd.Source)
            $TargetFull = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($TargetExe)
            Write-Host ""
            Write-Host "[WARN] Another 'a2ui' executable comes earlier on your PATH:"
            Write-Host "  Active:    $ShadowedBy"
            Write-Host "  Installed: $TargetFull"
            Write-Host "Running 'a2ui' will use $ShadowedBy until you remove it or move $InstallDir earlier in PATH."
            Write-Host "Run 'where.exe a2ui' to see all copies on your PATH."
        }
    }

    if (($AddedToPath -or -not $InstalledVersion) -and -not $ShadowedBy) {
        Write-Host "`nGet started by opening a new terminal and running:"
        Write-Host "  a2ui --help"
    }
}
