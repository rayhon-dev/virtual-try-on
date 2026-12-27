/**
 * admin.js — Atelier Wardrobe Admin (Add Garment Studio)
 * Handles image upload/cleaning, metadata, anchor placement canvas,
 * default size chart filling, validation, IndexedDB storage, and file downloads.
 */

import { cleanGarmentImage, hasTransparentBackground, magicEraseRegion, medianGarmentColor, removeCuffSkin, isSkinTone, closeThinSlits, defringeEdges, peelOffColourRim, smoothOutline, sampleColors, medianOfColors, makeSkinCloserThanGarment } from '../core/garmentImage.js?v=20261228j';
import { buildChart, checkChartSanity, parseSizeChartText } from '../core/chartBuilder.js';
import { checkAnchors } from '../core/anchorCheck.js';
import { analyzeGarmentPhoto, readSizeChartImage, chartFromExtraction, completeWithTemplate, chartPlausibility, chartFromKnownSize, bodyChestsFromSizeNumbers, chartFromBodyChests, FIT_EASE_CM, buildDressingPrompt, chooseSuitColor, detectSuitColor, suitClashes, setGeminiProgressHandler } from '../core/garmentAI.js?v=20261228e';
import { buildSample, saveSample, countSamples, exportSamples } from '../core/trainingData.js';
import { findA4Corners, rectify, garmentMask, suggestPoints, measurementsFromPoints, chestHemWarning, sleeveWarning, shoulderWarning } from '../core/photoMeasure.js';
import { analyzeSheet, makeSteadyCounter } from '../core/cameraGuide.js';
import { normalizeLabel, isSizeLabel, sortLabels, orderedSizeNames, templateRowFor } from '../core/sizeLabels.js';
import {
  listCustomGarments,
  saveCustomGarment,
  deleteCustomGarment,
  getCustomGarment
} from '../core/garmentCatalog.js';
import { FilesetResolver, PoseLandmarker } from '../../lib/mediapipe/vision_bundle.mjs';

// --- State ---
const state = {
  rawImage: null,          // HTMLImageElement
  activeImage: null,       // HTMLImageElement or HTMLCanvasElement
  activeBlob: null,        // Blob (PNG)
  anchors: {},             // { pointName: [x, y] in original image px }
  currentPointIndex: 0,
  draggingPoint: null,     // Name of anchor being dragged, if any
  defaultCharts: null,     // Loaded from data/defaultCharts.json ("templates")
  chartModifiers: null,    // Loaded from data/defaultCharts.json ("_modifiers")
  chartDirty: false,       // True once admin edits chart manually or pastes/loads existing chart
  savedCustoms: [],        // Custom garments from IndexedDB
  canvasScale: 1.0,        // Display scale factor (canvas px / image px)
  isEditingExisting: false, // Flag if editing an existing custom garment
  editingId: null,          // id of the garment opened with Edit (saving under that id is not an accidental overwrite)
  tolerance: 22,           // Current cleaning tolerance (default 22)
  magicEraserActive: false, // Whether magic eraser is active
  eraserHistory: [],       // History stack for Undo eraser: Array<ImageData>
  cleanedCanvas: null,     // Current cleaned canvas
  refPose: null,           // Phase 4B: { width, height, l11, l12, l13, l14, l15, l16, l23, l24 }
  refPoseRaw: null,        // Original detected refPose on reference photo
  refPoseGhost: null,      // Phase 4C: refPose converted into ghost PNG coordinates
  refImage: null,          // HTMLImageElement of worn reference
  ghostToRef: { scale: 1.0, dx: 0, dy: 0 }, // Phase 4C: refPx = ghostPx * scale + (dx, dy)
  alignOpacity: 0.5,       // Ghost opacity on alignment panel
  isDraggingGhost: false,
  dragStartMouse: { x: 0, y: 0 },
  dragStartOffset: { dx: 0, dy: 0 },
  ghostBbox: null,         // Alpha bounding box of ghost image
  neckFront: null,         // Phase 6: Collar V point in ghost PNG coordinates { x, y }
  neckFrontRaw: null,      // Phase 6: Collar V point in reference photo coordinates { x, y }
  refLandmarks: null,      // Phase 7: Raw 33 landmarks from worn reference
  cutFromWorn: false,      // Phase 7: Whether garment was cut from worn reference
  mannequinLegs: 'black',  // Phase 7: 'black' | 'green'
  garmentIsWhite: false,   // Phase 7: boolean
  neckline: 'closed'       // Phase 7: 'closed' | 'openV'
};

// Anchor points definition in order
const BASE_ANCHOR_KEYS = [
  'collarL', 'collarR',
  'shoulderL', 'shoulderR',
  'armpitL', 'armpitR',
  'hemL', 'hemR'
];

const CUFF_ANCHOR_KEYS = [
  'cuffOuterL', 'cuffInnerL',
  'cuffOuterR', 'cuffInnerR'
];

/**
 * Returns the expected sequence of anchor points based on current sleeveType.
 */
function getExpectedAnchorKeys() {
  const sleeveType = document.getElementById('garment-sleeve-type')?.value || 'long';
  if (sleeveType === 'none') {
    return [...BASE_ANCHOR_KEYS];
  }
  return [...BASE_ANCHOR_KEYS, ...CUFF_ANCHOR_KEYS];
}

// --- Initialization ---
document.addEventListener('DOMContentLoaded', async () => {
  await loadDefaultCharts();
  await refreshSavedList();
  setupUIEventListeners();
  setupAnchorCanvas();
  updateAnchorPrompt();
});

// Load default chart templates
async function loadDefaultCharts() {
  try {
    const res = await fetch('data/defaultCharts.json');
    if (res.ok) {
      const data = await res.json();
      state.defaultCharts = data.templates || {};
      state.chartModifiers = data._modifiers || {};
    }
  } catch (err) {
    console.warn('Could not load defaultCharts.json:', err);
  }
}

// Refresh saved custom garments list

async function refreshSavedList() {
  try {
    state.savedCustoms = await listCustomGarments();
  } catch (err) {
    console.warn('Could not fetch custom garments:', err);
    state.savedCustoms = [];
  }

  const badge = document.getElementById('saved-count-badge');
  if (badge) badge.textContent = state.savedCustoms.length;

  const container = document.getElementById('saved-garments-list');
  if (!container) return;

  if (state.savedCustoms.length === 0) {
    container.innerHTML = `<p class="muted text-sm" style="grid-column:1/-1;">No garments in the catalogue yet.</p>`;
    return;
  }

  container.innerHTML = '';
  for (const item of state.savedCustoms) {
    const card = document.createElement('div');
    card.className = 'saved-card';
    card.innerHTML = `
      <div class="saved-card-thumb">
        <img src="${item.image}" alt="${item.name}">
      </div>
      <div class="saved-card-body">
        <h4 class="saved-card-title">${item.name}</h4>
        <div class="saved-card-meta">
          <span>${item.category}</span> ·
          <span>${item.type}</span> ·
          <span>${item.gender}</span> ·
          <span>${item.sleeveType || 'long'}</span>
        </div>
      </div>
      <div class="saved-card-actions">
        <a href="dressing.html?garment=${encodeURIComponent(item.id)}" target="_blank" class="btn btn-ghost" style="font-size:0.75rem;">Try On ↗</a>
        <button type="button" class="btn btn-ghost edit-btn" style="font-size:0.75rem;">Edit</button>
        <button type="button" class="btn btn-ghost del-btn" style="font-size:0.75rem;color:#991B1B;">Delete</button>
      </div>
    `;

    card.querySelector('.edit-btn').addEventListener('click', () => loadGarmentIntoForm(item));
    card.querySelector('.del-btn').addEventListener('click', async () => {
      if (confirm(`Delete "${item.name}" from the catalogue for everybody?`)) {
        try {
          await deleteCustomGarment(item.id);
        } catch (err) {
          alert(`Could not delete: ${err.message}`);
        }
        await refreshSavedList();
      }
    });

    container.appendChild(card);
  }
}

// --- Card 1: Upload & Image Cleaning ---
function setupUIEventListeners() {
  const fileInput = document.getElementById('garment-file-input');
  const selectBtn = document.getElementById('select-image-btn');
  const nameInput = document.getElementById('garment-name');
  const idInput = document.getElementById('garment-id');
  const colorInput = document.getElementById('garment-color');
  const colorHex = document.getElementById('garment-color-hex');
  const removeBgBtn = document.getElementById('remove-bg-btn');
  const acceptCleanedBtn = document.getElementById('accept-cleaned-btn');
  const keepOriginalBtn = document.getElementById('keep-original-btn');
  const fillChartBtn = document.getElementById('fill-default-chart-btn');
  const saveBtn = document.getElementById('save-garment-btn');
  const sleeveSelect = document.getElementById('garment-sleeve-type');

  selectBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', handleFileSelected);

  // Auto-generate slug ID from name
  nameInput.addEventListener('input', () => {
    if (!state.isEditingExisting) {
      const slug = nameInput.value.toLowerCase().trim()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
      idInput.value = slug;
    }
  });

  // Color picker sync
  colorInput.addEventListener('input', () => {
    colorHex.textContent = colorInput.value;
  });

  // Sleeve type changes require updating anchor sequence and sleeve construction availability
  const syncSleeveStyleEnabled = () => {
    const ssEl = document.getElementById('garment-sleeve-style');
    if (ssEl) ssEl.disabled = (sleeveSelect.value !== 'long');
  };
  sleeveSelect.addEventListener('change', () => {
    syncSleeveStyleEnabled();
    updateAnchorPrompt();
    drawAnchorsOnCanvas();
  });
  syncSleeveStyleEnabled();

  // Background removal handlers
  removeBgBtn.addEventListener('click', handleRemoveBackground);

  // Tolerance slider live adjustment (8 - 40, default 22)
  const tolSlider = document.getElementById('tolerance-slider');
  const tolVal = document.getElementById('tolerance-val');
  if (tolSlider) {
    tolSlider.addEventListener('input', () => {
      const val = parseInt(tolSlider.value, 10) || 22;
      state.tolerance = val;
      if (tolVal) tolVal.textContent = val;
      if (state.rawImage) {
        handleRemoveBackground();
      }
    });
  }

  // Magic eraser toggle and handlers
  const magicBtn = document.getElementById('magic-eraser-btn');
  const magicHint = document.getElementById('magic-eraser-hint');
  const cleanedCanvas = document.getElementById('cleaned-canvas');
  const undoEraserBtn = document.getElementById('undo-eraser-btn');
  const resetCleanBtn = document.getElementById('reset-cleaning-btn');

  if (magicBtn) {
    magicBtn.addEventListener('click', () => {
      state.magicEraserActive = !state.magicEraserActive;
      if (state.magicEraserActive) {
        magicBtn.textContent = '🪄 Magic Eraser: ON';
        magicBtn.classList.remove('btn-ghost');
        magicBtn.classList.add('btn-primary');
        if (magicHint) magicHint.style.display = 'flex';
        if (cleanedCanvas) cleanedCanvas.style.cursor = 'crosshair';
      } else {
        magicBtn.textContent = '🪄 Magic Eraser: OFF';
        magicBtn.classList.add('btn-ghost');
        magicBtn.classList.remove('btn-primary');
        if (magicHint) magicHint.style.display = 'none';
        if (cleanedCanvas) cleanedCanvas.style.cursor = 'default';
      }
    });
  }

  // Brush eraser: press and drag to erase small leftovers that the colour-based Magic Eraser
  // cannot select (anti-aliased fingers, hair strands, thin strips). The preview is enlarged while
  // an eraser is on, because at 240 px high these leftovers are only a few pixels wide.
  const brushBtn = document.getElementById('brush-eraser-btn');
  const brushHint = document.getElementById('brush-eraser-hint');
  const brushSize = document.getElementById('brush-size-slider');
  // The brushes only work on the "Cleaned Canvas" editor. After "Use Cleaned Image" that editor is
  // hidden, so users clicked the preview image and nothing happened. Show it again (filled with the
  // current garment image) and scroll to it whenever a brush is switched on.
  const ensureEditorVisible = () => {
    const section = document.getElementById('bg-remove-section');
    const comp = document.getElementById('clean-compare-container');
    if (section) section.style.display = 'flex';
    if (comp) comp.style.display = 'flex';
    const src = state.activeImage || state.rawImage;
    if (cleanedCanvas && src && (!state.cleanedCanvas || cleanedCanvas.width === 0 || cleanedCanvas.width === 300)) {
      cleanedCanvas.width = src.naturalWidth || src.width;
      cleanedCanvas.height = src.naturalHeight || src.height;
      cleanedCanvas.getContext('2d').drawImage(src, 0, 0);
      state.cleanedCanvas = cleanedCanvas;
    }
    const compOrig = document.getElementById('compare-original-img');
    if (compOrig && state.refImage && !compOrig.src) compOrig.src = state.refImage.src;
    cleanedCanvas?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };
  const setEnlarged = (on) => {
    if (on) ensureEditorVisible();
    const wrap = document.getElementById('cleaned-preview-wrap');
    if (wrap) { wrap.style.maxHeight = on ? 'none' : '240px'; }
    if (cleanedCanvas) {
      cleanedCanvas.style.maxHeight = on ? '640px' : '240px';
      cleanedCanvas.style.cursor = on ? 'crosshair' : 'default';
    }
  };
  if (brushBtn) {
    brushBtn.addEventListener('click', () => {
      state.brushEraserActive = !state.brushEraserActive;
      brushBtn.textContent = state.brushEraserActive ? '🧽 Brush Eraser: ON' : '🧽 Brush Eraser: OFF';
      brushBtn.classList.toggle('btn-primary', state.brushEraserActive);
      brushBtn.classList.toggle('btn-ghost', !state.brushEraserActive);
      if (brushHint) brushHint.style.display = state.brushEraserActive ? 'flex' : 'none';
      if (state.brushEraserActive && state.magicEraserActive && magicBtn) magicBtn.click();
      setEnlarged(state.brushEraserActive || state.magicEraserActive);
    });
  }
  // Restore brush: paints the ORIGINAL worn-reference pixels back (same canvas frame for
  // cut-from-worn garments). Fixes parts of the garment the automatic cut removed by mistake
  // (cuff edges near the hands, the top of a tall collar near the chin).
  const restoreBtn = document.getElementById('restore-brush-btn');
  if (restoreBtn) {
    restoreBtn.addEventListener('click', () => {
      state.restoreBrushActive = !state.restoreBrushActive;
      restoreBtn.textContent = state.restoreBrushActive ? '🖌️ Restore Brush: ON' : '🖌️ Restore Brush: OFF';
      restoreBtn.classList.toggle('btn-primary', state.restoreBrushActive);
      restoreBtn.classList.toggle('btn-ghost', !state.restoreBrushActive);
      if (state.restoreBrushActive && state.brushEraserActive && brushBtn) brushBtn.click();
      if (state.restoreBrushActive && state.magicEraserActive && magicBtn) magicBtn.click();
      const hint = document.getElementById('brush-eraser-hint');
      const txt = document.getElementById('brush-hint-text');
      if (hint) hint.style.display = (state.restoreBrushActive || state.brushEraserActive) ? 'flex' : 'none';
      if (txt && state.restoreBrushActive) txt.innerHTML = '🖌️ <strong>Restore Brush active:</strong> drag over parts of the garment that were cut away by mistake; the original photo is painted back. Then click <strong>Use Cleaned Image</strong>.';
      setEnlarged(state.restoreBrushActive || state.brushEraserActive || state.magicEraserActive);
    });
  }
  if (brushBtn) {
    brushBtn.addEventListener('click', () => {
      if (state.brushEraserActive && state.restoreBrushActive && restoreBtn) restoreBtn.click();
      const txt = document.getElementById('brush-hint-text');
      if (txt && state.brushEraserActive) txt.innerHTML = '🧽 <strong>Brush Eraser active:</strong> press and drag over leftovers (fingers, hair, thin strips). Then click <strong>Use Cleaned Image</strong>.';
      setEnlarged(state.restoreBrushActive || state.brushEraserActive || state.magicEraserActive);
    });
  }
  if (magicBtn) {
    magicBtn.addEventListener('click', () => {
      if (state.magicEraserActive && state.restoreBrushActive && restoreBtn) restoreBtn.click();
      if (state.magicEraserActive && state.brushEraserActive && brushBtn) brushBtn.click();
      setEnlarged(state.brushEraserActive || state.magicEraserActive);
    });
  }
  if (cleanedCanvas) {
    let brushing = false;
    const brushAt = (e) => {
      const rect = cleanedCanvas.getBoundingClientRect();
      const sx = cleanedCanvas.width / rect.width;
      const x = (e.clientX - rect.left) * sx;
      const y = (e.clientY - rect.top) * (cleanedCanvas.height / rect.height);
      const r = (parseFloat(brushSize?.value) || 12) * sx;
      const ctx = cleanedCanvas.getContext('2d');
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      if (state.restoreBrushActive) {
        const src = state.refImage;
        if (src) {
          ctx.clip();
          ctx.drawImage(src, 0, 0, cleanedCanvas.width, cleanedCanvas.height);
        }
      } else {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fill();
      }
      ctx.restore();
    };
    cleanedCanvas.addEventListener('pointerdown', (e) => {
      if (!state.brushEraserActive && !state.restoreBrushActive) return;
      e.preventDefault();
      const ctx = cleanedCanvas.getContext('2d');
      state.eraserHistory.push(ctx.getImageData(0, 0, cleanedCanvas.width, cleanedCanvas.height));
      if (undoEraserBtn) undoEraserBtn.disabled = false;
      brushing = true;
      cleanedCanvas.setPointerCapture?.(e.pointerId);
      brushAt(e);
    });
    cleanedCanvas.addEventListener('pointermove', (e) => { if (brushing) brushAt(e); });
    const stop = () => { brushing = false; };
    cleanedCanvas.addEventListener('pointerup', stop);
    cleanedCanvas.addEventListener('pointercancel', stop);
  }

  if (cleanedCanvas) {
    cleanedCanvas.addEventListener('click', (e) => {
      if (state.brushEraserActive || state.restoreBrushActive) return;
      if (!state.magicEraserActive || !state.cleanedCanvas) return;
      const rect = cleanedCanvas.getBoundingClientRect();
      const scaleX = cleanedCanvas.width / rect.width;
      const scaleY = cleanedCanvas.height / rect.height;
      const clickX = Math.floor((e.clientX - rect.left) * scaleX);
      const clickY = Math.floor((e.clientY - rect.top) * scaleY);

      // Save snapshot for undo
      const ctx = cleanedCanvas.getContext('2d');
      const snapshot = ctx.getImageData(0, 0, cleanedCanvas.width, cleanedCanvas.height);
      state.eraserHistory.push(snapshot);
      if (undoEraserBtn) undoEraserBtn.disabled = false;

      // Run magic erase on connected region
      const tol = state.tolerance || 22;
      const modified = magicEraseRegion(cleanedCanvas, clickX, clickY, tol);
      if (!modified) {
        state.eraserHistory.pop();
        if (undoEraserBtn) undoEraserBtn.disabled = state.eraserHistory.length === 0;
      }
    });
  }

  if (undoEraserBtn) {
    undoEraserBtn.addEventListener('click', () => {
      if (state.eraserHistory.length > 0 && state.cleanedCanvas) {
        const prev = state.eraserHistory.pop();
        const ctx = state.cleanedCanvas.getContext('2d');
        ctx.putImageData(prev, 0, 0);
        undoEraserBtn.disabled = state.eraserHistory.length === 0;
      }
    });
  }

  if (resetCleanBtn) {
    resetCleanBtn.addEventListener('click', () => {
      if (!state.rawImage || !state.cleanedCanvas) return;
      const ctx = state.cleanedCanvas.getContext('2d');
      ctx.clearRect(0, 0, state.cleanedCanvas.width, state.cleanedCanvas.height);
      ctx.drawImage(state.rawImage, 0, 0);
      state.eraserHistory = [];
      if (undoEraserBtn) undoEraserBtn.disabled = true;
    });
  }

  acceptCleanedBtn.addEventListener('click', () => {
    if (state.cleanedCanvas) {
      state.cleanedCanvas.toBlob((blob) => {
        if (!blob) return;
        state.activeBlob = blob;
        const objectUrl = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => {
          state.activeImage = img;
          document.getElementById('upload-preview-img').src = objectUrl;
          document.getElementById('clean-compare-container').style.display = 'none';
          if (state.magicEraserActive && magicBtn) {
            magicBtn.click();
          }
          initAnchorCanvasImage();
          // Phase 4C: If refImage and refPose exist, update auto-align guess and draw
          if (state.refImage && (state.refPoseRaw || state.refPose) && !state.cutFromWorn) {
            state.ghostBbox = null;
            state.ghostToRef = computeAutoGhostToRef();
            updateAlignUI();
            drawAlignCanvas();
          }
        };
        img.src = objectUrl;
      }, 'image/png');
    }
  });

  keepOriginalBtn.addEventListener('click', () => {
    document.getElementById('clean-compare-container').style.display = 'none';
    if (state.magicEraserActive && magicBtn) {
      magicBtn.click();
    }
  });

  // Size chart handlers
  fillChartBtn.addEventListener('click', handleFillDefaultChart);

  const applyPastedChartBtn = document.getElementById('apply-pasted-chart-btn');
  if (applyPastedChartBtn) {
    applyPastedChartBtn.addEventListener('click', handleApplyPastedChart);
  }

  const sizeChartTable = document.getElementById('size-chart-table');
  if (sizeChartTable) {
    sizeChartTable.addEventListener('input', () => {
      state.chartDirty = true;
      validateSizeChart();
    });
  }

  // Re-run default chart fill automatically when garment attributes change (unless manually edited)
  const autoFillTriggerIds = [
    'garment-gender',
    'garment-type',
    'garment-design-fit',
    'garment-length-style',
    'garment-sleeve-type',
    'garment-stretch',
    'garment-gathered-hem'
  ];
  autoFillTriggerIds.forEach(elId => {
    const el = document.getElementById(elId);
    if (el) {
      el.addEventListener('change', () => {
        if (!state.chartDirty) {
          handleFillDefaultChart();
        } else {
          validateSizeChart();
        }
      });
    }
  });

  // Template fit & Worn Reference Image handlers (Phase 4B)
  const templateCheckbox = document.getElementById('garment-render-mode');
  if (templateCheckbox) {
    templateCheckbox.addEventListener('change', updateTemplateRefSectionVisibility);
  }

  const selectRefBtn = document.getElementById('select-ref-image-btn');
  const refFileInput = document.getElementById('ref-image-input');
  const clearRefBtn = document.getElementById('clear-ref-image-btn');

  if (selectRefBtn && refFileInput) {
    selectRefBtn.addEventListener('click', () => refFileInput.click());
    refFileInput.addEventListener('change', handleRefImageSelected);
  }

  if (clearRefBtn) {
    clearRefBtn.addEventListener('click', handleClearRefImage);
  }

  initChartTable();
  initAiAutofill();
  initPhotoMeasure();

  // Phase 7: Cut garment directly from worn reference
  const cutGarmentBtn = document.getElementById('cut-garment-btn');
  if (cutGarmentBtn) {
    cutGarmentBtn.addEventListener('click', handleCutGarmentFromWorn);
  }

  // Phase 4C: Setup alignment panel controls
  setupGhostAlignListeners();

  // Save & Export handlers
  saveBtn.addEventListener('click', handleSaveGarment);
}

