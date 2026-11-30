/**
 * ============================================================================
 * script.js - Application Orchestrator, IndexedDB Engine & Multi-Notebook UI
 * ============================================================================
 * 
 * ARCHITECTURE OVERVIEW:
 * 1. IndexedDB Layer: Persistent, high-capacity client-side database for
 *    Notebooks (Courses) and Lecture Notes (eliminating the 5MB localStorage cap).
 * 2. Background AI Worker: Decoupled Web Worker running Transformers.js.
 * 3. Reactive State Management: Active notebook/note lifecycle with debounced auto-save.
 * 4. Active-Recall Study Tools: Dynamic bullet extraction & 3D flip-card generator.
 * 5. Data Portability: Complete workspace JSON export & import.
 */

// ============================================================================
// 1. INDEXEDDB DATABASE ENGINE (Native Promise-Based Wrapper)
// ============================================================================
const DB_NAME = 'studybrain_db';
const DB_VERSION = 1;
const STORES = {
  NOTEBOOKS: 'notebooks',
  NOTES: 'notes'
};

let dbInstance = null;

/**
 * Initializes and upgrades the IndexedDB database
 */
function openDatabase() {
  return new Promise((resolve, reject) => {
    if (dbInstance) {
      return resolve(dbInstance);
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;

      // Store 1: Notebooks (Courses/Subjects)
      if (!db.objectStoreNames.contains(STORES.NOTEBOOKS)) {
        db.createObjectStore(STORES.NOTEBOOKS, { keyPath: 'id' });
      }

      // Store 2: Individual Lecture Notes
      if (!db.objectStoreNames.contains(STORES.NOTES)) {
        const notesStore = db.createObjectStore(STORES.NOTES, { keyPath: 'id' });
        // Indexes for lightning-fast queries by course and recency
        notesStore.createIndex('notebookId', 'notebookId', { unique: false });
        notesStore.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
    };

    request.onsuccess = (event) => {
      dbInstance = event.target.result;
      resolve(dbInstance);
    };

    request.onerror = (event) => {
      console.error('[IndexedDB Error]:', event.target.error);
      reject(event.target.error);
    };
  });
}

/**
 * Generic IndexedDB CRUD operations wrapped in Promises
 */
function dbPut(storeName, data) {
  return new Promise(async (resolve, reject) => {
    try {
      const db = await openDatabase();
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const req = store.put(data);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    } catch (err) {
      reject(err);
    }
  });
}

function dbGet(storeName, key) {
  return new Promise(async (resolve, reject) => {
    try {
      const db = await openDatabase();
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    } catch (err) {
      reject(err);
    }
  });
}

function dbGetAll(storeName) {
  return new Promise(async (resolve, reject) => {
    try {
      const db = await openDatabase();
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    } catch (err) {
      reject(err);
    }
  });
}

function dbDelete(storeName, key) {
  return new Promise(async (resolve, reject) => {
    try {
      const db = await openDatabase();
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const req = store.delete(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    } catch (err) {
      reject(err);
    }
  });
}

function dbGetNotesByNotebook(notebookId) {
  return new Promise(async (resolve, reject) => {
    try {
      const db = await openDatabase();
      const tx = db.transaction(STORES.NOTES, 'readonly');
      const store = tx.objectStore(STORES.NOTES);
      const index = store.index('notebookId');
      const req = index.getAll(IDBKeyRange.only(notebookId));
      req.onsuccess = () => {
        const notes = req.result || [];
        // Sort notes by updatedAt descending (most recent first)
        notes.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        resolve(notes);
      };
      req.onerror = () => reject(req.error);
    } catch (err) {
      reject(err);
    }
  });
}

function dbDeleteNotesByNotebook(notebookId) {
  return new Promise(async (resolve, reject) => {
    try {
      const db = await openDatabase();
      const tx = db.transaction(STORES.NOTES, 'readwrite');
      const store = tx.objectStore(STORES.NOTES);
      const index = store.index('notebookId');
      const req = index.openCursor(IDBKeyRange.only(notebookId));
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        } else {
          resolve(true);
        }
      };
      req.onerror = () => reject(req.error);
    } catch (err) {
      reject(err);
    }
  });
}

// ============================================================================
// 2. DOM ELEMENT SELECTORS
// ============================================================================
// Sidebar & Navigation
const sidebarToggleBtn = document.getElementById('sidebarToggleBtn');
const appSidebar = document.getElementById('appSidebar');
const sidebarBackdrop = document.getElementById('sidebarBackdrop');
const activeNotebookDot = document.getElementById('activeNotebookDot');
const notebookSelect = document.getElementById('notebookSelect');
const addNotebookBtn = document.getElementById('addNotebookBtn');
const deleteNotebookBtn = document.getElementById('deleteNotebookBtn');
const searchNotesInput = document.getElementById('searchNotesInput');
const clearSearchBtn = document.getElementById('clearSearchBtn');
const newNoteBtn = document.getElementById('newNoteBtn');
const notesListContainer = document.getElementById('notesListContainer');
const notesCountBadge = document.getElementById('notesCountBadge');

// Workspace Backup & Restore
const exportWorkspaceBtn = document.getElementById('exportWorkspaceBtn');
const importWorkspaceBtn = document.getElementById('importWorkspaceBtn');
const restoreFileInput = document.getElementById('restoreFileInput');

// Theme, PWA & Progress Bar
const themeToggleBtn = document.getElementById('themeToggleBtn');
const offlineStatusBadge = document.getElementById('offlineStatusBadge');
const offlineStatusLabel = document.getElementById('offlineStatusLabel');
const pwaInstallBtn = document.getElementById('pwaInstallBtn');
const modelProgressContainer = document.getElementById('modelProgressContainer');
const progressBarFill = document.getElementById('progressBarFill');
const progressPercentage = document.getElementById('progressPercentage');
const progressStatusLabel = document.getElementById('progressStatusLabel');
const progressDetailLabel = document.getElementById('progressDetailLabel');

// Notes Input Panel
const noteTitleInput = document.getElementById('noteTitleInput');
const notesInput = document.getElementById('notesInput');
const loadSampleBtn = document.getElementById('loadSampleBtn');
const clearNotesBtn = document.getElementById('clearNotesBtn');
const wordCountEl = document.getElementById('wordCount');
const charCountEl = document.getElementById('charCount');
const readTimeEl = document.getElementById('readTime');
const saveStatusIndicator = document.getElementById('saveStatusIndicator');

// Document / PDF Upload & Drag-and-Drop
const uploadPdfBtn = document.getElementById('uploadPdfBtn');
const pdfFileInput = document.getElementById('pdfFileInput');
const quickUploadZone = document.getElementById('quickUploadZone');
const textareaContainer = document.getElementById('textareaContainer');
const dropZoneOverlay = document.getElementById('dropZoneOverlay');
const pdfParseProgressBanner = document.getElementById('pdfParseProgressBanner');
const pdfParseStatusText = document.getElementById('pdfParseStatusText');

// Markdown Toolbar & Live Preview
const markdownToolbar = document.getElementById('markdownToolbar');
const markdownPreviewPane = document.getElementById('markdownPreviewPane');
const editorModeWriteBtn = document.getElementById('editorModeWriteBtn');
const editorModeSplitBtn = document.getElementById('editorModeSplitBtn');
const editorModePreviewBtn = document.getElementById('editorModePreviewBtn');

// Live Audio Recording & Transcription
const recordAudioBtn = document.getElementById('recordAudioBtn');
const recordAudioBtnText = document.getElementById('recordAudioBtnText');
const audioRecorderBanner = document.getElementById('audioRecorderBanner');
const audioRecordTimer = document.getElementById('audioRecordTimer');
const audioInterimText = document.getElementById('audioInterimText');
const stopAudioBtn = document.getElementById('stopAudioBtn');

// Generation Controls
const summaryLengthSelect = document.getElementById('summaryLengthSelect');
const summarizeBtn = document.getElementById('summarizeBtn');
const summarizeBtnText = document.getElementById('summarizeBtnText');

// Output Tabs & Dedicated Independent Output Containers
const tabBtns = document.querySelectorAll('.tab-btn');
const tabPanes = document.querySelectorAll('.tab-pane');
const tabAllOutputs = document.getElementById('tabAllOutputs');
const keyPointsCountBadge = document.getElementById('keyPointsCountBadge');
const flashcardCountBadge = document.getElementById('flashcardCountBadge');

const aiGeneratingBanner = document.getElementById('aiGeneratingBanner');
const aiGeneratingTitle = document.getElementById('aiGeneratingTitle');
const aiGeneratingSubtitle = document.getElementById('aiGeneratingSubtitle');

const summarySection = document.getElementById('summarySection');
const keyPointsSection = document.getElementById('keyPointsSection');
const flashcardsSection = document.getElementById('flashcardsSection');

const emptySummaryState = document.getElementById('emptySummaryState');
const activeSummaryContent = document.getElementById('activeSummaryContent');
const summaryModelTag = document.getElementById('summaryModelTag');
const summaryOutput = document.getElementById('summaryOutput');
const compressionRatio = document.getElementById('compressionRatio');

const emptyBulletsState = document.getElementById('emptyBulletsState');
const activeBulletsContent = document.getElementById('activeBulletsContent');
const keyPointsOutput = document.getElementById('keyPointsOutput');

const emptyFlashcardsState = document.getElementById('emptyFlashcardsState');
const activeFlashcardsContent = document.getElementById('activeFlashcardsContent');
const flashcardsOutput = document.getElementById('flashcardsOutput');
const flipAllCardsBtn = document.getElementById('flipAllCardsBtn');
const emptyAddFlashcardBtn = document.getElementById('emptyAddFlashcardBtn');
const addFlashcardBtn = document.getElementById('addFlashcardBtn');
const exportAnkiBtn = document.getElementById('exportAnkiBtn');
const exportCsvBtn = document.getElementById('exportCsvBtn');

// Custom Flashcard Editor Modal
const flashcardEditorModal = document.getElementById('flashcardEditorModal');
const flashcardEditorTitle = document.getElementById('flashcardEditorTitle');
const closeFlashcardEditorBtn = document.getElementById('closeFlashcardEditorBtn');
const fcEditQuestion = document.getElementById('fcEditQuestion');
const fcEditAnswer = document.getElementById('fcEditAnswer');
const cancelFlashcardBtn = document.getElementById('cancelFlashcardBtn');
const saveFlashcardBtn = document.getElementById('saveFlashcardBtn');

// Quiz View Selectors
const tabQuiz = document.getElementById('tabQuiz');
const quizCountBadge = document.getElementById('quizCountBadge');
const emptyQuizState = document.getElementById('emptyQuizState');
const activeQuizContent = document.getElementById('activeQuizContent');
const quizScoreText = document.getElementById('quizScoreText');
const retakeQuizBtn = document.getElementById('retakeQuizBtn');
const quizQuestionsContainer = document.getElementById('quizQuestionsContainer');

// Feature 1: Spaced Repetition Review Tab
const tabReview = document.getElementById('tabReview');
const reviewDueBadge = document.getElementById('reviewDueBadge');
const reviewEmptyState = document.getElementById('reviewEmptyState');
const reviewSession = document.getElementById('reviewSession');
const reviewProgressText = document.getElementById('reviewProgressText');
const reviewProgressBar = document.getElementById('reviewProgressBar');
const reviewQuestion = document.getElementById('reviewQuestion');
const reviewAnswer = document.getElementById('reviewAnswer');
const reviewShowBtn = document.getElementById('reviewShowBtn');
const reviewRatingRow = document.getElementById('reviewRatingRow');
const btnAgain = document.getElementById('btnAgain');
const btnGood = document.getElementById('btnGood');
const btnEasy = document.getElementById('btnEasy');
const reviewComplete = document.getElementById('reviewComplete');
const reviewCompleteTitle = document.getElementById('reviewCompleteTitle');
const reviewCompleteStats = document.getElementById('reviewCompleteStats');
const reviewRestartBtn = document.getElementById('reviewRestartBtn');

// Feature 2: Note Tags
const noteTagsList = document.getElementById('noteTagsList');
const noteTagInput = document.getElementById('noteTagInput');

// Feature 4: Focused Flashcard Review Modal
const reviewModeBtn = document.getElementById('reviewModeBtn');
const flashcardReviewModal = document.getElementById('flashcardReviewModal');
const closeFcReviewBtn = document.getElementById('closeFcReviewBtn');
const fcReviewCard = document.getElementById('fcReviewCard');
const fcReviewQuestion = document.getElementById('fcReviewQuestion');
const fcReviewAnswer = document.getElementById('fcReviewAnswer');
const fcReviewCounter = document.getElementById('fcReviewCounter');
const fcReviewProgressBar = document.getElementById('fcReviewProgressBar');
const fcReviewPrev = document.getElementById('fcReviewPrev');
const fcReviewNext = document.getElementById('fcReviewNext');
const fcReviewFlip = document.getElementById('fcReviewFlip');

// Feature 5: Note Templates
const openTemplatesBtn = document.getElementById('openTemplatesBtn');
const templatesModal = document.getElementById('templatesModal');
const closeTemplatesModalBtn = document.getElementById('closeTemplatesModalBtn');

const copySummaryBtn = document.getElementById('copySummaryBtn');
const copyBtnText = document.getElementById('copyBtnText');
const downloadNotesBtn = document.getElementById('downloadNotesBtn');

// New Notebook Modal
const newNotebookModal = document.getElementById('newNotebookModal');
const notebookNameInput = document.getElementById('notebookNameInput');
const colorPalette = document.getElementById('colorPalette');
const closeModalBtn = document.getElementById('closeModalBtn');
const cancelModalBtn = document.getElementById('cancelModalBtn');
const saveNotebookBtn = document.getElementById('saveNotebookBtn');

// ============================================================================
// 3. APPLICATION STATE
// ============================================================================
const state = {
  notebooks: [],
  activeNotebookId: null,
  notes: [],
  activeNoteId: null,
  activeNote: null,
  searchQuery: '',
  tagFilter: null,           // Feature 2: active tag filter
  selectedModalColor: '#6366f1',
  allFlippedState: false,
  autoSaveTimer: null,
  isSummarizing: false,
  // Feature 1: Spaced Repetition
  reviewQueue: [],
  reviewQueueIndex: 0,
  reviewSessionStats: { total: 0, correct: 0, forgotten: 0 },
  // Feature 4: Focused Review Mode
  fcReviewCards: [],
  fcReviewIndex: 0,
  // Markdown Editor & Custom Flashcard Editor & Audio Recording
  editorMode: 'write',
  editingFlashcardId: null,
  isRecordingAudio: false
};

const STORAGE_KEYS = {
  THEME: 'studybrain_user_theme',
  ACTIVE_NOTEBOOK: 'studybrain_active_notebook_id',
  ACTIVE_NOTE: 'studybrain_active_note_id',
  SIDEBAR_COLLAPSED: 'studybrain_sidebar_collapsed'
};

// ============================================================================
// 4. BACKGROUND AI WEB WORKER SETUP
// ============================================================================
let aiWorker = null;

function initializeWorker() {
  try {
    aiWorker = new Worker('worker.js', { type: 'module' });

    aiWorker.onmessage = handleWorkerMessage;

    aiWorker.onerror = (error) => {
      console.error('[Worker Error]:', error);
      handleWorkerError(
        'Unable to initialize Web Worker. Note: Browsers block ES Module workers ' +
        'when opened via file:// URL. Please run via a local web server (e.g. VS Code Live Server or "python -m http.server 8000").'
      );
    };

    console.log('[StudyBrain AI] Web Worker initialized successfully.');
  } catch (err) {
    console.error('[App] Failed to spawn worker:', err);
    handleWorkerError(err.message);
  }
}

let pendingTranscriptionResolve = null;
let pendingTranscriptionReject = null;

function handleWorkerMessage(event) {
  const { type, status, message, data, summary, rawOutput, modelType, text, error } = event.data;

  switch (type) {
    case 'status':
      updateUIStatus(status, message);
      break;

    case 'download_progress':
      updateDownloadProgress(data);
      break;

    case 'complete':
      handleGenerationComplete({
        summary: summary || '',
        rawOutput: rawOutput || summary || '',
        modelType: modelType || 'summarization-only'
      });
      break;

    case 'transcribe_complete':
      modelProgressContainer.classList.add('hidden');
      if (pendingTranscriptionResolve) {
        pendingTranscriptionResolve(text || '');
        pendingTranscriptionResolve = null;
        pendingTranscriptionReject = null;
      }
      break;

    case 'transcribe_error':
      modelProgressContainer.classList.add('hidden');
      if (pendingTranscriptionReject) {
        pendingTranscriptionReject(new Error(error || 'Whisper transcription failed.'));
        pendingTranscriptionResolve = null;
        pendingTranscriptionReject = null;
      }
      break;

    case 'error':
      handleWorkerError(error);
      break;
  }
}

function updateDownloadProgress(data) {
  modelProgressContainer.classList.remove('hidden');

  if (data.status === 'initiate') {
    progressStatusLabel.textContent = `Downloading ${data.file || 'model components'}...`;
  } else if (data.status === 'progress') {
    const percent = Math.round(data.progress || 0);
    progressBarFill.style.width = `${percent}%`;
    progressPercentage.textContent = `${percent}%`;
    progressStatusLabel.textContent = `Downloading ${data.file || 'AI model'} (${percent}%)`;
    progressDetailLabel.textContent = `Downloaded: ${(data.loaded / (1024 * 1024)).toFixed(1)} MB / ${(data.total / (1024 * 1024)).toFixed(1)} MB`;
  } else if (data.status === 'done') {
    progressStatusLabel.textContent = `Cached: ${data.file || 'Component complete'}`;
  } else if (data.status === 'ready') {
    progressBarFill.style.width = '100%';
    progressPercentage.textContent = '100%';
    progressStatusLabel.textContent = 'AI Model Ready in Cache!';
    setTimeout(() => {
      modelProgressContainer.classList.add('hidden');
    }, 2000);
  }
}

function updateUIStatus(status, message) {
  if (status === 'loading_model') {
    if (pendingTranscriptionResolve) {
      pdfParseStatusText.textContent = message || 'Loading Whisper speech model...';
      return;
    }
    summarizeBtn.disabled = true;
    summarizeBtnText.textContent = 'Loading Model...';
    if (aiGeneratingBanner && state.isSummarizing) {
      aiGeneratingBanner.classList.remove('hidden');
      aiGeneratingTitle.textContent = 'Loading Browser AI Model...';
      aiGeneratingSubtitle.textContent = message || 'Preparing local inference engine...';
    }
  } else if (status === 'transcribing') {
    pdfParseStatusText.textContent = message || 'Transcribing audio locally with Whisper...';
  } else if (status === 'generating') {
    summarizeBtn.disabled = true;
    summarizeBtnText.textContent = 'Generating...';
    summarizeBtn.style.opacity = '0.85';
    if (aiGeneratingBanner) {
      aiGeneratingBanner.classList.remove('hidden');
      aiGeneratingTitle.textContent = 'Generating Summary, Key Points & Flashcards...';
      aiGeneratingSubtitle.textContent = message || 'Creating three distinct study outputs from your uploaded notes...';
    }
  } else if (status === 'ready') {
    summarizeBtn.disabled = false;
    summarizeBtnText.textContent = 'Summarize Notes';
    if (aiGeneratingBanner && !state.isSummarizing) {
      aiGeneratingBanner.classList.add('hidden');
    }
  }
}

