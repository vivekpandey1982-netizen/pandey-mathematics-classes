# Hotfix 10 — Desktop Viewport Stabilization

## Scope
Desktop/laptop CSS only, scoped to `(min-width:681px) and (pointer:fine)`.

## Change
- Constrain `.exam-main` and its direct panels to the available app viewport.
- Define the question card as four explicit grid rows: subject tabs, instruction, flexible scroll area, fixed 58px action toolbar.
- Keep `.question-scroll` independently scrollable with `min-height:0`.
- Prevent the action toolbar from shrinking or being absorbed into question content.
- Retain Hotfix 9 button colours and dimensions.

## Preserved
- Phone portrait CSS block copied unchanged from Hotfix 9.
- Phone landscape CSS block copied unchanged from Hotfix 9.
- `src/public/js/exam-player.js` unchanged.
- Firebase configuration, MathJax configuration and exam logic unchanged.

## Validation
Static JavaScript syntax, emulator preflight, HTML parsing, ZIP integrity, and source-diff checks are performed during packaging. Actual browser/device verification remains required at 100% zoom with both short and long questions.
