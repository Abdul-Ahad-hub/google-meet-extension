// Runs in the context of meet.google.com. Google Meet has no public DOM/API
// contract for this data, so everything below uses best-effort heuristics
// based on visible ARIA labels, data attributes, and text.

let lastKnownMeetingId = null;
let lastKnownTitle = null;

function getMeetingIdFromUrl() {
  const match = window.location.pathname.match(/^\/([a-z]{3}-[a-z]{4}-[a-z]{3})$/i);
  if (match) {
    lastKnownMeetingId = match[1].toLowerCase();
    return lastKnownMeetingId;
  }
  return lastKnownMeetingId;
}

function isMeetingActive() {
  // A "Leave call" control only exists while you're actually in a call
  // (as opposed to the pre-join lobby screen or post-call screen).
  const leaveBtn = document.querySelector('[aria-label*="Leave call" i]');
  return !!leaveBtn;
}

function isCameraOn() {
  const candidates = document.querySelectorAll('[aria-label*="camera" i]');
  for (const el of candidates) {
    const label = el.getAttribute("aria-label") || "";
    if (/turn off camera/i.test(label)) return true;
    if (/turn on camera/i.test(label)) return false;
    const dataMuted = el.getAttribute("data-is-muted");
    if (dataMuted !== null) return dataMuted === "false";
  }
  return false;
}

function detectRole() {
  const bodyText = document.body?.innerText || "";
  if (/you're the meeting host|you are the meeting host/i.test(bodyText)) {
    return "host";
  }
  const hostControl = document.querySelector('[aria-label*="Host controls" i]');
  if (hostControl) return "host";
  return "participant";
}

function getMeetingTitle() {
  const titleNode =
    document.querySelector('[data-meeting-title]') ||
    document.querySelector('[data-call-title]');
  const attrTitle =
    titleNode?.getAttribute("data-meeting-title") ||
    titleNode?.getAttribute("data-call-title") ||
    titleNode?.textContent?.trim();
  if (attrTitle && attrTitle.length > 0) {
    lastKnownTitle = attrTitle;
    return attrTitle;
  }

  // Meet renders the meeting title or code at the bottom-left control bar.
  const bottomCandidates = document.querySelectorAll('[data-tooltip], [jsname="r4nke"], .u6vdEc');
  for (const el of bottomCandidates) {
    const text = el.textContent?.trim();
    if (
      text &&
      text.length >= 2 &&
      text.length <= 100 &&
      !/^(leave call|turn on|turn off|present now|more options|chat|people)/i.test(text)
    ) {
      if (lastKnownMeetingId && text.toLowerCase() === lastKnownMeetingId) continue;
      lastKnownTitle = text;
      return text;
    }
  }

  const docTitle = (document.title || "")
    .replace(/^Meet\s*[-–|]\s*/i, "")
    .replace(/\s*[-–|]\s*Google Meet$/i, "")
    .trim();
  if (
    docTitle &&
    !/^(google )?meet$/i.test(docTitle) &&
    (!lastKnownMeetingId || docTitle.toLowerCase() !== lastKnownMeetingId)
  ) {
    lastKnownTitle = docTitle;
    return docTitle;
  }

  return lastKnownTitle;
}

function getParticipantName() {
  const selfNode =
    document.querySelector('[data-self-name]') ||
    document.querySelector('[data-is-self="true"] [data-tooltip]') ||
    document.querySelector('[data-is-self="true"] span');
  const raw =
    selfNode?.getAttribute("data-self-name") ||
    selfNode?.textContent?.trim() ||
    null;
  if (!raw || /^you$/i.test(raw)) return null;
  return raw.replace(/\s*\(you\)\s*$/i, "").trim() || null;
}

function collectStatus() {
  return {
    meetingActive: isMeetingActive(),
    meetingId: getMeetingIdFromUrl(),
    meetingTitle: getMeetingTitle(),
    participantName: getParticipantName(),
    cameraOn: isCameraOn(),
    role: detectRole(),
    url: window.location.href,
  };
}