function handleWorkerError(errorMsg) {
  console.warn('[AI Processing Notice]:', errorMsg);
  const wasSummarizing = state.isSummarizing;
  state.isSummarizing = false;
  summarizeBtn.disabled = false;
  summarizeBtnText.textContent = 'Summarize Notes';
  summarizeBtn.style.opacity = '1';
  modelProgressContainer.classList.add('hidden');
  if (aiGeneratingBanner) aiGeneratingBanner.classList.add('hidden');

  // Graceful client-side fallback when Web Worker / model download is unavailable (e.g., offline or file://)
  if (wasSummarizing && notesInput.value.trim().length > 0) {
    handleGenerationComplete({
      summary: '',
      rawOutput: '',
      modelType: 'local-fallback',
      isFallback: true,
      fallbackReason: errorMsg
    });
    return;
  }

  showToast('AI generation notice: ' + errorMsg.substring(0, 120), 'warning', 6000);
}

// ============================================================================
// 5. DATABASE INITIALIZATION & LOCALSTORAGE MIGRATION
// ============================================================================

/**
 * Checks for previous localStorage data and seeds database on first launch
 */
async function initializeDataLayer() {
  await openDatabase();

  const existingNotebooks = await dbGetAll(STORES.NOTEBOOKS);

  // First run: Check for legacy localStorage data or seed with sample course
  if (existingNotebooks.length === 0) {
    const defaultNotebook = {
      id: 'nb_general',
      name: 'General Studies',
      color: '#6366f1',
      createdAt: Date.now()
    };
    await dbPut(STORES.NOTEBOOKS, defaultNotebook);

    // Check if user has notes from previous version stored in localStorage
    const legacyNotes = localStorage.getItem('studybrain_notes_input');
    const legacySummary = localStorage.getItem('studybrain_summary_output');
    const legacyBullets = localStorage.getItem('studybrain_bullets_output');
    const legacyFlashcards = localStorage.getItem('studybrain_flashcards_output');

    if (legacyNotes && legacyNotes.trim().length > 0) {
      console.log('[Migration] Transferring legacy localStorage notes to IndexedDB...');
      let bullets = [];
      let flashcards = [];
      try { if (legacyBullets) bullets = JSON.parse(legacyBullets); } catch (e) {}
      try { if (legacyFlashcards) flashcards = JSON.parse(legacyFlashcards); } catch (e) {}

      const migratedNote = {
        id: 'note_' + Date.now(),
        notebookId: 'nb_general',
        title: 'Migrated Lecture Note',
        content: legacyNotes,
        summary: legacySummary || '',
        bullets: bullets,
        flashcards: flashcards,
        summaryLength: localStorage.getItem('studybrain_summary_length') || 'medium',
        wordCount: calculateWordCount(legacyNotes),
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      await dbPut(STORES.NOTES, migratedNote);

      // Clean up legacy localStorage keys to free space
      localStorage.removeItem('studybrain_notes_input');
      localStorage.removeItem('studybrain_summary_output');
      localStorage.removeItem('studybrain_bullets_output');
      localStorage.removeItem('studybrain_flashcards_output');
    } else {
      // Seed rich university starter lecture note
      await seedStarterNote(defaultNotebook.id);
    }
  }

  // Load notebooks into application state
  await reloadNotebooksList();
}

/**
 * Seeds a high-yield computer science sample note
 */
async function seedStarterNote(notebookId) {
  const starterNote = {
    id: 'note_seed_nn',
    notebookId: notebookId,
    title: 'CS301: Deep Learning & Neural Architectures',
    content: 
`Course: CS301 - Deep Learning & Neural Architectures
Topic: Foundations of Artificial Neural Networks and Gradient Descent

Artificial Neural Networks (ANNs) are computational models inspired by biological neural networks in the human brain. Biological neurons consist of dendrites that receive signals, a soma that computes input potentials, and an axon that propagates action potentials via synapses. In artificial counterparts, inputs are multiplied by adaptive scalar weights, aggregated through a summation junction along with a bias term, and passed through a non-linear activation function.

Non-linear activation functions such as ReLU (Rectified Linear Unit), Sigmoid, and GELU are crucial because they empower the network to approximate complex non-linear functions; without them, cascading multiple layers would simply collapse into a single linear transformation regardless of depth.

During supervised training, the network measures prediction errors via a loss function (such as Mean Squared Error for regression or Cross-Entropy for multi-class classification). The optimization process uses the Backpropagation algorithm, which computes the partial derivatives of the loss with respect to every weight using the calculus chain rule. These gradients dictate how weights are iteratively updated via Stochastic Gradient Descent (SGD) or the Adam optimizer to minimize overall loss.

Modern advancements have enabled edge AI, allowing neural models to execute directly within client devices and web browsers using WebAssembly (WASM) and WebGPU. Running models locally preserves user data privacy, eliminates server operational costs, and facilitates instant inference without continuous network latency.`,
    summary: '',
    bullets: [],
    flashcards: [],
    summaryLength: 'medium',
    wordCount: 224,
    createdAt: Date.now(),
    updatedAt: Date.now()
  };

  await dbPut(STORES.NOTES, starterNote);
}

// ============================================================================
// 6. NOTEBOOK & COURSE CONTROLLERS
// ============================================================================

/**
 * Reloads all notebooks from IndexedDB and populates the dropdown
 */
async function reloadNotebooksList() {
  state.notebooks = await dbGetAll(STORES.NOTEBOOKS);
  state.notebooks.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  // Determine active notebook
  const savedActiveNbId = localStorage.getItem(STORAGE_KEYS.ACTIVE_NOTEBOOK);
  if (savedActiveNbId && state.notebooks.some(nb => nb.id === savedActiveNbId)) {
    state.activeNotebookId = savedActiveNbId;
  } else if (state.notebooks.length > 0) {
    state.activeNotebookId = state.notebooks[0].id;
  } else {
    state.activeNotebookId = null;
  }

  renderNotebookSelector();
  await reloadNotesForActiveNotebook();
}

/**
 * Populates the course dropdown and updates color dot
 */
function renderNotebookSelector() {
  notebookSelect.innerHTML = '';

  state.notebooks.forEach(nb => {
    const opt = document.createElement('option');
    opt.value = nb.id;
    opt.textContent = nb.name;
    if (nb.id === state.activeNotebookId) {
      opt.selected = true;
    }
    notebookSelect.appendChild(opt);
  });

  const activeNb = state.notebooks.find(nb => nb.id === state.activeNotebookId);
  if (activeNb) {
    activeNotebookDot.style.backgroundColor = activeNb.color || '#6366f1';
  }
}

/**
 * Creates a new notebook / course
 */
async function handleCreateNotebook() {
  const name = notebookNameInput.value.trim();
  if (!name) {
    showToast('Please enter a name for the course.', 'warning');
    notebookNameInput.focus();
    return;
  }

  const newNb = {
    id: 'nb_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
    name: name,
    color: state.selectedModalColor || '#6366f1',
    createdAt: Date.now()
  };

  await dbPut(STORES.NOTEBOOKS, newNb);

  // Switch to the newly created notebook
  state.activeNotebookId = newNb.id;
  localStorage.setItem(STORAGE_KEYS.ACTIVE_NOTEBOOK, newNb.id);

  // Create an initial blank note in this new course
  const firstNote = {
    id: 'note_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
    notebookId: newNb.id,
    title: 'Lecture 1: Introduction',
    content: '',
    summary: '',
    bullets: [],
    flashcards: [],
    summaryLength: 'medium',
    wordCount: 0,
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
  await dbPut(STORES.NOTES, firstNote);

  closeNotebookModal();
  await reloadNotebooksList();
  selectNote(firstNote.id);
}

/**
 * Deletes the active notebook and its associated notes
 */
async function handleDeleteActiveNotebook() {
  if (state.notebooks.length <= 1) {
    showToast('Cannot delete the only notebook.', 'warning');
    return;
  }

  const activeNb = state.notebooks.find(nb => nb.id === state.activeNotebookId);
  const confirmMsg = `Are you sure you want to delete "${activeNb?.name || 'this notebook'}"?\n\nThis will permanently delete all lecture notes and flashcards inside it!`;
  
  if (confirm(confirmMsg)) {
    // Delete all notes in this notebook
    await dbDeleteNotesByNotebook(state.activeNotebookId);
    // Delete the notebook itself
    await dbDelete(STORES.NOTEBOOKS, state.activeNotebookId);

    // Switch to another notebook
    const remaining = state.notebooks.filter(nb => nb.id !== state.activeNotebookId);
    state.activeNotebookId = remaining[0]?.id || null;
    localStorage.setItem(STORAGE_KEYS.ACTIVE_NOTEBOOK, state.activeNotebookId);

    await reloadNotebooksList();
  }
}

// ============================================================================
// 7. LECTURE NOTES CONTROLLER & REACTIVE SIDEBAR
// ============================================================================

/**
 * Fetches notes for the active notebook, filters by search query, and renders sidebar list
 */
async function reloadNotesForActiveNotebook() {
  if (!state.activeNotebookId) {
    state.notes = [];
    renderNotesList();
    return;
  }

  let notes = await dbGetNotesByNotebook(state.activeNotebookId);
  state.notes = notes;

  // Apply search query filter if active
  const query = state.searchQuery.trim().toLowerCase();
  let filteredNotes = notes;
  if (query) {
    filteredNotes = notes.filter(n => 
      (n.title && n.title.toLowerCase().includes(query)) ||
      (n.content && n.content.toLowerCase().includes(query)) ||
      (n.summary && n.summary.toLowerCase().includes(query))
    );
  }

  // Feature 2: apply tag filter
  if (state.tagFilter) {
    filteredNotes = filteredNotes.filter(n =>
      Array.isArray(n.tags) && n.tags.map(t => t.toLowerCase()).includes(state.tagFilter.toLowerCase())
    );
  }

  renderNotesList(filteredNotes);
  renderSidebarTagCloud(notes);

  // If no note is selected, or selected note was deleted, select the first one
  const targetNote = notes.find(n => n.id === state.activeNoteId);
  if (!targetNote && notes.length > 0) {
    selectNote(notes[0].id);
  } else if (notes.length === 0) {
    // Create an empty starter note if notebook is empty
    await createNewNote();
  }
}

/**
 * Renders note cards into the sidebar
 */
function renderNotesList(notesToRender = state.notes) {
  notesListContainer.innerHTML = '';
  notesCountBadge.textContent = `${notesToRender.length} note${notesToRender.length === 1 ? '' : 's'}`;

  if (notesToRender.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'notes-empty-state';
    empty.textContent = state.searchQuery ? 'No matching notes found.' : 'No notes in this course yet.';
    notesListContainer.appendChild(empty);
    return;
  }

  notesToRender.forEach(note => {
    const item = document.createElement('div');
    item.className = `note-item ${note.id === state.activeNoteId ? 'active' : ''}`;
    item.setAttribute('data-id', note.id);

    const titleText = note.title ? escapeHtml(note.title) : 'Untitled Note';
    const previewText = note.content 
      ? escapeHtml(note.content.substring(0, 55).replace(/\n/g, ' ') + (note.content.length > 55 ? '...' : '')) 
      : 'Empty note...';
    
    const formattedDate = formatRelativeTime(note.updatedAt || note.createdAt);

    item.innerHTML = `
      <div class="note-item-header">
        <span class="note-item-title" title="${titleText}">${titleText}</span>
        <button class="note-item-delete-btn" title="Delete note" aria-label="Delete note">
          <svg viewBox="0 0 24 24" width="13" height="13" stroke="currentColor" stroke-width="2" fill="none"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
        </button>
      </div>
      <p class="note-item-snippet">${previewText}</p>
      ${Array.isArray(note.tags) && note.tags.length > 0 ? `
        <div class="note-item-tags">
          ${note.tags.slice(0, 3).map(t => `<span class="note-mini-tag">${escapeHtml(t)}</span>`).join('')}
        </div>` : ''}
      <div class="note-item-meta">
        <span>${formattedDate}</span>
        <span class="note-item-meta-tag">${note.wordCount || 0} words</span>
      </div>
    `;

    // Note selection listener
    item.addEventListener('click', (e) => {
      // Ignore click if clicking the delete button
      if (e.target.closest('.note-item-delete-btn')) return;
      selectNote(note.id);
      // On mobile, close sidebar after selecting note
      if (window.innerWidth <= 960) {
        toggleSidebar(false);
      }
    });

    // Delete note listener
    const deleteBtn = item.querySelector('.note-item-delete-btn');
    deleteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteNote(note.id);
    });

    notesListContainer.appendChild(item);
  });
}

/**
 * Creates a new blank lecture note
 */
async function createNewNote() {
  if (!state.activeNotebookId) return;

  // Flush any pending changes to current note
  await flushActiveNoteSave();

  const newNote = {
    id: 'note_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
    notebookId: state.activeNotebookId,
    title: 'Untitled Lecture Note',
    content: '',
    summary: '',
    bullets: [],
    flashcards: [],
    summaryLength: 'medium',
    wordCount: 0,
    createdAt: Date.now(),
    updatedAt: Date.now()
  };

  await dbPut(STORES.NOTES, newNote);
  await reloadNotesForActiveNotebook();
  selectNote(newNote.id);

  // Focus the title input for fast entry
  setTimeout(() => {
    noteTitleInput.focus();
    noteTitleInput.select();
  }, 100);
}

/**
 * Loads a selected note into the left and right workspace panels
 */
async function selectNote(noteId, forceReload = false) {
  // If clicking already active note, do nothing unless forced
  if (!forceReload && state.activeNoteId === noteId && state.activeNote) return;

  // Save current note before switching
  if (!forceReload) {
    await flushActiveNoteSave();
  }

  const note = await dbGet(STORES.NOTES, noteId);
  if (!note) return;

  state.activeNoteId = note.id;
  state.activeNote = note;
  localStorage.setItem(STORAGE_KEYS.ACTIVE_NOTE, note.id);

  // Update active style in sidebar
  const items = notesListContainer.querySelectorAll('.note-item');
  items.forEach(el => {
    if (el.getAttribute('data-id') === note.id) {
      el.classList.add('active');
    } else {
      el.classList.remove('active');
    }
  });

  // Populate Left Panel (Input)
  noteTitleInput.value = note.title || '';
  notesInput.value = note.content || '';
  summaryLengthSelect.value = note.summaryLength || 'medium';
  updateLiveCounters();
  updateMarkdownPreview();
  renderNoteTags(note.tags || []);

  // Populate Right Panel (Summary, Key Points, Flashcards, Quiz)
  if (note.summary && note.summary.trim().length > 0) {
    const originalWords = note.wordCount || calculateWordCount(note.content);
    renderSummaryOutput(note.summary, originalWords, note.modelTag || '⚡ Generated via Transformers.js (DistilBART)');
    renderKeyPointsOutput(note.bullets || []);
    renderFlashcardsOutput(note.flashcards || []);
    renderQuiz(note.quiz || []);
  } else {
    // Show empty states
    renderSummaryOutput('', 0);
    renderKeyPointsOutput([]);
    // Custom flashcards may still exist even without an AI summary
    renderFlashcardsOutput(note.flashcards || []);

    emptyQuizState.classList.remove('hidden');
    activeQuizContent.classList.add('hidden');
    quizQuestionsContainer.innerHTML = '';
    quizCountBadge.textContent = '0';
    quizScoreText.textContent = 'Score: 0 / 0 (0%)';
  }
}

/**
 * Deletes a note by ID with confirmation
 */
async function deleteNote(noteId) {
  const noteToDelete = state.notes.find(n => n.id === noteId);
  const confirmMsg = `Delete "${noteToDelete?.title || 'this note'}"?`;

  if (confirm(confirmMsg)) {
    await dbDelete(STORES.NOTES, noteId);

    if (state.activeNoteId === noteId) {
      state.activeNoteId = null;
      state.activeNote = null;
    }

    await reloadNotesForActiveNotebook();
  }
}

// ============================================================================
// 8. REAL-TIME AUTO-SAVE & INPUT TRACKING
// ============================================================================

/**
 * Debounced auto-save function called on every input stroke
 */
function handleNoteInput() {
  updateLiveCounters();
  updateMarkdownPreview();

  if (!state.activeNote) return;

  saveStatusIndicator.textContent = 'Saving...';
  saveStatusIndicator.style.opacity = '1';

  clearTimeout(state.autoSaveTimer);
  state.autoSaveTimer = setTimeout(async () => {
    await flushActiveNoteSave();
  }, 400);
}

/**
 * Saves current active note fields into IndexedDB and updates sidebar preview
 */
async function flushActiveNoteSave() {
  if (!state.activeNote || !state.activeNoteId) return;

  const currentTitle = noteTitleInput.value.trim() || 'Untitled Lecture Note';
  const currentContent = notesInput.value;
  const wordCount = calculateWordCount(currentContent);

  state.activeNote.title = currentTitle;
  state.activeNote.content = currentContent;
  state.activeNote.wordCount = wordCount;
  state.activeNote.summaryLength = summaryLengthSelect.value;
  state.activeNote.tags = state.activeNote.tags || [];
  state.activeNote.updatedAt = Date.now();

  await dbPut(STORES.NOTES, state.activeNote);

  saveStatusIndicator.textContent = 'Saved in IndexedDB ✓';

  // Fast inline update of active note card in sidebar without full re-render
  const activeCard = notesListContainer.querySelector(`.note-item[data-id="${state.activeNote.id}"]`);
  if (activeCard) {
    const titleEl = activeCard.querySelector('.note-item-title');
    const snippetEl = activeCard.querySelector('.note-item-snippet');
    const metaTagEl = activeCard.querySelector('.note-item-meta-tag');
    if (titleEl) titleEl.textContent = currentTitle;
    if (snippetEl) {
      snippetEl.textContent = currentContent 
        ? currentContent.substring(0, 55).replace(/\n/g, ' ') + (currentContent.length > 55 ? '...' : '') 
        : 'Empty note...';
    }
    if (metaTagEl) metaTagEl.textContent = `${wordCount} words`;
  }
}

function updateLiveCounters() {
  const text = notesInput.value;
  const chars = text.length;
  const words = calculateWordCount(text);
  const readTimeMin = Math.max(1, Math.ceil(words / 200));

  wordCountEl.textContent = words.toLocaleString();
  charCountEl.textContent = chars.toLocaleString();
  readTimeEl.textContent = words > 0 ? `${readTimeMin} min read` : '0 min read';
}

function calculateWordCount(str) {
  if (!str) return 0;
  return str.trim() === '' ? 0 : str.trim().split(/\s+/).filter(Boolean).length;
}

// ============================================================================
// 9. CLIENT-SIDE AI SUMMARIZATION, STRUCTURED JSON PROMPT & FALLBACK PARSER
// ============================================================================

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has', 'have',
  'in', 'into', 'is', 'it', 'its', 'of', 'on', 'or', 'that', 'the', 'their',
  'them', 'there', 'these', 'they', 'this', 'to', 'was', 'were', 'which', 'with'
]);

