const PRESETS = {
  orientation: [
    { title: "Orientation", startMin: 0, endMin: 10 },
    { title: "Company values & goals", startMin: 10, endMin: 25 },
    { title: "Q&A", startMin: 25, endMin: 35 },
  ],
  standup: [
    { title: "Check-in & blockers", startMin: 0, endMin: 5 },
    { title: "Sprint updates", startMin: 5, endMin: 15 },
    { title: "Next steps", startMin: 15, endMin: 20 },
  ],
  allhands: [
    { title: "Welcome & updates", startMin: 0, endMin: 10 },
    { title: "Key metrics & demo", startMin: 10, endMin: 25 },
    { title: "Open Q&A", startMin: 25, endMin: 40 },
  ],
  workshop: [
    { title: "Intro & context", startMin: 0, endMin: 10 },
    { title: "Deep dive", startMin: 10, endMin: 35 },
    { title: "Discussion & Q&A", startMin: 35, endMin: 50 },
  ],
};

const SEGMENT_COLORS = [
  "#1a73e8",
  "#1e8e3e",
  "#e37400",
  "#9334e6",
  "#00897b",
  "#d93025",
];

const params = new URLSearchParams(window.location.search);
let linkedMeetingId = params.get("meetingId") || null;
let linkedMeetingTitle = params.get("meetingTitle") || null;
let isLiveMeeting = false;
let topics = [];

const elContext = document.getElementById("meeting-context");
const elTimelineSection = document.getElementById("timeline-section");
const elTimelineBar = document.getElementById("timeline-bar");
const elTimelineLegend = document.getElementById("timeline-legend");
const elTotalBadge = document.getElementById("total-duration-badge");
const elEmptyState = document.getElementById("empty-state");
const elRows = document.getElementById("agenda-rows");
const elStatus = document.getElementById("status-banner");
const btnTheme = document.getElementById("btn-theme");
const btnClear = document.getElementById("btn-clear");
const btnClose = document.getElementById("btn-close");
const btnSave = document.getElementById("btn-save");

function round1(n) {
  return Math.round(n * 10) / 10;
}

function fmtMin(n) {
  const r = round1(Number(n) || 0);
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

// ---------- Theme Sync ----------
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme === "dark" ? "dark" : "light";
}

chrome.storage.local.get(["theme"], (data) => {
  applyTheme(data.theme || "light");
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.theme) {
    applyTheme(changes.theme.newValue || "light");
  }
});

btnTheme.addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  applyTheme(next);
  chrome.storage.local.set({ theme: next });
});

// ---------- Banner & Context ----------
function showBanner(type, text) {
  elStatus.textContent = text;
  elStatus.className = `banner ${type}`;
}

function clearBanner() {
  elStatus.textContent = "";
  elStatus.className = "banner hidden";
}

function renderContext() {
  if (linkedMeetingId) {
    const label = linkedMeetingTitle
      ? `${linkedMeetingTitle} (${linkedMeetingId})`
      : linkedMeetingId;
    elContext.textContent = isLiveMeeting
      ? `Live call: ${label}`
      : `Linked to call: ${label}`;
    elContext.className = isLiveMeeting ? "context-pill live" : "context-pill";
  } else {
    elContext.textContent = "Draft for your next hosted meeting";
    elContext.className = "context-pill";
  }
}

