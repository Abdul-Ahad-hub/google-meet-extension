const elUserName = document.getElementById("user-name");
const elUserEmail = document.getElementById("user-email");
const elUserAvatar = document.getElementById("user-avatar");

const btnEditIdentity = document.getElementById("btn-edit-identity");
const btnCancelIdentity = document.getElementById("btn-cancel-identity");
const identityForm = document.getElementById("identity-form");
const inputUserName = document.getElementById("input-user-name");
const inputUserEmail = document.getElementById("input-user-email");

const viewHost = document.getElementById("view-host");
const viewParticipant = document.getElementById("view-participant");

const elMeeting = document.getElementById("status-meeting");
const elMeetingId = document.getElementById("status-meeting-id");
const elRole = document.getElementById("status-role");
const elCamera = document.getElementById("status-camera");
const elRecording = document.getElementById("status-recording");
const elError = document.getElementById("error-box");
const elSaveHint = document.getElementById("save-hint");

const btnStartAnalysis = document.getElementById("btn-start-analysis");
const btnOpenAgenda = document.getElementById("btn-open-agenda");
const btnDashboard = document.getElementById("btn-dashboard");
const btnEnableCamera = document.getElementById("btn-enable-camera");

const elPMeetingTitle = document.getElementById("p-meeting-title");
const elPMeetingId = document.getElementById("p-meeting-id");
const elPJoinedAt = document.getElementById("p-joined-at");
const elPCamera = document.getElementById("p-camera");
const elPMonitoring = document.getElementById("p-monitoring");
const elPError = document.getElementById("p-error-box");
const btnPEnableCamera = document.getElementById("btn-p-enable-camera");

const agendaBadge = document.getElementById("agenda-badge");
const agendaEmpty = document.getElementById("agenda-empty");
const agendaSaved = document.getElementById("agenda-saved");
const agendaMiniBar = document.getElementById("agenda-mini-bar");
const agendaSummaryList = document.getElementById("agenda-summary-list");
const agendaLive = document.getElementById("agenda-live");
const agendaCurrentTopic = document.getElementById("agenda-current-topic");
const agendaElapsed = document.getElementById("agenda-elapsed");
const agendaLiveProgress = document.getElementById("agenda-live-progress");
const agendaUpNext = document.getElementById("agenda-up-next");
const btnNextTopic = document.getElementById("btn-next-topic");
const btnTheme = document.getElementById("btn-theme");

const SEGMENT_COLORS = ["#1a73e8", "#1e8e3e", "#e37400", "#9334e6", "#00897b", "#d93025"];

let pollTimer = null;
let liveClockTimer = null;
let currentTabId = null;
let lastKnownStatus = null;
let lastRecState = null;
let agendaTopics = [];
let loadedAgendaMeetingId = undefined;
let currentLiveTopicIndex = 0;
let currentUser = null;

// ---------- Theme ----------
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme === "dark" ? "dark" : "light";
}

chrome.storage.local.get(["theme"], (data) => {
  applyTheme(data.theme || "light");
});

if (btnTheme) {
  btnTheme.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(next);
    chrome.storage.local.set({ theme: next });
  });
}

// ---------- Identity ----------
function renderIdentity(user) {
  currentUser = user || {};
  const name = currentUser.name || "Meet User";
  const email = currentUser.email || "No email detected (click edit)";
  elUserName.textContent = name;
  elUserEmail.textContent = email;
  elUserAvatar.textContent = (name || "M").trim().charAt(0).toUpperCase();
}

function refreshIdentity(participantName) {
  chrome.runtime.sendMessage({ type: "GET_IDENTITY", participantName }, (res) => {
    if (res && res.ok && res.user) renderIdentity(res.user);
  });
}

btnEditIdentity.addEventListener("click", () => {
  inputUserName.value = currentUser?.name || "";
  inputUserEmail.value = currentUser?.email || "";
  identityForm.classList.toggle("hidden");
});

btnCancelIdentity.addEventListener("click", () => {
  identityForm.classList.add("hidden");
});

