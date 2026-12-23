# ChrisCut for Windows: installs the newest version.
#
#   irm https://raw.githubusercontent.com/christianoguedes/ChrisCut/main/install.ps1 | iex
#
# It downloads the installer of the newest Release, installs ChrisCut for this user (no
# administrator rights) and opens it. A file downloaded this way is not marked as coming from
# the internet, so Windows does not show the "Windows protected your PC" notice it shows for
# the same installer downloaded by a browser (the installer is not signed).
#
# Options: parameters when the file is run, or environment variables set before the line above.
#   -Version X.Y.Z   CHRISCUT_VERSION        that version instead of the newest
#   -Wizard          CHRISCUT_WIZARD=1       shows the installer's own windows
#   -NoOpen          CHRISCUT_NO_OPEN=1      does not open ChrisCut at the end
#   -File <path>     CHRISCUT_INSTALL_FILE   an installer already on disk (nothing is downloaded)
#                    CHRISCUT_RELEASES       another releases page (tests)
#
# To remove ChrisCut: Settings > Apps > Installed apps.
#
# Plain ASCII on purpose: Windows PowerShell reads a script with no byte order mark in the
# system's code page. The whole work is one block run at the end, so a download cut short
# does nothing (test/install-script.test.ts checks both).
param(
  [string]$Version = $env:CHRISCUT_VERSION,
  [switch]$Wizard,
  [switch]$NoOpen,
  [string]$File = $env:CHRISCUT_INSTALL_FILE
)

