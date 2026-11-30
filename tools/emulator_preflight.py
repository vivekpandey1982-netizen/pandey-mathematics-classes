"""Static preflight for the V13.2 local emulator bundle; no emulator or production access."""
from html.parser import HTMLParser
from pathlib import Path
import json, re, sys
ROOT=Path(__file__).resolve().parents[1]; WEB=ROOT/'dist/emulator/public'; errors=[]
class PageParser(HTMLParser):
 def __init__(self): super().__init__(); self.refs=[]
 def handle_starttag(self,tag,attrs):
  a=dict(attrs); ref=a.get('href') if tag in ('a','link') else a.get('src')
  if ref:self.refs.append(ref)
pages=sorted(WEB.glob('*.html')) if WEB.exists() else []
if not pages:errors.append('No built HTML files found.')
for page in pages:
 text=page.read_text(encoding='utf-8',errors='replace'); parser=PageParser(); parser.feed(text)
 if 'pandey-mathematics-classes.firebaseapp.com' in text:errors.append(f'{page.name}: production Firebase profile leaked into emulator bundle')
 for ref in parser.refs:
  if ref.startswith(('http://','https://','mailto:','tel:','#','data:','javascript:')):continue
  dest=(page.parent/ref.split('#',1)[0].split('?',1)[0]).resolve()
  if not dest.exists():errors.append(f'{page.name}: missing local asset {ref}')
 # Local imports in inline module scripts resolve relative to the HTML page.
 for src in re.findall(r'\bfrom\s*[\'\"](\./[^\'\"]+)[\'\"]',text):
  if not (page.parent/src[2:]).exists():errors.append(f'{page.name}: missing module import {src}')
try:
 env=(WEB/'js/firebase-env.js').read_text(); client=(WEB/'js/firebase-client.js').read_text()
 if 'demo-pmc-mathematics-test' not in env:errors.append('Generated Firebase environment is not the demo project.')
 for marker in ('connectAuthEmulator','connectFirestoreEmulator','connectFunctionsEmulator'):
  if marker not in client:errors.append(f'Shared Firebase client missing {marker}.')
 emu=json.loads((ROOT/'config/firebase.emulator.json').read_text())
 for service,port in {'auth':9599,'firestore':8580,'functions':5501}.items():
  if emu.get('emulators',{}).get(service,{}).get('port')!=port:errors.append(f'Firebase profile port mismatch: {service}.')
 fb=json.loads((ROOT/'firebase.emulator.json').read_text())
 for service,port in {'auth':9599,'firestore':8580,'functions':5501,'hosting':5500,'hub':5502,'ui':5503}.items():
  if fb.get('emulators',{}).get(service,{}).get('port')!=port:errors.append(f'Firebase emulator port mismatch: {service}.')
 if fb.get('hosting',{}).get('public')!='dist/emulator/public':errors.append('Hosting target does not use built emulator output.')
 for service in ('auth','firestore','functions','hosting'):
  if fb.get('emulators',{}).get(service,{}).get('host')!='0.0.0.0':errors.append(f'{service} emulator is not bound for LAN access.')
 for service in ('hub','ui'):
  if fb.get('emulators',{}).get(service,{}).get('host')!='127.0.0.1':errors.append(f'{service} should remain loopback-only.')
 fn=json.loads((ROOT/'functions/package.json').read_text())
 if fn.get('engines',{}).get('node')!='22':errors.append('Functions runtime should be Node 22.')
 if not (WEB/'exam-player.html').exists():errors.append('Dedicated examination player missing from build.')
 review=(WEB/'secure-exam.html').read_text(encoding='utf-8',errors='replace') if (WEB/'secure-exam.html').exists() else ''
 if 'https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-mml-chtml.js' not in review:errors.append('Secure exam answer review MathJax loader missing.')
 if 'details.addEventListener("toggle"' not in review or 'typesetPromise([details])' not in review:errors.append('Secure exam answer review does not typeset when expanded.')
 if not (ROOT/'dist/emulator/build-manifest.json').exists():errors.append('Build manifest missing.')
except (OSError,json.JSONDecodeError) as exc:errors.append(f'Configuration/preflight could not be read: {exc}')
print(f'Built HTML pages checked: {len(pages)}')
if errors:
 print(f'FAILED: {len(errors)} issue(s)');[print(' - '+e) for e in errors];sys.exit(1)
print('PASSED: local HTML assets, module imports, Firebase profile and isolated ports are consistent.')
print('NOTE: this preflight does not start Firebase or prove runtime behaviour.')