// ---------- Timeline Preview ----------
function renderTimeline() {
  if (topics.length === 0) {
    elTimelineSection.classList.add("hidden");
    elTimelineBar.innerHTML = "";
    elTimelineLegend.innerHTML = "";
    return;
  }

  elTimelineSection.classList.remove("hidden");
  const totalEnd = topics.reduce((max, t) => Math.max(max, Number(t.endMin) || 0), 0);
  const totalSpan = Math.max(
    1,
    topics.reduce((sum, t) => sum + Math.max(0.5, (Number(t.endMin) || 0) - (Number(t.startMin) || 0)), 0),
  );
  elTotalBadge.textContent = `${fmtMin(totalEnd)} min total`;

  elTimelineBar.innerHTML = "";
  elTimelineLegend.innerHTML = "";

  topics.forEach((t, idx) => {
    const color = SEGMENT_COLORS[idx % SEGMENT_COLORS.length];
    const span = Math.max(0.5, (Number(t.endMin) || 0) - (Number(t.startMin) || 0));

    const seg = document.createElement("div");
    seg.className = "timeline-segment";
    seg.style.width = `${(span / totalSpan) * 100}%`;
    seg.style.background = color;
    seg.title = `${t.title || "Untitled topic"} (${fmtMin(t.startMin)}–${fmtMin(t.endMin)} min)`;
    elTimelineBar.appendChild(seg);

    const item = document.createElement("span");
    item.className = "legend-item";
    const dot = document.createElement("span");
    dot.className = "legend-dot";
    dot.style.background = color;
    const text = document.createElement("span");
    text.textContent = `${t.title || "Untitled"} (${fmtMin(t.startMin)}–${fmtMin(t.endMin)}m)`;
    item.append(dot, text);
    elTimelineLegend.appendChild(item);
  });
}

// ---------- Duration Adjustment & Sequential Shift ----------
function adjustDuration(index, deltaMin) {
  const target = topics[index];
  if (!target) return;

  const existingDurations = topics.map((t) =>
    Math.max(1, round1((Number(t.endMin) || 0) - (Number(t.startMin) || 0))),
  );
  const currentDur = round1((Number(target.endMin) || 0) - (Number(target.startMin) || 0));
  const nextDur = Math.max(1, round1(currentDur + deltaMin));

  target.endMin = round1((Number(target.startMin) || 0) + nextDur);

  let cursor = target.endMin;
  for (let i = index + 1; i < topics.length; i++) {
    const dur = existingDurations[i];
    topics[i].startMin = round1(cursor);
    topics[i].endMin = round1(cursor + dur);
    cursor = topics[i].endMin;
  }

  renderRows();
}

// ---------- Topic Table ----------
function renderRows() {
  elEmptyState.classList.toggle("hidden", topics.length > 0);
  elRows.innerHTML = "";

  topics.forEach((topic, idx) => {
    const row = document.createElement("div");
    row.className = "agenda-row";

    const titleInput = document.createElement("input");
    titleInput.type = "text";
    titleInput.placeholder = "e.g. Orientation, Company values, Q&A";
    titleInput.value = topic.title;
    titleInput.addEventListener("input", () => {
      topics[idx].title = titleInput.value;
      renderTimeline();
    });

    const startInput = document.createElement("input");
    startInput.type = "number";
    startInput.min = "0";
    startInput.step = "0.5";
    startInput.value = fmtMin(topic.startMin);
    startInput.setAttribute("aria-label", "Start minute");

    const endInput = document.createElement("input");
    endInput.type = "number";
    endInput.min = "0.5";
    endInput.step = "0.5";
    endInput.value = fmtMin(topic.endMin);
    endInput.setAttribute("aria-label", "End minute");

    const durationLabel = document.createElement("span");
    durationLabel.className = "duration-label";
    const updateDurationLabel = () => {
      const dur = round1((Number(topics[idx].endMin) || 0) - (Number(topics[idx].startMin) || 0));
      durationLabel.textContent = dur > 0 ? `${fmtMin(dur)} min` : "Invalid";
    };
    updateDurationLabel();

    startInput.addEventListener("change", () => {
      const val = Math.max(0, round1(Number(startInput.value) || 0));
      topics[idx].startMin = val;
      startInput.value = fmtMin(val);
      updateDurationLabel();
      renderTimeline();
    });

    endInput.addEventListener("change", () => {
      const val = Math.max(0.5, round1(Number(endInput.value) || 0.5));
      topics[idx].endMin = val;
      endInput.value = fmtMin(val);
      updateDurationLabel();
      renderTimeline();
    });

    const stepper = document.createElement("div");
    stepper.className = "duration-stepper";

    const minusBtn = document.createElement("button");
    minusBtn.type = "button";
    minusBtn.className = "step-btn";
    minusBtn.textContent = "−5m";
    minusBtn.title = "Shorten by 5 minutes and shift later topics";
    minusBtn.addEventListener("click", () => adjustDuration(idx, -5));

    const plusBtn = document.createElement("button");
    plusBtn.type = "button";
    plusBtn.className = "step-btn";
    plusBtn.textContent = "+5m";
    plusBtn.title = "Extend by 5 minutes and shift later topics";
    plusBtn.addEventListener("click", () => adjustDuration(idx, 5));

    stepper.append(minusBtn, durationLabel, plusBtn);

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "del-btn";
    delBtn.textContent = "×";
    delBtn.title = "Remove topic";
    delBtn.setAttribute("aria-label", "Remove topic");
    delBtn.addEventListener("click", () => {
      topics.splice(idx, 1);
      renderRows();
    });

    row.append(titleInput, startInput, endInput, stepper, delBtn);
    elRows.appendChild(row);
  });

  renderTimeline();
}

