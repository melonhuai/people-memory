"""Quick checks. Run with:  py -m unittest discover tests
Uses a throwaway database folder so your real notes are never touched."""

import os
import tempfile
import unittest

os.environ["PM_DATA_DIR"] = tempfile.mkdtemp()
os.environ["PM_OLLAMA_URL"] = "http://127.0.0.1:1"   # force the rule-based fallback in tests

from people_memory import db                        # noqa: E402
from people_memory.app import app                   # noqa: E402
from people_memory.parser import (extract_affiliation_rules, extract_name_rules,  # noqa: E402
                                  read_match_answer)


class ParserTests(unittest.TestCase):
    def test_rules(self):
        self.assertEqual(extract_name_rules("met Sarah at the PDS mixer, pre-dent, loves matcha"), "Sarah")
        self.assertEqual(extract_name_rules("talked to jason about MCAT prep"), "Jason")
        self.assertEqual(extract_name_rules("Priya: wants to do derm"), "Priya")
        self.assertEqual(extract_name_rules("Met Sarah Chen at lab"), "Sarah Chen")
        self.assertIsNone(extract_name_rules("loves matcha"))
        # bug found in live testing: "met at PDS" used to give the name "At PDS"
        self.assertEqual(extract_name_rules("Quinn from UCSF wants ortho, met at PDS"), "Quinn")

    def test_affiliation_rules(self):
        self.assertEqual(extract_affiliation_rules("met Sarah at the PDS mixer", "Sarah"), "PDS")
        self.assertEqual(extract_affiliation_rules("Priya from UCSF dental", "Priya"), "UCSF")
        self.assertEqual(extract_affiliation_rules("lena works at Google", "Lena"), "Google")
        self.assertEqual(extract_affiliation_rules("zelda just got into UCSF", "Zelda"), "UCSF")
        self.assertIsNone(extract_affiliation_rules("met Omar at the career fair", "Omar"))
        self.assertIsNone(extract_affiliation_rules("talked to jason about MCAT prep", "Jason"))

    def test_extract_name_endpoint_returns_affiliation(self):
        r = app.test_client().post("/api/extract-name", json={"note": "met Sarah at the PDS mixer", "known": []})
        self.assertEqual(r.get_json(), {"name": "Sarah", "affiliation": "PDS", "method": "rules"})


class AutoFilingTests(unittest.TestCase):
    """The AI's answer is checked before we trust it: anything odd means 'not sure'."""
    CANDS = [{"id": 11, "name": "Sarah Chen", "affiliation": "PDS", "notes": ["pre-dent, loves matcha"]},
             {"id": 12, "name": "Sarah Kim", "affiliation": "UCSF", "notes": ["wants ortho"]}]

    def test_clear_match(self):
        r = read_match_answer({"match": 2, "sure": True, "evidence": "ucsf"}, self.CANDS, "sarah from ucsf")
        self.assertEqual((r["person_id"], r["sure"]), (12, True))

    def test_never_guesses(self):
        for bad in [{"match": 1, "sure": False}, {"match": 7, "sure": True}, {"match": "1", "sure": True},
                    {"match": True, "sure": True}, {"match": 1}, "nonsense", None,
                    {"match": 1, "sure": True},                              # no evidence given
                    {"match": 1, "sure": True, "evidence": "sarah"},         # first name only
                    {"match": 1, "sure": True, "evidence": "loves matcha"}]:  # not in this note
            r = read_match_answer(bad, self.CANDS, "had lunch with sarah today")
            self.assertFalse(r["sure"], bad)
            self.assertIsNone(r["person_id"], bad)

    def test_question_is_passed_on(self):
        r = read_match_answer({"match": None, "sure": False, "ask": "Sarah from PDS or UCSF?"}, self.CANDS, "sarah")
        self.assertEqual(r["question"], "Sarah from PDS or UCSF?")

    def test_new_person_name_must_be_in_note(self):
        r = read_match_answer({"match": 0, "sure": True, "name": "Sarah Lee"}, self.CANDS, "met Sarah Lee at lab")
        self.assertEqual((r["new_person"], r["name"]), (True, "Sarah Lee"))
        for made_up in ["Madeup Person", "Sarah Stanford", "Sarah"]:   # not written that way / no last name
            r = read_match_answer({"match": 0, "sure": True, "name": made_up}, self.CANDS,
                                  "met Sarah at the Stanford info session")
            self.assertFalse(r["sure"], made_up)

    def test_endpoint(self):
        client = app.test_client()
        self.assertEqual(client.post("/api/match-person", json={"note": "x"}).status_code, 400)
        # Ollama is switched off in tests, so the helper says so instead of guessing.
        r = client.post("/api/match-person", json={"note": "met sarah", "name": "Sarah",
                                                     "candidates": self.CANDS},
                        headers={"Origin": "https://people.example.dev"})
        self.assertEqual(r.status_code, 503)
        self.assertEqual(r.headers["Access-Control-Allow-Origin"], "https://people.example.dev")


class AppTests(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()

    def test_add_and_search(self):
        r = self.client.post("/add", data={"note": "met Sarah at the PDS mixer, pre-dent, loves matcha"})
        self.assertEqual(r.status_code, 302)
        self.client.post("/add", data={"note": "sarah got into UCSF!"})
        p = db.get_person(name="Sarah")
        self.assertEqual(len(p["notes"]), 2)   # same person, case-insensitive
        page = self.client.get("/?q=matcha").get_data(as_text=True)
        self.assertIn("Sarah", page)

    def test_api(self):
        r = self.client.post("/api/notes", json={"note": "met Omar at career fair"})
        self.assertEqual(r.status_code, 201)
        self.assertEqual(self.client.get("/api/people/omar").get_json()["name"], "Omar")

    def test_helper_cors(self):
        r = self.client.post("/api/extract-name", json={"note": "met Lena at lab", "known": []},
                             headers={"Origin": "https://people.example.dev"})
        self.assertEqual(r.get_json()["name"], "Lena")
        self.assertEqual(r.headers["Access-Control-Allow-Origin"], "https://people.example.dev")
        pre = self.client.options("/api/transcribe", headers={"Origin": "https://people.example.dev"})
        self.assertEqual(pre.status_code, 200)
        # Routes that touch your notes must NOT be open to other websites.
        r = self.client.get("/api/people", headers={"Origin": "https://evil.example"})
        self.assertNotIn("Access-Control-Allow-Origin", r.headers)

    def test_transcribe_needs_audio(self):
        self.assertEqual(self.client.post("/api/transcribe").status_code, 400)


if __name__ == "__main__":
    unittest.main()