/**
 * Handle image file selection
 */
async function handleFileSelected(e) {
  const file = e.target.files?.[0];
  if (!file) return;

  // Validation: Max 5 MB
  if (file.size > 5 * 1024 * 1024) {
    alert('File is too large. Maximum allowed size is 5 MB.');
    return;
  }

  document.getElementById('file-name-label').textContent = file.name;

  const objectUrl = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    // Validation: Min width 800 px
    if (img.naturalWidth < 800) {
      alert(`Image width is ${img.naturalWidth}px. Minimum recommended width is 800px for accurate try-on fitting.`);
    }

    state.rawImage = img;
    state.activeImage = img;
    state.activeBlob = file;

    // Phase 4C: If refImage and refPose exist, update auto-align guess and draw
    if (state.refImage && (state.refPoseRaw || state.refPose)) {
      state.ghostBbox = null;
      state.ghostToRef = computeAutoGhostToRef();
      const alignPanel = document.getElementById('ghost-align-panel');
      if (alignPanel) alignPanel.style.display = 'flex';
      updateAlignUI();
      drawAlignCanvas();
    }

    // Display in Card 1 preview
    const previewImg = document.getElementById('upload-preview-img');
    const placeholder = document.getElementById('upload-placeholder-text');
    previewImg.src = objectUrl;
    previewImg.style.display = 'block';
    if (placeholder) placeholder.style.display = 'none';

    // Check transparency
    const hasTrans = hasTransparentBackground(img);
    const bgSection = document.getElementById('bg-remove-section');
    if (!hasTrans) {
      bgSection.style.display = 'flex';
      handleRemoveBackground();
    } else {
      bgSection.style.display = 'none';
    }

    // Set up anchor canvas
    initAnchorCanvasImage();
  };
  img.src = objectUrl;
}

/**
 * Background removal using cleanGarmentImage (protectCentre: false for admin page)
 */
async function handleRemoveBackground() {
  if (!state.rawImage) return;

  const tolerance = state.tolerance || 22;
  // Admin cleaning uses protectCentre = false (flood fill whole image, no central barrier, no 2% rollback)
  const cleanedCanvas = cleanGarmentImage(state.rawImage, {
    tolerance,
    protectCentre: false
  });

  const canvas = document.getElementById('cleaned-canvas');
  if (canvas && cleanedCanvas) {
    canvas.width = cleanedCanvas.width;
    canvas.height = cleanedCanvas.height;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(cleanedCanvas, 0, 0);
    state.cleanedCanvas = canvas;
    state.eraserHistory = [];
    const undoEraserBtn = document.getElementById('undo-eraser-btn');
    if (undoEraserBtn) undoEraserBtn.disabled = true;
  }

  const compOrig = document.getElementById('compare-original-img');
  if (compOrig) compOrig.src = state.rawImage.src;

  const compareContainer = document.getElementById('clean-compare-container');
  if (compareContainer) compareContainer.style.display = 'flex';
}

// --- Phase 4B: Reference Pose Detection & Landmark Sync ---

let adminPoseLandmarker = null;
async function getAdminPoseLandmarker() {
  if (adminPoseLandmarker) return adminPoseLandmarker;
  const vision = await FilesetResolver.forVisionTasks('./lib/mediapipe');
  try {
    adminPoseLandmarker = await PoseLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: './lib/mediapipe/pose_landmarker.task',
        delegate: 'GPU'
      },
      runningMode: 'IMAGE',
      numPoses: 1,
      outputSegmentationMasks: true
    });
  } catch (gpuErr) {
    console.warn('MediaPipe GPU delegate unavailable in Admin, falling back to CPU:', gpuErr);
    adminPoseLandmarker = await PoseLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: './lib/mediapipe/pose_landmarker.task',
        delegate: 'CPU'
      },
      runningMode: 'IMAGE',
      numPoses: 1,
      outputSegmentationMasks: true
    });
  }
  return adminPoseLandmarker;
}

function syncRefPoseWithGhost(refPose, ghostImg) {
  if (!refPose || !ghostImg) return refPose;
  const ghostW = ghostImg.naturalWidth || ghostImg.width;
  const ghostH = ghostImg.naturalHeight || ghostImg.height;
  if (!ghostW || !ghostH) return refPose;

  if (refPose.width === ghostW && refPose.height === ghostH) {
    return refPose;
  }

  const baseW = refPose.rawRefWidth || refPose.width;
  const baseH = refPose.rawRefHeight || refPose.height;
  const arGhost = ghostW / ghostH;
  const arRef = baseW / baseH;
  const arDiff = Math.abs(arGhost - arRef) / arRef;

  const scaleX = ghostW / baseW;
  const scaleY = ghostH / baseH;

  const scalePoint = (pt) => pt ? { x: +(pt.x * scaleX).toFixed(1), y: +(pt.y * scaleY).toFixed(1) } : null;

  return {
    width: ghostW,
    height: ghostH,
    rawRefWidth: baseW,
    rawRefHeight: baseH,
    arWarning: arDiff > 0.02
      ? `Reference image aspect ratio (${arRef.toFixed(3)}) differs from ghost PNG (${arGhost.toFixed(3)}) by ${(arDiff * 100).toFixed(1)}%.`
      : null,
    l11: scalePoint(refPose.rawL11 || refPose.l11),
    l12: scalePoint(refPose.rawL12 || refPose.l12),
    l13: scalePoint(refPose.rawL13 || refPose.l13),
    l14: scalePoint(refPose.rawL14 || refPose.l14),
    l15: scalePoint(refPose.rawL15 || refPose.l15),
    l16: scalePoint(refPose.rawL16 || refPose.l16),
    l23: scalePoint(refPose.rawL23 || refPose.l23),
    l24: scalePoint(refPose.rawL24 || refPose.l24),
    rawL11: refPose.rawL11 || refPose.l11,
    rawL12: refPose.rawL12 || refPose.l12,
    rawL13: refPose.rawL13 || refPose.l13,
    rawL14: refPose.rawL14 || refPose.l14,
    rawL15: refPose.rawL15 || refPose.l15,
    rawL16: refPose.rawL16 || refPose.l16,
    rawL23: refPose.rawL23 || refPose.l23,
    rawL24: refPose.rawL24 || refPose.l24
  };
}

async function handleRefImageSelected(e) {
  const file = e.target.files?.[0];
  if (!file) return;

  const fileNameLabel = document.getElementById('ref-file-name');
  if (fileNameLabel) fileNameLabel.textContent = file.name;

  state.detectedSuit = null;
  aiAnalyzeWorn(file); // categories + chart fill in parallel with pose detection

  const statusEl = document.getElementById('ref-pose-status');
  statusEl.style.display = 'block';
  statusEl.className = 'notice-banner';
  statusEl.textContent = 'Detecting mannequin pose landmarks via MediaPipe...';

  const clearBtn = document.getElementById('clear-ref-image-btn');
  if (clearBtn) clearBtn.style.display = 'inline-flex';

  const objectUrl = URL.createObjectURL(file);
  const img = new Image();
  img.onload = async () => {
    state.refImage = img;
    // The cut removes the suit colour: learn it from the picture itself (green or magenta mannequin).
    const suit = detectSuitFromImage(img);
    if (suit) { state.detectedSuit = suit; setFormValue('cut-legs-select', suit); }
    try {
      const landmarker = await getAdminPoseLandmarker();
      const poseResult = landmarker.detect(img);

      if (!poseResult || !poseResult.landmarks || poseResult.landmarks.length === 0) {
        statusEl.className = 'error-banner';
        statusEl.textContent = '❌ No mannequin/person detected in the reference photo. Please check the image.';
        return;
      }

      const l = poseResult.landmarks[0];
      if (!l[11] || !l[12]) {
        statusEl.className = 'error-banner';
        statusEl.textContent = '❌ Shoulder landmarks could not be detected with sufficient confidence.';
        return;
      }

      const refW = img.naturalWidth;
      const refH = img.naturalHeight;

      const rawPose = {
        width: refW,
        height: refH,
        rawRefWidth: refW,
        rawRefHeight: refH,
        l11: { x: +(l[11].x * refW).toFixed(1), y: +(l[11].y * refH).toFixed(1) },
        l12: { x: +(l[12].x * refW).toFixed(1), y: +(l[12].y * refH).toFixed(1) },
        l13: l[13] ? { x: +(l[13].x * refW).toFixed(1), y: +(l[13].y * refH).toFixed(1) } : null,
        l14: l[14] ? { x: +(l[14].x * refW).toFixed(1), y: +(l[14].y * refH).toFixed(1) } : null,
        l15: l[15] ? { x: +(l[15].x * refW).toFixed(1), y: +(l[15].y * refH).toFixed(1) } : null,
        l16: l[16] ? { x: +(l[16].x * refW).toFixed(1), y: +(l[16].y * refH).toFixed(1) } : null,
        l23: l[23] ? { x: +(l[23].x * refW).toFixed(1), y: +(l[23].y * refH).toFixed(1) } : null,
        l24: l[24] ? { x: +(l[24].x * refW).toFixed(1), y: +(l[24].y * refH).toFixed(1) } : null
      };
      rawPose.rawL11 = rawPose.l11;
      rawPose.rawL12 = rawPose.l12;
      rawPose.rawL13 = rawPose.l13;
      rawPose.rawL14 = rawPose.l14;
      rawPose.rawL15 = rawPose.l15;
      rawPose.rawL16 = rawPose.l16;
      rawPose.rawL23 = rawPose.l23;
      rawPose.rawL24 = rawPose.l24;

      state.refPoseRaw = rawPose;
      state.refPose = rawPose;

      // Phase 6: Auto-detect collar front point (V point) on worn reference image
      const neckFrontRaw = detectCollarFrontPoint(img, poseResult.landmarks[0]);
      state.neckFrontRaw = neckFrontRaw;
      state.neckFront = neckFrontRaw ? { ...neckFrontRaw } : null;
      state.refLandmarks = poseResult.landmarks[0];

      drawRefPoseCanvas(img, rawPose);

      // Phase 4C: If ghost image is loaded, auto-align and display alignment panel
      const ghostImg = state.activeImage || state.rawImage;
      if (ghostImg) {
        state.ghostBbox = null;
        state.ghostToRef = computeAutoGhostToRef();
        const alignPanel = document.getElementById('ghost-align-panel');
        if (alignPanel) alignPanel.style.display = 'flex';
        updateAlignUI();
        drawAlignCanvas();
      }

      const shoulderSpan = Math.hypot(rawPose.l11.x - rawPose.l12.x, rawPose.l11.y - rawPose.l12.y);
      let torsoHeight = 0;
      if (rawPose.l23 && rawPose.l24) {
        const midShoulder = { x: (rawPose.l11.x + rawPose.l12.x)/2, y: (rawPose.l11.y + rawPose.l12.y)/2 };
        const midHip = { x: (rawPose.l23.x + rawPose.l24.x)/2, y: (rawPose.l23.y + rawPose.l24.y)/2 };
        torsoHeight = Math.hypot(midHip.x - midShoulder.x, midHip.y - midShoulder.y);
      }

      statusEl.className = 'success-banner';
      let msg = `✓ Reference pose detected: Shoulder span ${shoulderSpan.toFixed(1)}px, Torso height ${torsoHeight.toFixed(1)}px.`;
      statusEl.innerHTML = msg;
    } catch (err) {
      statusEl.className = 'error-banner';
      statusEl.textContent = `Error detecting pose: ${err.message}`;
    }
  };
  img.src = objectUrl;
}

/**
 * Phase 6: Auto-detect collar front point (collar V point) on worn reference mannequin image:
 * scans vertical line at shoulder midpoint x downward from chin to find lowest skin pixel.
 */
function detectCollarFrontPoint(img, landmarks) {
  if (!img || !landmarks || !landmarks[11] || !landmarks[12]) return null;

  const refW = img.naturalWidth || img.width;
  const refH = img.naturalHeight || img.height;

  const canvas = document.createElement('canvas');
  canvas.width = refW;
  canvas.height = refH;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);

  const l11 = { x: landmarks[11].x * refW, y: landmarks[11].y * refH };
  const l12 = { x: landmarks[12].x * refW, y: landmarks[12].y * refH };
  const midShoulderX = Math.round((l11.x + l12.x) / 2);
  const midShoulderY = Math.round((l11.y + l12.y) / 2);
  const shoulderSpan = Math.hypot(l11.x - l12.x, l11.y - l12.y);

  // Chin Y from mouth landmarks 9/10, nose 0, or shoulder reference
  let chinY;
  if (landmarks[9] && landmarks[10]) {
    chinY = Math.round(((landmarks[9].y + landmarks[10].y) / 2) * refH + 0.05 * shoulderSpan);
  } else if (landmarks[0]) {
    chinY = Math.round(landmarks[0].y * refH + 0.25 * shoulderSpan);
  } else {
    chinY = Math.round(midShoulderY - 0.3 * shoulderSpan);
  }

  const maxY = Math.min(refH - 1, Math.round(midShoulderY + 0.45 * shoulderSpan));
  const startY = Math.max(0, chinY);

  if (maxY <= startY) {
    return { x: midShoulderX, y: Math.round(midShoulderY + 0.12 * shoulderSpan) };
  }

  const stripW = 5;
  const stripX = Math.max(0, Math.min(refW - stripW, midShoulderX - 2));
  const stripH = maxY - startY + 1;
  const imgData = ctx.getImageData(stripX, startY, stripW, stripH);
  const data = imgData.data;

  let lowestSkinY = null;

  // Skin rule: NOT near-white (all channels > 215, ignores white T-shirt)
  // and NOT near-black (luminance < 60)
  for (let row = 0; row < stripH; row++) {
    let isSkinRow = false;
    for (let col = 0; col < stripW; col++) {
      const idx = (row * stripW + col) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;

      const isNearWhite = (r > 215 && g > 215 && b > 215);
      const isNearBlack = (lum < 60);
      const isSkinTone = (r > 65 && r > b && (r - b) > 8);

      if (!isNearWhite && !isNearBlack && isSkinTone) {
        isSkinRow = true;
        break;
      }
    }

    if (isSkinRow) {
      lowestSkinY = startY + row;
    }
  }

  const finalY = lowestSkinY !== null ? lowestSkinY : Math.round(midShoulderY + 0.12 * shoulderSpan);
  return { x: midShoulderX, y: finalY };
}

