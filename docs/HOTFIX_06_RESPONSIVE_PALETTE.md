# V13.2 Alpha — Hotfix 6: Responsive CBT Palette and Landscape Controls

## Scope
This is a separate test build based on Hotfix 5. Hotfix 5 remains unchanged.

## Changes in canonical source (`src/public`)
- Mobile portrait: the question panel keeps the existing independently scrollable question/option area and existing action controls. The palette is collapsed by default and opens as a full-width overlay panel above the bottom footer.
- Expanded portrait palette: five-column question grid, visible status legend, summary, and Submit Examination control.
- Mobile landscape (viewport width up to 850px and height up to 520px): retain a two-column question/palette layout. The four question action buttons are arranged in a compact two-by-two toolbar row so they remain in the question card's reserved footer area.
- Orientation changes do not intentionally reload the page; the palette is returned to its collapsed portrait state when entering the compact landscape layout.
- No changes were made to Firebase functions, grading, timer, answer persistence, session recovery, or MathJax configuration/renderer.

## Validation performed
- Emulator build generated from canonical `src/public` using the demo Firebase project.
- JavaScript syntax and JSON configuration checks are run as part of package validation.
- HTML structure and ZIP integrity are checked.

## Not yet verified
- Actual browser rendering on iPhone Safari and Android Chrome in both orientations.
- Visual fit of all four action buttons on every device size.
- Screen-reader behaviour of the expandable palette.

This package is for local testing only. No production build, Firebase deployment, hosting deployment, or live-data change is performed.
