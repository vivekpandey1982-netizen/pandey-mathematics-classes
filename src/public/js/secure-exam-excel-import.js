const XLSX_CDN = "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js";
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_QUESTIONS = 300;
const HEADERS = [
    "Question Type", "Subject", "Question",
    "Option A", "Option B", "Option C", "Option D",
    "Correct Answer", "Tolerance", "Correct Marks", "Incorrect Marks",
    "Multiple Max Marks", "Multiple Marking Mode", "Allow Negative Score",
    "Explanation"
];

let xlsxPromise = null;

function loadXlsx() {
    if (window.XLSX && typeof window.XLSX.read === "function") return Promise.resolve(window.XLSX);
    if (xlsxPromise) return xlsxPromise;
    xlsxPromise = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = XLSX_CDN;
        script.async = true;
        script.onload = () => {
            if (window.XLSX && typeof window.XLSX.read === "function") resolve(window.XLSX);
            else reject(new Error("The Excel reader loaded incorrectly. Please reload the page and try again."));
        };
        script.onerror = () => {
            xlsxPromise = null;
            reject(new Error("Could not load the Excel reader. Check your internet connection and try again."));
        };
        document.head.appendChild(script);
    });
    return xlsxPromise;
}

function cellText(value) {
    if (value === null || value === undefined) return "";
    return String(value).trim();
}

function normalizedHeader(value) {
    return cellText(value).toLowerCase().replace(/\s+/g, " ");
}

function normalizeQuestionType(value) {
    const type = cellText(value).toLowerCase().replace(/[\s_-]+/g, "");
    if (["single", "singlecorrect", "singlecorrectmcq", "mcq", "objective"].includes(type)) return "single";
    if (["multiple", "multiplecorrect", "multiplecorrectmcq", "multiselect"].includes(type)) return "multiple";
    if (["numerical", "numericalanswer", "numericalanswertype", "nat"].includes(type)) return "numerical";
    throw new Error("Question Type must be Single, Multiple or Numerical.");
}

function normalizeSubject(value) {
    const subject = cellText(value).toLowerCase();
    if (["mathematics", "maths", "math"].includes(subject)) return "Mathematics";
    if (["physics", "phy"].includes(subject)) return "Physics";
    if (["chemistry", "chem"].includes(subject)) return "Chemistry";
    throw new Error("Subject must be Mathematics, Physics or Chemistry.");
}

function parseDecimal(value, label, defaultValue) {
    const text = cellText(value) || (defaultValue === undefined ? "" : String(defaultValue));
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) {
        throw new Error(label + " must be a valid decimal number.");
    }
    const number = Number(text);
    if (!Number.isFinite(number)) throw new Error(label + " is outside the supported number range.");
    return text;
}

function parsePositiveMark(value, label, defaultValue) {
    const number = Number(parseDecimal(value, label, defaultValue));
    if (number <= 0 || number > 100) throw new Error(label + " must be greater than 0 and no more than 100.");
    return number;
}

function parseNonPositiveMark(value, label, defaultValue) {
    const number = Number(parseDecimal(value, label, defaultValue));
    if (number > 0 || number < -100) throw new Error(label + " must be between -100 and 0.");
    return number;
}

function parseOptionIndex(value) {
    const letter = cellText(value).toUpperCase();
    if (!/^[A-D]$/.test(letter)) throw new Error("For a single-correct question, Correct Answer must be A, B, C or D.");
    return letter.charCodeAt(0) - 65;
}

function parseMultipleIndices(value) {
    const parts = cellText(value).toUpperCase().split(/[,;+|\s]+/).filter(Boolean);
    if (parts.length < 2 || parts.some(part => !/^[A-D]$/.test(part))) {
        throw new Error("For a multiple-correct question, enter at least two options, e.g. A,C.");
    }
    const indices = parts.map(part => part.charCodeAt(0) - 65);
    if (new Set(indices).size !== indices.length) throw new Error("Correct Answer contains a repeated option.");
    return indices.sort((a, b) => a - b);
}