// ---------- Actions ----------
document.querySelectorAll(".preset-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    clearBanner();
    const preset = PRESETS[btn.dataset.preset];
    if (preset) {
      topics = preset.map((t) => ({ ...t }));
      renderRows();
    }
  });
});

document.querySelectorAll(".quick-add").forEach((btn) => {
  btn.addEventListener("click", () => {
    clearBanner();
    const lastEnd = topics.length ? round1(Number(topics[topics.length - 1].endMin) || 0) : 0;
    topics.push({
      title: btn.dataset.topic ?? "",
      startMin: lastEnd,
      endMin: round1(lastEnd + 10),
    });
    renderRows();
  });
});

btnClear.addEventListener("click", () => {
  clearBanner();
  topics = [];
  renderRows();
});

btnClose.addEventListener("click", () => {
  window.close();
});

btnSave.addEventListener("click", () => {
  clearBanner();

  const cleaned = [];
  for (let i = 0; i < topics.length; i++) {
    const title = String(topics[i].title || "").trim();
    const startMin = round1(Math.max(0, Number(topics[i].startMin) || 0));
    const endMin = round1(Number(topics[i].endMin) || 0);
    if (!title) {
      showBanner("err", `Row ${i + 1} needs a topic title (or remove the empty row).`);
      return;
    }
    if (endMin <= startMin) {
      showBanner("err", `"${title}" must end after its start minute (${fmtMin(startMin)} min).`);
      return;
    }
    cleaned.push({ title, startMin, endMin });
  }

  btnSave.disabled = true;
  btnSave.textContent = "Saving…";

  chrome.runtime.sendMessage(
    {
      type: "HOST_SAVE_AGENDA",
      meetingId: linkedMeetingId,
      agendaTopics: cleaned,
    },
    (res) => {
      btnSave.disabled = false;
      btnSave.textContent = "Save agenda";

      if (!res || !res.ok) {
        showBanner("err", (res && res.error) || "Could not save agenda.");
        return;
      }

      topics = cleaned;
      renderRows();

      if (cleaned.length === 0) {
        showBanner("ok", "Agenda cleared. Your report will use the over-time engagement graph.");
      } else if (isLiveMeeting && linkedMeetingId) {
        showBanner(
          "ok",
          `Saved ${cleaned.length} topic${cleaned.length === 1 ? "" : "s"} and synced to your live meeting.`,
        );
      } else {
        showBanner(
          "ok",
          `Saved ${cleaned.length} topic${cleaned.length === 1 ? "" : "s"}. It will attach automatically when you click Start analysis in Google Meet.`,
        );
      }
    },
  );
});

// ---------- Initial Load ----------
chrome.runtime.sendMessage({ type: "GET_AGENDA", meetingId: linkedMeetingId }, (res) => {
  if (res && res.ok) {
    if (!linkedMeetingId && res.meetingId) linkedMeetingId = res.meetingId;
    if (!linkedMeetingTitle && res.meetingTitle) linkedMeetingTitle = res.meetingTitle;
    isLiveMeeting = !!res.analysisActive;
    if (Array.isArray(res.agendaTopics)) {
      topics = res.agendaTopics.map((t) => ({ ...t }));
    }
  }
  renderContext();
  renderRows();
});
