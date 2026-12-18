#!/usr/bin/env python3
"""Build PMC V13.3.2 from one canonical web source. This script never deploys."""
from __future__ import annotations
import argparse, hashlib, json, shutil, sys
from datetime import datetime, timezone
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
SOURCE=ROOT/'src'/'public'; CONFIG=ROOT/'config'; DIST=ROOT/'dist'
EXPECTED={'institute-admin.html','practice-admin.html','practice-dashboard.html','secure-exam-admin.html','secure-exam.html','student-login.html','student-portal.html','student-resources.html'}
def fail(message): raise SystemExit('BUILD ERROR: '+message)
def sha(path):
 h=hashlib.sha256()
 with path.open('rb') as f:
  for block in iter(lambda:f.read(1024*1024),b''): h.update(block)
 return h.hexdigest()
def env_module(profile):
 return ('// GENERATED FILE. Edit config/firebase.*.json, not this file.\n'
         f'export const environment = {json.dumps(profile["environment"])};\n'
         f'export const firebaseConfig = {json.dumps(profile["firebaseConfig"],indent=2)};\n'
         f'export const emulators = {json.dumps(profile.get("emulators",{}),indent=2)};\n'
         f'export const functionsRegion = {json.dumps(profile.get("functionsRegion","asia-south2"))};\n')
def validate_source():
 if not SOURCE.is_dir(): fail(f'Canonical source missing: {SOURCE}')
 for name in EXPECTED:
  p=SOURCE/name
  if not p.is_file(): fail(f'Missing expected page: {name}')
  text=p.read_text(errors='replace')
  if './js/firebase-client.js' not in text: fail(f'{name} does not use shared Firebase client')
  if any(x in text for x in ('initializeApp(','connectAuthEmulator(','connectFirestoreEmulator(','connectFunctionsEmulator(')):
   fail(f'{name} contains local Firebase initialization; use shared client')
 for p in SOURCE.rglob('*.html'):
  text=p.read_text(errors='replace')
  if 'demo-pmc-mathematics-test' in text or 'pandey-mathematics-classes.firebaseapp.com' in text:
   fail(f'Environment-specific Firebase configuration in HTML: {p.relative_to(SOURCE)}')
 if not (SOURCE/'js'/'firebase-client.js').is_file(): fail('Shared Firebase client missing')
 if not (SOURCE/'exam-player.html').is_file() or not (SOURCE/'js'/'exam-player.js').is_file(): fail('Dedicated CBT player missing')
def build(target,confirm,build_identity=None):
 if target=='production' and not confirm: fail('Production output requires --confirm-production-build; this does not authorize deployment.')
 validate_source(); profile=json.loads((CONFIG/f'firebase.{target}.json').read_text())
 if profile.get('environment')!=target: fail('Target Firebase profile mismatch')
 project=profile.get('firebaseConfig',{}).get('projectId')
 if not project: fail('Firebase project ID missing')
 if target=='emulator' and project!='demo-pmc-mathematics-test': fail('Emulator build must use the demo project')
 if target=='production' and project=='demo-pmc-mathematics-test': fail('Production build cannot use emulator project')
 if target=='staging' and project!='pmc-staging-2014': fail('Staging build must use the PMC staging project')
 if build_identity is None: build_identity=target
 if build_identity not in ('emulator','staging','production','production-preview'): fail('Unsupported build identity')
 if build_identity=='production-preview' and target!='production': fail('Production-preview identity requires production Firebase')
 if build_identity!=target and build_identity!='production-preview': fail('Build identity does not match Firebase target')
 output=DIST/target/'public'
 if output.exists(): shutil.rmtree(output)
 output.parent.mkdir(parents=True,exist_ok=True);shutil.copytree(SOURCE,output)
 (output/'js'/'firebase-env.js').write_text(env_module(profile))
 files=sorted(p for p in output.rglob('*') if p.is_file())
 manifest={'version':'13.3.2','target':target,'buildIdentity':build_identity,'firebaseProjectId':project,'builtAtUtc':datetime.now(timezone.utc).isoformat(),'sourceOfTruth':'src/public','fileCount':len(files),'files':{p.relative_to(output).as_posix():sha(p) for p in files},'deploymentPerformed':False}
 (DIST/target/'build-manifest.json').write_text(json.dumps(manifest,indent=2))
 print(f'Built PMC V13.3.2 Player/Admin ({build_identity})');print(f'Firebase project: {project}');print(f'Files: {len(files)}');print(f'Output: {output}');print('Deployment: NOT performed')
def main():
 ap=argparse.ArgumentParser();ap.add_argument('--target',choices=['emulator','staging','production'],default='emulator');ap.add_argument('--build-identity',choices=['emulator','staging','production','production-preview']);ap.add_argument('--confirm-production-build',action='store_true');a=ap.parse_args()
 try: build(a.target,a.confirm_production_build,a.build_identity)
 except (OSError,json.JSONDecodeError) as e: print(f'BUILD ERROR: {e}',file=sys.stderr);return 1
 return 0
if __name__=='__main__': raise SystemExit(main())
