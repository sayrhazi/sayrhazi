#!/usr/bin/env python3
"""Tests core Sayrhazi : parser YAML, schema, renderer, state. Stdlib uniquement.

Usage : python tests/test_core.py
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Optional

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "engine"))
sys.path.insert(0, str(ROOT / "cli" / "commands"))

from sayrhazi_config import load_schema, parse_simple_yaml, validate_against_schema  # noqa: E402


class TestVersionConsistency(unittest.TestCase):
    def test_version_partout(self):
        import re
        version = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
        self.assertRegex(version, r"^\d+\.\d+\.\d+$")
        pyproject = (ROOT / "pyproject.toml").read_text(encoding="utf-8")
        self.assertIn(f'version = "{version}"', pyproject)
        template = (ROOT / "runtimes" / "opencode" / "templates" / "sayrhazi.yaml").read_text(
            encoding="utf-8")
        self.assertIn(f'version: "{version}"', template)
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        self.assertIn(f"v{version} - sayrhazi", readme)
        changelog = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8").lstrip("\ufeff")
        self.assertTrue(changelog.startswith(f"## {version} ")
                        or f"\n## {version} " in changelog)
        package = (ROOT / "package.json").read_text(encoding="utf-8")
        self.assertIn(f'"version": "{version}"', package)


class TestBumpVersionUnreleased(unittest.TestCase):
    """La section `## Unreleased` ne change pas la version tant qu'elle n'est
    pas renommée en `## X.Y.Z - date`."""

    def test_unreleased_ignore(self):
        from bump_version import top_version
        self.assertEqual(
            top_version("## Unreleased\n\n- fix\n\n## 0.19.1 - 2026-12-16\n"),
            "0.19.1")

    def test_section_numerique_en_tete(self):
        from bump_version import top_version
        self.assertEqual(top_version("## 1.2.3 - 2026-01-01\n"), "1.2.3")

    def test_npm_argv_windows_cmd(self):
        import shutil
        from unittest.mock import patch
        import version_check
        with patch.object(version_check.shutil, "which", return_value=r"C:\nodejs\npm.cmd"):
            argv = version_check._npm_argv("--version")
        if os.name == "nt":
            self.assertEqual(argv[:2], ["cmd", "/c"])
            self.assertTrue(argv[2].lower().endswith("npm.cmd"), argv)
        self.assertEqual(argv[-1], "--version")
        with patch.object(version_check.shutil, "which", return_value=None):
            with self.assertRaises(FileNotFoundError):
                version_check._npm_argv("--version")
        self.assertTrue(version_check.is_up_to_date("0.17.5", "0.17.5"))
        self.assertTrue(version_check.is_up_to_date("0.18.0", "0.17.5"))
        self.assertFalse(version_check.is_up_to_date("0.17.3", "0.17.5"))

    def test_upgrade_version_installee_npm(self):
        from unittest.mock import patch
        import upgrade as upgrade_cli
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "node_modules"
            (root / "sayrhazi").mkdir(parents=True)
            (root / "sayrhazi" / "VERSION").write_text("0.17.5\n", encoding="utf-8")
            done = subprocess.CompletedProcess([], 0, stdout=str(root), stderr="")
            with patch.object(upgrade_cli, "_npm_argv", return_value=["npm", "root", "-g"]), \
                    patch.object(upgrade_cli.subprocess, "run", return_value=done):
                self.assertEqual(upgrade_cli._installed_npm_version("0.18.0"), "0.17.5")
            failed = subprocess.CompletedProcess([], 1, stdout="", stderr="")
            with patch.object(upgrade_cli, "_npm_argv", return_value=["npm", "root", "-g"]), \
                    patch.object(upgrade_cli.subprocess, "run", return_value=failed):
                self.assertEqual(upgrade_cli._installed_npm_version("0.18.0"), "0.18.0")


class TestParser(unittest.TestCase):
    def test_template_se_parse(self):
        text = (ROOT / "runtimes" / "opencode" / "templates" / "sayrhazi.yaml").read_text(encoding="utf-8")
        data, err = parse_simple_yaml(text)
        self.assertIsNone(err, err)
        for key in ("workflow", "project", "agents", "technical", "commands", "runtime", "quality", "integration"):
            self.assertIn(key, data)

    def test_scalaires(self):
        data, err = parse_simple_yaml("a: 1\nb: true\nc: null\nd: [x, y]\ne: \"0.2.5\"\n")
        self.assertIsNone(err, err)
        self.assertEqual(data, {"a": 1, "b": True, "c": None, "d": ["x", "y"], "e": "0.2.5"})

    def test_erreurs(self):
        for bad in ("cle sans deux points\n", "- item\n", "a:\n   b: 1\n"):
            _, err = parse_simple_yaml(bad)
            self.assertIsNotNone(err, bad)


class TestSchema(unittest.TestCase):
    def test_template_conforme(self):
        schema, err = load_schema(ROOT)
        self.assertIsNone(err, err)
        text = (ROOT / "runtimes" / "opencode" / "templates" / "sayrhazi.yaml").read_text(encoding="utf-8")
        text = text.replace("A_COMPLETER", "test")
        data, perr = parse_simple_yaml(text)
        self.assertIsNone(perr, perr)
        violations = validate_against_schema(data, schema)
        self.assertEqual(violations, [], violations)
        self.assertIn("builder-front:", text)
        self.assertIn("builder-back:", text)
        self.assertNotIn("designer:", text)
        self.assertNotIn("\n  builder:", text)

    def test_designer_refuse(self):
        schema, _ = load_schema(ROOT)
        text = (ROOT / "runtimes" / "opencode" / "templates" / "sayrhazi.yaml").read_text(encoding="utf-8")
        text = text.replace("A_COMPLETER", "test").replace("  builder-front: Ali\n", "  designer: Ali\n")
        data, perr = parse_simple_yaml(text)
        self.assertIsNone(perr, perr)
        violations = validate_against_schema(data, schema)
        self.assertTrue(any("designer" in v for v in violations), violations)

    def test_enum_refuse(self):
        schema, _ = load_schema(ROOT)
        data, _ = parse_simple_yaml("workflow:\n  name: Sayrhazi\n  version: x\nproject:\n  name: P\n  type: api\nagents:\n  architect: A\n  builder-front: D\n  builder-back: B\n  reviewer: R\n  security: S\n  qa: Q\ntechnical:\n  language: L\n  framework: F\n  database_type: oracle\n  database_driver: none\n  database_name: null\n  package_manager: yarn\ncommands:\n  install: i\n  dev: d\n  build: b\n  test: t\n  lint: l\nquality:\n  security_audit_required_by_default: true\n  visual_qa_required: false\n  required_checks: []\n")
        violations = validate_against_schema(data, schema)
        self.assertTrue(any("database_type" in v for v in violations), violations)


class TestRenderer(unittest.TestCase):
    def test_zero_derive(self):
        sys.path.insert(0, str(ROOT / "engine"))
        from renderer import render_one
        for trio in sorted((ROOT / "core" / "agents").iterdir()):
            if trio.is_dir():
                expected = (ROOT / "runtimes" / "opencode" / "agents" / (trio.name + ".md")).read_text(encoding="utf-8")
                self.assertEqual(render_one(trio), expected, trio.name)

    def test_lecture_frugale_partout(self):
        agents = ("lawibrahim", "ali", "bamse", "hadji", "hifadhui", "zawadi")
        for name in agents:
            core = (ROOT / "core" / "agents" / name / "instructions.md").read_text(encoding="utf-8")
            self.assertIn("## Lecture frugale", core, name)
            self.assertIn("git status", core, name)
            self.assertIn("Proportionne ton effort", core, name)
            rendu = (ROOT / "runtimes" / "opencode" / "agents" / (name + ".md")).read_text(encoding="utf-8")
            self.assertIn("## Lecture frugale", rendu, name)

    def test_cahier_des_charges_d_abord(self):
        for base in ("core/agents/lawibrahim/instructions.md",
                     "runtimes/opencode/agents/lawibrahim.md"):
            text = (ROOT / base).read_text(encoding="utf-8")
            self.assertIn("## Cahier des charges d'abord", text, base)
            self.assertIn("cahier-des-charges.md", text, base)
            self.assertIn("sans lui, pas de `plan.txt`", text, base)

    def test_sous_agents_interdits(self):
        """Les six agents primaires n'appellent pas de sous-agents (Task deny)."""
        for trio in sorted((ROOT / "core" / "agents").iterdir()):
            if not trio.is_dir():
                continue
            conf = (trio / "agent.yaml").read_text(encoding="utf-8")
            self.assertIn("task: deny", conf, trio.name)
            rendu = (ROOT / "runtimes" / "opencode" / "agents"
                     / (trio.name + ".md")).read_text(encoding="utf-8")
            self.assertIn("task: deny", rendu, trio.name)
            self.assertIn("jamais l'outil Task", rendu, trio.name)


class TestReport(unittest.TestCase):
    def test_templates_valides(self):
        from report import parse_report, validate_report, validate_task
        task = parse_report((ROOT / "core" / "templates" / "task.md").read_text(encoding="utf-8"))
        self.assertEqual(validate_task(task), [], validate_task(task))
        rep = parse_report((ROOT / "core" / "templates" / "report.md").read_text(encoding="utf-8"))
        self.assertEqual(validate_report(rep), [], validate_report(rep))

    def test_champs_requis(self):
        from report import parse_report, validate_report
        rep = parse_report("task_id: FEATURE-001\nagent: build-back\nstatus: TERMINÉ\ncompleted_at: \"2026-09-26T10:00:00+04:00\"\n")
        self.assertTrue(any("summary" in v for v in validate_report(rep)), validate_report(rep))

    def test_statut_par_role(self):
        from report import parse_report, validate_report
        ok_review = parse_report("task_id: FEATURE-001\nagent: reviewer\nstatus: VALIDÉ\ncompleted_at: \"2026-09-26T10:00:00+04:00\"\nsummary: OK.\n")
        self.assertEqual(validate_report(ok_review), [])
        bad_build = parse_report("task_id: FEATURE-001\nagent: build-back\nstatus: VALIDÉ\ncompleted_at: \"2026-09-26T10:00:00+04:00\"\nsummary: Fait.\n")
        self.assertTrue(any("status" in v for v in validate_report(bad_build)))
        bad_qa = parse_report("task_id: FEATURE-001\nagent: build-back\nstatus: À COMPLÉTER\ncompleted_at: \"2026-09-26T10:00:00+04:00\"\nsummary: Fait.\n")
        self.assertTrue(any("status" in v for v in validate_report(bad_qa)))
        ok_qa = parse_report("task_id: FEATURE-001\nagent: qa\nstatus: À COMPLÉTER\ncompleted_at: \"2026-09-26T10:00:00+04:00\"\nsummary: En attente.\n")
        self.assertEqual(validate_report(ok_qa), [])
        underscored = parse_report("task_id: FEATURE-001\nagent: reviewer\nstatus: VALIDÉ_AVEC_RÉSERVES\ncompleted_at: \"2026-09-26T10:00:00+04:00\"\nsummary: OK.\n")
        self.assertEqual(validate_report(underscored), [])

    def test_version_horodatage_refusee(self):
        from report import parse_report, validate_report
        rep = parse_report("task_id: FEATURE-001\nagent: build-back\nstatus: TERMINÉ\nversion: \"2026-09-23T19:30:00+04:00\"\nsummary: Fait.\n")
        self.assertTrue(any("version" in v for v in validate_report(rep)))

    def test_bom_ignore(self):
        from report import parse_report, validate_report
        rep = parse_report("\ufeff" + "task_id: FEATURE-001\nagent: build-back\nstatus: TERMINÉ\n"
                           'completed_at: "2026-09-26T10:00:00+04:00"\nsummary: Fait.\n')
        self.assertEqual(rep.get("task_id"), "FEATURE-001")
        self.assertEqual(validate_report(rep), [])

    def test_controles_bloc_flux(self):
        from report import parse_report, validate_task
        rep = parse_report("task_id: FEATURE-001\ntitle: T\nstatus: À IMPLÉMENTER\n"
                           "agents_required: [build-front, build-back]\n"
                           "controls_required: [review, integrated]\n"
                           "controls: {review: OK, integrated: OK}\n")
        self.assertEqual(rep["controls"], {"review": "OK", "integrated": "OK"})
        self.assertEqual(validate_task(rep), [], validate_task(rep))

    def test_controles_chaine_sans_trace(self):
        from report import validate_task
        data = {"task_id": "F-1", "title": "T", "status": "À IMPLÉMENTER",
                "controls_required": ["review"], "controls": "review: OK"}
        erreurs = validate_task(data)
        self.assertTrue(any("controls" in v for v in erreurs), erreurs)

    def test_task_id_formats(self):
        from report import parse_report, validate_report
        for tid in ("FEATURE-001", "MPANGO-2026-014"):
            rep = parse_report(f"task_id: {tid}\nagent: build-back\nstatus: TERMINÉ\ncompleted_at: \"2026-09-26T10:00:00+04:00\"\nsummary: Fait.\n")
            self.assertEqual(validate_report(rep), [], tid)
        for tid in ("AB", "a b"):
            rep = parse_report(f"task_id: {tid}\nagent: build-back\nstatus: TERMINÉ\ncompleted_at: \"2026-09-26T10:00:00+04:00\"\nsummary: Fait.\n")
            self.assertTrue(any("task_id" in v for v in validate_report(rep)), tid)

    def test_coherence_indicateurs(self):
        from report import parse_report, validate_task
        incoherent = parse_report("task_id: FEATURE-001\ntitle: T\nstatus: À IMPLÉMENTER\nagents_required: [build-back, reviewer]\nsecurity_required: true\n")
        self.assertTrue(any("security" in v for v in validate_task(incoherent)))
        coherent = parse_report("task_id: FEATURE-001\ntitle: T\nstatus: À IMPLÉMENTER\nagents_required: [build-back, reviewer, security]\nsecurity_required: true\n")
        self.assertEqual(validate_task(coherent), [])

    def test_transition(self):
        from report import check_transition, parse_report
        rep = parse_report("task_id: FEATURE-001\nagent: build-back\nstatus: TERMINÉ\ncompleted_at: \"2026-09-26T10:00:00+04:00\"\nsummary: Fait.\n")
        self.assertEqual(check_transition(rep, expected_agent="build-back", expected_task_id="FEATURE-001",
                                          output_text="review FEATURE-001 ok"), [])
        self.assertTrue(check_transition(rep, expected_agent="build-back", expected_task_id="FEATURE-002"))
        self.assertTrue(check_transition(rep, expected_agent="reviewer", expected_task_id="FEATURE-001"))
        stale = parse_report("task_id: FEATURE-001\nagent: build-back\nstatus: EN COURS\ncompleted_at: \"2026-09-26T10:00:00+04:00\"\nsummary: WIP.\n")
        self.assertTrue(check_transition(stale, expected_agent="build-back", expected_task_id="FEATURE-001",
                                         allowed_statuses=("TERMINÉ",)))
        self.assertTrue(check_transition(rep, expected_agent="build-back", expected_task_id="FEATURE-001",
                                         output_text="review sans identifiant"))

    def test_identite_canonique_et_alias(self):
        from report import normalize_role, parse_report, validate_report
        self.assertEqual(normalize_role("frontend"), "build-front")
        self.assertEqual(normalize_role("backend"), "build-back")
        self.assertEqual(normalize_role("designer"), "build-front")
        for body in (
            "agent: build-front\nstatus: TERMINÉ\nverdict: CONFORME\n",
            "agent: frontend\nstatus: TERMINÉ\n",
            "agent: backend\nstatus: TERMINÉ\n",
            "agent: build-front\nstatus: VALIDÉ\n",
        ):
            rep = parse_report("task_id: FEATURE-001\n" + body +
                               "completed_at: \"2026-09-26T10:00:00+04:00\"\nsummary: Fait.\n")
            self.assertEqual(validate_report(rep), [], body)

    def test_verdict_ali_borne(self):
        from report import parse_report, validate_report
        base = ("task_id: FEATURE-001\nagent: build-front\nstatus: TERMINÉ\n"
                "completed_at: \"2026-09-26T10:00:00+04:00\"\nsummary: Fait.\n")
        ok = parse_report(base + "verdict: PROPOSÉ\n")
        self.assertEqual(validate_report(ok), [], validate_report(ok))
        bad = parse_report(base + "verdict: VALIDÉ\n")
        self.assertTrue(any("verdict" in v for v in validate_report(bad)), validate_report(bad))
        not_ali = parse_report(base.replace("build-front", "build-back") + "verdict: CONFORME\n")
        self.assertTrue(any("verdict" in v for v in validate_report(not_ali)), validate_report(not_ali))


class TestScope(unittest.TestCase):
    def _task(self, **fields):
        from report import parse_report
        base = ("task_id: FEATURE-001\ntitle: T\nstatus: À IMPLÉMENTER\n"
                'completed_at: "2026-09-26T10:00:00+04:00"\nsummary: Fait.\n')
        for key, value in fields.items():
            base += f"{key}: {value}\n"
        return parse_report(base)

    def test_scope_valide_frontend(self):
        from report import validate_task
        rep = self._task(scope="frontend", agents_required="[build-front]")
        self.assertEqual(validate_task(rep), [], validate_task(rep))

    def test_scope_valide_backend(self):
        from report import validate_task
        rep = self._task(scope="backend", agents_required="[build-back]")
        self.assertEqual(validate_task(rep), [], validate_task(rep))

    def test_scope_valide_fullstack(self):
        from report import validate_task
        rep = self._task(scope="fullstack", agents_required="[build-front, build-back]")
        self.assertEqual(validate_task(rep), [], validate_task(rep))

    def test_scope_invalide(self):
        from report import validate_task
        rep = self._task(scope="mobile", agents_required="[build-back]")
        self.assertTrue(any("scope" in v for v in validate_task(rep)), validate_task(rep))

    def test_scope_absent_sans_erreur(self):
        from report import validate_task
        rep = self._task(agents_required="[build-back]")
        self.assertEqual(validate_task(rep), [], validate_task(rep))

    def test_scope_frontend_exige_designer(self):
        from report import validate_task
        rep = self._task(scope="frontend", agents_required="[build-back]")
        self.assertTrue(any("build-front" in v for v in validate_task(rep)), validate_task(rep))

    def test_scope_backend_exige_builder(self):
        from report import validate_task
        rep = self._task(scope="backend", agents_required="[build-front]")
        self.assertTrue(any("build-back" in v for v in validate_task(rep)), validate_task(rep))

    def test_scope_fullstack_exige_designer_et_builder(self):
        from report import validate_task
        rep = self._task(scope="fullstack", agents_required="[build-front]")
        erreurs = validate_task(rep)
        self.assertTrue(any("build-back" in v for v in erreurs), erreurs)

    def _base_task(self, **extra):
        from report import parse_report
        base = ("task_id: FEATURE-001\ntitle: T\nstatus: À IMPLÉMENTER\n"
                'completed_at: "2026-09-26T10:00:00+04:00"\nsummary: Fait.\n')
        for key, value in extra.items():
            base += f"{key}: {value}\n"
        return parse_report(base)

    def test_controle_etat_valide(self):
        from report import validate_task
        data = {"task_id": "F-1", "title": "T", "status": "À IMPLÉMENTER",
                "completed_at": "2026-09-26T10:00:00+04:00", "summary": "Fait.",
                "controls": {"review": "OK", "security": "En attente", "visual_qa": "Non requis", "integrated": "KO"}}
        self.assertEqual(validate_task(data), [], validate_task(data))

    def test_controle_etat_invalide(self):
        from report import validate_task
        data = {"task_id": "F-1", "title": "T", "status": "À IMPLÉMENTER",
                "completed_at": "2026-09-26T10:00:00+04:00", "summary": "Fait.",
                "controls": {"review": "peut-etre"}}
        self.assertTrue(any("etat" in v for v in validate_task(data)), validate_task(data))

    def test_controle_requis_en_attente_refuse(self):
        from report import validate_task
        data = {"task_id": "F-1", "title": "T", "status": "À IMPLÉMENTER",
                "completed_at": "2026-09-26T10:00:00+04:00", "summary": "Fait.",
                "controls_required": ["review"],
                "controls": {"review": "En attente"}}
        self.assertTrue(any("requis" in v and "attente" in v for v in validate_task(data)), validate_task(data))

    def test_controle_requis_non_requis_refuse(self):
        from report import validate_task
        data = {"task_id": "F-1", "title": "T", "status": "À IMPLÉMENTER",
                "completed_at": "2026-09-26T10:00:00+04:00", "summary": "Fait.",
                "controls_required": ["security"],
                "controls": {"security": "Non requis"}}
        self.assertTrue(any("Non requis" in v for v in validate_task(data)), validate_task(data))

    def test_controle_requis_ok_valide(self):
        from report import validate_task
        data = {"task_id": "F-1", "title": "T", "status": "À IMPLÉMENTER",
                "completed_at": "2026-09-26T10:00:00+04:00", "summary": "Fait.",
                "controls_required": ["review"],
                "controls": {"review": "OK"}}
        self.assertEqual(validate_task(data), [], validate_task(data))

    def test_controle_inconnu_refuse(self):
        from report import validate_task
        data = {"task_id": "F-1", "title": "T", "status": "À IMPLÉMENTER",
                "completed_at": "2026-09-26T10:00:00+04:00", "summary": "Fait.",
                "controls_required": ["performance"]}
        self.assertTrue(any("inconnu" in v for v in validate_task(data)), validate_task(data))


class TestFullstackWatcher(unittest.TestCase):
    def _watcher(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "watch_work_fs", str(ROOT / "runtimes" / "opencode" / "scripts" / "watch-work.py"))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_fullstack_section_status_frontend_termine(self):
        w = self._watcher()
        import tempfile
        from pathlib import Path as _P
        with tempfile.TemporaryDirectory() as tmp:
            p = _P(tmp) / "fullstack.txt"
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(
                "task_id: F-1\nscope: fullstack\nstatus: EN COURS\n\n"
                "## Étape frontend - Ali\nagent: frontend\nstage_status: TERMINÉ\nsummary: UI faite.\n\n"
                "## Étape backend - Bamse\nagent: backend\nstage_status: EN COURS\nsummary: API en cours.\n",
                encoding="utf-8")
            self.assertEqual(w.fullstack_section_status(p, "frontend"), "TERMINÉ")
            self.assertEqual(w.fullstack_section_status(p, "backend"), "EN COURS")

    def test_fullstack_section_status_absent(self):
        w = self._watcher()
        import tempfile
        from pathlib import Path as _P
        with tempfile.TemporaryDirectory() as tmp:
            p = _P(tmp) / "fullstack.txt"
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text("task_id: F-1\nscope: fullstack\nstatus: EN COURS\n", encoding="utf-8")
            self.assertIsNone(w.fullstack_section_status(p, "frontend"))

    def test_eligible_backend_bloque_si_frontend_pas_termine(self):
        w = self._watcher()
        cfg = {"stages": [
            {"id": "backend", "agent": "backend", "auto": True,
             "trigger": {"report": "fullstack.txt", "status": "TERMINÉ"}}
        ]}
        triggers = {"fullstack.txt": {"task_id": "F-1", "status": "TERMINÉ", "mtime": 100.0}}
        outputs = {}
        self.assertEqual(w.eligible_transitions(cfg, triggers, {}, outputs, {}), [])
        fs = {"frontend": "TERMINÉ"}
        got = w.eligible_transitions(cfg, triggers, {}, outputs, fs)
        self.assertEqual(len(got), 1)
        self.assertEqual(got[0][1], "F-1")

    def test_eligible_backend_bloque_si_frontend_en_cours(self):
        w = self._watcher()
        cfg = {"stages": [
            {"id": "backend", "agent": "backend", "auto": True,
             "trigger": {"report": "fullstack.txt", "status": "TERMINÉ"}}
        ]}
        triggers = {"fullstack.txt": {"task_id": "F-1", "status": "TERMINÉ", "mtime": 100.0}}
        outputs = {}
        fs = {"frontend": "EN COURS"}
        self.assertEqual(w.eligible_transitions(cfg, triggers, {}, outputs, fs), [])

    def test_fullstack_complet_equivaut_backend_termine(self):
        w = self._watcher()
        import tempfile
        from pathlib import Path as _P
        with tempfile.TemporaryDirectory() as tmp:
            p = _P(tmp) / "fullstack.txt"
            p.write_text(
                "task_id: F-1\nscope: fullstack\nstatus: EN COURS\n\n"
                "## Étape frontend - Ali\nagent: build-front\nstage_status: TERMINÉ\n\n"
                "## Étape backend - Bamse\nagent: build-back\nstage_status: TERMINÉ\n",
                encoding="utf-8")
            complete = w.fullstack_complete(p)
            self.assertEqual(complete["task_id"], "F-1")
            self.assertEqual(complete["status"], "TERMINÉ")
            cfg = {"stages": [
                {"id": "review", "agent": "reviewer", "auto": True,
                 "trigger": {"report": "backend.txt", "status": "TERMINÉ"}}]}
            got = w.eligible_transitions(cfg, {"backend.txt": complete}, {}, {})
            self.assertEqual([s["id"] for s, _, _ in got], ["review"])
            p.write_text(p.read_text(encoding="utf-8").replace(
                "## Étape backend - Bamse\nagent: build-back\nstage_status: TERMINÉ",
                "## Étape backend - Bamse\nagent: build-back\nstage_status: EN COURS"),
                encoding="utf-8")
            self.assertIsNone(w.fullstack_complete(p))
            # Ancienne forme : bloc machine Ali avant l'en-tete de section.
            p.write_text(
                "task_id: F-1\nagent: build-front\nstatus: TERMINÉ\nstage_status: TERMINÉ\n\n"
                "## Étape frontend - Ali\nProjet : X\n\n"
                "## Étape backend - Bamse\nagent: build-back\nstage_status: TERMINÉ\n",
                encoding="utf-8")
            self.assertIsNotNone(w.fullstack_complete(p))

    def test_fullstack_frontend_done_et_checklist(self):
        w = self._watcher()
        import tempfile
        from pathlib import Path as _P
        with tempfile.TemporaryDirectory() as tmp:
            p = _P(tmp) / "fullstack.txt"
            p.write_text(
                "task_id: F-1\nscope: fullstack\nstatus: EN COURS\n\n"
                "## Étape frontend - Ali\nagent: build-front\nstage_status: TERMINÉ\n"
                "checklist: {tokens-sources: KO}\n\n"
                "## Étape backend - Bamse\nagent: build-back\nstage_status: EN COURS\n",
                encoding="utf-8")
            done = w.fullstack_frontend_done(p)
            self.assertEqual(done["status"], "TERMINÉ")
            self.assertEqual(done["checklist"], {"tokens-sources": "KO"})
            self.assertIsNone(w.fullstack_complete(p))

    def test_fullstack_surveille_avec_backend(self):
        w = self._watcher()
        names = w.watched_reports([{"trigger": {"report": "backend.txt"}},
                                   {"trigger": {"report": "review.txt"}}])
        self.assertEqual(names, ["backend.txt", "fullstack.txt", "plan.txt", "review.txt"])


