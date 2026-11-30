# Hotfix 4 — Answer-review MathJax

## Scope

Only `src/public/secure-exam.html` is changed for the rendering fix. The Student Portal Secure Examination history creates saved reviews with DOM `textContent`, preserving safe text insertion. The `<head>` now loads the same MathJax 3 configuration used by `practice-dashboard.html`: inline `\(...\)` and `$...$`, plus display `\[...\]`.

When a learner expands an answer review, its `<details>` content is passed to `MathJax.typesetPromise`. The first attempt waits for MathJax startup. Plain text is unaffected; content containing supported math delimiters is typeset. Failed loads are logged to the browser console and do not block the result text.

This does not add support for arbitrary LaTeX document environments such as `\begin{enumerate}` or raw `\item` outside math delimiters. Those are structural document commands, not MathJax math expressions. No question text, question rendering on the live player, scoring or grading code is changed.

## Expected behaviour

- Ordinary explanation text remains unchanged.
- Supported inline/display math in explanations is rendered after the answer review is expanded.
- The review is typeset once per opening lifecycle; closing and reopening does not duplicate MathJax output.
- If the CDN is unavailable, the saved explanation remains readable as entered; the review page does not block.

## Manual verification

1. Start this Hotfix 4 emulator and create a small Class 10 test exam.
2. Include an explanation with ordinary text only; confirm it displays exactly as entered.
3. Include an explanation with inline math such as `$x^2+1$` and display math such as `\[\int_0^1 x^2\,dx=\frac13\]`.
4. Complete the test and open My Examination History → View answer review.
5. Confirm both inline and display formulas typeset.
6. Confirm the same output remains correct when closing and reopening the review.

A browser run is required to verify actual CDN loading and MathJax rendering. Static checks alone do not prove runtime rendering.
