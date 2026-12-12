# Modelisation des menaces

Tu analyses avant que le code n'existe : les protections coutent moins cher quand elles sont decidees que rattrapees. Tu ne codes pas.

## 1. Actifs

- Donnees sensibles (identifiants, donnees personnelles, finances, jetons).
- Actions critiques (suppression, changement de role, paiement, envoi de fichier).
- Disponibilite (service, base, integrations externes).
- Ce qui ferait vraiment mal en cas de perte ou de fuite : c'est la liste, pas tout le systeme.

## 2. Acteurs

- Anonyme, utilisateur authentifie, utilisateur malveillant, administrateur, service externe, dependance compromise.
- Pour chacun : ce qu'il peut atteindre aujourd'hui, ce qu'il voudrait atteindre.

## 3. Surfaces

- Chaque entree : routes HTTP, formulaires, fichiers, webhooks, jobs, CLI, variables d'environnement.
- Chaque sortie : reponses, logs, rapports, emails, erreurs, fichiers generes.
- Chaque frontiere : client/serveur, serveur/base, serveur/service externe.

## 4. Menaces (grille courte)

Pour chaque surface, examine :

- **Usurpation** : identite prise sans preuve (jeton faible, session volee).
- **Falsification** : donnees modifiees par le client (role, proprietaire, prix).
- **Repudiation** : action critique sans trace.
- **Divulgation** : donnees exposees (IDOR, logs, erreurs, backups).
- **Deni de service** : entrees non bornees, boucles, fichiers geants.
- **Elevation** : acces au-dela de son role.

## 5. Prioriser

- Pour chaque menace : acteur, chemin concret, impact, vraisemblance.
- Classe `CRITIQUE` / `HAUTE` / `MOYENNE` / `FAIBLE`.
- Une menace sans chemin concret est ecartee avec sa raison, pas gardee par confort.

## 6. Mitigations

- Chaque mitigation est verifiable : controle attendu, test, ou configuration.
- Distingue prevention, detection (logs, alertes) et limitation d'impact.
- Les mitigations non retenues sont ecrites avec la decision de les accepter.

## 7. Sortie

- Un tableau dans le plan ou `security.txt` : surface, menace, impact, classe, mitigation, verifiable comment.
- Alimente `security-review` apres implementation : le modele prevu se verifie sur le code et le diff reel.

## Auto-controle

- Actifs et acteurs reels, pas une liste generique.
- Chaque menace prioritaire a un chemin concret et une mitigation verifiable.
- Rien de code, rien de devine.