function drawRefPoseCanvas(img, pose) {
  const wrap = document.getElementById('ref-preview-wrap');
  const canvas = document.getElementById('ref-pose-canvas');
  if (!wrap || !canvas) return;

  wrap.style.display = 'flex';
  canvas.width = pose.width || img.naturalWidth;
  canvas.height = pose.height || img.naturalHeight;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  ctx.lineWidth = Math.max(3, Math.round(canvas.width / 250));
  ctx.strokeStyle = '#00e5ff';

  const drawBone = (p1, p2) => {
    if (!p1 || !p2) return;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
  };

  drawBone(pose.l12, pose.l11);
  drawBone(pose.l12, pose.l14);
  drawBone(pose.l14, pose.l16);
  drawBone(pose.l11, pose.l13);
  drawBone(pose.l13, pose.l15);
  if (pose.l24 && pose.l23) {
    drawBone(pose.l12, pose.l24);
    drawBone(pose.l11, pose.l23);
    drawBone(pose.l24, pose.l23);
  }

  const ptRadius = Math.max(5, Math.round(canvas.width / 160));
  const nodes = [
    { pt: pose.l12, label: 'R Shoulder (12)', color: '#00e5ff' },
    { pt: pose.l11, label: 'L Shoulder (11)', color: '#00e5ff' },
    { pt: pose.l14, label: 'R Elbow (14)', color: '#ffea00' },
    { pt: pose.l13, label: 'L Elbow (13)', color: '#ffea00' },
    { pt: pose.l16, label: 'R Wrist (16)', color: '#ff9100' },
    { pt: pose.l15, label: 'L Wrist (15)', color: '#ff9100' },
    { pt: pose.l24, label: 'R Hip (24)', color: '#76ff03' },
    { pt: pose.l23, label: 'L Hip (23)', color: '#76ff03' }
  ];

  ctx.font = `bold ${Math.max(12, Math.round(canvas.width / 65))}px sans-serif`;
  for (const n of nodes) {
    if (!n.pt) continue;
    ctx.fillStyle = n.color;
    ctx.beginPath();
    ctx.arc(n.pt.x, n.pt.y, ptRadius, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = 'rgba(0, 0, 0, 0.75)';
    const textWidth = ctx.measureText(n.label).width;
    const pad = 4;
    const tx = Math.max(pad, Math.min(canvas.width - textWidth - pad, n.pt.x - textWidth / 2));
    const ty = n.pt.y - ptRadius - 6;
    ctx.fillRect(tx - pad, ty - 12, textWidth + pad * 2, 16);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(n.label, tx, ty);
  }
}

function displayLoadedRefPose(refPose) {
  const statusEl = document.getElementById('ref-pose-status');
  const fileNameLabel = document.getElementById('ref-file-name');
  const clearBtn = document.getElementById('clear-ref-image-btn');
  if (statusEl) {
    statusEl.style.display = 'block';
    statusEl.className = 'success-banner';
    const sSpan = Math.hypot(refPose.l11.x - refPose.l12.x, refPose.l11.y - refPose.l12.y);
    let extra = '';
    if (state.ghostToRef && (state.ghostToRef.scale !== 1 || state.ghostToRef.dx !== 0 || state.ghostToRef.dy !== 0)) {
      extra = ` | Ghost alignment: ${state.ghostToRef.scale}× (dx:${state.ghostToRef.dx}, dy:${state.ghostToRef.dy})`;
    }
    statusEl.innerHTML = `✓ Reference pose loaded from garment: Shoulder span ${sSpan.toFixed(1)}px (${refPose.width}×${refPose.height}px frame)${extra}.`;
  }
  if (fileNameLabel) {
    fileNameLabel.textContent = 'Reference pose data attached';
  }
  if (clearBtn) {
    clearBtn.style.display = 'inline-flex';
  }
}

function clearRefPoseDisplay() {
  const statusEl = document.getElementById('ref-pose-status');
  const fileNameLabel = document.getElementById('ref-file-name');
  const clearBtn = document.getElementById('clear-ref-image-btn');
  const previewWrap = document.getElementById('ref-preview-wrap');
  const fileInput = document.getElementById('ref-image-input');
  if (statusEl) statusEl.style.display = 'none';
  if (fileNameLabel) fileNameLabel.textContent = 'No reference image chosen';
  if (clearBtn) clearBtn.style.display = 'none';
  if (previewWrap) previewWrap.style.display = 'none';
  if (fileInput) fileInput.value = '';
}

function handleClearRefImage() {
  state.refPose = null;
  state.refPoseRaw = null;
  state.refPoseGhost = null;
  state.refImage = null;
  state.refLandmarks = null;
  state.neckFront = null;
  state.neckFrontRaw = null;
  state.cutFromWorn = false;
  state.ghostToRef = { scale: 1.0, dx: 0, dy: 0 };
  const alignPanel = document.getElementById('ghost-align-panel');
  if (alignPanel) alignPanel.style.display = 'none';
  const autoAlignBadge = document.getElementById('auto-align-badge');
  if (autoAlignBadge) autoAlignBadge.style.display = 'none';
  clearRefPoseDisplay();
}

function updateTemplateRefSectionVisibility() {
  const isTemplate = document.getElementById('garment-render-mode')?.checked;
  const section = document.getElementById('template-ref-section');
  const anchorSub = document.getElementById('anchors-card-sub');
  if (section) {
    section.style.display = isTemplate ? 'flex' : 'none';
  }
  if (anchorSub) {
    anchorSub.textContent = isTemplate
      ? 'Optional for standard-pose AI garments (refPose handles alignment)'
      : 'Click points in order on the photo';
  }
}

// --- Phase 7: Cut garment directly from worn reference image (skips Gemini Step B) ---

/**
 * Cuts the garment directly out of the step A worn reference image in the browser.
 * Uses MediaPipe PoseLandmarker segmentation masks + pose landmarks + color/geometric heuristics.
 * Zero AI calls.
 *
 * @param {HTMLImageElement|HTMLCanvasElement} refImg - Full-resolution worn reference image
 * @param {object} options
 * @param {string} options.mannequinLegs - 'black' | 'green' | 'magenta'
 * @param {boolean} options.garmentIsWhite - whether garment is white/very light
 * @param {string} options.neckline - 'closed' | 'openV'
 * @returns {Promise<HTMLCanvasElement>} Clean garment PNG canvas on exact same frame
 */
async function cutGarmentFromWornImage(refImg, options = {}) {
  const mannequinLegs = options.mannequinLegs || 'black';
  const garmentIsWhite = Boolean(options.garmentIsWhite);
  const neckline = options.neckline || 'closed';
  // Coloured chroma-key suit: the suit itself is removed by colour, so the old "white T-shirt" / "light colourless"
  // rules (made for a white-shirt mannequin) are not needed and would erase cream plackets, ribbing and cuffs.
  const keySuit = (mannequinLegs === 'green' || mannequinLegs === 'magenta');

  const landmarker = await getAdminPoseLandmarker();
  const poseResult = landmarker.detect(refImg);
  if (!poseResult || !poseResult.landmarks || poseResult.landmarks.length === 0) {
    throw new Error('No mannequin or person detected in reference image.');
  }

  const landmarks = poseResult.landmarks[0];
  const sm = (poseResult.segmentationMasks && poseResult.segmentationMasks.length > 0)
    ? poseResult.segmentationMasks[0]
    : null;

  const W = refImg.naturalWidth || refImg.width;
  const H = refImg.naturalHeight || refImg.height;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(refImg, 0, 0, W, H);
  const imgData = ctx.getImageData(0, 0, W, H);
  const data = imgData.data;

  // Extract segmentation mask data
  let maskW = 0, maskH = 0, maskData = null;
  if (sm) {
    maskW = sm.width;
    maskH = sm.height;
    maskData = sm.getAsFloat32Array ? sm.getAsFloat32Array() : (sm.getAsUint8Array ? sm.getAsUint8Array() : null);
  }
  const maskIsUint8 = maskData && !(maskData instanceof Float32Array);

  const getPt = (idx) => {
    if (!landmarks || !landmarks[idx]) return null;
    return { x: landmarks[idx].x * W, y: landmarks[idx].y * H };
  };

  const p0 = getPt(0);
  const p7 = getPt(7), p8 = getPt(8);
  const p9 = getPt(9), p10 = getPt(10);
  const p11 = getPt(11), p12 = getPt(12);
  const p13 = getPt(13), p14 = getPt(14);
  const p15 = getPt(15), p16 = getPt(16);
  const p17 = getPt(17), p18 = getPt(18);
  const p19 = getPt(19), p20 = getPt(20);
  const p21 = getPt(21), p22 = getPt(22);
  const p23 = getPt(23), p24 = getPt(24);
  const p27 = getPt(27), p28 = getPt(28);

  const shoulderSpan = (p11 && p12) ? Math.hypot(p11.x - p12.x, p11.y - p12.y) : W * 0.25;
  const pxPerCm = shoulderSpan / 36.0;

  // Step 2a: Base mask. For every pixel (x, y), if MediaPipe confidence >= 0.5, alpha = 255 else 0
  const alpha = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const my = maskData ? Math.min(maskH - 1, Math.max(0, Math.floor(y * (maskH / H)))) : 0;
    const rowOffset = y * W;
    for (let x = 0; x < W; x++) {
      let isFg = true;
      if (maskData) {
        const mx = Math.min(maskW - 1, Math.max(0, Math.floor(x * (maskW / W))));
        const val = maskData[my * maskW + mx];
        isFg = val >= (maskIsUint8 ? 128 : 0.5);
      }
      if (isFg) {
        alpha[rowOffset + x] = 255;
      }
    }
  }

  // Step 2b: Remove head
  // Fit an ellipse to the head using landmarks 7, 8 (ears), 0 (nose), 9, 10 (mouth):
  // center = ear midpoint, radiusX = distance(7,8) * 0.95, radiusY = radiusX * 1.3,
  // top = top of hair (ear.y - radiusY * 0.6), bottom = chin (mouth.y + 1.5 cm).
  // Set alpha = 0 inside this ellipse and anywhere above it within the neck x-range.
  let earMidX = W * 0.5, earMidY = H * 0.15, earDist = shoulderSpan * 0.45;
  if (p7 && p8) {
    earMidX = (p7.x + p8.x) / 2;
    earMidY = (p7.y + p8.y) / 2;
    earDist = Math.hypot(p7.x - p8.x, p7.y - p8.y);
  } else if (p0) {
    earMidX = p0.x;
    earMidY = p0.y - 15;
  }
  const radiusX = Math.max(15, earDist * 0.95);
  const radiusY = radiusX * 1.3;
  const mouthY = (p9 && p10) ? (p9.y + p10.y) / 2 : (p0 ? p0.y + 20 : earMidY + radiusY * 0.8);
  const chinY = mouthY + 1.5 * pxPerCm;

  const earMinX = (p7 && p8) ? Math.min(p7.x, p8.x) : earMidX - radiusX;
  const earMaxX = (p7 && p8) ? Math.max(p7.x, p8.x) : earMidX + radiusX;
  const neckMinX = earMinX - (earMaxX - earMinX) * 0.15;
  const neckMaxX = earMaxX + (earMaxX - earMinX) * 0.15;

  for (let y = 0; y <= Math.min(H - 1, Math.ceil(chinY)); y++) {
    const rowOffset = y * W;
    for (let x = 0; x < W; x++) {
      const dx = (x - earMidX) / radiusX;
      const dy = (y - earMidY) / radiusY;
      const insideEllipse = (dx * dx + dy * dy <= 1.0) && (y <= chinY);
      const aboveWithinNeck = (y < earMidY) && (x >= neckMinX && x <= neckMaxX);
      if (insideEllipse || aboveWithinNeck) {
        alpha[rowOffset + x] = 0;
      }
    }
  }

  // Step 2c: Remove skin
  // Scan pixels in the neck column (between ears, from chin to shoulder line + 4 cm)
  // and the hand regions (wrist 15/16 extended to fingers 17-22, radius ~ 1.5x wrist width)
  // and feet (below ankle landmarks 27/28):
  // if skin-toned (warm hue: R > B + 18 and R >= G, luminance > 60, not near-white (all channels > 215)), alpha = 0.
  const shoulderY = (p11 && p12) ? (p11.y + p12.y) / 2 : chinY + 5 * pxPerCm;
  const neckBottomY = shoulderY + 4.0 * pxPerCm;

  // Browser check (cardigan): fingers survived with 2.5 cm, so the hand regions are bigger now.
  const wristRadius = Math.max(24, 4.0 * pxPerCm);
  const handLeftCenters = [];
  if (p15) {
    handLeftCenters.push({ x: p15.x, y: p15.y, r: wristRadius });
    const fingersL = [p17, p19, p21].filter(Boolean);
    if (fingersL.length > 0) {
      const avgFx = fingersL.reduce((s, p) => s + p.x, 0) / fingersL.length;
      const avgFy = fingersL.reduce((s, p) => s + p.y, 0) / fingersL.length;
      handLeftCenters.push({
        x: p15.x + (avgFx - p15.x) * 1.2,
        y: p15.y + (avgFy - p15.y) * 1.2,
        r: wristRadius * 1.6
      });
    }
  }

  const handRightCenters = [];
  if (p16) {
    handRightCenters.push({ x: p16.x, y: p16.y, r: wristRadius });
    const fingersR = [p18, p20, p22].filter(Boolean);
    if (fingersR.length > 0) {
      const avgFx = fingersR.reduce((s, p) => s + p.x, 0) / fingersR.length;
      const avgFy = fingersR.reduce((s, p) => s + p.y, 0) / fingersR.length;
      handRightCenters.push({
        x: p16.x + (avgFx - p16.x) * 1.2,
        y: p16.y + (avgFy - p16.y) * 1.2,
        r: wristRadius * 1.6
      });
    }
  }

  const ankleY = (p27 && p28) ? Math.min(p27.y, p28.y) : (p27 ? p27.y : (p28 ? p28.y : H + 100));

  // Skin test used below: the hue rule alone (isSkinTone) cannot tell pale pink / peach / beige knitwear from skin and
  // would erase the collar ribbing and cuffs. When the garment's own colour looks like skin, a pixel only counts as skin
  // if its tint is nearer to THIS person's skin (face + hands) than to the garment's colour (chest centre).
  const hueSkin = (r, g, b) => (r > b + 14) && (0.299 * r + 0.587 * g + 0.114 * b > 60) && !(r > 215 && g > 215 && b > 215) && isSkinTone(r, g, b);
  let skinCloser = null;   // null: the hue test alone is enough (blue, black, green ... garments)
  {
    const midX = (p11 && p12) ? (p11.x + p12.x) / 2 : W / 2;
    const hipY = (p23 && p24) ? (p23.y + p24.y) / 2 : shoulderY + 0.4 * H;
    const half = Math.max(10, 0.2 * shoulderSpan);
    const chest = medianOfColors(sampleColors(data, alpha, W, H,
      { x0: midX - half, x1: midX + half, y0: shoulderY + 7 * pxPerCm, y1: shoulderY + 0.45 * (hipY - shoulderY) }));
    if (chest && hueSkin(chest[0], chest[1], chest[2])) {
      const faceC = p0 ? { x: p0.x, y: p0.y } : { x: earMidX, y: earMidY + radiusY * 0.4 };
      const fr = Math.max(6, earDist * 0.3);
      const raw = (box) => sampleColors(data, null, W, H, box, hueSkin);   // the head was cut out of `alpha`, so read the raw photo
      const face = medianOfColors(raw({ x0: faceC.x - fr, x1: faceC.x + fr, y0: faceC.y - fr, y1: faceC.y + fr }));
      const hr = Math.max(5, 1.2 * pxPerCm);
      const hands = [p17, p18, p19, p20, p21, p22].filter(Boolean)
        .map((p) => medianOfColors(sampleColors(data, alpha, W, H, { x0: p.x - hr, x1: p.x + hr, y0: p.y - hr, y1: p.y + hr }, hueSkin), 6))
        .filter(Boolean);
      const refs = [face, ...hands].filter(Boolean);
      if (refs.length) skinCloser = makeSkinCloserThanGarment(refs, chest);
    }
  }

  // Short-sleeve / sleeveless garments: the mannequin's bare arm (shoulder -> elbow -> wrist) is
  // visible below the sleeve, so search for skin along the WHOLE arm, not only around the hands.
  // Long sleeves keep the old behaviour (a skin-coloured fabric on the sleeve stays safe).
  const sleeveType = options.sleeveType || 'long';
  const armSegs = [];
  if (sleeveType !== 'long') {
    for (const [sh, el, wr] of [[p12, p14, p16], [p11, p13, p15]]) {
      if (sh && el) armSegs.push([sh, el]);
      if (el && wr) armSegs.push([el, wr]);
    }
  }
  const armRadius = 6.5 * pxPerCm;
  const distToSeg = (x, y, A, B) => {
    const dx = B.x - A.x, dy = B.y - A.y, L2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((x - A.x) * dx + (y - A.y) * dy) / L2));
    return Math.hypot(x - (A.x + t * dx), y - (A.y + t * dy));
  };
  const inArmAt = (x, y) => armSegs.some(([A, B]) => distToSeg(x, y, A, B) <= armRadius);

  // Skin-coloured garment (pale pink / beige knit): the wrist disc also covers the lower sleeve and cuff, whose shaded folds are
  // as pale and warm as a hand, so the colour test cannot always tell them apart. A sleeve ends at the wrist, the hand starts
  // there: more than 1 cm ABOVE the wrist (along the forearm) is sleeve, never hand.
  const cuffAbove = (x, y, wr, el) => {
    if (!skinCloser || !wr || !el) return false;
    const l = Math.hypot(wr.x - el.x, wr.y - el.y) || 1;
    return ((x - wr.x) * (wr.x - el.x) + (y - wr.y) * (wr.y - el.y)) / l < -1.0 * pxPerCm;
  };

  for (let y = 0; y < H; y++) {
    const rowOffset = y * W;
    const inNeckY = (y >= chinY && y <= neckBottomY);
    const inFeet = (y >= ankleY);
    for (let x = 0; x < W; x++) {
      const idx = rowOffset + x;
      if (alpha[idx] === 0) continue;

      const inNeck = inNeckY && (x >= neckMinX && x <= neckMaxX);
      let inHand = false;
      for (let i = 0; i < handLeftCenters.length; i++) {
        const h = handLeftCenters[i];
        if (Math.hypot(x - h.x, y - h.y) <= h.r && !cuffAbove(x, y, p15, p13)) { inHand = true; break; }
      }
      if (!inHand) {
        for (let i = 0; i < handRightCenters.length; i++) {
          const h = handRightCenters[i];
          if (Math.hypot(x - h.x, y - h.y) <= h.r && !cuffAbove(x, y, p16, p14)) { inHand = true; break; }
        }
      }

      if (!inHand && armSegs.length && inArmAt(x, y)) inHand = true;

      if (inNeck || inHand || inFeet) {
        const pIdx = idx * 4;
        const r = data[pIdx], g = data[pIdx + 1], b = data[pIdx + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const notNearWhite = !(r > 215 && g > 215 && b > 215);
        // by HUE (see isSkinTone): pale skin edges are removed, cream/ivory garment parts (plackets, ribbing, cuffs) stay
        const isSkin = (r > b + 14) && (lum > 60) && notNearWhite && isSkinTone(r, g, b) && (!skinCloser || skinCloser(r, g, b));
        if (isSkin) {
          alpha[idx] = 0;
        }
      }
    }
  }

  // Step 2d: Remove the mannequin's white T-shirt
  // Unless "Garment is white" is checked: for pixels in torso area (between shoulders 11/12 and hips 23/24, inside torso x-range),
  // remove near-white low-saturation pixels: min(R,G,B) > 200 and max(R,G,B) - min(R,G,B) < 22.
  if (!garmentIsWhite && !keySuit) {
    const torsoTopY = (p11 && p12) ? Math.min(p11.y, p12.y) : shoulderY;
    const torsoBottomY = (p23 && p24) ? Math.max(p23.y, p24.y) : H * 0.75;
    const torsoMinX = Math.min(
      p11 ? p11.x : W * 0.2,
      p12 ? p12.x : W * 0.8,
      p23 ? p23.x : W * 0.3,
      p24 ? p24.x : W * 0.7
    ) - 15;
    const torsoMaxX = Math.max(
      p11 ? p11.x : W * 0.2,
      p12 ? p12.x : W * 0.8,
      p23 ? p23.x : W * 0.3,
      p24 ? p24.x : W * 0.7
    ) + 15;

    // Start at the chin: the T-shirt's crew neck sits ABOVE the shoulder joints.
    const startY = Math.max(0, Math.floor(Math.min(torsoTopY, chinY)));
    const endY = Math.min(H - 1, Math.ceil(torsoBottomY));
    const startX = Math.max(0, Math.floor(torsoMinX));
    const endX = Math.min(W - 1, Math.ceil(torsoMaxX));

    for (let y = startY; y <= endY; y++) {
      const rowOffset = y * W;
      for (let x = startX; x <= endX; x++) {
        const idx = rowOffset + x;
        if (alpha[idx] === 0) continue;
        const pIdx = idx * 4;
        const r = data[pIdx], g = data[pIdx + 1], b = data[pIdx + 2];
        const minRGB = Math.min(r, g, b);
        const maxRGB = Math.max(r, g, b);
        // 175 (not 200): the T-shirt inside a collar/V is in shadow.
        if (minRGB > 175 && (maxRGB - minRGB) < 22) {
          alpha[idx] = 0;
        }
      }
    }
  }

  // Step 2e: Remove the mannequin's leggings
  // Below the hip line (landmarks 23/24):
  // - If "Black leggings": remove dark low-saturation pixels (luminance < 45 and max(R,G,B) - min(R,G,B) < 25)
  // - If "Green leggings": remove green-screen pixels (G > R + 40 and G > B + 40, plus any green spill: G > 100 and G > R * 1.15 and G > B * 1.15 anywhere on the canvas)
  const hipLineY = (p23 && p24) ? Math.min(p23.y, p24.y) : ((p11 && p12) ? shoulderY + 45 * pxPerCm : H * 0.55);
  const isGreen = (mannequinLegs === 'green' || mannequinLegs === 'magenta'); // chroma-key suit (name kept)
  const isMagenta = (mannequinLegs === 'magenta');
  const waistLineY = (p23 && p24 && p11 && p12) ? shoulderY + 0.62 * (hipLineY - shoulderY) : hipLineY;
  const lengthStyle = options.lengthStyle || 'regular';
  const garmentRGBForLegs = medianGarmentColor(data, alpha, W, H);
  const garmentLumForLegs = 0.299 * garmentRGBForLegs[0] + 0.587 * garmentRGBForLegs[1] + 0.114 * garmentRGBForLegs[2];
  // Studio-lit black leggings are often lum 45-70; use a higher threshold when the garment itself isn't pitch black.
  const blackLegLumMax = garmentLumForLegs > 85 ? 75 : 58;
  // Studio background colour (corner patches), used to drop background seen between the legs below the hem.
  const bgRGB = (() => {
    let r = 0, g = 0, b = 0, n = 0;
    for (const [cx, cy] of [[0, 0], [W - 14, 0], [0, H - 14], [W - 14, H - 14]]) {
      for (let y = cy; y < cy + 14; y++) for (let x = cx; x < cx + 14; x++) { const i = (y * W + x) * 4; r += data[i]; g += data[i + 1]; b += data[i + 2]; n++; }
    }
    return [r / n, g / n, b / n];
  })();
  const legGapX = (p23 && p24) ? (p23.x + p24.x) / 2 : W / 2;
  const legGapHalf = (p23 && p24) ? Math.abs(p23.x - p24.x) * 0.9 : W * 0.15;
  const p25 = getPt(25), p26 = getPt(26);
  const kneeY = (p25 && p26) ? Math.min(p25.y, p26.y) : (hipLineY + 35 * pxPerCm);
  const nonLongCutoffY = (lengthStyle !== 'long') ? Math.min(kneeY - 5 * pxPerCm, hipLineY + 22 * pxPerCm) : H + 100;

  for (let y = 0; y < H; y++) {
    const belowHip = (y >= hipLineY);
    const rowOffset = y * W;
    for (let x = 0; x < W; x++) {
      const idx = rowOffset + x;
      if (alpha[idx] === 0) continue;
      const pIdx = idx * 4;
      const r = data[pIdx], g = data[pIdx + 1], b = data[pIdx + 2];

      // A regular/cropped garment never reaches the knees/calves: clear everything below nonLongCutoffY
      if (y >= nonLongCutoffY) {
        alpha[idx] = 0;
        continue;
      }

      if (isGreen) {
        // Chroma key by HUE, not brightness: the green suit in shadow is dark green (G ~ 60-90),
        // which the old "G > 100" test kept (browser check: dark green strips left on the legs).
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        const sat = mx ? (mx - mn) / mx : 0;
        // Green suit: G is the largest channel. Magenta suit: G is the SMALLEST and both R and B are above it.
        const suitDominant = isMagenta
          ? (g === mn && Math.min(r, b) - g > 12)
          : (g === mx && g - Math.max(r, b) > 12);
        if (suitDominant && sat > 0.22 && mx > 25) {
          alpha[idx] = 0;
          continue;
        }
        // Below the hips nothing but the garment's hem can remain: background seen between the
        // legs (light, colourless) is removed too (unless the garment itself is white).
        if (keySuit) {
          // only pixels that really look like the studio background (not cream/white garment parts)
          // only in the band between the legs: the hands (and cream cuffs) hang at thigh level further out
          if (belowHip) {
            const dBg = Math.hypot(r - bgRGB[0], g - bgRGB[1], b - bgRGB[2]);
            const inGap = Math.abs(x - legGapX) < legGapHalf;
            // outside the band (gaps between arm and body at the hem) only COLOURLESS grey counts: cream cuffs are warm (chroma >= ~15)
            if (dBg < 20 && (inGap || (dBg < 14 && mx - mn < 12))) { alpha[idx] = 0; continue; }
          }
        } else if (belowHip && !garmentIsWhite && mn > 150 && mx - mn < 28) {
          alpha[idx] = 0;
          continue;
        }
        // Despill: suit light reflected on the garment edges -> pull the suit channel(s) back to the others.
        if (isMagenta) {
          const excess = Math.min(r, b) - g;
          if (excess > 0) { data[pIdx] = r - excess * 0.8; data[pIdx + 2] = b - excess * 0.8; }
        } else if (g > Math.max(r, b)) data[pIdx + 1] = Math.max(r, b);
      } else {
        // Black leggings can show through a front opening above the hips (e.g. a cardigan split),
        // so start at the waist line for the black option.
        if (y >= waistLineY) {
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const mn = Math.min(r, g, b), mx = Math.max(r, g, b);
          const satRange = mx - mn;
          if (lum < blackLegLumMax && satRange < 28) {
            alpha[idx] = 0;
            continue;
          }
          if (belowHip && !garmentIsWhite && mn > 165 && satRange < 25) {
            alpha[idx] = 0;
          }
        }
      }
    }
  }

  // Step 2e2 (automatic): skin leftovers around the sleeve ends (fingers, wrist, hand edge).
  // Along the last ~10 cm of each forearm and over the hand, remove SKIN-hue pixels that differ
  // clearly from the garment's own colour. Replaces manual Brush Eraser work on the cuffs.
  {
    const garmentRGB = medianGarmentColor(data, alpha, W, H);
    const cuffSegs = [];
    for (const [wr, el, fing] of [[p16, p14, [p18, p20, p22]], [p15, p13, [p17, p19, p21]]]) {
      if (!wr) continue;
      let ux = 0, uy = 1;
      if (el) { const l = Math.hypot(wr.x - el.x, wr.y - el.y) || 1; ux = (wr.x - el.x) / l; uy = (wr.y - el.y) / l; }
      const f = fing.filter(Boolean);
      const tip = f.length
        ? { x: wr.x + (f.reduce((a, q) => a + q.x, 0) / f.length - wr.x) * 1.5, y: wr.y + (f.reduce((a, q) => a + q.y, 0) / f.length - wr.y) * 1.5 }
        : { x: wr.x + ux * 9 * pxPerCm, y: wr.y + uy * 9 * pxPerCm };
      // Normally the last 10 cm of the forearm (a bare wrist can show below a short cuff). A skin-coloured garment: the sleeve
      // ends at the wrist, so start 1 cm above it, otherwise the shaded cuff is mistaken for skin (see cuffAbove in step 2c).
      const back = skinCloser ? 1 : 10;
      cuffSegs.push([{ x: wr.x - ux * back * pxPerCm, y: wr.y - uy * back * pxPerCm }, tip, Math.max(16, 4.8 * pxPerCm)]);
    }
    removeCuffSkin(alpha, data, W, H, cuffSegs, garmentRGB, 55, skinCloser, !!skinCloser);

    // Beyond the cuff, whatever differs strongly from the colour of the cuff itself is the hand (any skin tone, shadows,
    // highlights, nails), not the garment. The reference is the sleeve end just above the wrist (it includes a cream cuff
    // on a green sleeve), so this does not depend on hue. Only from 1.5 cm below the wrist, with a high threshold.
    if (keySuit) {
      for (const [wr, el] of [[p16, p14], [p15, p13]]) {
        if (!wr || !el) continue;
        const l = Math.hypot(wr.x - el.x, wr.y - el.y) || 1;
        const ux = (wr.x - el.x) / l, uy = (wr.y - el.y) / l;
        const inBox = (x, y, a0, a1, half) => {
          const dx = x - wr.x, dy = y - wr.y;
          const along = dx * ux + dy * uy, perp = Math.abs(-dx * uy + dy * ux);
          return along >= a0 * pxPerCm && along <= a1 * pxPerCm && perp <= half * pxPerCm;
        };
        const ys = Math.max(0, Math.floor(wr.y - 4 * pxPerCm)), ye = Math.min(H - 1, Math.ceil(wr.y + 16 * pxPerCm));
        const xs = Math.max(0, Math.floor(wr.x - 10 * pxPerCm)), xe = Math.min(W - 1, Math.ceil(wr.x + 10 * pxPerCm));
        const R = [], G = [], B = [];
        for (let y = ys; y <= ye; y++) for (let x = xs; x <= xe; x++) {
          if (alpha[y * W + x] && inBox(x, y, -3, 0, 3.5)) { const i = (y * W + x) * 4; R.push(data[i]); G.push(data[i + 1]); B.push(data[i + 2]); }
        }
        if (R.length < 30) continue;
        const med = (a) => { a.sort((u, v) => u - v); return a[a.length >> 1]; };
        const ref = [med(R), med(G), med(B)];
        for (let y = ys; y <= ye; y++) for (let x = xs; x <= xe; x++) {
          const k = y * W + x;
          if (!alpha[k] || !inBox(x, y, 1.5, 14, 5)) continue;
          const i = k * 4;
          if (Math.hypot(data[i] - ref[0], data[i + 1] - ref[1], data[i + 2] - ref[2]) > 95 && (!skinCloser || skinCloser(data[i], data[i + 1], data[i + 2]))) alpha[k] = 0;
        }
      }
    }

    // Repair shallow hand-shaped notches on long-coat skirts when the mannequin's fingers
    // overlap the outer edge of the coat below the cuff. Only runs when garment pixels exist
    // below the fingertips (so short jackets/tops are untouched).
    if (p11 && p12) {
      const mRefX = (p11.x + p12.x) / 2;
      for (const [wr, fing, isLeftSide] of [[p16, [p18, p20, p22], true], [p15, [p17, p19, p21], false]]) {
        if (!wr) continue;
        const dir = isLeftSide ? -1 : 1; // outward direction from torso center
        const fPts = fing.filter(Boolean);
        const maxFingY = fPts.length ? Math.max(...fPts.map(q => q.y)) : (wr.y + 8 * pxPerCm);
        const yTop = Math.max(0, Math.round(wr.y + 1.5 * pxPerCm)); // start just below the sleeve cuff
        const yBot = Math.min(H - 1, Math.round(maxFingY + 1.5 * pxPerCm));
        if (yBot <= yTop + 4) continue;

        // Find outer edge of coat skirt just below fingertips (yBot)
        const maxScan = Math.round(Math.abs(wr.x - mRefX) + 5 * pxPerCm);
        let xEdgeBot = null;
        for (let step = 0; step <= maxScan; step++) {
          const x = Math.round(mRefX + dir * step);
          if (x < 0 || x >= W) break;
          if (alpha[yBot * W + x] > 40) xEdgeBot = x;
        }
        // Check if coat skirt actually exists near the wrist x-range at yBot
        if (xEdgeBot === null || Math.abs(xEdgeBot - mRefX) < Math.abs(wr.x - mRefX) * 0.55) continue;
        // A real coat skirt is a wide solid band. A thin run (a few cm: finger / hand leftovers that were not removed) is not a
        // skirt: "repairing" around it would cut the outer half off the cuff (seen on a knit sweater with long cuffs).
        let skirtRun = 0;
        for (let step = Math.abs(xEdgeBot - mRefX); step >= 0; step--) {
          const x = Math.round(mRefX + dir * step);
          if (x < 0 || x >= W || alpha[yBot * W + x] <= 40) break;
          skirtRun++;
        }
        if (skirtRun < 7 * pxPerCm) continue;

        // Below the cuff [yTop .. yBot]:
        // 1) Erase any leftover hand/finger pixels outside xEdgeBot
        // 2) Fill any transparent hand-notch inside [mRefX .. xEdgeBot]
        const edgeDist = Math.abs(xEdgeBot - mRefX);
        const outerEraseLimit = edgeDist + Math.round(6 * pxPerCm);
        for (let y = yTop; y < yBot; y++) {
          const rowOff = y * W;
          for (let step = edgeDist + 2; step <= outerEraseLimit; step++) {
            const x = Math.round(mRefX + dir * step);
            if (x < 0 || x >= W) break;
            alpha[rowOff + x] = 0;
          }

          let lastSolidX = null;
          let gapStart = null;
          for (let step = 0; step <= edgeDist; step++) {
            const x = Math.round(mRefX + dir * step);
            if (x < 0 || x >= W) break;
            if (alpha[rowOff + x] > 40) {
              if (gapStart === null) lastSolidX = x;
            } else if (lastSolidX !== null && gapStart === null) {
              gapStart = x;
            }
          }
          if (gapStart !== null && lastSolidX !== null && Math.abs(xEdgeBot - gapStart) <= 4.5 * pxPerCm) {
            const srcIdx = (rowOff + lastSolidX) * 4;
            const sr = data[srcIdx], sg = data[srcIdx + 1], sb = data[srcIdx + 2];
            for (let step = Math.abs(gapStart - mRefX); step <= edgeDist; step++) {
              const x = Math.round(mRefX + dir * step);
              if (x < 0 || x >= W) break;
              const idx = rowOff + x;
              alpha[idx] = 255;
              data[idx * 4] = sr;
              data[idx * 4 + 1] = sg;
              data[idx * 4 + 2] = sb;
            }
          }
        }
      }
    }
  }

  // Step 2e3: debris under the hem. Between the legs, below the garment's lower edge, a few stray pixels can survive
  // (leg shadow, background). In the central band, everything below the first row where the garment ends is removed;
  // the sleeves (outside the band) are untouched. Only for regular/cropped garments and only if the garment was seen in the band.
  if (keySuit && lengthStyle !== 'long' && p23 && p24) {
    const cx = (p23.x + p24.x) / 2, half = Math.max(8, Math.abs(p23.x - p24.x) * 0.35);
    const x0 = Math.max(0, Math.round(cx - half)), x1 = Math.min(W - 1, Math.round(cx + half));
    const bandW = x1 - x0 + 1;
    let seen = false, cutY = -1;
    for (let y = Math.max(0, Math.round(shoulderY + 10 * pxPerCm)); y < H; y++) {
      let n = 0;
      for (let x = x0; x <= x1; x++) if (alpha[y * W + x] > 0) n++;
      if (n / bandW >= 0.12) seen = true;
      else if (seen) { cutY = y; break; }
    }
    if (seen && cutY > 0) {
      for (let y = cutY; y < H; y++) for (let x = x0; x <= x1; x++) alpha[y * W + x] = 0;
    }
  }

  // Step 2f: Clean up:
  // 1. Morphological open then close (2px radius) on alpha channel
  function separableFilter(src, isMin, radius) {
    const temp = new Uint8Array(W * H);
    const dst = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      const rowOffset = y * W;
      for (let x = 0; x < W; x++) {
        let val = src[rowOffset + x];
        const startX = Math.max(0, x - radius);
        const endX = Math.min(W - 1, x + radius);
        for (let kx = startX; kx <= endX; kx++) {
          const v = src[rowOffset + kx];
          val = isMin ? (v < val ? v : val) : (v > val ? v : val);
        }
        temp[rowOffset + x] = val;
      }
    }
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) {
        let val = temp[y * W + x];
        const startY = Math.max(0, y - radius);
        const endY = Math.min(H - 1, y + radius);
        for (let ky = startY; ky <= endY; ky++) {
          const v = temp[ky * W + x];
          val = isMin ? (v < val ? v : val) : (v > val ? v : val);
        }
        dst[y * W + x] = val;
      }
    }
    return dst;
  }

  // Open (erode -> dilate), then Close (dilate -> erode)
  let a = separableFilter(alpha, true, 2);
  a = separableFilter(a, false, 2);
  a = separableFilter(a, false, 2);
  a = separableFilter(a, true, 2);

  // 1b. Around the sleeve ends only: remove THIN threads (finger edge, hair-thin leftovers) with a stronger opening.
  // Cuffs are many pixels wide, so they survive; elsewhere the cut is untouched.
  if (keySuit) {
    const rr = Math.max(3, Math.round(0.45 * pxPerCm));
    const opened = separableFilter(separableFilter(a, true, rr), false, rr);
    for (const wr of [p15, p16]) {
      if (!wr) continue;
      const x0 = Math.max(0, Math.round(wr.x - 8 * pxPerCm)), x1 = Math.min(W - 1, Math.round(wr.x + 8 * pxPerCm));
      const y0 = Math.max(0, Math.round(wr.y - 2 * pxPerCm)), y1 = Math.min(H - 1, Math.round(wr.y + 12 * pxPerCm));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) a[y * W + x] = Math.min(a[y * W + x], opened[y * W + x]);
    }
  }

  // 2. Connected-component check: keep only components that overlap the torso bounding box
  // (landmarks 11, 12, 23, 24) or are larger than 0.5% of the garment area
  let totalArea = 0;
  for (let i = 0; i < W * H; i++) {
    if (a[i] > 0) totalArea++;
  }
  const minAreaThreshold = Math.round(totalArea * 0.005);
  const tinyAreaThreshold = Math.round(totalArea * 0.012);   // smaller than this is debris (e.g. a fingertip at the hip), anywhere

  const tMinX = Math.min(
    p11 ? p11.x : W * 0.2,
    p12 ? p12.x : W * 0.8,
    p23 ? p23.x : W * 0.3,
    p24 ? p24.x : W * 0.7
  ) - 10;
  const tMaxX = Math.max(
    p11 ? p11.x : W * 0.2,
    p12 ? p12.x : W * 0.8,
    p23 ? p23.x : W * 0.3,
    p24 ? p24.x : W * 0.7
  ) + 10;
  const tMinY = (p11 && p12) ? Math.min(p11.y, p12.y) - 5 : shoulderY - 5;
  const tMaxY = (p23 && p24) ? Math.max(p23.y, p24.y) + 5 : H * 0.75;

  const visited = new Uint8Array(W * H);
  const queue = new Int32Array(W * H);

  for (let y = 0; y < H; y++) {
    const rowOffset = y * W;
    for (let x = 0; x < W; x++) {
      const idx = rowOffset + x;
      if (a[idx] === 0 || visited[idx]) continue;

      let head = 0, tail = 0;
      queue[tail++] = idx;
      visited[idx] = 1;
      let overlapsTorso = false;

      while (head < tail) {
        const curr = queue[head++];
        const cx = curr % W;
        const cy = Math.floor(curr / W);

        if (!overlapsTorso && cx >= tMinX && cx <= tMaxX && cy >= tMinY && cy <= tMaxY) {
          overlapsTorso = true;
        }

        if (cx > 0) {
          const n = curr - 1;
          if (a[n] > 0 && !visited[n]) { visited[n] = 1; queue[tail++] = n; }
        }
        if (cx < W - 1) {
          const n = curr + 1;
          if (a[n] > 0 && !visited[n]) { visited[n] = 1; queue[tail++] = n; }
        }
        if (cy > 0) {
          const n = curr - W;
          if (a[n] > 0 && !visited[n]) { visited[n] = 1; queue[tail++] = n; }
        }
        if (cy < H - 1) {
          const n = curr + W;
          if (a[n] > 0 && !visited[n]) { visited[n] = 1; queue[tail++] = n; }
        }
      }

      if ((!overlapsTorso && tail < minAreaThreshold) || tail < tinyAreaThreshold) {
        for (let i = 0; i < tail; i++) {
          a[queue[i]] = 0;
        }
      }
    }
  }

  // 2a2. Enclosed holes. A transparent area completely surrounded by garment (not connected to the image border) is an
  // artifact (a shiny button read as skin/suit, a highlight...): a real garment has no such holes in the cut.
  // Restore the original pixels there, except pixels that really have the suit colour. Only for the coloured suits.
  if (keySuit) {
    const outside = new Uint8Array(W * H);
    let qh = 0, qt = 0;
    const push = (n) => { if (a[n] === 0 && !outside[n]) { outside[n] = 1; queue[qt++] = n; } };
    for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
    for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
    while (qh < qt) {
      const c = queue[qh++], cx = c % W;
      if (cx > 0) push(c - 1);
      if (cx < W - 1) push(c + 1);
      if (c >= W) push(c - W);
      if (c < W * (H - 1)) push(c + W);
    }
    let area = 0;
    for (let i = 0; i < W * H; i++) if (a[i] > 0) area++;
    // Label enclosed holes. A hole that is mostly studio-background grey is a gap between arm and body (leave it empty);
    // anything else (a shiny button, a highlight misread as skin/suit) is restored.
    const hole = new Int32Array(W * H);   // component id + 1
    let nComp = 0;
    const isBgLike = (i) => {
      const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
      return Math.hypot(r - bgRGB[0], g - bgRGB[1], b - bgRGB[2]) < 32 && Math.max(r, g, b) - Math.min(r, g, b) < 16;
    };
    const comps = [];
    let totalHole = 0;
    for (let i0 = 0; i0 < W * H; i0++) {
      if (a[i0] !== 0 || outside[i0] || hole[i0]) continue;
      nComp++;
      const pix = [i0]; hole[i0] = nComp;
      for (let h = 0; h < pix.length; h++) {
        const c = pix[h], cx = c % W;
        for (const n of [cx > 0 ? c - 1 : -1, cx < W - 1 ? c + 1 : -1, c >= W ? c - W : -1, c < W * (H - 1) ? c + W : -1]) {
          if (n >= 0 && a[n] === 0 && !outside[n] && !hole[n]) { hole[n] = nComp; pix.push(n); }
        }
      }
      comps.push(pix); totalHole += pix.length;
    }
    if (totalHole < area * 0.04) {
      for (const pix of comps) {
        let bg = 0;
        for (const i of pix) if (isBgLike(i)) bg++;
        if (bg / pix.length > 0.6) continue;           // a background gap: stays empty
        for (const i of pix) {
          const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
          const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
          const sat = mx ? (mx - mn) / mx : 0;
          const suitLike = isMagenta ? (g === mn && Math.min(r, b) - g > 12 && sat > 0.22) : (g === mx && g - Math.max(r, b) > 12 && sat > 0.22);
          if (!suitLike) a[i] = 255;
        }
      }
    }

    // Rim clean-up: background grey seen through thin gaps (arm/body at the hem, under the cuffs) is colourless and light;
    // it sits on the OUTER edge of the cut. Remove such pixels within ~5 px of the outside. Cream/ivory parts have chroma
    // >= ~15 and interior parts (buttons, zips) are far from the outside, so both stay. Not for white garments.
    if (!garmentIsWhite) {
      const RIM = 5;
      // "Light" is relative to the garment: on a black T-shirt the grey background seen through the slit between arm and
      // body is only ~85-145 bright, far below the fixed 150 that suits mid-tone garments.
      const gm = medianGarmentColor(data, a, W, H);
      const gLum = 0.299 * gm[0] + 0.587 * gm[1] + 0.114 * gm[2];
      const rimLumMin = Math.max(70, Math.min(150, gLum * 1.5 + 35));

      // Black / charcoal garments are colourless. The shaded edge of a bare arm that touches the body is dark brown (red
      // above blue), too dark for the skin test above, and it hides the thin light slit behind it from the rim clean-up
      // (the slit is then more than RIM px from the outside). Remove that warm dark fringe first, so the slit is reached.
      if (Math.max(gm[0], gm[1], gm[2]) - Math.min(gm[0], gm[1], gm[2]) < 10 && gLum < 70) {
        const FRINGE = 10;
        const toClear = [];
        for (let y = 0; y < H; y++) {
          for (let x = 0; x < W; x++) {
            const k = y * W + x;
            if (a[k] === 0) continue;
            const r = data[k * 4], g = data[k * 4 + 1], b = data[k * 4 + 2];
            if (r - b < 10 || r < g || 0.299 * r + 0.587 * g + 0.114 * b > 110) continue;
            let nearOut = false;
            for (let dy = -FRINGE; dy <= FRINGE && !nearOut; dy++) {
              const yy = y + dy;
              if (yy < 0 || yy >= H) continue;
              for (let dx = -FRINGE; dx <= FRINGE; dx++) {
                const xx = x + dx;
                if (xx >= 0 && xx < W && outside[yy * W + xx]) { nearOut = true; break; }
              }
            }
            if (nearOut) toClear.push(k);
          }
        }
        for (const k of toClear) { a[k] = 0; outside[k] = 1; }
      }
      for (let y = RIM; y < H - RIM; y++) {
        for (let x = RIM; x < W - RIM; x++) {
          const k = y * W + x;
          if (a[k] === 0) continue;
          const r = data[k * 4], g = data[k * 4 + 1], b = data[k * 4 + 2];
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          if (lum < rimLumMin || Math.max(r, g, b) - Math.min(r, g, b) >= 14) continue;
          let nearOut = false;
          for (let dy = -RIM; dy <= RIM && !nearOut; dy++) for (let dx = -RIM; dx <= RIM; dx++) { if (outside[(y + dy) * W + x + dx]) { nearOut = true; break; } }
          if (nearOut) a[k] = 0;
        }
      }
    }
  }

  // 2b. Automatic: close THIN slits inside the garment (a removed dark seam / sliver of skin between
  // sleeve and body). The neckline / front opening in the centre band is left alone.
  closeThinSlits(a, data, W, H, Math.max(3, Math.round(1.3 * pxPerCm)),
    { x: (p11 && p12) ? (p11.x + p12.x) / 2 : W / 2, halfWidth: 6 * pxPerCm });

  // 2c. Automatic: peel the light background "teeth" off the outer edge (not for white garments).
  if (!garmentIsWhite) defringeEdges(a, data, W, H, medianGarmentColor(data, a, W, H));

  // 2d. Automatic: off-colour rim (green-grey line under a hem, brown bit on a collar) and the mask's staircase teeth.
  if (!garmentIsWhite) peelOffColourRim(a, data, W, H, medianGarmentColor(data, a, W, H));
  smoothOutline(a, W, H);

  // 3. Defringe: along alpha boundary, if pixel was adjacent to a removed near-white pixel, desaturate/darken slightly
  for (let y = 1; y < H - 1; y++) {
    const rowOffset = y * W;
    for (let x = 1; x < W - 1; x++) {
      const idx = rowOffset + x;
      if (a[idx] > 0) {
        let nearRemovedWhite = false;
        const neighbors = [idx - 1, idx + 1, idx - W, idx + W];
        for (let i = 0; i < 4; i++) {
          const n = neighbors[i];
          if (a[n] === 0) {
            const npIdx = n * 4;
            if (data[npIdx] > 190 && data[npIdx + 1] > 190 && data[npIdx + 2] > 190) {
              nearRemovedWhite = true;
              break;
            }
          }
        }
        if (nearRemovedWhite) {
          const pIdx = idx * 4;
          const r = data[pIdx], g = data[pIdx + 1], b = data[pIdx + 2];
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          data[pIdx] = Math.round(r * 0.85 + lum * 0.05);
          data[pIdx + 1] = Math.round(g * 0.85 + lum * 0.05);
          data[pIdx + 2] = Math.round(b * 0.85 + lum * 0.05);
        }
      }
    }
  }

  // 4. Soft edge: 1px feather (simple 3x3 box blur on alpha only along the boundary)
  const feathered = new Uint8Array(a);
  const colourSrc = new Uint8ClampedArray(data);   // untouched copy: edge pixels are recoloured from their solid neighbours
  for (let y = 1; y < H - 1; y++) {
    const rowOffset = y * W;
    for (let x = 1; x < W - 1; x++) {
      const idx = rowOffset + x;
      let has0 = false, hasPos = false;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nA = a[(y + dy) * W + (x + dx)];
          if (nA === 0) has0 = true;
          if (nA > 0) hasPos = true;
        }
      }
      if (has0 && hasPos) {
        let sum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            sum += a[(y + dy) * W + (x + dx)];
          }
        }
        feathered[idx] = Math.round(sum / 9);
        // The feathered pixel keeps the colour of whatever the photo had there: studio grey, or the mannequin's green leggings
        // under a hem. Give it the average colour of the solid garment pixels next to it, so the soft edge has no coloured line.
        let sr = 0, sg = 0, sb = 0, sn = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const q = (y + dy) * W + (x + dx);
          if (a[q] >= 200) { sr += colourSrc[q * 4]; sg += colourSrc[q * 4 + 1]; sb += colourSrc[q * 4 + 2]; sn++; }
        }
        if (sn > 0) { data[idx * 4] = Math.round(sr / sn); data[idx * 4 + 1] = Math.round(sg / sn); data[idx * 4 + 2] = Math.round(sb / sn); }
        else if (a[idx] === 0) feathered[idx] = 0;   // a faint pixel with no solid garment next to it is only background colour
      }
    }
  }

  // Write alpha back to imgData
  for (let i = 0; i < W * H; i++) {
    data[i * 4 + 3] = feathered[i];
  }
  ctx.putImageData(imgData, 0, 0);

  try { sm?.close?.(); } catch (_) {}

  return canvas;
}

