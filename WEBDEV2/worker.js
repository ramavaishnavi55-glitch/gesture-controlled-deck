/**
 * ============================================================================
 * worker.js - Background AI Processing Thread (Web Worker)
 * ============================================================================
 * 
 * WHY A WEB WORKER?
 * In JavaScript, the main browser thread handles rendering, user clicks, and animations.
 * Running heavy Machine Learning (Deep Learning / ONNX models) directly on the main thread
 * would freeze the UI and make the tab unresponsive ("Page Unresponsive" warning).
 * 
 * By offloading the model downloading, tensor computation, and token generation
 * to this background Web Worker thread, the main webpage UI stays buttery smooth (60 FPS).
 *
 * COMMUNICATION PATTERN:
 * script.js (Main Thread) <--- postMessage() / onmessage ---> worker.js (Background Thread)
 */

// 1. Import Transformers.js from CDN using ES Module syntax
// Transformers.js allows running state-of-the-art Hugging Face models directly in browser via WebAssembly (WASM) & ONNX Runtime.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2';

// 2. Configure Environment Flags
// Disable looking for local models on a backend server (since we are a 100% client-side app).
env.allowLocalModels = false;

// Ensure browser CacheStorage (Cache API) is enabled so weights are downloaded only ONCE and cached locally for offline use.
env.useBrowserCache = true;

/**
 * Singleton Pattern: Pipeline Manager
 * We use a Singleton class so that the neural network weights (~150MB-300MB) are loaded
 * into browser memory exactly once. Subsequent summarization calls reuse this instance.
 */
class SummarizerPipeline {
  // 'summarization' pipeline maps to seq2seq models like BART / T5
  static task = 'summarization';

  // Xenova/distilbart-cnn-6-6: Quantized ONNX model specifically trained for abstractive summarization.
  // It provides high summarization accuracy while remaining small enough for client-side execution.
  static model = 'Xenova/distilbart-cnn-6-6';

  static instance = null;

  /**
   * Retrieves or instantiates the pipeline instance.
   * @param {Function} progressCallback - Callback invoked during downloading stages
   */
  static async getInstance(progressCallback = null) {
    if (this.instance === null) {
      console.log(`[Worker] Initializing ${this.model}...`);
      this.instance = await pipeline(this.task, this.model, {
        progress_callback: progressCallback,
      });
      console.log(`[Worker] Model ${this.model} loaded successfully into memory.`);
    }
    return this.instance;
  }
}

/**
 * Singleton Pattern: Whisper Speech-to-Text Pipeline Manager
 * Runs 100% in-browser speech transcription using Xenova/whisper-tiny.en.
 */
class TranscriberPipeline {
  static task = 'automatic-speech-recognition';
  static model = 'Xenova/whisper-tiny.en';
  static instance = null;

  static async getInstance(progressCallback = null) {
    if (this.instance === null) {
      console.log(`[Worker] Initializing ${this.model}...`);
      this.instance = await pipeline(this.task, this.model, {
        progress_callback: progressCallback,
      });
      console.log(`[Worker] Speech model ${this.model} loaded successfully into memory.`);
    }
    return this.instance;
  }
}

/**
 * Prepares long uploaded lecture text for seq2seq summarization models (~1024 tokens)
 * by sampling representative segments across beginning, middle, and end.
 */
function prepareTextForSummarizer(rawText, maxChars = 3400) {
  const cleaned = String(rawText || '').replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxChars) return cleaned;

  const headLen = Math.floor(maxChars * 0.45);
  const midLen = Math.floor(maxChars * 0.3);
  const tailLen = maxChars - headLen - midLen;
  const midStart = Math.max(headLen, Math.floor((cleaned.length - midLen) / 2));

  return [
    cleaned.slice(0, headLen).trim(),
    cleaned.slice(midStart, midStart + midLen).trim(),
    cleaned.slice(cleaned.length - tailLen).trim()
  ].filter(Boolean).join(' ... ');
}

/**
 * Message Event Listener:
 * Receives execution tasks from the main UI thread (script.js).
 */