identityForm.addEventListener("submit", (e) => {
  e.preventDefault();
  chrome.runtime.sendMessage(
    {
      type: "UPDATE_IDENTITY",
      name: inputUserName.value,
      email: inputUserEmail.value,
    },
    (res) => {
      if (res && res.ok) renderIdentity(res.user);
      identityForm.classList.add("hidden");
    },
  );
});

// ---------- Errors ----------
function showError(msg) {
  for (const el of [elError, elPError]) {
    if (el) {
      el.textContent = msg;
      el.classList.remove("hidden");
    }
  }
}

function clearError() {
  for (const el of [elError, elPError]) {
    if (el) {
      el.textContent = "";
      el.classList.add("hidden");
    }
  }
}

// ---------- Camera permission ----------
async function checkCameraPermission() {
  let granted = false;
  try {
    if (navigator.permissions && navigator.permissions.query) {
      const status = await navigator.permissions.query({ name: "camera" });
      granted = status.state === "granted";
    } else {
      const data = await chrome.storage.local.get(["cameraGranted"]);
      granted = !!data.cameraGranted;
    }
  } catch {
    const data = await chrome.storage.local.get(["cameraGranted"]);
    granted = !!data.cameraGranted;
  }
  btnEnableCamera.classList.toggle("hidden", granted);
  btnPEnableCamera.classList.toggle("hidden", granted);
}

for (const btn of [btnEnableCamera, btnPEnableCamera]) {
  btn.addEventListener("click", () => chrome.runtime.openOptionsPage());
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) checkCameraPermission();
});

// ---------- Dashboard Link ----------
btnDashboard.addEventListener("click", () => {
  const url = (typeof CONFIG !== "undefined" && CONFIG.DASHBOARD_URL) || "https://meeting-dashboard-two-omega.vercel.app";
  chrome.tabs.create({ url });
});