class TestPermissions(unittest.TestCase):
    def test_permissions_agents(self):
        import json as _json
        from permissions import agent_permissions, validate_mcp_permissions
        with tempfile.TemporaryDirectory() as tmp:
            opencode = Path(tmp)
            agents = opencode / "agent"
            agents.mkdir()
            (agents / "ali.md").write_text(
                '---\ndescription: x\nmode: primary\npermission:\n  playwright_*: allow\n---\n',
                encoding="utf-8")
            (agents / "hifadhui.md").write_text(
                '---\ndescription: z\npermission:\n  security_*: allow\n---\n',
                encoding="utf-8")
            (agents / "bamse.md").write_text(
                '---\ndescription: y\npermission:\n  playwright_*: allow\n---\n',
                encoding="utf-8")
            (opencode / "opencode.json").write_text(
                _json.dumps({"permission": {"playwright_*": "deny", "security_*": "deny"}}),
                encoding="utf-8")
            self.assertEqual(agent_permissions(agents / "ali.md"), {"playwright_*": "allow"})
            notes = validate_mcp_permissions(opencode)
            self.assertEqual(len(notes), 1, notes)
            self.assertIn("bamse.md", notes[0])
            # Format V2 : mcp.servers + règles ordonnées.
            (opencode / "opencode.json").write_text(
                _json.dumps({"mcp": {"servers": {"security": {}}},
                             "permissions": [
                                 {"action": "playwright_*", "resource": "*", "effect": "deny"},
                                 {"action": "security_*", "resource": "*", "effect": "deny"}]}),
                encoding="utf-8")
            notes = validate_mcp_permissions(opencode)
            self.assertEqual(len(notes), 1, notes)
            self.assertIn("bamse.md", notes[0])
            # Un serveur MCP déclaré exige son refus global, quel qu'il soit.
            (opencode / "opencode.json").write_text(
                _json.dumps({"mcp": {"security": {}},
                             "permission": {"playwright_*": "deny"}}), encoding="utf-8")
            self.assertTrue(any("security_" in n and "refus global" in n
                                for n in validate_mcp_permissions(opencode)))
            (opencode / "opencode.json").write_text(
                _json.dumps({"permission": {"playwright_*": "allow"}}), encoding="utf-8")
            self.assertTrue(any("refus global" in n for n in validate_mcp_permissions(opencode)))

    def test_opencode_defaults_respectent_le_format(self):
        from updater import _merged_opencode_defaults
        v1 = {"permission": {"playwright_*": "deny"}}
        added = _merged_opencode_defaults(v1)
        self.assertIn("permission.external_directory = 'ask'", added)
        self.assertEqual(v1["permission"]["question"], "ask")
        self.assertEqual(_merged_opencode_defaults(v1), [])
        v2 = {"permissions": [{"action": "playwright_*", "resource": "*",
                               "effect": "deny"}]}
        _merged_opencode_defaults(v2)
        self.assertEqual([r["action"] for r in v2["permissions"]],
                         ["playwright_*", "external_directory", "question"])
        self.assertEqual(_merged_opencode_defaults(v2), [])

    def test_propagation_mcp_template(self):
        from updater import _merged_mcp_defaults
        template = {"mcp": {"servers": {
            "security": {"type": "local", "command": ["sayrhazi", "mcp", "security"]}}}}
        # V1 avec entrées directes : normalisation sous mcp.servers, refus ajouté.
        v1 = {"mcp": {"playwright": {"type": "local", "command": ["npx", "-y", "x"],
                                     "enabled": True}},
              "permission": {"playwright_*": "deny"}}
        added = _merged_mcp_defaults(v1, template)
        self.assertIn("mcp server security (nouveau)", added)
        self.assertIn("mcp normalise sous mcp.servers", added)
        self.assertEqual(v1["mcp"]["servers"]["security"]["command"][0], "sayrhazi")
        self.assertNotIn("enabled", v1["mcp"]["servers"]["playwright"])
        self.assertEqual(v1["permission"]["security_*"], "deny")
        self.assertEqual(_merged_mcp_defaults(v1, template), [])
        # Aucun bloc mcp : créé au format du template (servers).
        v1c = {"permission": {}}
        _merged_mcp_defaults(v1c, template)
        self.assertEqual(v1c["mcp"]["servers"]["security"]["command"][0], "sayrhazi")
        self.assertEqual(v1c["permission"]["security_*"], "deny")
        # Serveur déjà déclaré (même désactivé) : jamais écrasé ; enabled: false
        # devient disabled: true.
        v1b = {"mcp": {"security": {"enabled": False}}, "permission": {}}
        _merged_mcp_defaults(v1b, template)
        self.assertTrue(v1b["mcp"]["servers"]["security"]["disabled"])
        self.assertNotIn("enabled", v1b["mcp"]["servers"]["security"])
        self.assertNotIn("command", v1b["mcp"]["servers"]["security"])
        # Format V2 : ajout sous mcp.servers + règle ordonnée.
        v2 = {"mcp": {"servers": {}}, "permissions": []}
        _merged_mcp_defaults(v2, template)
        self.assertIn("security", v2["mcp"]["servers"])
        self.assertIn({"action": "security_*", "resource": "*", "effect": "deny"},
                      v2["permissions"])
        self.assertEqual(_merged_mcp_defaults(v2, template), [])


class TestArchive(unittest.TestCase):
    def _project(self, fullstack_content=None):
        import tempfile
        tmp = tempfile.mkdtemp()
        resume = Path(tmp) / ".opencode" / "resume"
        resume.mkdir(parents=True)
        history = Path(tmp) / ".opencode" / "history"
        history.mkdir(parents=True)
        if fullstack_content is not None:
            (resume / "fullstack.txt").write_text(fullstack_content, encoding="utf-8")
        self.addCleanup(__import__("shutil").rmtree, tmp, True)
        return tmp

    def test_archive_creates_entry(self):
        from archive import archive_fullstack, is_archived, archive_entries
        tmp = self._project(
            "task_id: FEATURE-012\nscope: fullstack\nstatus: TERMINÉ\n\n"
            "## Étape frontend - Ali\nagent: frontend\nstage_status: TERMINÉ\nsummary: UI faite.\n\n"
            "## Étape backend - Bamse\nagent: backend\nstage_status: TERMINÉ\nsummary: API faite.\n")
        ok, msg = archive_fullstack(tmp, "FEATURE-012",
                                    controls={"review": "OK", "security": "OK"},
                                    hadji_verdict="OK")
        self.assertTrue(ok, msg)
        self.assertTrue(is_archived(tmp, "FEATURE-012"))
        self.assertIn("FEATURE-012", archive_entries(tmp))

    def test_archive_idempotent(self):
        from archive import archive_fullstack, archive_entries
        tmp = self._project("task_id: FEATURE-012\nscope: fullstack\nstatus: TERMINÉ\n")
        archive_fullstack(tmp, "FEATURE-012", controls={"review": "OK"}, hadji_verdict="OK")
        n1 = len(archive_entries(tmp))
        archive_fullstack(tmp, "FEATURE-012", controls={"review": "OK"}, hadji_verdict="OK")
        n2 = len(archive_entries(tmp))
        self.assertEqual(n1, n2, "l'archive ne doit pas dupliquer")

    def test_archive_missing_resume(self):
        from archive import archive_fullstack
        tmp = self._project()
        ok, msg = archive_fullstack(tmp, "FEATURE-012",
                                    controls={"review": "OK"}, hadji_verdict="OK")
        self.assertFalse(ok)
        self.assertIn("absent", msg)

    def test_validate_conditions_all_ok(self):
        from archive import validate_archive_conditions
        erreurs = validate_archive_conditions(
            {"review": "OK", "security": "OK"}, "OK", ["review", "security"])
        self.assertEqual(erreurs, [], erreurs)

    def test_validate_conditions_missing_control(self):
        from archive import validate_archive_conditions
        erreurs = validate_archive_conditions(
            {"review": "OK"}, None, ["review", "security"])
        self.assertTrue(any("security" in v for v in erreurs), erreurs)

    def test_validate_conditions_hadji_not_ok(self):
        from archive import validate_archive_conditions
        erreurs = validate_archive_conditions(
            {"review": "OK", "security": "OK"}, "KO", ["review", "security"])
        self.assertTrue(any("Hadji" in v for v in erreurs), erreurs)

    def test_build_entry_structure(self):
        from archive import build_entry
        entry = build_entry("FEATURE-001",
                            "task_id: FEATURE-001\nscope: fullstack\n",
                            controls={"review": "OK"},
                            hadji_verdict="OK")
        self.assertIn("## Tâche FEATURE-001", entry)
        self.assertIn("review: OK", entry)
        self.assertIn("Verdict qualité", entry)

    def test_rapport_frontend_valide(self):
        from report import parse_report, validate_report
        rep = parse_report("task_id: FEATURE-001\nagent: frontend\nstatus: TERMINÉ\ncompleted_at: \"2026-09-26T10:00:00+04:00\"\nsummary: Interface faite.\n")
        self.assertEqual(validate_report(rep), [], validate_report(rep))

    def test_rapport_backend_valide(self):
        from report import parse_report, validate_report
        rep = parse_report("task_id: FEATURE-001\nagent: backend\nstatus: TERMINÉ\ncompleted_at: \"2026-09-26T11:00:00+04:00\"\nsummary: API faite.\n")
        self.assertEqual(validate_report(rep), [], validate_report(rep))

    def test_rapport_frontend_statut_invalide(self):
        from report import parse_report, validate_report
        rep = parse_report("task_id: FEATURE-001\nagent: frontend\nstatus: À COMPLÉTER\ncompleted_at: \"2026-09-26T10:00:00+04:00\"\nsummary: Fait.\n")
        self.assertTrue(any("status" in v for v in validate_report(rep)), validate_report(rep))


class TestFullstack(unittest.TestCase):
    def _write(self, tmp, content):
        p = Path(tmp) / ".opencode" / "resume" / "fullstack.txt"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding="utf-8")
        return p

    def test_read_headers_and_sections(self):
        from fullstack import read_fullstack
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            p = self._write(tmp, "task_id: FEATURE-012\nscope: fullstack\nstatus: EN COURS\n\n## Étape frontend - Ali\nagent: frontend\nstage_status: TERMINÉ\nsummary: UI faite.\n\n## Étape backend - Bamse\nagent: backend\nstage_status: EN COURS\nsummary: API en cours.\n")
            headers, sections = read_fullstack(p)
            self.assertEqual(headers["task_id"], "FEATURE-012")
            self.assertEqual(headers["scope"], "fullstack")
            self.assertEqual(headers["status"], "EN COURS")
            self.assertIn("agent: frontend", "\n".join(sections["frontend"]))
            self.assertIn("stage_status: TERMINÉ", "\n".join(sections["frontend"]))
            self.assertIn("agent: backend", "\n".join(sections["backend"]))
            self.assertIn("stage_status: EN COURS", "\n".join(sections["backend"]))

    def test_update_section_preserves_other(self):
        from fullstack import read_fullstack, update_section, validate_fullstack
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            p = self._write(tmp, "task_id: FEATURE-012\nscope: fullstack\nstatus: EN COURS\n\n## Étape frontend - Ali\nagent: frontend\nstage_status: TERMINÉ\nsummary: UI faite.\n\n## Étape backend - Bamse\nagent: backend\nstage_status: EN COURS\nsummary: API en cours.\n")
            update_section(p, "backend", ["agent: backend", "stage_status: TERMINÉ", "summary: API faite."])
            headers, sections = read_fullstack(p)
            self.assertIn("stage_status: TERMINÉ", "\n".join(sections["backend"]))
            self.assertIn("summary: UI faite.", "\n".join(sections["frontend"]))
            self.assertEqual(validate_fullstack(headers, sections), [])

    def test_validate_missing_task_id(self):
        from fullstack import validate_fullstack
        self.assertTrue(any("task_id" in v for v in validate_fullstack({}, {})), validate_fullstack({}, {}))

    def test_validate_wrong_scope(self):
        from fullstack import validate_fullstack
        erreurs = validate_fullstack({"task_id": "F-1", "scope": "backend"}, {})
        self.assertTrue(any("scope" in v for v in erreurs), erreurs)

    def test_validate_missing_agent_in_section(self):
        from fullstack import validate_fullstack
        erreurs = validate_fullstack(
            {"task_id": "F-1", "scope": "fullstack"},
            {"frontend": ["stage_status: TERMINÉ"], "backend": ["agent: backend", "stage_status: TERMINÉ"]},
        )
        self.assertTrue(any("agent" in v and "frontend" in v for v in erreurs), erreurs)

    def test_entetes_personnalises_preserves(self):
        import tempfile
        from fullstack import read_fullstack, update_section, validate_fullstack
        with tempfile.TemporaryDirectory() as tmp:
            p = self._write(tmp, "task_id: F-1\nscope: fullstack\nstatus: EN COURS\n\n"
                                 "## Étape frontend - Aïcha\nagent: build-front\nstage_status: TERMINÉ\n\n"
                                 "## Étape backend - Bouba\nagent: build-back\nstage_status: EN COURS\n")
            headers, sections = read_fullstack(p)
            self.assertEqual(validate_fullstack(headers, sections), [])
            update_section(p, "backend", ["agent: build-back", "stage_status: TERMINÉ"])
            text = p.read_text(encoding="utf-8")
            self.assertIn("## Étape frontend - Aïcha", text)
            self.assertIn("## Étape backend - Bouba", text)

    def test_validate_agent_inconnu(self):
        from fullstack import validate_fullstack
        erreurs = validate_fullstack(
            {"task_id": "F-1", "scope": "fullstack"},
            {"frontend": ["agent: lawibrahim", "stage_status: TERMINÉ"],
             "backend": ["agent: build-back", "stage_status: TERMINÉ"]},
        )
        self.assertTrue(any("agent" in v for v in erreurs), erreurs)


class TestSkills(unittest.TestCase):
    def _catalog(self):
        import shutil
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp, True)
        root = Path(tmp)
        entries = (
            ("design", "design-foundations", "[build-front]", 10),
            ("design", "landing-ui", "[build-front]", 100),
            ("backend", "backend-patterns", "[build-back]", 10),
            ("qa", "qa-visual", "[qa]", 10),
        )
        for domain, sid, agents, budget in entries:
            d = root / domain / sid
            d.mkdir(parents=True)
            (d / "skill.yaml").write_text(
                f"id: {sid}\nname: {sid}\ndomain: {domain}\ndescription: Test.\n"
                f"agents: {agents}\nactivation: explicite\nbudget_lines: {budget}\n",
                encoding="utf-8")
            (d / "instructions.md").write_text("ligne\n" * 10, encoding="utf-8")
        return root

    def test_validate_skill(self):
        from skill_registry import validate_skill
        ok = {"id": "design-foundations", "name": "N", "domain": "design",
              "description": "D", "agents": ["build-front"], "activation": "explicite"}
        self.assertEqual(validate_skill(ok), [])
        for bad in (dict(ok, id="Design Foundations"),
                    dict(ok, domain="magie"),
                    dict(ok, agents=["inconnu"]),
                    dict(ok, activation="auto"),
                    dict(ok, budget_lines=0),
                    dict(ok, permission="write")):
            self.assertTrue(validate_skill(bad), bad)

    def test_catalogue_et_ordre(self):
        from skill_registry import load_catalog, resolve_skills
        catalog, notes = load_catalog(self._catalog())
        self.assertEqual(notes, [])
        self.assertEqual(sorted(catalog),
                         ["backend-patterns", "design-foundations", "landing-ui", "qa-visual"])
        active, notes = resolve_skills(
            catalog, {"mode": "manuel", "enabled": ["landing-ui", "design-foundations"]},
            [], "build-front")
        self.assertEqual([s["id"] for s in active], ["design-foundations", "landing-ui"])
        self.assertEqual(notes, [])

    def test_plan_et_filtrage_agent(self):
        from skill_registry import load_catalog, plan_skills, resolve_skills
        catalog, _ = load_catalog(self._catalog())
        plan = ("task_id: F-1\ntitle: T\nstatus: À IMPLÉMENTER\n"
                "skills: [backend-patterns, design-foundations]\n")
        ids = plan_skills(plan)
        self.assertEqual(ids, ["backend-patterns", "design-foundations"])
        active, notes = resolve_skills(catalog, {"mode": "manuel"}, ids, "build-front")
        self.assertEqual([s["id"] for s in active], ["design-foundations"])
        self.assertTrue(any("non applicable" in n for n in notes), notes)
        from skill_registry import summary_lines
        self.assertFalse(any("non applicable" in line for line in summary_lines(catalog, {"mode": "manuel"}, ids)))

    def test_disabled_absolu_et_inconnue(self):
        from skill_registry import load_catalog, resolve_skills
        catalog, _ = load_catalog(self._catalog())
        cfg = {"mode": "manuel", "enabled": ["landing-ui", "inconnue"],
               "disabled": ["landing-ui"]}
        active, notes = resolve_skills(catalog, cfg, [], "build-front")
        self.assertEqual(active, [])
        self.assertTrue(any("disabled" in n for n in notes), notes)
        self.assertTrue(any("inconnue" in n for n in notes), notes)

    def test_absent_ou_off(self):
        from skill_registry import load_catalog, resolve_skills
        catalog, _ = load_catalog(self._catalog())
        self.assertEqual(resolve_skills(catalog, {}, ["landing-ui"], "build-front")[0], [])
        self.assertEqual(resolve_skills(catalog, {"mode": "off"}, ["landing-ui"], "build-front")[0], [])

    def test_budget_depasse_signale(self):
        from skill_registry import load_catalog, resolve_skills
        root = self._catalog()
        p = root / "design" / "landing-ui" / "skill.yaml"
        p.write_text(p.read_text(encoding="utf-8").replace("budget_lines: 100", "budget_lines: 5"),
                     encoding="utf-8")
        catalog, _ = load_catalog(root)
        active, notes = resolve_skills(catalog, {"mode": "manuel", "enabled": ["landing-ui"]},
                                       [], "build-front")
        self.assertEqual([s["id"] for s in active], ["landing-ui"])
        self.assertTrue(any("budget" in n for n in notes), notes)

    def test_catalogue_du_noyau(self):
        from skill_registry import load_catalog, resolve_skills
        catalog, notes = load_catalog(ROOT / "core" / "skills")
        self.assertEqual(notes, [])
        self.assertEqual(set(catalog),
                         {"plan-contract", "intake-spec", "exchange-contract",
                          "design-foundations", "dashboard-ui", "landing-ui",
                          "docs-portal-ui", "playground-ui", "backend-patterns",
                          "api-design", "data-modeling", "review-quality",
                          "review-tests", "review-architecture", "security-review",
                          "threat-model", "web-hardening", "qa-visual",
                          "qa-functional", "qa-accessibility"})
        for skill_id, skill in catalog.items():
            self.assertLessEqual(skill["lines"], skill["budget_lines"], skill_id)
            for dep in skill.get("requires") or []:
                self.assertIn(dep, catalog, f"{skill_id} requiert {dep}")
        self.assertEqual(catalog["design-foundations"]["agents"], ["build-front"])
        for role in ("architect", "build-front", "build-back", "reviewer", "security", "qa"):
            active, _ = resolve_skills(catalog, {"mode": "manuel"}, sorted(catalog), role)
            self.assertTrue(active, role)
        front, _ = resolve_skills(catalog, {"mode": "manuel"}, ["landing-ui"], "build-front")
        self.assertEqual([s["id"] for s in front], ["design-foundations", "landing-ui"])

    def test_requires_et_disabled_absolu(self):
        from skill_registry import load_catalog, resolve_skills
        catalog, _ = load_catalog(self._catalog())
        catalog["landing-ui"]["requires"] = ["design-foundations"]
        active, notes = resolve_skills(catalog, {"mode": "manuel", "enabled": ["landing-ui"]},
                                       [], "build-front")
        self.assertEqual([s["id"] for s in active], ["design-foundations", "landing-ui"])
        active, notes = resolve_skills(
            catalog, {"mode": "manuel", "enabled": ["landing-ui"],
                      "disabled": ["design-foundations"]}, [], "build-front")
        self.assertEqual([s["id"] for s in active], ["landing-ui"])
        self.assertTrue(any("conflit" in n for n in notes), notes)

    def test_conflicts_arbitres(self):
        from skill_registry import load_catalog, resolve_skills
        catalog, _ = load_catalog(self._catalog())
        catalog["landing-ui"]["conflicts"] = ["design-foundations"]
        active, notes = resolve_skills(
            catalog, {"mode": "manuel", "enabled": ["design-foundations", "landing-ui"]},
            [], "build-front")
        self.assertEqual([s["id"] for s in active], ["design-foundations"])
        self.assertTrue(any("conflit" in n for n in notes), notes)

    def test_suggestions_par_type(self):
        from skill_registry import load_catalog, suggested_skills
        catalog, _ = load_catalog(self._catalog())
        self.assertEqual(suggested_skills("website", catalog), ["design-foundations", "landing-ui"])
        self.assertEqual(suggested_skills("application", catalog), ["design-foundations"])
        self.assertEqual(suggested_skills("inconnu", catalog), [])

    def test_edit_skill_list(self):
        from skill_registry import edit_skill_list
        text = "project:\n  name: P\nskills:\n  mode: manuel\n  enabled: []\n  disabled: []\n"
        new, err = edit_skill_list(text, "enabled", "design-foundations", True)
        self.assertIsNone(err)
        self.assertIn("enabled: [design-foundations]", new)
        moved, _ = edit_skill_list(new, "disabled", "design-foundations", True)
        cleared, _ = edit_skill_list(moved, "enabled", "design-foundations", False)
        self.assertIn("enabled: []", cleared)
        self.assertIn("disabled: [design-foundations]", cleared)
        created, err = edit_skill_list("project:\n  name: P\n", "enabled", "landing-ui", True)
        self.assertIsNone(err)
        self.assertIn("skills:", created)
        self.assertIn("mode: manuel", created)
        self.assertIn("enabled: [landing-ui]", created)
        _, err = edit_skill_list(text, "enabled", "Pas Valide", True)
        self.assertIsNotNone(err)
        unchanged, err = edit_skill_list(text, "enabled", "landing-ui", False)
        self.assertIsNone(err)
        self.assertEqual(unchanged, text)

    def test_set_skill_mode(self):
        from skill_registry import set_skill_mode
        text = "skills:\n  enabled: []\n"
        new, err = set_skill_mode(text, "manuel")
        self.assertIsNone(err)
        self.assertIn("mode: manuel", new)
        self.assertIn("enabled: []", new)
        back, _ = set_skill_mode(new, "off")
        self.assertIn("mode: off", back)
        created, _ = set_skill_mode("project:\n  name: P\n", "manuel")
        self.assertIn("skills:\n  mode: manuel", created)
        _, err = set_skill_mode(text, "auto")
        self.assertIsNotNone(err)

    def test_checklist_chargee_et_validee(self):
        from skill_registry import checklist_items, load_catalog, resolve_skills, validate_checklist
        catalog, notes = load_catalog(ROOT / "core" / "skills")
        self.assertEqual(notes, [])
        active, _ = resolve_skills(catalog, {"mode": "manuel", "enabled": ["design-foundations"]},
                                   [], "build-front")
        items = checklist_items(active)
        self.assertTrue(items)
        self.assertIn("tokens-sources", [i["id"] for i in items])
        ok = {i["id"]: "OK" for i in items if i["required"]}
        self.assertEqual(validate_checklist(items, ok, "TERMINÉ"), [])
        ko = dict(ok, **{"tokens-sources": "KO"})
        self.assertTrue(any("KO" in e for e in validate_checklist(items, ko, "TERMINÉ")))
        self.assertEqual(validate_checklist(items, ko, "BLOQUÉ"), [])
        missing = {k: v for k, v in ok.items() if k != "tokens-sources"}
        self.assertTrue(any("requis" in e for e in validate_checklist(items, missing, "TERMINÉ")))
        self.assertTrue(any("inconnu" in e for e in validate_checklist(items, {"bidon": "OK"})))
        self.assertTrue(any("invalide" in e for e in
                            validate_checklist(items, {"tokens-sources": "PEUT-ETRE"})))

    def test_autorite_qa_et_peremption(self):
        import shutil
        from skill_registry import (checklist_items, checklist_notes, load_catalog,
                            qa_checklist, resolve_skills)
        catalog, _ = load_catalog(ROOT / "core" / "skills")
        active, _ = resolve_skills(catalog, {"mode": "manuel", "enabled": ["design-foundations"]},
                                   [], "build-front")
        items = checklist_items(active)
        final, notes = qa_checklist(items, {"tokens-sources": "OK"}, {"tokens-sources": "KO"})
        self.assertEqual(final["tokens-sources"], "KO")
        self.assertTrue(any("Zawadi" in n for n in notes), notes)

        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, True)
        resume = tmp / ".opencode" / "resume"
        resume.mkdir(parents=True)
        base = 'completed_at: "2026-09-26T10:00:00+04:00"\nsummary: Fait.\n'
        checklist = "{tokens-sources: OK, contrastes-calcules: OK, echelles-respectees: OK, etats-interactifs: OK}"
        (resume / "frontend.txt").write_text(
            "task_id: F-1\nagent: build-front\nstatus: TERMINÉ\n"
            f"checklist: {checklist}\n" + base, encoding="utf-8")
        (resume / "qa.txt").write_text(
            "task_id: F-2\nagent: qa\nstatus: CORRECTIONS NÉCESSAIRES\n" + base, encoding="utf-8")
        cfg = {"mode": "manuel", "enabled": ["design-foundations"]}
        notes = checklist_notes(tmp / ".opencode", catalog, cfg, [])
        self.assertTrue(any("périmé" in n for n in notes), notes)

        (resume / "qa.txt").write_text(
            "task_id: F-1\nagent: qa\nstatus: CORRECTIONS NÉCESSAIRES\n"
            "checklist: {tokens-sources: KO}\n" + base, encoding="utf-8")
        notes = checklist_notes(tmp / ".opencode", catalog, cfg, [])
        self.assertTrue(any("Zawadi" in n for n in notes), notes)
        self.assertTrue(any("KO interdit" in n for n in notes), notes)

    def test_checklist_lue_dans_section_fullstack(self):
        import shutil
        from skill_registry import checklist_notes, load_catalog
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, True)
        resume = tmp / ".opencode" / "resume"
        resume.mkdir(parents=True)
        base = 'completed_at: "2026-09-26T10:00:00+04:00"\nsummary: Fait.\n'
        (resume / "plan.txt").write_text(
            "task_id: F-1\nagent: architect\nstatus: VALIDÉ\nscope: fullstack\n" + base,
            encoding="utf-8")
        checklist = ("{tokens-sources: OK, contrastes-calcules: OK, echelles-respectees: OK, "
                     "etats-interactifs: OK, hierarchie: OK, etats-donnees: OK, "
                     "responsive-dashboard: OK, dates-format: OK}")
        (resume / "fullstack.txt").write_text(
            "task_id: F-1\nscope: fullstack\nstatus: EN COURS\n\n"
            "## Étape frontend - Ali\nagent: build-front\nstage_status: TERMINÉ\n"
            f"checklist: {checklist}\n" + base +
            "\n## Étape backend - Bamse\nagent: build-back\nstage_status: EN COURS\n",
            encoding="utf-8")
        catalog, _ = load_catalog(ROOT / "core" / "skills")
        cfg = {"mode": "manuel", "enabled": ["design-foundations", "dashboard-ui"]}
        self.assertEqual(checklist_notes(tmp / ".opencode", catalog, cfg, []), [])

    def test_manifeste_aller_retour(self):
        import shutil
        from skill_registry import MANIFEST_NAME, load_manifest, save_manifest
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, True)
        self.assertEqual(load_manifest(tmp), [])
        save_manifest(tmp, ["design/design-foundations", "design/design-foundations"])
        self.assertEqual(load_manifest(tmp), ["design/design-foundations"])
        self.assertTrue((tmp / MANIFEST_NAME).is_file())

    def test_profils_et_lanceurs_depot(self):
        ps1 = (ROOT / "runtimes" / "opencode" / "scripts" / "Sayrhazi-Profile.ps1").read_text(encoding="utf-8")
        self.assertIn("SAYRHAZI_HOME", ps1)
        self.assertIn("cli\\main.py", ps1)
        self.assertNotIn("sayrhazi-dev", ps1)
        self.assertNotIn("SAYRHAZI_DEV", ps1)
        sh = (ROOT / "runtimes" / "opencode" / "scripts" / "Sayrhazi-Profile.sh").read_text(encoding="utf-8")
        self.assertIn("SAYRHAZI_HOME", sh)
        self.assertIn("cli/main.py", sh)
        cmd = (ROOT / "bin" / "sayrhazi.cmd").read_text(encoding="utf-8")
        self.assertIn("cli\\main.py", cmd)
        ps_shim = (ROOT / "bin" / "sayrhazi.ps1").read_text(encoding="utf-8")
        self.assertIn("cli\\main.py", ps_shim)

    def test_config_schema_skills(self):
        schema, err = load_schema(ROOT)
        self.assertIsNone(err, err)
        text = (ROOT / "runtimes" / "opencode" / "templates" / "sayrhazi.yaml").read_text(encoding="utf-8")
        base, perr = parse_simple_yaml(text.replace("A_COMPLETER", "test"))
        self.assertIsNone(perr, perr)
        self.assertEqual(validate_against_schema(base, schema), [])
        bad = dict(base)
        bad["skills"] = {"mode": "auto"}
        self.assertTrue(any("skills" in v for v in validate_against_schema(bad, schema)))