/**
 * Builds a structured JSON prompt requesting three completely distinct outputs:
 * summary (3-5 sentences), keyPoints (5-7 distinct bullets), and flashcards (4-6 Q&A pairs).
 */
function buildStructuredStudyPrompt(notesText, lengthMode = 'medium') {
  const cleanNotes = String(notesText || '').trim();
  const sentenceTarget = lengthMode === 'short' ? '3 sentences' : lengthMode === 'detailed' ? '4-5 sentences' : '3-5 sentences';
  return [
    'You are an expert study assistant. Analyze the uploaded notes below and return ONLY valid JSON with no markdown fences and no duplicate text across sections:',
    '{',
    `  "summary": "One cohesive ${sentenceTarget} overview paragraph synthesizing the big picture.",`,
    '  "keyPoints": ["5 to 7 distinct, scannable facts, definitions, or formulas that do NOT repeat the summary paragraph"],',
    '  "flashcards": [{ "question": "Specific active-recall question", "answer": "Concise direct answer" }] // 4 to 6 items',
    '}',
    '',
    'Notes:',
    cleanNotes
  ].join('\n');
}

/**
 * Normalizes text into significant tokens for similarity/deduplication checks.
 */
function normalizeOverlapTokens(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length > 2 && !STOPWORDS.has(w));
}

/**
 * Computes lexical overlap (containment ratio) between two strings in [0, 1].
 */
function computeTextOverlap(textA, textB) {
  const tokensA = normalizeOverlapTokens(textA);
  const tokensB = normalizeOverlapTokens(textB);
  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let shared = 0;
  setA.forEach(tok => { if (setB.has(tok)) shared++; });
  return shared / Math.min(setA.size, setB.size);
}

/**
 * Splits raw notes into clean candidate statements while stripping metadata/slide markers.
 */
