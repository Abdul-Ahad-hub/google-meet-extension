importScripts("config.js");

const OFFSCREEN_URL = "offscreen.html";

let recordingState = {
  recording: false,
  paused: false,
  sessionId: null,
  meetingId: null,
  tabId: null,
  role: "participant",
};

let activeMeeting = {
  meetingId: null,
  meetingRecordId: null,
  meetingTitle: null,
  analysisActive: false,
  role: "participant",
  joinedAt: null,
  endedForEveryone: false,
  agendaTopics: [],
};

let activeAttendance = {
  meetingId: null,
  sessionId: null,
  joinedAt: null,
  role: "participant",
};

let participantPollTimer = null;

// Restore state when the MV3 service worker wakes up.
chrome.storage.session.get(["recordingState", "activeMeeting", "activeAttendance"], (data) => {
  if (data?.recordingState) recordingState = { ...recordingState, ...data.recordingState };
  if (data?.activeMeeting) activeMeeting = { ...activeMeeting, ...data.activeMeeting };
  if (data?.activeAttendance) activeAttendance = { ...activeAttendance, ...data.activeAttendance };
});

async function persistRecordingState(patch) {
  recordingState = { ...recordingState, ...patch };
  await chrome.storage.session.set({ recordingState });
  return recordingState;
}

async function persistActiveMeeting(patch) {
  activeMeeting = { ...activeMeeting, ...patch };
  await chrome.storage.session.set({ activeMeeting });
  return activeMeeting;
}

async function persistActiveAttendance(patch) {
  activeAttendance = { ...activeAttendance, ...patch };
  await chrome.storage.session.set({ activeAttendance });
  return activeAttendance;
}

// ---------- Silent Identity Resolution (no mandatory OAuth wall) ----------

function getProfileUserInfo() {
  return new Promise((resolve) => {
    try {
      chrome.identity.getProfileUserInfo({ accountStatus: "ANY" }, (info) => {
        if (chrome.runtime.lastError || !info) resolve({});
        else resolve(info);
      });
    } catch {
      resolve({});
    }
  });
}

function getAuthTokenSilent() {
  return new Promise((resolve) => {
    try {
      chrome.identity.getAuthToken({ interactive: false }, (token) => {
        if (chrome.runtime.lastError || !token) resolve(null);
        else resolve(token);
      });
    } catch {
      resolve(null);
    }
  });
}

async function resolveIdentity(hints = {}) {
  const { user: stored } = await chrome.storage.local.get(["user"]);
  const profile = await getProfileUserInfo();

  const email = (stored?.email || profile?.email || "").trim() || null;
  const googleId = stored?.googleId || profile?.id || null;
  const fallbackName = email ? email.split("@")[0] : "Meet Participant";
  const name =
    (hints.participantName && hints.participantName.trim()) ||
    stored?.name ||
    fallbackName;

  const resolved = {
    email,
    name,
    picture: stored?.picture || null,
    googleId,
  };

  if (
    !stored ||
    stored.email !== resolved.email ||
    stored.name !== resolved.name ||
    stored.googleId !== resolved.googleId
  ) {
    await chrome.storage.local.set({ user: resolved });
  }
  return resolved;
}

// ---------- Backend HTTP Helpers ----------

class HttpStatusError extends Error {
  constructor(status, path, detail) {
    super(`Backend responded ${status} on ${path}${detail ? `: ${detail}` : ""}`);
    this.status = status;
    this.permanent = status === 400 || status === 413 || status === 422;
  }
}

async function apiRequest(method, path, body) {
  const token = await getAuthTokenSilent();
  const headers = {
    Accept: "application/json",
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  const res = await fetch(CONFIG.BACKEND_BASE_URL + path, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  if (!res.ok) {
    let detail = "";
    try {
      const errBody = await res.json();
      detail = errBody.message
        ? Array.isArray(errBody.message)
          ? errBody.message.join("; ")
          : String(errBody.message)
        : JSON.stringify(errBody).slice(0, 200);
    } catch {
      /* ignore non-JSON body */
    }
    throw new HttpStatusError(res.status, path, detail);
  }

  return res.json();
}

async function postJson(path, body) {
  return apiRequest("POST", path, body);
}

// ---------- Offscreen document management ----------

async function hasOffscreenDocument() {
  const existing = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
  });
  return existing.length > 0;
}

