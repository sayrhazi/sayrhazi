# Sayrhazi-Profile.ps1 - fonctions de profil Sayrhazi (versionné dans le dépôt).
#
# Sourcing (une fois, dans $PROFILE) - remplace tout bloc Sayrhazi existant :
#   $env:SAYRHAZI_HOME = "C:\chemin\vers\Sayrhazi"
#   . "$env:SAYRHAZI_HOME\runtimes\opencode\scripts\Sayrhazi-Profile.ps1"
#
# Fonctions : Sayrhazi, tunda, update, info, remove
#             (+ Sayrhazi-Install/Check/Update).
# Sur la machine de developpement du noyau (SAYRHAZI_HOME defini), le depot
# est canonique ; sans SAYRHAZI_HOME, repli sur le shim npm installe.
# Bash sensible à la casse : `Sayrhazi` (fonction) et `sayrhazi` (bin npm) coexistent.

$env:PYTHONIOENCODING = "utf-8"
try { chcp 65001 | Out-Null } catch {}
try { [console]::InputEncoding = [console]::OutputEncoding = [System.Text.UTF8Encoding]::new() } catch {}

function Sayrhazi-Install {
    param([string]$ProjectPath = ".")
    & "$env:SAYRHAZI_HOME\runtimes\opencode\scripts\Install-Sayrhazi.ps1" -ProjectPath $ProjectPath
}

function Sayrhazi-Check {
    param([string]$ProjectPath = ".")
    python "$env:SAYRHAZI_HOME\engine\checker.py" $ProjectPath
}

function Sayrhazi-Update {
    param([string]$ProjectPath = ".")
    python "$env:SAYRHAZI_HOME\engine\updater.py" --project $ProjectPath
    if ($LASTEXITCODE -ne 0) { return }
    Sayrhazi-Check $ProjectPath
}

function tunda {
    param([string]$Sub = "sayrhazi", [string]$ProjectPath = ".")
    if ($Sub -ne "sayrhazi") { Write-Host "Usage: tunda sayrhazi" -ForegroundColor Yellow; return }
    python "$env:SAYRHAZI_HOME\cli\commands\check.py" $Sub --project $ProjectPath
}

function update {
    param([string]$Sub = "sayrhazi", [string]$ProjectPath = ".")
    if ($Sub -ne "sayrhazi") { Write-Host "Usage: update sayrhazi" -ForegroundColor Yellow; return }
    Sayrhazi-Update $ProjectPath
}

function info {
    param([string]$Sub = "sayrhazi", [string]$ProjectPath = ".")
    if ($Sub -ne "sayrhazi") { Write-Host "Usage: info sayrhazi" -ForegroundColor Yellow; return }
    python "$env:SAYRHAZI_HOME\cli\main.py" info --project $ProjectPath
}

function remove {
    param([Parameter(ValueFromRemainingArguments=$true)][string[]]$Args)
    $path = "."
    $yes = $false
    foreach ($a in $Args) {
        if ($a -eq "--yes") { $yes = $true }
        elseif ($a -eq "sayrhazi") { }
        elseif ($path -eq ".") { $path = $a }
        else { Write-Host "Usage: remove sayrhazi [chemin] [--yes]" -ForegroundColor Yellow; return }
    }
    python "$env:SAYRHAZI_HOME\cli\main.py" remove --project $path
    if ($LASTEXITCODE -eq 3) { return }
    if ($LASTEXITCODE -ne 0) { return }
    if (-not $yes) {
        $ans = Read-Host "Supprimer vraiment ces fichiers ? (tapez yes)"
        if ($ans -ne "yes") { Write-Host "Annule, rien n'a ete supprime."; return }
    }
    python "$env:SAYRHAZI_HOME\cli\main.py" remove --project $path --yes
}

function Sayrhazi {
    param([Parameter(ValueFromRemainingArguments=$true)][string[]]$Args)
    # Machine de developpement du noyau : SAYRHAZI_HOME pointe le depot en
    # cours, il est canonique pour toutes les commandes. Sans SAYRHAZI_HOME,
    # repli sur le shim npm installe.
    if ($env:SAYRHAZI_HOME) {
        python "$env:SAYRHAZI_HOME\cli\main.py" @Args
        return
    }
    $npmDir = if ($env:APPDATA) { Join-Path $env:APPDATA "npm" } else { Join-Path $HOME "AppData\Roaming\npm" }
    foreach ($shimName in @("sayrhazi.ps1", "sayrhazi.cmd")) {
        $shim = Join-Path $npmDir $shimName
        if (Test-Path -LiteralPath $shim) { & $shim @Args; return }
    }
    Write-Host "Sayrhazi introuvable : definissez SAYRHAZI_HOME ou installez-le via npm." -ForegroundColor Red
}

