# PMC V13.2 — Mobile LAN Testing

## Network layout

The Windows laptop runs Firebase Emulator Suite and Firebase Hosting. iPhone Safari and Android Chrome access the site over the same trusted home Wi-Fi network.

## Ports

| Service | Port | Bind |
|---|---:|---|
| Hosting | 5500 | 0.0.0.0 |
| Functions | 5501 | 0.0.0.0 |
| Emulator Hub | 5502 | 127.0.0.1 |
| Emulator UI | 5503 | 127.0.0.1 |
| Firestore | 8580 | 0.0.0.0 |
| Authentication | 9599 | 0.0.0.0 |

Only the website and backend emulators are reachable from the local network. Hub/UI remain laptop-only.

## Laptop

- Local: `http://127.0.0.1:5500/student-portal.html`
- LAN self-check: `http://192.168.1.33:5500/student-portal.html` (replace IP if `ipconfig` shows a different Wi-Fi IPv4 address).

## iPhone / Android

1. Connect the phone to the same private Wi-Fi as the laptop. Avoid Guest Wi-Fi or client-isolated Wi-Fi.
2. Open Safari on iPhone or Chrome on Android.
3. Enter `http://192.168.1.33:5500/student-portal.html` (replace `192.168.1.33` if the laptop IP differs).
4. If Windows Defender Firewall prompts, permit the requested emulator processes on Private networks only. Do not permit Public networks.
5. Sign in with the disposable emulator test account.

## Why this works

`firebase-client.js` chooses the hostname used to serve the page. When the laptop opens `127.0.0.1`, Firebase SDKs connect to the local emulator. When a phone opens `192.168.1.33`, the Firebase SDKs connect to the laptop at `192.168.1.33` on the corresponding Auth, Firestore and Functions ports.

## Safety

- Use only a trusted private Wi-Fi LAN.
- Do not enable router port forwarding or expose these ports to the internet.
- Do not use real student data or production credentials.
- The Emulator Hub and Emulator UI intentionally remain accessible only from the laptop.
- All changes and accounts exist only in the disposable demo-project emulator.

## If the phone cannot open the website

1. Confirm the emulator command window reports all configured ports as started.
2. On the laptop, open the LAN self-check URL above.
3. Confirm phone and laptop are on the same non-guest Wi-Fi network.
4. Check the Windows network profile is Private and allow the emulator app through Windows Defender Firewall for Private networks only.
5. Recheck the laptop's current Wi-Fi IPv4 address with `ipconfig`.
