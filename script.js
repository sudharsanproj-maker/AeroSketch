/**
 * Air Canvas – script.js  (v1 + Sparks)
 * Original v1 accuracy feel restored, with the spark particle system added.
 *
 * Gestures:
 *  - Index finger only (point) → HOVER
 *  - Pinch (index + thumb close) → DRAW  [cursor = midpoint of pinch]
 *  - Peace / V-sign (index + middle up) → ERASE
 */

import {
  HandLandmarker,
  FilesetResolver,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs";

// ─── DOM Refs ────────────────────────────────────────────────────────────────
const video           = document.getElementById("webcam");
const mirrorCanvas    = document.getElementById("mirrorCanvas");
const drawCanvas      = document.getElementById("drawCanvas");
const cursorEl        = document.getElementById("cursor");
const statusPill      = document.getElementById("statusPill");
const statusText      = document.getElementById("statusText");
const loadingOverlay  = document.getElementById("loadingOverlay");
const brushSizeSlider = document.getElementById("brushSize");
const brushSizeValue  = document.getElementById("brushSizeValue");
const clearBtn        = document.getElementById("clearBtn");
const undoBtn         = document.getElementById("undoBtn");
const saveBtn         = document.getElementById("saveBtn");
const colorBtns       = document.querySelectorAll(".color-btn");

// ─── Spark Canvas ─────────────────────────────────────────────────────────────
const sparkCanvas = document.createElement("canvas");
sparkCanvas.id = "sparkCanvas";
sparkCanvas.style.cssText =
  "position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:3;pointer-events:none;";
document.body.appendChild(sparkCanvas);
const sCtx = sparkCanvas.getContext("2d");

const mCtx = mirrorCanvas.getContext("2d");
const dCtx = drawCanvas.getContext("2d");

// ─── State ───────────────────────────────────────────────────────────────────
let handLandmarker = null;
let lastVideoTime  = -1;

let strokeColor = "#00f5ff";
let brushSize   = 6;
let isDrawing   = false;
let prevX       = null;
let prevY       = null;
let mode        = "hover";

const strokes     = [];
let pendingStroke = false;

// Velocity for sparks
let prevCurX = null, prevCurY = null;
let velX = 0, velY = 0;

// ─── Canvas Resize ───────────────────────────────────────────────────────────
function resizeCanvases() {
  const w = window.innerWidth, h = window.innerHeight;
  const tmp = document.createElement("canvas");
  tmp.width = drawCanvas.width; tmp.height = drawCanvas.height;
  tmp.getContext("2d").drawImage(drawCanvas, 0, 0);
  drawCanvas.width = mirrorCanvas.width = sparkCanvas.width   = w;
  drawCanvas.height = mirrorCanvas.height = sparkCanvas.height = h;
  dCtx.drawImage(tmp, 0, 0);
}
window.addEventListener("resize", resizeCanvases);
resizeCanvases();

// ─── Particle System ─────────────────────────────────────────────────────────
const particles = [];

function hexToRgb(hex) {
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

function spawnSparks(x, y, count, vxBias = 0, vyBias = 0) {
  const col = hexToRgb(strokeColor);
  for (let i = 0; i < count; i++) {
    const angle = Math.random() * Math.PI * 2;
    const speed = 1.5 + Math.random() * 5;
    particles.push({
      x, y,
      vx: Math.cos(angle) * speed + vxBias * 0.4,
      vy: Math.sin(angle) * speed + vyBias * 0.4,
      r: Math.min(255, col.r + Math.floor(Math.random() * 60 - 20)),
      g: Math.min(255, col.g + Math.floor(Math.random() * 60 - 20)),
      b: Math.min(255, col.b + Math.floor(Math.random() * 60 - 20)),
      alpha:   0.85 + Math.random() * 0.15,
      size:    1.5 + Math.random() * 2.5,
      decay:   0.015 + Math.random() * 0.025,
      gravity: 0.08 + Math.random() * 0.06,
      shrink:  0.93 + Math.random() * 0.05,
    });
  }
}

function renderParticles() {
  sCtx.clearRect(0, 0, sparkCanvas.width, sparkCanvas.height);
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.x += p.vx; p.y += p.vy; p.vy += p.gravity;
    p.vx *= 0.96; p.alpha -= p.decay; p.size *= p.shrink;
    if (p.alpha <= 0 || p.size < 0.3) { particles.splice(i, 1); continue; }
    sCtx.save();
    sCtx.globalAlpha = p.alpha;
    sCtx.shadowColor = `rgb(${p.r},${p.g},${p.b})`;
    sCtx.shadowBlur  = p.size * 6;
    sCtx.fillStyle   = `rgb(${p.r},${p.g},${p.b})`;
    sCtx.beginPath(); sCtx.arc(p.x, p.y, p.size, 0, Math.PI * 2); sCtx.fill();
    sCtx.shadowBlur  = 0;
    sCtx.fillStyle   = `rgba(255,255,255,${p.alpha * 0.7})`;
    sCtx.beginPath(); sCtx.arc(p.x, p.y, p.size * 0.4, 0, Math.PI * 2); sCtx.fill();
    sCtx.restore();
  }
}

// ─── MediaPipe Init ──────────────────────────────────────────────────────────
async function initMediaPipe() {
  const vision = await FilesetResolver.forVisionTasks(
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm"
  );
  handLandmarker = await HandLandmarker.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath:
        "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
      delegate: "GPU",
    },
    runningMode:                "VIDEO",
    numHands:                   1,
    minHandDetectionConfidence: 0.6,
    minHandPresenceConfidence:  0.5,
    minTrackingConfidence:      0.5,
  });
}

