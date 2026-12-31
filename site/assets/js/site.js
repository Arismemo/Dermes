/* Dermes official website progressive enhancement.
   Zero external dependencies, zero tracking, full keyboard & reduced-motion support. */
(function () {
  "use strict";

  var root = document.documentElement;
  root.classList.add("js-ready");

  /* 1. Scrolled header border separation */
  var header = document.querySelector(".site-header");
  function syncHeader() {
    if (!header) return;
    header.classList.toggle("is-scrolled", window.scrollY > 12);
  }
  syncHeader();
  window.addEventListener("scroll", syncHeader, { passive: true });

  /* 2. Explicit light / dark appearance toggle */
  var themeBtn = document.querySelector("[data-theme-toggle]");
  var storageKey = "dermes-site-theme";
  function effectiveTheme() {
    var explicit = root.getAttribute("data-theme");
    if (explicit === "light" || explicit === "dark") return explicit;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  function syncAdaptiveShots(theme) {
    Array.prototype.forEach.call(document.querySelectorAll("[data-adaptive-shot]"), function (anchor) {
      var target = anchor.getAttribute(theme === "dark" ? "data-dark-src" : "data-light-src");
      if (!target) return;
      anchor.setAttribute("href", target);
      var source = anchor.querySelector("source");
      var img = anchor.querySelector("img");
      if (source) source.setAttribute("srcset", target);
      if (img) img.setAttribute("src", target);
    });
  }
  function applyTheme(next, persist) {
    root.setAttribute("data-theme", next);
    syncAdaptiveShots(next);
    if (themeBtn) {
      var labelLight = themeBtn.getAttribute("data-label-light") || "Switch to light appearance";
      var labelDark = themeBtn.getAttribute("data-label-dark") || "Switch to dark appearance";
      themeBtn.setAttribute("aria-label", next === "dark" ? labelLight : labelDark);
      themeBtn.setAttribute("aria-pressed", String(next === "dark"));
    }
    if (persist) {
      try {
        localStorage.setItem(storageKey, next);
      } catch (_) {}
    }
  }
  try {
    var saved = localStorage.getItem(storageKey);
    if (saved === "light" || saved === "dark") {
      applyTheme(saved, false);
    }
  } catch (_) {}
  if (themeBtn) {
    themeBtn.hidden = false;
    var initCurrent = effectiveTheme();
    var initLight = themeBtn.getAttribute("data-label-light") || "Switch to light appearance";
    var initDark = themeBtn.getAttribute("data-label-dark") || "Switch to dark appearance";
    themeBtn.setAttribute("aria-label", initCurrent === "dark" ? initLight : initDark);
    themeBtn.addEventListener("click", function () {
      var next = effectiveTheme() === "dark" ? "light" : "dark";
      applyTheme(next, true);
    });
  }

  /* 3. Accessible tablist helper (arrow keys + Home/End + click) */
  function bindTablist(container) {
    var tabs = Array.prototype.slice.call(container.querySelectorAll('[role="tab"]'));
    if (!tabs.length) return;

    function activate(targetTab, moveFocus) {
      tabs.forEach(function (tab) {
        var active = tab === targetTab;
        tab.setAttribute("aria-selected", String(active));
        tab.setAttribute("tabindex", active ? "0" : "-1");
        var panelId = tab.getAttribute("aria-controls");
        var panel = panelId ? document.getElementById(panelId) : null;
        if (panel) {
          panel.hidden = !active;
        }
      });
      if (moveFocus) targetTab.focus();
    }

    tabs.forEach(function (tab, idx) {
      tab.addEventListener("click", function () {
        activate(tab, false);
      });
      tab.addEventListener("keydown", function (e) {
        var nextIdx = null;
        if (e.key === "ArrowRight" || e.key === "ArrowDown") {
          nextIdx = (idx + 1) % tabs.length;
        } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
          nextIdx = (idx - 1 + tabs.length) % tabs.length;
        } else if (e.key === "Home") {
          nextIdx = 0;
        } else if (e.key === "End") {
          nextIdx = tabs.length - 1;
        }
        if (nextIdx !== null) {
          e.preventDefault();
          activate(tabs[nextIdx], true);
        }
      });
    });
  }

  Array.prototype.forEach.call(document.querySelectorAll('[role="tablist"]'), bindTablist);

  /* 4. Interactive Workbench controls */
  var wb = document.querySelector("[data-workbench]");
  if (wb) {
    /* 4a. Node switcher */
    var nodeBtns = Array.prototype.slice.call(wb.querySelectorAll("[data-node-option]"));
    var nodeLabel = wb.querySelector("[data-node-label]");
    var nodeNote = wb.querySelector("[data-node-note]");
    nodeBtns.forEach(function (btn) {
      btn.addEventListener("click", function () {
        nodeBtns.forEach(function (b) {
          b.setAttribute("aria-checked", String(b === btn));
        });
        if (nodeLabel) nodeLabel.textContent = btn.getAttribute("data-node-title") || "";
        if (nodeNote) nodeNote.textContent = btn.getAttribute("data-node-cap") || "";
      });
    });

    /* 4b. Subagent log expand/collapse + mid-reply steer simulation */
    var logBtn = wb.querySelector("[data-toggle-sublog]");
    var logBox = wb.querySelector("[data-sublog-box]");
    if (logBtn && logBox) {
      logBtn.addEventListener("click", function () {
        var open = !logBox.hidden;
        logBox.hidden = open;
        logBtn.setAttribute("aria-expanded", String(!open));
        logBtn.textContent = open
          ? logBtn.getAttribute("data-text-show")
          : logBtn.getAttribute("data-text-hide");
      });
    }

    var steerBtn = wb.querySelector("[data-trigger-steer]");
    var steerOut = wb.querySelector("[data-steer-output]");
    var steerReset = wb.querySelector("[data-reset-steer]");
    if (steerBtn && steerOut) {
      steerBtn.addEventListener("click", function () {
        steerOut.hidden = false;
        steerBtn.disabled = true;
      });
    }
    if (steerReset && steerBtn && steerOut) {
      steerReset.addEventListener("click", function () {
        steerOut.hidden = true;
        steerBtn.disabled = false;
        steerBtn.focus();
      });
    }

    /* 4c. Inline command approval (Allow once / Session / Deny + Y/S/N keys when focused inside panel) */
    var approvalCard = wb.querySelector("[data-approval-card]");
    var approvalResult = wb.querySelector("[data-approval-result]");
    var approvalResultText = wb.querySelector("[data-approval-result-text]");
    var approvalReset = wb.querySelector("[data-approval-reset]");
    var approvalPanel = document.getElementById("wb-panel-approval");

    function resolveApproval(decision) {
      if (!approvalCard || !approvalResult || !approvalResultText) return;
      var msgAttr = "data-msg-" + decision;
      var msg = approvalResult.getAttribute(msgAttr) || "";
      approvalResultText.textContent = msg;
      approvalResult.classList.toggle("is-denied", decision === "deny");
      approvalCard.hidden = true;
      approvalResult.hidden = false;
      if (approvalReset) approvalReset.focus();
    }

    Array.prototype.forEach.call(wb.querySelectorAll("[data-approve-choice]"), function (btn) {
      btn.addEventListener("click", function () {
        resolveApproval(btn.getAttribute("data-approve-choice"));
      });
    });

    if (approvalReset && approvalCard && approvalResult) {
      approvalReset.addEventListener("click", function () {
        approvalResult.hidden = true;
        approvalCard.hidden = false;
        var firstChoice = approvalCard.querySelector("[data-approve-choice]");
        if (firstChoice) firstChoice.focus();
      });
    }

    if (approvalPanel) {
      approvalPanel.addEventListener("keydown", function (e) {
        if (!approvalCard || approvalCard.hidden) return;
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        var k = e.key.toLowerCase();
        if (k === "y") {
          e.preventDefault();
          resolveApproval("once");
        } else if (k === "s") {
          e.preventDefault();
          resolveApproval("session");
        } else if (k === "n") {
          e.preventDefault();
          resolveApproval("deny");
        }
      });
    }

    /* 4d. Two-step checkpoint restore confirmation */
    var restoreStart = wb.querySelector("[data-restore-start]");
    var restoreConfirmBox = wb.querySelector("[data-restore-confirm]");
    var restoreApply = wb.querySelector("[data-restore-apply]");
    var restoreCancel = wb.querySelector("[data-restore-cancel]");
    var restoreDone = wb.querySelector("[data-restore-done]");
    var restoreReset = wb.querySelector("[data-restore-reset]");

    if (restoreStart && restoreConfirmBox) {
      restoreStart.addEventListener("click", function () {
        restoreStart.hidden = true;
        restoreConfirmBox.hidden = false;
        if (restoreCancel) restoreCancel.focus();
      });
    }
    if (restoreCancel && restoreStart && restoreConfirmBox) {
      restoreCancel.addEventListener("click", function () {
        restoreConfirmBox.hidden = true;
        restoreStart.hidden = false;
        restoreStart.focus();
      });
    }
    if (restoreApply && restoreConfirmBox && restoreDone) {
      restoreApply.addEventListener("click", function () {
        restoreConfirmBox.hidden = true;
        restoreDone.hidden = false;
        if (restoreReset) restoreReset.focus();
      });
    }
    if (restoreReset && restoreDone && restoreStart) {
      restoreReset.addEventListener("click", function () {
        restoreDone.hidden = true;
        restoreStart.hidden = false;
        restoreStart.focus();
      });
    }

    /* 4e. 4-step read-only connection diagnostics */
    var diagBtn = wb.querySelector("[data-run-diag]");
    var diagItems = Array.prototype.slice.call(wb.querySelectorAll("[data-diag-step]"));
    if (diagBtn && diagItems.length) {
      diagBtn.addEventListener("click", function () {
        diagItems.forEach(function (el) {
          el.textContent = el.getAttribute("data-pass-label") || "OK";
          el.classList.add("wb-diag-pass");
        });
        var doneLabel = diagBtn.getAttribute("data-done-label");
        if (doneLabel) diagBtn.textContent = doneLabel;
      });
    }
  }

  /* 5. On-demand 30-second video loader (zero bytes requested before user action) */
  var videoTrigger = document.querySelector("[data-video-trigger]");
  var videoStage = document.querySelector("[data-video-stage]");
  var videoEl = document.querySelector("[data-video-player]");
  function openAndPlayVideo(autoFocus) {
    if (!videoStage || !videoEl) return;
    var src = videoEl.getAttribute("data-src");
    var firstLoad = false;
    if (src && !videoEl.getAttribute("src")) {
      videoEl.setAttribute("preload", "metadata");
      videoEl.setAttribute("src", src);
      firstLoad = true;
    }
    videoStage.hidden = false;
    if (videoTrigger) videoTrigger.setAttribute("aria-expanded", "true");
    var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduced) {
      var playPromise = videoEl.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(function () {});
      }
    } else if (firstLoad) {
      videoEl.load();
    }
    if (autoFocus) videoEl.focus();
  }
  if (videoTrigger && videoStage && videoEl) {
    videoTrigger.addEventListener("click", function (e) {
      e.preventDefault();
      openAndPlayVideo(true);
    });
  }
  Array.prototype.forEach.call(document.querySelectorAll("[data-jump-video]"), function (jumpLink) {
    jumpLink.addEventListener("click", function (e) {
      var target = document.getElementById("walkthrough-video");
      if (!target) return;
      e.preventDefault();
      openAndPlayVideo(false);
      var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" });
      if (videoEl) videoEl.focus({ preventScroll: true });
    });
  });

  /* 6. Accessible native <dialog> lightbox for screenshots */
  var dialog = document.querySelector("[data-lightbox]");
  var dialogImg = dialog ? dialog.querySelector("img") : null;
  var dialogCaption = dialog ? dialog.querySelector("[data-lightbox-caption]") : null;
  var dialogClose = dialog ? dialog.querySelector("[data-lightbox-close]") : null;
  var lastTrigger = null;

  if (dialog && typeof dialog.showModal === "function" && dialogImg) {
    Array.prototype.forEach.call(document.querySelectorAll("a[data-lightbox-shot]"), function (link) {
      link.addEventListener("click", function (e) {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        var innerImg = link.querySelector("img");
        var targetHref = link.getAttribute("href");
        if (!targetHref) return;
        lastTrigger = link;
        dialogImg.setAttribute("src", targetHref);
        dialogImg.setAttribute("alt", innerImg ? innerImg.getAttribute("alt") || "" : "");
        if (dialogCaption) {
          dialogCaption.textContent = link.getAttribute("data-caption") || "";
        }
        dialog.showModal();
        dialog.focus();
      });
    });

    if (dialogClose) {
      dialogClose.addEventListener("click", function () {
        dialog.close();
      });
    }

    dialog.addEventListener("click", function (e) {
      if (e.target === dialog) {
        dialog.close();
      }
    });

    dialog.addEventListener("close", function () {
      if (lastTrigger && typeof lastTrigger.focus === "function") {
        lastTrigger.focus();
      }
    });
  }
  /* 7. Ensure in-page <details> targets open automatically when linked via anchor */
  Array.prototype.forEach.call(document.querySelectorAll('a[href^="#"]'), function (link) {
    link.addEventListener("click", function () {
      var id = link.getAttribute("href").slice(1);
      if (!id) return;
      var target = document.getElementById(id);
      if (target && target.tagName === "DETAILS") {
        target.open = true;
      }
    });
  });
})();
