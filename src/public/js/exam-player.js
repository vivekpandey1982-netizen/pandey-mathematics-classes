import { auth, functions } from "./firebase-client.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js";
import { httpsCallable } from "https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js";

const $ = id => document.getElementById(id);
const getActiveExamSession = httpsCallable(functions, "getActiveExamSession");
const saveExamProgress = httpsCallable(functions, "saveExamProgress");
const submitExam = httpsCallable(functions, "submitExam");
const getMyExamAttemptResult = httpsCallable(functions, "getMyExamAttemptResult");
const ui = {
  loading: $("loadingState"), loadingMessage: $("loadingMessage"), main: $("examMain"), result: $("resultState"),
  title: $("examTitle"), student: $("studentMeta"), timer: $("examTimer"), save: $("saveStatus"), network: $("networkStatus"),
  tabs: $("subjectTabs"), instruction: $("questionInstruction"), question: $("questionScroll"), palette: $("questionPalette"),
  summary: $("paletteSummary"), candidate: $("candidateCard"),
  instructionsButton: $("viewInstructions"), instructionsDialog: $("instructionsDialog"), instructionsText: $("instructionsText"), closeInstructions: $("closeInstructions"),
  tabWarningDialog: $("tabSwitchWarningDialog"), tabWarningTitle: $("tabSwitchWarningTitle"),
  tabWarningMessage: $("tabSwitchWarningMessage"), tabWarningAcknowledge: $("acknowledgeTabSwitchWarning")
};
let student = null, exam = null, timerHandle = null, saveHandle = null, mutationVersion = 0;
const reviewAttemptId = new URLSearchParams(window.location.search).get("reviewAttemptId");
let historicalReview = false;
let saveInFlight = false, saveQueued = false, submitting = false, submitted = false, deadlineReached = false, revisionConflict = false;
let tabSwitchCount = 0, pendingKey = "", tabWarningKey = "", lastAcknowledgedTabSwitchCount = 0, visibilityAttached = false, initializedUid = "";
const errorText = error => error?.message || error?.details || "An unexpected error occurred.";
const isBoolArray = (value,n) => Array.isArray(value) && value.length===n && value.every(v=>typeof v==="boolean");
const isAnswerArray = (value,n) => Array.isArray(value) && value.length===n && value.every(v=>Number.isInteger(v)&&v>=-1&&v<=3);
function isValidDecimalText(value) {
  const text=String(value??"").trim();
  if(!text) return true;
  if(text.length>80 || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return false;
  const exponent=text.match(/[eE]([+-]?\d+)$/);
  return !exponent || Math.abs(Number(exponent[1]))<=100;
}
const isResponseArray = (value,questions) => Array.isArray(value) && Array.isArray(questions) && value.length===questions.length && value.every((v,index) => {
  if (v === null) return true;
  const type=questions[index].questionType||"single";
  if (type === "multiple") return v && v.type === "multiple" && Array.isArray(v.selectedIndices) && v.selectedIndices.every(i => Number.isInteger(i) && i >= 0 && i <= 3) && new Set(v.selectedIndices).size===v.selectedIndices.length;
  if (type === "numerical") return v && v.type === "numerical" && typeof v.value === "string" && v.value.length<=80;
  return false;
});
function isAnswered(index) {
  const question = exam.questions[index];
  if ((question.questionType || "single") === "single") return exam.answers[index] >= 0;
  const response = exam.responses[index];
  if (!response) return false;
  return response.type === "multiple" ? response.selectedIndices.length > 0 : response.type === "numerical" ? response.value.trim().length > 0 : false;
}

function setSave(message, kind="saved") {
  ui.save.textContent = message;
  ui.save.className = `save-status ${kind}`;
  ui.save.title = revisionConflict ? "This session is stale. Click to reload the latest server-saved state." : kind === "failed" ? "Saving failed. Restore the connection and click to retry." : kind === "pending" ? "Changes are waiting to synchronize." : "All changes are synchronized with the exam server.";
}
function snapshot() {
  return {sessionId:exam.sessionId,answers:[...exam.answers],responses:exam.responses.map((r,i)=>r?.type==="numerical"&&!isValidDecimalText(r.value)?null:(r?JSON.parse(JSON.stringify(r)):null)),visited:[...exam.visited],marked:[...exam.marked],currentQuestionIndex:exam.currentQuestionIndex,tabSwitchCount,expectedRevision:exam.progressRevision};
}
function cachePending() {
  try {
    sessionStorage.setItem(pendingKey, JSON.stringify({dirty:true,baseRevision:exam.progressRevision,answers:exam.answers,responses:exam.responses,visited:exam.visited,marked:exam.marked,currentQuestionIndex:exam.currentQuestionIndex,tabSwitchCount}));
  } catch(error) { console.warn("Pending state could not be cached in this tab:",error); }
}
function restorePending(session) {
  try {
    const raw=sessionStorage.getItem(pendingKey); if(!raw) return false;
    const local=JSON.parse(raw); if(!local?.dirty) return false;
    if(Number(local.baseRevision)!==exam.progressRevision) { sessionStorage.removeItem(pendingKey); return false; }
    const n=exam.questions.length;
    if(!isAnswerArray(local.answers,n)||!isBoolArray(local.visited,n)||!isBoolArray(local.marked,n)) return false;
    if (local.responses !== undefined && !isResponseArray(local.responses,exam.questions)) return false;
    exam.answers=[...local.answers]; exam.responses=Array.isArray(local.responses)?local.responses.map(r=>r?JSON.parse(JSON.stringify(r)):null):Array(n).fill(null); exam.visited=[...local.visited]; exam.marked=[...local.marked];
    exam.currentQuestionIndex=Math.max(0,Math.min(n-1,Number(local.currentQuestionIndex)||0));
    const cachedSwitchCount=Number(local.tabSwitchCount);
    if(Number.isFinite(cachedSwitchCount)&&cachedSwitchCount>=0) tabSwitchCount=Math.max(tabSwitchCount,Math.min(10000,Math.floor(cachedSwitchCount)));
    return true;
  } catch(error) { console.warn("Pending local CBT state is invalid:",error); return false; }
}
function markDirty(delay=120) {
  if(!exam||submitted) return;
  mutationVersion++; cachePending();
  if(!navigator.onLine) { setSave("Offline · waiting to sync","pending"); return; }
  setSave("Saving…","pending"); if(saveHandle) clearTimeout(saveHandle); saveHandle=setTimeout(flushSaves,delay);
}
async function flushSaves() {
  if(!exam||submitted||submitting) return;
  if(!navigator.onLine) { setSave("Offline · waiting to sync","pending"); return; }
  if(saveInFlight) { saveQueued=true; return; }
  saveInFlight=true;
  try {
    do {
      saveQueued=false; const version=mutationVersion; const data=snapshot();
      try {
        const response=await saveExamProgress(data);
        const revision=Number(response.data?.progressRevision);
        if(Number.isInteger(revision)&&revision>=0) exam.progressRevision=revision;
        revisionConflict=false;
        if(version===mutationVersion) {
          const hasInvalidNumerical=exam.responses.some(r=>r?.type==="numerical"&&!isValidDecimalText(r.value));
          if(hasInvalidNumerical){cachePending();setSave("Incomplete numerical entry · kept on this device","pending");}
          else {sessionStorage.removeItem(pendingKey);setSave("All changes saved","saved");}
        } else { cachePending(); saveQueued=true; }
      } catch(error) {
        console.error("CBT progress save failed:",error);
        const stale=error?.code?.includes("failed-precondition");
        revisionConflict=stale;
        if(stale) document.querySelectorAll(".exam-main button, .exam-main input").forEach(control=>{control.disabled=true;});
        setSave(stale?"Session changed · click to reload latest state":(navigator.onLine?"Save failed · click to retry":"Offline · waiting to sync"),"failed");
        return;
      }
    } while(saveQueued&&navigator.onLine&&!submitted);
  } finally { saveInFlight=false; }
}
function subjectOf(q) { return q.subject || "Mathematics"; }
function renderTabs() {
  ui.tabs.replaceChildren();
  const subjects=[...new Set(exam.questions.map(subjectOf))];
  // A single-subject exam does not need a full-width tab row; reserve that space for answers.
  ui.tabs.hidden=subjects.length<=1;
  subjects.forEach(subject=>{
    const button=document.createElement("button"); button.type="button"; button.textContent=subject;
    if(subject===subjectOf(exam.questions[exam.currentQuestionIndex])) button.classList.add("active");
    button.addEventListener("click",()=>{const i=exam.questions.findIndex(q=>subjectOf(q)===subject);if(i>=0)goToQuestion(i);});
    ui.tabs.appendChild(button);
  });
}
function renderPalette() {
  ui.palette.replaceChildren();
  [...new Set(exam.questions.map(subjectOf))].forEach(subject=>{
    const section=document.createElement("section");section.className="palette-group";
    const heading=document.createElement("strong");heading.textContent=subject;const grid=document.createElement("div");grid.className="palette-grid";
    exam.questions.forEach((q,i)=>{if(subjectOf(q)!==subject)return;const b=document.createElement("button");b.type="button";b.textContent=String(i+1);b.setAttribute("aria-label",`Go to question ${i+1}`);b.title=`Go to question ${i+1}`;if(exam.marked[i])b.classList.add("marked");else if(isAnswered(i))b.classList.add("answered");else if(exam.visited[i])b.classList.add("unanswered");if(i===exam.currentQuestionIndex)b.classList.add("current");b.addEventListener("click",()=>goToQuestion(i));grid.appendChild(b);});
    section.append(heading,grid);ui.palette.appendChild(section);
  });
  const answered=exam.questions.reduce((count,_,i)=>count+(isAnswered(i)?1:0),0),marked=exam.marked.filter(Boolean).length;
  ui.summary.textContent=`${answered} answered · ${exam.questions.length-answered} unanswered · ${marked} marked for review`;
}
function renderQuestion() {
  const i=exam.currentQuestionIndex,q=exam.questions[i],type=q.questionType||"single";exam.visited[i]=true;
  renderTabs();
  const typeLabel=type==="multiple"?"Multiple Correct Options":type==="numerical"?"Numerical Answer":"Single Correct Option";
  ui.instruction.textContent=`${subjectOf(q)} · ${typeLabel}`;
  ui.question.replaceChildren();
  const heading=document.createElement("h2");heading.textContent=`Question ${i+1} of ${exam.questions.length}`;
  const prompt=document.createElement("div");prompt.className="question-prompt";prompt.textContent=q.text||"Question text unavailable.";
  const controls=document.createElement("div");controls.className="option-list";
  if(type==="single") {
    (q.options||[]).forEach((value,j)=>{const label=document.createElement("label");label.className="answer-option";const radio=document.createElement("input");radio.type="radio";radio.name="examAnswer";radio.value=String(j);radio.checked=exam.answers[i]===j;radio.addEventListener("change",()=>{exam.answers[i]=j;renderPalette();markDirty(120);});const text=document.createElement("span");text.textContent=`${String.fromCharCode(65+j)}. ${value}`;label.append(radio,text);controls.appendChild(label);});
  } else if(type==="multiple") {
    const selected=new Set(exam.responses[i]?.selectedIndices||[]);
    (q.options||[]).forEach((value,j)=>{const label=document.createElement("label");label.className="answer-option";const checkbox=document.createElement("input");checkbox.type="checkbox";checkbox.name="examAnswerMultiple";checkbox.value=String(j);checkbox.checked=selected.has(j);checkbox.addEventListener("change",()=>{const current=new Set(exam.responses[i]?.selectedIndices||[]);if(checkbox.checked)current.add(j);else current.delete(j);exam.responses[i]={type:"multiple",selectedIndices:[...current].sort((a,b)=>a-b)};renderPalette();markDirty(120);});const text=document.createElement("span");text.textContent=`${String.fromCharCode(65+j)}. ${value}`;label.append(checkbox,text);controls.appendChild(label);});
    const hint=document.createElement("p");hint.className="response-hint";hint.textContent="Select all options that you consider correct.";controls.appendChild(hint);
  } else if(type==="numerical") {
    const label=document.createElement("label");label.className="numerical-response-label";label.textContent="Enter your numerical answer";
    const input=document.createElement("input");input.type="number";input.step="any";input.inputMode="decimal";input.autocomplete="off";input.spellcheck=false;input.className="numerical-response-input";input.setAttribute("aria-label","Numerical answer");input.placeholder="e.g. 2.50";input.value=exam.responses[i]?.value||"";
    input.addEventListener("input",()=>{exam.responses[i]={type:"numerical",value:input.value};renderPalette();markDirty(350);});label.appendChild(input);controls.appendChild(label);
  } else {
    const warning=document.createElement("p");warning.textContent="This question type is not supported. Please contact the institute.";controls.appendChild(warning);
  }
  ui.question.append(heading,prompt,controls);$("previousQuestion").disabled=i===0;$("nextQuestion").textContent=i===exam.questions.length-1?"Save Response":"Save & Next";$("markReview").textContent=exam.marked[i]?"Unmark Review":"Mark for Review";renderPalette();
  if(window.MathJax?.typesetPromise) window.MathJax.typesetPromise([ui.question]).catch(()=>{});
}
function goToQuestion(index) { if(submitted||!Number.isInteger(index)||index<0||index>=exam.questions.length)return;exam.currentQuestionIndex=index;renderQuestion();ui.question.scrollTop=0;markDirty(0); }
function showResult(result) {
  submitted = true;
  if (ui.tabWarningDialog?.open) ui.tabWarningDialog.close();
  if (saveHandle) clearTimeout(saveHandle);
  if (timerHandle) clearInterval(timerHandle);
  if (visibilityAttached) document.removeEventListener("visibilitychange", onVisibility);
  if (pendingKey) sessionStorage.removeItem(pendingKey);
  ui.main.hidden = true;
  ui.loading.hidden = true;
  ui.result.hidden = false;
  ui.title.textContent = historicalReview ? "Examination Review" : "Examination submitted";
  ui.save.textContent = "Submission recorded";
  ui.save.className = "save-status";
  ui.timer.textContent = "SUBMITTED";

  const panel = document.createElement("div");
  panel.className = "result-panel";
  const heading = document.createElement("h1");
  heading.textContent = historicalReview ? "Your Examination Result" : "Examination Submitted Successfully";
  const examName = document.createElement("h2");
  examName.textContent = String(result.examTitle || result.title || "");
  const score = document.createElement("div");
  score.className = "result-score";
  score.textContent = `${result.score ?? "—"} / ${result.maxScore ?? "—"} marks`;
  const summary = document.createElement("p");
  const partialText = result.partialCount == null ? "" : ` · ${result.partialCount} partial`;
  summary.textContent = `${result.percentage ?? 0}% · ${result.correctCount ?? 0} correct · ${result.incorrectCount ?? 0} incorrect${partialText} · ${result.unattemptedCount ?? 0} unattempted`;
  panel.append(heading);
  if (examName.textContent) panel.appendChild(examName);
  panel.append(score, summary);

  if (result.submittedAt) {
    const submittedAt = result.submittedAt.toDate ? result.submittedAt.toDate() : new Date(result.submittedAt);
    if (Number.isFinite(submittedAt.getTime())) {
      const date = document.createElement("p");
      date.className = "review-meta";
      date.textContent = "Submitted: " + new Intl.DateTimeFormat("en-IN", {
        timeZone: "Asia/Kolkata", dateStyle: "long", timeStyle: "short"
      }).format(submittedAt) + " IST";
      panel.appendChild(date);
    }
  }
  const note = document.createElement("p");
  note.textContent = historicalReview
    ? "This is your previously submitted and graded examination."
    : result.autoSubmitted
      ? "The server recorded this as a time-expired submission."
      : "Your answers have been saved and graded.";
  panel.appendChild(note);

  const report = document.createElement("details");
  report.className = "review-section";
  const reportSummary = document.createElement("summary");
  reportSummary.textContent = "Mathematical Performance Report";
  report.appendChild(reportSummary);
  const reportIntro = document.createElement("p");
  reportIntro.textContent = "A summary of your performance in this attempt.";
  report.appendChild(reportIntro);
  if (Number.isFinite(Number(result.elapsedSeconds))) {
    const pace = document.createElement("p");
    const elapsed = Math.max(0, Number(result.elapsedSeconds));
    pace.textContent = `Elapsed time: ${Math.floor(elapsed / 60)}m ${elapsed % 60}s · Average pace: ${Number(result.averageSecondsPerQuestion) || 0}s per question`;
    report.appendChild(pace);
  }
  const addBreakdown = (title, data) => {
    if (!data || !Object.keys(data).length) return;
    const subheading = document.createElement("h3");
    subheading.textContent = title;
    report.appendChild(subheading);
    const table = document.createElement("table");
    table.className = "performance-table";
    const body = document.createElement("tbody");
    const rows = [["Area", "Questions", "Marks", "Correct", "Incorrect", "Partial", "Unattempted"],
      ...Object.entries(data).sort((a, b) => a[0].localeCompare(b[0])).map(([name, item]) =>
        [name, item.total ?? 0, item.score ?? "—", item.correct ?? 0, item.incorrect ?? 0, item.partial ?? 0, item.unattempted ?? 0])];
    rows.forEach((values, index) => {
      const tr = document.createElement("tr");
      values.forEach(value => {
        const cell = document.createElement(index === 0 ? "th" : "td");
        cell.textContent = String(value);
        tr.appendChild(cell);
      });
      body.appendChild(tr);
    });
    table.appendChild(body);
    const tableWrap = document.createElement("div");
    tableWrap.className = "performance-table-wrap";
    tableWrap.setAttribute("role", "region");
    tableWrap.setAttribute("aria-label", title + " table; scroll horizontally to see all columns");
    tableWrap.tabIndex = 0;
    tableWrap.appendChild(table);
    report.appendChild(tableWrap);
  };
  addBreakdown("Subject-wise performance", result.subjectBreakdown);
  addBreakdown("Chapter / topic performance", result.chapterBreakdown);
  const typeLabels = {single: "Single-correct MCQ", multiple: "Multiple-correct MCQ", numerical: "Numerical"};
  const typed = {};
  Object.entries(result.questionTypeBreakdown || {}).forEach(([key, value]) => typed[typeLabels[key] || key] = value);
  addBreakdown("Question-type performance", typed);
  if (!result.subjectBreakdown && !result.chapterBreakdown && !result.questionTypeBreakdown && !Number.isFinite(Number(result.elapsedSeconds))) {
    const unavailable = document.createElement("p");
    unavailable.textContent = "A detailed performance report is not available for this attempt.";
    report.appendChild(unavailable);
  }
  panel.appendChild(report);

  if (result.answersReleased === false) {
    const notice = document.createElement("p");
    notice.className = "release-notice";
    notice.textContent = result.answerReleasePolicy === "after_scheduled_end"
      ? "Correct answers and explanations will become available after the scheduled examination closing time."
      : "The administrator will release correct answers and explanations when ready.";
    panel.appendChild(notice);
    if (result.attemptId) {
      const refresh = document.createElement("button");
      refresh.className = "btn btn-primary";
      refresh.textContent = "Check for Released Answers";
      refresh.addEventListener("click", async () => {
        refresh.disabled = true;
        refresh.textContent = "Checking…";
        try {
          const latest = await getMyExamAttemptResult({attemptId: result.attemptId});
          showResult(latest.data || {});
        } catch (error) {
          refresh.disabled = false;
          refresh.textContent = "Check for Released Answers";
          const message = document.createElement("p");
          message.textContent = errorText(error);
          panel.appendChild(message);
        }
      });
      panel.appendChild(refresh);
    }
  } else if (Array.isArray(result.questionSnapshot)) {
    const review = document.createElement("details");
    review.className = "review-section";
    const reviewSummary = document.createElement("summary");
    reviewSummary.textContent = "Answer Review";
    review.appendChild(reviewSummary);
    result.questionSnapshot.forEach((q, index) => {
      const row = document.createElement("section");
      row.className = "review-item";
      const prompt = document.createElement("p");
      prompt.className = "review-question";
      prompt.textContent = `${index + 1}. ${q.text || "Question"}`;
      const type = q.questionType || "single";
      const typeLine = document.createElement("p");
      typeLine.className = "review-meta";
      typeLine.textContent = type === "multiple" ? "Multiple Correct" : type === "numerical" ? "Numerical Answer" : "Single Correct";
      const answer = document.createElement("p");
      if (type === "multiple") {
        const format = indices => (indices || []).map(i => `${String.fromCharCode(65 + i)}. ${q.options?.[i] ?? ""}`).join("; ") || "Not attempted";
        answer.textContent = `Your answer: ${format(q.selectedIndices)} · Correct answer: ${format(q.correctIndices)}`;
      } else if (type === "numerical") {
        answer.textContent = `Your answer: ${q.response || "Not attempted"} · Correct answer: ${q.correctAnswer ?? "Unavailable"}${q.tolerance == null ? "" : ` (tolerance ±${q.tolerance})`}`;
      } else {
        answer.textContent = `Your answer: ${q.options?.[q.selectedIndex] ?? "Not attempted"} · Correct answer: ${q.options?.[q.correctIndex] ?? "Unavailable"}`;
      }
      const status = document.createElement("p");
      status.className = "review-status";
      status.textContent = `${String(q.status || "").toUpperCase()} · ${q.marksAwarded ?? 0} marks`;
      row.append(prompt, typeLine, answer, status);
      if (q.explanation) {
        const explanation = document.createElement("p");
        explanation.className = "review-explanation";
        explanation.textContent = `Explanation: ${q.explanation}`;
        row.appendChild(explanation);
      }
      review.appendChild(row);
    });
    panel.appendChild(review);
  }

  const back = document.createElement("button");
  back.className = "btn btn-primary";
  back.textContent = historicalReview ? "Return to Commercial Dashboard" : "Return to Student Portal";
  back.addEventListener("click", () => location.replace(historicalReview ? "commercial-dashboard.html" : "student-portal.html"));
  panel.appendChild(back);
  ui.result.replaceChildren(panel);
  if (window.MathJax?.typesetPromise) window.MathJax.typesetPromise([panel]).catch(() => {});
}
async function submitCurrentAttempt(auto=false) {
  if(!exam||submitted||submitting)return;
  if(!navigator.onLine){setSave("Offline · reconnect to submit","failed");ui.network.textContent="Offline · submission pending";return;}
  if(!auto){const invalidNumerical=exam.responses.findIndex(r=>r?.type==="numerical"&&!isValidDecimalText(r.value));if(invalidNumerical>=0){alert(`Please enter a valid numerical answer in Question ${invalidNumerical+1}, or clear the response before submitting.`);return;}const n=exam.questions.reduce((count,_,i)=>count+(!isAnswered(i)?1:0),0);if(n&&!confirm(`${n} question(s) are unanswered. Submit anyway?`))return;if(!confirm("Are you sure you want to submit this examination?"))return;}
  submitting=true;setSave("Submitting…","pending");["clearAnswer","markReview","previousQuestion","nextQuestion","submitExam"].forEach(id=>$(id).disabled=true);
  try{const response=await submitExam({sessionId:exam.sessionId,answers:[...exam.answers],responses:exam.responses.map((r,i)=>r?.type==="numerical"&&!isValidDecimalText(r.value)?null:(r?JSON.parse(JSON.stringify(r)):null)),visited:[...exam.visited],marked:[...exam.marked],tabSwitchCount,autoSubmitted:auto});showResult(response.data||{});}
  catch(error){console.error("CBT submission failed:",error);submitting=false;["clearAnswer","markReview","previousQuestion","nextQuestion","submitExam"].forEach(id=>$(id).disabled=false);setSave("Submission not confirmed","failed");const expired=Date.now()+exam.serverTimeOffsetMillis>=exam.deadlineMillis;ui.network.textContent=expired?"Time expired · waiting to submit server-saved answers":`Submission failed · ${errorText(error)}`;if(expired&&navigator.onLine)setTimeout(()=>submitCurrentAttempt(true),2000);}
}
function updateTimer() {
  const remain=Math.max(0,exam.deadlineMillis-(Date.now()+exam.serverTimeOffsetMillis));const mins=Math.floor(remain/60000),secs=Math.floor((remain%60000)/1000);ui.timer.textContent=`${String(mins).padStart(2,"0")}:${String(secs).padStart(2,"0")}`;ui.timer.classList.toggle("urgent",remain<=60000);
  if(remain<=0&&!deadlineReached){deadlineReached=true;submitCurrentAttempt(true);}
}
function tabSwitchWarningCopy(count) {
  if(count===1) return {
    title:"Warning 1: Examination screen left",
    message:"You have left the examination screen. This activity has been recorded. Please remain on the examination screen until you submit your test."
  };
  if(count===2) return {
    title:"Warning 2: Repeated screen leaving",
    message:"You have left the examination screen again. This activity is being recorded. Further occurrences will be flagged for review by the examination administrator."
  };
  if(count===3) return {
    title:"Final warning: Attempt flagged for review",
    message:"You have left the examination screen three times. Your attempt is now flagged for administrator review. No marks have been deducted and your examination will continue. Please remain on the examination screen."
  };
  return {
    title:"Reminder: Attempt remains flagged",
    message:`Screen-leaving event ${count} has been recorded. Your attempt remains flagged for administrator review. Please return to and remain on the examination screen.`
  };
}
function showTabSwitchWarning() {
  if(!exam||submitted||!ui.tabWarningDialog||tabSwitchCount<=lastAcknowledgedTabSwitchCount) return;
  const warning=tabSwitchWarningCopy(tabSwitchCount);
  ui.tabWarningTitle.textContent=warning.title;
  ui.tabWarningMessage.textContent=warning.message;
  if(!ui.tabWarningDialog.open) ui.tabWarningDialog.showModal();
}
function acknowledgeTabSwitchWarning() {
  lastAcknowledgedTabSwitchCount=tabSwitchCount;
  try { sessionStorage.setItem(tabWarningKey,String(lastAcknowledgedTabSwitchCount)); }
  catch(error) { console.warn("Tab-switch warning acknowledgement could not be saved:",error); }
  if(ui.tabWarningDialog?.open) ui.tabWarningDialog.close();
}
function onVisibility() {
  if(!exam||submitted) return;
  if(document.hidden) {
    tabSwitchCount=Math.min(10000,tabSwitchCount+1);
    markDirty(0);
    return;
  }
  showTabSwitchWarning();
}
function showInstructions() {
 if (!exam || !ui.instructionsDialog || !ui.instructionsText) return;
 ui.instructionsText.textContent = String(exam.instructions || "").trim() || "No additional instructions have been provided for this examination.";
 if (!ui.instructionsDialog.open) ui.instructionsDialog.showModal();
 if (window.MathJax?.typesetPromise) window.MathJax.typesetPromise([ui.instructionsText]).catch(() => {});
}
function attachControls(){
  ui.instructionsButton.addEventListener("click", showInstructions);
  ui.closeInstructions.addEventListener("click", () => ui.instructionsDialog.close());
  ui.tabWarningAcknowledge.addEventListener("click", acknowledgeTabSwitchWarning);
  ui.tabWarningDialog.addEventListener("cancel", event => event.preventDefault());
  const paletteToggle=$("paletteToggle"),paletteCard=$("paletteCard");
  if(paletteToggle&&paletteCard){
    paletteToggle.addEventListener("click",()=>{
      const open=paletteCard.classList.toggle("palette-open");
      paletteToggle.setAttribute("aria-expanded",String(open));
      paletteToggle.textContent=open?"Hide Question Palette":"Question Palette";
    });
    const landscape=window.matchMedia("(orientation: landscape) and (max-width: 850px) and (max-height: 520px)");
    const syncPaletteMode=()=>{if(landscape.matches){paletteCard.classList.remove("palette-open");paletteToggle.setAttribute("aria-expanded","false");paletteToggle.textContent="Question Palette";}};
    landscape.addEventListener?.("change",syncPaletteMode);
    syncPaletteMode();
  }
  $("clearAnswer").addEventListener("click",()=>{const i=exam.currentQuestionIndex;exam.answers[i]=-1;exam.responses[i]=null;renderQuestion();markDirty(0);});
  $("markReview").addEventListener("click",()=>{const i=exam.currentQuestionIndex;exam.marked[i]=!exam.marked[i];renderQuestion();markDirty(0);});
  $("previousQuestion").addEventListener("click",()=>goToQuestion(exam.currentQuestionIndex-1));
  $("nextQuestion").addEventListener("click",()=>{if(exam.currentQuestionIndex<exam.questions.length-1)goToQuestion(exam.currentQuestionIndex+1);else{markDirty(0);setSave("Response saved when confirmation appears","pending");}});
  $("submitExam").addEventListener("click",()=>submitCurrentAttempt(false));
}
function initializeExam(data) {
  const s=data.session,questions=Array.isArray(s.questions)?s.questions:[];if(!questions.length)throw new Error("The active examination has no available questions.");const n=questions.length;
  exam={sessionId:s.sessionId,examId:data.examId||"",instructions:String(data.instructions||""),title:data.examTitle||"Secure Examination",questions,schemaVersion:Number(s.schemaVersion)|| (Array.isArray(s.responses)?2:1),answers:isAnswerArray(s.answers,n)?[...s.answers]:Array(n).fill(-1),responses:isResponseArray(s.responses,questions)?s.responses.map(r=>r?JSON.parse(JSON.stringify(r)):null):Array(n).fill(null),visited:isBoolArray(s.visited,n)?[...s.visited]:Array(n).fill(false),marked:isBoolArray(s.marked,n)?[...s.marked]:Array(n).fill(false),currentQuestionIndex:Math.max(0,Math.min(n-1,Number(s.currentQuestionIndex)||0)),deadlineMillis:Number(s.deadlineMillis),serverTimeOffsetMillis:Number(data.serverNowMillis)-Date.now(),progressRevision:Number(s.progressRevision)||0,marksCorrect:Number(s.markingScheme?.correct??4),marksWrong:Math.abs(Number(s.markingScheme?.incorrect??-1))};
  tabSwitchCount=Math.max(0,Math.min(10000,Number(s.tabSwitchCount)||0));
  pendingKey=`pmc-cbt-pending:${student.uid}:${exam.sessionId}`;
  const restored=restorePending(s);
  tabWarningKey=`pmc-cbt-tab-warning:${student.uid}:${exam.sessionId}`;
  try { lastAcknowledgedTabSwitchCount=Math.min(tabSwitchCount,Math.max(0,Number(sessionStorage.getItem(tabWarningKey))||0)); }
  catch(error) { lastAcknowledgedTabSwitchCount=0; }
  ui.title.textContent=exam.title;ui.student.textContent=`${student.name||"Student"} · Class ${student.class}`;ui.candidate.textContent=`${student.name||"Student"} · Class ${student.class}`;ui.loading.hidden=true;ui.main.hidden=false;attachControls();renderQuestion();markDirty(0);
  if(restored){mutationVersion++;setSave("Restored pending changes · synchronizing…","pending");flushSaves();}else setSave("Connected to exam server","saved");
  updateTimer();timerHandle=setInterval(updateTimer,1000);document.addEventListener("visibilitychange",onVisibility);visibilityAttached=true;
  showTabSwitchWarning();
}
async function initializeForUser(user){
  if(!user){let commercial=false;try{commercial=sessionStorage.getItem("pmc-cbt-commercial-entry")==="1";}catch(_){}location.replace(commercial?"commercial-login.html":"student-login.html");return;}if(initializedUid===user.uid)return;
  ui.loadingMessage.textContent="Verifying your examination account…";
  if(reviewAttemptId) {
    historicalReview = true;
    document.getElementById("examApp")?.classList.add("historical-review");
    initializedUid = user.uid;
    ui.loadingMessage.textContent = "Loading your submitted examination review…";
    const result = await getMyExamAttemptResult({ attemptId: reviewAttemptId });
    const attempt = result.data || {};
    ui.title.textContent = "Examination review";
    ui.student.textContent = String(attempt.studentName || "Commercial student");
    ui.timer.textContent = "SUBMITTED";
    showResult(attempt);
    return;
  }
  initializedUid = user.uid;
  const response=await getActiveExamSession();
  if(!response.data?.active){location.replace(response.data?.candidateType==="commercial"?"commercial-dashboard.html":"secure-exam.html");return;}
  const activeData=response.data;
  student={uid:user.uid,name:String(activeData.studentName||"Student"),class:String(activeData.studentClass||"")};
  let instructions="";
  try { instructions=sessionStorage.getItem("pmc-cbt-instructions:"+activeData.examId)||""; } catch (_) {}
  activeData.instructions=String(instructions);
  initializeExam(activeData);
}
window.addEventListener("offline",()=>{ui.network.textContent="Offline · changes will wait to synchronize";if(!submitted)setSave("Offline · waiting to sync","pending");});
window.addEventListener("online",()=>{ui.network.textContent="Connection restored";if(!exam||submitted)return;if(Date.now()+exam.serverTimeOffsetMillis>=exam.deadlineMillis){deadlineReached=true;submitCurrentAttempt(true);}else flushSaves();});
ui.network.textContent=navigator.onLine?"Online":"Offline";ui.save.addEventListener("click",()=>{if(!exam||submitted)return;if(revisionConflict){location.reload();return;}if(navigator.onLine)flushSaves();});
onAuthStateChanged(auth,user=>{initializeForUser(user).catch(error=>{console.error(historicalReview?"Unable to load historical examination review:":"Unable to restore Secure CBT:",error);initializedUid="";ui.loadingMessage.textContent=historicalReview?`Unable to load this submitted review: ${errorText(error)}. Please return to your dashboard and try again.`:`Unable to restore the active examination: ${errorText(error)}. Restore your connection and reload this page.`;if(historicalReview){ui.save.textContent="";ui.save.className="save-status";}else setSave("Session recovery needs attention","failed");});});
