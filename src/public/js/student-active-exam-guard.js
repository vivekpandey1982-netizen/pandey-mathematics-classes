/**
 * Student navigation guard.
 * Keeps students out of other learning modules during an active Secure CBT.
 * The page itself is never hidden: verification always has visible feedback.
 */
import { auth, db, functions } from "./firebase-client.js";
import { normalizePageRoute } from "./route-utils.mjs";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js";
import { httpsCallable } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js";

const getActiveExamSession = httpsCallable(functions, "getActiveExamSession");
const currentPage = normalizePageRoute(location.pathname);
const excluded = new Set(["exam-player", "student-login"]);
let checking = false;
let requestSequence = 0;
let overlay = null;

function ensureOverlay(message = "Checking your examination session…", showRetry = false) {
  if (excluded.has(currentPage) || !document.body) return;
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = "pmcExamRouteGuard";
    overlay.setAttribute("role", "status");
    overlay.setAttribute("aria-live", "polite");
    overlay.style.cssText = [
      "position:fixed", "inset:0", "z-index:2147483000", "display:grid",
      "place-items:center", "padding:24px", "background:#f1f5f9",
      "font:16px Arial,sans-serif", "color:#102a56"
    ].join(";");
    const card = document.createElement("section");
    card.style.cssText = "width:min(100%,520px);padding:26px;border:1px solid #dbe4f0;border-radius:14px;background:white;box-shadow:0 12px 40px #102a5618;text-align:center";
    const heading = document.createElement("h2");
    heading.textContent = "Checking examination status";
    heading.style.cssText = "margin:0 0 12px;font-size:22px";
    const text = document.createElement("p");
    text.id = "pmcExamRouteGuardMessage";
    text.style.cssText = "line-height:1.6;margin:0 0 16px;color:#52647c";
    const retry = document.createElement("button");
    retry.id = "pmcExamRouteGuardRetry";
    retry.type = "button";
    retry.textContent = "Check again";
    retry.style.cssText = "display:none;padding:11px 18px;border:0;border-radius:8px;background:#173f78;color:white;font-weight:700;cursor:pointer";
    retry.addEventListener("click", () => {
      const user = auth.currentUser;
      if (user) checkActiveExam(user, true);
    });
    card.append(heading, text, retry);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
  }
  const text = overlay.querySelector("#pmcExamRouteGuardMessage");
  const retry = overlay.querySelector("#pmcExamRouteGuardRetry");
  text.textContent = message;
  retry.style.display = showRetry ? "inline-block" : "none";
}

function clearOverlay() {
  if (overlay?.isConnected) overlay.remove();
  overlay = null;
}

function withTimeout(promise, label, milliseconds = 12000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = window.setTimeout(() => reject(new Error(`${label} timed out after ${milliseconds / 1000} seconds.`)), milliseconds);
    })
  ]).finally(() => window.clearTimeout(timer));
}

async function checkActiveExam(user, force = false) {
  if (checking || !user || excluded.has(currentPage)) return;
  checking = true;
  const sequence = ++requestSequence;
  ensureOverlay("Please wait while we verify whether you have an examination in progress.");
  try {
    const student = await withTimeout(getDoc(doc(db, "students", user.uid)), "Student account verification");
    if (sequence !== requestSequence) return;
    if (!student.exists() || student.data().status !== "approved") {
      clearOverlay();
      return;
    }
    const result = await withTimeout(getActiveExamSession(), "Examination session verification");
    if (sequence !== requestSequence) return;
    if (result.data?.active) {
      location.replace("exam-player.html");
      return;
    }
    clearOverlay();
  } catch (error) {
    if (sequence !== requestSequence) return;
    console.error("Could not verify active CBT route:", error);
    ensureOverlay(
      "We couldn't verify your examination status. Your page has not been hidden. Restore your connection, then select Check again. If this continues, contact the institute before starting another activity.",
      true
    );
  } finally {
    if (sequence === requestSequence) checking = false;
  }
}

if (!excluded.has(currentPage)) {
  ensureOverlay("Please wait while we verify whether you have an examination in progress.");
}

onAuthStateChanged(auth, user => {
  if (user) checkActiveExam(user);
  else clearOverlay();
});
