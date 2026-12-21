"""Quick checks. Run with:  py -m unittest discover tests
Uses a throwaway database folder so your real notes are never touched."""

import os
import tempfile
import unittest

os.environ["PM_DATA_DIR"] = tempfile.mkdtemp()
os.environ["PM_OLLAMA_URL"] = "http://127.0.0.1:1"   # force the rule-based fallback in tests

from people_memory import db                        # noqa: E402
from people_memory.app import app                   # noqa: E402
from people_memory.parser import extract_affiliation_rules, extract_name_rules  # noqa: E402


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