function parseBoolean(value, label, defaultValue) {
    const text = cellText(value).toLowerCase();
    if (!text) return defaultValue;
    if (["yes", "true", "1", "y"].includes(text)) return true;
    if (["no", "false", "0", "n"].includes(text)) return false;
    throw new Error(label + " must be Yes or No.");
}

function buildMultipleRules(correctIndices, maxMarks, mode) {
    const correct = new Set(correctIndices);
    const jeeStyle = mode === "jee-advanced-style";
    return Array.from({ length: 16 }, (_, mask) => {
        const selectedIndices = [0, 1, 2, 3].filter(index => mask & (1 << index));
        const hasWrong = selectedIndices.some(index => !correct.has(index));
        const allCorrect = selectedIndices.length === correct.size && selectedIndices.every(index => correct.has(index));
        const partial = selectedIndices.length > 0 && !hasWrong;
        const wrongMarks = jeeStyle ? -maxMarks / 4 : 0;
        const marks = mask === 0 ? 0 : allCorrect ? maxMarks : partial ? Math.min(maxMarks / 2, maxMarks) : wrongMarks;
        return { selectedIndices, marks };
    });
}

function parseMultipleMode(value) {
    const mode = cellText(value).toLowerCase().replace(/[\s_]+/g, "-");
    if (!mode || mode === "custom") return "custom";
    if (["jee", "jee-advanced", "jee-advanced-style"].includes(mode)) return "jee-advanced-style";
    throw new Error("Multiple Marking Mode must be Custom or JEE-Advanced-style.");
}

function questionFromRow(getValue) {
    const questionType = normalizeQuestionType(getValue("Question Type"));
    const subject = normalizeSubject(getValue("Subject"));
    const text = cellText(getValue("Question"));
    if (!text) throw new Error("Question text is required.");
    const explanation = cellText(getValue("Explanation"));

    if (questionType === "numerical") {
        const correctAnswer = parseDecimal(getValue("Correct Answer"), "Correct Answer");
        const tolerance = parseDecimal(getValue("Tolerance"), "Tolerance", "0");
        if (Number(tolerance) < 0) throw new Error("Tolerance cannot be negative.");
        return {
            questionType, subject, text, explanation, correctAnswer, tolerance,
            numericalMarking: {
                correct: parsePositiveMark(getValue("Correct Marks"), "Correct Marks", "4"),
                incorrect: parseNonPositiveMark(getValue("Incorrect Marks"), "Incorrect Marks", "0"),
                unattempted: 0
            }
        };
    }

    const options = ["Option A", "Option B", "Option C", "Option D"].map(getValue).map(cellText);
    if (options.some(option => !option)) throw new Error("All four options (A–D) are required for MCQs.");

    if (questionType === "single") {
        return {
            questionType, subject, text, explanation, options,
            correctIndex: parseOptionIndex(getValue("Correct Answer"))
        };
    }

    const correctIndices = parseMultipleIndices(getValue("Correct Answer"));
    const maxMarks = parsePositiveMark(getValue("Multiple Max Marks"), "Multiple Max Marks", "4");
    const mode = parseMultipleMode(getValue("Multiple Marking Mode"));
    const allowNegativeScore = parseBoolean(getValue("Allow Negative Score"), "Allow Negative Score", false);
    return {
        questionType, subject, text, explanation, options, correctIndices, maxMarks,
        markingRules: {
            mode,
            allowNegativeScore,
            rules: buildMultipleRules(correctIndices, maxMarks, mode)
        }
    };
}

function formatMatches(questionFormat, questions) {
    const types = new Set(questions.map(question => question.questionType || "single"));
    if (questionFormat === "mixed") return types.size >= 2;
    if (questionFormat === "mcq") return [...types].every(type => type === "single");
    if (questionFormat === "multiple-correct") return [...types].every(type => type === "multiple");
    if (questionFormat === "numerical") return [...types].every(type => type === "numerical");
    return false;
}

function makeElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

function renderErrors(host, errors) {
    host.replaceChildren();
    const heading = makeElement("strong", "", "Please correct these Excel issues before importing:");
    const list = makeElement("ul");
    list.style.margin = "8px 0 0";
    errors.forEach(error => list.appendChild(makeElement("li", "", error)));
    host.append(heading, list);
    host.hidden = false;
}

async function renderQuestionPreview(host, questions) {
    if (window.MathJax?.typesetClear) window.MathJax.typesetClear([host]);
    host.replaceChildren();
    const heading = makeElement("h4", "", "Import preview (" + questions.length + " questions)");
    const note = makeElement("p", "hint", "Review the question text, options, answers and explanations. Correct answers remain private when the exam is saved.");
    host.append(heading, note);

    questions.forEach((question, index) => {
        const card = makeElement("article", "quiz-question-row");
        const typeLabel = question.questionType === "single" ? "Single Correct" :
            question.questionType === "multiple" ? "Multiple Correct" : "Numerical Answer";
        card.appendChild(makeElement("strong", "", "Q" + (index + 1) + " · " + question.subject + " · " + typeLabel));
        card.appendChild(makeElement("p", "", question.text));
        if (question.options) {
            question.options.forEach((option, optionIndex) => {
                card.appendChild(makeElement("p", "", String.fromCharCode(65 + optionIndex) + ". " + option));
            });
        }
        let answerText = "Correct answer: ";
        if (question.questionType === "single") answerText += String.fromCharCode(65 + question.correctIndex);
        else if (question.questionType === "multiple") answerText += question.correctIndices.map(index => String.fromCharCode(65 + index)).join(", ");
        else answerText += question.correctAnswer + " (tolerance " + question.tolerance + ")";
        card.appendChild(makeElement("p", "hint", answerText));
        if (question.questionType === "multiple") {
            card.appendChild(makeElement("p", "hint", "Maximum marks: " + question.maxMarks + " · " + question.markingRules.mode));
        }
        if (question.explanation) card.appendChild(makeElement("p", "hint", "Explanation: " + question.explanation));
        host.appendChild(card);
    });

    host.hidden = false;
    try {
        if (!window.MathJax?.startup?.promise) throw new Error("MathJax is not ready.");
        await window.MathJax.startup.promise;
        await window.MathJax.typesetPromise([host]);
    } catch (error) {
        const warning = makeElement("p", "message", "Preview is available, but mathematical notation could not be rendered. Check the connection and reopen the preview.");
        host.prepend(warning);
    }
}