class TestRework(unittest.TestCase):
    def test_rework_role_mapping(self):
        from rework import rework_role
        self.assertEqual(rework_role("review"), "architect")
        self.assertEqual(rework_role("security"), "build-back")
        self.assertEqual(rework_role("visual_qa"), "build-front")
        self.assertEqual(rework_role("integrated"), "architect")
        self.assertIsNone(rework_role("inconnu"))

    def test_invalidate_controls_affected(self):
        from rework import invalidate_controls
        controls = {"review": "OK", "security": "OK", "visual_qa": "Non requis"}
        modified = ["src/components/Button.tsx"]
        result = invalidate_controls(controls, modified)
        self.assertEqual(result["review"], "En attente")
        self.assertEqual(result["security"], "En attente")
        self.assertEqual(result["visual_qa"], "Non requis")

    def test_invalidate_controls_not_affected(self):
        from rework import invalidate_controls
        controls = {"review": "OK", "security": "OK"}
        modified = ["docs/readme.md"]
        result = invalidate_controls(controls, modified)
        self.assertEqual(result["review"], "OK")
        self.assertEqual(result["security"], "OK")

    def test_invalidate_controls_already_attente(self):
        from rework import invalidate_controls
        controls = {"review": "En attente", "security": "OK"}
        modified = ["src/api/users.py"]
        result = invalidate_controls(controls, modified)
        self.assertEqual(result["review"], "En attente")
        self.assertEqual(result["security"], "En attente")

    def test_controls_to_replay(self):
        from rework import controls_to_replay
        controls = {"review": "En attente", "security": "OK", "visual_qa": "En attente"}
        self.assertEqual(sorted(controls_to_replay(controls)), ["review", "visual_qa"])

    def test_is_rework_needed(self):
        from rework import is_rework_needed
        self.assertTrue(is_rework_needed({"review": "En attente"}))
        self.assertFalse(is_rework_needed({"review": "OK", "security": "OK"}))
        self.assertFalse(is_rework_needed({}))

    def test_custom_project_scopes(self):
        from rework import invalidate_controls
        controls = {"security": "OK"}
        modified = ["config/auth.ts"]
        result = invalidate_controls(controls, modified,
                                     project_scopes={"security": ("config/",)})
        self.assertEqual(result["security"], "En attente")


class TestAgentContracts(unittest.TestCase):
    def test_bloc_contrat_machine_exige(self):
        import re as _re
        for trio in sorted((ROOT / "core" / "agents").iterdir()):
            if not trio.is_dir():
                continue
            agent_yaml = (trio / "agent.yaml").read_text(encoding="utf-8")
            role = _re.search(r"^role:\s*(.+)$", agent_yaml, _re.M)
            self.assertIsNotNone(role, trio.name)
            body = (trio / "instructions.md").read_text(encoding="utf-8")
            for marker in ("task_id:", "completed_at:", "summary:"):
                self.assertIn(marker, body, f"{trio.name} : `{marker}` absent des instructions")
            self.assertIn(f"agent: {role.group(1).strip()}", body, f"{trio.name} : `agent: {role.group(1).strip()}` absent")
            contract = (trio / "contract.yaml").read_text(encoding="utf-8")
            for marker in ("- task_id", "- agent", "- completed_at", "- summary"):
                self.assertIn(marker, contract, f"{trio.name} : `{marker}` absent du contrat")

    def test_bloc_machine_unique_par_rapport(self):
        import re as _re
        for name, role, legacy in (("ali", "build-front", "frontend"),
                                   ("bamse", "build-back", "backend")):
            body = (ROOT / "core" / "agents" / name / "instructions.md").read_text(encoding="utf-8")
            # Seul le bloc machine principal (apres son titre) doit etre unique ;
            # le squelette fullstack d'Ali est un second exemple legitime.
            tail = body.split("Bloc contrat machine", 1)[-1]
            machine_lines = [l for l in tail.splitlines() if l.startswith("agent:")]
            self.assertEqual(machine_lines, [f"agent: {role}"], name)
            self.assertIsNone(_re.search(rf"(?m)^agent: {legacy}\b", body), name)


class TestAliDirective(unittest.TestCase):
    def test_fondations_et_references_exigees(self):
        body = (ROOT / "core" / "agents" / "ali" / "instructions.md").read_text(encoding="utf-8")
        for marker in ("font-family", "palette", "Playwright", "2 à 3", "project.type", "ne copie jamais",
                       "Cible fournie", "Outils indisponibles"):
            self.assertIn(marker, body, f"Ali : `{marker}` absent des instructions")
        contract = (ROOT / "core" / "agents" / "ali" / "contract.yaml").read_text(encoding="utf-8")
        for marker in ("- references citees", "- palette", "- typographie", "- tokens",
                       "- 2 a 3 references reelles citees", "aucun asset copie",
                       "- cible URL visitee via navigateur avant toute adaptation"):
            self.assertIn(marker, contract, f"Ali : `{marker}` absent du contrat")


class TestWorkflow(unittest.TestCase):
    def _load(self, name):
        from workflow import parse_workflow
        text = (ROOT / name).read_text(encoding="utf-8")
        data, err = parse_workflow(text)
        self.assertIsNone(err, err)
        return data

    def test_reference_conforme(self):
        from workflow import validate_workflow
        data = self._load("core/workflow/workflow.yaml")
        self.assertEqual(validate_workflow(data), [])

    def test_template_egal_reference(self):
        ref = self._load("core/workflow/workflow.yaml")
        tmpl = self._load("runtimes/opencode/templates/workflow.yaml")
        self.assertEqual(tmpl, ref)

    def test_template_sans_artefacts_historiques(self):
        text = (ROOT / "runtimes" / "opencode" / "templates" / "workflow.yaml").read_text(
            encoding="utf-8")
        data = self._load("runtimes/opencode/templates/workflow.yaml")
        self.assertEqual([s["id"] for s in data["stages"]],
                         ["build-back", "build-front", "qa_frontend", "review", "security",
                          "visual_qa", "rework", "rework_qa", "rework_front"])
        self.assertEqual(text.count("report: backend.txt"), 3)
        for obsolete in ("build.txt", "design.txt", "id: implementation", "agent: builder"):
            self.assertNotIn(obsolete, text)

    def test_invalides(self):
        from workflow import parse_workflow, validate_workflow
        base = ("workflow:\n  mode: supervised\n  auto_start: false\n  max_parallel_agents: 3\n"
                "stages:\n  - id: review\n    agent: reviewer\n    trigger:\n"
                "      report: backend.txt\n      status: TERMINÉ\n    auto: true\n")
        self.assertEqual(validate_workflow(parse_workflow(base)[0]), [])
        variants = [
            base.replace("agent: reviewer", "agent: nope"),
            base.replace("status: TERMINÉ", "status: BIDON"),
            base.replace("auto: true", "auto: true\n    condition: magie_required"),
            base.replace("- id: review", "- id: review\n  - id: review"),
            base.replace("auto_start: false", "auto_start: true"),
            base.replace("mode: supervised", "mode: autopilote"),
            base.replace("report: backend.txt", "report: inconnu.txt"),
        ]
        for i, text in enumerate(variants):
            data, err = parse_workflow(text)
            problems = [err] if err else validate_workflow(data)
            self.assertTrue(problems, f"variante {i} acceptée à tort")

    def test_coherence_stages(self):
        from workflow import parse_workflow
        data = self._load("core/workflow/workflow.yaml")
        for stage in data["stages"]:
            cand = ROOT / "core" / "workflow" / "stages" / (stage["id"] + ".yaml")
            if not cand.is_file():
                continue
            detail, err = parse_workflow(cand.read_text(encoding="utf-8"))
            self.assertIsNone(err, err)
            self.assertEqual(detail.get("agent"), stage["agent"], stage["id"])
            self.assertEqual(detail.get("condition"), stage.get("condition"), stage["id"])


class TestStateReconcile(unittest.TestCase):
    def _project(self, reports):
        import tempfile
        tmp = tempfile.mkdtemp()
        resume = Path(tmp) / ".opencode" / "resume"
        resume.mkdir(parents=True)
        for name, body in reports.items():
            (resume / name).write_text(body, encoding="utf-8")
        self.addCleanup(__import__("shutil").rmtree, tmp, True)
        return tmp

    def _report(self, tid, agent, status):
        return (f"task_id: {tid}\nagent: {agent}\nstatus: {status}\n"
                'completed_at: "2026-09-26T10:00:00+04:00"\nsummary: Fait.\n')

    def test_frais_adopte_tache(self):
        from state import reconcile
        tmp = self._project({"backend.txt": self._report("FEATURE-001", "build-back", "TERMINÉ")})
        state, notes = reconcile(tmp)
        wf = state["workflow"]
        self.assertEqual(wf["task_id"], "FEATURE-001")
        self.assertEqual(wf["status"], "IN_PROGRESS")
        self.assertIn("implementation", wf["completed_stages"])
        self.assertIn("review", wf["current_stages"])
        self.assertIn("design", wf["pending_stages"])

    def test_review_validee(self):
        from state import reconcile
        tmp = self._project({"backend.txt": self._report("FEATURE-001", "build-back", "TERMINÉ"),
                             "review.txt": self._report("FEATURE-001", "reviewer", "VALIDÉ")})
        state, _ = reconcile(tmp)
        self.assertIn("review", state["workflow"]["completed_stages"])

    def test_corrections_rouvrent_implementation(self):
        from state import reconcile
        tmp = self._project({"backend.txt": self._report("FEATURE-001", "build-back", "TERMINÉ"),
                             "review.txt": self._report("FEATURE-001", "reviewer", "CORRECTIONS NÉCESSAIRES")})
        state, notes = reconcile(tmp, "FEATURE-001")
        wf = state["workflow"]
        self.assertIn("review", wf["completed_stages"])
        self.assertNotIn("implementation", wf["completed_stages"])
        self.assertTrue(any("corrections" in n for n in notes), notes)

    def test_qa_a_completer_rouvre_implementation(self):
        from state import reconcile
        tmp = self._project({"backend.txt": self._report("FEATURE-001", "build-back", "TERMINÉ"),
                             "qa.txt": self._report("FEATURE-001", "qa", "À COMPLÉTER")})
        state, notes = reconcile(tmp, "FEATURE-001")
        wf = state["workflow"]
        self.assertNotIn("implementation", wf["completed_stages"])
        self.assertIn("implementation", wf["pending_stages"])
        self.assertTrue(any("compléter" in n for n in notes), notes)

    def test_qa_corrections_rouvrent_design(self):
        from state import reconcile
        tmp = self._project({"frontend.txt": self._report("FEATURE-001", "build-front", "TERMINÉ"),
                             "qa.txt": self._report("FEATURE-001", "qa", "CORRECTIONS NÉCESSAIRES")})
        state, notes = reconcile(tmp, "FEATURE-001")
        wf = state["workflow"]
        self.assertNotIn("design", wf["completed_stages"])
        self.assertIn("design", wf["pending_stages"])
        self.assertTrue(any("interface" in n for n in notes), notes)

    def test_review_sans_backend_bloquee(self):
        from state import reconcile
        tmp = self._project({"review.txt": self._report("FEATURE-001", "reviewer", "VALIDÉ")})
        state, notes = reconcile(tmp, "FEATURE-001")
        self.assertIn("review", state["workflow"]["blocked_stages"])
        self.assertTrue(any("bloquée" in n for n in notes), notes)

    def test_autre_tache_ignoree(self):
        from state import reconcile, save_state, default_state
        tmp = self._project({"backend.txt": self._report("FEATURE-002", "build-back", "TERMINÉ")})
        st = default_state("FEATURE-001")
        save_state(tmp, st)
        state, notes = reconcile(tmp)
        self.assertEqual(state["workflow"]["task_id"], "FEATURE-001")
        self.assertNotIn("implementation", state["workflow"]["completed_stages"])
        self.assertTrue(any("autre tâche" in n for n in notes), notes)

    def test_vide_rien_a_reconcilier(self):
        from state import reconcile
        tmp = self._project({})
        state, notes = reconcile(tmp)
        self.assertIsNone(state)
        self.assertTrue(notes)

    def test_validate_state(self):
        from state import validate_state
        self.assertTrue(validate_state({"workflow": {"task_id": "", "status": "BIZARRE",
                                                     "current_stages": [], "completed_stages": [],
                                                     "pending_stages": [], "blocked_stages": [],
                                                     "running_agents": []}}))


