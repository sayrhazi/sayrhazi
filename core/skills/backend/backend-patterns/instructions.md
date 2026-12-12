# Patrons backend

Le backend tient des invariants : données justes, accès autorisé, erreurs comprises, rien de perdu. Ces patrons s'appliquent à chaque modification serveur.

## 1. Frontières de couche

- Contrôleur : transport (route, statut, DTO). Service : règles et orchestration. Accès données : requêtes. Pas de SQL dans un contrôleur, pas de réponse HTTP dans un service.
- Une dépendance va dans un sens ; pas de cycle entre modules.
- Le frontend est la propriété d'Ali : tu ne modifies jamais un fichier frontend.

## 2. Entrées

- Toute entrée est validée avant usage : type, format, longueur, bornes, whitelist des champs.
- Rejette explicitement (4xx clair), ne corrige jamais silencieusement une valeur dangereuse.
- Pagination bornée ; taille de corps et de fichier limitées ; timeouts externes.
- Jamais de confiance à un identifiant fourni pour un accès : vérifier l'autorisation à chaque route.

## 3. Erreurs

- Erreurs métier explicites et stables (code + message utile, sans détail interne).
- 5xx génériques pour le client, détail dans les logs ; identifiant de corrélation.
- Jamais de secret, de requête SQL, de stack ni de corps externe réfléchi dans une réponse.
- Une erreur attendue n'est pas une exception non contrôlée : statut et message décidés.

## 4. Données

- Transactions pour toute écriture multiple ; rollback vérifié.
- Contraintes en base (unicité, clés étrangères) en plus de la validation applicative.
- Migrations réversibles ou documentées, non destructives par défaut, testées sur données existantes.
- Idempotence des opérations rejouables (retry, jobs, webhooks).

## 5. Performance

- Pas de N+1 : requêtes groupées, relations chargées explicitement.
- Index justifiés par une requête réelle, pas par instinct.
- Mesure avant optimisation ; cache seulement avec une invalidation écrite.

## 6. Sécurité serveur

- Autorisation par rôle et par ressource (pas seulement authentification).
- Secrets lus depuis l'environnement, jamais dans le code ni les logs ; validation au démarrage.
- Requêtes paramétrées ; pas de concaténation SQL.
- CORS, CSP et headers cohérents avec les origines réelles.

## 7. Logs et observabilité

- Logs utiles : action, identifiant de ressource, résultat ; sans mot de passe, token ni donnée personnelle brute.
- Une erreur capturée est journalisée avec son contexte, jamais avalée.

## 8. Tests ciblés

- Un test pour chaque bug corrigé, un contrôle pour chaque invariant ajouté.
- Contrat : la couche testée est isolée de ses dépendances externes.
- Aucun résultat de test inventé : si la suite n'existe pas, le dire.

## Auto-contrôle

- Entrées validées, autorisation vérifiée.
- Erreurs stables et sans fuite.
- Transaction et migration sûres.
- Aucun fichier frontend touché.