function makeWorkbook(XLSX) {
    const workbook = XLSX.utils.book_new();
    const questionSheet = XLSX.utils.aoa_to_sheet([HEADERS]);
    questionSheet["!cols"] = [
        { wch: 20 }, { wch: 18 }, { wch: 52 },
        { wch: 24 }, { wch: 24 }, { wch: 24 }, { wch: 24 },
        { wch: 18 }, { wch: 12 }, { wch: 14 }, { wch: 16 },
        { wch: 18 }, { wch: 24 }, { wch: 20 }, { wch: 48 }
    ];
    questionSheet["!autofilter"] = { ref: "A1:O1" };
    XLSX.utils.book_append_sheet(workbook, questionSheet, "Questions");

    const instructions = [
        ["PMC CBT – Excel Question Import Template"],
        ["Enter one question per row in the Questions sheet. Keep the header names unchanged."],
        ["Question Type", "Use Single, Multiple or Numerical."],
        ["Subject", "Use Mathematics, Physics or Chemistry. The subject must also be selected in the exam settings."],
        ["Question", "Enter plain text or LaTeX. Use \\( ... \\) for inline maths and \\[ ... \\] for display maths."],
        ["Options A–D", "Required for Single and Multiple questions. Leave blank for Numerical questions."],
        ["Correct Answer – Single", "Enter one option letter: A, B, C or D."],
        ["Correct Answer – Multiple", "Enter at least two option letters separated by commas, e.g. A,C."],
        ["Correct Answer – Numerical", "Enter a decimal number, e.g. 2.5 or -0.25."],
        ["Tolerance", "Numerical questions only. Leave blank for zero tolerance."],
        ["Correct Marks / Incorrect Marks", "Numerical questions only. Defaults are 4 and 0. Incorrect marks must be zero or negative."],
        ["Multiple Max Marks", "Multiple-correct questions only. Defaults to 4."],
        ["Multiple Marking Mode", "Use Custom or JEE-Advanced-style. Custom awards full marks for all correct options, half marks for a correct subset and zero for incorrect combinations. JEE-Advanced-style assigns -maxMarks/4 to combinations containing a wrong option; set Allow Negative Score to Yes to retain negative marks."],
        ["Allow Negative Score", "Multiple-correct questions only. Enter Yes or No. Defaults to No."],
        ["Explanation", "Optional. LaTeX is supported."],
        ["Important", "Do not use formulas in cells. Enter values directly. Do not rename or remove required columns."],
        ["Import process", "Upload this .xlsx file in PMC Admin, validate the rows, review the preview and then confirm Import Questions."],
        ["Security", "Correct answers and explanations are processed in the Admin interface and saved through the existing secure exam workflow."]
    ];
    const instructionSheet = XLSX.utils.aoa_to_sheet(instructions);
    instructionSheet["!cols"] = [{ wch: 30 }, { wch: 110 }];
    XLSX.utils.book_append_sheet(workbook, instructionSheet, "Instructions");
    return workbook;
}