async function ensureOffscreenDocument() {
  if (await hasOffscreenDocument()) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ["USER_MEDIA"],
    justification: "Sample the user's camera during an active Google Meet call and extract face landmarks.",
  });
}

async function closeOffscreenDocumentIfIdle() {
  if (recordingState.recording) return;
  if (await hasOffscreenDocument()) {
    await chrome.offscreen.closeDocument();
  }
}

async function syncStateWithOffscreen() {
  if (!(await hasOffscreenDocument())) {
    if (recordingState.recording) {
      await persistRecordingState({
        recording: false,
        paused: false,
        sessionId: null,
        meetingId: null,
        tabId: null,
      });
    }
    return recordingState;
  }
  try {
    const status = await chrome.runtime.sendMessage({ type: "OFFSCREEN_STATUS" });
    if (status && status.ok) {
      await persistRecordingState({
        recording: !!status.sessionActive,
        paused: !!status.paused,
        sessionId: status.sessionId || recordingState.sessionId,
        meetingId: status.meetingId || recordingState.meetingId,
      });
    }
  } catch {
    /* ignore */
  }
  return recordingState;
}

// ---------- Agenda persistence ----------

async function getSavedAgenda(meetingId) {
  const { agendas } = await chrome.storage.local.get(["agendas"]);
  const map = agendas || {};
  return (meetingId && map[meetingId]) || map.draft || [];
}

async function setSavedAgenda(meetingId, agendaTopics) {
  const { agendas } = await chrome.storage.local.get(["agendas"]);
  const map = { ...(agendas || {}), draft: agendaTopics };
  if (meetingId) map[meetingId] = agendaTopics;
  await chrome.storage.local.set({ agendas: map });
}

// ---------- Capture & Attendance Helpers ----------

async function ensureRecording({ meetingId, role, tabId }) {
  await syncStateWithOffscreen();

  const { stoppedMeetingId } = await chrome.storage.session.get(["stoppedMeetingId"]);
  if (meetingId && meetingId === stoppedMeetingId) {
    return { ok: true, stopped: true };
  }

  if (recordingState.recording && recordingState.meetingId === meetingId) {
    if (recordingState.paused) {
      const res = await chrome.runtime.sendMessage({ type: "OFFSCREEN_RESUME_RECORDING" });
      if (res && res.ok) {
        await persistRecordingState({
          paused: false,
          role: role || recordingState.role,
          tabId: tabId ?? recordingState.tabId,
        });
      }
      return res || { ok: false, error: "Resume failed." };
    }
    return { ok: true, already: true, sessionId: recordingState.sessionId };
  }

  await ensureOffscreenDocument();
  const res = await chrome.runtime.sendMessage({
    type: "OFFSCREEN_START_RECORDING",
    meetingId,
  });
  if (res && res.ok) {
    await persistRecordingState({
      recording: true,
      paused: false,
      sessionId: res.sessionId,
      meetingId,
      role: role || "participant",
      tabId: tabId ?? null,
    });
    return { ok: true, sessionId: res.sessionId };
  }
  return { ok: false, error: (res && res.error) || "Capture failed to start." };
}

async function recordAttendanceJoin({ meetingId, meetingTitle, role, sessionId, participantName }) {
  if (!meetingId) return null;
  const user = await resolveIdentity({ participantName });
  const joinedAt = activeAttendance.meetingId === meetingId && activeAttendance.joinedAt
    ? activeAttendance.joinedAt
    : new Date().toISOString();

  await persistActiveAttendance({
    meetingId,
    sessionId: sessionId || activeAttendance.sessionId || null,
    joinedAt,
    role: role || "participant",
  });

  try {
    const res = await apiRequest(
      "POST",
      `${CONFIG.MEETINGS_BASE}/${encodeURIComponent(meetingId)}/attendance/join`,
      {
        sessionId: sessionId || activeAttendance.sessionId || null,
        participantEmail: user.email,
        participantName: user.name,
        role: role || "participant",
        meetingTitle: meetingTitle || activeMeeting.meetingTitle || null,
        joinedAt,
      },
    );
    if (res?.meetingRecordId) {
      await persistActiveMeeting({ meetingRecordId: res.meetingRecordId });
    }
    return res;
  } catch (err) {
    console.warn("[background] attendance join failed:", err.message);
    return null;
  }
}

