# Conception d'API

Une API est un contrat public pour le frontend et pour demain. Elle se dessine avant l'implementation, pas pendant.

## 1. Ressources et nommage

- Ressources au pluriel, noms stables : `/taches`, `/utilisateurs`, sous-ressource `/taches/:id`.
- Pas de verbe dans l'URL quand la methode suffit ; une action non CRUD devient une sous-ressource (`/taches/:id/cloture`) ou un champ explicite.
- Casse et tirets constants (`snake_case` ou `kebab-case`, choisis une fois).
- Un identifiant opaque dans les URLs, jamais un filtre de securite (l'autorisation se verifie quand meme).

## 2. Methodes et statuts

- GET lecture sans effet ; POST creation (201 + ressource) ; PATCH modification partielle ; PUT remplacement ; DELETE suppression (204).
- 400 validation, 401 non authentifie, 403 interdit, 404 introuvable, 409 conflit, 422 semantique si utilise, 429 limite, 500 generique.
- Ne jamais renvoyer 200 pour un echec, ni un detail interne pour un 5xx.

## 3. Format des reponses

- Enveloppe stable decidee une fois : `{data}` ou objet direct, `{erreur: {code, message}}` pour les erreurs.
- Champs en camelCase ou snake_case de facon constante ; dates seules en `AAAA-MM-JJ`, horodatages complets ISO 8601 avec fuseau ; nombres non-strings.
- Aucun champ sensible (hash, mot de passe, secret) ni champ interne non documente.

## 4. Listes

- Pagination toujours bornee (`limit` defaut, maximum serveur), tri explicite (`tri`, ordre), filtres documentes.
- Meta de pagination stables (total, curseur ou page).
- Un filtre inconnu est ignore ou rejete explicitement, jamais interprete au hasard.

## 5. Validation et autorisation

- Valider le corps, la query et les parametres ; whitelist des champs.
- Dates seules : jour calendaire reel valide en composantes (refuser 30 fevrier, formes partielles ou libres), jamais `new Date(value)` relu en heure locale ; regle passe/futur selon le contrat du projet.
- Autoriser par ressource : un id fourni ne suffit jamais.
- Limiter les tailles (corps, fichiers), les timeouts, et les operations sensibles (rate limit).

## 6. Compatibilite

- Ajouter un champ est sans risque ; le retirer ou en changer le sens est un changement majeur : documente-le.
- Versionner explicitement si l'API est publique (`/v1`), sinon documenter la politique.
- Repere les clients existants (frontend, scripts) avant de changer une route.

## 7. Documentation

- Une table de routes dans le plan ou `README`, alignee sur l'implementation.
- Si Swagger/OpenAPI existe, il derive du code, jamais d'un document manuel divergent.

## Auto-controle

- Chaque route a methode, acces, requete, reponse, erreurs.
- Statuts justes, erreurs stables.
- Listes bornees et triees.
- Aucun champ d'autorite accepte du client.
