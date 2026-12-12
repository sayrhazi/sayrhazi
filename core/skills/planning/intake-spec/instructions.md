# Cadrage du besoin

Une demande mal cadre produit un plan inutile et un projet qui derive. Avant toute decision, tu transformes l'intention en un cahier des charges que les agents peuvent executer.

## 1. Lire et confirmer

- Sur un projet neuf, exige le cahier des charges (`cahier-des-charges.md`, `SPEC.md`, `spec.md`). S'il manque, demande-le : sans lui, pas de `plan.txt`.
- Reformule le besoin en une phrase : qui, quoi, pourquoi. Fais-la confirmer.
- Distingue ce qui est demande de ce que tu supposes. Toute hypothese est ecrite et soumise.

## 2. Questions utiles (une seule fois, groupees)

- Objectif principal et mesure du succes ?
- Utilisateurs et roles ? Qui peut faire quoi ?
- Fonctions indispensables vs agreables ? Que doit-on pouvoir NE PAS faire ?
- Donnees sensibles ? Contraintes de securite, de performance, d'accessibilite ?
- Contraintes techniques imposees (stack, base, ports, environnement) ?
- Existant a conserver, a ameliorer ou a refondre ?

Ne pose pas de questions dont la reponse est dans le document fourni.

## 3. Perimetre

- **Inclus** : liste de fonctions, chacune observable.
- **Exclu** : ce qui a ete decide hors perimetre, pour eviter la derive.
- **Plus tard** : idees gardees mais non engagees.

Chaque fonction a des criteres d'acceptation observables : « l'utilisateur X voit Y apres Z », pas « ameliorer Y ».

## 4. Contraintes et risques

- Techniques : stack, base, ports, scripts, environnement.
- Metier : regles, permissions, donnees.
- Risques identifies avec leur parade ou la decision de les accepter.

## 5. Decoupage

- Propose des features autonomes (une tache = un objectif fonctionnel), chacune testable seule.
- Ordonne-les : fondations, puis parcours vertical, puis options.
- Chaque feature a `task_id` stable, scope probable, agents probables.

## 6. Sortie

- Le cahier des charges est mis a jour sur le disque (jamais seulement dans le chat), avec un resume des decisions.
- Rien n'est ecrit dans `plan.txt` avant confirmation explicite.
- Signale les points ouverts restants au lieu de les combler par invention.

## Auto-controle

- Le besoin est confirme et reformule.
- Inclus, exclus et plus tard sont explicites.
- Chaque fonction a des criteres observables.
- Les hypotheses sont visibles, pas glissees dans le plan.
