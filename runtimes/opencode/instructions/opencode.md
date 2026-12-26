# Spécificités OpenCode apprises (adaptateur).

- Frontmatter agent : `description`, `mode: primary`, `model`, `color` (hexadécimal `#RRGGBB` exigé, sinon erreur de configuration au lancement).
- Permissions MCP : `playwright_*: allow` par agent (Ali, Zawadi), `security_*: allow` pour Hifadhui (scanners locaux en lecture seule), `deny` global dans `opencode.json`. Serveurs MCP sous `mcp.servers.<nom>` (accepté par OpenCode V1) ; permissions dans l'objet `permission` V1, car OpenCode V1 refuse les règles `permissions` V2 (« V2 permissions are not supported by OpenCode V1 »).
- Les agents se lisent dans `.opencode/agent/` ; OpenCode charge `AGENTS.md` à la racine du dépôt ouvert.
- Console Windows PowerShell 5.1 : sorties scripts en ASCII (UTF-8 sans BOM mal lu) ; `chcp 65001` + `PYTHONIOENCODING=utf-8` dans le profil.
