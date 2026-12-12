# Contrat d'echange

Ali et Bamse travaillent en sequence sur la meme fonctionnalite. Sans contrat ecrit, chacun invente sa moitie et l'integration echoue. Le contrat est la seule interface entre les deux.

## Quand l'appliquer

Toute tache `fullstack`, avant le travail d'Ali et de Bamse. Pour un scope simple, le contrat se limite aux entrees/sorties du rapport.

## 1. Inventaire des echanges

- Chaque action utilisateur qui touche le serveur : route, methode, moment.
- Les donnees qui traversent : creees, lues, mises a jour, supprimees.
- Les etats qui changent des deux cotes : connexion, role, erreurs, chargement.

## 2. Format d'une entree

Pour chaque route :

```text
METHODE /chemin
  acces     : public | connecte | role
  requete   : {champ: type, obligatoire?, regles}
  reponse   : statut -> {champ: type}
  erreurs   : statut -> code stable + message utile
  effets    : lecture | ecriture | les deux
```

Regles :

- Noms et types coherents entre les deux cotes ; un type partage est decrit une fois.
- Statuts HTTP justes : 201 creation, 204 suppression, 400 validation, 401 non authentifie, 403 interdit, 404 introuvable, 409 conflit.
- Format d'erreur unique, stable, sans detail interne.
- Pagination, tri et filtres declares (noms des parametres, bornes).
- Dates au format ISO 8601 ; champs derives (id, dates) non fournis par le client.
- Aucun champ sensible dans une reponse (mot de passe, hash, jeton interne).
- Le client n'envoie jamais un champ d'autorite (role, proprietaire).

## 3. Exemple concret

- Une requete et sa reponse reelles (valeurs fictives), pour chaque route non triviale.
- Un cas d'erreur reel par categorie (validation, non authentifie, interdit, introuvable).

## 4. Place dans le plan

- Le contrat est ecrit dans `plan.txt` (section dediee), pas seulement dans le chat.
- Ali le lit avant de maquetter ; Bamse le lit avant d'implementer ; Hadji et Hifadhui le lisent pour juger.
- Toute modification ulterieure est versionnee dans le plan, avec raison.

## 5. Verification

- Cote frontend : chaque appel utilise une route du contrat, avec les bons champs.
- Cote backend : chaque route repond exactement au format decrit.
- Ecart constate : on corrige le contrat d'abord, puis les deux cotes.

## Auto-controle

- Toutes les routes du perimetre sont decrites.
- Types, statuts et erreurs sont coherents entre les deux cotes.
- Aucun champ d'autorite fourni par le client.
- Exemples reels pour les routes non triviales.
