// Edit these to match your Google Meet Engagement Wrapper backend. Loaded directly
// by background.js (importScripts) and offscreen.html (<script>), so no build step
// is needed — just edit this file and click Reload on chrome://extensions.

const CONFIG = {
  // Base URL of your Google Meet wrapper backend (no trailing slash). Use https in production.
  BACKEND_BASE_URL: "https://google-meet-engagement-analysis-wrapper.vercel.app",

  // URL of the Analytics Dashboard opened by the "Open dashboard" button in popup.html.
  // Update this to your deployed Vercel dashboard URL once hosted.
  DASHBOARD_URL: "http://localhost:3000",

  // Backend route bases.
  FRAMES_ENDPOINT: "/engagement/frames",
  SESSION_ENDPOINT: "/engagement/sessions",
  MEETINGS_BASE: "/meetings",

  // Sampling pattern: capture for WINDOW_SECONDS (FRAMES_PER_WINDOW frames, evenly
  // spaced: 10 s / 16 = one frame every 625 ms), then rest for BREAK_SECONDS,
  // then start the next window. Cycle = 10 s on + 20 s off = 30 s by default.
  WINDOW_SECONDS: 10,
  FRAMES_PER_WINDOW: 16,
  BREAK_SECONDS: 20,

  // Face crop: the face bounding box (from Face Mesh) is made square and scaled
  // by this factor so some shoulders/body come along with the face.
  CROP_SCALE: 1.5,

  // Every cropped frame is resized to OUTPUT_SIZE x OUTPUT_SIZE x 3 (RGB, uint8).
  OUTPUT_SIZE: 160,

  // If a session ends in the middle of a window, send the incomplete window or drop it.
  SEND_PARTIAL_WINDOW: false,

  // Max unsent windows kept in memory if the backend is unreachable.
  MAX_QUEUED_WINDOWS: 6,

  // Release the camera while the Meet camera is off; resume when it's back on.
  PAUSE_WHEN_CAMERA_OFF: true,

  // Send the session record automatically when the user leaves the call or closes the tab.
  AUTO_SAVE_ON_LEAVE: true,

  // How often queued windows are retried (seconds) while the backend is unreachable.
  RETRY_SECONDS: 15,
};

// The exact 52 landmark indices, in the exact order of inference.py's
// IMPORTANT_LANDMARKS. Note _JAW repeats 454 three times on purpose, to match.
const LANDMARK_GROUPS = {
  left_eye: [33, 133, 159, 145, 153, 154, 155, 160, 161],
  right_eye: [362, 263, 386, 374, 380, 381, 382, 387, 388],
  mouth: [13, 14, 78, 308, 61, 291, 81, 82, 87, 312],
  nose: [1, 2, 98, 327, 168],
  jaw: [152, 13, 14, 234, 454, 454, 454],
  left_brow: [70, 63, 105, 66, 107, 55],
  right_brow: [336, 296, 334, 293, 300, 283],
};

const IMPORTANT_LANDMARKS = [
  ...LANDMARK_GROUPS.left_eye,
  ...LANDMARK_GROUPS.right_eye,
  ...LANDMARK_GROUPS.mouth,
  ...LANDMARK_GROUPS.nose,
  ...LANDMARK_GROUPS.jaw,
  ...LANDMARK_GROUPS.left_brow,
  ...LANDMARK_GROUPS.right_brow,
];