function extractCandidateStatements(rawText) {
  if (!rawText) return [];
  const lines = String(rawText)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .filter(l => !/^\[(?:slide|page)[^\]]*\]$/i.test(l))
    .filter(l => !/^(course|topic|date|author|instructor)\s*:/i.test(l) || l.length > 55)
    .map(l => l.replace(/^#{1,6}\s+/, '').replace(/^[-*•]\s+/, '').replace(/^\d+[.)]\s+/, '').trim());

  const statements = [];
  lines.forEach(line => {
    const parts = line.split(/(?<=[.?!])\s+(?=[A-Z0-9(\["'])/);
    parts.forEach(part => {
      const clean = part.replace(/\s+/g, ' ').trim();
      if (clean.length >= 12) statements.push(clean);
    });
  });

  // Deduplicate exact strings preserving order
  return [...new Set(statements)];
}

/**
 * Attempts to parse a structured JSON response from an LLM (supporting ```json fences).
 */
function tryParseStructuredStudyJson(rawOutput) {
  if (!rawOutput || typeof rawOutput !== 'string') return null;
  let cleaned = rawOutput.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();

  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace <= firstBrace) return null;

  try {
    const parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    if (!parsed || typeof parsed !== 'object') return null;

    const summary = typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
    const keyPoints = Array.isArray(parsed.keyPoints)
      ? parsed.keyPoints.map(p => String(p || '').trim()).filter(Boolean)
      : [];
    const flashcards = Array.isArray(parsed.flashcards)
      ? parsed.flashcards
        .filter(c => c && typeof c === 'object' && c.question && c.answer)
        .map(c => ({ question: String(c.question).trim(), answer: String(c.answer).trim() }))
      : [];

    if (!summary && keyPoints.length === 0 && flashcards.length === 0) return null;
    return { summary, keyPoints, flashcards };
  } catch (_) {
    return null;
  }
}

/**
 * Cleans LLM prose or synthesizes a cohesive 3-5 sentence overview paragraph.
 */
function buildDistinctSummary(llmSummaryText, rawNotesText) {
  const cleanLlm = String(llmSummaryText || '').replace(/\s+/g, ' ').trim();
  const llmSentences = cleanLlm
    ? cleanLlm
      .split(/(?<=[.?!])\s+/)
      .map(s => s.trim())
      .filter(s => s.length > 12 && /[.?!]$/.test(s))
    : [];

  const chosen = llmSentences.slice(0, 5);
  const rawCandidates = extractCandidateStatements(rawNotesText);

  // If the model returned < 3 complete sentences (or failed offline), supplement from raw notes
  if (chosen.length < 3 && rawCandidates.length > 0) {
    // Prefer high-level overview sentences (first sentence of paragraphs/document + broad framing)
    for (const cand of rawCandidates) {
      if (chosen.length >= 4) break;
      const formatted = /[.?!]$/.test(cand) ? cand : `${cand}.`;
      const overlaps = chosen.some(existing => computeTextOverlap(existing, formatted) >= 0.6);
      if (!overlaps) {
        chosen.push(formatted);
      }
    }
  }

  if (chosen.length === 0 && cleanLlm) {
    return /[.?!]$/.test(cleanLlm) ? cleanLlm : `${cleanLlm}.`;
  }
  if (chosen.length === 0 && rawNotesText.trim()) {
    const fallback = rawNotesText.trim().replace(/\s+/g, ' ');
    return /[.?!]$/.test(fallback) ? fallback : `${fallback}.`;
  }

  return chosen.slice(0, 5).join(' ');
}

/**
 * Condenses a raw statement into a crisp, scannable bullet point (fact/definition/formula).
 */
function formatScannableKeyPoint(statement) {
  let text = String(statement || '').replace(/\s+/g, ' ').trim();
  // Strip introductory filler to differentiate phrasing from summary prose
  text = text.replace(/^(additionally|furthermore|moreover|in addition|however|specifically|notably|for example|in summary|overall),?\s+/i, '');

  // If very long, trim trailing secondary clause after semicolon or ", which"
  if (text.length > 155) {
    const semiIdx = text.indexOf(';');
    if (semiIdx > 45 && semiIdx < 145) {
      text = text.slice(0, semiIdx).trim();
    } else {
      const whichIdx = text.search(/,\s+(?:which|whereas|while)\s+/i);
      if (whichIdx > 45 && whichIdx < 145) {
        text = text.slice(0, whichIdx).trim();
      }
    }
  }

  text = text.charAt(0).toUpperCase() + text.slice(1);
  return /[.?!)]$/.test(text) ? text : `${text}.`;
}

/**
 * Fallback JavaScript parser: extracts 5-7 distinct, scannable bullet points
 * (facts, definitions, formulas) from raw notes that do NOT repeat the summary.
 */
function extractDistinctKeyPoints(rawNotesText, summaryText) {
  const summarySentences = String(summaryText || '')
    .split(/(?<=[.?!])\s+/)
    .map(s => s.trim())
    .filter(Boolean);

  const rawStatements = extractCandidateStatements(rawNotesText);

  // Also split compound clauses (e.g. semicolon or ", and " or ":") for dense notes
  const atomicCandidates = [...rawStatements];
  rawStatements.forEach(stmt => {
    if (stmt.includes(';')) {
      stmt.split(';').map(p => p.trim()).filter(p => p.length >= 14).forEach(p => atomicCandidates.push(p));
    }
    const colonParts = stmt.match(/^([^:]{3,40}):\s+(.{14,})$/);
    if (colonParts) {
      atomicCandidates.push(`${colonParts[1].trim()} — ${colonParts[2].trim()}`);
    }
  });

  const uniqueCandidates = [...new Set(atomicCandidates)];

  const scored = uniqueCandidates.map((cand, idx) => {
    const maxSummaryOverlap = summarySentences.reduce(
      (max, sSent) => Math.max(max, computeTextOverlap(cand, sSent)),
      computeTextOverlap(cand, summaryText)
    );

    let score = 0;
    // Strong reward for formulas, equations, symbols, and numbers
    if (/[=≈≠≤≥∑∫→^]|O\([^)]+\)|\d+%|\d+\s*(ms|hz|khz|mb|gb|min|sec|deg|k|v|a|w)\b/i.test(cand)) score += 4;
    // Reward for explicit definitions, acronyms, and colon-labeled facts
    if (/\b(is defined as|refers to|means|consists of|known as|stands for)\b|\([A-Z]{2,}\)|—|:\s/.test(cand)) score += 3;
    // Reward for rules, mechanisms, and causal relationships
    if (/\b(because|prevents|requires|computes|produces|transforms|converts|without|whereas|unlike)\b/i.test(cand)) score += 2;
    // Reward scannable length (6 to 26 words)
    const wc = calculateWordCount(cand);
    if (wc >= 6 && wc <= 26) score += 2;
    // Heavy penalty for overlapping with summary sentences
    if (maxSummaryOverlap >= 0.5) score -= 10;
    else if (maxSummaryOverlap >= 0.35) score -= 3;

    return { cand, score, maxSummaryOverlap, idx };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);

  const selected = [];
  // First pass: strictly non-overlapping with summary (< 0.50 overlap) and with each other (< 0.55)
  for (const item of scored) {
    if (selected.length >= 7) break;
    if (item.maxSummaryOverlap >= 0.5) continue;
    const formatted = formatScannableKeyPoint(item.cand);
    const dup = selected.some(existing => computeTextOverlap(existing, formatted) >= 0.55);
    if (!dup) selected.push(formatted);
  }

  // Second pass if short note yielded < 5 bullets: derive condensed fact tags from remaining clauses
  if (selected.length < 5) {
    const extraClauses = String(rawNotesText || '')
      .split(/[;\n]+|,\s+(?:and|while|whereas|because)\s+|\s+—\s+/i)
      .map(s => s.replace(/^[-*•#\d.)\s]+/, '').trim())
      .filter(s => s.length >= 12);

    for (const clause of extraClauses) {
      if (selected.length >= 5) break;
      const formatted = formatScannableKeyPoint(clause);
      const dupSelf = selected.some(existing => computeTextOverlap(existing, formatted) >= 0.65);
      const exactInSummary = summarySentences.some(s => s.toLowerCase() === formatted.toLowerCase());
      if (!dupSelf && !exactInSummary) {
        selected.push(formatted);
      }
    }
  }

  return selected.slice(0, 7);
}

/**
 * Extracts a concise Q&A pair from a statement using pattern heuristics so flashcards
 * are never verbatim copies of the summary or key points.
 */
function synthesizeQuestionAnswerFromStatement(stmt, index) {
  const clean = String(stmt || '').replace(/\s+/g, ' ').replace(/[.]+$/, '').trim();
  if (!clean) return null;

  // 1. Formula / Equation pattern
  const formulaMatch = clean.match(/^(.{3,45}?)\s+(?:is|equals|given by|formula|defined as)\s+([A-Za-z0-9_()+\-*/^=<>.,\s]{2,40}=.{1,40})$/i)
    || clean.match(/^([A-Za-z0-9_()+\-*/^]+\s*=\s*[^,;]{2,45})(?:\s+(?:where|which|for)\s+(.*))?$/i);
  if (formulaMatch) {
    const left = formulaMatch[1].trim();
    const right = (formulaMatch[2] || '').trim();
    if (left.includes('=')) {
      return {
        question: `What does the equation "${left}" represent?`,
        answer: right ? right.charAt(0).toUpperCase() + right.slice(1) : left
      };
    }
    return {
      question: `What is the formula for ${left}?`,
      answer: right
    };
  }

  // 2. Acronym / Definition pattern: "Artificial Neural Networks (ANNs) are ..."
  const acronymMatch = clean.match(/^([A-Z][A-Za-z0-9\s-]{2,45})\s*\(([A-Z]{2,8}s?)\)\s+(?:is|are|refers to|means)\s+(.+)$/i);
  if (acronymMatch) {
    const fullName = acronymMatch[1].trim();
    const acronym = acronymMatch[2].trim();
    const rest = acronymMatch[3].trim();
    return {
      question: `What does ${acronym} stand for, and what is its core definition?`,
      answer: `${fullName} — ${rest.charAt(0).toLowerCase()}${rest.slice(1)}.`
    };
  }

  // 3. Enumeration / Components pattern: "X consist(s) of A, B, and C"
  const compMatch = clean.match(/^([^.,:;]{3,50}?)\s+(?:consists? of|comprises?|includes?|contains?)\s+(.+)$/i);
  if (compMatch) {
    return {
      question: `What are the key components of ${compMatch[1].trim()}?`,
      answer: compMatch[2].trim().replace(/^(.)/, c => c.toUpperCase()) + '.'
    };
  }

  // 4. Causal / Purpose ("Why") pattern
  const whyMatch = clean.match(/^([^.,:;]{3,55}?)\s+(?:is|are)\s+(?:crucial|important|essential|used|needed|designed)\s+(?:because|to|for)\s+(.+)$/i)
    || clean.match(/^(.{8,70}?)\s+because\s+(.+)$/i);
  if (whyMatch) {
    return {
      question: `Why is ${whyMatch[1].trim().replace(/\b(?:is|are)\b.*$/i, '').trim()} necessary?`,
      answer: whyMatch[2].trim().replace(/^(.)/, c => c.toUpperCase()) + '.'
    };
  }

  // 5. Mechanism / Definition pattern: "Subject (is defined as | enables | computes | updates | ...) Predicate"
  const defMatch = clean.match(/^([^.,:;]{3,55}?)\s+(is defined as|refers to|is a|is an|are|enables|allows|computes|updates|measures|prevents|converts|uses)\s+(.+)$/i);
  if (defMatch) {
    const subject = defMatch[1].trim();
    const verb = defMatch[2].trim().toLowerCase();
    const predicate = defMatch[3].trim();
    const question = /^(is |are |refers)/.test(verb)
      ? `What is ${subject}?`
      : `What role does ${subject} perform?`;
    const answer = /^(is defined as|refers to|is a|is an|are)$/.test(verb)
      ? predicate.replace(/^(.)/, c => c.toUpperCase()) + '.'
      : `${verb.charAt(0).toUpperCase() + verb.slice(1)} ${predicate}.`;
    return { question, answer };
  }

  // 6. General Concept Extraction fallback (split subject/topic vs detail)
  const words = clean.split(/\s+/);
  const splitAt = Math.min(4, Math.max(2, Math.floor(words.length / 3)));
  const topicAnchor = words.slice(0, splitAt).join(' ').replace(/[,:;]+$/, '');
  const detail = words.slice(splitAt).join(' ');
  return {
    question: `How does "${topicAnchor}" relate to this topic (#${index + 1})?`,
    answer: detail ? detail.charAt(0).toUpperCase() + detail.slice(1) + '.' : clean + '.'
  };
}

/**
 * Fallback JavaScript parser: generates 4-6 distinct Question-and-Answer flashcards
 * with SM-2 metadata, avoiding verbatim duplication of summary and keyPoints.
 */
function generateDistinctFlashcards(rawNotesText, summaryText, keyPoints) {
  const candidates = extractCandidateStatements(rawNotesText);
  const pool = candidates.length > 0 ? candidates : (keyPoints || []);
  const cards = [];
  const usedAnswers = new Set((keyPoints || []).map(p => p.toLowerCase()));

  // Prioritize statements that are NOT already verbatim keyPoints or summary sentences
  const sortedPool = [...pool].sort((a, b) => {
    const aOverlap = computeTextOverlap(a, summaryText);
    const bOverlap = computeTextOverlap(b, summaryText);
    return aOverlap - bOverlap;
  });

  for (let i = 0; i < sortedPool.length && cards.length < 6; i++) {
    const qa = synthesizeQuestionAnswerFromStatement(sortedPool[i], cards.length);
    if (!qa || !qa.question || !qa.answer) continue;

    const dupQ = cards.some(c => computeTextOverlap(c.question, qa.question) >= 0.75);
    const dupA = cards.some(c => computeTextOverlap(c.answer, qa.answer) >= 0.75);
    if (dupQ || dupA) continue;

    // Ensure answer isn't identical verbatim string to a bullet point
    if (usedAnswers.has(qa.answer.toLowerCase()) && sortedPool.length > cards.length + 2) {
      continue;
    }

    cards.push({
      id: cards.length + 1,
      question: qa.question,
      answer: qa.answer,
      easeFactor: 2.5,
      interval: 1,
      repetitions: 0,
      nextReviewDate: Date.now(),
      lastReviewed: null
    });
  }

  // Ensure at least 4 cards when source notes contain multiple concepts
  if (cards.length < 4 && (keyPoints || []).length > 0) {
    for (let i = 0; i < keyPoints.length && cards.length < 4; i++) {
      const qa = synthesizeQuestionAnswerFromStatement(keyPoints[i], cards.length);
      if (!qa) continue;
      const dupQ = cards.some(c => c.question === qa.question);
      if (!dupQ) {
        cards.push({
          id: cards.length + 1,
          question: qa.question,
          answer: qa.answer,
          easeFactor: 2.5,
          interval: 1,
          repetitions: 0,
          nextReviewDate: Date.now(),
          lastReviewed: null
        });
      }
    }
  }

  return cards.slice(0, 6);
}

/**
 * Parses structured LLM JSON output if present; otherwise falls back to the
 * JavaScript extractor so Summary, Key Points, and Flashcards are always distinct.
 */
function parseStructuredStudyResponse(rawOutput, rawNotesText) {
  const parsedJson = tryParseStructuredStudyJson(rawOutput);

  const summary = parsedJson && parsedJson.summary
    ? buildDistinctSummary(parsedJson.summary, rawNotesText)
    : buildDistinctSummary(rawOutput, rawNotesText);

  let keyPoints = [];
  if (parsedJson && parsedJson.keyPoints.length >= 3) {
    keyPoints = parsedJson.keyPoints
      .filter(pt => computeTextOverlap(pt, summary) < 0.65)
      .slice(0, 7);
  }
  if (keyPoints.length < 5) {
    const fallbackPoints = extractDistinctKeyPoints(rawNotesText, summary);
    fallbackPoints.forEach(pt => {
      if (keyPoints.length < 7 && !keyPoints.some(existing => computeTextOverlap(existing, pt) >= 0.6)) {
        keyPoints.push(pt);
      }
    });
  }

  let flashcards = [];
  if (parsedJson && parsedJson.flashcards.length >= 3) {
    flashcards = parsedJson.flashcards.slice(0, 6).map((c, idx) => ({
      id: idx + 1,
      question: c.question,
      answer: c.answer,
      easeFactor: 2.5,
      interval: 1,
      repetitions: 0,
      nextReviewDate: Date.now(),
      lastReviewed: null
    }));
  } else {
    flashcards = generateDistinctFlashcards(rawNotesText, summary, keyPoints);
  }

  return {
    summary,
    keyPoints: keyPoints.slice(0, 7),
    flashcards: flashcards.slice(0, 6),
    usedStructuredJson: Boolean(parsedJson)
  };
}

/**
 * Triggers the AI processing pipeline (automatically on file upload or via manual button).
 */
function triggerSummarization(overrideText = null, { autoTriggered = false } = {}) {
  const text = (typeof overrideText === 'string' ? overrideText : notesInput.value).trim();
  const words = calculateWordCount(text);

  if (words < 3) {
    if (!autoTriggered) {
      showToast('Please add some notes first.', 'info');
      notesInput.focus();
    }
    return;
  }

  // Ensure all three independent output sections are visible immediately
  if (autoTriggered && tabAllOutputs) {
    switchTab(tabAllOutputs);
  }

  // Token boundary options (tuned for cohesive 3-5 sentence overview paragraph)
  const lengthMode = summaryLengthSelect ? summaryLengthSelect.value : 'medium';
  let tokenOptions = { maxTokens: 175, minTokens: 70 };

  if (lengthMode === 'short') {
    tokenOptions = { maxTokens: 110, minTokens: 50 };
  } else if (lengthMode === 'detailed') {
    tokenOptions = { maxTokens: 230, minTokens: 90 };
  }

  const structuredPrompt = buildStructuredStudyPrompt(text, lengthMode);

  state.isSummarizing = true;
  summarizeBtn.disabled = true;
  summarizeBtnText.textContent = 'Generating Study Pack...';

  if (aiGeneratingBanner) {
    aiGeneratingBanner.classList.remove('hidden');
    aiGeneratingTitle.textContent = autoTriggered
      ? 'File Uploaded — Generating Summary, Key Points & Flashcards...'
      : 'Generating Summary, Key Points & Flashcards...';
    aiGeneratingSubtitle.textContent = 'Extracting three completely distinct study sections from your notes.';
  }

  // Show shimmer skeletons in each section
  {
    const _summarySkeleton = document.getElementById('summarySkeleton');
    const _keyPointsSkeleton = document.getElementById('keyPointsSkeleton');
    const _flashcardsSkeleton = document.getElementById('flashcardsSkeleton');
    const _emptySummaryState = document.getElementById('emptySummaryState');
    const _emptyBulletsState = document.getElementById('emptyBulletsState');
    const _emptyFlashcardsState = document.getElementById('emptyFlashcardsState');
    const _activeSummaryContent = document.getElementById('activeSummaryContent');
    const _activeBulletsContent = document.getElementById('activeBulletsContent');
    const _activeFlashcardsContent = document.getElementById('activeFlashcardsContent');

    if (_summarySkeleton) { _summarySkeleton.classList.remove('hidden'); if (_emptySummaryState) _emptySummaryState.classList.add('hidden'); if (_activeSummaryContent) _activeSummaryContent.classList.add('hidden'); }
    if (_keyPointsSkeleton) { _keyPointsSkeleton.classList.remove('hidden'); if (_emptyBulletsState) _emptyBulletsState.classList.add('hidden'); if (_activeBulletsContent) _activeBulletsContent.classList.add('hidden'); }
    if (_flashcardsSkeleton) { _flashcardsSkeleton.classList.remove('hidden'); if (_emptyFlashcardsState) _emptyFlashcardsState.classList.add('hidden'); if (_activeFlashcardsContent) _activeFlashcardsContent.classList.add('hidden'); }
  }

  if (!aiWorker) {
    handleGenerationComplete({ summary: '', rawOutput: '', isFallback: true });
    return;
  }

  aiWorker.postMessage({
    action: 'summarize',
    text: text,
    prompt: structuredPrompt,
    options: tokenOptions
  });
}

/**
 * Handles completed LLM / fallback output and renders each section independently into:
 * #summaryOutput, #keyPointsOutput, and #flashcardsOutput.
 */
async function handleGenerationComplete(payload) {
  state.isSummarizing = false;
  summarizeBtn.disabled = false;
  summarizeBtnText.textContent = 'Summarize Notes';
  summarizeBtn.style.opacity = '1';
  modelProgressContainer.classList.add('hidden');
  if (aiGeneratingBanner) aiGeneratingBanner.classList.add('hidden');

  // Hide skeletons
  {
    const _summarySkeleton = document.getElementById('summarySkeleton');
    const _keyPointsSkeleton = document.getElementById('keyPointsSkeleton');
    const _flashcardsSkeleton = document.getElementById('flashcardsSkeleton');
    if (_summarySkeleton) _summarySkeleton.classList.add('hidden');
    if (_keyPointsSkeleton) _keyPointsSkeleton.classList.add('hidden');
    if (_flashcardsSkeleton) _flashcardsSkeleton.classList.add('hidden');
  }

  const rawOutput = typeof payload === 'string' ? payload : (payload?.rawOutput || payload?.summary || '');
  const isFallback = Boolean(typeof payload === 'object' && payload?.isFallback);
  const rawNotesText = notesInput.value || '';

  const structured = parseStructuredStudyResponse(rawOutput, rawNotesText);
  const summaryText = structured.summary || 'No summary could be generated. Please upload a notes file with readable text.';
  const bulletPoints = structured.keyPoints;
  const flashcards = structured.flashcards;

  const modelLabel = structured.usedStructuredJson
    ? '⚡ Structured LLM JSON Output'
    : isFallback
      ? '⚡ Local Extractive Study Engine'
      : '⚡ Generated via Transformers.js (DistilBART + Concept Parser)';

  // 1. Render Summary into dedicated #summaryOutput
  const originalWords = calculateWordCount(rawNotesText);
  renderSummaryOutput(summaryText, originalWords, modelLabel);

  // 2. Render Key Points into dedicated #keyPointsOutput
  renderKeyPointsOutput(bulletPoints);

  // 3. Render Interactive Flashcards into dedicated #flashcardsOutput
  renderFlashcardsOutput(flashcards);

  // 4. Generate and Render Practice Quiz
  const quiz = generateQuizQuestions(summaryText, bulletPoints, rawNotesText);
  renderQuiz(quiz);

  // 5. Save directly into Active Note in IndexedDB
  if (state.activeNote) {
    state.activeNote.summary = summaryText;
    state.activeNote.bullets = bulletPoints;
    state.activeNote.flashcards = flashcards;
    state.activeNote.quiz = quiz;
    state.activeNote.modelTag = modelLabel;
    state.activeNote.summaryLength = summaryLengthSelect.value;
    state.activeNote.updatedAt = Date.now();
    await dbPut(STORES.NOTES, state.activeNote);
    saveStatusIndicator.textContent = 'Saved in IndexedDB ✓';
    await rebuildReviewQueue();
    showToast('Study pack generated! Summary, Key Points & Flashcards ready.', 'success');
  }
}

/**
 * Renders the cohesive overview paragraph directly into #summaryOutput.
 */
function renderSummaryOutput(summaryText, originalWords = 0, modelTagText = '⚡ Generated via Transformers.js (DistilBART)') {
  if (!summaryText || !summaryText.trim()) {
    emptySummaryState.classList.remove('hidden');
    activeSummaryContent.classList.add('hidden');
    summaryOutput.textContent = '';
    return;
  }

  emptySummaryState.classList.add('hidden');
  activeSummaryContent.classList.remove('hidden');
  summaryOutput.textContent = summaryText;

  if (summaryModelTag) {
    summaryModelTag.textContent = modelTagText;
  }

  const summaryWords = calculateWordCount(summaryText);
  if (originalWords > 0) {
    const savedPercent = Math.max(0, Math.round((1 - (summaryWords / originalWords)) * 100));
    compressionRatio.textContent = `${savedPercent}% condensed (${summaryWords} words vs ${originalWords} original)`;
  } else {
    compressionRatio.textContent = `${summaryWords} words`;
  }
}

/**
 * Legacy helper alias retained for compatibility.
 */
function extractBulletPoints(summaryText) {
  return extractDistinctKeyPoints(notesInput?.value || summaryText, summaryText);
}

/**
 * Highlights lead terms and formula-like patterns inside a key point bullet.
 * Input is escaped first; all wraps operate on the escaped string.
 */
function highlightBulletText(text) {
  let escaped = escapeHtml(text);
  // Highlight multi-word lead terms preceding a definition marker
  escaped = escaped.replace(/\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)(?=\s*[:—]|\s+is\s|\s+are\s|\s+–)/g, '<span class="bullet-lead">$1</span>');
  // Wrap formula-like patterns
  escaped = escaped.replace(/\b([A-Za-z_]\([^)]{1,20}\)\s*=\s*[^\s,;]{1,30}|O\([^)]+\)|\d+(?:\.\d+)?%|\d+(?:\.\d+)?\s*(?:ms|Hz|kHz|MB|GB|KB))\b/gi, '<span class="formula-pill">$1</span>');
  return escaped;
}

/**
 * Renders 5-7 distinct bullet takeaways directly into #keyPointsOutput.
 */
function renderKeyPointsOutput(bullets) {
  if (keyPointsCountBadge) {
    keyPointsCountBadge.textContent = bullets ? bullets.length : 0;
  }

  if (!bullets || bullets.length === 0) {
    emptyBulletsState.classList.remove('hidden');
    activeBulletsContent.classList.add('hidden');
    keyPointsOutput.innerHTML = '';
    return;
  }

  emptyBulletsState.classList.add('hidden');
  activeBulletsContent.classList.remove('hidden');
  keyPointsOutput.innerHTML = '';

  bullets.forEach((point, index) => {
    const li = document.createElement('li');
    li.className = 'study-bullet-item';
    li.innerHTML = `
      <span class="bullet-number">${index + 1}</span>
      <div class="bullet-text">${highlightBulletText(point)}</div>
    `;
    keyPointsOutput.appendChild(li);
  });
}

function renderBulletPoints(bullets) {
  renderKeyPointsOutput(bullets);
}

/**
 * Legacy helper alias retained for compatibility.
 */
function generateFlashcards(summaryText, bullets) {
  return generateDistinctFlashcards(notesInput?.value || '', summaryText, bullets);
}

/**
 * Detects the category of a flashcard for the category pill.
 */
function detectCardCategory(card) {
  const combined = (card.question || '') + ' ' + (card.answer || '');
  if (/formula|equation|f\(|=\s*[A-Za-z0-9]|∑|∫|\(x\)|derivative|integral|algorithm/i.test(combined)) return { label: 'Formula', cls: 'pill-formula' };
  if (/what is|define|definition|refers to|stand for|means/i.test(card.question)) return { label: 'Definition', cls: 'pill-definition' };
  if (/why|reason|purpose|benefit|important|advantage/i.test(card.question)) return { label: 'Why', cls: 'pill-why' };
  return { label: 'Process', cls: 'pill-process' };
}

/**
 * Renders 4-6 interactive flip cards directly into #flashcardsOutput.
 */
function renderFlashcardsOutput(cards) {
  flashcardCountBadge.textContent = cards ? cards.length : 0;

  if (!cards || cards.length === 0) {
    emptyFlashcardsState.classList.remove('hidden');
    activeFlashcardsContent.classList.add('hidden');
    flashcardsOutput.innerHTML = '';
    return;
  }

  emptyFlashcardsState.classList.add('hidden');
  activeFlashcardsContent.classList.remove('hidden');

  // Add/update progress row
  let progressRow = activeFlashcardsContent.querySelector('.flashcards-progress-row');
  if (!progressRow) {
    progressRow = document.createElement('div');
    progressRow.className = 'flashcards-progress-row';
    progressRow.innerHTML = `<span id="fcFlippedCount">0 / ${cards.length} flipped</span><div class="flashcards-progress-bar"><div class="flashcards-progress-fill" id="fcProgressFill" style="width:0%"></div></div>`;
    activeFlashcardsContent.insertBefore(progressRow, flashcardsOutput);
  } else {
    const countEl = progressRow.querySelector('#fcFlippedCount');
    const fillEl = progressRow.querySelector('#fcProgressFill');
    if (countEl) countEl.textContent = `0 / ${cards.length} flipped`;
    if (fillEl) fillEl.style.width = '0%';
  }
  let flippedCount = 0;

  flashcardsOutput.innerHTML = '';

  cards.forEach((card, index) => {
    const cat = detectCardCategory(card);
    const cardEl = document.createElement('div');
    cardEl.className = 'flashcard';
    cardEl.setAttribute('role', 'button');
    cardEl.setAttribute('tabindex', '0');
    cardEl.setAttribute('aria-label', `Flashcard ${index + 1}: Click to flip`);

    cardEl.innerHTML = `
      <div class="flashcard-inner">
        <!-- Front Side: Question / Prompt -->
        <div class="flashcard-face flashcard-front">
          <div class="card-header-tag">
            <div style="display:flex;align-items:center;gap:0.4rem;">
              <span class="card-category-pill ${cat.cls}">${cat.label}</span>
              <span>Card ${index + 1}</span>
            </div>
            <div class="card-header-actions">
              <button type="button" class="card-action-btn edit" data-action="edit" title="Edit flashcard" aria-label="Edit flashcard">✎</button>
              <button type="button" class="card-action-btn delete" data-action="delete" title="Delete flashcard" aria-label="Delete flashcard">🗑</button>
            </div>
          </div>
          <div class="card-body-text">
            <strong>${escapeHtml(card.question)}</strong>
          </div>
          <div class="card-footer-tip">Click to flip 🔄</div>
        </div>

        <!-- Back Side: Detailed Answer / Explanation -->
        <div class="flashcard-face flashcard-back">
          <div class="card-header-tag">
            <span>Answer / Insight</span>
            <span class="card-flip-prompt">Click to Flip 🔄</span>
          </div>
          <div class="card-body-text">
            ${escapeHtml(card.answer)}
          </div>
          <div class="card-footer-tip">Active Recall Deck ✓</div>
        </div>
      </div>
    `;

    cardEl.querySelectorAll('.card-action-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const action = btn.getAttribute('data-action');
        if (action === 'edit') {
          openFlashcardEditor(card.id);
        } else if (action === 'delete') {
          deleteFlashcardById(card.id);
        }
      });
    });

    // Click to flip — with progress tracking
    cardEl.addEventListener('click', () => {
      const wasFlipped = cardEl.classList.contains('is-flipped');
      cardEl.classList.toggle('is-flipped');
      if (!wasFlipped) {
        flippedCount++;
      } else {
        flippedCount = Math.max(0, flippedCount - 1);
      }
      const countEl = activeFlashcardsContent.querySelector('#fcFlippedCount');
      const fillEl = activeFlashcardsContent.querySelector('#fcProgressFill');
      if (countEl) countEl.textContent = `${flippedCount} / ${cards.length} flipped`;
      if (fillEl) fillEl.style.width = `${(flippedCount / cards.length) * 100}%`;
    });

    // Keyboard support (Space/Enter)
    cardEl.addEventListener('keydown', (e) => {
      if (e.target.closest('.card-action-btn')) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        cardEl.classList.toggle('is-flipped');
      }
    });

    flashcardsOutput.appendChild(cardEl);
  });
}

function renderFlashcards(cards) {
  renderFlashcardsOutput(cards);
}

// ============================================================================
// 9B. CUSTOM FLASHCARD CRUD & ANKI / CSV EXPORT
// ============================================================================

/**
 * Opens the flashcard modal to create a new card (cardId = null) or edit an existing card.
 */
function openFlashcardEditor(cardId = null) {
  if (!state.activeNote) return;

  state.editingFlashcardId = cardId;
  if (cardId !== null) {
    const existing = (state.activeNote.flashcards || []).find(c => c.id === cardId);
    if (!existing) return;
    flashcardEditorTitle.textContent = '✏️ Edit Flashcard';
    fcEditQuestion.value = existing.question || '';
    fcEditAnswer.value = existing.answer || '';
  } else {
    flashcardEditorTitle.textContent = '➕ Create Custom Flashcard';
    fcEditQuestion.value = '';
    fcEditAnswer.value = '';
  }

  flashcardEditorModal.classList.remove('hidden');
  fcEditQuestion.focus();
}

function closeFlashcardEditor() {
  state.editingFlashcardId = null;
  flashcardEditorModal.classList.add('hidden');
}

/**
 * Persists a newly created or edited flashcard into IndexedDB and refreshes UI + SM-2 queue.
 */
async function saveFlashcardFromModal() {
  if (!state.activeNote) return;

  const question = fcEditQuestion.value.trim();
  const answer = fcEditAnswer.value.trim();
  if (!question || !answer) {
    showToast('Please fill in both question and answer fields.', 'warning');
    return;
  }

  if (!Array.isArray(state.activeNote.flashcards)) {
    state.activeNote.flashcards = [];
  }

  if (state.editingFlashcardId !== null) {
    const idx = state.activeNote.flashcards.findIndex(c => c.id === state.editingFlashcardId);
    if (idx !== -1) {
      state.activeNote.flashcards[idx] = {
        ...state.activeNote.flashcards[idx],
        question,
        answer
      };
    }
  } else {
    const nextId = state.activeNote.flashcards.reduce((max, c) => Math.max(max, Number(c.id) || 0), 0) + 1;
    state.activeNote.flashcards.push({
      id: nextId,
      question,
      answer,
      easeFactor: 2.5,
      interval: 1,
      repetitions: 0,
      nextReviewDate: Date.now(),
      lastReviewed: null
    });
  }

  state.activeNote.updatedAt = Date.now();
  await dbPut(STORES.NOTES, state.activeNote);
  saveStatusIndicator.textContent = 'Saved in IndexedDB ✓';
  renderFlashcards(state.activeNote.flashcards);
  await rebuildReviewQueue();
  closeFlashcardEditor();
}

/**
 * Deletes an individual flashcard from the active note.
 */
async function deleteFlashcardById(cardId) {
  if (!state.activeNote || !Array.isArray(state.activeNote.flashcards)) return;
  if (!confirm('Delete this flashcard?')) return;

  state.activeNote.flashcards = state.activeNote.flashcards.filter(c => c.id !== cardId);
  state.activeNote.updatedAt = Date.now();
  await dbPut(STORES.NOTES, state.activeNote);
  saveStatusIndicator.textContent = 'Saved in IndexedDB ✓';
  renderFlashcards(state.activeNote.flashcards);
  await rebuildReviewQueue();
}

/**
 * Escapes a single CSV field per RFC 4180.
 */
function escapeCsvField(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Formats flashcards into standard RFC-4180 CSV (Question, Answer, Tags).
 */
function formatFlashcardsAsCsv(cards, tags = []) {
  const tagString = (tags || []).join(' ');
  const rows = ['Front,Back,Tags'];
  (cards || []).forEach(card => {
    rows.push([
      escapeCsvField(card.question),
      escapeCsvField(card.answer),
      escapeCsvField(tagString)
    ].join(','));
  });
  return rows.join('\n');
}

/**
 * Formats flashcards into Anki Desktop native tab-delimited import text.
 */
function formatFlashcardsAsAnkiTsv(cards, tags = []) {
  const cleanField = (v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim();
  const tagString = (tags || []).map(t => t.replace(/\s+/g, '_')).join(' ');
  const lines = [
    '#separator:tab',
    '#html:false',
    '#tags column:3'
  ];
  (cards || []).forEach(card => {
    lines.push(`${cleanField(card.question)}\t${cleanField(card.answer)}\t${cleanField(tagString)}`);
  });
  return lines.join('\n');
}

/**
 * Downloads the active note's flashcards in Anki (.txt) or CSV (.csv) format.
 */
function exportFlashcardsDeck(format) {
  if (!state.activeNote || !state.activeNote.flashcards || state.activeNote.flashcards.length === 0) {
    showToast('No flashcards to export yet.', 'info');
    return;
  }

  const baseTitle = (state.activeNote.title || 'StudyBrain_Deck').replace(/[^a-z0-9]/gi, '_');
  const tags = state.activeNote.tags || [];
  const isAnki = format === 'anki';
  const content = isAnki
    ? formatFlashcardsAsAnkiTsv(state.activeNote.flashcards, tags)
    : formatFlashcardsAsCsv(state.activeNote.flashcards, tags);

  const blob = new Blob([content], {
    type: isAnki ? 'text/plain;charset=utf-8' : 'text/csv;charset=utf-8'
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = isAnki ? `${baseTitle}_Anki.txt` : `${baseTitle}_Flashcards.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function toggleFlipAllCards() {
  state.allFlippedState = !state.allFlippedState;
  const cards = flashcardsOutput.querySelectorAll('.flashcard');
  cards.forEach(card => {
    if (state.allFlippedState) {
      card.classList.add('is-flipped');
    } else {
      card.classList.remove('is-flipped');
    }
  });
  flipAllCardsBtn.textContent = state.allFlippedState ? 'Show Questions' : 'Flip All';
}

// ============================================================================
// 10. INTERACTIVE PRACTICE QUIZ (MCQ) GENERATION & LOGIC
// ============================================================================

/**
 * Generates 3-5 high-yield multiple choice exam questions.
 * Designed specifically for critical thinking, scenario analysis, and constraint testing
 * to ensure questions are completely distinct from flashcard definitions.
 */
function generateQuizQuestions(summaryText, bullets, rawNotesText = '') {
  const questions = [];
  const validBullets = (bullets || []).filter(b => b && b.trim().length > 15);
  const rawSentences = (rawNotesText || '')
    .split(/(?<=[.?!])\s+/)
    .map(s => s.trim())
    .filter(s => s.length > 20);

  if (validBullets.length === 0 && rawSentences.length === 0) return [];

  // Combine unique concept statements across summary & raw lecture
  const conceptPool = [...new Set([...validBullets, ...rawSentences])];
  const numQuestions = Math.min(5, Math.max(3, validBullets.length));

  // Pre-defined question formulation strategies
  for (let i = 0; i < numQuestions; i++) {
    const concept = conceptPool[i % conceptPool.length];
    const defMatch = concept.match(/^([^.,:;]+?)\s+(is defined as|refers to|is a|is an|enables|helps|acts as|consists of|empowers)\s+(.*)/i);
    const subject = defMatch ? defMatch[1].trim() : `Concept #${i + 1}`;
    const detail = defMatch ? defMatch[3].trim().replace(/[.]+$/, '') : concept.replace(/[.]+$/, '');

    let stem = '';
    let correctAnswer = '';
    let distractors = [];
    let explanation = '';

    // Cycle through 4 distinct exam-style question types
    const questionType = i % 4;

    switch (questionType) {
      // TYPE 0: Architectural Failure / Consequence Analysis
      case 0:
        stem = `What is the primary architectural consequence or limitation if "${subject}" is absent or omitted?`;
        correctAnswer = `The system loses the ability to ${detail.toLowerCase().replace(/^(to|that|which)\s+/, '')}.`;
        distractors = [
          `The parameter gradients immediately diverge to infinity during initialization.`,
          `The system is forced to store entire matrix computations on remote external servers.`,
          `It causes all intermediate hidden layers to execute without mathematical weights.`
        ];
        explanation = `Correct! According to your lecture notes, "${subject}" is essential because it ${defMatch ? defMatch[2] : 'enables'} ${detail}.`;
        break;

      // TYPE 1: Negative Constraint (Which statement is FALSE / NOT true?)
      case 1:
        stem = `Which of the following statements regarding "${subject}" is INCORRECT based on the lecture material?`;
        correctAnswer = `It operates purely on static, hardcoded lookup tables without dynamic adaptation.`;
        // Use 3 true statements from other concepts as distractors (since the user must pick the false statement!)
        distractors = [
          `It is actively utilized to enhance overall computational accuracy.`,
          `It was designed to address structural bottlenecks in standard implementations.`,
          `It functions as an integral mechanism within the described workflow.`
        ];
        explanation = `Correct! Claiming that "${subject}" relies on static lookup tables is false; your lecture notes explain that it ${detail}.`;
        break;

      // TYPE 2: Operational Mechanism / Process Execution
      case 2:
        stem = `During execution, through what mechanism does "${subject}" achieve its stated objective?`;
        correctAnswer = `By ${detail.toLowerCase().replace(/^(is|to|by|that)\s+/, '')}.`;
        distractors = [
          `By randomly permuting network bias scalars until heuristic threshold criteria are met.`,
          `By circumventing the non-linear transformation boundary via unsupervised clustering.`,
          `By converting continuous action potentials into unquantized biological synapses.`
        ];
        explanation = `Correct! In the lecture notes, "${subject}" functions by ${detail}.`;
        break;

      // TYPE 3: Practical Application & System Motivation
      case 3:
      default:
        stem = `In practical engineering scenarios, what primary technical motivation justifies implementing "${subject}"?`;
        correctAnswer = `It directly facilitates: ${detail.toLowerCase().replace(/^(to|is|that)\s+/, '')}.`;
        distractors = [
          `It completely removes the theoretical requirement for optimization algorithms.`,
          `It guarantees zero loss error regardless of dataset complexity or noise.`,
          `It replaces multi-layer depth with a single collapsed linear transformation.`
        ];
        explanation = `Correct! The primary motivation for "${subject}" is that it ${defMatch ? defMatch[2] : 'empowers'} ${detail}.`;
        break;
    }

    // Combine correct answer and distractors, then shuffle
    const rawOptions = [correctAnswer, distractors[0], distractors[1], distractors[2]];
    const shuffled = rawOptions.slice();
    for (let j = shuffled.length - 1; j > 0; j--) {
      const k = Math.floor(Math.random() * (j + 1));
      [shuffled[j], shuffled[k]] = [shuffled[k], shuffled[j]];
    }

    const correctIndex = shuffled.indexOf(correctAnswer);

    questions.push({
      id: i + 1,
      question: stem,
      options: shuffled,
      correctIndex: correctIndex,
      explanation: explanation,
      userSelectedIndex: null
    });
  }

  return questions;
}

/**
 * Renders the multiple-choice exam questions into the DOM
 */
function renderQuiz(quizData) {
  if (!quizData || quizData.length === 0) {
    emptyQuizState.classList.remove('hidden');
    activeQuizContent.classList.add('hidden');
    quizQuestionsContainer.innerHTML = '';
    quizCountBadge.textContent = '0';
    quizScoreText.textContent = 'Score: 0 / 0 (0%)';
    return;
  }

  emptyQuizState.classList.add('hidden');
  activeQuizContent.classList.remove('hidden');
  quizQuestionsContainer.innerHTML = '';
  quizCountBadge.textContent = quizData.length;

  updateQuizScoreBadge(quizData);

  const prefixes = ['A', 'B', 'C', 'D'];

  quizData.forEach((q, qIndex) => {
    const card = document.createElement('div');
    card.className = 'quiz-card';
    card.setAttribute('data-qid', q.id);

    card.innerHTML = `
      <div class="quiz-question-header">
        <span class="quiz-q-num">${q.id}</span>
        <h4 class="quiz-q-text">${escapeHtml(q.question)}</h4>
      </div>
      <div class="quiz-options-list">
        ${q.options.map((opt, optIndex) => `
          <button type="button" class="quiz-option-btn ${getOptionClass(q, optIndex)}" data-optindex="${optIndex}" ${q.userSelectedIndex !== null ? 'disabled' : ''}>
            <span class="opt-prefix">${prefixes[optIndex]}</span>
            <span class="opt-text">${escapeHtml(opt)}</span>
          </button>
        `).join('')}
      </div>
      <div class="quiz-explanation ${q.userSelectedIndex !== null ? '' : 'hidden'}">
        <strong>💡 Explanation:</strong> ${escapeHtml(q.explanation)}
      </div>
    `;

    // Bind option click handlers
    const optionBtns = card.querySelectorAll('.quiz-option-btn');
    optionBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        const selectedIndex = parseInt(btn.getAttribute('data-optindex'), 10);
        handleQuizAnswer(quizData, qIndex, selectedIndex);
      });
    });

    quizQuestionsContainer.appendChild(card);
  });
}