/**
 * Automatically detects the garment's fitting anchors (collar, shoulders, armpits, hem, cuffs)
 * from the cut-out garment silhouette + MediaPipe refPose landmarks.
 */
function autoDetectAnchorsFromCut(cutCanvas, rp, sleeveType = 'long') {
  if (!cutCanvas || !rp || !rp.l11 || !rp.l12) return {};
  const W = cutCanvas.width;
  const H = cutCanvas.height;
  const ctx = cutCanvas.getContext('2d');
  const data = ctx.getImageData(0, 0, W, H).data;

  const isGarment = (x, y) => {
    const xi = Math.round(x);
    const yi = Math.round(y);
    if (xi < 0 || xi >= W || yi < 0 || yi >= H) return false;
    return data[(yi * W + xi) * 4 + 3] > 40;
  };

  const l11 = rp.l11; // wearer's left (viewer's right)
  const l12 = rp.l12; // wearer's right (viewer's left)
  const l13 = rp.l13;
  const l14 = rp.l14;
  const l15 = rp.l15;
  const l16 = rp.l16;
  const l23 = rp.l23;
  const l24 = rp.l24;

  const MrefX = (l11.x + l12.x) / 2;
  const MrefY = (l11.y + l12.y) / 2;
  const shoulderSpan = Math.hypot(l11.x - l12.x, l11.y - l12.y) || W * 0.25;
  const torsoH = (l23 && l24) ? Math.hypot((l23.x + l24.x) / 2 - MrefX, (l23.y + l24.y) / 2 - MrefY) : shoulderSpan * 1.3;

  const out = {};

  // 1. CollarL & CollarR: find top inner collar edges around MrefX
  const collarTopY = Math.max(0, Math.round(MrefY - 0.22 * torsoH));
  const collarBotY = Math.min(H - 1, Math.round(MrefY + 0.05 * torsoH));
  const collarHalfSearch = Math.round(shoulderSpan * 0.42);
  let collarL = null;
  let collarR = null;
  for (let x = Math.round(MrefX); x >= Math.max(0, Math.round(MrefX - collarHalfSearch)); x--) {
    for (let y = collarTopY; y <= collarBotY; y++) {
      if (isGarment(x, y)) {
        if (!collarL || y < collarL[1]) collarL = [x, y];
        break;
      }
    }
  }
  for (let x = Math.round(MrefX); x <= Math.min(W - 1, Math.round(MrefX + collarHalfSearch)); x++) {
    for (let y = collarTopY; y <= collarBotY; y++) {
      if (isGarment(x, y)) {
        if (!collarR || y < collarR[1]) collarR = [x, y];
        break;
      }
    }
  }
  if (collarL) out.collarL = collarL;
  if (collarR) out.collarR = collarR;

  // 2. ShoulderL (viewer's left, near l12) & ShoulderR (viewer's right, near l11)
  const findOuterShoulder = (pt, dirX) => {
    const sy = Math.round(pt.y);
    let bestX = Math.round(pt.x);
    const maxStep = Math.round(shoulderSpan * 0.45);
    for (let step = 0; step <= maxStep; step++) {
      const x = Math.round(pt.x + dirX * step);
      if (isGarment(x, sy)) bestX = x;
      else if (step > 8) break;
    }
    let topY = sy;
    for (let y = sy; y >= Math.max(0, sy - Math.round(torsoH * 0.2)); y--) {
      if (isGarment(bestX, y)) topY = y;
      else break;
    }
    return [bestX, Math.round((sy + topY) / 2)];
  };
  out.shoulderL = findOuterShoulder(l12, -1);
  out.shoulderR = findOuterShoulder(l11, 1);

  // 3. ArmpitL & ArmpitR: scan outward from MrefX around ~30% down torso to find gap between torso and sleeve
  const armpitScanY = Math.round(MrefY + 0.30 * torsoH);
  const scanArmpit = (startX, endX, dir) => {
    // Look for a transparent gap between torso and sleeve (and verify sleeve resumes after gap)
    let seenTorso = false;
    let lastTorsoX = startX;
    let gapX = null;
    const sh = dir < 0 ? l12 : l11;
    for (let x = Math.round(startX); dir < 0 ? x >= endX : x <= endX; x += dir) {
      if (isGarment(x, armpitScanY)) {
        if (gapX !== null) {
          // Sleeve resumed after gap! Return the inner armpit point (only if inside shoulder span)
          if (Math.abs(gapX - MrefX) <= Math.abs(sh.x - MrefX) * 1.05) {
            return [gapX, armpitScanY];
          }
          break;
        }
        seenTorso = true;
        lastTorsoX = x;
      } else if (seenTorso && gapX === null) {
        gapX = lastTorsoX;
      }
    }
    // No gap (closed underarm): use anatomical fallback at ~15% inward from shoulder
    return [
      Math.round(sh.x + (dir < 0 ? 1 : -1) * 0.15 * Math.abs(MrefX - sh.x)),
      Math.round(sh.y + 0.34 * torsoH)
    ];
  };
  out.armpitL = scanArmpit(MrefX, Math.max(0, Math.round(l12.x - shoulderSpan * 0.3)), -1);
  out.armpitR = scanArmpit(MrefX, Math.min(W - 1, Math.round(l11.x + shoulderSpan * 0.3)), 1);

  // 4. HemL & HemR: scan upward from bottom for lowest torso row
  let hemY = -1;
  const torsoHalf = Math.round(shoulderSpan * 0.55);
  for (let y = H - 1; y > Math.round(MrefY + 0.35 * torsoH); y--) {
    let count = 0;
    for (let x = Math.round(MrefX - torsoHalf); x <= Math.round(MrefX + torsoHalf); x += 4) {
      if (isGarment(x, y)) count++;
    }
    if (count >= 4) {
      hemY = Math.max(0, y - 4);
      break;
    }
  }
  if (hemY > 0) {
    let hemLx = Math.round(MrefX);
    for (let x = Math.round(MrefX); x >= Math.max(0, Math.round(MrefX - shoulderSpan * 1.1)); x--) {
      if (isGarment(x, hemY)) hemLx = x;
      else if (Math.abs(x - MrefX) > shoulderSpan * 0.25) break;
    }
    let hemRx = Math.round(MrefX);
    for (let x = Math.round(MrefX); x <= Math.min(W - 1, Math.round(MrefX + shoulderSpan * 1.1)); x++) {
      if (isGarment(x, hemY)) hemRx = x;
      else if (Math.abs(x - MrefX) > shoulderSpan * 0.25) break;
    }
    out.hemL = [hemLx, hemY];
    out.hemR = [hemRx, hemY];
  }

  // 5. Cuffs (if not sleeveless)
  if (sleeveType !== 'none') {
    const scanCuff = (wrist, elbow, isViewerLeft) => {
      if (!wrist) return null;
      const ex = elbow ? elbow.x : wrist.x;
      const ey = elbow ? elbow.y : wrist.y - 100;
      const dx = wrist.x - ex;
      const dy = wrist.y - ey;
      const len = Math.hypot(dx, dy) || 1;
      // Perpendicular unit vector
      const nx = -dy / len;
      const ny = dx / len;
      const maxSpan = Math.round(shoulderSpan * 0.35);
      let minT = 0, maxT = 0;
      for (let t = -maxSpan; t <= maxSpan; t++) {
        if (isGarment(wrist.x + nx * t, wrist.y + ny * t)) {
          if (t < minT) minT = t;
          if (t > maxT) maxT = t;
        }
      }
      const pA = [Math.round(wrist.x + nx * minT), Math.round(wrist.y + ny * minT)];
      const pB = [Math.round(wrist.x + nx * maxT), Math.round(wrist.y + ny * maxT)];
      // Outer is further from MrefX
      const distA = Math.abs(pA[0] - MrefX);
      const distB = Math.abs(pB[0] - MrefX);
      return distA >= distB ? { outer: pA, inner: pB } : { outer: pB, inner: pA };
    };
    const cuffL = scanCuff(l16, l14, true);
    const cuffR = scanCuff(l15, l13, false);
    if (cuffL) { out.cuffOuterL = cuffL.outer; out.cuffInnerL = cuffL.inner; }
    if (cuffR) { out.cuffOuterR = cuffR.outer; out.cuffInnerR = cuffR.inner; }
  }

  return out;
}

