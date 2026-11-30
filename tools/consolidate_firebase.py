from pathlib import Path
import re
ROOT=Path(__file__).resolve().parents[1]
PUB=ROOT/'src/public'
FILES=['institute-admin.html','practice-admin.html','practice-dashboard.html','secure-exam-admin.html','secure-exam.html','student-login.html','student-portal.html','student-resources.html']
MODULES={'firebase-auth.js':set(),'firebase-firestore.js':set(),'firebase-functions.js':set()}
REMOVE={'firebase-app.js':{'initializeApp'},'firebase-auth.js':{'getAuth','connectAuthEmulator'},'firebase-firestore.js':{'getFirestore','connectFirestoreEmulator'},'firebase-functions.js':{'getFunctions','connectFunctionsEmulator'}}
IMPORT_RE=re.compile(r'import\s*\{([\s\S]*?)\}\s*from\s*[\'\"]https://www\.gstatic\.com/firebasejs/13\.2\.0/(firebase-(?:app|auth|firestore|functions)\.js)[\'\"]\s*;',re.M)
for name in FILES:
    p=PUB/name; s=p.read_text(encoding='utf-8')
    used={k:set() for k in MODULES}
    def repl(m):
        names=[x.strip() for x in m.group(1).replace('\n',' ').split(',') if x.strip()]
        mod=m.group(2)
        for item in names:
            # no aliases exist in this source branch
            if item not in REMOVE.get(mod,set()):
                used.setdefault(mod,set()).add(item)
        return ''
    s=IMPORT_RE.sub(repl,s)
    # remove environment-specific config and initializers in all historical formatting variants
    s=re.sub(r'\bconst\s+firebaseConfig\s*=\s*\{[\s\S]*?\};\s*', '', s)
    s=re.sub(r'\bconst\s+app\s*=\s*initializeApp\([\s\S]*?\);\s*', '', s)
    s=re.sub(r'\bconst\s+auth\s*=\s*getAuth\(app\)\s*;\s*', '', s)
    s=re.sub(r'\bconst\s+db\s*=\s*getFirestore\(app\)\s*;\s*', '', s)
    s=re.sub(r'\bconst\s+functions\s*=\s*getFunctions\(app\s*,\s*[\'\"][^\'\"]+[\'\"]\)\s*;\s*', '', s)
    s=re.sub(r'connectAuthEmulator\(auth,[^;]*\);\s*', '', s)
    s=re.sub(r'connectFirestoreEmulator\(db,[^;]*\);\s*', '', s)
    s=re.sub(r'connectFunctionsEmulator\(functions,[^;]*\);\s*', '', s)
    prefix=['import { app, auth, db, functions } from "./js/firebase-client.js";']
    for mod, spec in [('firebase-auth.js','https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js'),('firebase-firestore.js','https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js'),('firebase-functions.js','https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js')]:
        if used.get(mod):
            prefix.append(f'import {{ {", ".join(sorted(used[mod]))} }} from "{spec}";')
    # prepend imports immediately after each module script opening; no other module scripts should contain Firebase setup
    marker='<script type="module">'
    if marker not in s:
        raise SystemExit(f'{name}: module script not found')
    s=s.replace(marker, marker+'\n'+'\n'.join(prefix)+'\n', 1)
    # add route guard to student-facing pages so active CBT takes precedence over normal sections
    if name in {'student-login.html','student-portal.html','practice-dashboard.html','student-resources.html'}:
        s=s.replace(marker, marker+'\nimport "./js/student-active-exam-guard.js";',1)
    p.write_text(s,encoding='utf-8')