function getOptionClass(q, optIndex) {
  if (q.userSelectedIndex === null) return '';
  if (optIndex === q.correctIndex) return 'correct';
  if (optIndex === q.userSelectedIndex) return 'incorrect';
  return '';
}

function handleQuizAnswer(quizData, qIndex, selectedIndex) {
  const q = quizData[qIndex];
  if (q.userSelectedIndex !== null) return; // Prevent changing answer

  q.userSelectedIndex = selectedIndex;
  renderQuiz(quizData);

  // Auto-save quiz progress into active note in IndexedDB
  if (state.activeNote) {
    state.activeNote.quiz = quizData;
    dbPut(STORES.NOTES, state.activeNote);
  }
}

function updateQuizScoreBadge(quizData) {
  const answered = quizData.filter(q => q.userSelectedIndex !== null);
  const correct = quizData.filter(q => q.userSelectedIndex === q.correctIndex).length;
  const total = quizData.length;
  const percent = total > 0 ? Math.round((correct / total) * 100) : 0;

  quizScoreText.textContent = `Score: ${correct} / ${total} (${percent}%)`;
}

function handleRetakeQuiz() {
  if (!state.activeNote || !state.activeNote.quiz) return;
  state.activeNote.quiz.forEach(q => {
    q.userSelectedIndex = null;
  });
  renderQuiz(state.activeNote.quiz);
  dbPut(STORES.NOTES, state.activeNote);
}

// ============================================================================
// 10. WORKSPACE BACKUP & RESTORE (PORTABILITY)
// ============================================================================

/**
 * Exports all courses and notes into a portable JSON backup file
 */