/**
 * UI Event handler for cutting garment directly out of worn reference image
 */
async function handleCutGarmentFromWorn() {
  if (!state.refImage) {
    const statusMsg = document.getElementById('cut-status-msg');
    if (statusMsg) {
      statusMsg.className = 'error-banner';
      statusMsg.textContent = '❌ Please select a worn reference image first.';
      statusMsg.style.display = 'block';
    }
    return;
  }

  const statusMsg = document.getElementById('cut-status-msg');
  if (statusMsg) {
    statusMsg.className = 'notice-banner';
    statusMsg.textContent = '✂️ Cutting garment from worn image...';
    statusMsg.style.display = 'block';
  }

  const cutBtn = document.getElementById('cut-garment-btn');
  if (cutBtn) cutBtn.disabled = true;

  try {
    const mannequinLegs = document.getElementById('cut-legs-select')?.value || 'black';
    const garmentIsWhite = Boolean(document.getElementById('cut-garment-white')?.checked);
    const neckline = document.getElementById('cut-neckline-select')?.value || 'closed';

    const cutCanvas = await cutGarmentFromWornImage(state.refImage, {
      mannequinLegs,
      garmentIsWhite,
      neckline,
      sleeveType: document.getElementById('garment-sleeve-type')?.value || 'long',
      lengthStyle: document.getElementById('garment-length-style')?.value || 'regular'
    });

    // Convert cutCanvas to PNG blob
    const blob = await new Promise(resolve => cutCanvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Failed to create PNG blob from cut canvas');

    state.activeBlob = blob;
    state.cutFromWorn = true;
    state.mannequinLegs = mannequinLegs;
    state.garmentIsWhite = garmentIsWhite;
    state.neckline = neckline;

    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = objectUrl;
    });

    state.rawImage = img;
    state.activeImage = img;

    // Display in Card 1 preview
    const previewImg = document.getElementById('upload-preview-img');
    const placeholder = document.getElementById('upload-placeholder-text');
    if (previewImg) {
      previewImg.src = objectUrl;
      previewImg.style.display = 'block';
    }
    if (placeholder) placeholder.style.display = 'none';

    // Populate cleaned-canvas so Magic Eraser and Tolerance work on it
    const cleanedCanvas = document.getElementById('cleaned-canvas');
    if (cleanedCanvas) {
      cleanedCanvas.width = cutCanvas.width;
      cleanedCanvas.height = cutCanvas.height;
      const cctx = cleanedCanvas.getContext('2d');
      cctx.clearRect(0, 0, cleanedCanvas.width, cleanedCanvas.height);
      cctx.drawImage(cutCanvas, 0, 0);
      state.cleanedCanvas = cleanedCanvas;
      state.eraserHistory = [];
      const undoEraserBtn = document.getElementById('undo-eraser-btn');
      if (undoEraserBtn) undoEraserBtn.disabled = true;
    }

    const compOrig = document.getElementById('compare-original-img');
    if (compOrig && state.refImage) compOrig.src = state.refImage.src;

    const bgSection = document.getElementById('bg-remove-section');
    if (bgSection) bgSection.style.display = 'flex';
    const compContainer = document.getElementById('clean-compare-container');
    if (compContainer) compContainer.style.display = 'flex';

    // Auto-hook coordinates: ghost frame == reference frame!
    const basePose = state.refPoseRaw || state.refPose;
    if (basePose) {
      state.refPoseGhost = { ...basePose };
    }
    state.ghostToRef = { scale: 1.0, dx: 0, dy: 0 };

    // Auto-detect collar front point (V point) on worn reference
    if (state.refPose && (state.refLandmarks || state.refPoseRaw)) {
      const neckRaw = state.refLandmarks
        ? detectCollarFrontPoint(state.refImage, state.refLandmarks)
        : null;
      if (neckRaw) {
        state.neckFrontRaw = neckRaw;
        state.neckFront = { ...neckRaw };
      }
    }

    // Auto-populate Card 3 fitting anchors from cut silhouette + refPose so every cut garment
    // has accurate armpit, shoulder, collar, cuff, and hem landmarks without manual clicking.
    if (basePose) {
      const currentSleeveType = document.getElementById('garment-sleeve-type')?.value || 'long';
      const rawAnchors = autoDetectAnchorsFromCut(cutCanvas, basePose, currentSleeveType);
      // Check every detected anchor against the mannequin's joints and repair the implausible/missing ones, so
      // nobody has to fix points by hand (js/core/anchorCheck.js).
      const anchorCheck = checkAnchors(rawAnchors, basePose, currentSleeveType);
      state.anchorCheckNote = anchorCheck.repaired.length
        ? ` Anchors auto-corrected: ${anchorCheck.repaired.join('; ')}.`
        : ' Anchors checked: all plausible.';
      if (anchorCheck.repaired.length) console.warn('[anchors] auto-corrected:', anchorCheck.repaired);
      const detectedAnchors = anchorCheck.anchors;
      if (detectedAnchors && Object.keys(detectedAnchors).length >= 6) {
        state.anchors = detectedAnchors;
        state.currentPointIndex = getExpectedAnchorKeys().length;
        updateAnchorPrompt();
      }
    }

    // Hide Align panel, show auto-align badge
    const alignPanel = document.getElementById('ghost-align-panel');
    if (alignPanel) alignPanel.style.display = 'none';
    const autoAlignBadge = document.getElementById('auto-align-badge');
    if (autoAlignBadge) autoAlignBadge.style.display = 'flex';

    initAnchorCanvasImage();

    if (statusMsg) {
      statusMsg.className = 'success-banner';
      statusMsg.textContent = '✓ Garment cut successfully from worn reference image. Aligned automatically!' + (state.anchorCheckNote || '');
      statusMsg.style.display = 'block';
    }
  } catch (err) {
    console.error('Error cutting garment:', err);
    if (statusMsg) {
      statusMsg.className = 'error-banner';
      statusMsg.textContent = `❌ Cut error: ${err.message}`;
      statusMsg.style.display = 'block';
    }
  } finally {
    if (cutBtn) cutBtn.disabled = false;
  }
}

// --- Phase 4C: Ghost PNG to Reference Alignment ---

/**
 * Computes the non-transparent alpha bounding box of an image or canvas.
 */
function computeAlphaBoundingBox(source) {
  if (!source) return null;
  const w = source.naturalWidth || source.width;
  const h = source.naturalHeight || source.height;
  if (!w || !h) return null;

  let canvas, ctx;
  if (source instanceof HTMLCanvasElement) {
    canvas = source;
    ctx = canvas.getContext('2d');
  } else {
    canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    ctx = canvas.getContext('2d');
    ctx.drawImage(source, 0, 0);
  }
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      if (data[idx + 3] > 15) { // alpha > 15 (~6%)
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    return { minX: 0, minY: 0, maxX: w - 1, maxY: h - 1, width: w, height: h };
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX + 1,
    height: maxY - minY + 1
  };
}

/**
 * Computes initial auto-guess for ghostToRef:
 * - Scale: ghost alpha bbox width matches mannequin wrist distance (l15, l16) + 15%
 * - Offset: ghost top aligns 8% of torso height above reference shoulder midpoint, centered horizontally
 */
function computeAutoGhostToRef() {
  const ghostImg = state.activeImage || state.rawImage;
  const refPose = state.refPoseRaw || state.refPose;
  if (!ghostImg || !refPose || !refPose.l11 || !refPose.l12) {
    return { scale: 1.0, dx: 0, dy: 0 };
  }

  const bbox = computeAlphaBoundingBox(ghostImg) || {
    minX: 0, minY: 0, maxX: (ghostImg.naturalWidth || ghostImg.width) - 1, maxY: (ghostImg.naturalHeight || ghostImg.height) - 1,
    width: ghostImg.naturalWidth || ghostImg.width, height: ghostImg.naturalHeight || ghostImg.height
  };
  state.ghostBbox = bbox;

  const ghostW = bbox.width;
  const ghostMinY = bbox.minY;
  const ghostCenterX = (bbox.minX + bbox.maxX) / 2;

  // 1. Mannequin wrist distance
  let wristDist = 0;
  if (refPose.l15 && refPose.l16) {
    wristDist = Math.hypot(refPose.l15.x - refPose.l16.x, refPose.l15.y - refPose.l16.y);
  }
  const shoulderSpan = Math.hypot(refPose.l11.x - refPose.l12.x, refPose.l11.y - refPose.l12.y);
  if (!wristDist || wristDist < shoulderSpan) {
    wristDist = shoulderSpan * 2.1;
  }

  // Target ghost width = wrist distance + 15%
  const targetGhostWidth = wristDist * 1.15;
  let scale = targetGhostWidth / (ghostW || 1);
  scale = Math.max(0.3, Math.min(2.0, scale));
  scale = Math.round(scale / 0.005) * 0.005;

  // 2. Reference shoulder midpoint and torso height
  const midShoulder = {
    x: (refPose.l11.x + refPose.l12.x) / 2,
    y: (refPose.l11.y + refPose.l12.y) / 2
  };
  let torsoHeight = 0;
  if (refPose.l23 && refPose.l24) {
    const midHip = {
      x: (refPose.l23.x + refPose.l24.x) / 2,
      y: (refPose.l23.y + refPose.l24.y) / 2
    };
    torsoHeight = Math.hypot(midHip.x - midShoulder.x, midHip.y - midShoulder.y);
  }
  if (!torsoHeight || torsoHeight < 50) {
    torsoHeight = shoulderSpan * 1.35;
  }

  // Ghost top aligns 8% of torso height above reference shoulder midpoint
  // refY_top = midShoulder.y - 0.08 * torsoHeight
  // refY_top = ghostMinY * scale + dy  ==>  dy = refY_top - ghostMinY * scale
  const targetTopY = midShoulder.y - 0.08 * torsoHeight;
  const dy = Math.round(targetTopY - ghostMinY * scale);

  // Ghost horizontal center aligned with midShoulder.x
  // midShoulder.x = ghostCenterX * scale + dx  ==>  dx = midShoulder.x - ghostCenterX * scale
  const dx = Math.round(midShoulder.x - ghostCenterX * scale);

  return { scale: +scale.toFixed(3), dx, dy };
}

/**
 * Gets mouse or touch coordinates relative to canvas internal pixel dimensions
 */
function getCanvasMouseCoords(e, canvas) {
  const rect = canvas.getBoundingClientRect();
  const clientX = e.touches ? e.touches[0].clientX : e.clientX;
  const clientY = e.touches ? e.touches[0].clientY : e.clientY;
  const scaleX = canvas.width / (rect.width || 1);
  const scaleY = canvas.height / (rect.height || 1);
  return {
    x: (clientX - rect.left) * scaleX,
    y: (clientY - rect.top) * scaleY
  };
}

/**
 * Update UI labels and sliders in the alignment panel
 */
function updateAlignUI() {
  const scaleSlider = document.getElementById('align-scale-slider');
  const scaleVal = document.getElementById('align-scale-val');
  const opacitySlider = document.getElementById('align-opacity-slider');
  const opacityVal = document.getElementById('align-opacity-val');
  const offsetVal = document.getElementById('align-offset-val');

  if (scaleSlider) scaleSlider.value = state.ghostToRef.scale;
  if (scaleVal) scaleVal.textContent = `${Number(state.ghostToRef.scale).toFixed(3)}×`;
  if (opacitySlider) opacitySlider.value = state.alignOpacity;
  if (opacityVal) opacityVal.textContent = `${Math.round(state.alignOpacity * 100)}%`;
  if (offsetVal) offsetVal.textContent = `dx: ${Math.round(state.ghostToRef.dx)}, dy: ${Math.round(state.ghostToRef.dy)}`;
}

/**
 * Redraws the ghost-to-reference alignment preview canvas
 */
function drawAlignCanvas() {
  const canvas = document.getElementById('align-canvas');
  if (!canvas || !state.refImage) return;

  canvas.width = state.refImage.naturalWidth || state.refImage.width;
  canvas.height = state.refImage.naturalHeight || state.refImage.height;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // 1. Draw mannequin reference image
  ctx.drawImage(state.refImage, 0, 0, canvas.width, canvas.height);

  // 2. Draw ghost garment with alignment transform
  const ghostImg = state.activeImage || state.rawImage;
  if (ghostImg) {
    ctx.save();
    ctx.globalAlpha = Math.max(0.1, Math.min(1.0, state.alignOpacity ?? 0.5));
    ctx.translate(state.ghostToRef.dx, state.ghostToRef.dy);
    ctx.scale(state.ghostToRef.scale, state.ghostToRef.scale);
    ctx.drawImage(ghostImg, 0, 0);
    ctx.restore();
  }

  // 3. Draw subtle alignment guidelines
  const pose = state.refPoseRaw || state.refPose;
  if (pose && pose.l11 && pose.l12) {
    ctx.save();
    ctx.strokeStyle = 'rgba(0, 229, 255, 0.5)';
    ctx.lineWidth = Math.max(2, Math.round(canvas.width / 400));
    ctx.setLineDash([6, 6]);

    // Shoulder line
    ctx.beginPath();
    ctx.moveTo(pose.l12.x, pose.l12.y);
    ctx.lineTo(pose.l11.x, pose.l11.y);
    ctx.stroke();

    // Shoulder midpoint
    const midX = (pose.l11.x + pose.l12.x) / 2;
    const midY = (pose.l11.y + pose.l12.y) / 2;
    ctx.fillStyle = '#00e5ff';
    ctx.beginPath();
    ctx.arc(midX, midY, Math.max(4, Math.round(canvas.width / 200)), 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  // Phase 6: Show Collar V point (neckFront) as a dot on align preview
  const ptV = state.neckFrontRaw;
  if (ptV) {
    ctx.save();
    ctx.fillStyle = '#ff5a36'; // tailor's chalk coral
    ctx.beginPath();
    ctx.arc(ptV.x, ptV.y, Math.max(5, Math.round(canvas.width / 160)), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = 'rgba(0, 0, 0, 0.75)';
    const label = 'Collar V point';
    ctx.font = `bold ${Math.max(10, Math.round(canvas.width / 80))}px sans-serif`;
    const tw = ctx.measureText(label).width;
    ctx.fillRect(ptV.x + 8, ptV.y - 8, tw + 8, 16);
    ctx.fillStyle = '#ff5a36';
    ctx.fillText(label, ptV.x + 12, ptV.y + 4);
    ctx.restore();
  }
}

function handleAlignMouseDown(e) {
  state.isDraggingGhost = true;
  const canvas = document.getElementById('align-canvas');
  if (canvas) canvas.focus();
  const coords = getCanvasMouseCoords(e, canvas);
  state.dragStartMouse = coords;
  state.dragStartOffset = { dx: state.ghostToRef.dx, dy: state.ghostToRef.dy };
  const wrap = document.getElementById('align-canvas-wrap');
  if (wrap) wrap.style.cursor = 'grabbing';
}

function handleAlignMouseMove(e) {
  if (!state.isDraggingGhost) return;
  const canvas = document.getElementById('align-canvas');
  if (!canvas) return;
  const coords = getCanvasMouseCoords(e, canvas);
  const deltaX = coords.x - state.dragStartMouse.x;
  const deltaY = coords.y - state.dragStartMouse.y;
  state.ghostToRef.dx = Math.round(state.dragStartOffset.dx + deltaX);
  state.ghostToRef.dy = Math.round(state.dragStartOffset.dy + deltaY);
  updateAlignUI();
  drawAlignCanvas();
}

function handleAlignMouseUp() {
  if (state.isDraggingGhost) {
    state.isDraggingGhost = false;
    const wrap = document.getElementById('align-canvas-wrap');
    if (wrap) wrap.style.cursor = 'grab';
  }
}

/**
 * Setup event listeners for ghost alignment controls (sliders, canvas drag, keyboard arrows)
 */
function setupGhostAlignListeners() {
  const scaleSlider = document.getElementById('align-scale-slider');
  const opacitySlider = document.getElementById('align-opacity-slider');
  const resetBtn = document.getElementById('reset-align-btn');
  const canvas = document.getElementById('align-canvas');

  if (scaleSlider) {
    scaleSlider.addEventListener('input', (e) => {
      state.ghostToRef.scale = parseFloat(e.target.value) || 1.0;
      updateAlignUI();
      drawAlignCanvas();
    });
  }

  if (opacitySlider) {
    opacitySlider.addEventListener('input', (e) => {
      state.alignOpacity = parseFloat(e.target.value) || 0.5;
      updateAlignUI();
      drawAlignCanvas();
    });
  }

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      state.ghostBbox = null;
      state.ghostToRef = computeAutoGhostToRef();
      updateAlignUI();
      drawAlignCanvas();
    });
  }

  if (canvas) {
    canvas.addEventListener('mousedown', handleAlignMouseDown);
    canvas.addEventListener('touchstart', (e) => {
      e.preventDefault();
      handleAlignMouseDown(e);
    }, { passive: false });

    canvas.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      if (e.key === 'ArrowLeft') state.ghostToRef.dx -= step;
      if (e.key === 'ArrowRight') state.ghostToRef.dx += step;
      if (e.key === 'ArrowUp') state.ghostToRef.dy -= step;
      if (e.key === 'ArrowDown') state.ghostToRef.dy += step;
      updateAlignUI();
      drawAlignCanvas();
    });
  }

  window.addEventListener('mousemove', handleAlignMouseMove);
  window.addEventListener('touchmove', (e) => {
    if (state.isDraggingGhost) {
      e.preventDefault();
      handleAlignMouseMove(e);
    }
  }, { passive: false });
  window.addEventListener('mouseup', handleAlignMouseUp);
  window.addEventListener('touchend', handleAlignMouseUp);
}

// --- Card 3: Anchors Interactive Canvas ---
function setupAnchorCanvas() {
  const canvas = document.getElementById('anchor-canvas');
  const undoBtn = document.getElementById('undo-anchor-btn');
  const resetBtn = document.getElementById('reset-anchors-btn');

  canvas.addEventListener('mousedown', handleCanvasMouseDown);
  canvas.addEventListener('mousemove', handleCanvasMouseMove);
  window.addEventListener('mouseup', handleCanvasMouseUp);

  undoBtn.addEventListener('click', handleUndoAnchor);
  resetBtn.addEventListener('click', handleResetAnchors);
}

function initAnchorCanvasImage() {
  if (!state.activeImage) return;
  const canvas = document.getElementById('anchor-canvas');
  const wrap = document.getElementById('anchor-canvas-wrap');

  // Fit canvas width nicely to wrap container (max ~640px)
  const maxW = Math.min(wrap.clientWidth || 640, 700);
  const scale = maxW / state.activeImage.naturalWidth;
  state.canvasScale = scale;

  canvas.width = Math.round(state.activeImage.naturalWidth * scale);
  canvas.height = Math.round(state.activeImage.naturalHeight * scale);

  drawAnchorsOnCanvas();
}

/**
 * Draw image, grid, and placed anchor markers on the canvas
 */
function drawAnchorsOnCanvas() {
  const canvas = document.getElementById('anchor-canvas');
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (state.activeImage) {
    ctx.drawImage(state.activeImage, 0, 0, canvas.width, canvas.height);
  }

  // Draw placed markers
  const expectedKeys = getExpectedAnchorKeys();
  const radius = 6;

  for (const key of expectedKeys) {
    const pt = state.anchors[key];
    if (!pt) continue;

    const cx = pt[0] * state.canvasScale;
    const cy = pt[1] * state.canvasScale;

    // Outer circle
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = '#2563EB';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();

    // Text Label
    ctx.font = '11px monospace';
    ctx.fillStyle = '#0F172A';
    const textW = ctx.measureText(key).width;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.fillRect(cx + 8, cy - 8, textW + 4, 14);
    ctx.fillStyle = '#0F172A';
    ctx.fillText(key, cx + 10, cy + 3);
  }

  validateAndDisplayAnchors();
}

