/* CodeSense — vanilla JavaScript client
 * Reviews code and lets students apply fixes strictly one error at a time.
 * All code displayed in the DOM is safely escaped or assigned via textContent.
 */

(function () {
  "use strict";

  const MAX_BYTES = 200 * 1024;
  const ALLOWED_EXTENSIONS = [".py", ".java", ".c", ".cpp", ".js"];
  const LANGUAGE_NAMES = {
    python: "Python",
    java: "Java",
    c: "C",
    cpp: "C++",
    javascript: "JavaScript",
  };
  const RING_CIRCUMFERENCE = 2 * Math.PI * 46;

  const state = {
    view: "home",
    history: [],
    currentReview: null,
    selectedIssueId: null,
    appliedFixIds: new Set(),
    skippedIssueIds: new Set(),
    studentMode: false,
    confirmDeleteId: null,
  };

  // DOM references
  const sidebar = document.getElementById("sidebar");
  const sidebarBackdrop = document.getElementById("sidebarBackdrop");
  const openSidebarBtn = document.getElementById("openSidebarBtn");
  const closeSidebarBtn = document.getElementById("closeSidebarBtn");
  const newReviewSidebarBtn = document.getElementById("newReviewSidebarBtn");
  const sidebarHistoryList = document.getElementById("sidebarHistoryList");

  const navButtons = document.querySelectorAll("[data-nav]");
  const headerSampleBtn = document.getElementById("headerSampleBtn");

  const views = {
    home: document.getElementById("view-home"),
    results: document.getElementById("view-results"),
    history: document.getElementById("view-history"),
    about: document.getElementById("view-about"),
  };

  const filenameInput = document.getElementById("filenameInput");
  const languageSelect = document.getElementById("languageSelect");
  const fileUploadInput = document.getElementById("fileUploadInput");
  const uploadFileBtn = document.getElementById("uploadFileBtn");
  const loadSampleBtn = document.getElementById("loadSampleBtn");
  const clearCodeBtn = document.getElementById("clearCodeBtn");
  const editorDropZone = document.getElementById("editorDropZone");
  const editorFileMeta = document.getElementById("editorFileMeta");
  const editorSizeMeta = document.getElementById("editorSizeMeta");
  const inputLineNumbers = document.getElementById("inputLineNumbers");
  const codeInput = document.getElementById("codeInput");
  const formError = document.getElementById("formError");
  const runReviewBtn = document.getElementById("runReviewBtn");

  const resultsHeading = document.getElementById("resultsHeading");
  const resultsMeta = document.getElementById("resultsMeta");
  const copyReportBtn = document.getElementById("copyReportBtn");
  const downloadMdBtn = document.getElementById("downloadMdBtn");
  const reviewAgainBtn = document.getElementById("reviewAgainBtn");
  const scoreRingCircle = document.getElementById("scoreRingCircle");
  const scoreValue = document.getElementById("scoreValue");
  const summaryText = document.getElementById("summaryText");
  const severityBreakdown = document.getElementById("severityBreakdown");
  const studentModeToggle = document.getElementById("studentModeToggle");

  const stepperSection = document.getElementById("stepperSection");
  const stepperProgress = document.getElementById("stepperProgress");
  const stepperIndex = document.getElementById("stepperIndex");
  const stepperTitle = document.getElementById("stepperTitle");
  const stepperStatus = document.getElementById("stepperStatus");
  const stepperExplanation = document.getElementById("stepperExplanation");
  const stepperActionNote = document.getElementById("stepperActionNote");
  const prevIssueBtn = document.getElementById("prevIssueBtn");
  const nextIssueBtn = document.getElementById("nextIssueBtn");
  const applySingleFixBtn = document.getElementById("applySingleFixBtn");
  const skipIssueBtn = document.getElementById("skipIssueBtn");
  const resetFixesBtn = document.getElementById("resetFixesBtn");
  const recheckCodeBtn = document.getElementById("recheckCodeBtn");

  const issuesContainer = document.getElementById("issuesContainer");
  const originalCodeViewer = document.getElementById("originalCodeViewer");
  const suggestedCodeViewer = document.getElementById("suggestedCodeViewer");
  const selectedLineNote = document.getElementById("selectedLineNote");
  const workingPanelTitle = document.getElementById("workingPanelTitle");
  const workingPanelMeta = document.getElementById("workingPanelMeta");
  const copySuggestedBtn = document.getElementById("copySuggestedBtn");

  const historyTableContainer = document.getElementById("historyTableContainer");
  const toastEl = document.getElementById("toast");

  let toastTimer = null;

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showToast(message) {
    toastEl.textContent = message;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 2400);
  }

  function showError(message) {
    formError.textContent = message;
    formError.hidden = false;
  }

  function clearError() {
    formError.textContent = "";
    formError.hidden = true;
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + " B";
    return (bytes / 1024).toFixed(1) + " KB";
  }

  function formatDate(isoString) {
    try {
      const date = new Date(isoString);
      return date.toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch (_err) {
      return isoString || "";
    }
  }

  function getScoreClass(score) {
    if (score >= 80) return "score-good";
    if (score >= 55) return "score-mid";
    return "score-low";
  }

  function getScoreStroke(score) {
    if (score >= 80) return "#5f8d6b";
    if (score >= 55) return "#e8b86d";
    return "#c96a6a";
  }

  function getExtension(name) {
    const idx = name.lastIndexOf(".");
    return idx === -1 ? "" : name.slice(idx).toLowerCase();
  }

  function closeMobileSidebar() {
    sidebar.classList.remove("open");
    sidebarBackdrop.hidden = true;
  }

  function openMobileSidebar() {
    sidebar.classList.add("open");
    sidebarBackdrop.hidden = false;
  }

  function switchView(nextView) {
    state.view = nextView;
    Object.keys(views).forEach((key) => {
      const active = key === nextView;
      views[key].hidden = !active;
      views[key].classList.toggle("active", active);
    });

    document.querySelectorAll(".topbar-nav .nav-link").forEach((btn) => {
      const target = btn.getAttribute("data-nav");
      btn.classList.toggle("active", target === nextView || (nextView === "results" && target === "home"));
    });

    closeMobileSidebar();
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function updateEditorMeta() {
    const raw = codeInput.value;
    const lines = raw.length === 0 ? 1 : raw.split("\n").length;
    let gutterText = "";
    for (let i = 1; i <= lines; i += 1) {
      gutterText += i + (i < lines ? "\n" : "");
    }
    inputLineNumbers.textContent = gutterText;

    const bytes = new Blob([raw]).size;
    const langLabel =
      languageSelect.value === "auto"
        ? "Auto-detect"
        : LANGUAGE_NAMES[languageSelect.value] || languageSelect.value;
    const displayFile = filenameInput.value.trim() || "untitled";

    editorFileMeta.textContent = displayFile + " · " + langLabel;
    editorSizeMeta.textContent =
      lines + (lines === 1 ? " line" : " lines") + " · " + formatBytes(bytes) + " / 200 KB";
  }

  function syncGutterScroll() {
    inputLineNumbers.scrollTop = codeInput.scrollTop;
  }

  // Fallback single-issue patch generator for older saved SQLite reviews missing patch data
  function getPatchForIssue(review, issue) {
    if (issue && issue.patch) return issue.patch;
    const lines = String(review.code || "").split("\n");
    const lineNum = Math.max(1, Math.min(lines.length, Number(issue.line) || 1));
    const origLine = lines[lineNum - 1] || "";
    const indent = (origLine.match(/^(\s*)/) || ["", ""])[1];
    const prefix = review.language === "python" ? "#" : "//";
    return {
      kind: "insert_before",
      line: lineNum,
      insert_text: indent + prefix + " TODO (Line " + lineNum + "): " + (issue.suggestion || "Review this line."),
      label: "Add targeted fix note on this line",
    };
  }

  // Build working code containing ONLY the fixes the student chose to apply (+ optional preview of 1 active issue)
  function buildWorkingCodeView(review, appliedSet, previewIssueId) {
    const normalized = String(review.code || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const origLines = normalized.split("\n");
    const issues = review.issues || [];

    const activeIds = new Set(appliedSet);
    const isPreviewing = previewIssueId !== null && !appliedSet.has(previewIssueId);
    if (isPreviewing) {
      activeIds.add(previewIssueId);
    }

    const extraImports = [];
    const replacements = new Map();
    const before = new Map();
    const after = new Map();

    issues.forEach((item) => {
      if (!activeIds.has(item.id)) return;
      const patch = getPatchForIssue(review, item);
      const target = Math.max(1, Math.min(origLines.length, patch.line));
      const tag = previewIssueId === item.id && isPreviewing ? "preview" : "applied";

      if (patch.extra_import) {
        const importExists = new RegExp("^\\s*" + patch.extra_import.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "m").test(normalized);
        const alreadyQueued = extraImports.find((e) => e.text === patch.extra_import);
        if (!importExists && !alreadyQueued) {
          extraImports.push({ text: patch.extra_import, tag: tag });
        } else if (alreadyQueued && tag === "applied") {
          alreadyQueued.tag = "applied";
        }
      }

      if (patch.kind === "replace_line" && typeof patch.new_line === "string") {
        replacements.set(target, { text: patch.new_line, tag: tag });
      } else if (patch.kind === "insert_before" && typeof patch.insert_text === "string") {
        const list = before.get(target) || [];
        list.push({ text: patch.insert_text, tag: tag });
        before.set(target, list);
      } else if (patch.kind === "insert_after" && typeof patch.insert_text === "string") {
        const list = after.get(target) || [];
        list.push({ text: patch.insert_text, tag: tag });
        after.set(target, list);
      }
    });

    const outLines = [];
    const lineTags = {};
    let firstFocusLine = null;
    let addedImports = false;

    function pushText(text, tag, trackFocus) {
      String(text)
        .split("\n")
        .forEach((part) => {
          outLines.push(part);
          const idx = outLines.length;
          if (tag) {
            lineTags[idx] = tag;
            if (trackFocus && firstFocusLine === null) {
              firstFocusLine = idx;
            }
          }
        });
    }

    origLines.forEach((origLine, i) => {
      const lineNum = i + 1;
      if (!addedImports && extraImports.length > 0 && !origLine.trim().startsWith("#")) {
        extraImports.forEach((imp) => pushText(imp.text, imp.tag, false));
        addedImports = true;
      }
      (before.get(lineNum) || []).forEach((entry) => {
        pushText(entry.text, entry.tag, entry.tag === "preview");
      });
      if (replacements.has(lineNum)) {
        const rep = replacements.get(lineNum);
        pushText(rep.text, rep.tag, rep.tag === "preview");
      } else {
        pushText(origLine, null, false);
      }
      (after.get(lineNum) || []).forEach((entry) => {
        pushText(entry.text, entry.tag, entry.tag === "preview");
      });
    });

    if (!addedImports && extraImports.length > 0) {
      const importLines = [];
      const shiftedTags = {};
      extraImports.forEach((imp) => {
        importLines.push(imp.text);
      });
      Object.keys(lineTags).forEach((k) => {
        shiftedTags[Number(k) + importLines.length] = lineTags[k];
      });
      importLines.forEach((_imp, idx) => {
        shiftedTags[idx + 1] = extraImports[idx].tag;
      });
      return {
        code: importLines.concat(outLines).join("\n"),
        lineTags: shiftedTags,
        focusLine: firstFocusLine ? firstFocusLine + importLines.length : 1,
        isPreviewing: isPreviewing,
      };
    }

    return {
      code: outLines.join("\n"),
      lineTags: lineTags,
      focusLine: firstFocusLine,
      isPreviewing: isPreviewing,
    };
  }

  function getPlainWorkingCode(review) {
    return buildWorkingCodeView(review, state.appliedFixIds, null).code;
  }

  async function loadSampleCode() {
    clearError();
    try {
      const res = await fetch("/api/sample");
      if (!res.ok) throw new Error("Could not load sample code.");
      const data = await res.json();
      codeInput.value = data.code;
      filenameInput.value = data.filename;
      languageSelect.value = data.language || "python";
      updateEditorMeta();
      switchView("home");
      showToast("Sample Python file loaded");
    } catch (_err) {
      showError("Could not load the sample code. Check that the server is running.");
    }
  }

  function handleSelectedFile(file) {
    clearError();
    if (!file) return;

    const ext = getExtension(file.name);
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      showError(
        "Unsupported file type '" +
          (ext || "none") +
          "'. Upload one of: " +
          ALLOWED_EXTENSIONS.join(", ") +
          "."
      );
      return;
    }

    if (file.size > MAX_BYTES) {
      showError("File is too large (" + formatBytes(file.size) + "). Please keep uploads under 200 KB.");
      return;
    }

    if (file.size === 0) {
      showError("That file looks empty. Add some code and try again.");
      return;
    }

    const reader = new FileReader();
    reader.onload = function () {
      codeInput.value = String(reader.result || "");
      filenameInput.value = file.name;
      languageSelect.value = "auto";
      updateEditorMeta();
      showToast("Loaded " + file.name);
    };
    reader.onerror = function () {
      showError("Could not read that file. Try pasting its contents directly.");
    };
    reader.readAsText(file);
  }

  function resetFixSession(review) {
    state.appliedFixIds = new Set();
    state.skippedIssueIds = new Set();
    const issues = (review && review.issues) || [];
    state.selectedIssueId = issues.length > 0 ? issues[0].id : null;
  }

  async function submitCodeForReview(code, language, filename, triggerBtn, busyLabel) {
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = busyLabel;
    }

    try {
      const res = await fetch("/api/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: code,
          language: language,
          filename: filename,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (state.view === "home") {
          showError(data.error || "Something went wrong while reviewing your code.");
        } else {
          showToast(data.error || "Could not re-check updated code.");
        }
        return false;
      }

      state.currentReview = data;
      resetFixSession(data);
      renderResults(data);
      switchView("results");
      await fetchHistory();
      return true;
    } catch (_err) {
      if (state.view === "home") {
        showError("Could not reach the server. Please try again.");
      } else {
        showToast("Could not reach the server.");
      }
      return false;
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = triggerBtn === runReviewBtn ? "Run review" : "Re-check updated code";
      }
    }
  }

  async function runReview() {
    clearError();
    const code = codeInput.value;

    if (!code.trim()) {
      showError("Paste your code or upload a file before running a review.");
      codeInput.focus();
      return;
    }

    const byteSize = new Blob([code]).size;
    if (byteSize > MAX_BYTES) {
      showError("Code exceeds the 200 KB limit. Trim it down and try again.");
      return;
    }

    const filename = filenameInput.value.trim();
    if (filename) {
      const ext = getExtension(filename);
      if (ext && !ALLOWED_EXTENSIONS.includes(ext)) {
        showError(
          "Unsupported file extension '" +
            ext +
            "'. Use one of: " +
            ALLOWED_EXTENSIONS.join(", ") +
            "."
        );
        return;
      }
    }

    await submitCodeForReview(code, languageSelect.value, filename, runReviewBtn, "Checking...");
  }

  async function recheckUpdatedCode() {
    if (!state.currentReview) return;
    if (state.appliedFixIds.size === 0) {
      showToast("Apply at least one fix before re-checking");
      return;
    }
    const updatedCode = getPlainWorkingCode(state.currentReview);
    const ok = await submitCodeForReview(
      updatedCode,
      state.currentReview.language,
      state.currentReview.filename,
      recheckCodeBtn,
      "Re-checking..."
    );
    if (ok) {
      showToast("Re-checked your updated code");
    }
  }

  function renderCodePanel(container, code, lineSeverityMap, highlightedLine, customLineTags, fixedSourceLines) {
    const lines = String(code || "").split("\n");
    const html = lines
      .map((lineText, idx) => {
        const lineNum = idx + 1;
        const classes = ["code-line"];
        if (fixedSourceLines && fixedSourceLines.has(lineNum)) {
          classes.push("line-fixed-source");
        } else if (lineSeverityMap && lineSeverityMap[lineNum]) {
          classes.push("has-" + lineSeverityMap[lineNum].toLowerCase());
        }
        if (customLineTags && customLineTags[lineNum]) {
          classes.push("line-" + customLineTags[lineNum]);
        }
        if (highlightedLine && lineNum === highlightedLine) {
          classes.push("highlighted");
        }
        return (
          '<div class="' +
          classes.join(" ") +
          '" data-line="' +
          lineNum +
          '">' +
          '<span class="code-line-num">' +
          lineNum +
          "</span>" +
          '<span class="code-line-text">' +
          (escapeHtml(lineText) || " ") +
          "</span></div>"
        );
      })
      .join("");
    container.innerHTML = html;
  }

  function getLineSeverityMap(issues) {
    const rank = { High: 3, Medium: 2, Low: 1 };
    const map = {};
    (issues || []).forEach((issue) => {
      if (state.appliedFixIds.has(issue.id)) return;
      const current = map[issue.line];
      if (!current || rank[issue.severity] > rank[current]) {
        map[issue.line] = issue.severity;
      }
    });
    return map;
  }

  function getFixedSourceLines(issues) {
    const set = new Set();
    (issues || []).forEach((issue) => {
      if (state.appliedFixIds.has(issue.id)) {
        set.add(issue.line);
      }
    });
    return set;
  }

  function renderStepper(review) {
    const issues = review.issues || [];
    if (issues.length === 0) {
      stepperSection.hidden = true;
      return;
    }

    stepperSection.hidden = false;
    const total = issues.length;
    const fixedCount = state.appliedFixIds.size;
    const skippedCount = state.skippedIssueIds.size;

    let activeIdx = issues.findIndex((item) => item.id === state.selectedIssueId);
    if (activeIdx === -1) {
      activeIdx = 0;
      state.selectedIssueId = issues[0].id;
    }

    const issue = issues[activeIdx];
    const patch = getPatchForIssue(review, issue);
    const isFixed = state.appliedFixIds.has(issue.id);
    const isSkipped = state.skippedIssueIds.has(issue.id);

    stepperProgress.textContent =
      fixedCount +
      " of " +
      total +
      " fixed" +
      (skippedCount > 0 ? " · " + skippedCount + " skipped" : "");

    stepperIndex.textContent = "Error " + (activeIdx + 1) + " of " + total + " · Line " + issue.line;
    stepperTitle.textContent = issue.title;

    stepperStatus.className = "stepper-status";
    if (isFixed) {
      stepperStatus.textContent = "Fixed";
      stepperStatus.classList.add("is-fixed");
    } else if (isSkipped) {
      stepperStatus.textContent = "Skipped";
      stepperStatus.classList.add("is-skipped");
    } else {
      stepperStatus.textContent = issue.severity + " severity";
    }

    stepperExplanation.textContent = state.studentMode
      ? issue.explanation_simple || issue.explanation
      : issue.explanation;

    stepperActionNote.textContent = isFixed
      ? "Applied: " + patch.label
      : "Next single change: " + patch.label;

    prevIssueBtn.disabled = activeIdx === 0;
    nextIssueBtn.disabled = activeIdx >= total - 1;
    applySingleFixBtn.textContent = isFixed ? "Undo this fix" : "Apply this fix";
    skipIssueBtn.disabled = isFixed || isSkipped;
    resetFixesBtn.disabled = fixedCount === 0 && skippedCount === 0;
    recheckCodeBtn.disabled = fixedCount === 0;
  }

  function renderComparison(review, shouldScroll) {
    const issues = review.issues || [];
    const activeIssue = issues.find((i) => i.id === state.selectedIssueId) || null;
    const appliedCount = state.appliedFixIds.size;

    const working = buildWorkingCodeView(
      review,
      state.appliedFixIds,
      activeIssue ? activeIssue.id : null
    );

    renderCodePanel(
      originalCodeViewer,
      review.code,
      getLineSeverityMap(issues),
      activeIssue ? activeIssue.line : null,
      null,
      getFixedSourceLines(issues)
    );

    renderCodePanel(
      suggestedCodeViewer,
      working.code,
      null,
      null,
      working.lineTags,
      null
    );

    selectedLineNote.textContent = activeIssue
      ? "Active error: line " + activeIssue.line
      : "";

    if (appliedCount === 0 && working.isPreviewing) {
      workingPanelTitle.textContent = "Previewing 1 fix";
      workingPanelMeta.textContent = "Not applied yet — click Apply this fix";
    } else if (working.isPreviewing) {
      workingPanelTitle.textContent =
        "Working code (" + appliedCount + " applied + 1 preview)";
      workingPanelMeta.textContent = "Highlighted line previews the current error only";
    } else if (appliedCount > 0) {
      workingPanelTitle.textContent =
        "Working code (" + appliedCount + (appliedCount === 1 ? " fix applied)" : " fixes applied)");
      workingPanelMeta.textContent = "Only fixes you applied are shown";
    } else {
      workingPanelTitle.textContent = "Working code";
      workingPanelMeta.textContent = "Matches your original code";
    }

    if (shouldScroll && activeIssue) {
      const srcEl = originalCodeViewer.querySelector('[data-line="' + activeIssue.line + '"]');
      if (srcEl) srcEl.scrollIntoView({ block: "center", behavior: "smooth" });
      if (working.focusLine) {
        const dstEl = suggestedCodeViewer.querySelector('[data-line="' + working.focusLine + '"]');
        if (dstEl) dstEl.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    }
  }

  function renderIssuesList(review) {
    const issues = review.issues || [];
    if (issues.length === 0) {
      issuesContainer.innerHTML =
        '<div class="empty-issues-box">' +
        "<h3>No issues found. Nice.</h3>" +
        "<p>Your code passed all built-in static checks. Still remember to test edge cases by running it yourself.</p>" +
        "</div>";
      return;
    }

    const groups = [
      { key: "High", label: "High severity", cls: "sev-text-high" },
      { key: "Medium", label: "Medium severity", cls: "sev-text-medium" },
      { key: "Low", label: "Low severity", cls: "sev-text-low" },
    ];

    let html = "";
    groups.forEach((group) => {
      const items = issues.filter((item) => item.severity === group.key);
      if (items.length === 0) return;

      html += '<div class="issue-group">';
      html +=
        '<h3 class="issue-group-title">' +
        '<span class="' +
        group.cls +
        '">' +
        escapeHtml(group.label) +
        "</span>" +
        '<span class="quiet-hint">' +
        items.length +
        (items.length === 1 ? " item" : " items") +
        "</span></h3>";

      items.forEach((item) => {
        const isSelected = state.selectedIssueId === item.id;
        const isFixed = state.appliedFixIds.has(item.id);
        const isSkipped = state.skippedIssueIds.has(item.id);
        const explanation = state.studentMode
          ? item.explanation_simple || item.explanation
          : item.explanation;
        const lineText =
          item.end_line && item.end_line > item.line
            ? "Lines " + item.line + "-" + item.end_line
            : "Line " + item.line;

        const cardClasses = ["issue-card"];
        if (isSelected) cardClasses.push("selected");
        if (isFixed) cardClasses.push("is-fixed");
        if (isSkipped) cardClasses.push("is-skipped");

        const statusLabel = isFixed ? "Fixed" : isSkipped ? "Skipped" : isSelected ? "Reviewing now" : "Pending";
        const statusCls = isFixed ? "fixed" : isSkipped ? "skipped" : "";

        html +=
          '<div class="' +
          cardClasses.join(" ") +
          '" role="button" tabindex="0" data-issue-id="' +
          item.id +
          '">';
        html +=
          '<div class="issue-card-header">' +
          '<span class="issue-title">' +
          escapeHtml(item.title) +
          "</span>" +
          '<span class="issue-meta">' +
          escapeHtml(item.category) +
          " · " +
          escapeHtml(lineText) +
          "</span></div>";
        html +=
          '<div class="issue-detail-grid">' +
          '<div><span class="issue-detail-label">Why this matters</span>' +
          '<p class="issue-detail-text">' +
          escapeHtml(explanation) +
          "</p></div>" +
          '<div><span class="issue-detail-label">Try this instead</span>' +
          '<p class="issue-detail-text">' +
          escapeHtml(item.suggestion) +
          "</p></div></div>";
        if (item.suggested_snippet) {
          html +=
            '<pre class="issue-snippet">' + escapeHtml(item.suggested_snippet) + "</pre>";
        }
        html +=
          '<div class="issue-card-footer">' +
          '<span class="issue-state-text ' +
          statusCls +
          '">' +
          statusLabel +
          "</span>" +
          '<div class="issue-card-btn-row">' +
          '<button type="button" class="issue-inline-btn" data-toggle-fix-id="' +
          item.id +
          '">' +
          (isFixed ? "Undo fix" : "Apply this fix") +
          "</button></div></div>";
        html += "</div>";
      });

      html += "</div>";
    });

    issuesContainer.innerHTML = html;

    issuesContainer.querySelectorAll(".issue-card").forEach((card) => {
      card.addEventListener("click", (event) => {
        if (event.target.closest("[data-toggle-fix-id]")) return;
        const issueId = Number(card.getAttribute("data-issue-id"));
        selectIssue(issueId, true);
      });
      card.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          if (event.target.closest("[data-toggle-fix-id]")) return;
          event.preventDefault();
          const issueId = Number(card.getAttribute("data-issue-id"));
          selectIssue(issueId, true);
        }
      });
    });

    issuesContainer.querySelectorAll("[data-toggle-fix-id]").forEach((btn) => {
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        const id = Number(btn.getAttribute("data-toggle-fix-id"));
        toggleSingleFix(id);
      });
    });
  }

  function advanceToNextPending(review, currentId) {
    const issues = review.issues || [];
    const currentIdx = issues.findIndex((i) => i.id === currentId);
    for (let offset = 1; offset <= issues.length; offset += 1) {
      const next = issues[(currentIdx + offset) % issues.length];
      if (!state.appliedFixIds.has(next.id) && !state.skippedIssueIds.has(next.id)) {
        state.selectedIssueId = next.id;
        return true;
      }
    }
    return false;
  }

  function toggleSingleFix(issueId) {
    const review = state.currentReview;
    if (!review) return;

    state.selectedIssueId = issueId;
    if (state.appliedFixIds.has(issueId)) {
      state.appliedFixIds.delete(issueId);
      showToast("Reverted fix for line " + getIssueLine(review, issueId));
    } else {
      state.skippedIssueIds.delete(issueId);
      state.appliedFixIds.add(issueId);
      const hasMore = advanceToNextPending(review, issueId);
      showToast(hasMore ? "Applied 1 fix — moved to next error" : "Applied final fix — ready to re-check");
    }
    renderStepper(review);
    renderIssuesList(review);
    renderComparison(review, true);
  }

  function skipCurrentIssue() {
    const review = state.currentReview;
    if (!review || !state.selectedIssueId) return;
    if (state.appliedFixIds.has(state.selectedIssueId)) return;

    state.skippedIssueIds.add(state.selectedIssueId);
    const hasMore = advanceToNextPending(review, state.selectedIssueId);
    showToast(hasMore ? "Skipped — showing next error" : "All issues reviewed");
    renderStepper(review);
    renderIssuesList(review);
    renderComparison(review, true);
  }

  function getIssueLine(review, issueId) {
    const found = (review.issues || []).find((i) => i.id === issueId);
    return found ? found.line : 1;
  }

  function selectIssue(issueId, shouldScroll) {
    const review = state.currentReview;
    if (!review) return;
    state.selectedIssueId = issueId;
    renderStepper(review);
    renderIssuesList(review);
    renderComparison(review, shouldScroll);
  }

  function stepIssue(delta) {
    const review = state.currentReview;
    if (!review || !review.issues || review.issues.length === 0) return;
    const issues = review.issues;
    const idx = issues.findIndex((i) => i.id === state.selectedIssueId);
    const nextIdx = Math.max(0, Math.min(issues.length - 1, idx + delta));
    selectIssue(issues[nextIdx].id, true);
  }

  function renderResults(review) {
    const langLabel = LANGUAGE_NAMES[review.language] || review.language;
    const issues = review.issues || [];
    const lineCount = (review.stats && review.stats.lines) || review.code.split("\n").length;

    resultsHeading.textContent = review.filename;
    const engineLabel =
      review.engine_used === "openai-compatible"
        ? "Rule-based + API summary"
        : "Rule-based checks";
    resultsMeta.textContent =
      langLabel +
      " · " +
      lineCount +
      (lineCount === 1 ? " line" : " lines") +
      " · " +
      engineLabel +
      " · " +
      formatDate(review.created_at);

    // Circular score ring
    const score = Math.max(0, Math.min(100, Number(review.score) || 0));
    scoreValue.textContent = String(score);
    scoreRingCircle.style.strokeDasharray = String(RING_CIRCUMFERENCE);
    scoreRingCircle.style.strokeDashoffset = String(
      RING_CIRCUMFERENCE * (1 - score / 100)
    );
    scoreRingCircle.style.stroke = getScoreStroke(score);

    summaryText.textContent = state.studentMode
      ? review.summary_simple || review.summary
      : review.summary;

    const high = issues.filter((i) => i.severity === "High").length;
    const medium = issues.filter((i) => i.severity === "Medium").length;
    const low = issues.filter((i) => i.severity === "Low").length;
    severityBreakdown.innerHTML =
      issues.length === 0
        ? "0 issues flagged"
        : '<span class="sev-text-high">' +
          high +
          ' High</span> · <span class="sev-text-medium">' +
          medium +
          ' Medium</span> · <span class="sev-text-low">' +
          low +
          " Low</span>";

    renderStepper(review);
    renderIssuesList(review);
    renderComparison(review, false);
    renderSidebarHistory();
  }

  function buildMarkdownReport(review) {
    const langLabel = LANGUAGE_NAMES[review.language] || review.language;
    const issues = review.issues || [];
    const lines = [];
    lines.push("# CodeSense Review: " + review.filename);
    lines.push("");
    lines.push("- **Language:** " + langLabel);
    lines.push("- **Score:** " + review.score + " / 100");
    lines.push("- **Date:** " + formatDate(review.created_at));
    lines.push("");
    lines.push("## Summary");
    lines.push(
      state.studentMode ? review.summary_simple || review.summary : review.summary
    );
    lines.push("");
    lines.push("## Things to fix");
    if (issues.length === 0) {
      lines.push("No issues found. Nice.");
    } else {
      issues.forEach((item) => {
        const exp = state.studentMode
          ? item.explanation_simple || item.explanation
          : item.explanation;
        const fixStatus = state.appliedFixIds.has(item.id)
          ? "Fixed"
          : state.skippedIssueIds.has(item.id)
          ? "Skipped"
          : "Pending";
        lines.push(
          "### [" +
            item.severity +
            "] " +
            item.title +
            " (Line " +
            item.line +
            " — " +
            fixStatus +
            ")"
        );
        lines.push("- **Why this matters:** " + exp);
        lines.push("- **Try this instead:** " + item.suggestion);
        if (item.suggested_snippet) {
          lines.push("```" + review.language);
          lines.push(item.suggested_snippet);
          lines.push("```");
        }
        lines.push("");
      });
    }
    lines.push("## Working code");
    lines.push("```" + review.language);
    lines.push(getPlainWorkingCode(review));
    lines.push("```");
    lines.push("");
    lines.push("_Note: CodeSense gives suggestions, not guaranteed fixes._");
    return lines.join("\n");
  }

  async function copyText(text, successMsg) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(successMsg);
    } catch (_err) {
      const area = document.createElement("textarea");
      area.value = text;
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      document.body.removeChild(area);
      showToast(successMsg);
    }
  }

  function downloadMarkdown() {
    if (!state.currentReview) return;
    const md = buildMarkdownReport(state.currentReview);
    const baseName = state.currentReview.filename.replace(/\.[^.]+$/, "");
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = baseName + "-review.md";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast("Downloaded Markdown report");
  }

  function renderSidebarHistory() {
    const items = state.history || [];
    if (items.length === 0) {
      sidebarHistoryList.innerHTML =
        '<p class="sidebar-empty">No saved reviews yet.</p>';
      return;
    }

    const activeId = state.currentReview ? state.currentReview.id : null;
    sidebarHistoryList.innerHTML = items
      .slice(0, 18)
      .map((item) => {
        const lang = LANGUAGE_NAMES[item.language] || item.language;
        const scoreCls = getScoreClass(item.score);
        return (
          '<button type="button" class="sidebar-item' +
          (activeId === item.id && state.view === "results" ? " active" : "") +
          '" data-open-id="' +
          item.id +
          '">' +
          '<span class="sidebar-item-top">' +
          '<span class="sidebar-item-name">' +
          escapeHtml(item.filename) +
          "</span>" +
          '<span class="sidebar-item-score ' +
          scoreCls +
          '">' +
          item.score +
          "</span></span>" +
          '<span class="sidebar-item-meta">' +
          escapeHtml(lang) +
          " · " +
          formatDate(item.created_at) +
          "</span></button>"
        );
      })
      .join("");

    sidebarHistoryList.querySelectorAll("[data-open-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        openReviewById(Number(btn.getAttribute("data-open-id")));
      });
    });
  }

  function renderHistoryTable() {
    const items = state.history || [];
    if (items.length === 0) {
      historyTableContainer.innerHTML =
        '<div class="history-empty">' +
        "<p>No reviews saved yet. Paste a program and run your first check.</p>" +
        '<button type="button" class="btn btn-primary" id="emptyHistoryStartBtn">Start a review</button>' +
        "</div>";
      const btn = document.getElementById("emptyHistoryStartBtn");
      if (btn) btn.addEventListener("click", () => switchView("home"));
      return;
    }

    const rows = items
      .map((item) => {
        const lang = LANGUAGE_NAMES[item.language] || item.language;
        const scoreCls = getScoreClass(item.score);
        const isConfirming = state.confirmDeleteId === item.id;
        return (
          "<tr>" +
          "<td><strong>" +
          escapeHtml(item.filename) +
          "</strong></td>" +
          "<td>" +
          escapeHtml(lang) +
          "</td>" +
          '<td class="num ' +
          scoreCls +
          '">' +
          item.score +
          " / 100</td>" +
          '<td class="num">' +
          item.issue_count +
          "</td>" +
          "<td>" +
          escapeHtml(formatDate(item.created_at)) +
          "</td>" +
          '<td><div class="history-actions">' +
          '<button type="button" class="btn btn-secondary btn-sm" data-open-id="' +
          item.id +
          '">Open</button>' +
          (isConfirming
            ? '<button type="button" class="btn btn-danger-solid" data-confirm-delete="' +
              item.id +
              '">Confirm</button>' +
              '<button type="button" class="btn btn-ghost btn-sm" data-cancel-delete="1">Cancel</button>'
            : '<button type="button" class="btn btn-danger-ghost" data-delete-id="' +
              item.id +
              '">Delete</button>') +
          "</div></td></tr>"
        );
      })
      .join("");

    historyTableContainer.innerHTML =
      '<div class="history-table-wrap"><table class="history-table">' +
      "<thead><tr><th>Filename</th><th>Language</th><th>Score</th><th>Issues</th><th>Date</th><th>Actions</th></tr></thead>" +
      "<tbody>" +
      rows +
      "</tbody></table></div>";

    historyTableContainer.querySelectorAll("[data-open-id]").forEach((btn) => {
      btn.addEventListener("click", () =>
        openReviewById(Number(btn.getAttribute("data-open-id")))
      );
    });
    historyTableContainer.querySelectorAll("[data-delete-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.confirmDeleteId = Number(btn.getAttribute("data-delete-id"));
        renderHistoryTable();
      });
    });
    historyTableContainer.querySelectorAll("[data-cancel-delete]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.confirmDeleteId = null;
        renderHistoryTable();
      });
    });
    historyTableContainer.querySelectorAll("[data-confirm-delete]").forEach((btn) => {
      btn.addEventListener("click", () =>
        deleteReviewById(Number(btn.getAttribute("data-confirm-delete")))
      );
    });
  }

  async function fetchHistory() {
    try {
      const res = await fetch("/api/history");
      if (!res.ok) return;
      const data = await res.json();
      state.history = data.items || [];
      renderSidebarHistory();
      renderHistoryTable();
    } catch (_err) {
      // Quietly leave current history rendered if offline
    }
  }

  async function openReviewById(id) {
    try {
      const res = await fetch("/api/history/" + id);
      if (!res.ok) {
        showToast("Could not open that review");
        return;
      }
      const data = await res.json();
      state.currentReview = data;
      resetFixSession(data);
      renderResults(data);
      switchView("results");
    } catch (_err) {
      showToast("Could not load that review");
    }
  }

  async function deleteReviewById(id) {
    try {
      const res = await fetch("/api/history/" + id, { method: "DELETE" });
      if (!res.ok) {
        showToast("Could not delete review");
        return;
      }
      state.confirmDeleteId = null;
      if (state.currentReview && state.currentReview.id === id) {
        state.currentReview = null;
      }
      await fetchHistory();
      showToast("Review deleted");
    } catch (_err) {
      showToast("Could not delete review");
    }
  }

  // Event listeners
  navButtons.forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      const target = btn.getAttribute("data-nav");
      if (target) {
        switchView(target);
        if (target === "history") fetchHistory();
      }
    });
  });

  openSidebarBtn.addEventListener("click", openMobileSidebar);
  closeSidebarBtn.addEventListener("click", closeMobileSidebar);
  sidebarBackdrop.addEventListener("click", closeMobileSidebar);

  newReviewSidebarBtn.addEventListener("click", () => {
    clearError();
    switchView("home");
    codeInput.focus();
  });

  if (headerSampleBtn) headerSampleBtn.addEventListener("click", loadSampleCode);
  loadSampleBtn.addEventListener("click", loadSampleCode);

  uploadFileBtn.addEventListener("click", () => fileUploadInput.click());
  fileUploadInput.addEventListener("change", () => {
    const file = fileUploadInput.files && fileUploadInput.files[0];
    handleSelectedFile(file);
    fileUploadInput.value = "";
  });

  clearCodeBtn.addEventListener("click", () => {
    codeInput.value = "";
    filenameInput.value = "";
    languageSelect.value = "auto";
    clearError();
    updateEditorMeta();
    codeInput.focus();
  });

  codeInput.addEventListener("input", () => {
    if (!formError.hidden) clearError();
    updateEditorMeta();
  });
  codeInput.addEventListener("scroll", syncGutterScroll);
  filenameInput.addEventListener("input", updateEditorMeta);
  languageSelect.addEventListener("change", updateEditorMeta);

  codeInput.addEventListener("keydown", (event) => {
    if (event.key === "Tab") {
      event.preventDefault();
      const start = codeInput.selectionStart;
      const end = codeInput.selectionEnd;
      const val = codeInput.value;
      codeInput.value = val.slice(0, start) + "    " + val.slice(end);
      codeInput.selectionStart = codeInput.selectionEnd = start + 4;
      updateEditorMeta();
    }
  });

  ["dragenter", "dragover"].forEach((evtName) => {
    editorDropZone.addEventListener(evtName, (event) => {
      event.preventDefault();
      editorDropZone.classList.add("drag-over");
    });
  });
  ["dragleave", "drop"].forEach((evtName) => {
    editorDropZone.addEventListener(evtName, (event) => {
      event.preventDefault();
      editorDropZone.classList.remove("drag-over");
    });
  });
  editorDropZone.addEventListener("drop", (event) => {
    const files = event.dataTransfer && event.dataTransfer.files;
    if (files && files.length > 0) {
      handleSelectedFile(files[0]);
    }
  });

  runReviewBtn.addEventListener("click", runReview);

  prevIssueBtn.addEventListener("click", () => stepIssue(-1));
  nextIssueBtn.addEventListener("click", () => stepIssue(1));
  applySingleFixBtn.addEventListener("click", () => {
    if (state.selectedIssueId) toggleSingleFix(state.selectedIssueId);
  });
  skipIssueBtn.addEventListener("click", skipCurrentIssue);
  resetFixesBtn.addEventListener("click", () => {
    if (!state.currentReview) return;
    resetFixSession(state.currentReview);
    renderResults(state.currentReview);
    showToast("Reset to your original code");
  });
  recheckCodeBtn.addEventListener("click", recheckUpdatedCode);

  studentModeToggle.addEventListener("change", () => {
    state.studentMode = studentModeToggle.checked;
    if (state.currentReview) {
      renderResults(state.currentReview);
    }
  });

  copyReportBtn.addEventListener("click", () => {
    if (!state.currentReview) return;
    copyText(buildMarkdownReport(state.currentReview), "Review report copied");
  });

  downloadMdBtn.addEventListener("click", downloadMarkdown);

  copySuggestedBtn.addEventListener("click", () => {
    if (!state.currentReview) return;
    copyText(getPlainWorkingCode(state.currentReview), "Working code copied");
  });

  reviewAgainBtn.addEventListener("click", () => {
    if (state.currentReview) {
      codeInput.value = getPlainWorkingCode(state.currentReview);
      filenameInput.value = state.currentReview.filename;
      languageSelect.value = state.currentReview.language || "auto";
      updateEditorMeta();
    }
    clearError();
    switchView("home");
    codeInput.focus();
  });

  updateEditorMeta();
  fetchHistory();
})();
