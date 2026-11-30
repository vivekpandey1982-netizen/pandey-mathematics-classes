"""Run Node syntax checks on external and inline JavaScript modules."""
from pathlib import Path
from html.parser import HTMLParser
import re, subprocess, tempfile, sys
R=Path(__file__).resolve().parents[1]; files=[]; errors=[]
for p in (R/'src/public').rglob('*.js'):
 result=subprocess.run(['node','--check',str(p)],capture_output=True,text=True)
 if result.returncode:errors.append((str(p.relative_to(R)),result.stderr))
for page in (R/'src/public').glob('*.html'):
 text=page.read_text(encoding='utf-8',errors='replace')
 for i,m in enumerate(re.finditer(r'<script\b([^>]*)>([\s\S]*?)</script\s*>',text,re.I)):
  attrs=m.group(1); body=m.group(2)
  if re.search(r'\bsrc\s*=',attrs,re.I):continue
  if not re.search(r'type\s*=\s*[\'\"]module[\'\"]',attrs,re.I):continue
  with tempfile.NamedTemporaryFile('w',suffix='.mjs',encoding='utf-8',delete=False) as f:
   f.write(body); name=f.name
  result=subprocess.run(['node','--check',name],capture_output=True,text=True)
  Path(name).unlink(missing_ok=True)
  if result.returncode:errors.append((f'{page.name} inline module #{i+1}',result.stderr))
print(f'External JS modules and inline JS modules scanned: {len(list((R/"src/public").rglob("*.js")))} external files plus HTML modules')
if errors:
 for name,detail in errors:print(f'FAIL {name}\n{detail}')
 sys.exit(1)
print('PASSED: all checked JavaScript modules parse successfully.')
