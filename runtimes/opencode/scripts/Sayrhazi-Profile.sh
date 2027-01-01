# Sayrhazi-Profile.sh - fonctions shell Sayrhazi (versionné dans le dépôt).
#
# Sourcing (une fois, dans ~/.bashrc) - SAYRHAZI_HOME pointe vers le noyau
# (clone ou paquet npm : $(npm root -g)/sayrhazi) :
#   export SAYRHAZI_HOME="$HOME/sayrhazi"
#   . "$SAYRHAZI_HOME/runtimes/opencode/scripts/Sayrhazi-Profile.sh"
#
# Fonctions : Sayrhazi, tunda, update, info, remove
#             (+ Sayrhazi-Install/Check/Update).
# Sur la machine de developpement du noyau (SAYRHAZI_HOME defini), le depot
# est canonique ; sans SAYRHAZI_HOME, repli sur le bin npm installe.
# Les flags (-*, ex. --version) vont au CLI ; un chemin va a l'installeur.
# Bash sensible à la casse : `Sayrhazi` (fonction) et `sayrhazi` (bin npm) coexistent.

Sayrhazi-Install() {
    local project="${1:-.}"
    bash "$SAYRHAZI_HOME/runtimes/opencode/scripts/install-sayrhazi.sh" "$project"
}

Sayrhazi-Check() {
    local project="${1:-.}"
    node "$SAYRHAZI_HOME/dist/cli/main.js" check "$project"
}

Sayrhazi-Update() {
    local project="${1:-.}"
    node "$SAYRHAZI_HOME/dist/cli/main.js" update --project "$project" || return
    Sayrhazi-Check "$project"
}

tunda() {
    local sub="${1:-sayrhazi}" project="${2:-.}"
    if [ "$sub" != "sayrhazi" ]; then echo "Usage: tunda sayrhazi"; return 1; fi
    node "$SAYRHAZI_HOME/dist/cli/main.js" tunda --project "$project"
}

update() {
    local sub="${1:-sayrhazi}" project="${2:-.}"
    if [ "$sub" != "sayrhazi" ]; then echo "Usage: update sayrhazi"; return 1; fi
    Sayrhazi-Update "$project"
}

info() {
    local sub="${1:-sayrhazi}" project="${2:-.}"
    if [ "$sub" != "sayrhazi" ]; then echo "Usage: info sayrhazi"; return 1; fi
    node "$SAYRHAZI_HOME/dist/cli/main.js" info --project "$project"
}

remove() {
    local path="." yes=0 a
    for a in "$@"; do
        if [ "$a" = "--yes" ]; then yes=1;
        elif [ "$a" = "sayrhazi" ]; then :
        elif [ "$path" = "." ]; then path="$a";
        else echo "Usage: remove sayrhazi [chemin] [--yes]"; return 1; fi
    done
    node "$SAYRHAZI_HOME/dist/cli/main.js" remove --project "$path" || return
    if [ "$yes" -eq 0 ]; then
        read -r -p "Supprimer vraiment ces fichiers ? (tapez yes) " ans
        [ "$ans" = "yes" ] || { echo "Annule, rien n'a ete supprime."; return 0; }
    fi
    node "$SAYRHAZI_HOME/dist/cli/main.js" remove --project "$path" --yes
}

Sayrhazi() {
    # Machine de developpement du noyau : SAYRHAZI_HOME defini -> depot
    # canonique pour toutes les commandes. Sinon, bin npm installe.
    if [ -n "${SAYRHAZI_HOME:-}" ]; then
        node "$SAYRHAZI_HOME/dist/cli/main.js" "$@"; return $?
    fi
    if command -v sayrhazi >/dev/null 2>&1; then
        sayrhazi "$@"; return $?
    fi
    echo "Sayrhazi introuvable : definissez SAYRHAZI_HOME ou installez-le via npm." >&2
    return 1
}