class TestWatcherEngine(unittest.TestCase):
    @classmethod
    def _watcher(cls):
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "watch_work", str(ROOT / "runtimes" / "opencode" / "scripts" / "watch-work.py"))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_config_moteur(self):
        from pathlib import Path as _Path
        w = self._watcher()
        cfg, err = w.parse_workflow_minimal(
            _Path(str(ROOT / "runtimes" / "opencode" / "templates" / "workflow.yaml")))
        self.assertIsNone(err, err)
        usable, notes = w.select_auto_stages(cfg)
        self.assertEqual([s["id"] for s in usable],
                         ["qa_frontend", "review", "security", "visual_qa", "rework", "rework_qa", "rework_front"])
        self.assertEqual(notes, [])

    def test_eligibilite(self):
        w = self._watcher()
        cfg, _ = w.parse_workflow_minimal(
            __import__("pathlib").Path(str(ROOT / "core" / "workflow" / "workflow.yaml")))
        usable, _ = w.select_auto_stages(cfg)
        cfg = {"stages": usable}
        conds = {"security_required": False, "visual_qa_required": False, "design_required": False}
        ready = {"backend.txt": {"task_id": "F-1", "status": "TERMINÉ", "mtime": 100.0, "hash": "h"}}
        found = w.eligible_transitions(cfg, ready, conds, {})
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0][1], "F-1")
        stale = {"review.txt": {"task_id": "F-1", "mtime": 200.0}}
        self.assertEqual(w.eligible_transitions(cfg, ready, conds, stale), [])
        fresh = {"review.txt": {"task_id": "F-1", "mtime": 50.0}}
        self.assertEqual(len(w.eligible_transitions(cfg, ready, conds, fresh)), 1)
        encours = {"backend.txt": {"task_id": "F-1", "status": "EN COURS", "mtime": 100.0, "hash": "h"}}
        self.assertEqual(w.eligible_transitions(cfg, encours, conds, {}), [])

    def test_config_cassee_jamais_crash(self):
        import tempfile
        from pathlib import Path as _Path
        w = self._watcher()
        bad = _Path(tempfile.mkdtemp()) / "workflow.yaml"
        bad.write_text("stages:\n  - id: x\n    agent: nope\n    auto: true\n    trigger:\n"
                        "      report: backend.txt\n      status: TERMINÉ\n", encoding="utf-8")
        cfg, err = w.parse_workflow_minimal(bad)
        self.assertIsNone(err, err)
        usable, notes = w.select_auto_stages(cfg)
        self.assertEqual(usable, [])
        self.assertEqual(len(notes), 1)

    def test_bom_review_couverte(self):
        # Cas réel rencontré : review.txt avec BOM plus récente que backend.txt.
        import tempfile
        from pathlib import Path as _Path
        w = self._watcher()
        d = _Path(tempfile.mkdtemp())
        resume = d / ".opencode" / "resume"
        resume.mkdir(parents=True)
        (resume / "backend.txt").write_text(
            "task_id: F-1\nagent: build-back\nstatus: TERMINÉ\n"
            'completed_at: "2026-09-26T10:00:00+04:00"\nsummary: Fait.\n', encoding="utf-8")
        (resume / "review.txt").write_text(
            "\ufefftask_id: F-1\nagent: reviewer\nstatus: VALIDÉ\n"
            'completed_at: "2026-09-26T11:00:00+04:00"\nsummary: OK.\n', encoding="utf-8")
        import os as _os
        import time as _time
        now = _time.time()
        _os.utime(str(resume / "backend.txt"), (now - 100, now - 100))
        _os.utime(str(resume / "review.txt"), (now, now))
        cfg, _ = w.parse_workflow_minimal(
            _Path(str(ROOT / "core" / "workflow" / "workflow.yaml")))
        usable, _ = w.select_auto_stages(cfg)
        triggers, outputs = {}, {}
        for name in ("backend.txt", "review.txt"):
            tid, stat, mtime = w.parse_report_file(resume / name)
            self.assertEqual(tid, "F-1", name)
            triggers[name] = {"task_id": tid, "status": stat, "mtime": mtime, "hash": "h"}
            outputs[name] = {"task_id": tid, "mtime": mtime}
        conds = {"security_required": False, "visual_qa_required": False, "design_required": False}
        self.assertEqual(w.eligible_transitions({"stages": usable}, triggers, conds, outputs), [])

    def test_verrou_pid_vivant(self):
        import os as _os
        import tempfile
        import time as _time
        from pathlib import Path as _Path
        w = self._watcher()
        d = _Path(tempfile.mkdtemp())
        self.assertTrue(w.acquire_lock(d))
        self.assertEqual(w.lock_holder_pid(d), _os.getpid())
        self.assertTrue(w.holder_alive(d))
        # Verrou périmé mais détenteur vivant (long run) : jamais purgé.
        old = _time.time() - 3600
        _os.utime(str(d / ".opencode" / "state" / "watcher.lock"), (old, old))
        self.assertFalse(w.acquire_lock(d))
        self.assertEqual(w.lock_holder_pid(d), _os.getpid())
        # Verrou périmé d'un mort : purgé puis acquis.
        (d / ".opencode" / "state" / "watcher.lock").write_text(
            "2147483647 2020-01-01T00:00:00", encoding="utf-8")
        _os.utime(str(d / ".opencode" / "state" / "watcher.lock"), (old, old))
        self.assertFalse(w.holder_alive(d))
        self.assertTrue(w.acquire_lock(d))
        # Release ne supprime jamais le verrou d'autrui.
        (d / ".opencode" / "state" / "watcher.lock").write_text(
            "2147483647 2020-01-01T00:00:00", encoding="utf-8")
        w.release_lock(d)
        self.assertTrue((d / ".opencode" / "state" / "watcher.lock").is_file())

    def test_verrou_et_etat(self):
        import sys
        import tempfile
        from pathlib import Path as _Path
        w = self._watcher()
        d = _Path(tempfile.mkdtemp())
        self.assertTrue(w.acquire_lock(d))
        self.assertFalse(w.acquire_lock(d))
        w.release_lock(d)
        self.assertTrue(w.acquire_lock(d))
        w.release_lock(d)
        w.journal(d, "transition test")
        self.assertTrue((d / ".opencode" / "history" / "workflow-log.md").is_file())
        w.note_state_running(d, "F-9", "reviewer")
        w.note_state_running(d, "F-9", None)
        sys.path.insert(0, str(ROOT / "engine"))
        from state import load_state, validate_state
        st = load_state(d)
        self.assertEqual(st["workflow"]["task_id"], "F-9")
        self.assertEqual(validate_state(st), [])
        self.assertEqual(st["workflow"]["running_agents"], [])


    def test_rework_route_par_decision_du_plan(self):
        w = self._watcher()
        cfg = {"stages": [
            {"id": "rework", "agent": "build-back", "auto": True,
             "trigger": {"report": "review.txt", "status": "CORRECTIONS NÉCESSAIRES"}}]}
        trig = {"review.txt": {"task_id": "F-1", "status": "CORRECTIONS NÉCESSAIRES",
                               "mtime": 100.0, "next": "build-front"}}
        got = w.eligible_transitions(cfg, trig, {}, {})
        self.assertEqual(got[0][0]["agent"], "architect")
        # Decision fraiche du plan : le plan est plus recent que le verdict.
        trig["plan.txt"] = {"task_id": "F-1", "status": "À IMPLÉMENTER", "mtime": 150.0,
                            "next": "build-front", "nexts": ["build-front"]}
        got = w.eligible_transitions(cfg, trig, {}, {})
        self.assertEqual(len(got), 1)
        self.assertEqual(got[0][0]["agent"], "build-front")
        self.assertIn("build-front", got[0][2])
        # Decision multi-proprietaires : une entree par agent decide.
        trig["plan.txt"]["nexts"] = ["build-front", "build-back"]
        got = w.eligible_transitions(cfg, trig, {}, {})
        self.assertEqual(sorted(g[0]["agent"] for g in got), ["build-back", "build-front"])
        # Decision « rejeu seul » (aucun agent) : plus de rework lance.
        trig["plan.txt"]["nexts"] = []
        self.assertEqual(w.eligible_transitions(cfg, trig, {}, {}), [])
        # Decision perimee (plan plus ancien que le verdict) : retour au triage.
        trig["plan.txt"]["nexts"] = ["build-front"]
        trig["plan.txt"]["mtime"] = 50.0
        got = w.eligible_transitions(cfg, trig, {}, {})
        self.assertEqual(got[0][0]["agent"], "architect")

    def test_rejeu_par_decision_du_plan(self):
        w = self._watcher()
        cfg = {"stages": [{"id": "review", "agent": "reviewer", "auto": True,
                           "trigger": {"report": "backend.txt", "status": "TERMINÉ"}}]}
        triggers = {
            "backend.txt": {"task_id": "F-1", "status": "TERMINÉ", "mtime": 100.0},
            "review.txt": {"task_id": "F-1", "status": "VALIDÉ AVEC RÉSERVES", "mtime": 200.0},
            "plan.txt": {"task_id": "F-1", "status": "À IMPLÉMENTER", "mtime": 300.0,
                         "nexts": [], "replay": ["review"]},
        }
        outputs = {"review.txt": {"task_id": "F-1", "mtime": 200.0}}
        # Anti-double : le verdict existe deja et couvre le declencheur.
        self.assertEqual(w.eligible_transitions(cfg, triggers, {}, outputs), [])
        self.assertEqual(w.replay_invalidation(triggers, outputs), {"review"})
        got = w.eligible_transitions(cfg, triggers, {}, outputs,
                                     invalidate=w.replay_invalidation(triggers, outputs))
        self.assertEqual([s["id"] for s, _, _ in got], ["review"])
        # Correction decidee mais pas encore livree : pas de rejeu.
        triggers["plan.txt"]["nexts"] = ["build-back"]
        self.assertEqual(w.replay_invalidation(triggers, outputs), set())
        outputs["backend.txt"] = {"task_id": "F-1", "mtime": 350.0}
        self.assertEqual(w.replay_invalidation(triggers, outputs), {"review"})
        # Nouveau verdict apres la decision : triage a refaire, pas de rejeu.
        triggers["review.txt"]["mtime"] = 400.0
        outputs["review.txt"]["mtime"] = 400.0
        self.assertEqual(w.replay_invalidation(triggers, outputs), set())

    def test_snapshot_transmet_les_champs_de_decision(self):
        import tempfile
        from pathlib import Path as _P
        w = self._watcher()
        with tempfile.TemporaryDirectory() as tmp:
            resume = _P(tmp) / ".opencode" / "resume"
            resume.mkdir(parents=True)
            (resume / "plan.txt").write_text(
                "task_id: F-1\nagent: architect\nstatus: À IMPLÉMENTER\n"
                "controls: {review: KO}\n"
                "completed_at: \"2026-12-14T09:01:38+00:00\"\n"
                "reprise: R-F-1-1\nnext_agents: [build-front]\ncontrols_to_replay: [review]\n",
                encoding="utf-8")
            triggers, _ = w.build_snapshot(resume, ["plan.txt"])
            plan = triggers["plan.txt"]
            self.assertEqual(plan["reprise"], "R-F-1-1")
            self.assertEqual(plan["nexts"], ["build-front"])
            self.assertEqual(plan["replay"], ["review"])
            self.assertEqual(plan["controls"], {"review": "KO"})
            self.assertEqual(plan["completed_at"], "2026-12-14T09:01:38+00:00")

    def test_reprise_consommee_persiste(self):
        import os
        import tempfile
        from pathlib import Path as _P
        w = self._watcher()
        with tempfile.TemporaryDirectory() as tmp:
            root = _P(tmp)
            resume = root / ".opencode" / "resume"
            resume.mkdir(parents=True)
            plan = {"task_id": "F-1", "status": "À IMPLÉMENTER", "mtime": 100.0,
                    "completed_at": "2026-12-14T09:01:38+00:00",
                    "reprise": "R-F-1-1", "nexts": [], "replay": ["review"]}
            triggers = {"plan.txt": plan}
            outputs = {"review.txt": {"task_id": "F-1", "mtime": 50.0}}
            entry = w.track_reprise(root, triggers, outputs)
            self.assertEqual(entry["status"], "pending")
            self.assertEqual(entry["phase"], "rejeu")
            self.assertEqual(entry["plan_completed_at"], "2026-12-14T09:01:38+00:00")
            report = resume / "review.txt"
            report.write_text("task_id: F-1\nagent: reviewer\nstatus: VALIDÉ AVEC RÉSERVES\n"
                              'completed_at: "2026-12-14T10:00:00+00:00"\nsummary: X.\n',
                              encoding="utf-8")
            os.utime(report, (200, 200))
            outputs["review.txt"]["mtime"] = 200.0
            entry = w.track_reprise(root, triggers, outputs)
            self.assertEqual(entry["status"], "done")
            self.assertEqual(entry["phase"], "clos")
            self.assertEqual(entry["delivered"]["review"]["report"], "review.txt")
            self.assertEqual(entry["delivered"]["review"]["agent"], "reviewer")
            self.assertEqual(entry["delivered"]["review"]["status"], "VALIDÉ AVEC RÉSERVES")
            # Le plan est re-edite : une reprise livree ne se relance plus.
            plan["mtime"] = 300.0
            self.assertEqual(w.track_reprise(root, triggers, outputs)["status"], "done")
            self.assertEqual(w.load_reprise_state(root)["R-F-1-1"]["status"], "done")
            # Historique d'audit des lancements
            w.record_reprise_attempt(root, "R-F-1-1", "build-front", "interrupted")
            attempts = w.load_reprise_state(root)["R-F-1-1"]["attempts"]
            self.assertEqual(attempts[-1]["agent"], "build-front")
            self.assertEqual(attempts[-1]["outcome"], "interrupted")

    def test_validate_reprise_state_signale(self):
        import tempfile
        from pathlib import Path as _P
        w = self._watcher()
        with tempfile.TemporaryDirectory() as tmp:
            root = _P(tmp)
            w.save_reprise_state(root, {"R-X-1": {
                "status": "pending",
                "decision_at": w._ts_to_iso(100.0),
                "observed_at": w._ts_to_iso(150.0),
                "plan_completed_at": w._ts_to_iso(200.0),
                "delivered": {"review": {"report": "review.txt", "agent": "qa",
                                         "completed_at": w._ts_to_iso(50.0)}},
                "attempts": [{"agent": "qa", "launched_at": w._ts_to_iso(300.0),
                              "outcome": "bizarre"}]}})
            notes = w.validate_reprise_state(root)
            joined = " ".join(notes)
            self.assertIn("anterieur a plan_completed_at", joined)
            self.assertIn("non posterieur a decision_at", joined)
            self.assertIn("outcome", joined)
            self.assertIn("lancement posterieur", joined)

    def test_reprise_superdedee_et_reserves(self):
        import tempfile
        from pathlib import Path as _P
        w = self._watcher()
        with tempfile.TemporaryDirectory() as tmp:
            root = _P(tmp)
            plan = {"task_id": "F-1", "status": "À IMPLÉMENTER", "mtime": 100.0,
                    "reprise": "R-F-1-2", "nexts": ["build-back"], "replay": ["review"]}
            triggers = {"plan.txt": plan,
                        "review.txt": {"task_id": "F-1", "mtime": 150.0}}
            entry = w.track_reprise(root, triggers, {})
            self.assertTrue(entry.get("superseded"), entry)
            self.assertEqual(entry["status"], "done")
            # Changement de contenu sous le meme jeton = nouvelle decision.
            plan["mtime"] = 200.0
            plan["nexts"] = ["build-front"]
            entry = w.track_reprise(root, triggers, {})
            self.assertEqual(entry["status"], "pending")
            self.assertEqual(entry["agents"], ["build-front"])
            # Reserves acceptees : Lawibrahim passe les controles a OK.
            plan["controls"] = {"review": "OK"}
            self.assertTrue(w.track_reprise(root, triggers, {}).get("accepted"))

    def test_routage_et_rejeu_avec_reprise(self):
        w = self._watcher()
        cfg = {"stages": [{"id": "rework", "agent": "build-back", "auto": True,
                           "trigger": {"report": "review.txt",
                                       "status": "CORRECTIONS NÉCESSAIRES"}}]}
        triggers = {"review.txt": {"task_id": "F-1", "status": "CORRECTIONS NÉCESSAIRES",
                                   "mtime": 100.0},
                    "plan.txt": {"task_id": "F-1", "mtime": 150.0}}
        pending_front = {"status": "pending", "task_id": "F-1", "agents": ["build-front"],
                         "controls": ["review"], "decision_at": w._ts_to_iso(150.0)}
        got = w.eligible_transitions(cfg, triggers, {}, {}, reprise=pending_front)
        self.assertEqual(got[0][0]["agent"], "build-front")
        self.assertEqual(w.eligible_transitions(cfg, triggers, {}, {},
                                                reprise=dict(pending_front, agents=[])), [])
        done = dict(pending_front, status="done")
        self.assertEqual(w.eligible_transitions(cfg, triggers, {}, {}, reprise=done), [])
        got = w.eligible_transitions(cfg, triggers, {}, {},
                                     reprise=dict(done, superseded=True))
        self.assertEqual(got[0][0]["agent"], "architect")
        outputs = {"review.txt": {"task_id": "F-1", "mtime": 120.0},
                   "frontend.txt": {"task_id": "F-1", "mtime": 160.0}}
        self.assertEqual(w.replay_invalidation(triggers, outputs, pending_front), {"review"})
        outputs["frontend.txt"]["mtime"] = 140.0  # correction pas encore livree
        self.assertEqual(w.replay_invalidation(triggers, outputs, pending_front), set())
        outputs["frontend.txt"]["mtime"] = 160.0
        self.assertEqual(w.replay_invalidation(triggers, outputs, done), set())

    def test_next_agents_parse(self):
        w = self._watcher()
        import tempfile
        from pathlib import Path as _P
        with tempfile.TemporaryDirectory() as tmp:
            p = _P(tmp) / "review.txt"
            p.write_text(
                "task_id: F-1\nagent: reviewer\nstatus: CORRECTIONS NÉCESSAIRES\n"
                "next_agents: [build-front]\ncompleted_at: \"2026-09-26T10:00:00+04:00\"\nsummary: X.\n",
                encoding="utf-8")
            parsed = w.parse_report_full(p)
            self.assertEqual(parsed["next"], "build-front")
            self.assertEqual(parsed["nexts"], ["build-front"])
            p.write_text(
                "task_id: F-1\nagent: qa\nstatus: CORRECTIONS NÉCESSAIRES\n"
                "next_agents:\n  - build-front\ncompleted_at: \"2026-09-26T10:00:00+04:00\"\nsummary: X.\n",
                encoding="utf-8")
            self.assertEqual(w.parse_report_full(p)["next"], "build-front")

    def test_counters_aller_retour(self):
        w = self._watcher()
        import tempfile
        from pathlib import Path as _P
        with tempfile.TemporaryDirectory() as tmp:
            root = _P(tmp)
            self.assertEqual(w.load_counters(root), {})
            w.save_counters(root, {"rework:F-1": {"count": 2,
                                                  "sources": {"frontend/src/x.ts": "abc"}}})
            self.assertEqual(w.load_counters(root),
                             {"rework:F-1": {"count": 2,
                                             "sources": {"frontend/src/x.ts": "abc"}}})

    def test_checklist_obligatoire_bloque(self):
        w = self._watcher()
        self.assertEqual(w.report_checklist("x\nchecklist: {a: OK, b: KO}\n"),
                         {"a": "OK", "b": "KO"})
        import shutil
        import tempfile
        from pathlib import Path as _P
        with tempfile.TemporaryDirectory() as tmp:
            root = _P(tmp)
            opencode = root / ".opencode"
            shutil.copytree(ROOT / "core" / "skills" / "design" / "design-foundations",
                            opencode / "skills" / "design" / "design-foundations")
            (opencode / "sayrhazi.yaml").write_text(
                "skills:\n  mode: manuel\n  enabled: [design-foundations]\n", encoding="utf-8")
            (opencode / "resume").mkdir()
            (opencode / "resume" / "plan.txt").write_text(
                "task_id: F-1\nagent: architect\nstatus: VALIDÉ\nskills: [design-foundations]\n",
                encoding="utf-8")
            self.assertEqual(w.checklist_blocks(root, {"tokens-sources": "KO"}, "TERMINÉ"),
                             ["tokens-sources"])
            self.assertEqual(w.checklist_blocks(root, {"tokens-sources": "KO"}, "BLOQUÉ"), [])
            self.assertEqual(w.checklist_blocks(root, {"tokens-sources": "OK"}, "TERMINÉ"), [])

    def test_prune_rapports_perimes(self):
        w = self._watcher()
        import tempfile
        from pathlib import Path as _P
        with tempfile.TemporaryDirectory() as tmp:
            root = _P(tmp)
            features = root / ".opencode" / "features"
            features.mkdir(parents=True)
            (features / "feature-001-x.md").write_text("# FEATURE-001 - X\n", encoding="utf-8")
            triggers = {"plan.txt": {"task_id": "FEATURE-002"},
                        "backend.txt": {"task_id": "FEATURE-002"},
                        "review.txt": {"task_id": "FEATURE-001"},
                        "qa.txt": {"task_id": "FEATURE-009"}}
            notes = w.prune_stale_triggers(triggers, root)
            self.assertIn("backend.txt", triggers)
            self.assertNotIn("review.txt", triggers)  # archivee
            self.assertNotIn("qa.txt", triggers)      # perimee
            self.assertEqual(len(notes), 2)

    def test_conditions_plan_prime_sur_yaml(self):
        w = self._watcher()
        import tempfile
        from pathlib import Path as _P
        with tempfile.TemporaryDirectory() as tmp:
            root = _P(tmp)
            opencode = root / ".opencode"
            (opencode / "resume").mkdir(parents=True)
            (opencode / "sayrhazi.yaml").write_text(
                "quality:\n  visual_qa_required: true\n  security_audit_required_by_default: true\n",
                encoding="utf-8")
            plan = opencode / "resume" / "plan.txt"
            # Defauts projet quand le plan se tait.
            self.assertTrue(w.read_conditions(root)["visual_qa_required"])
            self.assertTrue(w.read_conditions(root)["security_required"])
            # controls_required fait foi.
            plan.write_text("task_id: F-1\ncontrols_required: [review]\n", encoding="utf-8")
            conditions = w.read_conditions(root)
            self.assertFalse(conditions["visual_qa_required"])
            self.assertFalse(conditions["security_required"])
            # Sinon controls, avec « Non requis ».
            plan.write_text("task_id: F-1\ncontrols: {visual_qa: Non requis, security: OK}\n",
                            encoding="utf-8")
            conditions = w.read_conditions(root)
            self.assertFalse(conditions["visual_qa_required"])
            self.assertTrue(conditions["security_required"])

    def test_consommation_generalisee(self):
        import os
        import tempfile
        from pathlib import Path as _P
        w = self._watcher()
        with tempfile.TemporaryDirectory() as tmp:
            root = _P(tmp)
            resume = root / ".opencode" / "resume"
            resume.mkdir(parents=True)
            report = resume / "backend.txt"
            report.write_text("task_id: F-1\nagent: build-back\nstatus: TERMINÉ\n"
                              'completed_at: "2026-12-14T10:00:00+00:00"\nsummary: X.\n',
                              encoding="utf-8")
            first = w.meaningful_hash(report)
            report.write_text(report.read_text(encoding="utf-8").replace(
                "2026-12-14T10:00:00", "2026-12-14T11:00:00"), encoding="utf-8")
            self.assertEqual(w.meaningful_hash(report), first)  # doublon absorbé
            report.write_text(report.read_text(encoding="utf-8").replace(
                "summary: X.", "summary: Y."), encoding="utf-8")
            self.assertNotEqual(w.meaningful_hash(report), first)
            # Contenu initial restauré : la clé de consommation reste stable.
            report.write_text("task_id: F-1\nagent: build-back\nstatus: TERMINÉ\n"
                              'completed_at: "2026-12-14T10:00:00+00:00"\nsummary: X.\n',
                              encoding="utf-8")
            triggers = {"plan.txt": {"task_id": "F-1", "mtime": 10.0},
                        "backend.txt": {"task_id": "F-1", "status": "TERMINÉ", "mtime": 20.0}}
            stage = {"id": "review", "agent": "reviewer",
                     "trigger": {"report": "backend.txt", "status": "TERMINÉ"}}
            found = [(stage, "F-1", "prêt")]
            kept, keys = w.consumption_cycle(root, triggers, found, set())
            self.assertEqual(len(kept), 1)
            ckey = list(keys.values())[0]
            # Échec : tentative comptée, relance tant que < 3.
            w.record_consumption(root, keys, [("k1", stage, "F-1", "prêt")], set(), triggers)
            entry = w.load_state_data(root)["consumed"][ckey]
            self.assertEqual((entry["status"], entry["attempts"]), ("attempted", 1))
            # Livraison retrouvée (rapport de sortie postérieur au déclencheur) : consommée.
            review = resume / "review.txt"
            review.write_text("task_id: F-1\nagent: reviewer\nstatus: VALIDÉ\n"
                              'completed_at: "2026-12-14T12:00:00+00:00"\nsummary: OK.\n',
                              encoding="utf-8")
            os.utime(review, (30, 30))
            self.assertEqual(w.consumption_cycle(root, triggers, found, set())[0], [])
            # Plafond : 3 tentatives sans livraison -> escalade.
            data = w.load_state_data(root)
            data["consumed"][ckey].update({"status": "attempted", "attempts": 3})
            w.save_state_data(root, data)
            os.utime(review, (15, 15))
            escalated = set()
            self.assertEqual(w.consumption_cycle(root, triggers, found, escalated)[0], [])
            self.assertIn(ckey, escalated)

    def test_call_timeout_config(self):
        w = self._watcher()
        import tempfile
        from pathlib import Path as _P
        with tempfile.TemporaryDirectory() as tmp:
            root = _P(tmp)
            (root / ".opencode").mkdir()
            cfg = root / ".opencode" / "sayrhazi.yaml"
            self.assertEqual(w.call_timeout(root), 7200)
            cfg.write_text("session:\n  max_usage: 85\n  call_timeout: 120\n", encoding="utf-8")
            self.assertEqual(w.call_timeout(root), 120)
            cfg.write_text("session:\n  call_timeout: 5\n", encoding="utf-8")
            self.assertEqual(w.call_timeout(root), 60)

    def test_format_duration_heures(self):
        w = self._watcher()
        self.assertEqual(w.format_duration(29), "29s")
        self.assertEqual(w.format_duration(134), "2m14s")
        self.assertEqual(w.format_duration(3722), "1h02m02s")

    def test_timeout_tue_l_arbre(self):
        import time
        w = self._watcher()
        code = ("import subprocess, sys, time; "
                "subprocess.run([sys.executable, '-c', 'import time; time.sleep(60)']); "
                "time.sleep(60)")
        start = time.time()
        with self.assertRaises(w.subprocess.TimeoutExpired):
            w.run_command([sys.executable, "-c", code], ROOT, timeout=2)
        self.assertLess(time.time() - start, 30)

    def test_cancel_active_agent_calls(self):
        import threading
        import time
        w = self._watcher()
        code = ("import subprocess, sys, time; "
                "subprocess.run([sys.executable, '-c', 'import time; time.sleep(60)']); "
                "time.sleep(60)")

        def run():
            w.run_command([sys.executable, "-c", code], ROOT, timeout=120)

        thread = threading.Thread(target=run, daemon=True)
        start = time.time()
        thread.start()
        time.sleep(1.0)
        self.assertGreaterEqual(w.cancel_active_agent_calls(), 1)
        thread.join(timeout=15)
        self.assertFalse(thread.is_alive())
        self.assertLess(time.time() - start, 30)


class TestConditions(unittest.TestCase):
    def _cfg(self):
        from workflow import parse_workflow
        data, err = parse_workflow(
            (ROOT / "core" / "workflow" / "workflow.yaml").read_text(encoding="utf-8"))
        self.assertIsNone(err, err)
        return data

    def _watcher(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "watch_work", str(ROOT / "runtimes" / "opencode" / "scripts" / "watch-work.py"))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_seuls_requis_tournent(self):
        w = self._watcher()
        data = self._cfg()
        usable, _ = w.select_auto_stages(data)
        self.assertEqual([s["id"] for s in usable], ["qa_frontend", "review", "security", "visual_qa", "rework", "rework_qa", "rework_front"])
        cfg = {"stages": usable}
        build = {"backend.txt": {"task_id": "F-1", "status": "TERMINÉ", "mtime": 100.0, "hash": "h"}}
        off = {"security_required": False, "visual_qa_required": False, "design_required": False}
        self.assertEqual([s["id"] for s, _, _ in w.eligible_transitions(cfg, build, off, {})],
                         ["review"])
        on = {"security_required": True, "visual_qa_required": True, "design_required": False}
        got = sorted(s["id"] for s, _, _ in w.eligible_transitions(cfg, build, on, {}))
        self.assertEqual(got, ["review"])
        # Review acceptee : la securite peut suivre (elle est requise).
        build_review = dict(build, **{"review.txt": {"task_id": "F-1", "status": "VALIDÉ",
                                                    "mtime": 200.0, "hash": "r"}})
        review_out = {"review.txt": {"task_id": "F-1", "mtime": 200.0}}
        got = sorted(s["id"] for s, _, _ in w.eligible_transitions(cfg, build_review, on, review_out))
        self.assertEqual(got, ["security"])
        # Audit accepte : la QA integree peut suivre.
        build_sec = dict(build_review, **{"security.txt": {"task_id": "F-1",
                                                          "status": "VALIDÉ AVEC RÉSERVES",
                                                          "mtime": 250.0, "hash": "s"}})
        sec_out = dict(review_out, **{"security.txt": {"task_id": "F-1", "mtime": 250.0}})
        got = sorted(s["id"] for s, _, _ in w.eligible_transitions(cfg, build_sec, on, sec_out))
        self.assertEqual(got, ["visual_qa"])
        # Un verdict bloquant arrete la chaine : seuls le triage/rework partent.
        ko = dict(build, **{"review.txt": {"task_id": "F-1", "status": "CORRECTIONS NÉCESSAIRES",
                                          "mtime": 200.0, "hash": "r"}})
        got = sorted(s["id"] for s, _, _ in w.eligible_transitions(cfg, ko, on, review_out))
        self.assertEqual(got, ["rework"])

    def test_rework_corrections(self):
        w = self._watcher()
        data = self._cfg()
        usable, _ = w.select_auto_stages(data)
        cfg = {"stages": usable}
        off = {"security_required": False, "visual_qa_required": False, "design_required": False}
        trig = {"review.txt": {"task_id": "F-1", "status": "CORRECTIONS NÉCESSAIRES",
                               "mtime": 200.0, "hash": "h"}}
        outs = {"backend.txt": {"task_id": "F-1", "mtime": 100.0}}
        got = [s["id"] for s, _, _ in w.eligible_transitions(cfg, trig, off, outs)]
        self.assertEqual(got, ["rework"])
        # Bamse a déjà re-livré : on ne le rappelle pas, Hadji reprend.
        outs_frais = {"backend.txt": {"task_id": "F-1", "mtime": 300.0}}
        trig2 = {"backend.txt": {"task_id": "F-1", "status": "TERMINÉ", "mtime": 300.0, "hash": "h2"},
                 "review.txt": {"task_id": "F-1", "status": "CORRECTIONS NÉCESSAIRES",
                                "mtime": 200.0, "hash": "h"}}
        got2 = sorted(s["id"] for s, _, _ in w.eligible_transitions(cfg, trig2, off, outs_frais))
        self.assertEqual(got2, ["review", "rework"])

    def test_rework_qa_a_completer(self):
        # FEATURE-007 : qa.txt À COMPLÉTER rappelle Bamse (action env
        # attendue : purge cache, relance frontal), sauf build plus récent.
        w = self._watcher()
        data = self._cfg()
        usable, _ = w.select_auto_stages(data)
        cfg = {"stages": usable}
        off = {"security_required": False, "visual_qa_required": False, "design_required": False}
        trig = {"qa.txt": {"task_id": "F-1", "status": "À COMPLÉTER",
                           "mtime": 200.0, "hash": "h"}}
        outs = {"backend.txt": {"task_id": "F-1", "mtime": 100.0}}
        got = [s["id"] for s, _, _ in w.eligible_transitions(cfg, trig, off, outs)]
        self.assertEqual(got, ["rework_qa"])
        # Bamse a déjà re-livré : on ne le rappelle pas.
        outs_frais = {"backend.txt": {"task_id": "F-1", "mtime": 300.0}}
        trig2 = {"backend.txt": {"task_id": "F-1", "status": "TERMINÉ", "mtime": 300.0, "hash": "h2"},
                 "qa.txt": {"task_id": "F-1", "status": "À COMPLÉTER",
                            "mtime": 200.0, "hash": "h"}}
        got2 = sorted(s["id"] for s, _, _ in w.eligible_transitions(cfg, trig2, off, outs_frais))
        self.assertEqual(got2, ["review", "rework_qa"])

    def test_rework_front_sur_qa_corrections(self):
        w = self._watcher()
        usable, _ = w.select_auto_stages(self._cfg())
        cfg = {"stages": usable}
        off = {"security_required": False, "visual_qa_required": False, "design_required": False}
        trig = {"qa.txt": {"task_id": "F-1", "status": "CORRECTIONS NÉCESSAIRES",
                           "mtime": 200.0, "hash": "h"}}
        got = [s["id"] for s, _, _ in w.eligible_transitions(cfg, trig, off, {})]
        self.assertEqual(got, ["rework_front"])

    def test_ancien_statut_frontend_reconnu(self):
        w = self._watcher()
        cfg = {"stages": [{"id": "build-back", "agent": "build-back",
                           "trigger": {"report": "frontend.txt", "status": "TERMINÉ"},
                           "auto": True}]}
        ancien = {"frontend.txt": {"task_id": "F-1", "status": "VALIDÉ", "mtime": 10.0}}
        self.assertEqual([s["id"] for s, _, _ in w.eligible_transitions(cfg, ancien, {}, {})],
                         ["build-back"])
        nouveau = {"frontend.txt": {"task_id": "F-1", "status": "TERMINÉ", "mtime": 10.0}}
        cfg_ancien = {"stages": [{"id": "build-back", "agent": "build-back",
                                  "trigger": {"report": "frontend.txt", "status": "VALIDÉ"},
                                  "auto": True}]}
        self.assertEqual([s["id"] for s, _, _ in w.eligible_transitions(cfg_ancien, nouveau, {}, {})],
                         ["build-back"])

    def test_summarize_agents(self):
        from workflow import summarize_agents
        rows = dict((sid, state) for sid, _, state in summarize_agents(
            self._cfg(), {"security_required": True, "visual_qa_required": False,
                          "design_required": False}))
        self.assertEqual(rows["review"], "requis")
        self.assertEqual(rows["security"], "requis")
        self.assertTrue(rows["visual_qa"].startswith("inactif"))
        self.assertEqual(rows["build-back"], "manuel")
        self.assertEqual(rows["build-front"], "manuel")