// ─── Webcam ──────────────────────────────────────────────────────────────────
async function startWebcam() {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" },
    audio: false,
  });
  video.srcObject = stream;

  // Mirror the same stream into the bottom-left camera preview
  const previewVid = document.getElementById("camPreviewVideo");
  if (previewVid) {
    previewVid.srcObject = stream;
    previewVid.play().catch(() => {});
  }

  await new Promise((res) => (video.onloadedmetadata = res));
  await video.play();
}

// ─── Landmark Helpers ─────────────────────────────────────────────────────────
const LM = {
  WRIST: 0, THUMB_TIP: 4,
  INDEX_MCP: 5, INDEX_PIP: 6, INDEX_DIP: 7, INDEX_TIP: 8,
  MIDDLE_MCP: 9, MIDDLE_PIP: 10, MIDDLE_TIP: 12,
  RING_TIP: 16, PINKY_TIP: 20,
};

function dist2D(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

// Original v1 gesture detection (wrist-relative pinch, hysteresis not needed)
function detectGesture(lm) {
  const thumbTip  = lm[LM.THUMB_TIP];
  const indexTip  = lm[LM.INDEX_TIP];
  const indexPip  = lm[LM.INDEX_PIP];
  const middleTip = lm[LM.MIDDLE_TIP];
  const middlePip = lm[LM.MIDDLE_PIP];

  const indexUp  = indexTip.y  < indexPip.y;
  const middleUp = middleTip.y < middlePip.y;

  // Pinch distance (normalised)
  const pinchDist = dist2D(thumbTip, indexTip);
  const PINCH_THRESHOLD = 0.07;

  // Peace sign → erase
  if (indexUp && middleUp && pinchDist > PINCH_THRESHOLD) return "erasing";

  // Pinch → draw
  if (pinchDist < PINCH_THRESHOLD) return "drawing";

  return "hover";
}

// ─── Drawing ─────────────────────────────────────────────────────────────────
function beginStrokeSnapshot() {
  strokes.push(dCtx.getImageData(0, 0, drawCanvas.width, drawCanvas.height));
  if (strokes.length > 40) strokes.shift();
}

function drawSegment(x, y, newStroke) {
  dCtx.lineCap  = "round";
  dCtx.lineJoin = "round";

  if (newStroke || prevX === null) {
    dCtx.beginPath();
    dCtx.moveTo(x, y);
  } else {
    dCtx.beginPath();
    dCtx.moveTo(prevX, prevY);
    dCtx.lineTo(x, y);

    // Neon glow
    dCtx.strokeStyle = strokeColor;
    dCtx.lineWidth   = brushSize;
    dCtx.shadowColor = strokeColor;
    dCtx.shadowBlur  = brushSize * 3;
    dCtx.stroke();

    // Inner bright core
    dCtx.strokeStyle = "rgba(255,255,255,0.65)";
    dCtx.lineWidth   = Math.max(1, brushSize * 0.35);
    dCtx.shadowBlur  = 0;
    dCtx.stroke();
  }

  prevX = x;
  prevY = y;
}

function drawErase(x, y) {
  const eraseRadius = (brushSize + 10) * 3;
  dCtx.save();
  dCtx.globalCompositeOperation = "destination-out";
  dCtx.beginPath();
  dCtx.arc(x, y, eraseRadius, 0, Math.PI * 2);
  dCtx.fillStyle = "rgba(0,0,0,1)";
  dCtx.fill();
  dCtx.restore();
}

// ─── Mirror Canvas ───────────────────────────────────────────────────────────
function renderMirror() {
  if (video.readyState < 2) return;
  mCtx.save();
  mCtx.translate(mirrorCanvas.width, 0);
  mCtx.scale(-1, 1);
  mCtx.drawImage(video, 0, 0, mirrorCanvas.width, mirrorCanvas.height);
  mCtx.restore();
}

function setStatus(state, text) {
  statusPill.className = `status-${state}`;
  statusText.textContent = text;
}

// ─── Main Loop ───────────────────────────────────────────────────────────────
function predictWebcam() {
  renderMirror();
  renderParticles();

  if (!handLandmarker || video.readyState < 2) {
    requestAnimationFrame(predictWebcam); return;
  }

  const now = performance.now();
  if (video.currentTime === lastVideoTime) {
    requestAnimationFrame(predictWebcam); return;
  }
  lastVideoTime = video.currentTime;

  const results = handLandmarker.detectForVideo(video, now);

  if (!results.landmarks || results.landmarks.length === 0) {
    if (pendingStroke) pendingStroke = false;
    prevX = null; prevY = null;
    prevCurX = null; prevCurY = null;
    mode = "hover";
    cursorEl.style.display = "none";
    setStatus("ready", "No hand detected");
    requestAnimationFrame(predictWebcam); return;
  }

  const lm      = results.landmarks[0];
  const gesture = detectGesture(lm);

  // Original v1: mirror x of index tip + midpoint for draw cursor
  const indexTip = lm[LM.INDEX_TIP];
  const screenX  = (1 - indexTip.x) * drawCanvas.width;
  const screenY  = indexTip.y * drawCanvas.height;

  const thumbTip = lm[LM.THUMB_TIP];
  const thumbX   = (1 - thumbTip.x) * drawCanvas.width;
  const thumbY   = thumbTip.y * drawCanvas.height;

  // Cursor: midpoint when pinching (v1 original behavior)
  const curX = gesture === "drawing" ? (screenX + thumbX) / 2 : screenX;
  const curY = gesture === "drawing" ? (screenY + thumbY) / 2 : screenY;

  // Track velocity for sparks
  if (prevCurX !== null) {
    velX = curX - prevCurX;
    velY = curY - prevCurY;
  }
  prevCurX = curX; prevCurY = curY;

  // Cursor dot
  cursorEl.style.display = "block";
  cursorEl.style.left    = `${curX}px`;
  cursorEl.style.top     = `${curY}px`;

  if (gesture === "drawing") {
    cursorEl.className = "drawing";
    cursorEl.style.setProperty("background",   strokeColor);
    cursorEl.style.setProperty("box-shadow",   `0 0 12px ${strokeColor}, 0 0 30px ${strokeColor}`);

    if (!pendingStroke) {
      beginStrokeSnapshot();
      pendingStroke = true;
      prevX = null; prevY = null;
      spawnSparks(curX, curY, 22, velX, velY);  // burst on stroke start
    }

    drawSegment(curX, curY, prevX === null);

    // Continuous sparks – velocity-reactive
    const speed = Math.hypot(velX, velY);
    const nSparks = Math.min(12, Math.floor(speed * 0.8) + 2);
    spawnSparks(curX, curY, nSparks, velX * 0.5, velY * 0.5);

    setStatus("drawing", "Drawing ✨");
    mode = "drawing";

  } else if (gesture === "erasing") {
    cursorEl.className = "erasing";
    cursorEl.style.setProperty("background",   "#ff4444");
    cursorEl.style.setProperty("box-shadow",   "0 0 12px #ff4444, 0 0 30px #ff4444");

    if (pendingStroke) pendingStroke = false;
    prevX = null; prevY = null;

    drawErase(curX, curY);
    setStatus("erasing", "Erasing 🧹");
    mode = "erasing";

  } else {
    cursorEl.className = "";
    cursorEl.style.setProperty("background",   strokeColor);
    cursorEl.style.setProperty("box-shadow",   `0 0 12px ${strokeColor}, 0 0 30px ${strokeColor}`);

    if (pendingStroke) pendingStroke = false;
    prevX = null; prevY = null;

    setStatus("ready", "Pinch to draw 🤏");
    mode = "hover";
  }

  requestAnimationFrame(predictWebcam);
}

// ─── Controls ─────────────────────────────────────────────────────────────────
clearBtn.addEventListener("click", () => {
  beginStrokeSnapshot();
  dCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
  particles.length = 0;
});
undoBtn.addEventListener("click", () => {
  if (strokes.length === 0) return;
  dCtx.putImageData(strokes.pop(), 0, 0);
});
saveBtn.addEventListener("click", () => {
  const tmp = document.createElement("canvas");
  tmp.width = drawCanvas.width; tmp.height = drawCanvas.height;
  const tCtx = tmp.getContext("2d");
  tCtx.fillStyle = "#000"; tCtx.fillRect(0, 0, tmp.width, tmp.height);
  tCtx.drawImage(drawCanvas, 0, 0);
  const link = document.createElement("a");
  link.download = `air-canvas-${Date.now()}.png`;
  link.href = tmp.toDataURL("image/png"); link.click();
});
brushSizeSlider.addEventListener("input", () => {
  brushSize = parseInt(brushSizeSlider.value, 10);
  brushSizeValue.textContent = brushSize;
});
colorBtns.forEach((btn) => {
  btn.addEventListener("click", () => {
    colorBtns.forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    strokeColor = btn.dataset.color;
    cursorEl.style.setProperty("background",   strokeColor);
    cursorEl.style.setProperty("box-shadow",   `0 0 12px ${strokeColor}, 0 0 30px ${strokeColor}`);
  });
});

// ─── Boot ─────────────────────────────────────────────────────────────────────
async function main() {
  try {
    setStatus("loading", "Loading Model…");
    await initMediaPipe();
    setStatus("loading", "Starting camera…");
    await startWebcam();
    loadingOverlay.classList.add("hidden");
    setTimeout(() => { loadingOverlay.style.display = "none"; }, 700);
    setStatus("ready", "Pinch to draw 🤏");
    predictWebcam();
  } catch (err) {
    console.error(err);
    setStatus("loading", "Error – check console");
    document.getElementById("loadingContent").innerHTML = `
      <div style="font-size:2.5rem">⚠️</div>
      <h2 style="color:#ff4444;margin:12px 0 8px">Failed to Start</h2>
      <p style="color:#ccc;max-width:300px;margin:0 auto">${err.message || "Could not access webcam or load the model."}</p>
    `;
  }
}
main();
