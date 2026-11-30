# V13.2 Alpha Hotfix 3 — CBT UI parity correction

## Source comparison

The V13.1.1 CBT implementation generated numbered palette buttons and attached click handlers that navigated directly to a selected question. Hotfix 2's player retained equivalent JavaScript generation and click handlers, but the compressed flex/grid sizing left too little height for the palette list. The question panel also reserved too much room for headings and controls, causing ordinary MCQ options to fall below the visible question area.

## Changes

- Palette card uses a flex-column structure: compact heading, candidate, legend, flexible numbered-question list and fixed summary/submit footer.
- Numbered buttons retain direct `goToQuestion(index)` navigation and accessible labels/titles.
- Restores familiar legend labels: Answered, Not Answered, Not Visited, Marked for Review.
- Compacts header, title bar, instructions, action buttons and option rows.
- Hides the subject-tab row for single-subject tests; multi-subject navigation remains.
- Adds a compact-height laptop media rule; keeps inner question scrolling available for genuinely long mathematical prompts.
- Leaves callable functions, server-side answer keys, save/resume, timer and grading logic unchanged.

## Required manual browser checks

1. Verify numbered palette buttons are visible for a two-question exam.
2. Click Question 2 in the palette; verify the question changes.
3. Click Question 1; verify it returns.
4. Verify all options for a short MCQ are visible without scrolling at the user's laptop resolution.
5. Verify long question text remains accessible via the question area.
6. Verify palette status colors update on answer, visit and review.
7. Refresh during a live test; verify the same question, answers and server deadline restore.

Static checks do not substitute for these browser tests.

## Layout preview check

A placeholder-only Chromium layout preview was rendered at a laptop-like CSS viewport of 1109 × 510 with 1.5 device scale factor. In that preview, all four options of a short MCQ and both numbered question buttons were within their respective visible content areas, and the number buttons had non-zero clickable geometry. This validates CSS sizing only; it is not an end-to-end Firebase/browser runtime test.
