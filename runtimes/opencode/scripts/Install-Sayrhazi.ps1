[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string]$ProjectPath
)

$ErrorActionPreference = 'Stop'
$resolvedProject = [System.IO.Path]::GetFullPath($ProjectPath)
$sourceRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$adapterRoot = Join-Path $sourceRoot 'runtimes/opencode'

if (-not (Test-Path -LiteralPath $resolvedProject -PathType Container)) {
    throw "Le projet cible n'existe pas : $resolvedProject"
}

$opencode = Join-Path $resolvedProject '.opencode'
$agentTarget = Join-Path $opencode 'agent'
$directories = @(
    $agentTarget,
    (Join-Path $opencode 'resume'),
    (Join-Path $opencode 'history'),
    (Join-Path $opencode 'features'),
    (Join-Path $opencode 'state'),
    (Join-Path $opencode 'backup')
)

foreach ($directory in $directories) {
    New-Item -ItemType Directory -Path $directory -Force | Out-Null
}

# Les agents sont contrôlés par Sayrhazi : ils sont mis à jour avec -Force.
$agentSource = Join-Path $adapterRoot 'agents'
Copy-Item -Path (Join-Path $agentSource '*.md') -Destination $agentTarget -Force

# Les fichiers du projet ne sont jamais écrasés automatiquement.
$projectRules = Join-Path $resolvedProject 'AGENTS.md'
if (-not (Test-Path -LiteralPath $projectRules)) {
    Copy-Item (Join-Path $adapterRoot 'templates/AGENTS.md') $projectRules
}

$config = Join-Path $opencode 'sayrhazi.yaml'
if (-not (Test-Path -LiteralPath $config)) {
    Copy-Item (Join-Path $adapterRoot 'templates/sayrhazi.yaml') $config
}

$opencodeJson = Join-Path $opencode 'opencode.json'
if (-not (Test-Path -LiteralPath $opencodeJson)) {
    Copy-Item (Join-Path $adapterRoot 'templates/opencode.json') $opencodeJson
}

$workflow = Join-Path $opencode 'workflow.yaml'
if (-not (Test-Path -LiteralPath $workflow)) {
    Copy-Item (Join-Path $adapterRoot 'templates/workflow.yaml') $workflow
}

# Le runtime (watcher, serveur, dashboard statique) vit dans le noyau installe
# et n'est plus copie dans le projet : `sayrhazi server` le lance depuis le
# noyau avec le projet cible.

# Registre des fenetres de contexte (dashboard uniquement, surchargeable).
# Jamais ecrase : un projet qui a sa propre table de modeles la garde.
$modelsSource = Join-Path $sourceRoot 'core/runtime/models.yaml'
$modelsTarget = Join-Path $opencode 'models.yaml'
if ((Test-Path -LiteralPath $modelsSource) -and -not (Test-Path -LiteralPath $modelsTarget)) {
    Copy-Item $modelsSource $modelsTarget
}

# .gitignore de .opencode (OpenCode + Sayrhazi) - equivalent natif de
# ensureGitignore (engine/install/gitignore.ts), sans dependance externe.
try {
    $giPath = Join-Path $opencode '.gitignore'
    $giCreated = -not (Test-Path -LiteralPath $giPath)
    $giExisting = @()
    if (-not $giCreated) {
        $giExisting = Get-Content -LiteralPath $giPath | ForEach-Object { $_.Trim() }
    }
    $giWanted = @('state/', 'backup/')
    if ($giCreated) {
        $giWanted = @('node_modules', 'package.json', 'package-lock.json', 'bun.lock', '.gitignore') + $giWanted
    }
    $giMissing = @($giWanted | Where-Object { $giExisting -notcontains $_ })
    if ($giMissing.Count -gt 0) {
        $utf8 = [System.Text.UTF8Encoding]::new($false)
        if ($giCreated) {
            [System.IO.File]::AppendAllText($giPath, "# OpenCode`n", $utf8)
        } else {
            [System.IO.File]::AppendAllText($giPath, "`n", $utf8)
        }
        foreach ($entry in $giMissing) {
            [System.IO.File]::AppendAllText($giPath, "$entry`n", $utf8)
        }
    }
} catch {
    Write-Host "Avertissement : .gitignore non mis a jour ($($_.Exception.Message))" -ForegroundColor Yellow
}

# Le dossier personnel OpenCode (~/.opencode/agent) reflete le projet :
# OpenCode y lit le `model:` de chaque agent au lancement.
try {
    $homeAgent = Join-Path $HOME '.opencode\agent'
    New-Item -ItemType Directory -Path $homeAgent -Force | Out-Null
    foreach ($name in @('ali.md', 'bamse.md', 'hadji.md', 'hifadhui.md', 'nasuya.md', 'zawadi.md')) {
        $src = Join-Path $agentTarget $name
        if (Test-Path -LiteralPath $src) {
            Copy-Item -LiteralPath $src -Destination (Join-Path $homeAgent $name) -Force
        }
    }
} catch {
    Write-Host "Avertissement : synchronisation de ~/.opencode/agent impossible ($($_.Exception.Message))" -ForegroundColor Yellow
}
Write-Host "Sayrhazi installe dans : $resolvedProject"
    Write-Host "A completer avant usage : $config"
Write-Host "Aucun conteneur Docker n'a ete cree. Docker reste une decision du projet applicatif."
