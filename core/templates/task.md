# Modèle de tâche Sayrhazi (contrat : task_id stable recopié dans chaque rapport).
# status : À IMPLÉMENTER, INFORMATIF, EN COURS, TERMINÉ, BLOQUÉ, VALIDÉ.
# agents_required = source de vérité (rôles stables) ; les indicateurs sont des raccourcis
# qui doivent rester cohérents (security_required: true impose security dans agents_required, idem qa/build-front).

task_id: FEATURE-001
title: Titre court de la tâche
status: À IMPLÉMENTER
agents_required: [build-back, reviewer]
security_required: false
visual_qa_required: false
design_required: false
# scope: frontend | backend | fullstack
scope: backend
# frontend_qa: avant_backend | apres_integration | non_requise
frontend_qa: non_requise
# correction_agent: role(s) designes par le triage Lawibrahim apres un verdict non conforme
# controls_to_replay: [review, security, visual_qa, integrated]
# reprise: jeton stable de la decision (ex. R-FEATURE-001-1), consomme une seule fois
reprise: R-FEATURE-001-1
acceptance_criteria:
  - Critère observable 1.
  - Critère observable 2.
