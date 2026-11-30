# Windows Quick Start — PMC V13.2 Hotfix 5 Responsive Mobile LAN Test

1. Extract into a new folder such as `C:\PMC-V13.2-Alpha-Hotfix5-Mobile-LAN`.
2. Run `tools\START_EMULATORS_WINDOWS.bat`.
3. Keep the emulator command window open.
4. Laptop student: `http://127.0.0.1:5500/student-portal.html`
5. Laptop admin: `http://127.0.0.1:5500/admin-portal.html`
6. Phone student: `http://<laptop-Wi-Fi-IPv4>:5500/student-portal.html`
7. Phone admin: `http://<laptop-Wi-Fi-IPv4>:5500/admin-portal.html`
8. Emulator UI (laptop only): `http://127.0.0.1:5503`

Ports: Auth 9599, Firestore 8580, Functions 5501, Hosting 5500, Hub 5502, UI 5503.

The browser Firebase SDK derives Auth/Firestore/Functions host from the page hostname. The auth, Firestore, Functions and Hosting emulators bind to `0.0.0.0`; the Hub and UI remain loopback-only.

If Windows Firewall prompts, allow Private networks only. Never enable router port forwarding. Do not use Public/Guest Wi-Fi. No production deployment is performed.