$chrisCutInstallError = $null
try {
& {
  param([string]$Version, [bool]$Wizard, [bool]$NoOpen, [string]$File)
  $ErrorActionPreference = 'Stop'
  $repo = 'https://github.com/christianoguedes/ChrisCut'
  $releases = if ($env:CHRISCUT_RELEASES) { $env:CHRISCUT_RELEASES.TrimEnd('/') } else { "$repo/releases" }
  $terms = "$repo/blob/main/assets/terms/terms.txt"

  function Stop-Install([string]$message) { throw "ChrisCut: $message" }

  # The newest version, from where the releases page's "latest" address leads (no API, no limits).
  function Get-LatestVersion {
    try {
      $request = [System.Net.WebRequest]::Create("$releases/latest")
      $request.AllowAutoRedirect = $false
      $request.Method = 'HEAD'
      $request.UserAgent = 'ChrisCut-install'
      try { $response = $request.GetResponse() } catch [System.Net.WebException] { $response = $_.Exception.Response }
      $where = if ($response) { [string]$response.Headers['Location'] } else { '' }
      if ($response) { $response.Close() }
    } catch { $where = '' }
    if ($where -match '/tag/v(\d+\.\d+\.\d+)/?$') { return $Matches[1] }
    Stop-Install "could not find the newest version at $releases. Check the internet connection, or set CHRISCUT_VERSION."
  }

  function Get-File([string]$url, [string]$to) {
    $curl = Get-Command curl.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($curl) {
      # curl draws its progress on the error stream: it must not count as a failure.
      $ErrorActionPreference = 'Continue'
      & $curl.Source -fL --retry 3 --progress-bar -o $to $url
      return $LASTEXITCODE -eq 0
    }
    try {
      $ProgressPreference = 'SilentlyContinue'
      Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $to
      return $true
    } catch { return $false }
  }

  # Where the installed app is: what Windows' own list of installed apps says.
  function Get-InstalledApp {
    $keys = Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue
    foreach ($key in $keys) {
      $p = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
      if ($p -and $p.DisplayName -like 'ChrisCut*' -and $p.InstallLocation) {
        $exe = Join-Path $p.InstallLocation.Trim('"') 'ChrisCut.exe'
        if (Test-Path -LiteralPath $exe) { return $exe }
      }
    }
    $exe = Join-Path $env:LOCALAPPDATA 'Programs\ChrisCut\ChrisCut.exe'
    if (Test-Path -LiteralPath $exe) { return $exe }
    return $null
  }

  if ($env:OS -ne 'Windows_NT') { Stop-Install 'this line installs ChrisCut on Windows. On a Mac or on Ubuntu, use install.sh (see the README).' }
  if (-not [Environment]::Is64BitOperatingSystem) { Stop-Install 'ChrisCut needs 64-bit Windows.' }
  if (Get-Process -Name ChrisCut -ErrorAction SilentlyContinue) { Stop-Install 'ChrisCut is open. Close it and run this again.' }
  try { [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor [System.Net.SecurityProtocolType]::Tls12 } catch { }

  if ($File) {
    if (-not (Test-Path -LiteralPath $File -PathType Leaf)) { Stop-Install "$File does not exist." }
    if (-not $Version -and ((Split-Path -Leaf $File) -match '(\d+\.\d+\.\d+)')) { $Version = $Matches[1] }
  } elseif (-not $Version) {
    $Version = Get-LatestVersion
  }
  if ($Version -and $Version -notmatch '^\d+\.\d+\.\d+$') { Stop-Install "$Version is not a version (expected X.Y.Z)." }

  Write-Host "By installing ChrisCut you accept its terms of use: $terms"
  $work = Join-Path ([System.IO.Path]::GetTempPath()) ("ChrisCut-install-" + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $work | Out-Null
  try {
    $name = "ChrisCut-$Version-setup.exe"
    $setup = Join-Path $work $(if ($File) { 'ChrisCut-setup.exe' } else { $name })
    if ($File) {
      Copy-Item -LiteralPath $File -Destination $setup
    } else {
      Write-Host "Downloading ChrisCut ${Version}..."
      if (-not (Get-File "$releases/download/v$Version/$name" $setup)) {
        Stop-Install "could not download $name of version $Version. See what that version offers: $releases"
      }
    }
    $head = New-Object byte[] 2
    $stream = [System.IO.File]::OpenRead($setup)
    try { $read = $stream.Read($head, 0, 2) } finally { $stream.Close() }
    if ($read -ne 2 -or $head[0] -ne 0x4D -or $head[1] -ne 0x5A) { Stop-Install 'the downloaded file is not the installer. Try again.' }
    # Nothing downloaded here is marked as coming from the internet; this covers a file given by hand.
    try { Unblock-File -LiteralPath $setup -ErrorAction Stop } catch { }

    Write-Host 'Installing...'
    $process = if ($Wizard) { Start-Process -FilePath $setup -Wait -PassThru } else { Start-Process -FilePath $setup -ArgumentList '/S' -Wait -PassThru }
    if ($Wizard -and $process.ExitCode -eq 1) { Write-Host 'The installation was cancelled.'; return }
    if ($process.ExitCode -ne 0) { Stop-Install "the installer ended with an error ($($process.ExitCode))." }

    $app = Get-InstalledApp
    if (-not $app) { Stop-Install 'the installer ended, but ChrisCut.exe is not where it should be.' }
    Write-Host $(if ($Version) { "ChrisCut $Version is installed." } else { 'ChrisCut is installed.' })
    # The wizard's last page opens the app itself.
    if ($Wizard -or $NoOpen) { Write-Host 'Open it from the Start menu.' }
    else { Start-Process -FilePath $app }
  } finally {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
  }
} $Version ($Wizard.IsPresent -or $env:CHRISCUT_WIZARD -eq '1') ($NoOpen.IsPresent -or $env:CHRISCUT_NO_OPEN -eq '1') $File
} catch { $chrisCutInstallError = $_.Exception.Message }
# Pasted in a PowerShell window, a failure only says why (the window stays); run as a file, it also ends with an error.
if ($chrisCutInstallError) {
  Write-Host $chrisCutInstallError -ForegroundColor Red
  if ($PSCommandPath) { exit 1 }
}