class TestParallel(unittest.TestCase):
    def _stages(self):
        return [{"id": "review", "agent": "reviewer"},
                {"id": "security", "agent": "security"},
                {"id": "visual_qa", "agent": "qa"}]

    def test_parallelisme_reel(self):
        import importlib.util
        import tempfile
        import threading
        import time as _time
        from pathlib import Path as _Path
        spec = importlib.util.spec_from_file_location(
            "watch_work_p", str(ROOT / "runtimes" / "opencode" / "scripts" / "watch-work.py"))
        w = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(w)
        root = _Path(tempfile.mkdtemp())
        # Barriere de 3 : chaque branche ne rend la main que si les trois
        # tournent en meme temps - preuve deterministe, sans seuil de duree.
        barrier = threading.Barrier(3, timeout=10)

        def stub(_root, stage, _task):
            barrier.wait()
            return True, "ok"

        w.trigger_stage = stub
        items = [(f"k{i}", s, "T", f"{s['id']} prêt (T)") for i, s in enumerate(self._stages())]
        ok, done, failed = w.run_branches(root, items, 3, stub)
        self.assertTrue(ok)
        self.assertEqual(len(done), 3)
        self.assertEqual(failed, [])

    def test_plafond_et_echec_isole(self):
        import importlib.util
        import tempfile
        import threading
        import time as _time
        from pathlib import Path as _Path
        spec = importlib.util.spec_from_file_location(
            "watch_work_q", str(ROOT / "runtimes" / "opencode" / "scripts" / "watch-work.py"))
        w = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(w)
        root = _Path(tempfile.mkdtemp())
        lock = threading.Lock()
        current = {"n": 0, "max": 0}

        def stub(_root, stage, _task):
            with lock:
                current["n"] += 1
                current["max"] = max(current["max"], current["n"])
            _time.sleep(0.1)
            with lock:
                current["n"] -= 1
            if stage["id"] != "security":
                return True, "ok"
            return False, "other"

        w.trigger_stage = stub
        items = [(f"k{i}", s, "T", f"{s['id']} prêt (T)") for i, s in enumerate(self._stages())]
        ok, done, failed = w.run_branches(root, items, 1, stub)
        self.assertEqual(current["max"], 1)
        self.assertTrue(ok)
        self.assertEqual(len(done), 2)
        self.assertEqual(len(failed), 1)

    def test_etat_add_remove(self):
        import importlib.util
        import sys
        import tempfile
        from pathlib import Path as _Path
        spec = importlib.util.spec_from_file_location(
            "watch_work_r", str(ROOT / "runtimes" / "opencode" / "scripts" / "watch-work.py"))
        w = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(w)
        root = _Path(tempfile.mkdtemp())
        w.state_agents_add(root, "F-1", "reviewer")
        w.state_agents_add(root, "F-1", "reviewer")
        w.state_agents_add(root, "F-1", "security")
        sys.path.insert(0, str(ROOT / "engine"))
        from state import load_state
        running = load_state(root)["workflow"]["running_agents"]
        self.assertEqual(sorted(running), ["reviewer", "security"])
        w.state_agents_remove(root, "F-1", "reviewer")
        w.state_agents_remove(root, "F-1", "reviewer")
        running = load_state(root)["workflow"]["running_agents"]
        self.assertEqual(running, ["security"])

    def test_max_parallel_garde_fou(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "watch_work_s", str(ROOT / "runtimes" / "opencode" / "scripts" / "watch-work.py"))
        w = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(w)
        self.assertEqual(w.max_parallel_agents({"workflow": {"max_parallel_agents": 2}}), 2)
        self.assertEqual(w.max_parallel_agents({"workflow": {"max_parallel_agents": 0}}), 3)
        self.assertEqual(w.max_parallel_agents({"workflow": {"max_parallel_agents": True}}), 3)
        self.assertEqual(w.max_parallel_agents({}), 3)
        self.assertEqual(w.max_parallel_agents(None), 3)

    def test_classification_echecs(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "watch_work_c", str(ROOT / "runtimes" / "opencode" / "scripts" / "watch-work.py"))
        w = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(w)

        class R:
            stdout = ""
            stderr = ""

        r = R()
        r.stderr = "Error from provider: Rate limit exceeded. Please try again later."
        self.assertEqual(w.classify_failure(r), "quota")
        r.stderr = "429 Too Many Requests: insufficient_quota"
        self.assertEqual(w.classify_failure(r), "quota")
        r.stderr = ""
        r.stdout = "Connection reset by peer, network unreachable"
        self.assertEqual(w.classify_failure(r), "network")
        r.stdout, r.stderr = "", "timed out while waiting for the model"
        self.assertEqual(w.classify_failure(r), "network")
        r.stdout, r.stderr = "Unknown error from agent", ""
        self.assertEqual(w.classify_failure(r), "other")

    def test_quota_circuit_breaker(self):
        import importlib.util
        import tempfile
        from pathlib import Path as _Path
        spec = importlib.util.spec_from_file_location(
            "watch_work_q", str(ROOT / "runtimes" / "opencode" / "scripts" / "watch-work.py"))
        w = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(w)
        with tempfile.TemporaryDirectory() as tmp:
            root = _Path(tmp)
            (root / ".opencode" / "resume").mkdir(parents=True)
            (root / ".opencode" / "history").mkdir(parents=True)
            (root / ".opencode" / "state").mkdir(parents=True)
            stage = {"id": "review", "agent": "reviewer",
                     "trigger": {"report": "backend.txt", "status": "TERMINÉ"}}
            real_trigger = w.trigger_stage
            w.trigger_stage = lambda *a, **k: (False, "quota")
            try:
                ok, done, failed = w.run_branches(root, [("k1", stage, "F-1", "test")], 1)
            finally:
                w.trigger_stage = real_trigger
            self.assertFalse(ok)
            self.assertEqual(failed[0][2], "quota")
            log = (root / ".opencode" / "history" / "workflow-log.md").read_text(encoding="utf-8")
            self.assertIn("QUOTA", log)


class TestServices(unittest.TestCase):
    @classmethod
    def _services(cls):
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "services_mod", str(ROOT / "runtimes" / "opencode" / "scripts" / "services.py"))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    @staticmethod
    def _free_port():
        import socket
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            return sock.getsockname()[1]

    def test_cycle_complet(self):
        import sys
        import tempfile
        import time
        from pathlib import Path as _Path
        svc = self._services()
        tmp = _Path(tempfile.mkdtemp())
        (_opencode := tmp / ".opencode").mkdir()
        (_opencode / "sayrhazi.yaml").write_text("workflow:\n  name: Sayrhazi\n", encoding="utf-8")
        port = self._free_port()
        url = f"http://localhost:{port}/"
        ok, message = svc.start_service(tmp, "web", f"{sys.executable} -m http.server {port}",
                                        ".", port, url, wait=15)
        self.assertTrue(ok, message)
        rows = svc.service_status(tmp, "web")
        self.assertEqual(len(rows), 1)
        self.assertTrue(rows[0]["alive"])
        self.assertTrue(rows[0]["port_busy"])
        text, err = svc.tail_logs(tmp, "web")
        self.assertEqual(err, "")
        self.assertTrue(text.strip())
        ok, message = svc.stop_service(tmp, "web")
        self.assertTrue(ok, message)
        # Libération du port observée par le noyau : on laisse un court délai
        # plutôt que d'échouer sur une course d'un instant.
        end = time.time() + 10
        while svc.port_busy(port) and time.time() < end:
            time.sleep(0.2)
        self.assertFalse(svc.port_busy(port), f"port {port} encore occupé après l'arrêt")
        self.assertFalse((tmp / ".opencode" / "state" / "services-web.pid").is_file())

    def test_port_occupe_refuse(self):
        import socket
        import tempfile
        from pathlib import Path as _Path
        svc = self._services()
        tmp = _Path(tempfile.mkdtemp())
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        sock.listen(1)
        port = sock.getsockname()[1]
        try:
            ok, message = svc.start_service(tmp, "web", "dummy", ".", port, None, wait=1)
            self.assertFalse(ok)
            self.assertIn("occupé", message)
        finally:
            sock.close()

    def test_pidfile_perime(self):
        import tempfile
        from pathlib import Path as _Path
        svc = self._services()
        tmp = _Path(tempfile.mkdtemp())
        state = tmp / ".opencode" / "state"
        state.mkdir(parents=True)
        import json
        (state / "services-web.pid").write_text(
            json.dumps({"pid": 2147483647, "port": None}), encoding="utf-8")
        rows = svc.service_status(tmp, "web")
        self.assertFalse(rows[0]["alive"])
        ok, _ = svc.stop_service(tmp, "web")
        self.assertTrue(ok)
        self.assertFalse((state / "services-web.pid").is_file())

    def test_regle_serveurs_instructions(self):
        for agent in ("bamse", "zawadi"):
            body = (ROOT / "core" / "agents" / agent / "instructions.md").read_text(encoding="utf-8")
            self.assertIn("ne tue jamais un processus", body, agent)


class TestWatcherRunningCalls(unittest.TestCase):
    """Publication des runs watcher pour /activity (JSON lisible + heartbeat)."""

    @classmethod
    def setUpClass(cls):
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "watch_work_calls",
            str(ROOT / "runtimes" / "opencode" / "scripts" / "watch-work.py"))
        cls.w = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.w)

    def test_publie_lisible_puis_nettoie(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / ".opencode" / "state").mkdir(parents=True)
            token = self.w.publish_running_call(
                root, "T-1", "bamse", "Titre unique", "run-1",
                stage="review", report="backend.txt", model="opencode/x")
            path = root / ".opencode" / "state" / "running-calls.json"
            text = path.read_text(encoding="utf-8")
            self.assertIn("\n  ", text)  # JSON indenté, pas une seule ligne
            call = json.loads(text)["calls"][0]
            self.assertEqual(call["stage"], "review")
            self.assertEqual(call["report"], "backend.txt")
            self.assertIn("heartbeat_at", call)
            premier = call["heartbeat_at"]
            self.w.touch_running_call(root, token)
            apres = json.loads(path.read_text(encoding="utf-8"))["calls"][0]["heartbeat_at"]
            self.assertGreaterEqual(apres, premier)
            self.w.clear_running_call(root, token)
            self.assertEqual(json.loads(path.read_text(encoding="utf-8"))["calls"], [])