async function recordAttendanceLeave({ meetingId, sessionId, leaveReason }) {
  const targetMeetingId = meetingId || activeAttendance.meetingId;
  if (!targetMeetingId) return;
  const user = await resolveIdentity();
  const targetSessionId = sessionId || activeAttendance.sessionId || recordingState.sessionId || null;

  await persistActiveAttendance({
    meetingId: null,
    sessionId: null,
    joinedAt: null,
    role: "participant",
  });

  try {
    await apiRequest(
      "POST",
      `${CONFIG.MEETINGS_BASE}/${encodeURIComponent(targetMeetingId)}/attendance/leave`,
      {
        sessionId: targetSessionId,
        participantEmail: user.email,
        leftAt: new Date().toISOString(),
        leaveReason: leaveReason || "left-call",
      },
    );
  } catch (err) {
    console.warn("[background] attendance leave failed:", err.message);
  }
}

async function stopAndSaveSession({ meetingId, role, endReason, markStopped }) {
  console.log("[background] stopping capture & saving session...", { meetingId, endReason });
  try {
    if (!(await hasOffscreenDocument()) || !recordingState.recording) {
      await persistRecordingState({
        recording: false,
        paused: false,
        sessionId: null,
        meetingId: null,
        tabId: null,
      });
      return { ok: false, error: "No active capture." };
    }

    const stopRes = await chrome.runtime.sendMessage({ type: "OFFSCREEN_STOP_RECORDING" });
    const activeMeetingId = meetingId || stopRes?.meetingId || recordingState.meetingId;
    const activeRole = role || recordingState.role || activeMeeting.role || "participant";

    await persistRecordingState({
      recording: false,
      paused: false,
      sessionId: null,
      meetingId: null,
      tabId: null,
    });
    if (markStopped && activeMeetingId) {
      await chrome.storage.session.set({ stoppedMeetingId: activeMeetingId });
    }
    await closeOffscreenDocumentIfIdle();

    if (!stopRes || !stopRes.ok) {
      return { ok: false, error: (stopRes && stopRes.error) || "Stop failed with no details." };
    }

    const user = await resolveIdentity();
    const record = {
      sessionId: stopRes.sessionId || crypto.randomUUID(),
      userName: user.name || null,
      userEmail: user.email || null,
      userId: user.googleId || null,
      meetingId: activeMeetingId || null,
      meetingTitle: activeMeeting.meetingTitle || null,
      meetingRecordId: activeMeeting.meetingRecordId || null,
      role: activeRole,
      endReason: endReason || "user",
      startedAt: stopRes.startedAt || null,
      savedAt: new Date().toISOString(),
      framesCaptured: stopRes.framesCaptured,
      framesWithFace: stopRes.framesWithFace,
      framesCenterCrop: stopRes.framesCenterCrop,
      avgFrameMs: stopRes.avgFrameMs,
      maxFrameMs: stopRes.maxFrameMs,
      windowsSent: stopRes.windowsSent,
      windowsUnsent: stopRes.windowsUnsent,
    };

    let sessionError = null;
    try {
      await postJson(CONFIG.SESSION_ENDPOINT, record);
    } catch (err) {
      sessionError = err.message;
      console.warn("[background] session post failed:", err.message);
    }

    const store = await chrome.storage.local.get(["sessions"]);
    const sessions = store.sessions || [];
    sessions.push({ ...record, sessionPosted: !sessionError });
    await chrome.storage.local.set({ sessions });

    if (stopRes.windowsUnsent > 0 || sessionError) {
      const parts = [];
      if (stopRes.windowsUnsent > 0) {
        parts.push(`${stopRes.windowsUnsent} window(s) unsent (${stopRes.lastError || "network error"})`);
      }
      if (sessionError) parts.push(`session summary failed (${sessionError})`);
      return { ok: false, error: "Capture stopped, but " + parts.join("; ") + ".", record };
    }
    return { ok: true, record };
  } catch (err) {
    console.error("[background] stopAndSaveSession FAILED:", err.message);
    await closeOffscreenDocumentIfIdle();
    return { ok: false, error: err.message };
  }
}

// ---------- Host Meeting Control Flows ----------

