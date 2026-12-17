#!/usr/bin/env python3
"""Read-only validation of PMC production release configuration. Never deploys."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

def load(path):
    return json.loads((ROOT / path).read_text())

production = load("config/firebase.production.json")
staging = load("config/firebase.staging.json")
deploy = load("firebase.production.deploy.json")
staging_deploy = load("firebase.staging.deploy.json")
package = load("functions/package.json")
indexes = load("firestore.indexes.json")

assert production.get("environment") == "production"
assert production["firebaseConfig"].get("projectId") == "pandey-mathematics-classes"
assert production.get("functionsRegion") == "asia-south2"
assert staging.get("environment") == "staging"
assert staging["firebaseConfig"].get("projectId") == "pmc-staging-2014"
assert production["firebaseConfig"]["projectId"] != staging["firebaseConfig"]["projectId"]

for config in (deploy, staging_deploy):
    assert config["functions"]["source"] == "functions"
    assert config["functions"]["runtime"] == "nodejs22"
    assert config["firestore"]["rules"] == "firestore.rules"
    assert config["firestore"]["indexes"] == "firestore.indexes.json"

assert package["engines"]["node"] == "22"

expected = {
    ("quizzes", ("targetClass", "active", "quizMode")),
    ("exams", ("targetClass", "status")),
    ("commercialEntitlements", ("uid", "status")),
    ("examSessions", ("studentUid", "status")),
}
actual = set()
for index in indexes.get("indexes", []):
    actual.add((
        index["collectionGroup"],
        tuple(field["fieldPath"] for field in index["fields"]),
    ))
assert expected.issubset(actual), "One or more required release indexes are missing."

print("PASS: production project ID and environment are explicit.")
print("PASS: staging and production project IDs are distinct.")
print("PASS: both deploy configs point to the expected Functions, rules and indexes.")
print("PASS: Node.js runtime is 22.")
print("PASS: all four required composite indexes are present.")
print("READ-ONLY CHECK ONLY: no authentication, Firebase API call, or deployment was performed.")