async function exportWorkspaceBackup() {
  try {
    const allNotebooks = await dbGetAll(STORES.NOTEBOOKS);
    const allNotes = await dbGetAll(STORES.NOTES);

    const backupPayload = {
      app: 'StudyBrain AI',
      version: 1,
      exportedAt: new Date().toISOString(),
      notebooks: allNotebooks,
      notes: allNotes
    };

    const jsonStr = JSON.stringify(backupPayload, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `StudyBrain_Workspace_Backup_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } catch (err) {
    console.error('Backup export failed:', err);
    showToast('Failed to export workspace backup.', 'error');
  }
}

/**
 * Imports a JSON backup file and restores courses and notes
 */
async function handleRestoreFile(event) {
  const file = event.target.files[0];
  if (!file) return;

  try {
    const text = await file.text();
    const data = JSON.parse(text);

    if (!data.notebooks || !data.notes) {
      showToast('Invalid backup file format.', 'error');
      return;
    }

    if (confirm(`Restore ${data.notebooks.length} courses and ${data.notes.length} notes? This will merge with your current workspace.`)) {
      for (const nb of data.notebooks) {
        await dbPut(STORES.NOTEBOOKS, nb);
      }
      for (const note of data.notes) {
        await dbPut(STORES.NOTES, note);
      }

      showToast('Workspace successfully restored from backup! ✓', 'success');
      await reloadNotebooksList();
    }
  } catch (err) {
    console.error('Restore failed:', err);
    showToast('Failed to restore backup: ' + err.message, 'error');
  } finally {
    event.target.value = ''; // Reset input
  }
}

// ============================================================================
// 11. SIDEBAR COLLAPSE, MODALS & THEME CONTROLLER
// ============================================================================

function toggleSidebar(forceState = null) {
  const isCurrentlyCollapsed = appSidebar.classList.contains('collapsed');
  const shouldCollapse = forceState !== null ? !forceState : !isCurrentlyCollapsed;

  if (shouldCollapse) {
    appSidebar.classList.add('collapsed');
    sidebarBackdrop.classList.add('hidden');
    localStorage.setItem(STORAGE_KEYS.SIDEBAR_COLLAPSED, 'true');
  } else {
    appSidebar.classList.remove('collapsed');
    if (window.innerWidth <= 960) {
      sidebarBackdrop.classList.remove('hidden');
    }
    localStorage.setItem(STORAGE_KEYS.SIDEBAR_COLLAPSED, 'false');
  }
}

function openNotebookModal() {
  notebookNameInput.value = '';
  newNotebookModal.classList.remove('hidden');
  setTimeout(() => notebookNameInput.focus(), 50);
}

function closeNotebookModal() {
  newNotebookModal.classList.add('hidden');
}

function switchTab(clickedBtn) {
  if (!clickedBtn) return;
  const targetId = clickedBtn.getAttribute('data-tab');
  const filterMode = clickedBtn.getAttribute('data-filter');

  tabBtns.forEach(btn => {
    btn.classList.remove('active');
    btn.setAttribute('aria-selected', 'false');
  });

  tabPanes.forEach(pane => {
    pane.classList.remove('active');
  });

  clickedBtn.classList.add('active');
  clickedBtn.setAttribute('aria-selected', 'true');

  const targetPane = document.getElementById(targetId);
  if (targetPane) {
    targetPane.classList.add('active');
  }

  // Filter independent sections inside studyOutputsView when switching between All / Summary / Key Points / Flashcards
  if (targetId === 'studyOutputsView' && summarySection && keyPointsSection && flashcardsSection) {
    const showAll = !filterMode || filterMode === 'all';
    summarySection.classList.toggle('hidden', !showAll && filterMode !== 'summary');
    keyPointsSection.classList.toggle('hidden', !showAll && filterMode !== 'keyPoints');
    flashcardsSection.classList.toggle('hidden', !showAll && filterMode !== 'flashcards');
  }
}

async function copySummaryToClipboard() {
  const summaryText = summaryOutput.textContent;
  if (!summaryText) {
    showToast('No summary to copy yet.', 'info');
    return;
  }

  try {
    await navigator.clipboard.writeText(summaryText);
    showToast('Summary copied to clipboard!', 'success');
    copyBtnText.textContent = 'Copied! ✓';
    copySummaryBtn.classList.add('btn-primary');
    copySummaryBtn.classList.remove('btn-secondary');

    setTimeout(() => {
      copyBtnText.textContent = 'Copy';
      copySummaryBtn.classList.remove('btn-primary');
      copySummaryBtn.classList.add('btn-secondary');
    }, 2000);
  } catch (err) {
    console.error('Failed to copy text:', err);
    showToast('Failed to copy to clipboard.', 'error');
  }
}

function exportCurrentNoteAsMarkdown() {
  if (!state.activeNote) return;

  const title = state.activeNote.title || 'Lecture Note';
  const summary = summaryOutput.textContent;
  const content = notesInput.value;
  const date = new Date().toLocaleDateString();

  let md = `# ${title}\nCourse: ${notebookSelect.options[notebookSelect.selectedIndex]?.text || 'General'}\nDate: ${date}\n\n`;
  
  if (summary) {
    md += `## 📄 Executive AI Summary\n${summary}\n\n`;
  }

  if (state.activeNote.bullets && state.activeNote.bullets.length > 0) {
    md += `## 📌 Key Core Takeaways\n`;
    state.activeNote.bullets.forEach((b, i) => {
      md += `${i + 1}. ${b}\n`;
    });
    md += `\n`;
  }

  if (state.activeNote.flashcards && state.activeNote.flashcards.length > 0) {
    md += `## 🗂️ Active Recall Flashcards\n`;
    state.activeNote.flashcards.forEach(c => {
      md += `### Card ${c.id}: ${c.question}\n**Answer:** ${c.answer}\n\n`;
    });
  }

  md += `## 📝 Full Raw Lecture Notes\n${content}\n`;

  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${title.replace(/[^a-z0-9]/gi, '_')}.md`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function initTheme() {
  const savedTheme = localStorage.getItem(STORAGE_KEYS.THEME);
  const systemPrefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const defaultTheme = savedTheme || (systemPrefersDark ? 'dark' : 'light');

  setTheme(defaultTheme);

  themeToggleBtn.addEventListener('click', () => {
    const currentTheme = document.documentElement.getAttribute('data-theme') || 'light';
    const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
    setTheme(newTheme);
  });
}

function setTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem(STORAGE_KEYS.THEME, theme);
}

function formatRelativeTime(timestamp) {
  if (!timestamp) return 'Recently';
  const diffSec = Math.floor((Date.now() - timestamp) / 1000);
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function escapeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// ============================================================================
// TOAST NOTIFICATION SYSTEM (Feature 4)
// ============================================================================
function showToast(message, type = 'info', duration = 3500) {
  const container = document.getElementById('toastContainer');
  if (!container) return;

  const icons = { success: '✅', error: '❌', info: 'ℹ️', warning: '⚠️' };
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.innerHTML = `
    <span class="toast-icon">${icons[type] || 'ℹ️'}</span>
    <span class="toast-body">${escapeHtml(message)}</span>
    <button class="toast-close" aria-label="Dismiss notification">✕</button>
  `;

  const dismiss = () => {
    toast.classList.add('toast-out');
    toast.addEventListener('animationend', () => toast.remove(), { once: true });
  };

  toast.querySelector('.toast-close').addEventListener('click', dismiss);
  container.appendChild(toast);

  if (duration > 0) {
    setTimeout(dismiss, duration);
  }
}

// ============================================================================
// 12. CLIENT-SIDE DOCUMENT, OFFICE & OCR PARSER (PDF.js + JSZip + Tesseract)
// ============================================================================
let cachedOcrWorker = null;
let activeOcrProgressHandler = null;

/**
 * Initializes the PDF.js web worker source
 */
function initPdfLib() {
  if (typeof window !== 'undefined' && window.pdfjsLib) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 
      'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  }
}

/**
 * Maps an uploaded/dropped File to a supported parser category.
 * @param {File} file
 * @returns {'pdf'|'docx'|'pptx'|'image'|'audio'|'text'|'unsupported'}
 */
function detectDocumentType(file) {
  if (!file || !file.name) return 'unsupported';
  const name = file.name.toLowerCase();
  const type = (file.type || '').toLowerCase();

  if (type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf';
  if (name.endsWith('.docx') || type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx';
  if (name.endsWith('.pptx') || type === 'application/vnd.openxmlformats-officedocument.presentationml.presentation') return 'pptx';
  if (type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|gif)$/i.test(name)) return 'image';
  if (type.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|webm|flac)$/i.test(name)) return 'audio';
  if (type.startsWith('text/') || /\.(txt|md|markdown)$/i.test(name)) return 'text';
  return 'unsupported';
}

/**
 * Decodes common XML entities into plain text.
 */
function decodeXmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * Extracts structured paragraphs from OOXML documents (DOCX w:p/w:t or PPTX a:p/a:t).
 */
function extractParagraphsFromXml(xmlString, paragraphTag, textTag) {
  if (!xmlString) return '';

  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(xmlString, 'text/xml');
    const hasParseError = doc.getElementsByTagName('parsererror').length > 0;
    if (!hasParseError) {
      const localPara = paragraphTag.includes(':') ? paragraphTag.split(':')[1] : paragraphTag;
      const localText = textTag.includes(':') ? textTag.split(':')[1] : textTag;
      const nsParagraphs = Array.from(doc.getElementsByTagNameNS('*', localPara));
      const paragraphs = nsParagraphs.length > 0 ? nsParagraphs : Array.from(doc.getElementsByTagName(paragraphTag));
      if (paragraphs.length > 0) {
        return paragraphs
          .map((p) => {
            const nsRuns = Array.from(p.getElementsByTagNameNS('*', localText));
            const runs = nsRuns.length > 0 ? nsRuns : Array.from(p.getElementsByTagName(textTag));
            return runs.map((node) => node.textContent || '').join('').trim();
          })
          .filter(Boolean)
          .join('\n');
      }
    }
  }

  // Fallback XML extraction for environments without DOMParser
  const paraRegex = new RegExp(`<${paragraphTag}\\b[^>]*>([\\s\\S]*?)<\\/${paragraphTag}>`, 'g');
  const textRegex = new RegExp(`<${textTag}\\b[^>]*>([\\s\\S]*?)<\\/${textTag}>`, 'g');
  const lines = [];
  let paraMatch;
  while ((paraMatch = paraRegex.exec(xmlString)) !== null) {
    const chunk = paraMatch[1];
    let text = '';
    let textMatch;
    while ((textMatch = textRegex.exec(chunk)) !== null) {
      text += decodeXmlEntities(textMatch[1]);
    }
    const cleaned = text.trim();
    if (cleaned) lines.push(cleaned);
  }
  return lines.join('\n');
}

/**
 * Sorts PPTX slide XML paths numerically (slide1.xml, slide2.xml, ..., slide10.xml).
 */
function sortPptxSlidePaths(paths) {
  const getSlideNum = (p) => {
    const m = p.match(/(\d+)\.xml$/i);
    return m ? parseInt(m[1], 10) : 0;
  };
  return [...paths].sort((a, b) => getSlideNum(a) - getSlideNum(b));
}

/**
 * Extracts text from a .docx Word document entirely in-browser via JSZip.
 */
async function extractTextFromDocxFile(file) {
  if (!window.JSZip) {
    throw new Error('JSZip library is not available. Please check your connection or cached assets.');
  }
  pdfParseStatusText.textContent = 'Reading DOCX archive...';
  const arrayBuffer = await file.arrayBuffer();
  const zip = await window.JSZip.loadAsync(arrayBuffer);
  const docEntry = zip.file('word/document.xml');
  if (!docEntry) {
    throw new Error('Invalid DOCX file: word/document.xml was not found.');
  }
  pdfParseStatusText.textContent = 'Extracting paragraphs from DOCX...';
  const xml = await docEntry.async('string');
  return extractParagraphsFromXml(xml, 'w:p', 'w:t');
}

/**
 * Extracts slide text (and speaker notes if present) from a .pptx deck via JSZip.
 */
async function extractTextFromPptxFile(file) {
  if (!window.JSZip) {
    throw new Error('JSZip library is not available. Please check your connection or cached assets.');
  }
  pdfParseStatusText.textContent = 'Reading PPTX presentation archive...';
  const arrayBuffer = await file.arrayBuffer();
  const zip = await window.JSZip.loadAsync(arrayBuffer);

  const slidePaths = sortPptxSlidePaths(
    Object.keys(zip.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
  );

  if (slidePaths.length === 0) {
    throw new Error('No slides found inside this PPTX file.');
  }

  const sections = [];
  for (let i = 0; i < slidePaths.length; i++) {
    const slideNum = i + 1;
    pdfParseStatusText.textContent = `Extracting text from PPTX (Slide ${slideNum} of ${slidePaths.length})...`;
    const slideXml = await zip.file(slidePaths[i]).async('string');
    const slideText = extractParagraphsFromXml(slideXml, 'a:p', 'a:t');

    const notesPath = `ppt/notesSlides/notesSlide${slideNum}.xml`;
    let notesText = '';
    if (zip.file(notesPath)) {
      const notesXml = await zip.file(notesPath).async('string');
      notesText = extractParagraphsFromXml(notesXml, 'a:p', 'a:t');
    }

    const combined = [slideText, notesText ? `Speaker Notes:\n${notesText}` : '']
      .filter(Boolean)
      .join('\n\n');

    if (combined.trim()) {
      sections.push(`[Slide ${slideNum}]\n${combined.trim()}`);
    }
  }
  return sections.join('\n\n');
}

/**
 * Lazily initializes and reuses a singleton Tesseract.js OCR worker.
 */
async function getOcrWorker() {
  if (!window.Tesseract) {
    throw new Error('Tesseract.js OCR library is not available.');
  }
  if (!cachedOcrWorker) {
    cachedOcrWorker = await window.Tesseract.createWorker('eng', 1, {
      logger: (info) => {
        if (typeof activeOcrProgressHandler === 'function') {
          activeOcrProgressHandler(info);
        }
      }
    });
  }
  return cachedOcrWorker;
}

/**
 * Runs client-side OCR on an image URL, Canvas, or Blob via Tesseract.js.
 */
async function runOcrOnSource(source, statusPrefix) {
  activeOcrProgressHandler = (info) => {
    if (info && info.status) {
      const pct = typeof info.progress === 'number' ? ` (${Math.round(info.progress * 100)}%)` : '';
      pdfParseStatusText.textContent = `${statusPrefix}: ${info.status}${pct}...`;
    }
  };
  try {
    pdfParseStatusText.textContent = `${statusPrefix}: Initializing OCR engine...`;
    const worker = await getOcrWorker();
    const { data } = await worker.recognize(source);
    return (data && data.text ? data.text : '').trim();
  } finally {
    activeOcrProgressHandler = null;
  }
}

/**
 * Renders a PDF.js page onto an offscreen canvas for OCR fallback.
 */
async function renderPdfPageToCanvas(page, scale = 2.0) {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext('2d');
  await page.render({ canvasContext: ctx, viewport }).promise;
  return canvas;
}

/**
 * Extracts text from PDF via PDF.js, automatically falling back to OCR on
 * scanned / image-only pages where embedded text is missing.
 */
async function extractTextFromPdfWithOcr(file) {
  if (!window.pdfjsLib) {
    throw new Error('PDF.js library is not available. Please verify your connection or cached assets.');
  }

  pdfParseStatusText.textContent = 'Reading PDF binary data...';
  const arrayBuffer = await file.arrayBuffer();
  const pdf = await window.pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const numPages = pdf.numPages;

  const pageTexts = [];
  for (let i = 1; i <= numPages; i++) {
    pdfParseStatusText.textContent = `Extracting text from PDF (Page ${i} of ${numPages})...`;
    const page = await pdf.getPage(i);
    const textContent = await page.getTextContent();
    const strings = textContent.items.map(item => item.str);
    let cleanPageText = strings.join(' ').replace(/\s+/g, ' ').trim();

    if (cleanPageText.length < 15 && window.Tesseract) {
      const canvas = await renderPdfPageToCanvas(page, 2.0);
      const ocrText = await runOcrOnSource(canvas, `Running OCR on scanned PDF (Page ${i} of ${numPages})`);
      if (ocrText) {
        cleanPageText = ocrText;
      }
    }

    if (cleanPageText) {
      pageTexts.push(`[Slide / Page ${i}]\n${cleanPageText}`);
    }
  }

  return pageTexts.join('\n\n');
}

/**
 * Extracts text from an uploaded image file using client-side OCR.
 */
async function extractTextFromImageFile(file) {
  const imageUrl = URL.createObjectURL(file);
  try {
    return await runOcrOnSource(imageUrl, `Running OCR on ${file.name}`);
  } finally {
    URL.revokeObjectURL(imageUrl);
  }
}

/**
 * Decodes an audio Blob/File to a 16kHz mono Float32Array required by Whisper.
 */
async function decodeAudioTo16kMono(blobOrFile) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('Web Audio API is not supported in this browser.');
  }

  const arrayBuffer = await blobOrFile.arrayBuffer();
  const audioCtx = new AudioCtx();
  try {
    const decoded = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
    const targetRate = 16000;
    const frameCount = Math.max(1, Math.ceil(decoded.duration * targetRate));
    const offlineCtx = new OfflineAudioContext(1, frameCount, targetRate);
    const source = offlineCtx.createBufferSource();
    source.buffer = decoded;
    source.connect(offlineCtx.destination);
    source.start(0);
    const rendered = await offlineCtx.startRendering();
    return rendered.getChannelData(0);
  } finally {
    await audioCtx.close().catch(() => {});
  }
}

/**
 * Sends 16kHz mono PCM audio to worker.js for local Whisper transcription.
 */
async function transcribeAudioWithWhisper(blobOrFile, label = 'lecture audio') {
  if (!aiWorker) {
    throw new Error('AI Web Worker is not initialized.');
  }
  if (pendingTranscriptionResolve) {
    throw new Error('Another audio transcription is already in progress.');
  }

  pdfParseProgressBanner.classList.remove('hidden');
  pdfParseStatusText.textContent = `Decoding ${label} to 16kHz audio...`;
  const pcm16k = await decodeAudioTo16kMono(blobOrFile);

  pdfParseStatusText.textContent = `Running local Whisper transcription on ${label}...`;
  return new Promise((resolve, reject) => {
    pendingTranscriptionResolve = resolve;
    pendingTranscriptionReject = reject;
    aiWorker.postMessage({ action: 'transcribe', audio: pcm16k }, [pcm16k.buffer]);
  });
}

/**
 * Reads a plain-text/Markdown file immediately using file.text() with FileReader fallback.
 */
function readTextFileImmediate(file) {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Failed to read file.'));
    reader.readAsText(file);
  });
}

/**
 * Extracts text from PDF (including scanned OCR), DOCX, PPTX, images (OCR),
 * audio recordings (Whisper), or plain/Markdown files 100% locally in browser,
 * then automatically triggers LLM generation of Summary, Key Points & Flashcards.
 */
async function handleDocumentFile(file) {
  if (!file) return;

  const docType = detectDocumentType(file);
  if (docType === 'unsupported') {
    showToast('Unsupported file type. Please upload PDF, DOCX, PPTX, TXT, MD, image, or audio.', 'error');
    return;
  }

  try {
    let extractedText = '';
    pdfParseProgressBanner.classList.remove('hidden');

    if (docType === 'pdf') {
      extractedText = await extractTextFromPdfWithOcr(file);
    } else if (docType === 'docx') {
      extractedText = await extractTextFromDocxFile(file);
    } else if (docType === 'pptx') {
      extractedText = await extractTextFromPptxFile(file);
    } else if (docType === 'image') {
      extractedText = await extractTextFromImageFile(file);
    } else if (docType === 'audio') {
      extractedText = await transcribeAudioWithWhisper(file, file.name);
    } else {
      pdfParseStatusText.textContent = `Reading ${file.name}...`;
      extractedText = await readTextFileImmediate(file);
    }

    pdfParseProgressBanner.classList.add('hidden');

    if (!extractedText.trim()) {
      showToast('No readable text could be extracted from this document.', 'warning');
      return;
    }

    // Auto-populate note title from uploaded file name
    const rawName = file.name.replace(/\.[^/.]+$/, '').replace(/[_-]/g, ' ');
    const formattedTitle = rawName.charAt(0).toUpperCase() + rawName.slice(1);
    noteTitleInput.value = formattedTitle;

    // Load extracted text into active note and save immediately
    notesInput.value = extractedText;
    handleNoteInput();
    notesInput.scrollTop = 0;
    await flushActiveNoteSave();

    console.log(`[StudyBrain AI] Extracted ${calculateWordCount(extractedText)} words from ${file.name} (${docType}). Auto-generating study pack...`);

    // Collapse upload zone into chip after successful upload
    if (quickUploadZone) {
      quickUploadZone.classList.add('has-file');
      const titleEl = document.getElementById('quickUploadTitle');
      const subtitleEl = document.getElementById('quickUploadSubtitle');
      if (titleEl) titleEl.textContent = `📄 ${file.name}`;
      if (subtitleEl) subtitleEl.textContent = '';
    }

    // Single-action workflow: automatically trigger AI generation right after upload!
    triggerSummarization(extractedText, { autoTriggered: true });
  } catch (err) {
    console.error('Document extraction failed:', err);
    pdfParseProgressBanner.classList.add('hidden');
    showToast('Error extracting: ' + err.message, 'error');
  }
}

// ============================================================================
// 12B. SERVICE WORKER & PWA OFFLINE SHELL REGISTRATION
// ============================================================================
let deferredInstallPrompt = null;

/**
 * Updates the header privacy/offline badge based on network & Service Worker state.
 */
function updateOfflineStatusBadge(swReady = false) {
  if (!offlineStatusBadge || !offlineStatusLabel) return;
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;

  if (!isOnline) {
    offlineStatusBadge.classList.add('is-offline');
    offlineStatusLabel.textContent = swReady
      ? 'Offline Mode Active (Cached App Shell)'
      : 'Offline Mode (Local IndexedDB Active)';
  } else {
    offlineStatusBadge.classList.remove('is-offline');
    offlineStatusLabel.textContent = swReady
      ? '100% Offline Ready (App Shell Cached)'
      : '100% Offline & Private (Runs Locally)';
  }
}

/**
 * Registers sw.js for offline app-shell caching and wires PWA install prompt.
 */
async function initPwaOfflineSupport() {
  let swReady = false;
  updateOfflineStatusBadge(false);

  window.addEventListener('online', () => updateOfflineStatusBadge(swReady));
  window.addEventListener('offline', () => updateOfflineStatusBadge(swReady));

  if (pwaInstallBtn) {
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      pwaInstallBtn.classList.remove('hidden');
    });

    pwaInstallBtn.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      pwaInstallBtn.classList.add('hidden');
    });

    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      pwaInstallBtn.classList.add('hidden');
    });
  }

  if ('serviceWorker' in navigator && window.location.protocol !== 'file:') {
    try {
      const registration = await navigator.serviceWorker.register('./sw.js');
      swReady = Boolean(registration.active || navigator.serviceWorker.controller);
      updateOfflineStatusBadge(swReady);

      navigator.serviceWorker.ready.then(() => {
        swReady = true;
        updateOfflineStatusBadge(true);
      });
      console.log('[StudyBrain AI] Service Worker registered for offline shell caching.');
    } catch (err) {
      console.warn('[StudyBrain AI] Service Worker registration failed:', err);
    }
  }
}

// ============================================================================
// 12C. MARKDOWN LIVE PREVIEW & FORMATTING TOOLBAR
// ============================================================================

/**
 * Renders inline Markdown formatting (code, bold, italic, strike, safe links)
 * on an already HTML-escaped string so XSS payloads cannot execute.
 */
function renderInlineMarkdown(escapedStr) {
  if (!escapedStr) return '';

  const codeTokens = [];
  let text = escapedStr.replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => {
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  text = text.replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_, a, b) => `<strong>${a || b}</strong>`);
  text = text.replace(/\*([^*\n]+)\*|_([^_\n]+)_/g, (_, a, b) => `<em>${a || b}</em>`);
  text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>');

  return text.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeTokens[Number(idx)]);
}

/**
 * Converts Markdown notes into sanitized HTML supporting headings, lists,
 * blockquotes, fenced code blocks, horizontal rules, and GFM tables.
 */
function renderMarkdownToHtml(markdown) {
  if (!markdown || !markdown.trim()) {
    return '<p class="md-preview-empty">Nothing to preview yet. Switch to Edit or Split mode to write Markdown notes.</p>';
  }

  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const html = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code blocks
    if (trimmed.startsWith('```')) {
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(escapeHtml(lines[i]));
        i++;
      }
      i++; // consume closing ```
      html.push(`<pre><code>${codeLines.join('\n')}</code></pre>`);
      continue;
    }

    // Headings
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      html.push(`<h${level}>${renderInlineMarkdown(escapeHtml(headingMatch[2]))}</h${level}>`);
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      html.push('<hr />');
      i++;
      continue;
    }

    // GFM Table (header row + separator row)
    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|?\s*:?-{3,}:?(\s*\|\s*:?-{3,}:?)+\s*\|?$/.test(lines[i + 1].trim())) {
      const parseCells = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
      const headers = parseCells(trimmed);
      i += 2; // skip header and divider
      const bodyRows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        bodyRows.push(parseCells(lines[i]));
        i++;
      }
      const ths = headers.map(h => `<th>${renderInlineMarkdown(escapeHtml(h))}</th>`).join('');
      const trs = bodyRows.map(cols => {
        const tds = cols.map(c => `<td>${renderInlineMarkdown(escapeHtml(c))}</td>`).join('');
        return `<tr>${tds}</tr>`;
      }).join('');
      html.push(`<table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`);
      continue;
    }

    // Blockquotes
    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(renderInlineMarkdown(escapeHtml(lines[i].trim().replace(/^>\s?/, ''))));
        i++;
      }
      html.push(`<blockquote><p>${quoteLines.join('<br />')}</p></blockquote>`);
      continue;
    }

    // Unordered list
    if (/^[-*]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(`<li>${renderInlineMarkdown(escapeHtml(lines[i].replace(/^\s*[-*]\s+/, '')))}</li>`);
        i++;
      }
      html.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${renderInlineMarkdown(escapeHtml(lines[i].replace(/^\s*\d+\.\s+/, '')))}</li>`);
        i++;
      }
      html.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // Paragraph (coalesce contiguous non-special lines)
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('```') &&
      !/^#{1,4}\s+/.test(lines[i].trim()) &&
      !/^(-{3,}|\*{3,})$/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith('>') &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(renderInlineMarkdown(escapeHtml(lines[i].trim())));
      i++;
    }
    html.push(`<p>${paraLines.join('<br />')}</p>`);
  }

  return html.join('');
}

function updateMarkdownPreview() {
  if (!markdownPreviewPane || state.editorMode === 'write') return;
  markdownPreviewPane.innerHTML = renderMarkdownToHtml(notesInput.value);
}

function setEditorMode(mode) {
  state.editorMode = mode;
  textareaContainer.classList.remove('mode-split', 'mode-preview');

  if (mode === 'split') {
    textareaContainer.classList.add('mode-split');
    markdownPreviewPane.classList.remove('hidden');
  } else if (mode === 'preview') {
    textareaContainer.classList.add('mode-preview');
    markdownPreviewPane.classList.remove('hidden');
  } else {
    markdownPreviewPane.classList.add('hidden');
  }

  editorModeWriteBtn.classList.toggle('active', mode === 'write');
  editorModeSplitBtn.classList.toggle('active', mode === 'split');
  editorModePreviewBtn.classList.toggle('active', mode === 'preview');
  updateMarkdownPreview();
}

/**
 * Applies a Markdown formatting action at the current textarea selection.
 */
function applyMarkdownAction(action) {
  if (state.editorMode === 'preview') {
    setEditorMode('split');
  }

  const start = notesInput.selectionStart;
  const end = notesInput.selectionEnd;
  const val = notesInput.value;
  const selected = val.slice(start, end);

  const wrap = (prefix, suffix, placeholder) => {
    const inner = selected || placeholder;
    const replacement = `${prefix}${inner}${suffix}`;
    notesInput.setRangeText(replacement, start, end, 'select');
    notesInput.focus();
  };

  const insertLinePrefix = (prefix, fallback) => {
    const lineStart = val.lastIndexOf('\n', start - 1) + 1;
    const chunk = selected || fallback;
    const formatted = chunk.split('\n').map(l => `${prefix}${l}`).join('\n');
    if (selected) {
      notesInput.setRangeText(formatted, start, end, 'end');
    } else {
      notesInput.setRangeText(formatted, lineStart, end, 'end');
    }
    notesInput.focus();
  };

  switch (action) {
    case 'bold':
      wrap('**', '**', 'bold text');
      break;
    case 'italic':
      wrap('*', '*', 'italic text');
      break;
    case 'code':
      if (selected.includes('\n')) {
        wrap('\n```\n', '\n```\n', 'code');
      } else {
        wrap('`', '`', 'code');
      }
      break;
    case 'heading':
      insertLinePrefix('## ', 'Section Heading');
      break;
    case 'ul':
      insertLinePrefix('- ', 'List item');
      break;
    case 'ol':
      insertLinePrefix('1. ', 'Step one');
      break;
    case 'quote':
      insertLinePrefix('> ', 'Key quote or definition');
      break;
    case 'table':
      notesInput.setRangeText(
        '\n| Concept | Explanation |\n|---------|-------------|\n| Term 1  | Details     |\n',
        start,
        end,
        'end'
      );
      notesInput.focus();
      break;
  }

  handleNoteInput();
}