async function startHostAnalysis({ meetingId, meetingTitle, participantName, cameraOn, tabId }) {
  if (!meetingId) return { ok: false, error: "Open a Google Meet call first." };
  await chrome.storage.session.remove(["stoppedMeetingId"]);

  const user = await resolveIdentity({ participantName });
  const agendaTopics = await getSavedAgenda(meetingId);

  const startedAt = new Date().toISOString();
  const res = await apiRequest("POST", `${CONFIG.MEETINGS_BASE}/start`, {
    meetingId,
    meetingTitle: meetingTitle || activeMeeting.meetingTitle || null,
    hostEmail: user.email,
    hostName: user.name,
    startedAt,
    agendaTopics,
  });

  const meeting = res?.meeting;
  await persistActiveMeeting({
    meetingId,
    meetingRecordId: meeting?.id || null,
    meetingTitle: meeting?.meetingTitle || meetingTitle || null,
    analysisActive: true,
    role: "host",
    joinedAt: startedAt,
    endedForEveryone: false,
    agendaTopics: meeting?.agendaTopics || agendaTopics,
  });

  let captureSessionId = recordingState.sessionId;
  let captureError = null;
  if (cameraOn) {
    const rec = await ensureRecording({ meetingId, role: "host", tabId });
    if (rec.ok) captureSessionId = rec.sessionId || captureSessionId;
    else captureError = rec.error;
  }

  await recordAttendanceJoin({
    meetingId,
    meetingTitle: meeting?.meetingTitle || meetingTitle,
    role: "host",
    sessionId: captureSessionId,
    participantName: user.name,
  });

  return {
    ok: true,
    meeting,
    analysisActive: true,
    waitingForCamera: !cameraOn,
    captureError,
  };
}

async function concludeHostMeeting({ meetingId, endedForEveryone = true }) {
  const targetMeetingId = meetingId || activeMeeting.meetingId || recordingState.meetingId;
  if (!targetMeetingId) return { ok: false, error: "No active meeting to conclude." };

  const user = await resolveIdentity();
  await persistActiveMeeting({ endedForEveryone: true });

  if (recordingState.recording) {
    await stopAndSaveSession({
      meetingId: targetMeetingId,
      role: "host",
      endReason: endedForEveryone ? "host-ended-all" : "host-concluded",
      markStopped: true,
    });
  } else {
    await recordAttendanceLeave({
      meetingId: targetMeetingId,
      leaveReason: endedForEveryone ? "host-ended-all" : "host-concluded",
    });
  }

  try {
    await apiRequest(
      "POST",
      `${CONFIG.MEETINGS_BASE}/${encodeURIComponent(targetMeetingId)}/conclude`,
      {
        hostEmail: user.email,
        endedForEveryone,
        concludedAt: new Date().toISOString(),
      },
    );
  } catch (err) {
    console.warn("[background] conclude meeting request failed:", err.message);
  }

  await persistActiveMeeting({
    meetingId: null,
    meetingRecordId: null,
    meetingTitle: null,
    analysisActive: false,
    joinedAt: null,
    endedForEveryone: false,
    agendaTopics: [],
  });

  return { ok: true, concluded: true };
}

// ---------- Participant Status Polling ----------

function stopParticipantPoll() {
  if (participantPollTimer) {
    clearInterval(participantPollTimer);
    participantPollTimer = null;
  }
}

function startParticipantPoll(meetingId, tabId) {
  stopParticipantPoll();
  if (!meetingId) return;
  participantPollTimer = setInterval(() => {
    checkParticipantMeetingStatus(meetingId, tabId).catch(() => {});
  }, 15000);
}

async function checkParticipantMeetingStatus(meetingId, tabId) {
  if (!meetingId) return null;
  try {
    const mStatus = await apiRequest(
      "GET",
      `${CONFIG.MEETINGS_BASE}/${encodeURIComponent(meetingId)}/status`,
    );
    await persistActiveMeeting({
      meetingId,
      meetingRecordId: mStatus.meetingRecordId || activeMeeting.meetingRecordId,
      meetingTitle: mStatus.meetingTitle || activeMeeting.meetingTitle,
      analysisActive: !!mStatus.active,
      agendaTopics: mStatus.agendaTopics || [],
    });

    if (mStatus.status === "concluded" && recordingState.recording) {
      stopParticipantPoll();
      await stopAndSaveSession({
        meetingId,
        role: "participant",
        endReason: "host-concluded",
        markStopped: true,
      });
    } else if (mStatus.active && !recordingState.recording && tabId) {
      try {
        const tabStatus = await chrome.tabs.sendMessage(tabId, { type: "GET_MEET_STATUS" });
        if (tabStatus?.meetingActive && tabStatus?.cameraOn) {
          const rec = await ensureRecording({ meetingId, role: "participant", tabId });
          if (rec.ok && rec.sessionId) {
            await recordAttendanceJoin({
              meetingId,
              meetingTitle: mStatus.meetingTitle || tabStatus.meetingTitle,
              role: "participant",
              sessionId: rec.sessionId,
              participantName: tabStatus.participantName,
            });
          }
        }
      } catch {
        /* tab may not be ready */
      }
    }
    return mStatus;
  } catch {
    return null;
  }
}

