# Durcissement web

Les protections navigateur se verifient sur les reponses reelles et la configuration servie, pas sur l'intention du code. Tu analyses, tu ne codes pas.

## 1. En-tetes de securite

- `Content-Security-Policy` : pas de `unsafe-eval`, pas de `unsafe-inline` pour les scripts sans justification ecrite ; `default-src`, `script-src`, `style-src`, `img-src`, `connect-src`, `frame-ancestors` coherents avec les ressources reelles.
- `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`.
- `Strict-Transport-Security` en production (HTTPS).
- `X-Frame-Options` ou `frame-ancestors` pour le clickjacking.

Verifie aussi qu'une politique declaree est bien servie sur chaque route (API et pages), pas seulement dans un fichier de config.

## 2. CORS

- Origines limitees a celles reellement utilisees (pas de `*` avec credentials).
- Methodes et en-tetes necessaires seulement.
- Origine inconnue refusee, testee.

## 3. Cookies et sessions

- `HttpOnly`, `Secure` en production, `SameSite` adapte, `Path` et expiration justes.
- Jeton jamais dans `localStorage` si un cookie protege suffit : documente le choix.
- Revocation apres deconnexion ou changement de mot de passe si le modele le prevoit.
- CSRF traite si cookies : jeton ou double soumission.

## 4. Exposition

- Pages d'erreur : message generique, pas de stack, pas de requete SQL, pas de corps externe reflechi.
- Fichiers statiques : pas de `.env`, de dumps, de sources ou de backups accessibles.
- Index de repertoire desactive ; liens vers des fichiers arbitraires refuses (path traversal).
- Swagger/docs et endpoints de debug desactives par defaut en production.
- Cache : `no-store` sur les reponses sensibles (auth, donnees personnelles).

## 5. Secrets et configuration

- Secrets uniquement en environnement ; aucun dans le depot, les logs ou les rapports.
- Valeurs par defaut dangereuses refusee (secret vide, mot de passe par defaut, debug actif).
- Origines, URLs et ports declares, pas de chemin machine.

## 6. Preuves

- Une preuve par constat : commande, extrait de reponse, configuration lue, capture.
- Distingue verifie, non verifie et non testable ici.
- Ne declare jamais une protection active sans l'avoir observee.

## 7. Verdict

- `VALIDÉ`, `VALIDÉ AVEC RÉSERVES` ou `CORRECTIONS NÉCESSAIRES` avec constats classes.

## Auto-controle

- J'ai observe les reponses reelles, pas seulement lu la config.
- Chaque constat a une preuve et un correctif propose.
- Je n'ai modifie aucun fichier.