// Detect when the host clicks Google Meet's "End the call for everyone" button
// so we can automatically conclude the meeting engagement report.
document.addEventListener(
  "click",
  (event) => {
    const target = event.target instanceof Element ? event.target.closest("button, [role='button'], [role='menuitem']") : null;
    if (!target) return;
    const text = `${target.textContent || ""} ${target.getAttribute("aria-label") || ""}`.trim();
    if (/end (the )?call for everyone|end meeting for all/i.test(text)) {
      const meetingId = getMeetingIdFromUrl();
      if (chrome.runtime?.id && meetingId) {
        chrome.runtime.sendMessage(
          { type: "HOST_ENDED_FOR_EVERYONE", meetingId },
          () => void chrome.runtime.lastError,
        );
      }
    }
  },
  true,
);

// Clean Google Meet Material Design 3 floating prompt when the host leaves
// an active analysis session without clicking "End the call for everyone".
function showHostConcludePrompt(meetingId, meetingTitle) {
  const existing = document.getElementById("meet-engagement-conclude-modal");
  if (existing) existing.remove();

  const overlay = document.createElement("div");
  overlay.id = "meet-engagement-conclude-modal";
  overlay.style.cssText =
    "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;" +
    "background:rgba(0,0,0,0.48);backdrop-filter:blur(2px);padding:16px;" +
    "font-family:'Google Sans','Google Sans Text',Roboto,Arial,sans-serif;";

  const card = document.createElement("div");
  card.style.cssText =
    "background:#ffffff;color:#202124;border-radius:20px;max-width:400px;width:100%;" +
    "padding:24px;box-shadow:0 8px 28px rgba(0,0,0,0.22);border:1px solid #e8eaed;";

  const title = document.createElement("h2");
  title.textContent = "Conclude engagement report?";
  title.style.cssText = "margin:0 0 8px;font-size:18px;font-weight:500;color:#202124;";

  const desc = document.createElement("p");
  desc.textContent =
    `You left ${meetingTitle ? `"${meetingTitle}"` : meetingId || "the call"}. ` +
    "Did you end this meeting for everyone? Concluding generates the final attendance and engagement report.";
  desc.style.cssText = "margin:0 0 20px;font-size:13.5px;line-height:1.5;color:#5f6368;";

  const actions = document.createElement("div");
  actions.style.cssText = "display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;";

  const btnDismiss = document.createElement("button");
  btnDismiss.textContent = "Just I left";
  btnDismiss.style.cssText =
    "height:38px;padding:0 18px;border-radius:999px;border:1px solid #dadce0;background:#ffffff;" +
    "color:#3c4043;font-family:inherit;font-size:13.5px;font-weight:500;cursor:pointer;";

  const btnConclude = document.createElement("button");
  btnConclude.textContent = "Conclude report for everyone";
  btnConclude.style.cssText =
    "height:38px;padding:0 18px;border-radius:999px;border:none;background:#1a73e8;" +
    "color:#ffffff;font-family:inherit;font-size:13.5px;font-weight:500;cursor:pointer;";

  btnDismiss.addEventListener("click", () => {
    overlay.remove();
  });

  btnConclude.addEventListener("click", () => {
    btnConclude.disabled = true;
    btnConclude.textContent = "Concluding…";
    chrome.runtime.sendMessage({ type: "HOST_CONCLUDE_MEETING", meetingId }, () => {
      void chrome.runtime.lastError;
      overlay.remove();
    });
  });

  actions.append(btnDismiss, btnConclude);
  card.append(title, desc, actions);
  overlay.append(card);
  document.body.appendChild(overlay);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "GET_MEET_STATUS") {
    sendResponse(collectStatus());
    return false;
  }
  if (message.type === "SHOW_HOST_CONCLUDE_PROMPT") {
    showHostConcludePrompt(message.meetingId, message.meetingTitle);
    sendResponse({ ok: true });
    return false;
  }
  return false;
});

// Push state transitions (call joined/left, camera toggled, role detected) to background.js.
let lastSignature = "";

function checkAndNotify() {
  if (!chrome.runtime?.id) return;
  const status = collectStatus();
  const sig = `${status.meetingActive}|${status.meetingId}|${status.cameraOn}|${status.role}|${status.meetingTitle || ""}`;
  if (sig === lastSignature) return;
  lastSignature = sig;
  chrome.runtime.sendMessage({ type: "MEET_STATUS_CHANGED", status }, () => {
    void chrome.runtime.lastError;
  });
}

setInterval(checkAndNotify, 2000);
checkAndNotify();