self.addEventListener('message', async (event) => {
  const { action, text, prompt, options, audio } = event.data;

  // --------------------------------------------------------------------------
  // ACTION: SUMMARIZE / GENERATE STRUCTURED STUDY PACK
  // --------------------------------------------------------------------------
  if (action === 'summarize' || action === 'generate_study_pack') {
    try {
      // Step A: Notify main thread that pipeline retrieval has started
      self.postMessage({
        type: 'status',
        status: 'loading_model',
        message: 'Loading neural network into browser memory...'
      });

      // Step B: Load or fetch cached pipeline with a progress callback
      const summarizer = await SummarizerPipeline.getInstance((progressData) => {
        // Forward downloading progress (file names, % loaded, total bytes) to UI
        self.postMessage({
          type: 'download_progress',
          data: progressData
        });
      });

      // Step C: Notify that model is ready and inference has begun
      self.postMessage({
        type: 'status',
        status: 'generating',
        message: 'Generating cohesive Summary, Key Points & Flashcards...'
      });

      // Step D: Calculate token boundaries for cohesive 3-5 sentence overview
      const maxNewTokens = options?.maxTokens || 175;
      const minNewTokens = options?.minTokens || 70;
      const preparedInput = prepareTextForSummarizer(text);

      const startTime = performance.now();

      // Step E: Run inference!
      // Note: distilbart-cnn-6-6 is a summarization-only model that does not follow
      // JSON instruction prompts, so we feed clean document text to obtain a clean
      // overview and pair it with the structured parser in script.js.
      const result = await summarizer(preparedInput, {
        max_new_tokens: maxNewTokens,
        min_new_tokens: minNewTokens,
        temperature: 0.7,
        repetition_penalty: 1.15,
        no_repeat_ngram_size: 3,
      });

      const inferenceTimeMs = Math.round(performance.now() - startTime);

      // Step F: Extract generated string from the returned pipeline structure
      const rawOutput = (result[0]?.summary_text || result[0]?.generated_text || '').trim();

      // Step G: Send completed result back to script.js for JSON / fallback parsing
      self.postMessage({
        type: 'complete',
        summary: rawOutput,
        rawOutput: rawOutput,
        modelType: 'summarization-only',
        promptUsed: prompt || '',
        inferenceTimeMs: inferenceTimeMs
      });

    } catch (error) {
      console.error('[Worker Error]:', error);
      self.postMessage({
        type: 'error',
        error: error.message || 'An error occurred during in-browser model execution.'
      });
    }
  }

  // --------------------------------------------------------------------------
  // ACTION: TRANSCRIBE AUDIO (Whisper Tiny In-Browser ASR)
  // --------------------------------------------------------------------------
  else if (action === 'transcribe') {
    try {
      self.postMessage({
        type: 'status',
        status: 'loading_model',
        message: 'Loading Whisper speech recognition model into browser memory...'
      });

      const transcriber = await TranscriberPipeline.getInstance((progressData) => {
        self.postMessage({
          type: 'download_progress',
          data: progressData
        });
      });

      self.postMessage({
        type: 'status',
        status: 'transcribing',
        message: 'Transcribing lecture audio locally with Whisper...'
      });

      const startTime = performance.now();
      const result = await transcriber(audio, {
        chunk_length_s: 30,
        stride_length_s: 5,
        return_timestamps: false
      });

      const inferenceTimeMs = Math.round(performance.now() - startTime);
      const transcriptText = (result?.text || '').trim();

      self.postMessage({
        type: 'transcribe_complete',
        text: transcriptText,
        inferenceTimeMs: inferenceTimeMs
      });
    } catch (error) {
      console.error('[Worker Transcribe Error]:', error);
      self.postMessage({
        type: 'transcribe_error',
        error: error.message || 'An error occurred during in-browser audio transcription.'
      });
    }
  }

  // --------------------------------------------------------------------------
  // ACTION: PRELOAD (Optional pre-warming of model)
  // --------------------------------------------------------------------------
  else if (action === 'preload') {
    try {
      await SummarizerPipeline.getInstance((progressData) => {
        self.postMessage({
          type: 'download_progress',
          data: progressData
        });
      });
      self.postMessage({
        type: 'status',
        status: 'ready',
        message: 'AI Model cached and ready.'
      });
    } catch (error) {
      console.warn('[Worker Preload Warning]:', error);
    }
  }
});