function handleCanvasMouseDown(e) {
  if (!state.activeImage) return;

  const canvas = document.getElementById('anchor-canvas');
  const rect = canvas.getBoundingClientRect();
  const clickX = e.clientX - rect.left;
  const clickY = e.clientY - rect.top;

  const imgX = Math.round(clickX / state.canvasScale);
  const imgY = Math.round(clickY / state.canvasScale);

  // Check if clicking near an existing marker to start dragging
  const expectedKeys = getExpectedAnchorKeys();
  const hitRadiusPx = 10 / state.canvasScale;

  for (const key of expectedKeys) {
    const pt = state.anchors[key];
    if (!pt) continue;
    const dist = Math.hypot(pt[0] - imgX, pt[1] - imgY);
    if (dist <= hitRadiusPx) {
      state.draggingPoint = key;
      return;
    }
  }

  // Otherwise, place next expected point in sequence
  for (const key of expectedKeys) {
    if (!state.anchors[key]) {
      state.anchors[key] = [imgX, imgY];
      updateAnchorPrompt();
      drawAnchorsOnCanvas();
      return;
    }
  }
}

function handleCanvasMouseMove(e) {
  if (!state.draggingPoint || !state.activeImage) return;

  const canvas = document.getElementById('anchor-canvas');
  const rect = canvas.getBoundingClientRect();
  const currentX = e.clientX - rect.left;
  const currentY = e.clientY - rect.top;

  const imgX = Math.max(0, Math.min(state.activeImage.naturalWidth, Math.round(currentX / state.canvasScale)));
  const imgY = Math.max(0, Math.min(state.activeImage.naturalHeight, Math.round(currentY / state.canvasScale)));

  state.anchors[state.draggingPoint] = [imgX, imgY];
  drawAnchorsOnCanvas();
}

function handleCanvasMouseUp() {
  if (state.draggingPoint) {
    state.draggingPoint = null;
    drawAnchorsOnCanvas();
  }
}

function handleUndoAnchor() {
  const expectedKeys = getExpectedAnchorKeys();
  for (let i = expectedKeys.length - 1; i >= 0; i--) {
    const key = expectedKeys[i];
    if (state.anchors[key]) {
      delete state.anchors[key];
      break;
    }
  }
  updateAnchorPrompt();
  drawAnchorsOnCanvas();
}

function handleResetAnchors() {
  state.anchors = {};
  updateAnchorPrompt();
  drawAnchorsOnCanvas();
}

function updateAnchorPrompt() {
  const expectedKeys = getExpectedAnchorKeys();
  const nextKey = expectedKeys.find(k => !state.anchors[k]);
  const badge = document.getElementById('current-point-badge');
  const inst = document.getElementById('point-instruction');

  if (nextKey) {
    badge.textContent = nextKey;
    badge.style.display = 'inline-block';
    inst.textContent = 'Click on photo to position this point';
  } else {
    badge.textContent = '✓ All Points Set';
    badge.style.background = '#10B981';
    inst.textContent = 'Drag any marker to fine-tune';
  }
}

/**
 * Anchor Validation:
 * left.x < right.x for every pair
 * armpit.y > shoulder.y
 * hem.y > armpit.y
 * collar.y <= shoulder.y
 */
function validateAnchors() {
  const isTemplate = document.getElementById('garment-render-mode')?.checked;
  if (isTemplate) {
    // Phase 4B: Manual anchors are optional for template garments
    return { valid: true };
  }

  const expectedKeys = getExpectedAnchorKeys();
  const missing = expectedKeys.filter(k => !state.anchors[k]);
  if (missing.length > 0) {
    return { valid: false, message: `Missing anchor points: ${missing.join(', ')}` };
  }

  const a = state.anchors;

  // Pairs check: left.x < right.x
  if (a.collarL[0] >= a.collarR[0]) {
    return { valid: false, message: 'Invalid alignment: collarL must be to the left of collarR (collarL.x < collarR.x).' };
  }
  if (a.shoulderL[0] >= a.shoulderR[0]) {
    return { valid: false, message: 'Invalid alignment: shoulderL must be to the left of shoulderR (shoulderL.x < shoulderR.x).' };
  }
  if (a.armpitL[0] >= a.armpitR[0]) {
    return { valid: false, message: 'Invalid alignment: armpitL must be to the left of armpitR (armpitL.x < armpitR.x).' };
  }
  if (a.hemL[0] >= a.hemR[0]) {
    return { valid: false, message: 'Invalid alignment: hemL must be to the left of hemR (hemL.x < hemR.x).' };
  }

  // Vertical relationship checks
  if (a.armpitL[1] <= a.shoulderL[1] || a.armpitR[1] <= a.shoulderR[1]) {
    return { valid: false, message: 'Invalid anatomy: Armpits must be lower than shoulders (armpit.y > shoulder.y).' };
  }
  if (a.hemL[1] <= a.armpitL[1] || a.hemR[1] <= a.armpitR[1]) {
    return { valid: false, message: 'Invalid anatomy: Hem must be lower than armpits (hem.y > armpit.y).' };
  }
  if (a.collarL[1] > a.shoulderL[1] || a.collarR[1] > a.shoulderR[1]) {
    return { valid: false, message: 'Invalid anatomy: Collar top must be at or above shoulders (collar.y <= shoulder.y).' };
  }

  return { valid: true };
}

function validateAndDisplayAnchors() {
  const result = validateAnchors();
  const msgEl = document.getElementById('anchor-validation-msg');
  if (!result.valid) {
    msgEl.textContent = result.message;
    msgEl.style.display = 'flex';
  } else {
    msgEl.style.display = 'none';
  }
  return result.valid;
}


// --- AI auto-fill (categories + size chart + dressing prompt). Logic lives in js/core/garmentAI.js ---
const AI_ENUM_IDS = {
  category: 'garment-category', type: 'garment-type', gender: 'garment-gender', designFit: 'garment-design-fit',
  sleeveType: 'garment-sleeve-type', sleeveStyle: 'garment-sleeve-style', lengthStyle: 'garment-length-style', neckline: 'cut-neckline-select',
};
const aiState = { chart: null, fields: null, runId: 0 };

function aiStatus(msg, kind = 'notice', id = 'ai-status') {
  const el = document.getElementById(id);
  if (!el) return;
  el.className = kind === 'error' ? 'error-banner' : kind === 'success' ? 'success-banner' : 'notice-banner';
  el.textContent = msg;
  el.style.display = msg ? 'block' : 'none';
}

/** Base64 of the picture, shrunk so its longest side is at most maxSide px (a 2000 px photo is 1-2 MB; the AI does not need it). */
async function aiFileToBase64(file, maxSide = 1024) {
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    aiFileToBase64.mime = 'image/jpeg';
    return c.toDataURL('image/jpeg', 0.85).split(',')[1];
  } catch (_) {
    aiFileToBase64.mime = file.type || 'image/png';
    return await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1]);
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }
}

function aiEnums() {
  const out = {};
  for (const [field, id] of Object.entries(AI_ENUM_IDS)) {
    out[field] = [...(document.getElementById(id)?.options || [])].map((o) => o.value);
  }
  return out;
}

function setFormValue(id, value) {
  const el = document.getElementById(id);
  if (!el) return;
  if (el.type === 'checkbox') el.checked = Boolean(value); else el.value = value;
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function aiIsLight(hex) {
  const n = parseInt(hex.slice(1), 16);
  const lum = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return lum > 205;
}

function aiApplyFields(a) {
  const f = a.fields;
  for (const [field, id] of Object.entries(AI_ENUM_IDS)) setFormValue(id, f[field]);
  if (f.name) setFormValue('garment-name', f.name);
  setFormValue('garment-belted', f.belted);
  setFormValue('garment-gathered-hem', f.gatheredHem);
  setFormValue('garment-stretch', f.stretch);
  if (f.colorHex) {
    setFormValue('garment-color', f.colorHex);
    setFormValue('cut-garment-white', aiIsLight(f.colorHex));
  }
  if (!state.detectedSuit) setFormValue('cut-legs-select', document.getElementById('mannequin-suit')?.value || 'green'); // else: measured from the worn photo
  syncMannequinTorso();
  checkTorsoValue();
  // Yellow outline on every field the model was not sure about, so the admin knows where to look.
  for (const [field, id] of Object.entries(AI_ENUM_IDS)) {
    const el = document.getElementById(id);
    if (!el) continue;
    // Gender picks the template chart and the mannequin torso, so it gets a stricter check (and 'unisex' is always doubtful).
    const low = field === 'gender' ? (a.confidence[field] < 0.9 || a.fields.gender === 'unisex') : a.confidence[field] < 0.75;
    el.style.outline = low ? '2px solid #e0a800' : '';
    el.title = low ? `AI is not sure (${Math.round(a.confidence[field] * 100)}%): please check` : '';
  }
}

function aiRenderResult(a, chartInfo) {
  const el = document.getElementById('ai-result');
  if (!el) return;
  const rows = Object.keys(AI_ENUM_IDS).map((field) => {
    const c = Math.round(a.confidence[field] * 100);
    const color = c >= 75 ? '#2e7d32' : '#b26a00';
    return `<span style="display:inline-block;margin:2px 10px 2px 0;">${field}: <strong>${a.fields[field]}</strong> <span style="color:${color}">${c}%</span></span>`;
  }).join('');
  const notes = [...a.warnings, a.notes].filter(Boolean).map((n) => `<div class="muted">• ${n}</div>`).join('');
  el.innerHTML = `<div>${rows}</div>${notes}${chartInfo ? `<div style="margin-top:6px;">${chartInfo}</div>` : ''}`;
  el.style.display = 'block';
}

function aiTemplateSizes() {
  const g = document.getElementById('garment-gender').value;
  const t = document.getElementById('garment-type').value;
  const c = document.getElementById('garment-category').value;
  const { template } = resolveDefaultTemplate(g, t, c);
  if (!template?.sizes) return null;
  return buildChart(template, state.chartModifiers || {}, {
    designFit: document.getElementById('garment-design-fit')?.value || 'regular',
    lengthStyle: document.getElementById('garment-length-style')?.value || 'regular',
    sleeveType: document.getElementById('garment-sleeve-type')?.value || 'long',
    stretch: parseFloat(document.getElementById('garment-stretch')?.value) || 0,
    type: t,
    gatheredHem: Boolean(document.getElementById('garment-gathered-hem')?.checked),
  });
}

function aiSetChart(sizes, order, chartType, note) {
  populateSizeChartTable(sizes, order);
  state.chartDirty = false;
  const typeEl = document.getElementById('garment-chart-type');
  if (typeEl) typeEl.value = chartType;
  const noteEl = document.getElementById('chart-fill-note');
  if (noteEl) { noteEl.textContent = note; noteEl.style.display = 'block'; }
  validateSizeChart();
}

async function aiFillChartFromImage() {
  const tpl = aiTemplateSizes();
  const ext = await readSizeChartImage({ imageBase64: await aiFileToBase64(aiState.chart, 1800), mimeType: 'image/jpeg' });
  const numeric = bodyChestsFromSizeNumbers(ext);
  if (numeric) {
    const fit = document.getElementById('garment-design-fit')?.value || 'regular';
    const r = chartFromBodyChests(numeric, tpl || {}, fit);
    aiSetChart(r.sizes, r.order, 'estimated',
      `The shop gives only clothing size numbers (${r.order.map((l) => `${l} = ${numeric.bodyChests[l] / 2}`).join(', ')}). Body chest = number x 2, garment chest = body chest + ${r.ease} cm (${fit} fit); other columns estimated from the template. Expected error about 3-4 cm: check the numbers.`);
    return `No centimetres in the picture: chart calculated from the size numbers (${r.order.join(', ')}), ${fit} fit (+${r.ease} cm).`;
  }
  const parsed = chartFromExtraction(ext);
  if (!parsed.usable) return `Chart screenshot: ${parsed.warnings.join(' ')} Template estimate used instead.`;
  const done = completeWithTemplate(parsed.sizes, tpl || {}, parsed.order);
  const warns = [...parsed.warnings, ...chartPlausibility(done.sizes, null, parsed.order)];
  const est = Object.values(done.estimated).flat();
  aiSetChart(done.sizes, parsed.order, est.length ? 'estimated' : 'official',
    `Read from the shop chart screenshot (${parsed.kind} table), sizes: ${parsed.order.join(', ')}${est.length ? '; columns missing in the picture were estimated from the template' : ''}. Compare with the picture.`);
  return `Chart read from screenshot: ${parsed.order.join(', ')}.${warns.length ? ' Check: ' + warns.join(' ') : ''}`;
}

/** The standard mannequins have a fixed torso length (shoulder-to-hip): female 46 cm, male 50 cm. */
const STANDARD_TORSO_CM = { female: 46, male: 50, unisex: 50 };
function syncMannequinTorso() {
  const el = document.getElementById('garment-mannequin-torso');
  const gender = document.getElementById('garment-gender')?.value;
  if (el && STANDARD_TORSO_CM[gender]) el.value = STANDARD_TORSO_CM[gender];
}
function checkTorsoValue() {
  const hint = document.getElementById('torso-hint');
  const v = parseFloat(document.getElementById('garment-mannequin-torso')?.value);
  if (!hint) return;
  const odd = !(v >= 42 && v <= 56);
  hint.textContent = odd ? `⚠ ${v || '?'} cm is not a normal torso: the garment will be drawn at the wrong size. Standard: female 46, male 50.` : '(standard mannequin: female 46, male 50 cm; set automatically from Gender)';
  hint.style.color = odd ? '#b00020' : '';
}

/** Runs automatically when the worn reference photo is chosen: fills categories (and the template chart). */
async function aiAnalyzeWorn(file) {
  const run = ++aiState.runId;
  try {
    aiStatus('AI is reading the garment (a few seconds)...');
    const a = await analyzeGarmentPhoto({ imageBase64: await aiFileToBase64(file), mimeType: 'image/jpeg', enums: aiEnums(), worn: true });
    if (run !== aiState.runId) return; // a newer photo was chosen meanwhile
    aiState.fields = a.fields;
    aiApplyFields(a);
    let chartInfo = '';
    if (aiState.chart) {
      chartInfo = await aiFillChartFromImage();
    } else {
      handleFillDefaultChart();
      chartInfo = 'Size chart: template estimate ("Estimated"). In Card 4 you can read a shop chart screenshot or type one real size to improve it.';
    }
    aiRenderResult(a, chartInfo);
    const suitNow = state.detectedSuit || document.getElementById('cut-legs-select')?.value;
    if (suitClashes(suitNow, a.fields.colorHex)) {
      aiStatus(`⚠ The garment colour (${a.fields.colorHex}) is too close to the ${suitNow} mannequin suit: the cut will damage it. Make the Gemini photo again with the ${suitNow === 'green' ? 'MAGENTA' : 'GREEN'} mannequin (Step 1 A).`, 'error');
      return;
    }
    aiStatus('AI filled the categories. Yellow-outlined fields were uncertain: please check them.', 'success');
  } catch (err) {
    console.error('AI analyze failed:', err);
    aiStatus(`AI auto-fill failed: ${String(err.message).replace(/\.$/, "")}. Fill the fields by hand.`, 'error');
  }
}

/** Mannequin picture + prompt for the Gemini app, from the gender / suit-colour selects (Step 1 A). */
function refreshMannequinBox() {
  const gender = document.getElementById('mannequin-gender')?.value || 'female';
  const suit = document.getElementById('mannequin-suit')?.value || 'green';
  const src = `assets/mannequins/${gender}-${suit}.jpg`;
  const img = document.getElementById('ai-mannequin-img');
  if (img) img.src = src;
  const link = document.getElementById('ai-mannequin-link');
  if (link) { link.href = src; link.download = `${gender}-${suit}.jpg`; }
  const t = document.getElementById('ai-prompt-text');
  if (t) t.value = buildDressingPrompt({ suit });
}

/** Counts strongly green / magenta pixels in the lower part of a worn photo (the leggings) to learn which suit it is. */
function detectSuitFromImage(img) {
  const W = 200, H = Math.round(200 * img.naturalHeight / img.naturalWidth);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, W, H);
  const y0 = Math.floor(H * 0.68);
  const d = ctx.getImageData(0, y0, W, H - y0).data;
  const counts = { green: 0, magenta: 0 };
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (!mx || (mx - mn) / mx < 0.25) continue;
    if (g === mx && g - Math.max(r, b) > 15) counts.green++;
    else if (g === mn && Math.min(r, b) - g > 15) counts.magenta++;
  }
  return detectSuitColor(counts);
}

async function aiPickMannequinFromProduct(file) {
  const noteEl = document.getElementById('mannequin-pick-note');
  try {
    if (noteEl) noteEl.textContent = 'AI is looking at the product photo...';
    const a = await analyzeGarmentPhoto({ imageBase64: await aiFileToBase64(file), mimeType: 'image/jpeg', enums: aiEnums(), worn: false });
    const suit = chooseSuitColor(a.fields.colorHex);
    const gender = a.fields.gender === 'male' ? 'male' : 'female';
    document.getElementById('mannequin-gender').value = gender;
    document.getElementById('mannequin-suit').value = suit;
    refreshMannequinBox();
    if (noteEl) noteEl.textContent = `Garment colour ${a.fields.colorHex || '?'} → ${suit} mannequin (${gender}). ${a.fields.gender === 'unisex' ? 'Unisex garment: check the gender.' : ''}`;
  } catch (err) {
    console.error('Mannequin pick failed:', err);
    if (noteEl) noteEl.textContent = `AI could not choose (${err.message}). Set the colour by hand.`;
  }
}


// ---------------------------------------------------------------------------------------------------------------
// Measure from a photo: garment flat on the floor next to an A4 sheet (js/core/photoMeasure.js does the maths)
// ---------------------------------------------------------------------------------------------------------------
const pm = { img: null, srcCanvas: null, corners: null, rect: null, rectCanvas: null, maskCanvas: null, gm: null, pts: null, mode: 'none', drag: null };
const PM_LABELS = { top: 'Neck (length start)', shL: 'Shoulder L', shR: 'Shoulder R', axL: 'Armpit L', axR: 'Armpit R', hemL: 'Hem L', hemR: 'Hem R', cuffL: 'Cuff' };

function pmStatus(msg, kind) {
  const el = document.getElementById('pm-status');
  if (!el) return;
  el.textContent = msg;
  el.style.color = kind === 'error' ? '#b00020' : kind === 'ok' ? '#1b6e3c' : '';
}

function pmMarkers() {
  if (pm.mode === 'corners') return pm.corners.map((p, i) => ({ get: () => pm.corners[i], set: (q) => { pm.corners[i] = q; }, label: ['TL', 'TR', 'BR', 'BL'][i], color: '#ff3b30' }));
  if (pm.mode === 'points') return Object.keys(pm.pts).map((k) => ({ get: () => pm.pts[k], set: (q) => { pm.pts[k] = q; }, label: PM_LABELS[k] || k, color: k === 'cuffL' ? '#ffcc00' : (k === 'axL' || k === 'axR') ? '#ff9f0a' : '#00e0ff', big: k === 'axL' || k === 'axR' }));
  return [];
}

function pmDraw() {
  const cv = document.getElementById('pm-canvas');
  if (!cv || pm.mode === 'none') return;
  const ctx = cv.getContext('2d');
  const base = pm.mode === 'corners' ? pm.srcCanvas : pm.rectCanvas;
  cv.width = base.width; cv.height = base.height;
  cv.style.display = 'block';
  ctx.drawImage(base, 0, 0);
  const r = Math.max(7, cv.width / 110);
  ctx.lineWidth = Math.max(2, cv.width / 500);
  if (pm.mode === 'corners') {
    ctx.strokeStyle = '#ff3b30'; ctx.beginPath();
    pm.corners.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); ctx.stroke();
  } else {
    ctx.drawImage(pm.maskCanvas, 0, 0);
    const pp = pm.rect.paper;
    ctx.strokeStyle = '#4cd964'; ctx.strokeRect(pp.x0, pp.y0, pp.x1 - pp.x0, pp.y1 - pp.y0);
    ctx.strokeStyle = '#ffffff'; ctx.setLineDash([r, r]);
    const line = (a, b) => { if (a && b) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); } };
    const P = pm.pts;
    line(P.shL, P.shR); line(P.axL, P.axR); line(P.hemL, P.hemR); line(P.shL, P.cuffL);
    if (P.top && P.hemL && P.hemR) { // length: from the top straight down to the hem line
      const dx = P.hemR.x - P.hemL.x, dy = P.hemR.y - P.hemL.y, t = ((P.top.x - P.hemL.x) * dx + (P.top.y - P.hemL.y) * dy) / (dx * dx + dy * dy);
      line(P.top, { x: P.hemL.x + t * dx, y: P.hemL.y + t * dy });
    }
    ctx.setLineDash([]);
    // the length of every measuring line in cm, written on the line (flat measures; chest and hem are doubled in the table)
    const cm = (a, b) => Math.round(Math.hypot(a.x - b.x, a.y - b.y) / pm.rect.pxPerMm / 10 * 10) / 10;
    const tag = (a, b, text) => {
      if (!a || !b) return;
      ctx.font = `bold ${Math.round(r * 1.4)}px sans-serif`; ctx.lineWidth = 4; ctx.strokeStyle = '#000'; ctx.fillStyle = '#ffe600';
      const x = (a.x + b.x) / 2 - r * 2, y = (a.y + b.y) / 2 - r * 0.8;
      ctx.strokeText(text, x, y); ctx.fillText(text, x, y);
    };
    tag(P.axL, P.axR, `chest ${cm(P.axL, P.axR)} cm (x2)`); tag(P.shL, P.shR, `shoulder ${cm(P.shL, P.shR)} cm`);
    tag(P.hemL, P.hemR, `hem ${cm(P.hemL, P.hemR)} cm (x2)`); tag(P.shL, P.cuffL, `sleeve ${cm(P.shL, P.cuffL)} cm`);
  }
  ctx.font = `bold ${Math.round(r * 1.5)}px sans-serif`;
  for (const m of pmMarkers()) {
    const p = m.get();
    ctx.fillStyle = m.color; ctx.strokeStyle = '#000'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(p.x, p.y, m.big ? r * 1.3 : r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 3;
    ctx.strokeText(m.label, p.x + r * 1.3, p.y - r * 0.6); ctx.fillText(m.label, p.x + r * 1.3, p.y - r * 0.6);
  }
}

function pmMeasured() {
  if (pm.mode !== 'points' || !pm.pts || !pm.rect) return {};
  return measurementsFromPoints(pm.pts, pm.rect.pxPerMm);
}