// ============================================================================
// 12D. LIVE AUDIO LECTURE RECORDING & TRANSCRIPTION
// ============================================================================
let mediaRecorderRef = null;
let mediaStreamRef = null;
let recordedAudioChunks = [];
let speechRecognitionRef = null;
let liveFinalTranscript = '';
let recordingStartTs = 0;
let recordingTimerId = null;

function formatElapsedTime(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const s = String(totalSec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function appendTranscriptToNotes(transcript) {
  const clean = (transcript || '').trim();
  if (!clean) return;
  const existing = notesInput.value.trimEnd();
  notesInput.value = existing ? `${existing}\n\n${clean}` : clean;
  handleNoteInput();
  notesInput.scrollTop = notesInput.scrollHeight;
}

async function startAudioRecording() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showToast('Microphone not supported or requires HTTPS.', 'error');
    return;
  }

  try {
    mediaStreamRef = await navigator.mediaDevices.getUserMedia({ audio: true });
    recordedAudioChunks = [];
    liveFinalTranscript = '';

    mediaRecorderRef = new MediaRecorder(mediaStreamRef);
    mediaRecorderRef.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) recordedAudioChunks.push(e.data);
    };
    mediaRecorderRef.start(500);

    // Enable live Web Speech API dictation alongside MediaRecorder when available
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SpeechRec) {
      speechRecognitionRef = new SpeechRec();
      speechRecognitionRef.continuous = true;
      speechRecognitionRef.interimResults = true;
      speechRecognitionRef.lang = 'en-US';

      speechRecognitionRef.onresult = (event) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const piece = event.results[i][0].transcript;
          if (event.results[i].isFinal) {
            liveFinalTranscript += `${piece.trim()} `;
          } else {
            interim += piece;
          }
        }
        audioInterimText.textContent = interim.trim() || liveFinalTranscript.trim().slice(-80) || 'Listening...';
      };

      speechRecognitionRef.onerror = (err) => {
        console.warn('[SpeechRecognition Notice]:', err.error);
      };

      try {
        speechRecognitionRef.start();
      } catch (e) {
        speechRecognitionRef = null;
      }
    } else {
      audioInterimText.textContent = 'Recording audio for local Whisper transcription...';
    }

    state.isRecordingAudio = true;
    recordingStartTs = Date.now();
    audioRecordTimer.textContent = '00:00';
    audioRecorderBanner.classList.remove('hidden');
    recordAudioBtn.classList.add('is-recording');
    recordAudioBtnText.textContent = 'Stop Mic';

    recordingTimerId = setInterval(() => {
      audioRecordTimer.textContent = formatElapsedTime(Date.now() - recordingStartTs);
    }, 500);
  } catch (err) {
    console.error('Microphone access error:', err);
    showToast('Microphone access denied: ' + err.message, 'error');
  }
}

async function stopAudioRecording() {
  if (!state.isRecordingAudio) return;
  state.isRecordingAudio = false;

  clearInterval(recordingTimerId);
  recordingTimerId = null;
  audioRecorderBanner.classList.add('hidden');
  recordAudioBtn.classList.remove('is-recording');
  recordAudioBtnText.textContent = 'Record Audio';

  if (speechRecognitionRef) {
    try { speechRecognitionRef.stop(); } catch (_) {}
    speechRecognitionRef = null;
  }

  const recorderStopped = new Promise((resolve) => {
    if (!mediaRecorderRef || mediaRecorderRef.state === 'inactive') {
      resolve();
      return;
    }
    mediaRecorderRef.onstop = () => resolve();
    mediaRecorderRef.stop();
  });

  await recorderStopped;

  if (mediaStreamRef) {
    mediaStreamRef.getTracks().forEach(track => track.stop());
    mediaStreamRef = null;
  }

  const capturedSpeech = liveFinalTranscript.trim();
  if (capturedSpeech) {
    appendTranscriptToNotes(capturedSpeech);
    return;
  }

  // Fallback to 100% local in-browser Whisper transcription if Web Speech yielded nothing
  if (recordedAudioChunks.length > 0) {
    try {
      const mimeType = mediaRecorderRef?.mimeType || 'audio/webm';
      const audioBlob = new Blob(recordedAudioChunks, { type: mimeType });
      const whisperText = await transcribeAudioWithWhisper(audioBlob, 'recorded lecture');
      pdfParseProgressBanner.classList.add('hidden');
      if (whisperText) {
        appendTranscriptToNotes(whisperText);
      } else {
        showToast('No speech detected in recording.', 'info');
      }
    } catch (err) {
      pdfParseProgressBanner.classList.add('hidden');
      showToast('Audio transcription failed: ' + err.message, 'error');
    }
  }
}

function toggleAudioRecording() {
  if (state.isRecordingAudio) {
    stopAudioRecording();
  } else {
    startAudioRecording();
  }
}

// ============================================================================
// 13. EVENT LISTENERS INITIALIZATION
// ============================================================================
function initEventListeners() {
  // Document / Notes Upload button, quick upload zone & file input ('change' auto-triggers AI)
  uploadPdfBtn.addEventListener('click', () => pdfFileInput.click());
  if (quickUploadZone) {
    quickUploadZone.addEventListener('click', () => pdfFileInput.click());
    quickUploadZone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        pdfFileInput.click();
      }
    });
    quickUploadZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      quickUploadZone.classList.add('is-dragover');
    });
    quickUploadZone.addEventListener('dragleave', (e) => {
      e.preventDefault();
      e.stopPropagation();
      quickUploadZone.classList.remove('is-dragover');
    });
    quickUploadZone.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      quickUploadZone.classList.remove('is-dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        handleDocumentFile(e.dataTransfer.files[0]);
      }
    });
  }
  pdfFileInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files[0]) {
      handleDocumentFile(e.target.files[0]);
    }
    e.target.value = ''; // Reset input to allow re-uploading same file
  });

  // Drag and Drop over Textarea Container
  let dragCounter = 0;

  textareaContainer.addEventListener('dragenter', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounter++;
    dropZoneOverlay.classList.remove('hidden');
  });

  textareaContainer.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });

  textareaContainer.addEventListener('dragleave', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounter--;
    if (dragCounter <= 0) {
      dragCounter = 0;
      dropZoneOverlay.classList.add('hidden');
    }
  });

  textareaContainer.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounter = 0;
    dropZoneOverlay.classList.add('hidden');

    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleDocumentFile(e.dataTransfer.files[0]);
    }
  });
  // Sidebar Toggle
  sidebarToggleBtn.addEventListener('click', () => toggleSidebar());
  sidebarBackdrop.addEventListener('click', () => toggleSidebar(false));

  // Keyboard shortcut Ctrl+B / Cmd+B for Sidebar
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      toggleSidebar();
    }
  });

  // Notebook Dropdown Switcher
  notebookSelect.addEventListener('change', async (e) => {
    await flushActiveNoteSave();
    state.activeNotebookId = e.target.value;
    localStorage.setItem(STORAGE_KEYS.ACTIVE_NOTEBOOK, state.activeNotebookId);
    
    const activeNb = state.notebooks.find(nb => nb.id === state.activeNotebookId);
    if (activeNb) activeNotebookDot.style.backgroundColor = activeNb.color || '#6366f1';
    
    await reloadNotesForActiveNotebook();
  });

  // Notebook Management Modals
  addNotebookBtn.addEventListener('click', openNotebookModal);
  closeModalBtn.addEventListener('click', closeNotebookModal);
  cancelModalBtn.addEventListener('click', closeNotebookModal);
  saveNotebookBtn.addEventListener('click', handleCreateNotebook);
  deleteNotebookBtn.addEventListener('click', handleDeleteActiveNotebook);

  // Color Swatch Selector in Modal
  colorPalette.querySelectorAll('.color-dot').forEach(dot => {
    dot.addEventListener('click', () => {
      colorPalette.querySelectorAll('.color-dot').forEach(d => d.classList.remove('active'));
      dot.classList.add('active');
      state.selectedModalColor = dot.getAttribute('data-color');
    });
  });

  // Notes Search
  searchNotesInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    clearSearchBtn.classList.toggle('hidden', state.searchQuery === '');
    reloadNotesForActiveNotebook();
  });

  clearSearchBtn.addEventListener('click', () => {
    searchNotesInput.value = '';
    state.searchQuery = '';
    clearSearchBtn.classList.add('hidden');
    reloadNotesForActiveNotebook();
  });

  // New Note
  newNoteBtn.addEventListener('click', createNewNote);

  // Note Title & Content Input
  noteTitleInput.addEventListener('input', handleNoteInput);
  notesInput.addEventListener('input', handleNoteInput);

  // Clear Note Action
  clearNotesBtn.addEventListener('click', async () => {
    if (!state.activeNote) return;
    if (notesInput.value.trim() === '' && !state.activeNote.summary && !(state.activeNote.flashcards || []).length) return;
    if (confirm('Clear the contents of this note?')) {
      notesInput.value = '';
      updateLiveCounters();
      updateMarkdownPreview();
      state.activeNote.content = '';
      state.activeNote.summary = '';
      state.activeNote.bullets = [];
      state.activeNote.flashcards = [];
      state.activeNote.quiz = [];
      await flushActiveNoteSave();
      await selectNote(state.activeNote.id, true);
      await rebuildReviewQueue();
      // Reset upload zone
      if (quickUploadZone) {
        quickUploadZone.classList.remove('has-file');
        const titleEl = document.getElementById('quickUploadTitle');
        const subtitleEl = document.getElementById('quickUploadSubtitle');
        if (titleEl) titleEl.textContent = 'Drop or Upload Your Notes File';
        if (subtitleEl) subtitleEl.textContent = 'Instant zero-click generation of Summary, Key Points & Flashcards';
      }
    }
  });

  // Load Sample Lecture
  loadSampleBtn.addEventListener('click', async () => {
    if (!state.activeNote) return;
    noteTitleInput.value = 'CS301: Deep Learning & Neural Architectures';
    notesInput.value = 
`Course: CS301 - Deep Learning & Neural Architectures
Topic: Foundations of Artificial Neural Networks and Gradient Descent

Artificial Neural Networks (ANNs) are computational models inspired by biological neural networks in the human brain. Biological neurons consist of dendrites that receive signals, a soma that computes input potentials, and an axon that propagates action potentials via synapses. In artificial counterparts, inputs are multiplied by adaptive scalar weights, aggregated through a summation junction along with a bias term, and passed through a non-linear activation function.

Non-linear activation functions such as ReLU (Rectified Linear Unit), Sigmoid, and GELU are crucial because they empower the network to approximate complex non-linear functions; without them, cascading multiple layers would simply collapse into a single linear transformation regardless of depth.

During supervised training, the network measures prediction errors via a loss function (such as Mean Squared Error for regression or Cross-Entropy for multi-class classification). The optimization process uses the Backpropagation algorithm, which computes the partial derivatives of the loss with respect to every weight using the calculus chain rule. These gradients dictate how weights are iteratively updated via Stochastic Gradient Descent (SGD) or the Adam optimizer to minimize overall loss.

Modern advancements have enabled edge AI, allowing neural models to execute directly within client devices and web browsers using WebAssembly (WASM) and WebGPU. Running models locally preserves user data privacy, eliminates server operational costs, and facilitates instant inference without continuous network latency.`;
    handleNoteInput();
  });

  // Summarize Action (optional manual re-run if user edits notes directly)
  summarizeBtn.addEventListener('click', () => triggerSummarization());

  // Tabs
  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      switchTab(btn);
      // Feature 1: rebuild review queue when switching to Review tab
      if (btn.getAttribute('data-tab') === 'reviewView') {
        initReviewSession();
      }
    });
  });

  // Action Buttons
  copySummaryBtn.addEventListener('click', copySummaryToClipboard);
  downloadNotesBtn.addEventListener('click', exportCurrentNoteAsMarkdown);
  flipAllCardsBtn.addEventListener('click', toggleFlipAllCards);
  retakeQuizBtn.addEventListener('click', handleRetakeQuiz);

  // Markdown Toolbar & Preview Mode Switcher
  markdownToolbar.querySelectorAll('[data-md-action]').forEach(btn => {
    btn.addEventListener('click', () => applyMarkdownAction(btn.getAttribute('data-md-action')));
  });
  editorModeWriteBtn.addEventListener('click', () => setEditorMode('write'));
  editorModeSplitBtn.addEventListener('click', () => setEditorMode('split'));
  editorModePreviewBtn.addEventListener('click', () => setEditorMode('preview'));

  // Live Audio Recording & Transcription
  recordAudioBtn.addEventListener('click', toggleAudioRecording);
  stopAudioBtn.addEventListener('click', stopAudioRecording);

  // Custom Flashcard Editor & Anki/CSV Export
  emptyAddFlashcardBtn.addEventListener('click', () => openFlashcardEditor(null));
  addFlashcardBtn.addEventListener('click', () => openFlashcardEditor(null));
  exportAnkiBtn.addEventListener('click', () => exportFlashcardsDeck('anki'));
  exportCsvBtn.addEventListener('click', () => exportFlashcardsDeck('csv'));
  closeFlashcardEditorBtn.addEventListener('click', closeFlashcardEditor);
  cancelFlashcardBtn.addEventListener('click', closeFlashcardEditor);
  saveFlashcardBtn.addEventListener('click', saveFlashcardFromModal);
  flashcardEditorModal.addEventListener('click', (e) => {
    if (e.target === flashcardEditorModal) closeFlashcardEditor();
  });

  // Feature 1: Spaced Repetition Review
  reviewShowBtn.addEventListener('click', showReviewAnswer);
  btnAgain.addEventListener('click', () => handleCardRating(0));
  btnGood.addEventListener('click',  () => handleCardRating(4));
  btnEasy.addEventListener('click',  () => handleCardRating(5));
  reviewRestartBtn.addEventListener('click', initReviewSession);

  // Feature 2: Note Tags — add tag on Enter or comma
  noteTagInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      addTagFromInput();
    }
  });
  noteTagInput.addEventListener('blur', addTagFromInput);

  // Feature 4: Focused Review Mode
  reviewModeBtn.addEventListener('click', openFcReviewModal);
  closeFcReviewBtn.addEventListener('click', closeFcReviewModal);
  fcReviewCard.addEventListener('click', () => toggleFcReviewFlip());
  fcReviewCard.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleFcReviewFlip(); }
    if (e.key === 'ArrowRight') fcReviewNext.click();
    if (e.key === 'ArrowLeft')  fcReviewPrev.click();
  });
  fcReviewFlip.addEventListener('click', toggleFcReviewFlip);
  fcReviewPrev.addEventListener('click', () => navigateFcReview(-1));
  fcReviewNext.addEventListener('click', () => navigateFcReview(1));
  flashcardReviewModal.addEventListener('click', (e) => {
    if (e.target === flashcardReviewModal) closeFcReviewModal();
  });

  // Feature 5: Note Templates
  openTemplatesBtn.addEventListener('click', () => templatesModal.classList.remove('hidden'));
  closeTemplatesModalBtn.addEventListener('click', () => templatesModal.classList.add('hidden'));
  templatesModal.addEventListener('click', (e) => {
    if (e.target === templatesModal) templatesModal.classList.add('hidden');
  });
  templatesModal.querySelectorAll('.template-card').forEach(card => {
    card.addEventListener('click', () => {
      const tpl = card.getAttribute('data-template');
      applyNoteTemplate(tpl);
      templatesModal.classList.add('hidden');
    });
  });

  // Workspace Backup & Restore
  exportWorkspaceBtn.addEventListener('click', exportWorkspaceBackup);
  importWorkspaceBtn.addEventListener('click', () => restoreFileInput.click());
  restoreFileInput.addEventListener('change', handleRestoreFile);

  // ---- More Tools dropdown toggle (Feature 1) ----
  const moreToolsBtnEl = document.getElementById('moreToolsBtn');
  const moreToolsMenuEl = document.getElementById('moreToolsMenu');
  if (moreToolsBtnEl && moreToolsMenuEl) {
    moreToolsBtnEl.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = !moreToolsMenuEl.classList.contains('hidden');
      moreToolsMenuEl.classList.toggle('hidden');
      moreToolsBtnEl.setAttribute('aria-expanded', String(!isOpen));
    });
    document.addEventListener('click', (e) => {
      if (!moreToolsBtnEl.contains(e.target)) {
        moreToolsMenuEl.classList.add('hidden');
        moreToolsBtnEl.setAttribute('aria-expanded', 'false');
      }
    });
  }

  // ---- Focus Study View toggle (Feature 1) ----
  const focusStudyBtnEl = document.getElementById('focusStudyBtn');
  const focusStudyBtnTextEl = document.getElementById('focusStudyBtnText');
  const panelLeftEl = document.querySelector('.panel-left');
  const studyWorkspaceEl = document.getElementById('studyWorkspace');
  if (focusStudyBtnEl && panelLeftEl && studyWorkspaceEl) {
    focusStudyBtnEl.addEventListener('click', () => {
      const isFocused = studyWorkspaceEl.classList.toggle('focus-study-mode');
      if (focusStudyBtnTextEl) {
        focusStudyBtnTextEl.textContent = isFocused ? 'Exit Focus' : 'Focus View';
      }
      focusStudyBtnEl.title = isFocused ? 'Exit Focus Study View' : 'Toggle full-width Focus Study View';
    });
  }
}

// ============================================================================
// 13. BOOTSTRAP
// ============================================================================
document.addEventListener('DOMContentLoaded', async () => {
  initTheme();
  initPdfLib();
  initPwaOfflineSupport();
  initEventListeners();
  initializeWorker();

  // Restore saved sidebar preference
  const isSidebarCollapsed = localStorage.getItem(STORAGE_KEYS.SIDEBAR_COLLAPSED) === 'true';
  if (isSidebarCollapsed) {
    toggleSidebar(true);
  }

  // Initialize IndexedDB database & load workspace
  try {
    await initializeDataLayer();
    await rebuildReviewQueue();
    console.log('[StudyBrain AI] IndexedDB Multi-Course Workspace initialized successfully.');
  } catch (err) {
    console.error('[StudyBrain AI] Failed to initialize IndexedDB:', err);
  }

  // Feature 3: Pomodoro — init after DOM ready
  initPomodoro();
});


// ============================================================
// NEW FEATURES (1-5) � Appended
// ============================================================
// ============================================================================
// FEATURE 1 — SPACED REPETITION SCHEDULER (SM-2 Algorithm)
// ============================================================================