export function initializeSecureExamExcelImport(options) {
    const fileInput = document.getElementById("examQuestionExcelFile");
    const downloadButton = document.getElementById("downloadExamQuestionTemplate");
    const previewButton = document.getElementById("previewExamQuestionImport");
    const importButton = document.getElementById("confirmExamQuestionImport");
    const message = document.getElementById("examQuestionImportMessage");
    const preview = document.getElementById("examQuestionImportPreview");
    if (!fileInput || !downloadButton || !previewButton || !importButton || !message || !preview) return;

    let pendingQuestions = null;
    const setMessage = (text, isError) => {
        message.textContent = text;
        message.dataset.state = isError ? "error" : "normal";
    };

    downloadButton.addEventListener("click", async () => {
        downloadButton.disabled = true;
        try {
            const XLSX = await loadXlsx();
            XLSX.writeFile(makeWorkbook(XLSX), "PMC-CBT-Question-Import-Template.xlsx", { compression: true });
            setMessage("Excel template downloaded. Fill the Questions sheet and upload it here.", false);
        } catch (error) {
            setMessage(error.message || "Could not create the Excel template.", true);
        } finally {
            downloadButton.disabled = false;
        }
    });

    fileInput.addEventListener("change", () => {
        pendingQuestions = null;
        importButton.hidden = true;
        preview.hidden = true;
        preview.replaceChildren();
        setMessage(fileInput.files?.[0] ? "File selected. Choose Validate & Preview." : "", false);
    });

    previewButton.addEventListener("click", async () => {
        const file = fileInput.files?.[0];
        pendingQuestions = null;
        importButton.hidden = true;
        preview.hidden = true;
        preview.replaceChildren();
        if (!file) {
            setMessage("Choose an Excel .xlsx file first.", true);
            return;
        }
        if (!/\.xlsx$/i.test(file.name)) {
            setMessage("Please upload an .xlsx Excel workbook. Legacy .xls and macro-enabled files are not accepted.", true);
            return;
        }
        if (file.size > MAX_FILE_BYTES) {
            setMessage("The Excel file is larger than 5 MB. Please reduce its size and try again.", true);
            return;
        }

        previewButton.disabled = true;
        setMessage("Reading and validating the workbook...", false);
        try {
            const XLSX = await loadXlsx();
            const workbook = XLSX.read(await file.arrayBuffer(), { type: "array", cellFormula: true, cellHTML: false });
            const sheet = workbook.Sheets.Questions || workbook.Sheets[workbook.SheetNames[0]];
            if (!sheet) throw new Error("The workbook does not contain a readable worksheet.");

            const formulaCells = Object.keys(sheet).filter(key => !key.startsWith("!") && sheet[key]?.f);
            if (formulaCells.length) throw new Error("Formulas are not accepted. Replace formula cells with their final values and upload again.");

            const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: "", blankrows: true });
            if (!rows.length || !Array.isArray(rows[0])) throw new Error("The worksheet is empty.");
            const headerMap = new Map();
            rows[0].forEach((header, index) => {
                const key = normalizedHeader(header);
                if (!key) return;
                if (headerMap.has(key)) throw new Error("The worksheet contains a duplicate column heading: " + header + ".");
                headerMap.set(key, index);
            });
            const required = ["question type", "subject", "question", "correct answer"];
            const missing = required.filter(header => !headerMap.has(header));
            if (missing.length) throw new Error("Missing required column(s): " + missing.join(", ") + ". Download the PMC template to get the correct headings.");

            const errors = [];
            const imported = [];
            let nonEmptyRows = 0;
            for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
                const cells = rows[rowIndex] || [];
                if (cells.every(value => cellText(value) === "")) continue;
                nonEmptyRows += 1;
                const excelRow = rowIndex + 1;
                if (nonEmptyRows > MAX_QUESTIONS) {
                    errors.push("Row " + excelRow + ": A maximum of 300 questions can be imported at once.");
                    break;
                }
                const getValue = name => {
                    const column = headerMap.get(normalizedHeader(name));
                    return column === undefined ? "" : cells[column];
                };
                try {
                    const question = questionFromRow(getValue);
                    const allowedSubjects = new Set(options.getSelectedSubjects());
                    if (!allowedSubjects.has(question.subject)) {
                        throw new Error(question.subject + " is not selected in the exam's Subjects included settings.");
                    }
                    imported.push(question);
                } catch (error) {
                    errors.push("Row " + excelRow + ": " + (error.message || "Invalid question data."));
                }
            }
            if (!nonEmptyRows) errors.push("The Questions sheet has no question rows.");
            const combined = [...options.getQuestions(), ...imported];
            if (combined.length > MAX_QUESTIONS) errors.push("The draft would contain " + combined.length + " questions. The maximum is 300.");
            if (imported.length && !formatMatches(options.getQuestionFormat(), combined)) {
                errors.push("The selected Question Format does not match the imported and existing question types. Choose Mixed for a paper containing different types.");
            }
            if (errors.length) {
                renderErrors(preview, errors);
                setMessage(errors.length + " issue(s) found. No questions have been added.", true);
                return;
            }

            pendingQuestions = imported;
            const summary = makeElement("p", "hint",
                imported.length + " question(s) validated. Existing draft questions: " + options.getQuestions().length +
                ". Total after import: " + combined.length + ". Import will append; existing questions will not be replaced.");
            preview.appendChild(summary);
            await renderQuestionPreview(preview, imported);
            preview.prepend(summary);
            importButton.hidden = false;
            setMessage("Validation successful. Review the preview, then confirm the import.", false);
        } catch (error) {
            setMessage(error.message || "Could not read this Excel workbook.", true);
        } finally {
            previewButton.disabled = false;
        }
    });

    importButton.addEventListener("click", () => {
        if (!Array.isArray(pendingQuestions) || !pendingQuestions.length) {
            setMessage("Validate an Excel file before importing.", true);
            return;
        }
        const count = pendingQuestions.length;
        options.addQuestions(pendingQuestions);
        pendingQuestions = null;
        importButton.hidden = true;
        preview.hidden = true;
        preview.replaceChildren();
        fileInput.value = "";
        setMessage(count + " question(s) added to the examination draft. Review the question list before saving or publishing.", false);
    });
}