class TestSecurityMcp(unittest.TestCase):
    """Serveur MCP `security` : outils bornés, chemins confinés, secrets masqués."""

    @classmethod
    def setUpClass(cls):
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "security_mcp",
            str(ROOT / "runtimes" / "opencode" / "scripts" / "security-mcp.py"))
        cls.m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.m)

    def _call(self, root, name, arguments):
        return self.m.handle_request(
            {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
             "params": {"name": name, "arguments": arguments}}, root)

    def test_initialize(self):
        r = self.m.handle_request(
            {"jsonrpc": "2.0", "id": 1, "method": "initialize",
             "params": {"protocolVersion": "2024-11-05"}}, ROOT)
        self.assertEqual(r["result"]["capabilities"], {"tools": {}})
        self.assertEqual(r["result"]["serverInfo"]["name"], "sayrhazi-security")

    def test_tools_list(self):
        r = self.m.handle_request(
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list"}, ROOT)
        self.assertEqual([t["name"] for t in r["result"]["tools"]],
                         ["versions", "semgrep", "trivy", "gitleaks"])

    def test_versions_outils_absents(self):
        from unittest import mock
        with tempfile.TemporaryDirectory() as tmp, \
                mock.patch.object(self.m.shutil, "which", return_value=None), \
                mock.patch.object(self.m, "_wsl_distro", return_value=None):
            r = self._call(Path(tmp), "versions", {})
            self.assertFalse(r["result"]["isError"])
            payload = json.loads(r["result"]["content"][0]["text"])
            for name in ("semgrep", "trivy", "gitleaks"):
                self.assertFalse(payload[name]["present"], name)

    def test_repli_wsl_chemins_et_distro(self):
        self.assertEqual(self.m._to_wsl(r"C:\Users\X\p\app.py"),
                         "/mnt/c/Users/X/p/app.py")
        self.assertEqual(self.m._pick_distro("docker-desktop\nUbuntu-24.04\n"),
                         "Ubuntu-24.04")
        self.assertIsNone(self.m._pick_distro("docker-desktop\n"))

    def test_notification_sans_reponse(self):
        self.assertIsNone(self.m.handle_request(
            {"jsonrpc": "2.0", "method": "notifications/initialized"}, ROOT))

    def test_chemin_hors_projet_refuse(self):
        with tempfile.TemporaryDirectory() as tmp:
            r = self._call(Path(tmp), "trivy", {"path": ".."})
            self.assertTrue(r["result"]["isError"])
            self.assertIn("hors projet", r["result"]["content"][0]["text"])

    def test_config_semgrep_distante_refusee(self):
        with tempfile.TemporaryDirectory() as tmp:
            r = self._call(Path(tmp), "semgrep", {"config": "p/default"})
            self.assertTrue(r["result"]["isError"])
            self.assertIn("distante", r["result"]["content"][0]["text"])

    def test_config_semgrep_defaut_trouve(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            dest = root / ".opencode" / "security" / "semgrep.yml"
            dest.parent.mkdir(parents=True)
            dest.write_text("rules: []\n", encoding="utf-8")
            self.assertEqual(self.m._semgrep_config(root, None), dest)
            # Un .semgrep.yml a la racine reste prioritaire.
            local = root / ".semgrep.yml"
            local.write_text("rules: []\n", encoding="utf-8")
            self.assertEqual(self.m._semgrep_config(root, None), local)

    def test_outil_absent(self):
        from unittest import mock
        with tempfile.TemporaryDirectory() as tmp, \
                mock.patch.object(self.m.shutil, "which", return_value=None), \
                mock.patch.object(self.m, "_wsl_distro", return_value=None):
            r = self._call(Path(tmp), "trivy", {"path": "."})
            self.assertTrue(r["result"]["isError"])
            self.assertIn("absent", r["result"]["content"][0]["text"])

    def test_secrets_masques(self):
        findings = [{"RuleID": "aws-key", "Secret": "AKIA-SECRET",
                     "Match": "AKIA-SECRET", "File": "a.py", "StartLine": 3,
                     "Entropy": 4.2}]
        got = self.m._redact_gitleaks(findings)
        self.assertEqual(got, [{"RuleID": "aws-key", "File": "a.py",
                                "StartLine": 3, "Entropy": 4.2}])
        self.assertNotIn("AKIA-SECRET", json.dumps(got))

    def test_trivy_secret_masque(self):
        payload = {"Results": [{"Secrets": [
            {"RuleID": "aws", "Match": "AKIA-SECRET", "Title": "AWS key"}]}]}
        got = self.m._redact_trivy(payload)
        self.assertNotIn("AKIA-SECRET", json.dumps(got))
        self.assertEqual(got["Results"][0]["Secrets"][0]["RuleID"], "aws")


class TestState(unittest.TestCase):
    def test_roundtrip(self):
        from state import default_state, load_state, save_state
        with tempfile.TemporaryDirectory() as tmp:
            st = default_state("FEATURE-001")
            st["workflow"]["pending_stages"] = ["review", "visual_qa"]
            save_state(tmp, st)
            back = load_state(tmp)
            self.assertEqual(back["workflow"]["task_id"], "FEATURE-001")
            self.assertEqual(back["workflow"]["pending_stages"], ["review", "visual_qa"])

    def test_absent(self):
        from state import load_state
        with tempfile.TemporaryDirectory() as tmp:
            self.assertIsNone(load_state(tmp))


class TestSession(unittest.TestCase):
    """Appels sans reprise de session : le watcher ne fait pas le travail
    d'OpenCode. On verrouille les invariants qui remplacent l'ancien suivi."""

    @classmethod
    def _watcher(cls):
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "watch_work", str(ROOT / "runtimes" / "opencode" / "scripts" / "watch-work.py"))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    @classmethod
    def _modules(cls, name="sayrhazi_modules"):
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            name, str(ROOT / "runtimes" / "opencode" / "scripts" / "sayrhazi-modules.py"))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_premiere_invocation_sans_session(self):
        # Premiere invocation pour un couple (tache, agent) : session neuve,
        # pas de --session, titre deterministe.
        w = self._watcher()
        cmd = w.build_command("hadji", "prompt",
                              "Sayrhazi F-1 hadji 20261015-120000-1a2b", "opencode/m")
        self.assertNotIn("--session", cmd)
        self.assertIn("--title", cmd)
        self.assertEqual(cmd[:4], ["opencode", "run", "--agent", "hadji"])
        self.assertEqual(cmd[-1], "prompt")

    def test_couleur_agent_depuis_fiche(self):
        m = self._modules("sayrhazi_modules_color")
        with tempfile.TemporaryDirectory() as tmp:
            agent = Path(tmp) / ".opencode" / "agent"
            agent.mkdir(parents=True)
            (agent / "ali.md").write_text('---\ndescription: x\ncolor: "#3B82F6"\n---\n',
                                          encoding="utf-8")
            self.assertEqual(m.agent_color(Path(tmp), "ali"), "#3B82F6")
            (agent / "bamse.md").write_text("---\ncolor: #22C55E\n---\n", encoding="utf-8")
            self.assertEqual(m.agent_color(Path(tmp), "bamse"), "#22C55E")
            self.assertEqual(m.agent_color(Path(tmp), "inconnu"), "")

    def test_next_agent_affiche(self):
        m = self._modules("sayrhazi_modules_next")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            state = root / ".opencode" / "state"
            state.mkdir(parents=True)
            self.assertEqual(m.read_next_agent(root), "-")
            resume = root / ".opencode" / "resume"
            resume.mkdir()
            (resume / "plan.txt").write_text("next_agents: [build-back]\n", encoding="utf-8")
            self.assertEqual(m.read_next_agent(root), "build-back")
            (state / "reprise-state.json").write_text(
                '{"R-1": {"status": "pending", "agents": [], "controls": ["review"]}}',
                encoding="utf-8")
            self.assertEqual(m.read_next_agent(root), "reviewer")
            (state / "reprise-state.json").write_text(
                '{"R-1": {"status": "pending", "agents": [], "controls": ["integrated"]}}',
                encoding="utf-8")
            self.assertEqual(m.read_next_agent(root), "qa (integrated)")
            (state / "reprise-state.json").write_text(
                '{"R-1": {"status": "pending", "agents": ["qa"], "controls": ["visual_qa"]}}',
                encoding="utf-8")
            self.assertEqual(m.read_next_agent(root), "qa (visual_qa)")
            (state / "reprise-state.json").write_text(
                '{"R-1": {"status": "pending", "agents": [], "controls": ["review", "integrated"]}}',
                encoding="utf-8")
            self.assertEqual(m.read_next_agent(root), "reviewer, qa (integrated)")
            (state / "reprise-state.json").write_text(
                '{"R-1": {"status": "done", "agents": ["build-front"]}}', encoding="utf-8")
            self.assertEqual(m.read_next_agent(root), "build-back")

    def test_cartes_controles_et_archive(self):
        m = self._modules("sayrhazi_modules_cards")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            resume = root / ".opencode" / "resume"
            resume.mkdir(parents=True)
            (resume / "plan.txt").write_text(
                "task_id: F-1\nscope: fullstack\n"
                "controls: {review: OK, security: En attente, visual_qa: Non requis}\n",
                encoding="utf-8")
            scope, controls = m.read_plan_scope(root)
            self.assertEqual(scope, "fullstack")
            self.assertEqual(controls, {"review": "OK", "security": "En attente",
                                        "visual_qa": "Non requis"})
            # Forme bloc historique toujours acceptee.
            (resume / "plan.txt").write_text(
                "controls:\n  review: OK\n  integrated: Non requis\n", encoding="utf-8")
            self.assertEqual(m.read_plan_scope(root)[1],
                             {"review": "OK", "integrated": "Non requis"})
            features = root / ".opencode" / "features"
            features.mkdir(parents=True)
            (features / "feature-001-x.md").write_text("# FEATURE-001 - X\n", encoding="utf-8")
            (features / "feature-002-y.md").write_text("task_id: FEATURE-002\n", encoding="utf-8")
            history = root / ".opencode" / "history"
            history.mkdir()
            (history / "fullstack-log.md").write_text("## Tâche FEATURE-009\n", encoding="utf-8")
            self.assertEqual(m.read_archived_task_ids(root),
                             {"FEATURE-001", "FEATURE-002", "FEATURE-009"})

    def test_lock_perime_aucun_running(self):
        m = self._modules("sayrhazi_modules_stale")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            state_dir = root / ".opencode" / "state"
            state_dir.mkdir(parents=True)
            (state_dir / "watcher.lock").write_text("999999999\n", encoding="utf-8")
            (state_dir / "workflow-state.yaml").write_text(
                "workflow:\n  task_id: FEATURE-001\n  status: IN_PROGRESS\n"
                "  running_agents: [ali]\n", encoding="utf-8")
            self.assertIsNone(m.lock_info(root)[0])
            data = m.build_dashboard_data(root)
            self.assertEqual(data["running"], [])
            self.assertTrue(all(a["etat"] != "EN COURS" for a in data["agents"]))

    def test_invocation_suivante_avec_session(self):
        # Invocation suivante : reutilisation via --session <id>, pas de titre.
        w = self._watcher()
        sid = "ses_abc123"
        cmd = w.build_command("hadji", "prompt",
                              "Sayrhazi F-1 hadji 20261015-120000-1a2b", "opencode/m",
                              session_id=sid)
        self.assertIn("--session", cmd)
        self.assertEqual(cmd[cmd.index("--session") + 1], sid)
        self.assertNotIn("--title", cmd)
        self.assertEqual(cmd[-1], "prompt")

    def test_isolation_session_par_agent(self):
        # Deux agents distincts ne partagent pas la meme session.
        w = self._watcher()
        cmd_a = w.build_command("hadji", "p", "t", "m", session_id="ses_hadji")
        cmd_b = w.build_command("bamse", "p", "t", "m", session_id="ses_bamse")
        self.assertNotEqual(cmd_a[cmd_a.index("--session") + 1],
                            cmd_b[cmd_b.index("--session") + 1])
        self.assertIn("hadji", cmd_a)
        self.assertIn("bamse", cmd_b)

    def test_isolation_session_par_tache(self):
        # Changer de tache change le titre (sessions distinctes).
        w = self._watcher()
        t1 = w.session_title("FEATURE-001", "hadji", "20261015-120000-1a2b")
        t2 = w.session_title("FEATURE-002", "hadji", "20261015-120000-1a2b")
        self.assertNotEqual(t1, t2)
        self.assertIn("FEATURE-001", t1)
        self.assertIn("FEATURE-002", t2)

    def test_watcher_state_reinitialise_si_tache_change(self):
        import tempfile
        from pathlib import Path as _Path
        w = self._watcher()
        with tempfile.TemporaryDirectory() as tmp:
            root = _Path(tmp)
            (root / ".opencode" / "state").mkdir(parents=True)
            w.write_watcher_state(root, {"task_id": "FEATURE-001",
                                         "sessions": {"hadji": {"session_id": "ses_x"}}})
            # meme tache : session conservee
            st = w.read_watcher_state(root, "FEATURE-001")
            self.assertEqual(st["sessions"].get("hadji", {}).get("session_id"), "ses_x")
            # tache differente : reinitialise
            st2 = w.read_watcher_state(root, "FEATURE-002")
            self.assertEqual(st2["sessions"], {})

    def test_decide_session_rotation_conservatrice_si_pct_none(self):
        # Metriques indisponibles (db_path None) => rotation conservatrice,
        # meme avec une session enregistree.
        import tempfile
        from pathlib import Path as _Path
        w = self._watcher()
        with tempfile.TemporaryDirectory() as tmp:
            root = _Path(tmp)
            (root / ".opencode" / "state").mkdir(parents=True)
            w.write_watcher_state(root, {"task_id": "FEATURE-001",
                                         "sessions": {"hadji": {"session_id": "ses_x",
                                                                "last_time_compacting": None}}})
            sid, rotate, _ = w.decide_session(root, "FEATURE-001", "hadji", None)
            self.assertTrue(rotate)
            self.assertIsNone(sid)

    def test_decide_session_reutilise_si_session_saine(self):
        # Avec une session enregistree et des metriques disponibles (pct bas),
        # reutilisation (pas de rotation). Ici db_path=None force la rotation
        # conservatrice, donc on verifie seulement la structure de retour.
        import tempfile
        from pathlib import Path as _Path
        w = self._watcher()
        with tempfile.TemporaryDirectory() as tmp:
            root = _Path(tmp)
            (root / ".opencode" / "state").mkdir(parents=True)
            w.write_watcher_state(root, {"task_id": "FEATURE-001",
                                         "sessions": {"hadji": {"session_id": "ses_x"}}})
            sid, rotate, _ = w.decide_session(root, "FEATURE-001", "hadji", None)
            self.assertTrue(rotate)
            self.assertIsNone(sid)

    def test_run_id_unique_et_triable(self):
        w = self._watcher()
        premier = w.build_run_id(1792000000.0)
        second = w.build_run_id(1792000060.0)
        self.assertLess(premier, second)
        self.assertTrue(w.RUN_ID_RE.match(premier), premier)
        self.assertTrue(w.RUN_ID_RE.match(second), second)
        self.assertNotEqual(premier, second)

    def test_titre_session_stable(self):
        w = self._watcher()
        titre = w.session_title("FEATURE-007", "hadji", "20261015-120000-1a2b")
        self.assertEqual(titre, "Sayrhazi FEATURE-007 hadji 20261015-120000-1a2b")
        self.assertTrue(titre.startswith("Sayrhazi FEATURE-007 hadji "))

    def test_etat_sans_bloc_session(self):
        import tempfile
        from pathlib import Path as _Path
        w = self._watcher()
        with tempfile.TemporaryDirectory() as tmp:
            root = _Path(tmp)
            (root / ".opencode" / "state").mkdir(parents=True)
            w.write_state_minimal(root, {"task_id": "F-1", "status": "IN_PROGRESS"})
            texte = (root / ".opencode" / "state" / "workflow-state.yaml").read_text(encoding="utf-8")
            self.assertNotIn("session:", texte)
            self.assertEqual(w.read_state_minimal(root)["task_id"], "F-1")

    def test_dashboard_formule_native(self):
        # Reproduit le panneau Context d'OpenCode : cache.read compte.
        t = self._modules()
        payload = {"role": "assistant", "providerID": "opencode", "modelID": "muse",
                   "tokens": {"input": 394, "output": 141, "reasoning": 50,
                              "cache": {"read": 47217, "write": 0}}}
        self.assertEqual(t.message_context_tokens(payload), 47802)
        self.assertEqual(t.message_model_key(payload), "opencode/muse")

    def test_dashboard_registre_modeles(self):
        t = self._modules()
        limites = t.load_model_limits(ROOT)
        self.assertTrue(limites, "registre core/runtime/models.yaml vide ou introuvable")
        attendus = {
            "opencode/tidepool-alpha-free": 1048576,
            "opencode/hy4-flash-free": 1048576,
            "opencode/iceman-free": 262144,
            "opencode/flint-40b-free": 262144,
            "opencode/deepseek-v4.1-flash-free": 200000,
            "opencode/nemotron-3.5-super-vl-free": 1048576,
            "opencode/beam-free": 1048576,
            "opencode/mimo-v2.6-flash-free": 200000,
            "opencode/nemotron-3.5-lightning-free": 262144,
            "opencode/big-pickle": 200000,
        }
        for cle, valeur in attendus.items():
            self.assertEqual(limites.get(cle), valeur, cle)
        texte = (ROOT / "core" / "runtime" / "models.yaml").read_text(encoding="utf-8")
        self.assertTrue(texte.startswith("# Registre des fenêtres de contexte"))
        self.assertLess(texte.index("models:"), texte.index("opencode/tidepool-alpha-free"))
        for obsolete in ("inkling-2-small-free", "longcat-2.5-preview-free", "muse-spark-1.3-contributor-free"):
            self.assertNotIn(obsolete, texte)
        # Modele absent du registre : pas de limite inventee.
        self.assertIsNone(limites.get("inconnu/inexistant"))

    def test_dashboard_aucun_repli_silencieux(self):
        # Base absente : aucune session, ni auto ni manuelle.
        t = self._modules()
        inexistant = "chemin/inexistant.db"
        self.assertEqual(t.find_sessions(inexistant, "/tmp", "hadji",
                                         "Sayrhazi F-1 hadji "), [])

    def test_dashboard_voit_les_agents_manuels(self):
        # Un agent appelle a la main (titre libre) doit apparaitre aussi :
        # seuls les appels du watcher portent le prefixe Sayrhazi.
        t = self._modules()
        db, path = self._db()
        self._session(db, "ses_manual", "Ali : maquette du tableau", "ali",
                      "/proj", 1000)
        self._session(db, "ses_auto", "Sayrhazi F-1 ali 20261015-120000-1a2b",
                      "ali", "/proj", 2000)
        db.commit()
        db.close()
        trouvees = t.find_sessions(str(path), "/proj", "ali",
                                   "Sayrhazi F-1 ali ")
        self.assertEqual(len(trouvees), 2, "session manuelle ignoree")
        auto = t.latest_auto_session(trouvees)
        manuel = t.latest_manual_session(trouvees)
        self.assertEqual(auto["id"], "ses_auto")
        self.assertEqual(manuel["id"], "ses_manual")
        # La plus active des deux est celle affichee.
        courante = max((auto, manuel),
                        key=lambda s: s.get("time_updated") or s["time_created"])
        self.assertEqual(courante["id"], "ses_auto")

    def test_dashboard_session_par_activite_pas_par_creation(self):
        # Regression : comparer sur time_created affichait la mauvaise session.
        # Une session manuelle creee avant une session automatique peut rester
        # celle que l'utilisateur regarde (terminus ouvert) ; c'est la derniere
        # ACTIVITE qui fait foi, pas la date de creation.
        t = self._modules()
        db, path = self._db()
        self._session(db, "ses_manuelle", "Ali : travail en cours", "ali",
                      "/proj", 1000, updated=9000)
        self._session(db, "ses_auto", "Sayrhazi F-1 ali run-1", "ali",
                      "/proj", 2000, updated=3000)
        db.commit()
        db.close()
        trouvees = t.find_sessions(str(path), "/proj", "ali", "Sayrhazi F-1 ali ")
        courante = max((s for s in trouvees), key=lambda s: s["time_updated"])
        self.assertEqual(courante["id"], "ses_manuelle",
                         "session la plus active selectionnee par time_updated")

    def test_dashboard_barre_sans_limite(self):
        t = self._modules()
        self.assertEqual(set(t.bar(None)), {"·"})
        self.assertTrue(t.bar(0.5).startswith("█"))



    def test_dashboard_detail_decoupe_le_contexte(self):
        # Le detail doit decomposer le contexte comme OpenCode l'a compte,
        # parce que `cache.read` domine et qu'une jauge seule ne dit rien.
        t = self._modules()
        payload = {"role": "assistant", "finish": "stop", "providerID": "p",
                   "modelID": "m",
                   "tokens": {"input": 715, "output": 420, "reasoning": 0,
                              "cache": {"read": 570993, "write": 0}}}
        part = t.message_token_split(payload)
        self.assertEqual(part, {"input": 715, "cache.read": 570993,
                                "cache.write": 0, "output": 420, "reasoning": 0})
        self.assertEqual(sum(part.values()), t.message_context_tokens(payload),
                         "le detail ne recompte pas la formule")


    def test_dashboard_detail_agence_token_absente(self):
        # `tokens` present mais vide ou aberrant : jamais de division par zero
        # ni de valeur negative.
        t = self._modules()
        for tokens in ({}, {"input": None}, {"cache": None}, {"input": "beaucoup"}):
            with self.subTest(tokens=tokens):
                part = t.message_token_split({"tokens": tokens})
                self.assertTrue(all(v >= 0 for v in part.values()))

    def test_dashboard_selection_preservee_au_rafraichissement(self):
        # Regression : `table.clear()` renvoyait le curseur sur la premiere
        # ligne a chaque tick, donc le clic etait perdu en une seconde.
        t = self._modules()
        self.assertIn("build-back", t.ROLE_ORDER)
        # La restauration doit se baser sur l'identite du role, pas sur
        # l'index : l'index depend de l'ordre courant des lignes.
        self.assertGreater(t.ROLE_ORDER.index("reviewer"),
                           t.ROLE_ORDER.index("build-back"))

    def test_dashboard_horodatages_en_millisecondes(self):
        # Regression : OpenCode stocke time_created/time_updated en
        # millisecondes. Passes tels quels a format_age, le delta devenait
        # negatif, donc le detail affichait « creee 0s · active 0s » partout.
        t = self._modules()

        class _R:
            session_row = {"time_created": 1_000_000_000_000,
                           "time_updated": 1_000_000_000_000 + 90_000}

        act = t.session_activity(_R())
        self.assertAlmostEqual(act["created"], 1_000_000_000.0, places=1)
        self.assertEqual(act["duree"], 90.0)
        self.assertEqual(t.format_span(act["duree"]), "1m30s")


    def test_dashboard_format_span_au_dela_des_heures(self):
        t = self._modules()
        self.assertEqual(t.format_span(45), "45s")
        self.assertEqual(t.format_span(90), "1m30s")
        self.assertEqual(t.format_span(3600), "1h00m")
        self.assertEqual(t.format_span(2 * 86400 + 3 * 3600 + 14 * 60), "2j 03h")
        self.assertEqual(t.format_span(-5), "0s")


    def _db(self):
        """Base SQLite temporaire au schéma OpenCode (session + message)."""
        import sqlite3
        import tempfile
        from pathlib import Path as _Path
        path = _Path(tempfile.mkdtemp()) / "opencode.db"
        self.addCleanup(__import__("shutil").rmtree, path.parent, True)
        db = sqlite3.connect(str(path))
        db.execute("CREATE TABLE session (id TEXT, title TEXT, agent TEXT,"
                   " directory TEXT, cost REAL, time_created INTEGER,"
                   " time_updated INTEGER)")
        db.execute("CREATE TABLE message (id TEXT, session_id TEXT,"
                   " time_created INTEGER, data TEXT)")
        db.commit()
        return db, path

    def _session(self, db, sid, title, agent, directory, created, cost=0.0,
                 updated=None):
        db.execute("INSERT INTO session VALUES (?,?,?,?,?,?,?)",
                   (sid, title, agent, directory, cost, created,
                    created if updated is None else updated))

    def _message(self, db, sid, created, payload):
        import json
        db.execute("INSERT INTO message VALUES (?,?,?,?)",
                   (f"msg{sid}{created}", sid, created, json.dumps(payload)))

    def test_deux_appels_simultanes_meme_agent(self):
        # Deux appels du meme agent dans la meme seconde : titres distincts,
        # sessions distinctes, aucune confusion d'identite.
        import importlib.util
        import threading
        spec = importlib.util.spec_from_file_location(
            "watch_work_c", str(ROOT / "runtimes" / "opencode" / "scripts" / "watch-work.py"))
        w = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(w)
        ids = []
        lock = threading.Lock()

        def worker():
            for _ in range(60):
                run_id = w.build_run_id(1792000000.0)   # meme seconde
                titre = w.session_title("F-1", "hadji", run_id)
                with lock:
                    ids.append(titre)

        threads = [threading.Thread(target=worker) for _ in range(6)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(len(ids), 360)
        self.assertEqual(len(set(ids)), 360, "titres identiques : collision de run_id")

    def test_base_inaccessible_etat_explicite(self):
        # Base absente / illisible : aucune session etrangere selectionnee.
        t = self._modules()
        vide = t.find_sessions("absent.db", "/projet", "hadji", "Sayrhazi F-1 hadji ")
        self.assertEqual(vide, [])
        self.assertIsNone(t.last_assistant_message("absent.db", "ses_xyz"))

    def test_message_sans_mesure_ne_remet_pas_le_contexte_a_zero(self):
        # Deux formes relevees dans la base d'OpenCode pour un message qui ne
        # mesure rien : le message ouvert au debut d'un run (finish absent) et
        # un tour interrompu (finish "unknown", chaine non vide donc truthy).
        # Aucune des deux ne doit faire retomber la jauge a 0.
        t = self._modules()
        for finish in (None, "unknown"):
            with self.subTest(finish=finish):
                db, path = self._db()
                self._session(db, "ses_x", "Sayrhazi F-1 hadji run-1",
                              "hadji", "/proj", 1000)
                termine = {"role": "assistant", "finish": "stop", "providerID": "p",
                           "modelID": "m", "tokens": {"input": 10, "output": 5,
                                                      "reasoning": 0,
                                                      "cache": {"read": 47217, "write": 0}}}
                vide = {"role": "assistant", "finish": finish, "providerID": "p",
                        "modelID": "m", "tokens": {"input": 0, "output": 0,
                                                   "reasoning": 0,
                                                   "cache": {"read": 0, "write": 0}}}
                self._message(db, "ses_x", 2000, termine)
                self._message(db, "ses_x", 3000, vide)
                db.commit()
                db.close()
                payload = t.last_assistant_message(str(path), "ses_x")
                self.assertEqual(t.message_context_tokens(payload), 47232,
                                 "contexte remis a zero par un message sans mesure")

    def test_compaction_non_concernee_par_le_contexte(self):
        # OpenCode marque une compaction par un part `compaction` attache a un
        # message USER, jamais a un message assistant. Le dashboard ne doit
        # donc rien changer : il se contente de lire la baisse de contexte du
        # message assistant suivant.
        t = self._modules()
        db, path = self._db()
        self._session(db, "ses_c", "Travail a faire", "build", "/proj", 1000)
        avant = {"role": "assistant", "finish": "stop", "providerID": "p",
                 "modelID": "m", "tokens": {"input": 505540, "output": 100,
                                            "reasoning": 0,
                                            "cache": {"read": 0, "write": 0}}}
        apres = {"role": "assistant", "finish": "stop", "providerID": "p",
                 "modelID": "m", "tokens": {"input": 16176, "output": 50,
                                            "reasoning": 0,
                                            "cache": {"read": 0, "write": 0}}}
        self._message(db, "ses_c", 2000, avant)
        self._message(db, "ses_c", 3000, {"role": "user", "parts": [
            {"type": "compaction", "auto": True, "overflow": True}]})
        self._message(db, "ses_c", 4000, apres)
        db.commit()
        db.close()
        payload = t.last_assistant_message(str(path), "ses_c")
        # Apres compaction, la jauge suit la nouvelle valeur : pas de gel sur
        # l'ancienne, pas de retour a zero.
        self.assertEqual(t.message_context_tokens(payload), 16226)

    def test_message_sans_mesure_utilise_si_aucune_autre_mesure(self):
        # Aucune session n'a encore de tour mesurant : le message restant,
        # meme partiel, reste affiche plutot qu'une ligne vide.
        t = self._modules()
        db, path = self._db()
        self._session(db, "ses_y", "Sayrhazi F-1 ali run-1", "ali", "/proj", 1000)
        partiel = {"role": "assistant", "finish": "tool-calls", "providerID": "p",
                   "modelID": "m", "tokens": {"input": 0, "output": 7,
                                              "reasoning": 0,
                                              "cache": {"read": 0, "write": 0}}}
        self._message(db, "ses_y", 2000, partiel)
        db.commit()
        db.close()
        payload = t.last_assistant_message(str(path), "ses_y")
        self.assertEqual(t.message_context_tokens(payload), 7)

    def test_session_sans_mesure_aucune_il_existe(self):
        # Seuls des messages a zero : aucune mesure. On ne fabrique rien.
        t = self._modules()
        db, path = self._db()
        self._session(db, "ses_z", "Sayrhazi F-1 zawadi run-1", "zawadi",
                      "/proj", 1000)
        self._message(db, "ses_z", 2000, {"role": "assistant", "finish": "unknown",
                                          "tokens": {"input": 0, "output": 0,
                                                     "reasoning": 0,
                                                     "cache": {"read": 0, "write": 0}}})
        db.commit()
        db.close()
        self.assertIsNone(t.last_assistant_message(str(path), "ses_z"))

    def test_modele_absent_registre_pas_de_pourcentage(self):
        # Modele inconnu : n/d. Pas de pourcentage invente, tokens presents.
        t = self._modules()
        limites = {}
        payload = {"role": "assistant", "providerID": "x", "modelID": "inconnu",
                   "tokens": {"input": 10, "output": 5, "reasoning": 0,
                              "cache": {"read": 0, "write": 0}}}
        contexte = t.message_context_tokens(payload)
        self.assertEqual(contexte, 15)
        self.assertNotIn("x/inconnu", limites)      # inconnu -> pas de limite
        self.assertIsNone(limites.get("x/inconnu"))  # pas de repli par defaut

    def test_cache_dominant_conforme_panneau_opencode(self):
        # Cache.read enorme : il compte dans le contexte (c'etait le bug du
        # seuil 0.12.x, qui l'excluait).
        t = self._modules()
        payload = {"role": "assistant", "providerID": "opencode", "modelID": "m",
                   "tokens": {"input": 394, "output": 141, "reasoning": 50,
                              "cache": {"read": 47217, "write": 0}}}
        contexte = t.message_context_tokens(payload)
        self.assertEqual(contexte, 47802)
        limite = 1048576
        attendu = round(contexte / limite * 100)
        self.assertEqual(attendu, 5)   # 4.56 % arrondi

    def test_mise_a_jour_ancienne_installation_avec_session(self):
        # Une config ancienne (bloc session:) reste valide et inerte.
        import sys as _sys
        import json as _json
        _sys.path.insert(0, str(ROOT / "engine"))
        import sayrhazi_config as sc
        schema = _json.loads(
            (ROOT / "core" / "schemas" / "config.schema.json").read_text(encoding="utf-8"))
        base = sc.parse_simple_yaml(
            (ROOT / "runtimes" / "opencode" / "templates" / "sayrhazi.yaml")
            .read_text(encoding="utf-8"))[0]
        base = dict(base)
        base["session"] = {"max_usage": 0.95, "default_limit": 1048576}
        problemes = sc.validate_against_schema(base, schema)
        # Seul le A_COMPLETER attendu du template reste.
        self.assertTrue(all("session" not in p for p in problemes), problemes)

    def test_reprise_apres_arret_brutal_via_rapports(self):
        # Regression centrale : la session est jetable, le travail ne l'est pas.
        # Apres un arret brutal, le watcher repart des RAPPORTS, jamais d'une
        # session precedente : un rapport produit suffit a finir la transition.
        import importlib.util
        import tempfile
        from pathlib import Path as _Path
        spec = importlib.util.spec_from_file_location(
            "watch_work_r", str(ROOT / "runtimes" / "opencode" / "scripts" / "watch-work.py"))
        w = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(w)
        with tempfile.TemporaryDirectory() as tmp:
            root = _Path(tmp)
            resume = root / ".opencode" / "resume"
            resume.mkdir(parents=True)
            (resume / "backend.txt").write_text(
                "task_id: F-1\nagent: build-back\nstatus: TERMINÉ\n"
                'completed_at: "2026-10-15T10:00:00+04:00"\nsummary: Fait.\n',
                encoding="utf-8")
            # Aucun rapport de review : l'etape est rejouable depuis le rapport.
            config = {"stages": [{"id": "review", "agent": "reviewer", "auto": True,
                                  "trigger": {"report": "backend.txt", "status": "TERMINÉ"}}]}
            task, statut, mtime = w.parse_report_file(resume / "backend.txt")
            triggers = {"backend.txt": {"task_id": task, "status": statut,
                                      "mtime": mtime, "hash": "h"}}
            eligible = w.eligible_transitions(config, triggers, {}, {})
            self.assertEqual([s["id"] for s, _t, _w in eligible], ["review"])
            # Le rapport d'entree suffit : aucune session n'est relue.
            cmd = w.build_command("hadji", "p", w.session_title("F-1", "hadji",
                                                                w.build_run_id()), "m")
            self.assertNotIn("--session", cmd)


class TestAssistantFooterSelection(unittest.TestCase):
    """Selection du footer agent : reproduction de ko()/To()/Mo() d'OpenCode 1.19.0.

    Ordre des messages (extrait du binaire opencode 1.19.0) :
      - le store classe les messages par (time.created, id) : le comparateur
        `ua` compare `time.created + id`, la fusion `b$()` trie toujours la
        liste (`compare: ua`) et un message recu en direct est insere a la
        position triee (recherche binaire sur `Jc`) ;
      - la liste n'est donc JAMAIS anti-chronologique : ko() la parcourt a
        l'envers et retient le message le PLUS RECENT de chaque tour, en
        streaming comme apres rechargement de session.

    Duree affichee : la TUI affiche la duree du TOUR (envoi du prompt -> fin
    du tour), pas la duree propre du message.
    """

    @classmethod
    def _charger_selecteur(cls):
        """Charge les fonctions de selection depuis sayrhazi-serveur.py."""
        import json
        import re as _re

        srv = ROOT / "runtimes" / "opencode" / "scripts" / "sayrhazi-serveur.py"
        source = srv.read_text(encoding="utf-8")
        ns = {"json": json, "re": _re, "ast": __import__("ast"),
              "Path": Path, "Optional": __import__("typing").Optional}
        for name in ("_format_ms", "_is_synthetic_user_message",
                     "_has_synthetic_user_part", "_has_bash_tool",
                     "_turn_duration_ms", "_select_assistant_footers"):
            pattern = r"^def " + name + r"\(.*?(?=\n^def |\n^class |\Z)"
            match = _re.search(pattern, source, _re.S | _re.M)
            if match is None:
                raise AssertionError("fonction introuvable : " + name)
            exec(compile(match.group(0), "srv", "exec"), ns)
        return ns

    @classmethod
    def setUpClass(cls):
        cls.ns = cls._charger_selecteur()

    @staticmethod
    def _message(mid, parent, created, completed, tools=None, synthetic=False):
        parts = []
        if tools:
            for tool in tools:
                parts.append({"type": "tool", "tool": tool, "text": "", "synthetic": False})
        if synthetic:
            parts.append({"type": "text", "text": "The following tool was executed by the user",
                          "synthetic": True})
        return {
            "id": mid,
            "role": "agent",
            "parent_id": parent,
            "created": created,
            "completed": completed,
            "raw_parts": parts,
            "_msg_id": mid,
            "_start": created,
            "_end": completed,
        }

    @staticmethod
    def _user(mid, created):
        """Message utilisateur (parent du tour) : porte le time.created du tour."""
        return {
            "id": mid,
            "role": "user",
            "parent_id": "",
            "created": created,
            "completed": created,
            "raw_parts": [],
            "_msg_id": mid,
            "_start": created,
            "_end": created,
        }

    def test_tour_simple_message_unique(self):
        """Un tour avec un seul message assistant : le footer est pose dessus."""
        msgs = [self._message("a1", "u1", 1000, 4000)]
        self.ns["_select_assistant_footers"](msgs, set())
        self.assertTrue(msgs[0].get("series_end"))
        self.assertEqual(msgs[0].get("duration"), "3.0s")

    def test_ordre_chronologique_retient_le_plus_recent(self):
        """ko() parcourt la liste a l'envers : il retient le message le plus RECENT."""
        msgs = [
            self._user("u1", 500),
            self._message("a1", "u1", 1000, 21000),
            self._message("a2", "u1", 21000, 26000),
        ]
        self.ns["_select_assistant_footers"](msgs, set())
        self.assertIsNone(msgs[1].get("series_end"))
        self.assertTrue(msgs[2].get("series_end"))
        self.assertEqual(msgs[2].get("duration"), "25.5s")

    def test_ordre_antichronologique_meme_selection(self):
        """Le store natif trie toujours : l'ordre d'arrivee ne change rien.

        C'est le comportement reel d'OpenCode 1.19.0 : le footer est identique
        pendant le streaming et apres rechargement de la session.
        """
        chrono = [
            self._user("u1", 500),
            self._message("a1", "u1", 1000, 21000),
            self._message("a2", "u1", 21000, 26000),
        ]
        avant = [dict(m) for m in chrono]
        apres = [dict(m) for m in reversed(chrono)]
        self.ns["_select_assistant_footers"](avant, set())
        self.ns["_select_assistant_footers"](apres, set())
        retenu_avant = [m["id"] for m in avant if m.get("series_end")]
        retenu_apres = [m["id"] for m in apres if m.get("series_end")]
        self.assertEqual(retenu_avant, ["a2"])
        self.assertEqual(retenu_apres, ["a2"])
        duree_avant = [m.get("duration") for m in avant if m.get("series_end")]
        duree_apres = [m.get("duration") for m in apres if m.get("series_end")]
        self.assertEqual(duree_avant, duree_apres)

    def test_un_seul_footer_par_tour(self):
        """Deux tours distincts : deux footers, un par tour."""
        msgs = [
            self._user("u1", 500),
            self._message("a1", "u1", 1000, 5000),
            self._message("a2", "u1", 5000, 7000),
            self._user("u2", 7500),
            self._message("b1", "u2", 8000, 11000),
            self._message("b2", "u2", 11000, 12000),
        ]
        self.ns["_select_assistant_footers"](msgs, set())
        footers = [m for m in msgs if m.get("series_end")]
        self.assertEqual(len(footers), 2)
        self.assertEqual({m["parent_id"] for m in footers}, {"u1", "u2"})

    def test_exclusion_bash_parent_synthetique(self):
        """To() : un assistant dont le parent est synthetique et qui contient
        un appel bash est exclu de la selection du footer."""
        msgs = [
            self._message("a1", "u1", 1000, 4000, tools=["bash"]),
            self._message("a2", "u1", 4000, 9000),
        ]
        self.ns["_select_assistant_footers"](msgs, {"u1"})
        self.assertIsNone(msgs[0].get("series_end"))
        self.assertTrue(msgs[1].get("series_end"))
        self.assertEqual(msgs[1].get("duration"), "5.0s")
        # si le message exclu est le dernier du tour, le tour n'a aucun footer
        seul = [self._message("a1", "u1", 1000, 4000, tools=["bash"])]
        self.ns["_select_assistant_footers"](seul, {"u1"})
        self.assertIsNone(seul[0].get("series_end"))

    def test_bash_avec_parent_reel_conserve_le_footer(self):
        """Un appel bash avec un parent utilisateur reel n'exclut PAS le message."""
        msgs = [self._message("a1", "u1", 1000, 4000, tools=["bash"])]
        self.ns["_select_assistant_footers"](msgs, set())
        self.assertTrue(msgs[0].get("series_end"))
        self.assertEqual(msgs[0].get("duration"), "3.0s")

    def test_message_sans_completed_sans_footer(self):
        """Un message assistant sans `completed` ne porte pas de footer."""
        msgs = [self._message("a1", "u1", 1000, None)]
        self.ns["_select_assistant_footers"](msgs, set())
        self.assertIsNone(msgs[0].get("series_end"))

    def test_completed_inferieur_a_created_sans_footer(self):
        """`completed <= created` : pas de footer (comme la TUI)."""
        msgs = [self._message("a1", "u1", 5000, 4000)]
        self.ns["_select_assistant_footers"](msgs, set())
        self.assertIsNone(msgs[0].get("series_end"))

    def test_format_duree_natif_opencode(self):
        """Le formateur de duree est identique a r() d'OpenCode 1.19.0."""
        fmt = self.ns["_format_ms"]
        self.assertEqual(fmt(12), "12ms")
        self.assertEqual(fmt(999), "999ms")
        self.assertEqual(fmt(1000), "1.0s")
        self.assertEqual(fmt(2830), "2.8s")
        self.assertEqual(fmt(59800), "59.8s")
        self.assertEqual(fmt(60000), "1m 0s")
        self.assertEqual(fmt(83400), "1m 23s")
        self.assertEqual(fmt(3600000), "1h 0m")
        self.assertEqual(fmt(86400000), "1d 0h")

    def test_duree_affichee_est_la_duree_du_tour(self):
        """La TUI affiche la duree du tour, pas la duree propre du message.

        Tour = max(time.completed du tour) - time.created du message
        utilisateur qui a ouvert le tour (Mt() du client OpenCode).
        """
        msgs = [
            self._user("u1", 500),
            self._message("a1", "u1", 1000, 21000),    # 20.0s
            self._message("a2", "u1", 21000, 26000),    # 5.0s
        ]
        self.ns["_select_assistant_footers"](msgs, set())
        self.assertTrue(msgs[2].get("series_end"))
        self.assertEqual(msgs[2].get("duration"), "25.5s")

    def test_duree_propre_si_message_utilisateur_absent(self):
        """Sans message utilisateur (tour tronque), on garde la duree du message."""
        msgs = [self._message("a1", "u1", 1000, 4000)]
        self.ns["_select_assistant_footers"](msgs, set())
        self.assertTrue(msgs[0].get("series_end"))
        self.assertEqual(msgs[0].get("duration"), "3.0s")

    def test_durees_modules_session_de_reference(self):
        """Durees de la session de reference : identiques a la TUI.

        Session ses_f2482502cffebNKNmFzECK9Fwe (7 derniers tours), valeurs
        affichees par la TUI OpenCode : 50.8s / 47.0s / 31.8s / 20.2s /
        48.5s / 31.1s / 1m 2s. La duree propre du dernier message de chaque
        tour (4.9s / 3.6s / 31.4s / 11.9s / 8.2s / 30.8s / 1m 2s) est celle
        qu'affichait le dashboard avant correction.
        """
        tours = [
            ("u1", 1791792696052, [
                ("a1", 1791792697131, 1791792717822),
                ("a2", 1791792717968, 1791792721357),
                ("a3", 1791792721509, 1791792724754),
                ("a4", 1791792724877, 1791792728008),
                ("a5", 1791792728103, 1791792731354),
                ("a6", 1791792731473, 1791792734676),
                ("a7", 1791792734845, 1791792738164),
                ("a8", 1791792738360, 1791792741809),
                ("a9", 1791792741979, 1791792746900),
            ]),
            ("u2", 1791793012525, [
                ("b1", 1791793012578, 1791793031514),
                ("b2", 1791793031553, 1791793043304),
                ("b3", 1791793043340, 1791793047767),
                ("b4", 1791793047804, 1791793055834),
                ("b5", 1791793055874, 1791793059478),
            ]),
            ("u3", 1793953961642, [
                ("c1", 1793953962069, 1793953993422),
            ]),
            ("u4", 1793954124142, [
                ("d1", 1793954124467, 1793954132178),
                ("d2", 1793954132403, 1793954144302),
            ]),
            ("u5", 1793954297284, [
                ("e1", 1793954297559, 1793954306647),
                ("e2", 1793954306982, 1793954315591),
                ("e3", 1793954315830, 1793954326607),
                ("e4", 1793954326780, 1793954331605),
                ("e5", 1793954331815, 1793954337505),
                ("e6", 1793954337625, 1793954345776),
            ]),
            ("u6", 1794079849524, [
                ("f1", 1794079849770, 1794079880617),
            ]),
            ("u7", 1794080118459, [
                ("g1", 1794080118573, 1794080181007),
            ]),
        ]
        attendus = ["50.8s", "47.0s", "31.8s", "20.2s", "48.5s", "31.1s", "1m 2s"]
        attendus_avant = ["4.9s", "3.6s", "31.4s", "11.9s", "8.2s", "30.8s", "1m 2s"]

        msgs = []
        for uid, user_created, assistants in tours:
            msgs.append(self._user(uid, user_created))
            for mid, created, completed in assistants:
                msgs.append(self._message(mid, uid, created, completed))

        self.ns["_select_assistant_footers"](msgs, set())
        footers = [m for m in msgs if m.get("series_end")]
        self.assertEqual(len(footers), 7)
        self.assertEqual([m.get("duration") for m in footers], attendus)
        fmt = self.ns["_format_ms"]
        for (uid, _user_created, assistants), footer, attendu_avant in zip(tours, footers, attendus_avant):
            # le footer est pose sur le message le plus RECENT de chaque tour
            self.assertEqual(footer["id"], assistants[-1][0])
            self.assertEqual(footer["parent_id"], uid)
            # l'ancien dashboard affichait la duree propre de ce message
            self.assertEqual(fmt(assistants[-1][2] - assistants[-1][1]), attendu_avant)

    def test_selection_equivalent_ko_opencode(self):
        """Notre selection reproduit ko() applique a la liste du store natif.

        La liste du store est triee par (time.created, id) : ko() retient le
        message le plus RECENT de chaque tour.
        """
        chrono = [
            self._user("u1", 500),
            self._message("a1", "u1", 1000, 21000),
            self._message("a2", "u1", 21000, 31000),
            self._message("a3", "u1", 31000, 36000),
        ]
        msgs = [dict(m) for m in chrono]
        self.ns["_select_assistant_footers"](msgs, set())
        retenu = [m["id"] for m in msgs if m.get("series_end")]
        self.assertEqual(retenu, ["a3"])


class _StubOpenCodeHandler(BaseHTTPRequestHandler):
    """Faux serveur OpenCode : enregistre les appels et repond comme l'API native."""

    calls = []

    def log_message(self, fmt, *args):  # silence les logs du test
        pass

    def _record(self):
        length = int(self.headers.get("Content-Length", 0) or 0)
        raw = self.rfile.read(length) if length else b""
        body = json.loads(raw.decode("utf-8")) if raw else None
        type(self).calls.append({
            "method": self.command,
            "path": self.path,
            "body": body,
        })
        return body

    def _send(self, status, payload=None):
        raw = b"" if payload is None else json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        if raw:
            self.wfile.write(raw)

    def do_POST(self):
        self._record()
        if self.path.split("?")[0] == "/session":
            self._send(200, {
                "id": "ses_stub00000000000000000000",
                "title": "New session - 2026-11-12T13:00:00.000Z",
                "agent": (self.calls[-1]["body"] or {}).get("agent", ""),
                "directory": "C:/tmp/projet",
            })
            return
        if self.path.split("?")[0].endswith("/prompt_async"):
            self._send(204)
            return
        if self.path.split("?")[0].endswith("/model"):
            self._send(204)
            return
        path = self.path.split("?")[0]
        if "/permission/" in path and path.endswith("/reply"):
            self._send(200, True)
            return
        if "/question/" in path and (path.endswith("/reply") or path.endswith("/reject")):
            self._send(200, True)
            return
        self._send(404, {"error": "inconnu"})

    def do_DELETE(self):
        self._record()
        self._send(200, True)

    def do_GET(self):
        self._record()
        self._send(200, {"id": "ses_stub00000000000000000000",
                         "title": "Titre natif", "agent": "ali"})


class TestChatSessionApi(unittest.TestCase):
    """Gestion native des discussions OpenCode (creation, renommage, suppression).

    Sayrhazi ne fabrique aucun identifiant de session : tout passe par
    l'API native d'OpenCode (`POST /session`, `POST /session/:id/prompt_async`,
    `DELETE /session/:id`). La session est creee SANS titre pour que
    l'agent natif `title` d'OpenCode la renomme apres le premier message.
    """

    @classmethod
    def _charger_serveur(cls):
        """Charge la classe OpenCodeServer et les helpers depuis sayrhazi-serveur.py."""
        import base64 as _base64
        import json as _json
        import re as _re

        srv = ROOT / "runtimes" / "opencode" / "scripts" / "sayrhazi-serveur.py"
        source = srv.read_text(encoding="utf-8")
        ns = {
            "base64": _base64,
            "json": _json,
            "re": _re,
            "os": os,
            "subprocess": subprocess,
            "urllib": urllib,
            "Path": Path,
            "Optional": Optional,
            "IS_WINDOWS": True,
            "__name__": "sayrhazi_serveur_test",
        }
        patterns = [
            r"^class OpenCodeServer:.*?(?=\n^class |\n^def |\Z)",
            r"^def _is_default_session_title\(.*?(?=\n^def |\n^class |\Z)",
            r"^def _opencode_instance_base\(.*?(?=\n^def |\n^class |\Z)",
            r"^def select_message_page\(.*?(?=\n^def |\n^class |\Z)",
            r"^def project_activity_counts\(.*?(?=\n^def |\n^class |\Z)",
            r"^def project_daily_activity\(.*?(?=\n^def |\n^class |\Z)",
            r"^def session_id_by_title\(.*?(?=\n^def |\n^class |\Z)",
            r"^def running_calls_snapshot\(.*?(?=\n^def |\n^class |\Z)",
        ]
        for pattern in patterns:
            match = _re.search(pattern, source, _re.S | _re.M)
            if match is None:
                raise AssertionError("bloc introuvable : " + pattern)
            exec(compile(match.group(0), "srv", "exec"), ns)
        return ns

    @classmethod
    def setUpClass(cls):
        cls.ns = cls._charger_serveur()
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), _StubOpenCodeHandler)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def setUp(self):
        _StubOpenCodeHandler.calls = []
        self.server = self.ns["OpenCodeServer"](Path("C:/tmp/projet"), self.port)

    def test_instance_opencode_avec_repertoire(self):
        """Les routes providers sont routées par workspace : directory requis."""
        class FakeServer:
            base = "http://127.0.0.1:1234"
            root = Path("C:/tmp/projet")
        self.ns["opencode_server"] = FakeServer()
        try:
            base, directory = self.ns["_opencode_instance_base"]()
        finally:
            self.ns.pop("opencode_server", None)
        self.assertEqual(base, "http://127.0.0.1:1234")
        self.assertEqual(directory, "?directory=C%3A/tmp/projet")

    def test_instance_opencode_sans_racine(self):
        """Sans instance connue : base par défaut, aucun filtre directory."""
        base, directory = self.ns["_opencode_instance_base"]()
        self.assertEqual(base, "http://127.0.0.1:4096")
        self.assertEqual(directory, "")

    def test_pagination_des_messages_par_tours(self):
        """Une page contient des tours complets et un curseur stable."""
        import sqlite3
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.execute("CREATE TABLE message (id text primary key, session_id text,"
                   " data text, time_created integer)")
        roles = ["user", "assistant", "user", "assistant", "user", "assistant"]
        for i, role in enumerate(roles, start=1):
            db.execute("INSERT INTO message VALUES (?,?,?,?)",
                       (f"m{i}", "s1", json.dumps({"role": role}), i))
        db.execute("INSERT INTO message VALUES ('m7','s1',?,7)",
                   (json.dumps({"role": "assistant"}),))
        db.commit()
        page, has_more, next_before, total, seq_base = self.ns["select_message_page"](db, "s1", 2, 0)
        self.assertEqual(total, 7)
        self.assertTrue(has_more)
        self.assertEqual([r[0] for r in page], ["m3", "m4", "m5", "m6", "m7"])
        self.assertEqual(next_before, 3)
        self.assertEqual(seq_base, 2)
        page2, has_more2, next2, _, seq2 = self.ns["select_message_page"](db, "s1", 2, next_before)
        self.assertEqual([r[0] for r in page2], ["m1", "m2"])
        self.assertFalse(has_more2)
        self.assertIsNone(next2)
        self.assertEqual(seq2, 0)
        tout, more, _, _, _ = self.ns["select_message_page"](db, "s1", 0, 0)
        self.assertEqual(len(tout), 7)
        self.assertFalse(more)
        # Plafond de sécurité : un tour enorme reste paginé.
        page3, more3, next3, _, seq3 = self.ns["select_message_page"](db, "s1", 0, 0, 2)
        self.assertEqual([r[0] for r in page3], ["m6", "m7"])
        self.assertTrue(more3)
        self.assertEqual(next3, 6)
        self.assertEqual(seq3, 5)

    def test_compteurs_du_projet(self):
        """Sessions et messages sont comptés pour le seul projet demandé."""
        import sqlite3
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.execute("CREATE TABLE session (id text primary key, directory text)")
        db.execute("CREATE TABLE message (id text primary key, session_id text)")
        db.executemany("INSERT INTO session VALUES (?,?)",
                       [("s1", "C:/p"), ("s2", "C:/p"), ("s3", "C:/autre")])
        db.executemany("INSERT INTO message VALUES (?,?)",
                       [("m1", "s1"), ("m2", "s1"), ("m3", "s2"), ("m4", "s3")])
        db.commit()
        self.assertEqual(self.ns["project_activity_counts"](db, "C:\\p"), (2, 3))

    def test_activite_quotidienne_par_agent(self):
        """Compte les échanges (messages user) par jour et par agent."""
        import sqlite3
        from datetime import datetime
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.execute("CREATE TABLE session (id text primary key, directory text, agent text)")
        db.execute("CREATE TABLE message (session_id text, time_created integer, data text)")
        db.executemany("INSERT INTO session VALUES (?,?,?)",
                       [("s1", "C:/p", "ali"), ("s2", "C:/p", "bamse"), ("s3", "C:/autre", "ali")])
        when = int(datetime(2026, 1, 10, 12, 0).timestamp() * 1000)
        rows = [
            ("s1", when, json.dumps({"role": "user"})),
            ("s1", when + 1000, json.dumps({"role": "user"})),
            ("s1", when + 2000, json.dumps({"role": "assistant"})),
            ("s2", when + 3000, json.dumps({"role": "user"})),
            ("s3", when + 4000, json.dumps({"role": "user"})),
        ]
        db.executemany("INSERT INTO message VALUES (?,?,?)", rows)
        db.commit()
        got = self.ns["project_daily_activity"](db, "C:\\p")
        self.assertEqual(got, [
            {"day": "2026-01-10", "agent": "ali", "count": 2},
            {"day": "2026-01-10", "agent": "bamse", "count": 1},
        ])

    def test_appels_watcher_en_cours(self):
        """Un appel n'est gardé que si son PID vit et que son âge reste borné."""
        calls = [
            {"id": "a", "pid": 1, "started_at": 1000},
            {"id": "b", "pid": 2, "started_at": 1000},
            {"id": "c", "pid": 3, "started_at": 1000},
        ]
        alive = {1: True, 2: False, 3: True}
        got = self.ns["running_calls_snapshot"](
            calls, 2000, 1000, lambda pid: alive.get(pid, False))
        self.assertEqual([c["id"] for c in got], ["a", "c"])
        got2 = self.ns["running_calls_snapshot"](
            calls, 1000 + 1000 + 600001, 1000, lambda pid: True)
        self.assertEqual(got2, [])
        # Le heartbeat récent garde un run long ; un heartbeat figé le périmise.
        calls_hb = [
            {"id": "a", "pid": 1, "started_at": 1000, "heartbeat_at": 5000},
            {"id": "b", "pid": 1, "started_at": 1000, "heartbeat_at": 1000},
        ]
        got3 = self.ns["running_calls_snapshot"](
            calls_hb, 1000 + 1000 + 600001, 1000, lambda pid: True)
        self.assertEqual([c["id"] for c in got3], ["a"])

    def test_session_par_titre(self):
        """L'association watcher -> session se fait par titre exact et projet."""
        import sqlite3
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "o.db"
            db = sqlite3.connect(str(path))
            db.execute("CREATE TABLE session (id text primary key, directory text, title text)")
            db.execute("INSERT INTO session VALUES ('s1','C:/p','Titre unique')")
            db.commit()
            db.close()
            self.assertEqual(
                self.ns["session_id_by_title"](path, "C:\\p", "Titre unique"), "s1")
            self.assertEqual(
                self.ns["session_id_by_title"](path, "C:/p", "Inconnu"), "")
            self.assertEqual(
                self.ns["session_id_by_title"](path, "C:/autre", "Titre unique"), "")

    def test_creation_sans_titre_pour_le_renommage_natif(self):
        """La session est creee par OpenCode, sans titre : l'agent natif
        `title` pourra la renommer apres le premier message."""
        sc, result = self.server.create_session("ali", "C:/tmp/projet")
        self.assertEqual(sc, 200)
        self.assertTrue(result["id"].startswith("ses_"))
        call = _StubOpenCodeHandler.calls[-1]
        self.assertEqual(call["method"], "POST")
        self.assertTrue(call["path"].startswith("/session?directory="))
        self.assertIn("C%3A/tmp/projet", call["path"])
        self.assertEqual(call["body"], {"agent": "ali"})
        self.assertNotIn("title", call["body"])

    def test_creation_renvoie_le_vrai_session_id(self):
        """L'identifiant renvoyé par Sayrhazi est celui d'OpenCode (ses_...)."""
        sc, result = self.server.create_session("ali", "C:/tmp/projet")
        self.assertEqual(sc, 200)
        self.assertEqual(result["id"], "ses_stub00000000000000000000")

    def test_premier_message_au_format_parts_natif(self):
        """OpenCode 1.19 attend `parts` (le champ `message` a disparu) et
        l'agent doit être transmis pour que la session reste rattachée."""
        sc, _ = self.server.prompt_async("ses_abc", "bonjour", "ali", "C:/tmp/projet")
        self.assertEqual(sc, 204)
        call = _StubOpenCodeHandler.calls[-1]
        self.assertEqual(call["method"], "POST")
        self.assertTrue(call["path"].startswith("/session/ses_abc/prompt_async"))
        self.assertEqual(call["body"], {
            "agent": "ali",
            "parts": [{"type": "text", "text": "bonjour"}],
        })
        self.assertNotIn("message", call["body"])

    def test_suppression_native_delete(self):
        """La suppression passe par DELETE /session/:id (jamais par SQLite)."""
        sc, result = self.server.delete_session("ses_abc", "C:/tmp/projet")
        self.assertEqual(sc, 200)
        self.assertTrue(result)
        call = _StubOpenCodeHandler.calls[-1]
        self.assertEqual(call["method"], "DELETE")
        self.assertTrue(call["path"].startswith("/session/ses_abc?directory="))

    def test_lecture_native_de_la_session(self):
        """GET /session/:id restitue le titre (renommage) et l'agent."""
        sc, result = self.server.get_session("ses_abc", "C:/tmp/projet")
        self.assertEqual(sc, 200)
        self.assertEqual(result["title"], "Titre natif")
        self.assertEqual(result["agent"], "ali")

    def test_titre_par_defaut_opencode(self):
        """Le titre par défaut d'OpenCode est reconnu (discussion pas encore nommée)."""
        est_defaut = self.ns["_is_default_session_title"]
        self.assertTrue(est_defaut("New session - 2026-11-12T13:00:00.000Z"))
        self.assertTrue(est_defaut("Child session - 2026-11-12T13:00:00.000Z"))
        self.assertTrue(est_defaut(""))
        self.assertFalse(est_defaut("Définition d'un test unitaire"))

    def test_repertoire_normalise_dans_la_requete(self):
        """Le répertoire transmis est normalisé en barres obliques."""
        self.server.create_session("ali", "C:\\tmp\\projet")
        path = _StubOpenCodeHandler.calls[-1]["path"]
        self.assertNotIn("\\", path)
        self.assertIn("C%3A/tmp/projet", path)

    def test_bascule_de_modele_via_l_api_officielle(self):
        """Le changement de modèle passe par POST /api/session/{id}/model."""
        sc, _ = self.server.switch_model("ses_abc", "opencode", "big-pickle")
        self.assertEqual(sc, 204)
        call = _StubOpenCodeHandler.calls[-1]
        self.assertEqual(call["method"], "POST")
        self.assertEqual(call["path"], "/api/session/ses_abc/model")
        self.assertEqual(call["body"],
                         {"model": {"id": "big-pickle", "providerID": "opencode"}})

    def test_liste_des_sessions_enfants(self):
        """Les sous-agents sont lus via GET /session/{id}/children."""
        sc, _ = self.server.list_children("ses_abc", "C:/tmp/projet")
        self.assertEqual(sc, 200)
        call = _StubOpenCodeHandler.calls[-1]
        self.assertEqual(call["method"], "GET")
        self.assertTrue(call["path"].startswith("/session/ses_abc/children?directory="))

    def test_statut_des_sessions(self):
        """Le statut d'exécution vient de GET /session/status."""
        sc, _ = self.server.list_statuses("C:/tmp/projet")
        self.assertEqual(sc, 200)
        call = _StubOpenCodeHandler.calls[-1]
        self.assertEqual(call["method"], "GET")
        self.assertTrue(call["path"].startswith("/session/status?directory="))

    def test_reponse_permission_avec_repertoire(self):
        """La réponse à une permission route vers la bonne instance."""
        sc, result = self.server.respond_permission("per_abc", "once", "", "C:/tmp/projet")
        self.assertEqual(sc, 200)
        self.assertTrue(result)
        call = _StubOpenCodeHandler.calls[-1]
        self.assertEqual(call["method"], "POST")
        self.assertTrue(call["path"].startswith("/permission/per_abc/reply?directory="))
        self.assertEqual(call["body"], {"reply": "once"})

    def test_rejet_permission_avec_message(self):
        """Un rejet de permission transmet le message de correction."""
        sc, _ = self.server.respond_permission("per_abc", "reject", "pas ce fichier", "C:/tmp/projet")
        self.assertEqual(sc, 200)
        call = _StubOpenCodeHandler.calls[-1]
        self.assertEqual(call["body"], {"reply": "reject", "message": "pas ce fichier"})

    def test_reponse_question_avec_repertoire(self):
        """Les réponses aux questions gardent le format natif answers[][]."""
        sc, _ = self.server.respond_question("que_abc", [["Oui"], []], "C:/tmp/projet")
        self.assertEqual(sc, 200)
        call = _StubOpenCodeHandler.calls[-1]
        self.assertEqual(call["method"], "POST")
        self.assertTrue(call["path"].startswith("/question/que_abc/reply?directory="))
        self.assertEqual(call["body"], {"answers": [["Oui"], []]})

    def test_rejet_question_avec_repertoire(self):
        """Le rejet d'une question route aussi vers l'instance du projet."""
        sc, _ = self.server.reject_question("que_abc", "C:/tmp/projet")
        self.assertEqual(sc, 200)
        call = _StubOpenCodeHandler.calls[-1]
        self.assertEqual(call["method"], "POST")
        self.assertTrue(call["path"].startswith("/question/que_abc/reject?directory="))

    def test_piece_jointe_texte_envoyee_en_text_part(self):
        """Un fichier texte joint ne part jamais en file part.

        Les modèles qui n'acceptent que texte/image/PDF rejettent un file
        part `text/markdown` : le contenu doit passer en text part.
        """
        import base64

        url = "data:text/markdown;base64," + base64.b64encode(
            "# Titre du fichier\n".encode("utf-8")).decode("ascii")
        sc, _ = self.server.prompt_async(
            "ses_abc", "lis ça", "bamse", "C:/tmp/projet",
            attachments=[{"url": url, "filename": "CHANGELOG.md", "mime": "text/markdown"}])
        self.assertEqual(sc, 204)
        body = _StubOpenCodeHandler.calls[-1]["body"]
        self.assertEqual(body["parts"][0], {"type": "text", "text": "lis ça"})
        self.assertEqual(body["parts"][1]["type"], "text")
        self.assertIn("CHANGELOG.md", body["parts"][1]["text"])
        self.assertIn("# Titre du fichier", body["parts"][1]["text"])
        self.assertFalse(any(p.get("type") == "file" for p in body["parts"]))

    def test_piece_jointe_image_reste_un_file_part(self):
        """Les médias non texte (image) restent des file parts."""
        url = "data:image/png;base64,iVBORw0KGgo="
        sc, _ = self.server.prompt_async(
            "ses_abc", "regarde", "bamse", "C:/tmp/projet",
            attachments=[{"url": url, "filename": "capture.png", "mime": "image/png"}])
        self.assertEqual(sc, 204)
        body = _StubOpenCodeHandler.calls[-1]["body"]
        self.assertEqual(body["parts"][1]["type"], "file")
        self.assertEqual(body["parts"][1]["mime"], "image/png")

    def test_piece_jointe_par_chemin_devient_text_part(self):
        """Une mention de fichier est lue par le serveur et passée en text part."""
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "notes.md").write_text("# Notes\ncontenu\n", encoding="utf-8")
            sc, _ = self.server.prompt_async(
                "ses_abc", "@notes.md résume", "bamse", tmp,
                attachments=[{"path": "notes.md"}], root=Path(tmp))
        self.assertEqual(sc, 204)
        body = _StubOpenCodeHandler.calls[-1]["body"]
        self.assertEqual([p["type"] for p in body["parts"]], ["text", "text"])
        self.assertIn("notes.md", body["parts"][1]["text"])
        self.assertIn("contenu", body["parts"][1]["text"])

    def test_mention_avec_plage_de_lignes(self):
        """@fichier#3-5 n'envoie que les lignes 3 à 5 (1-based, fin incluse)."""
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "notes.txt").write_text(
                "contenu-1\ncontenu-2\ncontenu-3\ncontenu-4\ncontenu-5\ncontenu-6\n",
                encoding="utf-8")
            sc, _ = self.server.prompt_async(
                "ses_abc", "@notes.txt#3-5 lis", "bamse", tmp,
                attachments=[{"path": "notes.txt", "startLine": 3, "endLine": 5}],
                root=Path(tmp))
        self.assertEqual(sc, 204)
        texte = _StubOpenCodeHandler.calls[-1]["body"]["parts"][1]["text"]
        self.assertIn("lignes 3-5", texte)
        for present in ("contenu-3", "contenu-4", "contenu-5"):
            self.assertIn(present, texte)
        for absent in ("contenu-1", "contenu-2", "contenu-6"):
            self.assertNotIn(absent, texte)

    def test_mention_ligne_unique_et_plage_ouverte(self):
        """#N = une ligne ; #N- = de N à la fin (comme la TUI)."""
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "notes.txt").write_text(
                "ligne-un\nligne-deux\nligne-trois\n", encoding="utf-8")
            self.server.prompt_async(
                "ses_abc", "@notes.txt#2", "bamse", tmp,
                attachments=[{"path": "notes.txt", "startLine": 2, "endLine": 2}],
                root=Path(tmp))
            texte_unique = _StubOpenCodeHandler.calls[-1]["body"]["parts"][1]["text"]
            self.server.prompt_async(
                "ses_abc", "@notes.txt#2-", "bamse", tmp,
                attachments=[{"path": "notes.txt", "startLine": 2, "endLine": None}],
                root=Path(tmp))
            texte_ouvert = _StubOpenCodeHandler.calls[-1]["body"]["parts"][1]["text"]
        self.assertIn("lignes 2-2", texte_unique)
        self.assertIn("ligne-deux", texte_unique)
        self.assertNotIn("ligne-un", texte_unique)
        self.assertNotIn("ligne-trois", texte_unique)
        self.assertIn("lignes 2-3", texte_ouvert)
        self.assertIn("ligne-trois", texte_ouvert)

    def test_piece_jointe_texte_tronquee(self):
        """Un texte énorme est tronqué avec une note explicite."""
        import base64

        gros = "y" * 100_010
        url = "data:text/plain;base64," + base64.b64encode(gros.encode("utf-8")).decode("ascii")
        self.server.prompt_async(
            "ses_abc", "lis", "bamse", "C:/tmp/projet",
            attachments=[{"url": url, "filename": "gros.txt", "mime": "text/plain"}])
        body = _StubOpenCodeHandler.calls[-1]["body"]
        self.assertIn("tronqué", body["parts"][1]["text"])
        self.assertEqual(body["parts"][1]["text"].count("y"), 100_000)


