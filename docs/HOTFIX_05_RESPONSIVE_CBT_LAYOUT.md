# V13.2 Alpha — Hotfix 5: Responsive CBT Layout

## User-observed issues
- Laptop: long question content at 100% browser zoom can make the question area feel cramped; 90% zoom showed more content.
- iPhone: the short question rendered correctly, while a longer question caused visible clipping around the question heading/action area.
- The test question containing `\begin{enumerate}` displayed MathJax's `Unknown environment 'enumerate'` message. This is a separate unsupported-LaTeX-environment issue in the test input and is not treated as a responsive-layout defect.

## Changes
- Kept the existing question renderer, answer controls, grading and session logic unchanged.
- Added explicit small-viewport height fallbacks (`100vh`, `100svh`, `100dvh`).
- On narrow screens, made the question card a flex column so the question content is the independently scrollable region while the action row remains in the card layout.
- Reduced the mobile palette allocation from 34% to 24% (with a usable minimum) to provide more room to the question.
- Added touch scrolling and safer wrapping for long mathematical text/options.
- Kept palette legend and submit area accessible.

## Validation
- Emulator build completed using the demo project only.
- 15 generated HTML pages passed emulator asset/module preflight.
- JavaScript syntax validation passed.
- Source security/architecture checks passed 35/35.
- Firebase and Firestore JSON configuration parsed successfully.
- No Firebase deployment performed.

## Not yet verified
- Actual visual/browser behaviour on Windows, iPhone Safari and Android Chrome after this patch.
- The change is a targeted responsive-layout adjustment; it is not a claim that every question length/device size has been runtime-tested.
