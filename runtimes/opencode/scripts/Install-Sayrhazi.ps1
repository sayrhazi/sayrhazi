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

# .gitignore de .opencode (OpenCode + Sayrhazi).
try {
    python (Join-Path $sourceRoot 'engine\gitignore.py') --opencode $opencode
} catch {
    Write-Host "Avertissement : .gitignore non mis a jour ($($_.Exception.Message))" -ForegroundColor Yellow
}

# Le dossier personnel OpenCode (~/.opencode/agent) reflete le projet :
# OpenCode y lit le `model:` de chaque agent au lancement.
try {
    python (Join-Path $sourceRoot 'engine\agent_sync.py') --project $resolvedProject --core $sourceRoot
} catch {
    Write-Host "Avertissement : synchronisation de ~/.opencode/agent impossible ($($_.Exception.Message))" -ForegroundColor Yellow
}
Write-Host "Sayrhazi installe dans : $resolvedProject"
    Write-Host "A completer avant usage : $config"
Write-Host "Aucun conteneur Docker n'a ete cree. Docker reste une decision du projet applicatif."