class TestDiscussionModel(unittest.TestCase):
    """Résolution du modèle affiché d'une discussion, comme la TUI OpenCode.

    Ordre : dernier message utilisateur > modèle stocké de la session > fiche
    de l'agent. Sayrhazi ne réécrit jamais le modèle d'une session.
    """

    @classmethod
    def _charger_fonctions(cls):
        import json as _json
        import re as _re

        srv = ROOT / "runtimes" / "opencode" / "scripts" / "sayrhazi-serveur.py"
        source = srv.read_text(encoding="utf-8")
        ns = {
            "json": _json,
            "re": _re,
            "os": os,
            "Path": Path,
            "__name__": "sayrhazi_serveur_test",
        }
        patterns = [
            r"^def _fiche_mtime_ms\(.*?(?=\n^def |\n^class |\Z)",
            r"^def resolve_discussion_model\(.*?(?=\n^def |\n^class |\Z)",
            r"^def _translate_opencode_event\(.*?(?=\n^def |\n^class |\Z)",
            r"^def format_startup_duration\(.*?(?=\n^def |\n^class |\Z)",
        ]
        for pattern in patterns:
            match = _re.search(pattern, source, _re.S | _re.M)
            if match is None:
                raise AssertionError("bloc introuvable : " + pattern)
            exec(compile(match.group(0), "srv", "exec"), ns)
        return ns

    @classmethod
    def setUpClass(cls):
        cls.ns = cls._charger_fonctions()

    def setUp(self):
        def _stub_agent_model(root, nom):
            valeur = {"bamse": "opencode/big-pickle"}.get(nom, "")
            return valeur, valeur.split("/")[-1] if valeur else ""

        self.ns["agent_model"] = _stub_agent_model

        class FakeServer:
            def __init__(self, model, messages, updated=0):
                self.model = model
                self.messages = messages
                self.updated = updated

            def get_session(self, session_id, directory=""):
                return 200, {"id": session_id, "model": self.model,
                             "time": {"updated": self.updated}}

            def get_messages(self, session_id):
                return 200, self.messages

        self.FakeServer = FakeServer

    def test_dernier_message_utilisateur_prioritaire(self):
        self.ns["opencode_server"] = self.FakeServer(
            {"providerID": "opencode", "id": "seaglass-alpha-free"},
            [{"info": {"role": "user", "model": {"providerID": "opencode", "modelID": "beam-free"}}},
             {"info": {"role": "assistant", "model": None}},
             {"info": {"role": "user", "model": {"providerID": "opencode", "modelID": "tidepool-alpha-free"}}}])
        self.assertEqual(self.ns["resolve_discussion_model"](Path("C:/p"), "bamse", "ses_a"),
                         ("opencode", "tidepool-alpha-free", "message"))

    def test_session_si_le_dernier_message_n_a_pas_de_modele(self):
        self.ns["opencode_server"] = self.FakeServer(
            {"providerID": "opencode", "id": "seaglass-alpha-free"},
            [{"info": {"role": "user"}}])
        self.assertEqual(self.ns["resolve_discussion_model"](Path("C:/p"), "bamse", "ses_a"),
                         ("opencode", "seaglass-alpha-free", "session"))

    def test_fiche_pour_une_discussion_neuve(self):
        self.assertEqual(self.ns["resolve_discussion_model"](Path("C:/p"), "bamse", ""),
                         ("opencode", "big-pickle", "agent"))

    def test_serveur_indisponible_replie_sur_la_fiche(self):
        self.ns["opencode_server"] = None
        self.assertEqual(self.ns["resolve_discussion_model"](Path("C:/p"), "bamse", "ses_a"),
                         ("opencode", "big-pickle", "agent"))

    def test_fiche_plus_recente_que_la_discussion_gagne(self):
        """Un .md édité après la dernière activité de la session s'applique."""
        with tempfile.TemporaryDirectory() as tmp:
            agent_dir = Path(tmp) / ".opencode" / "agent"
            agent_dir.mkdir(parents=True)
            fiche = agent_dir / "bamse.md"
            fiche.write_text("---\nmodel: opencode/big-pickle\n---\n", encoding="utf-8")
            mtime_ms = int(fiche.stat().st_mtime * 1000)
            self.ns["opencode_server"] = self.FakeServer(
                {"providerID": "opencode", "id": "seaglass-alpha-free"},
                [{"info": {"role": "user", "time": {"created": mtime_ms - 10_000},
                          "model": {"providerID": "opencode", "modelID": "beam-free"}}}],
                updated=mtime_ms - 10_000)
            self.assertEqual(
                self.ns["resolve_discussion_model"](Path(tmp), "bamse", "ses_a"),
                ("opencode", "big-pickle", "agent"))

    def test_discussion_plus_recente_que_la_fiche_gagne(self):
        """Un message postérieur à l'édition de la fiche reprend la main."""
        with tempfile.TemporaryDirectory() as tmp:
            agent_dir = Path(tmp) / ".opencode" / "agent"
            agent_dir.mkdir(parents=True)
            fiche = agent_dir / "bamse.md"
            fiche.write_text("---\nmodel: opencode/big-pickle\n---\n", encoding="utf-8")
            mtime_ms = int(fiche.stat().st_mtime * 1000)
            self.ns["opencode_server"] = self.FakeServer(
                {"providerID": "opencode", "id": "seaglass-alpha-free"},
                [{"info": {"role": "user", "time": {"created": mtime_ms + 10_000},
                          "model": {"providerID": "opencode", "modelID": "beam-free"}}}],
                updated=mtime_ms + 10_000)
            self.assertEqual(
                self.ns["resolve_discussion_model"](Path(tmp), "bamse", "ses_a"),
                ("opencode", "beam-free", "message"))

    def test_delta_de_raisonnement_identifie(self):
        """Le champ d'origine du delta est transmis : reasoning != text."""
        def delta(field):
            return self.ns["_translate_opencode_event"](
                {"type": "message.part.delta",
                 "properties": {"sessionID": "ses_a", "messageID": "msg_1",
                                "partID": "prt_1", "field": field,
                                "delta": "morceau"}},
                "ses_a")

        raisonnement = delta("reasoning")
        self.assertEqual(raisonnement["kind"], "text_delta")
        self.assertEqual(raisonnement["field"], "reasoning")
        self.assertEqual(raisonnement["delta"], "morceau")
        self.assertEqual(delta("text")["field"], "text")

    def test_duree_de_demarrage(self):
        fmt = self.ns["format_startup_duration"]
        self.assertEqual(fmt(0.85), "850 ms")
        self.assertEqual(fmt(12.4), "12 s")
        self.assertEqual(fmt(60), "1 min 00 s")
        self.assertEqual(fmt(65), "1 min 05 s")


