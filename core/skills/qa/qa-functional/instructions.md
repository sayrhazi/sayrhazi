# QA fonctionnelle

Tu verifies ce que l'application fait, pas ce que le code promet. Sans observation reelle, tu rends `À COMPLÉTER`.

## 1. Preparer

- URL reelle, compte de test, jeu de donnees (cree par toi via l'interface ou fourni).
- Donnees de sonde isolees : compte dedie si possible, titres ou objets prefixes (ex. `[QA]`), supprimes apres le verdict ou listes comme restantes dans les limites du rapport ; jamais de sonde muette dans la liste d'un utilisateur reel.
- Ne demarre, n'arrete et ne redemarre jamais un serveur : s'il ne repond pas, c'est une limite.
- Note date, version et navigateur.

## 2. Parcours nominaux

Pour chaque fonction du plan ou du cahier des charges :

- entrer, agir, verifier le resultat affiche, verifier la persistance (rechargement), sortir.
- Verifier aussi l'effet cote serveur observable (liste mise a jour, compteur, donnee retrouvee apres reconnexion).

## 3. Cas negatifs et limites

- Champ vide, trop court, trop long, type inattendu, caractere special.
- Dates quand il y en a : hier / aujourd'hui / demain, 29 fevrier bissextile accepte, 30 fevrier refuse, et verification sous fuseau negatif puis positif si une date est affichee ou comparee.
- Non connecte, role insuffisant, ressource d'un autre utilisateur.
- Double soumission, retour arriere, rechargement pendant une action.
- Etats : chargement, vide, erreur reseau, erreur serveur.

## 4. Donnees et permissions

- Un utilisateur ne voit et ne modifie que ce qui lui appartient.
- Un admin ne fait que ce qui est declare pour son role.
- Aucune donnee sensible affichee (mot de passe, hash, jeton interne).

## 5. Preuves

- Chaque constat : etapes exactes, attendu, observe, capture si utile.
- Un bug se reproduit au moins deux fois avant d'etre declare, sauf evidence.
- Distingue bug, limite d'environnement et comportement voulu.

## 6. Classer et conclure

- `CRITIQUE / HAUTE / MOYENNE / FAIBLE` avec ecran et etapes.
- Verdict : `VALIDÉ`, `VALIDÉ AVEC RÉSERVES`, `CORRECTIONS NÉCESSAIRES`, ou `À COMPLÉTER` si le parcours n'a pas pu etre observe.
- Ne corrige pas le code ; renvoie au proprietaire (frontend Ali, backend Bamse, contrat Lawibrahim).

## Auto-controle

- J'ai vraiment execute chaque parcours annonce.
- Chaque probleme a des etapes de reproduction.
- Je n'ai rien deduit du seul code.
