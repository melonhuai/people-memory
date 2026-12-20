"""cloud.py - talk to the Supabase cloud database from Python (used by the MCP server).

Supabase gives every project two web APIs:
  /auth/v1/...  sign in, get a token (a signed "I am Helen" pass, valid for 1 hour)
  /rest/v1/...  read/write tables and call database functions, sending that token
Because we send YOUR token, Row Level Security lets us see only your notes.

We use plain `requests` instead of the supabase Python package to keep dependencies small.
"""

import time

import requests


class CloudError(Exception):
    pass


class Cloud:
    def __init__(self, url, key, email, password):
        self.url = url.rstrip("/")
        self.key = key
        self.email = email
        self.password = password
        self.token = None
        self.expires = 0

    # ---- login ----
    def _login(self):
        r = requests.post(
            f"{self.url}/auth/v1/token", params={"grant_type": "password"},
            headers={"apikey": self.key},
            json={"email": self.email, "password": self.password}, timeout=30,
        )
        if r.status_code != 200:
            raise CloudError(f"Sign-in failed: {r.json().get('error_description') or r.text}")
        data = r.json()
        self.token = data["access_token"]
        self.expires = time.time() + int(data.get("expires_in", 3600)) - 60

    def _headers(self):
        if not self.token or time.time() > self.expires:
            self._login()
        return {"apikey": self.key, "Authorization": f"Bearer {self.token}"}

    def _call(self, method, path, **kw):
        r = requests.request(method, f"{self.url}/rest/v1/{path}", headers=self._headers(), timeout=30, **kw)
        if r.status_code >= 400:
            try:
                msg = r.json().get("message", r.text)
            except ValueError:
                msg = r.text
            raise CloudError(msg)
        return r.json() if r.content else None

    # ---- the three things the app does ----
    def search_people(self, query="", field="all"):
        """field: 'all', 'name' or 'affiliation'."""
        return self._call("POST", "rpc/search_people", json={"q": query, "field": field})

    def get_person(self, name):
        rows = self._call(
            "GET", "people",
            params={"select": "id,name,affiliation,notes(id,text,created_at)", "name": f"ilike.{name}",
                    "deleted_at": "is.null", "notes.deleted_at": "is.null",
                    "notes.order": "created_at.desc"},
        )
        return rows[0] if rows else None

    def add_note(self, name, text, affiliation=None):
        return self._call("POST", "rpc/add_note",
                          json={"p_name": name, "p_text": text, "p_affiliation": affiliation})