function pmShowResults() {
  const m = pmMeasured();
  const tbl = document.getElementById('pm-result');
  if (tbl) tbl.style.display = pm.mode === 'points' ? '' : 'none';
  for (const f of ['chest', 'length', 'shoulder', 'sleeve', 'hem']) {
    const v = document.getElementById(`pm-v-${f}`);
    if (v) v.textContent = m[f] != null ? m[f] : '-';
  }
  const warn = document.getElementById('pm-warn');
  if (warn) {
    const msg = [chestHemWarning(m), shoulderWarning(m), sleeveWarning(m, document.getElementById('garment-sleeve-type')?.value || 'long')].filter(Boolean).join(' ');
    warn.textContent = msg; warn.style.display = msg && pm.mode === 'points' ? '' : 'none';
  }
  const apply = document.getElementById('pm-apply-btn'), cbtn = document.getElementById('pm-corners-btn');
  if (apply) apply.style.display = pm.mode === 'points' ? '' : 'none';
  if (cbtn) cbtn.style.display = pm.mode === 'corners' ? '' : 'none';
}

/** Back to the "drag the 4 corners" step (the sheet or the garment could not be used). */
function pmCornersMode(msg) {
  if (pm.srcCanvas && pm.corners) pm.mode = 'corners';
  pmStatus(msg, 'error');
  pmDraw(); pmShowResults();
}

function pmRun() {
  if (!pm.img || !pm.corners) return;
  const rect = rectify(pm.img, pm.corners);
  if (!rect) { pmCornersMode('The 4 corners do not form a sheet of paper: drag the red points onto the 4 corners of the paper, then press "Use these corners".'); return; }
  const sens = parseFloat(document.getElementById('pm-sens')?.value) || 38;
  const gm = garmentMask(rect, { sensitivity: sens });
  if (!gm) { pmCornersMode('Could not find the garment on the floor. Check that the red points are on the paper corners; use a floor of a clearly different colour, or change the sensitivity.'); return; }
  const sleeve = document.getElementById('garment-sleeve-type')?.value || 'long';
  const hood = (document.getElementById('garment-type')?.value || '') === 'hoodie'; // the hood does not decide whether it fits: not measured
  const pts = suggestPoints(gm, { sleeve, hood });
  if (!pts) { pmCornersMode('The garment outline is too small or broken. Check the corners, change the sensitivity, or take the photo again.'); return; }
  pm.rect = rect; pm.gm = gm; pm.pts = pts; pm.mode = 'points';
  pm.autoPts = Object.fromEntries(Object.entries(pts).map(([k, p]) => [k, { x: p.x, y: p.y }])); // what the program suggested (kept for training data)
  const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  pm.rectCanvas = mk(rect.width, rect.height);
  pm.rectCanvas.getContext('2d').putImageData(new ImageData(rect.data, rect.width, rect.height), 0, 0);
  pm.maskCanvas = mk(rect.width, rect.height);
  const mc = pm.maskCanvas.getContext('2d'), mi = mc.createImageData(rect.width, rect.height);
  for (let i = 0; i < gm.mask.length; i++) if (gm.mask[i]) { mi.data[i * 4] = 0; mi.data[i * 4 + 1] = 200; mi.data[i * 4 + 2] = 255; mi.data[i * 4 + 3] = 55; }
  mc.putImageData(mi, 0, 0);
  pmStatus(`Straightened photo (the green rectangle is the A4 sheet, the blue tint is the garment). Check that every point sits exactly on its place; drag it if not. ${pm.sheetInfo || ''}`, 'ok');
  pmDraw(); pmShowResults();
}

async function pmLoadFile(file) {
  if (!file) return;
  try {
    pmStatus('Looking for the A4 sheet...');
    const bmp = await createImageBitmap(file);
    pmLoadSource(bmp, bmp.width, bmp.height);
  } catch (err) {
    console.error('Photo measure failed:', err);
    pmStatus(`Could not read the photo: ${err.message}`, 'error');
  }
}

/** Takes a picture source (ImageBitmap or <video>), shrinks it to at most 1600 px and runs the measuring. */
function pmLoadSource(src, sw, sh) {
  const k = Math.min(1, 1600 / Math.max(sw, sh));
  const c = document.createElement('canvas'); c.width = Math.round(sw * k); c.height = Math.round(sh * k);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  pmLoadCanvas(c);
}

/** Runs the sheet search and the measuring on a ready canvas. */
function pmLoadCanvas(c) {
  pm.srcCanvas = c; pm.sampleId = null;
  pm.img = c.getContext('2d').getImageData(0, 0, c.width, c.height);
  const det = findA4Corners(pm.img);
  const info = analyzeSheet(det && det.corners, c.width, c.height);
  pm.sheetInfo = info.size != null ? `Sheet: ${Math.round(info.size * 100)}% of the picture, tilt ${(info.keystone * 100).toFixed(1)}%.` : '';
  if (det) { pm.corners = det.corners.map((p) => ({ x: p.x, y: p.y })); pmRun(); return; }
  const w = c.width, h = c.height;
  pm.corners = [{ x: w * 0.6, y: h * 0.2 }, { x: w * 0.85, y: h * 0.2 }, { x: w * 0.85, y: h * 0.7 }, { x: w * 0.6, y: h * 0.7 }];
  pm.mode = 'corners';
  pmStatus('The A4 sheet was not found automatically (white garment or white floor? sheet cut off?). Drag the 4 red points onto the 4 corners of the paper, then press "Use these corners".', 'error');
  pmDraw(); pmShowResults();
}

/** Turns the photo 90 degrees clockwise (a garment lying sideways: the neckline must be at the top) and measures again. */
function pmRotate() {
  const src = pm.srcCanvas;
  if (!src) { pmStatus('Choose a photo first.', 'error'); return; }
  const c = document.createElement('canvas'); c.width = src.height; c.height = src.width;
  const ctx = c.getContext('2d');
  ctx.translate(c.width, 0); ctx.rotate(Math.PI / 2); ctx.drawImage(src, 0, 0);
  pmStatus('Looking for the A4 sheet...');
  pmLoadCanvas(c);
}

// ---- live camera: finds the A4 sheet in every frame and tells the person what to change ----
const pmCam = { stream: null, timer: null, busy: false, steady: makeSteadyCounter(5), small: null };

function pmCamClose() {
  clearInterval(pmCam.timer); pmCam.timer = null;
  pmCam.stream?.getTracks().forEach((t) => t.stop()); pmCam.stream = null;
  const box = document.getElementById('pm-cam'); if (box) box.style.display = 'none';
}

async function pmCamOpen() {
  if (!navigator.mediaDevices?.getUserMedia) {
    pmStatus('The camera only works on a secure page (https:// or localhost) and in a browser that allows it. Open the site over https, or choose a photo instead.', 'error');
    return;
  }
  try {
    pmCamClose();
    pmCam.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 } }, audio: false });
  } catch (err) {
    pmStatus(`Could not open the camera: ${err.message}`, 'error');
    return;
  }
  const v = document.getElementById('pm-cam-video');
  v.srcObject = pmCam.stream;
  try { await v.play(); } catch (_) { /* autoplay is set; ignore */ }
  document.getElementById('pm-cam').style.display = '';
  pmCam.steady.reset();
  pmStatus('Garment and sheet flat on the floor, phone straight above. The picture is taken by itself when everything is right.');
  pmCam.timer = setInterval(pmCamTick, 300);
}

function pmCamTick() {
  const v = document.getElementById('pm-cam-video'), ov = document.getElementById('pm-cam-overlay'), msg = document.getElementById('pm-cam-msg');
  if (pmCam.busy || !v || v.readyState < 2 || !v.videoWidth) return;
  pmCam.busy = true;
  try {
    const k = Math.min(1, 480 / Math.max(v.videoWidth, v.videoHeight));
    const w = Math.round(v.videoWidth * k), h = Math.round(v.videoHeight * k);
    if (!pmCam.small) pmCam.small = document.createElement('canvas');
    const c = pmCam.small; if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const cx = c.getContext('2d', { willReadFrequently: true });
    cx.drawImage(v, 0, 0, w, h);
    const det = findA4Corners(cx.getImageData(0, 0, w, h));
    const res = analyzeSheet(det && det.corners, w, h);
    ov.width = w; ov.height = h;
    const o = ov.getContext('2d');
    o.clearRect(0, 0, w, h);
    if (det) {
      o.lineWidth = 4; o.strokeStyle = res.ok ? '#2ecc71' : '#ff3b30';
      o.beginPath(); det.corners.forEach((p, i) => (i ? o.lineTo(p.x, p.y) : o.moveTo(p.x, p.y))); o.closePath(); o.stroke();
    }
    msg.textContent = res.message + (res.size != null ? `  [sheet ${Math.round(res.size * 100)}%, tilt ${(res.keystone * 100).toFixed(1)}%]` : '');
    msg.style.background = res.ok ? 'rgba(27,110,60,0.9)' : 'rgba(176,0,32,0.85)';
    if (pmCam.steady.push(res.ok)) pmCamShot();
  } catch (err) {
    console.error('Camera frame failed:', err);
  } finally { pmCam.busy = false; }
}

function pmCamShot() {
  const v = document.getElementById('pm-cam-video');
  if (!v || !v.videoWidth) return;
  pmStatus('Looking for the A4 sheet...');
  // the frame is copied first, then the camera is switched off (a stopped stream can give a black frame)
  try { pmLoadSource(v, v.videoWidth, v.videoHeight); } catch (err) { console.error(err); pmStatus(`Could not use the picture: ${err.message}`, 'error'); }
  pmCamClose();
}

function pmApplyToChart() {
  const m = pmMeasured();
  if (!(m.chest > 0 && m.length > 0)) { pmStatus('Chest and length are needed.', 'error'); return; }
  const tpl = aiTemplateSizes();
  const labels = chartLabels();
  const label = document.getElementById('pm-size')?.value;
  if (!tpl || !labels.includes(label)) { pmStatus('Choose the garment type and the size first.', 'error'); return; }
  const step = parseFloat(document.getElementById('pm-step')?.value) || 4;
  const r = chartFromKnownSize({ label, ...m }, tpl, labels, { chestStep: step });
  const warns = chartPlausibility(r.sizes, null, labels);
  aiSetChart(r.sizes, labels, 'estimated', `Size ${label} MEASURED from the photo (${Object.entries(m).map(([k, v]) => `${k} ${v}`).join(', ')}); waist/other columns and the other sizes (+${step} cm per size) are estimated. Expected error about 1-2 cm for the measured size.`);
  pmStatus(`Size ${label} written to the chart; the other sizes follow with +${step} cm.${warns.length ? ' Check: ' + warns.join(' ') : ''}`, warns.length ? '' : 'ok');
  pmCollectSample(m);
}

/** Keeps the straightened photo + suggested and corrected points as training data (local IndexedDB, one record per photo). */
async function pmCollectSample(m) {
  if (!document.getElementById('pm-collect')?.checked || pm.mode !== 'points' || !pm.rectCanvas || !pm.autoPts) return;
  try {
    if (!pm.sampleId) pm.sampleId = `pm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    await saveSample(buildSample({
      id: pm.sampleId, imageDataUrl: pm.rectCanvas.toDataURL('image/jpeg', 0.85), width: pm.rectCanvas.width, height: pm.rectCanvas.height,
      pxPerMm: pm.rect.pxPerMm, autoPts: pm.autoPts, finalPts: pm.pts, measurements: m,
      garmentType: document.getElementById('garment-type')?.value, sleeveType: document.getElementById('garment-sleeve-type')?.value,
      hood: (document.getElementById('garment-type')?.value || '') === 'hoodie',
    }));
    pmUpdateCollectCount();
  } catch (err) { console.warn('Training data not saved:', err); }
}

async function pmUpdateCollectCount() {
  const el = document.getElementById('pm-collect-count');
  if (el) { try { el.textContent = await countSamples(); } catch { el.textContent = '0'; } }
}

async function pmExportSamples() {
  try {
    const json = await exportSamples();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    a.download = `fitcheck-training-${new Date().toISOString().slice(0, 10)}.json`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (err) { pmStatus(`Export failed: ${err.message}`, 'error'); }
}

function initPhotoMeasure() {
  const input = document.getElementById('pm-input'), drop = document.getElementById('pm-drop'), cv = document.getElementById('pm-canvas');
  if (!input || !drop || !cv) return;
  drop.addEventListener('click', () => input.click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => { pmLoadFile(input.files?.[0]); input.value = ''; });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.style.borderColor = '#4a7'; });
  drop.addEventListener('dragleave', () => { drop.style.borderColor = ''; });
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.style.borderColor = ''; const f = [...(e.dataTransfer?.files || [])].find((x) => x.type.startsWith('image/')); if (f) pmLoadFile(f); });
  document.getElementById('pm-cam-open')?.addEventListener('click', pmCamOpen);
  document.getElementById('pm-rotate')?.addEventListener('click', pmRotate);
  document.getElementById('pm-cam-shot')?.addEventListener('click', pmCamShot);
  document.getElementById('pm-cam-close')?.addEventListener('click', pmCamClose);
  document.getElementById('pm-corners-btn')?.addEventListener('click', pmRun);
  document.getElementById('pm-apply-btn')?.addEventListener('click', pmApplyToChart);
  document.getElementById('pm-export-btn')?.addEventListener('click', pmExportSamples);
  pmUpdateCollectCount();
  let sensTimer = null;
  document.getElementById('pm-sens')?.addEventListener('input', () => { clearTimeout(sensTimer); sensTimer = setTimeout(() => { if (pm.corners && pm.mode === 'points') pmRun(); }, 250); });

  const at = (e) => { const b = cv.getBoundingClientRect(); return { x: (e.clientX - b.left) * cv.width / b.width, y: (e.clientY - b.top) * cv.height / b.height }; };
  cv.addEventListener('pointerdown', (e) => {
    const p = at(e), reach = Math.max(7, cv.width / 110) * 2.5;
    let best = null, bd = reach;
    for (const m of pmMarkers()) { const q = m.get(), d = Math.hypot(q.x - p.x, q.y - p.y); if (d < bd) { bd = d; best = m; } }
    if (best) { pm.drag = best; cv.setPointerCapture(e.pointerId); e.preventDefault(); }
  });
  cv.addEventListener('pointermove', (e) => {
    if (!pm.drag) return;
    const p = at(e);
    pm.drag.set({ x: Math.min(cv.width, Math.max(0, p.x)), y: Math.min(cv.height, Math.max(0, p.y)) });
    pmDraw(); pmShowResults();
  });
  const end = () => { pm.drag = null; };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
}

function initAiAutofill() {
  setGeminiProgressHandler((msg) => aiStatus(msg, 'notice'));
  refreshMannequinBox();
  document.getElementById('mannequin-gender')?.addEventListener('change', refreshMannequinBox);
  document.getElementById('mannequin-suit')?.addEventListener('change', refreshMannequinBox);
  const pInput = document.getElementById('product-photo-input');
  document.getElementById('product-photo-btn')?.addEventListener('click', () => pInput.click());
  pInput?.addEventListener('change', () => { if (pInput.files?.[0]) aiPickMannequinFromProduct(pInput.files[0]); });
  document.getElementById('garment-gender')?.addEventListener('change', () => { if (!state.isEditingExisting) { syncMannequinTorso(); checkTorsoValue(); } });
  document.getElementById('garment-mannequin-torso')?.addEventListener('input', checkTorsoValue);
  const input = document.getElementById('ai-chart-input');
  const drop = document.getElementById('ai-chart-drop');
  const readChartFile = async (file) => {
    aiState.chart = file || null;
    document.getElementById('ai-chart-name').textContent = aiState.chart ? (aiState.chart.name || 'pasted image') : '';
    if (!aiState.chart) return;
    try {
      aiStatus('Reading the size chart screenshot...', 'notice', 'ai-chart-status');
      const info = await aiFillChartFromImage();
      aiStatus(info, 'success', 'ai-chart-status');
    } catch (err) {
      console.error('Chart read failed:', err);
      aiStatus(`Could not read the chart: ${err.message}`, 'error', 'ai-chart-status');
    }
  };
  input?.addEventListener('change', () => readChartFile(input.files?.[0]));
  drop?.addEventListener('click', () => input.click());
  drop?.addEventListener('dragover', (e) => { e.preventDefault(); drop.style.borderColor = 'var(--accent)'; });
  drop?.addEventListener('dragleave', () => { drop.style.borderColor = ''; });
  drop?.addEventListener('drop', (e) => { e.preventDefault(); drop.style.borderColor = ''; const f = [...(e.dataTransfer?.files || [])].find((x) => x.type.startsWith('image/')); if (f) readChartFile(f); });
  // Ctrl+V anywhere inside the size-chart card (but not while typing in the text boxes) pastes the screenshot.
  document.addEventListener('paste', (e) => {
    const card = document.getElementById('card-chart');
    if (!card || !card.contains(document.activeElement) && document.activeElement !== document.body) return;
    if (document.activeElement?.tagName === 'TEXTAREA') return;
    const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
    if (!item) return;
    e.preventDefault();
    readChartFile(item.getAsFile());
  });
  document.getElementById('ai-prompt-copy')?.addEventListener('click', async () => {
    const t = document.getElementById('ai-prompt-text');
    try { await navigator.clipboard.writeText(t.value); aiStatus('Prompt copied.', 'success'); } catch { t.select(); aiStatus('Select + copy the text manually.'); }
  });
}

// --- Card 4: Size Chart Table & Default Fill ---
function resolveDefaultTemplate(gender, type, category) {
  if (!state.defaultCharts) return { template: null, usedFallback: false, fallbackName: '' };
  if (gender === 'unisex') gender = 'male'; // no unisex templates: unisex garments are cut like men's

  const targetKey = `${gender}_${type}`;
  let template = state.defaultCharts[targetKey];
  let usedFallback = false;
  let fallbackName = '';

  if (!template) {
    // Prefer same category + gender, then fall back to any template with same gender
    const sameGenderKeys = Object.keys(state.defaultCharts).filter(k => k.startsWith(`${gender}_`));
    const sameCategoryKeys = sameGenderKeys.filter(k => state.defaultCharts[k]?.category === category);
    const pickKeys = sameCategoryKeys.length > 0 ? sameCategoryKeys : sameGenderKeys;
    if (pickKeys.length > 0) {
      template = state.defaultCharts[pickKeys[0]];
      usedFallback = true;
      fallbackName = template.name;
    }
  }
  return { template, usedFallback, fallbackName };
}

const CHART_FIELDS_UI = ['chest', 'waist', 'shoulder', 'sleeve', 'length', 'hem'];
const DEFAULT_LABELS = ['S', 'M', 'L', 'XL'];

/** Current size labels of the chart, in table order (what the shop prints). */
function chartLabels() {
  return [...document.querySelectorAll('#size-chart-body tr')].map((tr) => normalizeLabel(tr.querySelector('.size-label-input')?.value)).filter(Boolean);
}

function makeChartRow(label, values = {}) {
  const tr = document.createElement('tr');
  tr.setAttribute('data-size', label);
  const nameTd = document.createElement('td');
  nameTd.className = 'size-name-cell';
  nameTd.innerHTML = '<div style="display:flex;gap:4px;align-items:center;"><input type="text" class="size-label-input form-input" maxlength="8" style="width:64px;padding:3px 6px;font-weight:600;text-transform:uppercase;" title="Size as printed by the shop: XS, S-M, M-L, 3XL, 44 ..."><button type="button" class="chart-row-remove" title="Remove this size" style="border:0;background:none;cursor:pointer;color:#b00020;font-size:1rem;line-height:1;">✕</button></div>';
  nameTd.querySelector('input').value = label;
  tr.appendChild(nameTd);
  for (const f of CHART_FIELDS_UI) {
    const td = document.createElement('td');
    const inp = document.createElement('input');
    inp.type = 'number'; inp.step = '0.5'; inp.setAttribute('data-field', f);
    if (values[f] !== undefined && values[f] !== null) inp.value = values[f];
    td.appendChild(inp);
    tr.appendChild(td);
  }
  return tr;
}

/** Rebuild the rows from labels; numbers of labels that stay are kept unless `values` gives new ones. */
function renderChartRows(labels, values = null) {
  const body = document.getElementById('size-chart-body');
  if (!body) return;
  const old = readSizeChartFromTable();
  body.innerHTML = '';
  for (const label of labels) body.appendChild(makeChartRow(label, values?.[label] || old[label] || {}));
  syncSizeSelects();
}

/** The "looks like size" and "quick fill" dropdowns list exactly the chart rows. */
function syncSizeSelects() {
  const labels = chartLabels();
  const fill = (id, preferred) => {
    const el = document.getElementById(id);
    if (!el) return;
    const keep = el.value;
    el.innerHTML = '';
    for (const l of labels) el.appendChild(new Option(l, l));
    const mid = labels.includes('M') ? 'M' : labels[Math.floor((labels.length - 1) / 2)];
    el.value = labels.includes(preferred || keep) ? (preferred || keep) : (labels.includes(keep) ? keep : mid);
  };
  fill('garment-ref-size');
  fill('pm-size');
}

/** Show a whole chart: rows = labels of `sizes` in `order` (smallest first). */
function populateSizeChartTable(sizes, order) {
  const labels = (order && order.length ? order : sortLabels(Object.keys(sizes))).filter((l) => sizes[l]);
  renderChartRows(labels, sizes);
}

function addChartRow(label = '') {
  const labels = chartLabels();
  const want = normalizeLabel(label) || '';
  const body = document.getElementById('size-chart-body');
  const row = makeChartRow(want);
  body.appendChild(row);
  // Prefill: the previous row + the template step, so the new size is not empty.
  const tpl = aiTemplateSizes();
  if (tpl && want && labels.length) {
    const prevLabel = labels[labels.length - 1];
    const prev = readSizeChartFromTable()[prevLabel] || {};
    const all = [...labels, want];
    const a = templateRowFor(tpl, prevLabel, labels.length - 1, all.length);
    const b = templateRowFor(tpl, want, all.length - 1, all.length);
    for (const f of CHART_FIELDS_UI) {
      if (prev[f] > 0 && Number.isFinite(a[f]) && Number.isFinite(b[f])) row.querySelector(`[data-field="${f}"]`).value = Math.round((prev[f] + (b[f] - a[f])) * 2) / 2;
    }
  }
  syncSizeSelects();
  if (!want) row.querySelector('.size-label-input').focus();
  state.chartDirty = true;
  validateSizeChart();
}

/** Switch the chart to another set of labels (quick sets): kept labels keep their numbers, new ones are template-filled. */
function applyLabelPreset(labels) {
  renderChartRows(labels);
  if (!state.chartDirty) handleFillDefaultChart();
  else fillEmptyRowsFromTemplate();
  validateSizeChart();
}

function fillEmptyRowsFromTemplate() {
  const tpl = aiTemplateSizes();
  if (!tpl) return;
  const labels = chartLabels();
  const cur = readSizeChartFromTable();
  labels.forEach((label, i) => {
    const t = templateRowFor(tpl, label, i, labels.length);
    const tr = [...document.querySelectorAll('#size-chart-body tr')][i];
    for (const f of CHART_FIELDS_UI) {
      const inp = tr.querySelector(`[data-field="${f}"]`);
      if (!(cur[label]?.[f] > 0) && Number.isFinite(t[f])) inp.value = t[f];
    }
  });
}

function initChartTable() {
  renderChartRows(DEFAULT_LABELS);
  const table = document.getElementById('size-chart-table');
  table?.addEventListener('click', (e) => {
    const btn = e.target.closest('.chart-row-remove');
    if (!btn) return;
    if (document.querySelectorAll('#size-chart-body tr').length <= 1) return;
    btn.closest('tr').remove();
    syncSizeSelects();
    state.chartDirty = true;
    validateSizeChart();
  });
  table?.addEventListener('input', (e) => {
    if (e.target.classList?.contains('size-label-input')) {
      e.target.closest('tr').setAttribute('data-size', normalizeLabel(e.target.value));
    }
  });
  table?.addEventListener('change', (e) => {
    if (e.target.classList?.contains('size-label-input')) { e.target.value = normalizeLabel(e.target.value); syncSizeSelects(); validateSizeChart(); }
  });
  document.getElementById('chart-add-row-btn')?.addEventListener('click', () => {
    // Suggest the next size above the largest one in the table (XL -> XXL -> 3XL ...); empty when unknown.
    const ladder = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', '5XL'];
    const top = Math.max(-1, ...chartLabels().map((l) => ladder.indexOf(l)));
    addChartRow(top >= 0 ? (ladder[top + 1] || '') : 'S');
  });
  document.querySelectorAll('.chart-preset-btn').forEach((b) => b.addEventListener('click', () => applyLabelPreset(b.dataset.sizes.split(','))));
}

function handleFillDefaultChart() {
  if (!state.defaultCharts) return;

  const gender = document.getElementById('garment-gender').value;
  const type = document.getElementById('garment-type').value;
  const category = document.getElementById('garment-category').value;
  const designFit = document.getElementById('garment-design-fit')?.value || 'regular';
  const lengthStyle = document.getElementById('garment-length-style')?.value || 'regular';
  const sleeveType = document.getElementById('garment-sleeve-type')?.value || 'long';
  const stretch = parseFloat(document.getElementById('garment-stretch')?.value) || 0;
  const gatheredHem = Boolean(document.getElementById('garment-gathered-hem')?.checked);

  const { template, usedFallback, fallbackName } = resolveDefaultTemplate(gender, type, category);

  const notice = document.getElementById('chart-fallback-notice');
  if (usedFallback) {
    notice.textContent = `Default chart used: ${fallbackName}, please check the numbers.`;
    notice.style.display = 'flex';
  } else {
    notice.style.display = 'none';
  }

  if (template && template.sizes) {
    const builtSizes = buildChart(template, state.chartModifiers || {}, {
      designFit,
      lengthStyle,
      sleeveType,
      stretch,
      type,
      gatheredHem
    });
    const labels = chartLabels().length ? chartLabels() : DEFAULT_LABELS;
    const forLabels = {};
    labels.forEach((l, i) => { forLabels[l] = templateRowFor(builtSizes, l, i, labels.length); });
    populateSizeChartTable(forLabels, labels);

    state.chartDirty = false;
    const chartTypeEl = document.getElementById('garment-chart-type');
    if (chartTypeEl) chartTypeEl.value = 'estimated';

    const fillNoteEl = document.getElementById('chart-fill-note');
    if (fillNoteEl) {
      fillNoteEl.textContent = `Estimated from template ${template.name} + ${designFit} fit + ${lengthStyle} length. Measure the garment or paste the shop's size chart for accuracy.`;
      fillNoteEl.style.display = 'block';
    }

    validateSizeChart();
  }
}

