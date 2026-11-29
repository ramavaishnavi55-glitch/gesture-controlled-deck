# 🧠 StudyBrain AI: Privacy-First In-Browser Notes Summarizer & Multi-Course Workspace

A 100% offline-capable, client-side AI study assistant built with **HTML5**, **CSS3**, **Vanilla JavaScript (ES6+)**, **IndexedDB**, and **Hugging Face Transformers.js**.

---

## 🌟 Key Features

1. **📁 Multi-Course & Notebook Workspace (IndexedDB)**
   - Organize notes by **Course / Subject** (e.g., CS301 - Deep Learning, Biology, History) with custom color tags.
   - Built on a native, promise-based **IndexedDB** database engine (`studybrain_db`), removing the browser's 5MB localStorage limit and supporting gigabytes of academic content.
   - Instant search bar with real-time text matching across note titles, body content, and AI summaries.
   - Collapsible course sidebar with quick keyboard shortcut (`Ctrl+B` or `Cmd+B`).

2. **🔒 100% Client-Side Privacy (No Backend / No API Keys)**
   - Text summarization runs entirely inside your browser using **WebAssembly (WASM)** and **Transformers.js**.
   - Your lecture notes, study cards, and courses never touch any external server or cloud database.

3. **⚡ Non-Blocking Web Worker Architecture**
   - The deep learning model (`Xenova/distilbart-cnn-6-6`) runs in a background thread (`worker.js`).
   - The browser UI stays responsive at 60 FPS without stutter or lag during generation.

4. **🎴 Active-Recall Study Flashcards & Key Bullets**
   - Automatically parses generated summaries into **High-Yield Key Takeaways**.
   - Automatically generates **3D Interactive Flip-Cards** (Click or press Space to flip between Question and Answer) with "Flip All" mode.

5. **💾 Local Persistence, Theming & Data Portability**
   - Auto-saves every keystroke to IndexedDB.
   - Dark & Light mode toggle with CSS custom properties.
   - **Backup & Restore**: Export the entire multi-course workspace into a portable JSON file to back up or migrate between devices.
   - One-click **Copy Summary** and **Export to Markdown (.md)**.

6. **📄 Multi-Format Document & OCR Extraction (PDF.js + JSZip + Tesseract.js)**
   - Drag and drop lecture materials (`.pdf`, `.docx`, `.pptx`, `.txt`, `.md`, or images `.png`, `.jpg`, `.webp`) directly into the workspace.
   - Extracts text from PDFs, Word documents (`.docx`), PowerPoint decks + speaker notes (`.pptx`), and runs 100% client-side **Tesseract.js OCR** on uploaded images and scanned image-only PDF pages.
   - Automatically names notes using the file name and feeds extracted text into the AI summarizer.

7. **🎯 Interactive AI Practice Exam (MCQ Generator)**
   - Automatically generates 3-5 multiple-choice questions from lecture concepts with 4 options per question.
   - Instant visual feedback: Green for correct answers, red for incorrect selections, with correct answers highlighted.
   - Includes detailed educational rationales/explanations for every question and live score tracking (`Score: X / Y (%)`).
   - One-click "Retake Quiz" to clear selections and re-test understanding, with results saved to IndexedDB.

8. **📲 Installable PWA & Service Worker Offline App Shell**
   - Includes `manifest.json`, `icon.svg`, and `sw.js` to pre-cache the entire app shell (`index.html`, `style.css`, `script.js`, `worker.js`) and cache CDN dependencies (`PDF.js`, `JSZip`, `Tesseract.js`, `Transformers.js`, fonts) for launching offline.
   - Live online/offline status badge and one-click PWA install prompt when supported by the browser.

9. **📝 Markdown Formatting Toolbar & Live Preview**
   - Formatting toolbar for Bold, Italic, Headings, Bullet/Numbered Lists, Quotes, Code, and Markdown Tables.
   - Switch instantly between **Edit**, **Split** (side-by-side live preview), and **Preview** modes with XSS-safe Markdown rendering (including GFM tables).

10. **🎙️ Audio Lecture Recording & Local Whisper Transcription**
    - Record live lectures with the microphone button using Web Speech API dictation (`SpeechRecognition`) and `MediaRecorder`.
    - Automatically falls back to **100% local in-browser Whisper (`Xenova/whisper-tiny.en`)** via Web Worker when offline or when uploading/dropping `.mp3`, `.wav`, `.m4a`, `.ogg`, `.webm`, or `.flac` audio files.

11. **✏️ Custom Flashcard Editor & Anki / CSV Export**
    - Create, edit, and delete individual flashcards directly inside the Study Flashcards tab, synced automatically with IndexedDB and the SM-2 Spaced Repetition queue.
    - Export any deck directly to **Anki Desktop** (`#separator:tab` `.txt`) or standard **RFC-4180 CSV** (`.csv`) with note tags included.

---

## 📁 Project Structure

```text
WEBDEV2/
├── index.html        # Multi-course workspace layout, collapsible sidebar & modal dialogs
├── style.css         # CSS variables, 3D flip-card transforms, sidebar styling & responsive grid
├── script.js         # IndexedDB data engine, document/OCR parser, SW registration & UI controller
├── worker.js         # Dedicated Web Worker running Transformers.js in the background
├── sw.js             # Service Worker for offline app-shell and CDN asset caching
├── manifest.json     # PWA Web App Manifest
├── icon.svg          # Vector app icon for PWA installation
├── tests.html        # Browser QA test runner
├── test-suite.js     # Automated Node.js unit & integration tests
└── README.md         # Documentation & quick start guide
```

---

## 🚀 How to Run the Project Locally

Because this project uses **Web Workers with ES Modules** (`new Worker('worker.js', { type: 'module' })`) and the **Cache API**, modern browsers require the files to be served via an HTTP server rather than the `file:///` protocol for security reasons.

### Option 1: Using Python (Recommended)
Open PowerShell or your terminal in the `WEBDEV2` folder and run:

```bash
# Python 3
python -m http.server 8000
```
Then open your browser and navigate to:
👉 `http://localhost:8000`

---

### Option 2: Using VS Code Live Server
1. Open the `WEBDEV2` folder in VS Code.
2. Install the **"Live Server"** extension if you haven't already.
3. Right-click `index.html` and click **"Open with Live Server"**.

---

### Option 3: Using Node.js (npx)
```bash
npx serve .
```

---

## 🧠 System Architecture

```
+-------------------------------------------------------------------------+
| Browser Main Thread (script.js)                                         |
| - Course/Notebook dropdown & Color swatch picker                        |
| - Fast IndexedDB queries (Notebooks Store + Notes Store)                |
| - Live search across titles, contents & summaries                       |
| - 3D Active-Recall Flashcard generator                                  |
| - Theme toggle & Keyboard shortcuts (Ctrl+B)                            |
+------------------------------------+------------------------------------+
                                     |
                         postMessage | onmessage
                                     v
+-------------------------------------------------------------------------+
| Background Web Worker (worker.js)                                       |
| - Hugging Face Transformers.js (@xenova/transformers)                   |
| - ONNX Runtime Web (WASM backend)                                       |
| - Model: Xenova/distilbart-cnn-6-6                                      |
| - Automatic caching in browser CacheStorage                             |
+-------------------------------------------------------------------------+
```