/**
 * Ensures a flashcard has all SM-2 fields, filling in defaults if missing.
 * Called lazily when a card is first loaded or reviewed.
 */
function migrateCard(card) {
  if (card.easeFactor     === undefined) card.easeFactor     = 2.5;
  if (card.interval       === undefined) card.interval       = 1;
  if (card.repetitions    === undefined) card.repetitions    = 0;
  if (card.nextReviewDate === undefined) card.nextReviewDate = Date.now();
  if (card.lastReviewed   === undefined) card.lastReviewed   = null;
  return card;
}

/**
 * SM-2 algorithm: given a card and a grade (0=Again, 4=Good, 5=Easy),
 * returns a new card object with updated spaced repetition fields.
 * Does NOT mutate the original card.
 */
function calculateSM2(card, grade) {
  grade = Math.max(0, Math.min(5, grade));

  let newEF = card.easeFactor + (0.1 - (5 - grade) * (0.08 + (5 - grade) * 0.02));
  newEF = Math.max(1.3, newEF);

  let newRepetitions, newInterval;

  if (grade < 3) {
    // Failed — reset
    newRepetitions = 0;
    newInterval    = 1;
  } else {
    if (card.repetitions === 0)      newInterval = 1;
    else if (card.repetitions === 1) newInterval = 6;
    else                             newInterval = Math.round(card.interval * newEF);
    newRepetitions = card.repetitions + 1;
  }

  const MS_PER_DAY = 86400000;
  return {
    ...card,
    easeFactor:     newEF,
    interval:       newInterval,
    repetitions:    newRepetitions,
    nextReviewDate: Date.now() + newInterval * MS_PER_DAY,
    lastReviewed:   Date.now()
  };
}

/** Fisher-Yates shuffle — returns mutated array */
function fisherYatesShuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Scans all notes in the active notebook for cards where nextReviewDate <= now.
 * Builds state.reviewQueue and updates the due badge.
 */
async function rebuildReviewQueue() {
  if (!state.activeNotebookId) {
    state.reviewQueue = [];
    updateDueBadge();
    return;
  }

  const now   = Date.now();
  const queue = [];

  try {
    const allNotes = await dbGetNotesByNotebook(state.activeNotebookId);
    for (const note of allNotes) {
      const cards = note.flashcards || [];
      for (const rawCard of cards) {
        const card = migrateCard({ ...rawCard });
        if (card.nextReviewDate <= now) {
          queue.push({ ...card, _noteId: note.id });
        }
      }
    }
  } catch (err) {
    console.warn('[Review] Failed to build review queue:', err);
  }

  state.reviewQueue = fisherYatesShuffle(queue);
  updateDueBadge();
}

/** Update the red badge on the Review tab */
function updateDueBadge() {
  const count = state.reviewQueue.length;
  if (count === 0) {
    reviewDueBadge.classList.add('hidden');
  } else {
    reviewDueBadge.classList.remove('hidden');
    reviewDueBadge.textContent = count > 99 ? '99+' : String(count);
  }
}

/** Called when user opens the Review tab */
async function initReviewSession() {
  await rebuildReviewQueue();
  state.reviewQueueIndex   = 0;
  state.reviewSessionStats = {
    total:     state.reviewQueue.length,
    correct:   0,
    forgotten: 0
  };
  renderNextReviewCard();
}

/** Renders the current card in the review session */
function renderNextReviewCard() {
  if (state.reviewQueue.length === 0) {
    reviewEmptyState.classList.remove('hidden');
    reviewSession.classList.add('hidden');
    reviewComplete.classList.add('hidden');
    return;
  }

  if (state.reviewQueueIndex >= state.reviewQueue.length) {
    // Session done
    reviewSession.classList.add('hidden');
    reviewEmptyState.classList.add('hidden');
    reviewComplete.classList.remove('hidden');

    const { correct, forgotten, total } = state.reviewSessionStats;
    reviewCompleteStats.textContent =
      `Reviewed ${total} card${total !== 1 ? 's' : ''} · ${correct} remembered · ${forgotten} forgotten`;
    return;
  }

  const card    = state.reviewQueue[state.reviewQueueIndex];
  const current = state.reviewQueueIndex + 1;
  const total   = state.reviewQueue.length;

  reviewProgressText.textContent = `Card ${current} of ${total} due today`;
  reviewProgressBar.max          = total;
  reviewProgressBar.value        = current;

  reviewQuestion.textContent = card.question;
  reviewAnswer.textContent   = card.answer;

  // Reset answer reveal
  reviewAnswer.classList.add('hidden');
  reviewRatingRow.classList.add('hidden');
  reviewShowBtn.classList.remove('hidden');

  reviewSession.classList.remove('hidden');
  reviewEmptyState.classList.add('hidden');
  reviewComplete.classList.add('hidden');
}

/** Reveal the answer for the current review card */
function showReviewAnswer() {
  reviewAnswer.classList.remove('hidden');
  reviewRatingRow.classList.remove('hidden');
  reviewShowBtn.classList.add('hidden');
}

/**
 * Handle a rating click: update SM-2 fields, persist, advance queue.
 * @param {number} grade  0=Again, 4=Good, 5=Easy
 */
async function handleCardRating(grade) {
  const card = state.reviewQueue[state.reviewQueueIndex];
  if (!card) return;

  if (grade >= 3) {
    state.reviewSessionStats.correct++;
  } else {
    state.reviewSessionStats.forgotten++;
  }

  const updatedCard = calculateSM2(card, grade);

  // Persist the updated card back into its note in IndexedDB
  try {
    const note = await dbGet(STORES.NOTES, card._noteId);
    if (note) {
      note.flashcards = note.flashcards.map(c =>
        c.id === updatedCard.id
          ? { ...updatedCard, _noteId: undefined }   // strip runtime-only field
          : c
      );
      await dbPut(STORES.NOTES, note);

      // Update active note if it's the same one
      if (state.activeNote && state.activeNote.id === note.id) {
        state.activeNote.flashcards = note.flashcards;
      }
    }
  } catch (err) {
    console.warn('[Review] Failed to persist SM-2 update:', err);
  }

  state.reviewQueueIndex++;
  updateDueBadge();
  renderNextReviewCard();
}


// ============================================================================
// FEATURE 2 — NOTE TAGGING & LABELS
// ============================================================================

/** Render the tag chips for the active note */
function renderNoteTags(tags) {
  noteTagsList.innerHTML = '';
  (tags || []).forEach(tag => {
    const chip = document.createElement('span');
    chip.className = 'note-tag-chip';
    chip.innerHTML = `${escapeHtml(tag)}<button title="Remove tag" aria-label="Remove tag ${escapeHtml(tag)}">×</button>`;
    chip.querySelector('button').addEventListener('click', () => removeTag(tag));
    noteTagsList.appendChild(chip);
  });
}

/** Add a tag from the input field */
async function addTagFromInput() {
  if (!state.activeNote) return;
  const raw = noteTagInput.value.trim().replace(/^#/, '').replace(/,/g, '').trim();
  if (!raw) return;
  const tag = '#' + raw.toLowerCase().replace(/\s+/g, '-');

  const tags = state.activeNote.tags || [];
  if (tags.includes(tag)) {
    noteTagInput.value = '';
    return;
  }

  tags.push(tag);
  state.activeNote.tags = tags;
  noteTagInput.value = '';
  renderNoteTags(tags);
  await flushActiveNoteSave();
  renderSidebarTagCloud(state.notes);
}

/** Remove a tag from the active note */
async function removeTag(tag) {
  if (!state.activeNote) return;
  state.activeNote.tags = (state.activeNote.tags || []).filter(t => t !== tag);
  renderNoteTags(state.activeNote.tags);
  await flushActiveNoteSave();
  renderSidebarTagCloud(state.notes);
}

/** Render the tag cloud above the note list in the sidebar */
function renderSidebarTagCloud(notes) {
  // Collect unique tags from all notes
  const tagCounts = {};
  notes.forEach(n => {
    (n.tags || []).forEach(t => {
      tagCounts[t] = (tagCounts[t] || 0) + 1;
    });
  });

  const allTags = Object.keys(tagCounts);
  const tagCloud = document.getElementById('sidebarTagCloud');
  tagCloud.innerHTML = '';

  if (allTags.length === 0) return;

  // "All" chip to clear filter
  const allChip = document.createElement('button');
  allChip.className = 'tag-filter-chip' + (state.tagFilter === null ? ' active' : '');
  allChip.textContent = 'All';
  allChip.addEventListener('click', () => {
    state.tagFilter = null;
    reloadNotesForActiveNotebook();
  });
  tagCloud.appendChild(allChip);

  allTags.forEach(tag => {
    const chip = document.createElement('button');
    chip.className = 'tag-filter-chip' + (state.tagFilter === tag ? ' active' : '');
    chip.textContent = `${tag} (${tagCounts[tag]})`;
    chip.addEventListener('click', () => {
      state.tagFilter = (state.tagFilter === tag) ? null : tag;
      reloadNotesForActiveNotebook();
    });
    tagCloud.appendChild(chip);
  });
}


// ============================================================================
// FEATURE 3 — POMODORO STUDY TIMER
// ============================================================================

function initPomodoro() {
  // ---- Constants ----
  const POMO_DURATIONS = { focus: 1500, short: 300, long: 900 };
  const CIRCUMFERENCE   = 2 * Math.PI * 18; // r=18

  // ---- DOM ----
  const widget       = document.getElementById('pomodoro-widget');
  const display      = document.getElementById('pomodoro-display');
  const label        = document.getElementById('pomodoro-session-label');
  const dots         = document.querySelectorAll('.pomo-dot');
  const progressArc  = document.getElementById('pomodoro-progress');
  const btnStartPause= document.getElementById('pomodoro-btn-start-pause');
  const btnReset     = document.getElementById('pomodoro-btn-reset');
  const btnSkip      = document.getElementById('pomodoro-btn-skip');

  // ---- State ----
  let sessionType    = 'focus';   // 'focus' | 'short' | 'long'
  let totalDuration  = POMO_DURATIONS.focus;
  let remaining      = totalDuration;
  let isRunning      = false;
  let tickerId       = null;
  let pomodoroCount  = 0;

  // Load persisted count
  const saved = parseInt(localStorage.getItem('studybrain_pomodoro_count'), 10);
  if (!isNaN(saved) && saved >= 0) pomodoroCount = saved;

  // Set SVG circumference
  progressArc.style.strokeDasharray = CIRCUMFERENCE;
  updateRing();
  updateDots();
  updateDisplay();
  applyStateClass();

  // ---- Helpers ----
  function formatTime(secs) {
    const m = Math.floor(secs / 60).toString().padStart(2, '0');
    const s = (secs % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  }

  function updateDisplay() {
    display.textContent = formatTime(remaining);
    document.title = isRunning
      ? `${formatTime(remaining)} · StudyBrain AI`
      : 'StudyBrain AI';
  }

  function updateRing() {
    const fraction  = remaining / totalDuration;
    const offset    = CIRCUMFERENCE * (1 - fraction);
    progressArc.style.strokeDashoffset = offset;
  }

  function updateDots() {
    const filled = pomodoroCount % 4;
    dots.forEach((dot, i) => {
      dot.classList.toggle('pomo-dot--filled', i < filled);
    });
  }

  function applyStateClass() {
    widget.className = '';
    if (!isRunning && sessionType === 'focus' && remaining < totalDuration) widget.classList.add('pomo-paused');
    else if (!isRunning && sessionType === 'focus') widget.classList.add('pomo-idle');
    else if (isRunning && sessionType === 'focus') widget.classList.add('pomo-running');
    else if (sessionType === 'short') widget.classList.add('pomo-break');
    else if (sessionType === 'long')  widget.classList.add('pomo-long-break');

    // Update label
    const labels = { focus: 'Focus', short: 'Short Break', long: 'Long Break' };
    label.textContent = labels[sessionType];

    // Update start/pause icon
    const startIcon  = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>`;
    const pauseIcon  = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>`;
    btnStartPause.innerHTML = isRunning ? pauseIcon : startIcon;
    btnStartPause.setAttribute('aria-label', isRunning ? 'Pause timer' : 'Start timer');
  }

  function loadSession(type) {
    sessionType   = type;
    totalDuration = POMO_DURATIONS[type];
    remaining     = totalDuration;
    isRunning     = false;
    clearInterval(tickerId);
    tickerId      = null;
    updateDisplay();
    updateRing();
    applyStateClass();
  }

  function flashWidget() {
    widget.classList.add('pomo-flash');
    widget.addEventListener('animationend', () => widget.classList.remove('pomo-flash'), { once: true });
  }

  function sendNotification(title, body) {
    if (typeof Notification === 'undefined') return;
    if (Notification.permission === 'granted') {
      new Notification(title, { body, tag: 'studybrain-pomodoro', icon: './icon.svg' });
    }
  }

  function onSessionComplete() {
    clearInterval(tickerId);
    tickerId  = null;
    isRunning = false;
    flashWidget();

    if (sessionType === 'focus') {
      pomodoroCount++;
      localStorage.setItem('studybrain_pomodoro_count', String(pomodoroCount));
      updateDots();

      const isLongBreak = pomodoroCount % 4 === 0;
      const nextType    = isLongBreak ? 'long' : 'short';
      const nextLabel   = isLongBreak ? 'long break (15 min)' : 'short break (5 min)';
      sendNotification('StudyBrain — Focus session complete! 🎉', `Time for a ${nextLabel}.`);
      loadSession(nextType);
      startTicker(); // auto-start break
    } else {
      sendNotification('StudyBrain — Break over! ⏰', 'Ready to focus?');
      loadSession('focus');
      // Don't auto-start focus — let user decide
    }
  }

  function startTicker() {
    isRunning = true;
    applyStateClass();
    tickerId = setInterval(() => {
      remaining--;
      updateDisplay();
      updateRing();
      if (remaining <= 0) onSessionComplete();
    }, 1000);
  }

  // ---- Event handlers ----
  btnStartPause.addEventListener('click', () => {
    // Request notification permission on first user gesture
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      Notification.requestPermission();
    }

    if (isRunning) {
      clearInterval(tickerId);
      tickerId  = null;
      isRunning = false;
      applyStateClass();
    } else {
      startTicker();
    }
  });

  btnReset.addEventListener('click', () => {
    clearInterval(tickerId);
    tickerId  = null;
    isRunning = false;
    remaining = totalDuration;
    updateDisplay();
    updateRing();
    applyStateClass();
  });

  btnSkip.addEventListener('click', () => {
    clearInterval(tickerId);
    tickerId  = null;
    isRunning = true; // so onSessionComplete treats it as running
    onSessionComplete();
  });
}


// ============================================================================
// FEATURE 4 — FOCUSED FLASHCARD REVIEW MODE (Full-Screen Modal)
// ============================================================================

/** Open the flashcard review modal with current note's cards */
function openFcReviewModal() {
  if (!state.activeNote || !state.activeNote.flashcards || state.activeNote.flashcards.length === 0) {
    showToast('No flashcards available yet. Generate a summary first.', 'info');
    return;
  }

  state.fcReviewCards = state.activeNote.flashcards.slice();
  state.fcReviewIndex = 0;
  fcReviewCard.classList.remove('is-flipped');
  renderFcReviewCard();
  flashcardReviewModal.classList.remove('hidden');
  fcReviewCard.focus();
}

function closeFcReviewModal() {
  flashcardReviewModal.classList.add('hidden');
  fcReviewCard.classList.remove('is-flipped');
}

function renderFcReviewCard() {
  const cards = state.fcReviewCards;
  const idx   = state.fcReviewIndex;
  const card  = cards[idx];

  fcReviewQuestion.textContent = card.question;
  fcReviewAnswer.textContent   = card.answer;
  fcReviewCounter.textContent  = `${idx + 1} / ${cards.length}`;
  fcReviewProgressBar.max      = cards.length;
  fcReviewProgressBar.value    = idx + 1;

  // Reset flip on card change
  fcReviewCard.classList.remove('is-flipped');

  // Disable/enable nav buttons (keep Done clickable on last card)
  fcReviewPrev.disabled = idx === 0;
  fcReviewNext.disabled = cards.length === 0;
  fcReviewNext.textContent = idx === cards.length - 1 ? 'Done ✓' : 'Next →';
}

function toggleFcReviewFlip() {
  fcReviewCard.classList.toggle('is-flipped');
}

function navigateFcReview(direction) {
  const next = state.fcReviewIndex + direction;
  if (next < 0 || next > state.fcReviewCards.length - 1) {
    if (direction === 1 && next >= state.fcReviewCards.length) {
      closeFcReviewModal();
    }
    return;
  }
  state.fcReviewIndex = next;
  renderFcReviewCard();
}


// ============================================================================
// FEATURE 5 — NOTE TEMPLATES
// ============================================================================

const NOTE_TEMPLATES = {
  cornell: {
    title: 'Cornell Notes — [Topic]',
    content:
`## Cornell Notes
**Course:** 
**Date:** ${new Date().toLocaleDateString()}
**Topic:** 

---

### 📌 Cue Column (Key Questions & Concepts)
- Q: 
- Q: 
- Q: 

---

### 📝 Notes Column (Main Ideas & Details)



---

### 💡 Summary
Write a 2–3 sentence summary of the key ideas from this lecture:

`
  },
  lecture: {
    title: 'Lecture Notes — [Subject]',
    content:
`## Lecture Notes
**Course:** 
**Instructor:** 
**Date:** ${new Date().toLocaleDateString()}

---

### 🎯 Learning Objectives
1. 
2. 
3. 

---

### 📖 Key Concepts



---

### 🔍 Examples & Applications



---

### ❓ Questions & Clarifications



---

### 🔗 Connections to Previous Material


`
  },
  research: {
    title: 'Research Paper — [Title]',
    content:
`## Research Paper Analysis
**Title:** 
**Authors:** 
**Year:** 
**Source:** 

---

### 📝 Abstract Summary



---

### 🧪 Methodology
**Study Design:** 
**Sample / Dataset:** 
**Key Methods:** 

---

### 📊 Key Findings



---

### 💬 Discussion & Implications



---

### ⚠️ Limitations & Research Gaps



---

### 📌 Personal Notes & Takeaways


`
  },
  meeting: {
    title: 'Meeting Notes — [Date]',
    content:
`## Meeting Notes
**Date:** ${new Date().toLocaleDateString()}
**Time:** 
**Location / Platform:** 

---

### 👥 Attendees
- 

---

### 📋 Agenda
1. 
2. 
3. 

---

### 🗒️ Discussion & Notes



---

### ✅ Decisions Made
- 

---

### 🏃 Action Items
| Task | Owner | Due Date |
|------|-------|----------|
|      |       |          |

---

### 📅 Next Meeting


`
  }
};

/** Apply a named template to the active note */
async function applyNoteTemplate(templateKey) {
  if (!state.activeNote) return;
  const tpl = NOTE_TEMPLATES[templateKey];
  if (!tpl) return;

  if (notesInput.value.trim() && notesInput.value.trim() !== '') {
    if (!confirm('This will replace the current note content with the template. Continue?')) return;
  }

  noteTitleInput.value = tpl.title;
  notesInput.value     = tpl.content;
  handleNoteInput();
  notesInput.focus();
  notesInput.setSelectionRange(0, 0);
  notesInput.scrollTop = 0;
}