// ---------- Agenda Card & Live Topic Tracker ----------
function fmtMin(n) {
  const r = Math.round((Number(n) || 0) * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

function fmtClock(totalSec) {
  const s = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (v) => String(v).padStart(2, "0");
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function loadAgenda(meetingId) {
  loadedAgendaMeetingId = meetingId || null;
  chrome.runtime.sendMessage({ type: "GET_AGENDA", meetingId: loadedAgendaMeetingId }, (res) => {
    if (res && res.ok && Array.isArray(res.agendaTopics)) {
      agendaTopics = res.agendaTopics.map((t) => ({ ...t }));
      renderAgendaCard();
    }
  });
}

function renderAgendaCard() {
  const activeTopics =
    lastRecState?.activeMeeting?.analysisActive &&
    Array.isArray(lastRecState.activeMeeting.agendaTopics)
      ? lastRecState.activeMeeting.agendaTopics
      : agendaTopics;

  if (!Array.isArray(activeTopics) || activeTopics.length === 0) {
    agendaBadge.textContent = "Optional";
    agendaBadge.className = "agenda-badge";
    btnOpenAgenda.textContent = "Define";
    agendaEmpty.classList.remove("hidden");
    agendaSaved.classList.add("hidden");
    agendaLive.classList.add("hidden");
    return;
  }

  const totalEnd = activeTopics.reduce((max, t) => Math.max(max, Number(t.endMin) || 0), 0);
  agendaBadge.textContent = `${activeTopics.length} topic${activeTopics.length === 1 ? "" : "s"} · ${fmtMin(totalEnd)}m`;
  agendaBadge.className = "agenda-badge has-items";
  btnOpenAgenda.textContent = "Edit";
  agendaEmpty.classList.add("hidden");

  const isLive = !!(lastRecState?.activeMeeting?.analysisActive && lastRecState?.activeMeeting?.joinedAt);
  if (isLive) {
    agendaSaved.classList.add("hidden");
    agendaLive.classList.remove("hidden");

    const startedMs = Date.parse(lastRecState.activeMeeting.joinedAt);
    const elapsedSec = Number.isFinite(startedMs) ? Math.max(0, Math.floor((Date.now() - startedMs) / 1000)) : 0;
    const elapsedMin = elapsedSec / 60;

    let idx = activeTopics.findIndex((t) => elapsedMin >= t.startMin && elapsedMin < t.endMin);
    if (idx === -1) {
      idx = elapsedMin < activeTopics[0].startMin ? 0 : activeTopics.length - 1;
    }
    currentLiveTopicIndex = idx;

    const cur = activeTopics[idx];
    const next = activeTopics[idx + 1] || null;
    agendaCurrentTopic.textContent = `Now: ${cur.title} (${fmtMin(cur.startMin)}–${fmtMin(cur.endMin)}m)`;
    agendaElapsed.textContent = fmtClock(elapsedSec);

    const span = Math.max(0.1, (Number(cur.endMin) || 0) - (Number(cur.startMin) || 0));
    const pct = Math.min(100, Math.max(4, ((elapsedMin - (Number(cur.startMin) || 0)) / span) * 100));
    agendaLiveProgress.style.width = `${pct}%`;

    if (next) {
      agendaUpNext.textContent = `Next: ${next.title} (${fmtMin(next.startMin)}m)`;
      btnNextTopic.classList.remove("hidden");
    } else {
      agendaUpNext.textContent = "Final topic in agenda";
      btnNextTopic.classList.add("hidden");
    }
    return;
  }

  agendaLive.classList.add("hidden");
  agendaSaved.classList.remove("hidden");

  const totalSpan = Math.max(
    1,
    activeTopics.reduce((s, t) => s + Math.max(0.5, (Number(t.endMin) || 0) - (Number(t.startMin) || 0)), 0),
  );
  agendaMiniBar.innerHTML = "";
  activeTopics.forEach((t, idx) => {
    const span = Math.max(0.5, (Number(t.endMin) || 0) - (Number(t.startMin) || 0));
    const seg = document.createElement("div");
    seg.className = "agenda-mini-seg";
    seg.style.width = `${(span / totalSpan) * 100}%`;
    seg.style.background = SEGMENT_COLORS[idx % SEGMENT_COLORS.length];
    seg.title = `${t.title} (${fmtMin(t.startMin)}–${fmtMin(t.endMin)}m)`;
    agendaMiniBar.appendChild(seg);
  });

  agendaSummaryList.innerHTML = "";
  activeTopics.slice(0, 4).forEach((t) => {
    const li = document.createElement("li");
    li.className = "agenda-summary-item";
    const name = document.createElement("span");
    name.className = "agenda-summary-name";
    name.textContent = t.title;
    const time = document.createElement("span");
    time.className = "agenda-summary-time";
    time.textContent = `${fmtMin(t.startMin)}–${fmtMin(t.endMin)}m`;
    li.append(name, time);
    agendaSummaryList.appendChild(li);
  });

  if (activeTopics.length > 4) {
    const more = document.createElement("li");
    more.className = "agenda-summary-more";
    more.textContent = `+${activeTopics.length - 4} more topic${activeTopics.length - 4 === 1 ? "" : "s"}`;
    agendaSummaryList.appendChild(more);
  }
}

btnOpenAgenda.addEventListener("click", () => {
  const url = new URL(chrome.runtime.getURL("agenda.html"));
  const mId = lastKnownStatus?.meetingId || lastRecState?.activeMeeting?.meetingId;
  const mTitle = lastKnownStatus?.meetingTitle || lastRecState?.activeMeeting?.meetingTitle;
  if (mId) url.searchParams.set("meetingId", mId);
  if (mTitle) url.searchParams.set("meetingTitle", mTitle);
  chrome.tabs.create({ url: url.toString() });
});

btnNextTopic.addEventListener("click", () => {
  clearError();
  btnNextTopic.disabled = true;
  btnNextTopic.textContent = "Advancing…";
  chrome.runtime.sendMessage(
    { type: "HOST_ADVANCE_TOPIC", currentIndex: currentLiveTopicIndex },
    (res) => {
      btnNextTopic.disabled = false;
      btnNextTopic.textContent = "Next topic →";
      if (!res || !res.ok) {
        showError((res && res.error) || "Could not advance to next topic.");
        return;
      }
      agendaTopics = (res.agendaTopics || []).map((t) => ({ ...t }));
      if (lastRecState?.activeMeeting) {
        lastRecState.activeMeeting.agendaTopics = agendaTopics;
      }
      renderAgendaCard();
    },
  );
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.agendas) {
    loadAgenda(lastKnownStatus?.meetingId || lastRecState?.activeMeeting?.meetingId || null);
  }
  if (area === "local" && changes.theme) {
    applyTheme(changes.theme.newValue || "light");
  }
});

// ---------- Host Start / Conclude Analysis ----------
btnStartAnalysis.addEventListener("click", () => {
  clearError();
  const isActive = !!lastRecState?.activeMeeting?.analysisActive;
  btnStartAnalysis.disabled = true;

  if (!isActive) {
    btnStartAnalysis.textContent = "Starting…";
    chrome.runtime.sendMessage(
      {
        type: "HOST_START_ANALYSIS",
        meetingId: lastKnownStatus?.meetingId,
        meetingTitle: lastKnownStatus?.meetingTitle,
        participantName: lastKnownStatus?.participantName,
        cameraOn: !!lastKnownStatus?.cameraOn,
        tabId: currentTabId,
      },
      (res) => {
        btnStartAnalysis.disabled = false;
        if (!res || !res.ok) {
          btnStartAnalysis.textContent = "Start analysis";
          showError((res && res.error) || "Could not start engagement analysis.");
          return;
        }
        elSaveHint.textContent = res.waitingForCamera
          ? "Analysis started! Turn on your camera to include your own windows."
          : "Live engagement analysis running for all participants.";
        requestStatus(currentTabId);
      },
    );
  } else {
    btnStartAnalysis.textContent = "Concluding…";
    chrome.runtime.sendMessage(
      {
        type: "HOST_CONCLUDE_MEETING",
        meetingId: lastKnownStatus?.meetingId || lastRecState?.activeMeeting?.meetingId,
      },
      (res) => {
        btnStartAnalysis.disabled = false;
        if (!res || !res.ok) {
          btnStartAnalysis.textContent = "End & conclude report";
          showError((res && res.error) || "Could not conclude meeting report.");
          return;
        }
        elSaveHint.textContent = "Report concluded! Open dashboard to view the full meeting report.";
        requestStatus(currentTabId);
      },
    );
  }
});

// ---------- Live Meet Polling ----------
async function getActiveMeetTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (tab && tab.url && tab.url.startsWith("https://meet.google.com/")) {
    return tab;
  }
  return null;
}

function requestStatus(tabId) {
  if (!tabId) {
    renderNoMeeting();
    return;
  }
  chrome.tabs.sendMessage(tabId, { type: "GET_MEET_STATUS" }, (status) => {
    if (chrome.runtime.lastError || !status) {
      renderNoMeeting();
      return;
    }
    renderStatus(status);
  });
}

function renderNoMeeting() {
  lastKnownStatus = null;
  viewParticipant.classList.add("hidden");
  viewHost.classList.remove("hidden");

  elMeeting.textContent = "Not detected";
  elMeeting.className = "status-value muted";
  elMeetingId.textContent = "—";
  elRole.textContent = "—";
  elCamera.textContent = "Off";
  elCamera.className = "status-value muted";
  elRecording.textContent = "Idle";
  elRecording.className = "status-value muted";

  btnStartAnalysis.disabled = true;
  btnStartAnalysis.textContent = "Start analysis";
  btnStartAnalysis.classList.remove("danger");
  elSaveHint.textContent = "Join a Google Meet call as host to start engagement analysis, or open your dashboard.";

  if (loadedAgendaMeetingId !== null) {
    loadAgenda(null);
  } else {
    renderAgendaCard();
  }
}

function renderStatus(status) {
  lastKnownStatus = status;
  if (status.participantName) refreshIdentity(status.participantName);

  const targetMeetingId = status.meetingId || null;
  if (loadedAgendaMeetingId !== targetMeetingId) {
    loadAgenda(targetMeetingId);
  }

  chrome.runtime.sendMessage({ type: "GET_RECORDING_STATE" }, (rec) => {
    lastRecState = rec;
    const isRecording = !!(rec && rec.recording);
    const isPaused = !!(rec && rec.paused);
    const analysisActive = !!(rec?.activeMeeting?.analysisActive);

    // Participant UI when actively inside a call and NOT host
    if (status.meetingActive && status.role === "participant") {
      viewHost.classList.add("hidden");
      viewParticipant.classList.remove("hidden");

      elPMeetingTitle.textContent = status.meetingTitle || "Google Meet";
      elPMeetingId.textContent = status.meetingId || "—";
      const joinedAt = rec?.activeAttendance?.joinedAt;
      elPJoinedAt.textContent = joinedAt
        ? new Date(joinedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
        : "Just now";
      elPCamera.textContent = status.cameraOn ? "On" : "Off";
      elPCamera.className = status.cameraOn ? "status-value ok" : "status-value muted";

      if (isRecording && !isPaused) {
        elPMonitoring.textContent = "Active";
        elPMonitoring.className = "status-value ok";
      } else if (isRecording && isPaused) {
        elPMonitoring.textContent = "Paused (camera off)";
        elPMonitoring.className = "status-value muted";
      } else if (analysisActive) {
        elPMonitoring.textContent = status.cameraOn ? "Starting…" : "Turn camera on";
        elPMonitoring.className = "status-value muted";
      } else {
        elPMonitoring.textContent = "Waiting for host";
        elPMonitoring.className = "status-value muted";
      }
      return;
    }

    // Host UI (or lobby)
    viewParticipant.classList.add("hidden");
    viewHost.classList.remove("hidden");

    elMeeting.textContent = status.meetingActive ? (status.meetingTitle || "In progress") : "Lobby";
    elMeeting.className = status.meetingActive ? "status-value ok" : "status-value muted";

    elMeetingId.textContent = status.meetingId || "—";
    elRole.textContent = status.role === "host" ? "Host" : "Participant";

    elCamera.textContent = status.cameraOn ? "On" : "Off";
    elCamera.className = status.cameraOn ? "status-value ok" : "status-value muted";

    if (analysisActive) {
      if (Array.isArray(rec?.activeMeeting?.agendaTopics)) {
        agendaTopics = rec.activeMeeting.agendaTopics.map((t) => ({ ...t }));
      }
      elRecording.textContent = isRecording
        ? isPaused
          ? "Active (cam off)"
          : "Capturing…"
        : "Active";
      elRecording.className = "status-value ok";
      btnStartAnalysis.disabled = false;
      btnStartAnalysis.textContent = "End & conclude report";
      btnStartAnalysis.classList.add("danger");
      elSaveHint.textContent =
        "Host analysis active. Participants are being tracked automatically.";
    } else {
      elRecording.textContent = "Idle";
      elRecording.className = "status-value muted";
      btnStartAnalysis.disabled = !status.meetingActive;
      btnStartAnalysis.textContent = "Start analysis";
      btnStartAnalysis.classList.remove("danger");
      elSaveHint.textContent = status.meetingActive
        ? "Define an optional agenda or click Start analysis to begin monitoring."
        : "Join the Google Meet call as host to start analysis.";
    }

    renderAgendaCard();
  });
}

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  if (liveClockTimer) clearInterval(liveClockTimer);
  const tick = async () => {
    const tab = await getActiveMeetTab();
    if (!tab) {
      renderNoMeeting();
      return;
    }
    currentTabId = tab.id;
    requestStatus(tab.id);
  };
  pollTimer = setInterval(tick, 1200);
  liveClockTimer = setInterval(() => {
    if (lastRecState?.activeMeeting?.analysisActive && agendaTopics.length > 0) {
      renderAgendaCard();
    }
  }, 1000);
  tick();
}

// ---------- Init ----------
refreshIdentity();
checkCameraPermission();
loadAgenda(null);
startPolling();
