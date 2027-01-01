#!/usr/bin/env bash
set -Eeuo pipefail

usage() {
  echo "Usage: $0 /chemin/vers/projet"
  exit 2
}

[[ $# -eq 1 ]] || usage
PROJECT_PATH="$(realpath "$1")"
SOURCE_ROOT="$(realpath "$(dirname "$0")/../../..")"
ADAPTER_ROOT="$SOURCE_ROOT/runtimes/opencode"

[[ -d "$PROJECT_PATH" ]] || { echo "Erreur: projet introuvable: $PROJECT_PATH" >&2; exit 1; }

OPENCODE_DIR="$PROJECT_PATH/.opencode"
AGENT_DIR="$OPENCODE_DIR/agent"
mkdir -p "$AGENT_DIR" "$OPENCODE_DIR/resume" "$OPENCODE_DIR/history" "$OPENCODE_DIR/features" "$OPENCODE_DIR/state" "$OPENCODE_DIR/backup"

# Les agents sont fournis par Sayrhazi et peuvent être mis à jour.
cp "$ADAPTER_ROOT"/agents/*.md "$AGENT_DIR/"

# Les fichiers contrôlés par le projet ne sont jamais écrasés.
if [[ ! -e "$PROJECT_PATH/AGENTS.md" ]]; then
  cp "$ADAPTER_ROOT/templates/AGENTS.md" "$PROJECT_PATH/AGENTS.md"
fi

if [[ ! -e "$OPENCODE_DIR/sayrhazi.yaml" ]]; then
  cp "$ADAPTER_ROOT/templates/sayrhazi.yaml" "$OPENCODE_DIR/sayrhazi.yaml"
fi

if [[ ! -e "$OPENCODE_DIR/opencode.json" ]]; then
  cp "$ADAPTER_ROOT/templates/opencode.json" "$OPENCODE_DIR/opencode.json"
fi

if [[ ! -e "$OPENCODE_DIR/workflow.yaml" ]]; then
  cp "$ADAPTER_ROOT/templates/workflow.yaml" "$OPENCODE_DIR/workflow.yaml"
fi

# Le runtime (watcher, serveur, dashboard statique) vit dans le noyau installe
# et n'est plus copie dans le projet : `sayrhazi server` le lance depuis le
# noyau avec le projet cible.

# Registre des fenetres de contexte (dashboard uniquement, surchargeable).
# Jamais ecrase : un projet qui a sa propre table de modeles la garde.
if [[ -e "$SOURCE_ROOT/core/runtime/models.yaml" && ! -e "$OPENCODE_DIR/models.yaml" ]]; then
  cp "$SOURCE_ROOT/core/runtime/models.yaml" "$OPENCODE_DIR/models.yaml"
fi

# .gitignore de .opencode (OpenCode + Sayrhazi) - equivalent natif de
# ensureGitignore (engine/install/gitignore.ts), sans dependance externe.
GI_FILE="$OPENCODE_DIR/.gitignore"
GI_CREATED=0
[[ -e "$GI_FILE" ]] || GI_CREATED=1
GI_ENTRIES=(state/ backup/)
if [[ "$GI_CREATED" -eq 1 ]]; then
  GI_ENTRIES=(node_modules package.json package-lock.json bun.lock .gitignore "${GI_ENTRIES[@]}")
fi
GI_MISSING=0
for e in "${GI_ENTRIES[@]}"; do
  if [[ "$GI_CREATED" -eq 0 ]] && grep -qxF "$e" "$GI_FILE" 2>/dev/null; then
    :
  else
    GI_MISSING=1
  fi
done
if [[ "$GI_MISSING" -eq 1 ]]; then
  if [[ "$GI_CREATED" -eq 1 ]]; then
    printf '# OpenCode\n' > "$GI_FILE"
  else
    printf '\n' >> "$GI_FILE"
  fi
  for e in "${GI_ENTRIES[@]}"; do
    grep -qxF "$e" "$GI_FILE" 2>/dev/null || printf '%s\n' "$e" >> "$GI_FILE"
  done
fi

# Le dossier personnel OpenCode (~/.opencode/agent) reflete le projet :
# OpenCode y lit le `model:` de chaque agent au lancement.
mkdir -p "$HOME/.opencode/agent" || true
for name in ali.md bamse.md hadji.md hifadhui.md nasuya.md zawadi.md; do
  if [[ -e "$AGENT_DIR/$name" ]]; then
    cp "$AGENT_DIR/$name" "$HOME/.opencode/agent/$name" || true
  fi
done

echo "Sayrhazi installé dans: $PROJECT_PATH"
echo "À compléter: $OPENCODE_DIR/sayrhazi.yaml"
echo "Les rapports, historiques et règles existants n'ont pas été écrasés."