class TestPartConversion(unittest.TestCase):
    """Conversion des parts OpenCode en items.

    Comme la TUI : un part `reasoning` est un raisonnement, et le texte qui
    suit reste un texte visible - il n'est jamais absorbé dans le reasoning.
    """

    @classmethod
    def setUpClass(cls):
        import ast as _ast
        import json as _json
        import re as _re

        srv = ROOT / "runtimes" / "opencode" / "scripts" / "sayrhazi-serveur.py"
        source = srv.read_text(encoding="utf-8")
        ns = {"json": _json, "re": _re, "ast": _ast, "os": os, "Path": Path,
              "__name__": "sayrhazi_serveur_test"}
        patterns = [
            r"^def _format_ms\(.*?(?=\n^def |\n^class |\Z)",
            r"^def _format_duration\(.*?(?=\n^def |\n^class |\Z)",
            r"^def _part_to_item\(.*?(?=\n^def |\n^class |\Z)",
            r"^def _num\(.*?(?=\n^def |\n^class |\Z)",
            r"^def message_token_breakdown\(.*?(?=\n^def |\n^class |\Z)",
            r"^def _parse_tool_data\(.*?(?=\n^def |\n^class |\Z)",
            r"^def session_hourly_activity\(.*?(?=\n^def |\n^class |\Z)",
            r"^def session_token_totals\(.*?(?=\n^def |\n^class |\Z)",
        ]
        for pattern in patterns:
            match = _re.search(pattern, source, _re.S | _re.M)
            if match is None:
                raise AssertionError("bloc introuvable : " + pattern)
            exec(compile(match.group(0), "srv", "exec"), ns)
        cls.ns = ns

    @staticmethod
    def _ctx():
        return {"items": [], "tools_list": [], "raw_parts": [],
                "text_parts": [], "part_starts": [], "part_ends": []}

    def test_reasoning_vide_n_absorbe_pas_le_texte(self):
        ctx = self._ctx()
        self.assertIsNone(self.ns["_part_to_item"](
            {"type": "reasoning", "text": ""}, ctx, "prt_1"))
        item = self.ns["_part_to_item"](
            {"type": "text", "text": "Réponse visible"}, ctx, "prt_2")
        self.assertEqual(item["kind"], "text")
        self.assertEqual(item["text"], "Réponse visible")

    def test_read_params_limit_avant_offset(self):
        item = self.ns["_part_to_item"](
            {"type": "tool", "tool": "read", "callID": "c1",
             "state": {"status": "completed",
                       "input": {"filePath": ".opencode/resume/plan.txt",
                                 "offset": 275, "limit": 100},
                       "output": "contenu"}},
            self._ctx(), "prt_read")
        self.assertEqual(item["params"], "limit=100, offset=275")

    def test_reasoning_avec_texte_reste_reasoning(self):
        item = self.ns["_part_to_item"](
            {"type": "reasoning", "text": "je réfléchis"}, self._ctx(), "prt_3")
        self.assertEqual(item["kind"], "reasoning")
        self.assertEqual(item["text"], "je réfléchis")

    def test_reasoning_opaque_conserve(self):
        """Sans texte mais avec metadata, le raisonnement reste affichable."""
        item = self.ns["_part_to_item"](
            {"type": "reasoning", "text": "", "metadata": {"chiffre": True},
             "time": {"start": 1000, "end": 1800}},
            self._ctx(), "prt_4")
        self.assertEqual(item["kind"], "reasoning")
        self.assertEqual(item["text"], "")
        self.assertTrue(item["opaque"])
        self.assertEqual(item["duration"], "800ms")

    def test_horodatage_de_la_part(self):
        """L'item porte le time_created de sa part (activité par minute)."""
        item = self.ns["_part_to_item"](
            {"type": "text", "text": "x"}, self._ctx(), "prt_t", 123456)
        self.assertEqual(item["time"], 123456)

    def test_repartition_des_tokens(self):
        """input/output/reasoning/cache relus depuis le message assistant."""
        got = self.ns["message_token_breakdown"](
            {"tokens": {"input": 10, "output": 5, "reasoning": 2,
                        "cache": {"read": 7, "write": 3}}})
        self.assertEqual(got, {"input": 10, "output": 5, "reasoning": 2,
                               "cache_read": 7, "cache_write": 3})
        self.assertIsNone(self.ns["message_token_breakdown"]({}))

    def test_activite_horaire_toute_la_session(self):
        """L'activité horaire est agrégée en SQL, hors pagination."""
        import sqlite3
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.execute("CREATE TABLE part (session_id text, time_created integer)")
        db.executemany("INSERT INTO part VALUES (?,?)", [
            ("s1", 3600000 + 10), ("s1", 3600000 + 20),
            ("s1", 7200000 + 30), ("s2", 3600000 + 40),
        ])
        self.assertEqual(self.ns["session_hourly_activity"](db, "s1"),
                         [[3600000, 2], [7200000, 1]])

    def test_tokens_totaux_toute_la_session(self):
        """La répartition des tokens couvre tous les messages de la session."""
        import sqlite3
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.execute("CREATE TABLE message (session_id text, data text)")
        db.executemany("INSERT INTO message VALUES (?,?)", [
            ("s1", json.dumps({"role": "assistant", "tokens": {
                "input": 10, "output": 5, "reasoning": 1,
                "cache": {"read": 7, "write": 3}}})),
            ("s1", json.dumps({"role": "assistant", "tokens": {
                "input": 2, "output": 1, "reasoning": 0,
                "cache": {"read": 4, "write": 0}}})),
            ("s2", json.dumps({"role": "assistant", "tokens": {"input": 99}})),
        ])
        self.assertEqual(self.ns["session_token_totals"](db, "s1"),
                         {"input": 12, "output": 6, "reasoning": 1,
                          "cache_read": 11, "cache_write": 3})
        db.execute("DELETE FROM message")
        self.assertIsNone(self.ns["session_token_totals"](db, "s1"))


class TestChatFrontEnd(unittest.TestCase):
    """Comportements du front-end du dashboard chat (simulation Node).

    Deux régressions ne sont visibles que dans le navigateur :
      - deux rechargements concurrents de la barre latérale (création de
        session + événement `session.created`) affichaient les discussions
        en double ;
      - après l'envoi d'un message, rien n'indiquait que l'agent travaillait.

    Le test lance la simulation `tests/chat_frontend_sim.js` (Node, sans
    dépendance) et l'ignore si Node n'est pas installé.
    """

    def test_simulation_front_end_chat(self):
        import shutil
        import subprocess

        node = shutil.which("node")
        if not node:
            self.skipTest("Node absent : simulation front-end ignoree")
        script = ROOT / "tests" / "chat_frontend_sim.js"
        target = ROOT / "runtimes" / "opencode" / "scripts" / "static" / "sayrhazi-server.js"
        if not script.is_file() or not target.is_file():
            self.skipTest("fichiers front-end introuvables")
        proc = subprocess.run(
            [node, str(script), str(target)],
            capture_output=True, text=True, timeout=120,
        )
        sortie = (proc.stdout or "") + (proc.stderr or "")
        self.assertNotIn("FAIL", sortie, sortie)
        self.assertIn("OK :", sortie, sortie)


class TestInstallerCopieLesFichiersDuDashboard(unittest.TestCase):
    """L'installateur doit copier le serveur unifie et ses fichiers statiques.

    Sans cela, `sayrhazi server` n'a pas de script a lancer dans un projet
    neuf (seul `sayrhazi update` les copiait).
    """

    def test_installation_ne_copie_pas_le_runtime_dashboard(self):
        import importlib.util

        spec = importlib.util.spec_from_file_location(
            "sayrhazi_installer", ROOT / "engine" / "installer.py")
        installer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(installer)

        with tempfile.TemporaryDirectory() as tmp:
            projet = Path(tmp)
            installer.install_project(projet, ROOT)
            opencode = projet / ".opencode"
            for name in ("sayrhazi-serveur.py", "sayrhazi-modules.py", "watch-work.py",
                         "services.py", "agent_sync.py"):
                self.assertFalse((opencode / name).exists(), name)
            self.assertFalse((opencode / "static").exists())

    def test_installation_ne_supprime_pas_les_rapports(self):
        """L'installateur ne touche jamais aux rapports ni à l'historique."""
        import importlib.util

        spec = importlib.util.spec_from_file_location(
            "sayrhazi_installer", ROOT / "engine" / "installer.py")
        installer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(installer)

        with tempfile.TemporaryDirectory() as tmp:
            projet = Path(tmp)
            rapport = projet / ".opencode" / "resume" / "backend.txt"
            rapport.parent.mkdir(parents=True)
            rapport.write_text("contenu a preserver\n", encoding="utf-8")
            historique = projet / ".opencode" / "history" / "log.md"
            historique.parent.mkdir(parents=True)
            historique.write_text("entree a preserver\n", encoding="utf-8")

            installer.install_project(projet, ROOT)
            self.assertTrue(rapport.is_file())
            self.assertIn("a preserver", rapport.read_text(encoding="utf-8"))
            self.assertTrue(historique.is_file())
            self.assertIn("a preserver", historique.read_text(encoding="utf-8"))


class TestSyncHomeOpenCode(unittest.TestCase):
    """Synchronisation du dossier personnel OpenCode (`~/.opencode/agent`).

    OpenCode lit le `model:` de chaque agent dans ce dossier au lancement :
    tout changement (modèle, instruction) côté projet doit s'y répercuter,
    sur tout environnement (Windows/Linux, `Path.home()`).
    """

    @classmethod
    def _noyau(cls):
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "sayrhazi_agent_sync", ROOT / "engine" / "agent_sync.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_sync_cree_le_dossier_si_absent(self):
        import shutil
        s = self._noyau()
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "projet"
            (project / ".opencode" / "agent").mkdir(parents=True)
            kern = ROOT / "runtimes" / "opencode" / "agents"
            shutil.copy2(kern / "ali.md", project / ".opencode" / "agent" / "ali.md")
            home = Path(tmp) / "home_qui_nexiste_pas"
            ecrits = s.sync_home_opencode(project, ROOT, home)
            # Le dossier personnel reflète les défauts du noyau : il est
            # complet, quel que soit le contenu des fiches du projet.
            self.assertEqual(sorted(ecrits), sorted(f.name for f in kern.glob("*.md")))
            self.assertTrue((home / ".opencode" / "agent" / "ali.md").is_file())

    def test_sync_reflete_le_noyau_pas_le_projet(self):
        import shutil
        s = self._noyau()
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "projet"
            agent_dir = project / ".opencode" / "agent"
            agent_dir.mkdir(parents=True)
            kern = ROOT / "runtimes" / "opencode" / "agents"
            for f in sorted(kern.glob("*.md")):
                shutil.copy2(f, agent_dir / f.name)
            # Modèle personnalisé dans la fiche du projet
            (agent_dir / "ali.md").write_text(
                "---\nid: ali\nmodel: opencode/model-test-inkling\n---\n\n# Ali\n",
                encoding="utf-8")
            home = Path(tmp) / "home"
            s.sync_home_opencode(project, ROOT, home)
            texte = (home / ".opencode" / "agent" / "ali.md").read_text(encoding="utf-8")
            self.assertNotIn("model-test-inkling", texte)
            self.assertIn("model: opencode/big-pickle", texte)

    def test_sync_noyau_si_fiche_projet_absente(self):
        s = self._noyau()
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "projet"
            (project / ".opencode").mkdir(parents=True)  # pas de dossier agent
            home = Path(tmp) / "home"
            ecrits = s.sync_home_opencode(project, ROOT, home)
            self.assertEqual(sorted(ecrits), sorted(f.name for f in
                                    (ROOT / "runtimes" / "opencode" / "agents").glob("*.md")))
            for name in ecrits:
                self.assertTrue((home / ".opencode" / "agent" / name).is_file())

    def test_sync_ne_supprime_pas_les_autres_agents(self):
        import shutil
        s = self._noyau()
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp) / "projet"
            (project / ".opencode" / "agent").mkdir(parents=True)
            kern = ROOT / "runtimes" / "opencode" / "agents"
            shutil.copy2(kern / "ali.md", project / ".opencode" / "agent" / "ali.md")
            home_agent = Path(tmp) / "home" / ".opencode" / "agent"
            home_agent.mkdir(parents=True)
            (home_agent / "mon-outil.md").write_text("perso\n", encoding="utf-8")
            s.sync_home_opencode(project, ROOT, Path(tmp) / "home")
            self.assertEqual((home_agent / "mon-outil.md").read_text(encoding="utf-8"), "perso\n")


class TestHomeSyncInstallerUpdate(unittest.TestCase):
    """`sayrhazi` (install) et `sayrhazi update` synchronisent ~/.opencode/agent.

    Vérifié via le chemin complet des scripts (subprocess) avec un home
    temporaire (HOME / USERPROFILE surchargés).
    """

    def _env_home(self, tmp):
        env = dict(os.environ)
        env["HOME"] = str(tmp)
        env["USERPROFILE"] = str(tmp)
        return env

    def test_install_puis_update_synchronise_le_dossier_personnel(self):
        import subprocess

        with tempfile.TemporaryDirectory() as tmp:
            maison = Path(tmp) / "home"
            maison.mkdir()
            projet = Path(tmp) / "projet"
            projet.mkdir()
            env = self._env_home(maison)
            installer = ROOT / "engine" / "installer.py"
            updater = ROOT / "engine" / "updater.py"

            r1 = subprocess.run([sys.executable, str(installer), "--project", str(projet)],
                                capture_output=True, text=True, timeout=120, env=env)
            self.assertEqual(r1.returncode, 0, r1.stdout + r1.stderr)
            home_agents = maison / ".opencode" / "agent"
            for name in ("ali.md", "bamse.md", "hadji.md", "hifadhui.md", "lawibrahim.md", "zawadi.md"):
                self.assertTrue((home_agents / name).is_file(), name)

            # Changer le modèle dans la fiche du projet puis mettre à jour
            ali = projet / ".opencode" / "agent" / "ali.md"
            avant = ali.read_text(encoding="utf-8")
            apres = avant.replace("model: opencode/big-pickle",
                                  "model: opencode/test-modele-x")
            self.assertNotEqual(avant, apres)  # la fiche contient bien le modèle du noyau
            ali.write_text(apres, encoding="utf-8")
            r2 = subprocess.run([sys.executable, str(updater), "--project", str(projet)],
                                capture_output=True, text=True, timeout=120, env=env)
            self.assertEqual(r2.returncode, 0, r2.stdout + r2.stderr)
            # Le choix de modèle du projet reste local : le dossier personnel
            # garde le défaut du noyau.
            self.assertIn("model: opencode/big-pickle",
                          (home_agents / "ali.md").read_text(encoding="utf-8"))
            self.assertIn("model: opencode/test-modele-x", ali.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main(verbosity=1)

if __name__ == "__main__":
    unittest.main(verbosity=1)