// ---------- Tab Close Auto-Save / Leave ----------

chrome.tabs.onRemoved.addListener(async (tabId) => {
  if (recordingState.tabId === tabId || activeMeeting.meetingId) {
    stopParticipantPoll();
    const mId = recordingState.meetingId || activeMeeting.meetingId;
    const role = recordingState.role || activeMeeting.role || "participant";
    if (mId) {
      await recordAttendanceLeave({
        meetingId: mId,
        sessionId: recordingState.sessionId,
        leaveReason: "tab-closed",
      });
    }
    if (CONFIG.AUTO_SAVE_ON_LEAVE && recordingState.recording && recordingState.tabId === tabId) {
      await stopAndSaveSession({
        meetingId: mId,
        role,
        endReason: "tab-closed",
        markStopped: false,
      });
    }
  }
});

// ---------- Message Router ----------

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    switch (message.type) {
      case "GET_IDENTITY": {
        const user = await resolveIdentity({ participantName: message.participantName });
        sendResponse({ ok: true, user });
        break;
      }

      case "UPDATE_IDENTITY": {
        const current = await resolveIdentity();
        const updated = {
          ...current,
          ...(message.name !== undefined ? { name: message.name?.trim() || current.name } : {}),
          ...(message.email !== undefined ? { email: message.email?.trim().toLowerCase() || null } : {}),
        };
        await chrome.storage.local.set({ user: updated });
        sendResponse({ ok: true, user: updated });
        break;
      }

      case "HOST_START_ANALYSIS": {
        try {
          const res = await startHostAnalysis({
            meetingId: message.meetingId,
            meetingTitle: message.meetingTitle,
            participantName: message.participantName,
            cameraOn: !!message.cameraOn,
            tabId: message.tabId ?? sender?.tab?.id ?? null,
          });
          sendResponse(res);
        } catch (err) {
          sendResponse({ ok: false, error: err.message });
        }
        break;
      }

      case "HOST_SAVE_AGENDA": {
        try {
          const agendaTopics = Array.isArray(message.agendaTopics) ? message.agendaTopics : [];
          await setSavedAgenda(message.meetingId || null, agendaTopics);
          if (!activeMeeting.meetingId || !message.meetingId || activeMeeting.meetingId === message.meetingId) {
            await persistActiveMeeting({ agendaTopics });
          }

          if (
            message.meetingId &&
            activeMeeting.analysisActive &&
            activeMeeting.meetingId === message.meetingId
          ) {
            const user = await resolveIdentity();
            await apiRequest(
              "PUT",
              `${CONFIG.MEETINGS_BASE}/${encodeURIComponent(message.meetingId)}/agenda`,
              { hostEmail: user.email, agendaTopics },
            );
          }
          sendResponse({ ok: true, agendaTopics });
        } catch (err) {
          sendResponse({ ok: false, error: err.message });
        }
        break;
      }

      case "GET_AGENDA": {
        const targetMeetingId = message.meetingId || activeMeeting.meetingId || null;
        const agendaTopics =
          activeMeeting.analysisActive &&
          activeMeeting.meetingId === targetMeetingId &&
          Array.isArray(activeMeeting.agendaTopics)
            ? activeMeeting.agendaTopics
            : await getSavedAgenda(targetMeetingId);
        sendResponse({
          ok: true,
          agendaTopics,
          meetingId: targetMeetingId,
          meetingTitle: activeMeeting.meetingTitle || null,
          analysisActive: !!activeMeeting.analysisActive,
          startedAt: activeMeeting.joinedAt || null,
        });
        break;
      }

      case "HOST_ADVANCE_TOPIC": {
        try {
          if (
            !activeMeeting.analysisActive ||
            !activeMeeting.joinedAt ||
            !Array.isArray(activeMeeting.agendaTopics) ||
            activeMeeting.agendaTopics.length < 2
          ) {
            sendResponse({ ok: false, error: "Need at least 2 agenda topics during an active call." });
            break;
          }

          const round1 = (n) => Math.round(n * 10) / 10;
          const topics = activeMeeting.agendaTopics.map((t) => ({ ...t }));
          const startedMs = Date.parse(activeMeeting.joinedAt);
          if (!Number.isFinite(startedMs)) {
            sendResponse({ ok: false, error: "Invalid meeting start timestamp." });
            break;
          }

          const elapsedMin = Math.max(0.1, round1((Date.now() - startedMs) / 60_000));
          let currentIndex =
            typeof message.currentIndex === "number"
              ? message.currentIndex
              : topics.findIndex((t) => elapsedMin >= t.startMin && elapsedMin < t.endMin);
          if (currentIndex < 0) currentIndex = 0;
          currentIndex = Math.min(topics.length - 2, Math.max(0, currentIndex));

          const prevDurations = topics.map((t) =>
            Math.max(1, round1((Number(t.endMin) || 0) - (Number(t.startMin) || 0))),
          );

          const minEnd = round1((Number(topics[currentIndex].startMin) || 0) + 0.1);
          topics[currentIndex].endMin = Math.max(minEnd, elapsedMin);

          let cursor = topics[currentIndex].endMin;
          for (let i = currentIndex + 1; i < topics.length; i++) {
            topics[i].startMin = round1(cursor);
            topics[i].endMin = round1(cursor + prevDurations[i]);
            cursor = topics[i].endMin;
          }

          const targetMeetingId = activeMeeting.meetingId;
          await setSavedAgenda(targetMeetingId, topics);
          await persistActiveMeeting({ agendaTopics: topics });

          if (targetMeetingId) {
            const user = await resolveIdentity();
            await apiRequest(
              "PUT",
              `${CONFIG.MEETINGS_BASE}/${encodeURIComponent(targetMeetingId)}/agenda`,
              { hostEmail: user.email, agendaTopics: topics },
            );
          }

          sendResponse({ ok: true, agendaTopics: topics, elapsedMin });
        } catch (err) {
          sendResponse({ ok: false, error: err.message });
        }
        break;
      }

      case "HOST_CONCLUDE_MEETING": {
        const res = await concludeHostMeeting({
          meetingId: message.meetingId,
          endedForEveryone: message.endedForEveryone !== false,
        });
        sendResponse(res);
        break;
      }

      case "HOST_ENDED_FOR_EVERYONE": {
        const res = await concludeHostMeeting({
          meetingId: message.meetingId,
          endedForEveryone: true,
        });
        sendResponse(res);
        break;
      }

      case "MEET_STATUS_CHANGED": {
        const status = message.status || {};
        const tabId = sender?.tab?.id ?? null;
        await syncStateWithOffscreen();
        await resolveIdentity({ participantName: status.participantName });

        if (status.meetingActive && status.meetingId) {
          await persistActiveMeeting({
            meetingId: status.meetingId,
            meetingTitle: status.meetingTitle || activeMeeting.meetingTitle,
            role: status.role || "participant",
          });

          if (status.role === "participant") {
            if (activeAttendance.meetingId !== status.meetingId) {
              await recordAttendanceJoin({
                meetingId: status.meetingId,
                meetingTitle: status.meetingTitle,
                role: "participant",
                sessionId: recordingState.sessionId,
                participantName: status.participantName,
              });
            }
            const mStatus = await checkParticipantMeetingStatus(status.meetingId, tabId);
            startParticipantPoll(status.meetingId, tabId);

            if (mStatus?.active) {
              if (status.cameraOn) {
                const rec = await ensureRecording({
                  meetingId: status.meetingId,
                  role: "participant",
                  tabId,
                });
                if (rec.ok && rec.sessionId && rec.sessionId !== activeAttendance.sessionId) {
                  await recordAttendanceJoin({
                    meetingId: status.meetingId,
                    meetingTitle: status.meetingTitle,
                    role: "participant",
                    sessionId: rec.sessionId,
                    participantName: status.participantName,
                  });
                }
              } else if (recordingState.recording && !recordingState.paused && CONFIG.PAUSE_WHEN_CAMERA_OFF) {
                if (await hasOffscreenDocument()) {
                  await chrome.runtime.sendMessage({ type: "OFFSCREEN_PAUSE_RECORDING" });
                  await persistRecordingState({ paused: true });
                }
              }
            }
          } else if (status.role === "host" && activeMeeting.analysisActive) {
            if (status.cameraOn) {
              const rec = await ensureRecording({
                meetingId: status.meetingId,
                role: "host",
                tabId,
              });
              if (rec.ok && rec.sessionId && rec.sessionId !== activeAttendance.sessionId) {
                await recordAttendanceJoin({
                  meetingId: status.meetingId,
                  meetingTitle: status.meetingTitle,
                  role: "host",
                  sessionId: rec.sessionId,
                  participantName: status.participantName,
                });
              }
            } else if (recordingState.recording && !recordingState.paused && CONFIG.PAUSE_WHEN_CAMERA_OFF) {
              if (await hasOffscreenDocument()) {
                await chrome.runtime.sendMessage({ type: "OFFSCREEN_PAUSE_RECORDING" });
                await persistRecordingState({ paused: true });
              }
            }
          }
          sendResponse({ ok: true });
          break;
        }

        // User left the Meet call (or is on post-call screen).
        stopParticipantPoll();
        const leavingMeetingId = activeMeeting.meetingId || recordingState.meetingId || status.meetingId;
        const leavingRole = activeMeeting.role || recordingState.role || status.role || "participant";

        if (leavingRole === "participant") {
          if (activeAttendance.meetingId) {
            await recordAttendanceLeave({
              meetingId: activeAttendance.meetingId,
              sessionId: recordingState.sessionId,
              leaveReason: "left-call",
            });
          }
          if (recordingState.recording && CONFIG.AUTO_SAVE_ON_LEAVE) {
            await stopAndSaveSession({
              meetingId: leavingMeetingId,
              role: "participant",
              endReason: "call-ended",
              markStopped: false,
            });
          }
          await persistActiveMeeting({ analysisActive: false });
        } else if (leavingRole === "host") {
          if (recordingState.recording && CONFIG.AUTO_SAVE_ON_LEAVE) {
            await stopAndSaveSession({
              meetingId: leavingMeetingId,
              role: "host",
              endReason: "call-ended",
              markStopped: false,
            });
          }
          if (activeMeeting.analysisActive && !activeMeeting.endedForEveryone && tabId) {
            try {
              await chrome.tabs.sendMessage(tabId, {
                type: "SHOW_HOST_CONCLUDE_PROMPT",
                meetingId: leavingMeetingId,
                meetingTitle: activeMeeting.meetingTitle,
              });
            } catch {
              /* tab might have closed */
            }
          }
        }
        sendResponse({ ok: true });
        break;
      }

      case "GET_RECORDING_STATE": {
        const state = await syncStateWithOffscreen();
        const { stoppedMeetingId } = await chrome.storage.session.get(["stoppedMeetingId"]);
        sendResponse({
          ...state,
          activeMeeting,
          activeAttendance,
          stoppedMeetingId: stoppedMeetingId || null,
        });
        break;
      }

      case "BATCH_READY": {
        try {
          const user = await resolveIdentity();
          await postJson(CONFIG.FRAMES_ENDPOINT, {
            ...message.batch,
            meetingTitle: activeMeeting.meetingTitle || null,
            meetingRecordId: activeMeeting.meetingRecordId || null,
            userEmail: user.email || null,
            userName: user.name || null,
            userId: user.googleId || null,
            landmarkIndices: IMPORTANT_LANDMARKS,
            landmarkCount: IMPORTANT_LANDMARKS.length,
          });
          sendResponse({ ok: true });
        } catch (err) {
          console.warn("[background] batch upload failed:", err.message);
          sendResponse({ ok: false, drop: !!err.permanent, error: err.message });
        }
        break;
      }

      case "SAVE_SESSION": {
        const res = await stopAndSaveSession({
          meetingId: message.meetingId,
          role: message.role,
          endReason: "user",
          markStopped: true,
        });
        sendResponse(res);
        break;
      }

      default:
        sendResponse({ ok: false, error: "Unknown message type." });
    }
  })();

  return true;
});