function handleApplyPastedChart() {
  const inputEl = document.getElementById('paste-chart-input');
  const statusEl = document.getElementById('paste-chart-status');
  if (!inputEl) return;

  const gender = document.getElementById('garment-gender')?.value || 'female';
  const type = document.getElementById('garment-type')?.value || 'sweater';
  const category = document.getElementById('garment-category')?.value || 'tops';
  const { template } = resolveDefaultTemplate(gender, type, category);

  try {
    const { sizes, parsedCount, derived, order } = parseSizeChartText(inputEl.value, template?.sizes || null);
    populateSizeChartTable(sizes, order);
    state.chartDirty = true;

    const chartTypeEl = document.getElementById('garment-chart-type');
    if (chartTypeEl) chartTypeEl.value = 'official';

    const fillNoteEl = document.getElementById('chart-fill-note');
    if (fillNoteEl) fillNoteEl.style.display = 'none';

    if (statusEl) {
      statusEl.textContent = derived
        ? `Parsed ${parsedCount} size and derived remaining sizes using template steps.`
        : `Parsed ${parsedCount} sizes from shop chart.`;
      statusEl.style.color = '#10b981';
    }
    validateSizeChart();
  } catch (err) {
    if (statusEl) {
      statusEl.textContent = err.message || 'Could not parse size chart.';
      statusEl.style.color = '#ef4444';
    }
  }
}

/**
 * Read size chart inputs into an object
 */
function readSizeChartFromTable() {
  const sizes = {};
  document.querySelectorAll('#size-chart-body tr').forEach((row) => {
    const sizeName = normalizeLabel(row.querySelector('.size-label-input')?.value);
    if (!sizeName) return;
    sizes[sizeName] = {};
    row.querySelectorAll('input[data-field]').forEach((inp) => {
      sizes[sizeName][inp.getAttribute('data-field')] = parseFloat(inp.value) || 0;
    });
  });
  return sizes;
}

/**
 * Validate size chart
 */
function validateSizeChart() {
  const sizes = readSizeChartFromTable();
  const sleeveType = document.getElementById('garment-sleeve-type')?.value || 'long';
  const sizeKeys = chartLabels();
  const msgEl = document.getElementById('chart-validation-msg');
  const rawCount = document.querySelectorAll('#size-chart-body tr').length;
  if (!sizeKeys.length || sizeKeys.length < rawCount || new Set(sizeKeys).size < sizeKeys.length) {
    msgEl.textContent = !sizeKeys.length ? 'Add at least one size.' : sizeKeys.length < rawCount ? 'Every row needs a size name (S, M-L, 3XL ...).' : 'Two rows have the same size name.';
    msgEl.style.display = 'flex';
    return { valid: false };
  }

  // Check required numeric values
  for (const s of sizeKeys) {
    const row = sizes[s];
    if (!row) {
      msgEl.textContent = `Missing size ${s}`;
      msgEl.style.display = 'flex';
      return { valid: false };
    }
    for (const field of ['chest', 'waist', 'shoulder', 'length', 'hem']) {
      if (!row[field] || isNaN(row[field]) || row[field] <= 0) {
        msgEl.textContent = `Size ${s}: ${field} must be a positive number.`;
        msgEl.style.display = 'flex';
        return { valid: false };
      }
    }

    // Range checks
    if (row.chest < 70 || row.chest > 160) {
      msgEl.textContent = `Size ${s}: chest ${row.chest}cm is outside plausible range (70–160 cm).`;
      msgEl.style.display = 'flex';
      return { valid: false };
    }
    if (row.shoulder < 30 || row.shoulder > 70) {
      msgEl.textContent = `Size ${s}: shoulder ${row.shoulder}cm is outside plausible range (30–70 cm).`;
      msgEl.style.display = 'flex';
      return { valid: false };
    }
    // Long coats (Length Style = "Long coat") reach the knee/calf, so allow up to 150 cm for them.
    const isLongCoat = document.getElementById('garment-length-style')?.value === 'long';
    const maxLength = isLongCoat ? 150 : 100;
    if (row.length < 20 || row.length > maxLength) {
      msgEl.textContent = `Size ${s}: length ${row.length}cm is outside plausible range (20–${maxLength} cm).`
        + (isLongCoat ? '' : ' For a knee/calf-length coat set "Length Style" to "Long coat".');
      msgEl.style.display = 'flex';
      return { valid: false };
    }

    if (sleeveType === 'long') {
      if (row.sleeve < 40 || row.sleeve > 80) {
        msgEl.textContent = `Size ${s}: sleeve ${row.sleeve}cm is outside plausible range (40–80 cm).`;
        msgEl.style.display = 'flex';
        return { valid: false };
      }
    }
  }

  // Progression checks, rows from smallest to largest: chest must grow; waist/length/hem must not shrink
  for (let i = 0; i < sizeKeys.length - 1; i++) {
    const curr = sizes[sizeKeys[i]];
    const next = sizes[sizeKeys[i + 1]];
    const sCurr = sizeKeys[i];
    const sNext = sizeKeys[i + 1];

    if (curr.chest >= next.chest) {
      msgEl.textContent = `Chest progression error: Size ${sCurr} (${curr.chest}) must be smaller than Size ${sNext} (${next.chest}).`;
      msgEl.style.display = 'flex';
      return { valid: false };
    }
    if (curr.waist > next.waist) {
      msgEl.textContent = `Waist progression error: Size ${sCurr} (${curr.waist}) must not be larger than Size ${sNext} (${next.waist}).`;
      msgEl.style.display = 'flex';
      return { valid: false };
    }
    if (curr.length > next.length) {
      msgEl.textContent = `Length progression error: Size ${sCurr} (${curr.length}) must not be longer than Size ${sNext} (${next.length}).`;
      msgEl.style.display = 'flex';
      return { valid: false };
    }
    if (curr.hem > next.hem) {
      msgEl.textContent = `Hem progression error: Size ${sCurr} (${curr.hem}) must not be larger than Size ${sNext} (${next.hem}).`;
      msgEl.style.display = 'flex';
      return { valid: false };
    }
  }

  const sanityEl = document.getElementById('chart-sanity-msg');
  if (sanityEl) {
    const warnings = checkChartSanity(sizes);
    if (warnings.length > 0) {
      sanityEl.textContent = `⚠️ Sanity check: ${warnings.join(' ')}`;
      sanityEl.style.display = 'flex';
    } else {
      sanityEl.style.display = 'none';
    }
  }

  msgEl.style.display = 'none';
  return { valid: true, sizes };
}

// --- Card 5: Save & Preview ---
async function handleSaveGarment() {
  const statusEl = document.getElementById('save-status-msg');
  statusEl.style.display = 'none';

  // 1. Image Check
  if (!state.activeBlob) {
    statusEl.className = 'error-banner';
    statusEl.textContent = 'Please upload a garment image in Card 1.';
    statusEl.style.display = 'flex';
    return;
  }

  // 2. Details Check
  const name = document.getElementById('garment-name').value.trim();
  const id = document.getElementById('garment-id').value.trim();
  if (!name) {
    statusEl.className = 'error-banner';
    statusEl.textContent = 'Please enter a garment name in Card 2.';
    statusEl.style.display = 'flex';
    return;
  }
  if (!id) {
    statusEl.className = 'error-banner';
    statusEl.textContent = 'Please enter a valid slug ID in Card 2.';
    statusEl.style.display = 'flex';
    return;
  }

  // Never overwrite another saved garment silently (a new garment named "Jacket" once replaced an
  // older garment that had the same auto-generated ID). Opening a garment with Edit is allowed to save over itself.
  if (state.editingId !== id) {
    let existing = null;
    try { existing = await getCustomGarment(id); } catch (_) {}
    if (existing && !confirm(`A garment with ID "${id}" ("${existing.name}") is already in the catalogue.\nSaving will REPLACE it.\n\nReplace it? (Cancel, then change the name or the Slug ID.)`)) {
      statusEl.className = 'error-banner';
      statusEl.textContent = `Not saved: ID "${id}" already exists. Change the garment name or the Slug ID.`;
      statusEl.style.display = 'flex';
      return;
    }
  }

  // 3. Anchors Check (optional for template garments)
  const renderMode = document.getElementById('garment-render-mode')?.checked ? 'template' : 'warp';
  if (renderMode !== 'template') {
    const anchorValidation = validateAnchors();
    if (!anchorValidation.valid) {
      statusEl.className = 'error-banner';
      statusEl.textContent = `Card 3 Anchors error: ${anchorValidation.message}`;
      statusEl.style.display = 'flex';
      return;
    }
  }

  // 4. Size Chart Check
  const chartValidation = validateSizeChart();
  if (!chartValidation.valid) {
    statusEl.className = 'error-banner';
    statusEl.textContent = 'Please correct the size chart errors in Card 4.';
    statusEl.style.display = 'flex';
    return;
  }

  // Assemble Garment Data
  const category = document.getElementById('garment-category').value;
  const type = document.getElementById('garment-type').value;
  const gender = document.getElementById('garment-gender').value;
  const designFit = document.getElementById('garment-design-fit').value;
  const stretch = parseFloat(document.getElementById('garment-stretch').value) || 0.02;
  const sleeveType = document.getElementById('garment-sleeve-type').value;
  const sleeveStyle = document.getElementById('garment-sleeve-style')?.value || 'set-in';
  const color = document.getElementById('garment-color').value;
  const sizeChart = document.getElementById('garment-chart-type').value;

  // Phase 4C: Convert refPose to ghost coordinates using ghostToRef
  let savedRefPose = null;
  let savedRefPoseGhost = null;
  let savedGhostToRef = null;

  if (renderMode === 'template' && (state.refPose || state.refPoseRaw)) {
    const basePose = state.refPoseRaw || state.refPose;
    savedRefPose = { ...basePose };
    // Cut-from-worn garments share the reference frame: the transform is always identity.
    const g2r = state.cutFromWorn ? { scale: 1.0, dx: 0, dy: 0 } : (state.ghostToRef || { scale: 1.0, dx: 0, dy: 0 });
    savedGhostToRef = {
      scale: +(g2r.scale || 1.0).toFixed(4),
      dx: Math.round(g2r.dx || 0),
      dy: Math.round(g2r.dy || 0)
    };

    const ghostImg = state.activeImage || state.rawImage;
    const ghostW = ghostImg ? (ghostImg.naturalWidth || ghostImg.width) : basePose.width;
    const ghostH = ghostImg ? (ghostImg.naturalHeight || ghostImg.height) : basePose.height;

    const toGhostPt = (pt) => {
      if (!pt) return null;
      return {
        x: +((pt.x - savedGhostToRef.dx) / savedGhostToRef.scale).toFixed(1),
        y: +((pt.y - savedGhostToRef.dy) / savedGhostToRef.scale).toFixed(1)
      };
    };

    savedRefPoseGhost = {
      width: ghostW,
      height: ghostH,
      l11: toGhostPt(basePose.l11),
      l12: toGhostPt(basePose.l12),
      l13: toGhostPt(basePose.l13),
      l14: toGhostPt(basePose.l14),
      l15: toGhostPt(basePose.l15),
      l16: toGhostPt(basePose.l16),
      l23: toGhostPt(basePose.l23),
      l24: toGhostPt(basePose.l24)
    };
  }

  // Phase 6: Save collar V point (neckFront) converted to ghost coordinates
  let savedNeckFront = null;
  let savedNeckFrontRaw = null;
  if (renderMode === 'template') {
    // Cut-from-worn garments share the reference frame: the transform is always identity.
    const g2r = state.cutFromWorn ? { scale: 1.0, dx: 0, dy: 0 } : (state.ghostToRef || { scale: 1.0, dx: 0, dy: 0 });
    if (state.neckFrontRaw) {
      savedNeckFrontRaw = { ...state.neckFrontRaw };
      savedNeckFront = {
        x: +((state.neckFrontRaw.x - (g2r.dx || 0)) / (g2r.scale || 1.0)).toFixed(1),
        y: +((state.neckFrontRaw.y - (g2r.dy || 0)) / (g2r.scale || 1.0)).toFixed(1)
      };
    } else if (state.neckFront) {
      savedNeckFront = { ...state.neckFront };
    }
  }

  const garmentData = {
    id,
    name,
    category,
    type,
    gender,
    designFit,
    stretch,
    sleeveType,
    sleeveStyle,
    lengthStyle: document.getElementById('garment-length-style')?.value || 'regular',
    belted: Boolean(document.getElementById('garment-belted')?.checked),
    color,
    sizeChart,
    renderMode,
    refSize: document.getElementById('garment-ref-size')?.value || 'M',
    mannequinTorsoCm: parseFloat(document.getElementById('garment-mannequin-torso')?.value) || 46,
    refPose: savedRefPose,
    refPoseGhost: savedRefPoseGhost,
    ghostToRef: savedGhostToRef,
    neckFront: savedNeckFront,
    neckFrontRaw: savedNeckFrontRaw,
    cutFromWorn: Boolean(state.cutFromWorn),
    mannequinLegs: document.getElementById('cut-legs-select')?.value || state.mannequinLegs || 'black',
    garmentIsWhite: Boolean(document.getElementById('cut-garment-white')?.checked),
    neckline: document.getElementById('cut-neckline-select')?.value || state.neckline || 'closed',
    anchors: { ...state.anchors },
    sizes: chartValidation.sizes,
    sizeOrder: chartLabels()
  };

  try {
    let blobToSave = state.activeBlob;
    // For template garments: ensure background cleaning with protectCentre = false (no centre barrier)
    // and store the cleaned PNG blob in IndexedDB (skip re-cleaning if cut directly from worn reference)
    if (renderMode === 'template' && !state.cutFromWorn) {
      const canvasToClean = state.cleanedCanvas || cleanGarmentImage(state.activeImage || state.rawImage, {
        tolerance: state.tolerance || 22,
        protectCentre: false
      });
      if (canvasToClean && typeof canvasToClean.toBlob === 'function') {
        const cleanedBlob = await new Promise(resolve => canvasToClean.toBlob(resolve, 'image/png'));
        if (cleanedBlob) {
          blobToSave = cleanedBlob;
          state.activeBlob = cleanedBlob;
        }
      }
    }

    await saveCustomGarment(garmentData, blobToSave);

    statusEl.className = 'success-banner';
    statusEl.textContent = `✓ "${name}" saved to the catalogue (visible to everybody)!`;
    statusEl.style.display = 'flex';

    // Show Try On link
    const tryOnLink = document.getElementById('try-on-link');
    tryOnLink.href = `dressing.html?garment=${encodeURIComponent(id)}`;
    tryOnLink.style.display = 'inline-flex';

    state.lastSavedGarment = garmentData;
    await refreshSavedList();
  } catch (err) {
    statusEl.className = 'error-banner';
    statusEl.textContent = `Failed to save garment: ${err.message}`;
    statusEl.style.display = 'flex';
  }
}


/**
 * Load an existing custom garment into the editor forms for editing
 */
async function loadGarmentIntoForm(item) {
  state.isEditingExisting = true;
  state.editingId = item.id || null;
  state.chartDirty = true;
  const fillNoteEl = document.getElementById('chart-fill-note');
  if (fillNoteEl) fillNoteEl.style.display = 'none';
  document.getElementById('garment-name').value = item.name || '';
  document.getElementById('garment-id').value = item.id || '';
  document.getElementById('garment-category').value = item.category || 'tops';
  document.getElementById('garment-type').value = item.type || 'sweater';
  document.getElementById('garment-gender').value = item.gender || 'female';
  document.getElementById('garment-design-fit').value = item.designFit || 'regular';
  document.getElementById('garment-stretch').value = item.stretch ?? 0.05;
  document.getElementById('garment-sleeve-type').value = item.sleeveType || 'long';
  const sleeveStyleEl = document.getElementById('garment-sleeve-style');
  if (sleeveStyleEl) {
    sleeveStyleEl.value = item.sleeveStyle || 'set-in';
    sleeveStyleEl.disabled = (item.sleeveType && item.sleeveType !== 'long');
  }
  document.getElementById('garment-color').value = item.color || '#161616';
  document.getElementById('garment-color-hex').textContent = item.color || '#161616';
  document.getElementById('garment-chart-type').value = item.sizeChart || 'estimated';
  const renderModeEl = document.getElementById('garment-render-mode');
  if (renderModeEl) {
    renderModeEl.checked = item.renderMode === 'template';
    updateTemplateRefSectionVisibility();
  }
  const lengthStyleEl = document.getElementById('garment-length-style');
  if (lengthStyleEl) lengthStyleEl.value = item.lengthStyle || 'regular';
  const beltedEl = document.getElementById('garment-belted');
  if (beltedEl) beltedEl.checked = Boolean(item.belted);
  const refSizeEl = document.getElementById('garment-ref-size');
  if (refSizeEl) { syncSizeSelects(); refSizeEl.value = chartLabels().includes(item.refSize) ? item.refSize : (chartLabels().includes('M') ? 'M' : chartLabels()[0]); }
  const torsoCmEl = document.getElementById('garment-mannequin-torso');
  if (torsoCmEl) torsoCmEl.value = item.mannequinTorsoCm ?? 46;
  checkTorsoValue();

  // Phase 4C: Load ghostToRef and refPoseGhost if available
  if (item.ghostToRef) {
    state.ghostToRef = { ...item.ghostToRef };
  } else {
    state.ghostToRef = { scale: 1.0, dx: 0, dy: 0 };
  }
  state.refPoseGhost = item.refPoseGhost || null;
  state.neckFront = item.neckFront ? { ...item.neckFront } : null;
  state.neckFrontRaw = item.neckFrontRaw ? { ...item.neckFrontRaw } : null;

  // Phase 7: Load cutFromWorn and mannequin options
  state.cutFromWorn = Boolean(item.cutFromWorn);
  state.mannequinLegs = item.mannequinLegs || 'black';
  state.garmentIsWhite = Boolean(item.garmentIsWhite);
  state.neckline = item.neckline || 'closed';

  const legsSelect = document.getElementById('cut-legs-select');
  if (legsSelect) legsSelect.value = state.mannequinLegs;
  const whiteCheck = document.getElementById('cut-garment-white');
  if (whiteCheck) whiteCheck.checked = state.garmentIsWhite;
  const necklineSelect = document.getElementById('cut-neckline-select');
  if (necklineSelect) necklineSelect.value = state.neckline;

  const autoAlignBadge = document.getElementById('auto-align-badge');
  if (autoAlignBadge) {
    autoAlignBadge.style.display = state.cutFromWorn ? 'flex' : 'none';
  }

  // Phase 4B/4C: Load refPose if available
  if (item.refPose) {
    state.refPose = item.refPose;
    state.refPoseRaw = item.refPose;
    displayLoadedRefPose(item.refPose);
    if (state.ghostToRef) {
      updateAlignUI();
    }
    if (state.cutFromWorn) {
      const alignPanel = document.getElementById('ghost-align-panel');
      if (alignPanel) alignPanel.style.display = 'none';
    }
  } else {
    state.refPose = null;
    state.refPoseRaw = null;
    clearRefPoseDisplay();
    const alignPanel = document.getElementById('ghost-align-panel');
    if (alignPanel) alignPanel.style.display = 'none';
  }

  // Load anchors
  state.anchors = item.anchors ? { ...item.anchors } : {};

  // Load size chart into table (rows = the sizes as the shop printed them)
  if (item.sizes) populateSizeChartTable(item.sizes, orderedSizeNames(item.sizes, item.sizeOrder));

  // Load image
  if (item.image) {
    const img = new Image();
    img.onload = () => {
      state.rawImage = img;
      state.activeImage = img;
      fetch(item.image)
        .then(r => r.blob())
        .then(blob => { state.activeBlob = blob; });

      const previewImg = document.getElementById('upload-preview-img');
      previewImg.src = item.image;
      previewImg.style.display = 'block';
      const placeholder = document.getElementById('upload-placeholder-text');
      if (placeholder) placeholder.style.display = 'none';

      initAnchorCanvasImage();
    };
    img.src = item.image;
  }

  window.scrollTo({ top: 0, behavior: 'smooth' });
}
