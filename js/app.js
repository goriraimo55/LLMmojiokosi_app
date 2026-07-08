"use strict";

/* =========================================================
 * ローカル文字起こしアプリ
 *  - 音声/動画ファイルをブラウザ内でデコード → 16kHz モノラル WAV に変換
 *  - LM Studio 等の OpenAI 互換 API へチャンク単位で送信して文字起こし
 * ========================================================= */

const TARGET_SAMPLE_RATE = 16000;
const SETTINGS_KEY = "lmstudio-transcriber-settings";

const $ = (sel) => document.querySelector(sel);

const els = {
  baseUrl: $("#base-url"),
  testBtn: $("#test-connection"),
  connStatus: $("#connection-status"),
  modelName: $("#model-name"),
  modelList: $("#model-list"),
  language: $("#language"),
  chunkSeconds: $("#chunk-seconds"),
  postProcess: $("#post-process"),
  postProcessOptions: $("#post-process-options"),
  postModel: $("#post-model"),
  dropZone: $("#drop-zone"),
  fileInput: $("#file-input"),
  fileInfo: $("#file-info"),
  startBtn: $("#start-btn"),
  cancelBtn: $("#cancel-btn"),
  progressArea: $("#progress-area"),
  progressBar: $("#progress-bar"),
  progressText: $("#progress-text"),
  resultOutput: $("#result-output"),
  showTimestamps: $("#show-timestamps"),
  copyBtn: $("#copy-btn"),
  downloadTxtBtn: $("#download-txt-btn"),
  downloadSrtBtn: $("#download-srt-btn"),
};

/** 現在の状態 */
const state = {
  file: null,          // 選択されたファイル
  samples: null,       // Float32Array(16kHz モノラル)
  duration: 0,         // 秒
  segments: [],        // { start, end, text, error? }
  running: false,
  abortController: null,
};

/* =========================================================
 * 設定の保存・復元
 * ========================================================= */

function saveSettings() {
  const settings = {
    baseUrl: els.baseUrl.value,
    mode: getMode(),
    modelName: els.modelName.value,
    language: els.language.value,
    chunkSeconds: els.chunkSeconds.value,
    postProcess: els.postProcess.checked,
    postModel: els.postModel.value,
  };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch (_) { /* プライベートブラウズ等では保存しない */ }
}

function loadSettings() {
  let settings;
  try {
    settings = JSON.parse(localStorage.getItem(SETTINGS_KEY));
  } catch (_) { return; }
  if (!settings) return;

  if (settings.baseUrl) els.baseUrl.value = settings.baseUrl;
  if (settings.modelName) els.modelName.value = settings.modelName;
  if (settings.language !== undefined) els.language.value = settings.language;
  if (settings.chunkSeconds) els.chunkSeconds.value = settings.chunkSeconds;
  if (settings.postModel) els.postModel.value = settings.postModel;
  els.postProcess.checked = !!settings.postProcess;
  els.postProcessOptions.classList.toggle("hidden", !settings.postProcess);
  const radio = document.querySelector(`input[name="mode"][value="${settings.mode}"]`);
  if (radio) radio.checked = true;
}

function getMode() {
  return document.querySelector('input[name="mode"]:checked').value;
}

/** ベースURL(末尾スラッシュを除去) */
function getBaseUrl() {
  return els.baseUrl.value.trim().replace(/\/+$/, "");
}

/* =========================================================
 * 接続テスト・モデル一覧取得
 * ========================================================= */

async function testConnection() {
  const base = getBaseUrl();
  setStatus("接続中…", "");
  els.testBtn.disabled = true;
  try {
    const res = await fetch(`${base}/models`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const models = (data.data || []).map((m) => m.id);

    els.modelList.innerHTML = "";
    for (const id of models) {
      const opt = document.createElement("option");
      opt.value = id;
      els.modelList.appendChild(opt);
    }
    setStatus(`✅ 接続成功(モデル ${models.length} 件)`, "ok");
    if (!els.modelName.value && models.length > 0) {
      els.modelName.value = models[0];
    }
  } catch (err) {
    setStatus(
      `❌ 接続できません: ${err.message}。LM Studioのサーバー起動とCORS設定を確認してください。`,
      "error"
    );
  } finally {
    els.testBtn.disabled = false;
    saveSettings();
  }
}

function setStatus(message, cls) {
  els.connStatus.textContent = message;
  els.connStatus.className = `status ${cls}`;
}

/* =========================================================
 * ファイル選択と音声デコード
 * ========================================================= */

async function handleFile(file) {
  if (!file) return;
  state.file = file;
  state.samples = null;
  state.duration = 0;

  els.fileInfo.classList.remove("hidden");
  els.fileInfo.textContent = `⏳ 「${file.name}」の音声を解析中…`;
  els.startBtn.disabled = true;

  try {
    state.samples = await decodeToMono16k(file);
    state.duration = state.samples.length / TARGET_SAMPLE_RATE;
    els.fileInfo.innerHTML =
      `🎵 <strong>${escapeHtml(file.name)}</strong>` +
      `(${formatBytes(file.size)} / 長さ ${formatTime(state.duration)})`;
    els.startBtn.disabled = false;
  } catch (err) {
    els.fileInfo.innerHTML =
      `❌ このファイルから音声を取り出せませんでした。` +
      `ブラウザが対応していない形式の可能性があります。<br>` +
      `<span class="hint">${escapeHtml(String(err.message || err))}</span>`;
  }
}

/**
 * 音声・動画ファイルをデコードし、16kHz モノラルの Float32Array に変換する。
 * 動画(mp4 等)でも音声トラックだけが抽出される。
 */
async function decodeToMono16k(file) {
  const arrayBuffer = await file.arrayBuffer();

  const decodeCtx = new (window.AudioContext || window.webkitAudioContext)();
  let decoded;
  try {
    decoded = await decodeCtx.decodeAudioData(arrayBuffer);
  } finally {
    decodeCtx.close();
  }

  if (decoded.sampleRate === TARGET_SAMPLE_RATE && decoded.numberOfChannels === 1) {
    return decoded.getChannelData(0);
  }

  // OfflineAudioContext でリサンプリング + モノラル化
  const length = Math.ceil(decoded.duration * TARGET_SAMPLE_RATE);
  const offline = new OfflineAudioContext(1, length, TARGET_SAMPLE_RATE);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start(0);
  const rendered = await offline.startRendering();
  return rendered.getChannelData(0);
}

/** Float32Array → 16bit PCM WAV Blob */
function encodeWav(samples, sampleRate) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeString = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeString(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);           // fmt チャンクサイズ
  view.setUint16(20, 1, true);            // PCM
  view.setUint16(22, 1, true);            // モノラル
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // バイトレート
  view.setUint16(32, 2, true);            // ブロックアライン
  view.setUint16(34, 16, true);           // ビット深度
  writeString(36, "data");
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

/* =========================================================
 * 文字起こし本体
 * ========================================================= */

async function startTranscription() {
  if (!state.samples || state.running) return;
  saveSettings();

  state.running = true;
  state.abortController = new AbortController();
  state.segments = [];

  els.startBtn.disabled = true;
  els.cancelBtn.classList.remove("hidden");
  els.progressArea.classList.remove("hidden");
  els.resultOutput.innerHTML = "";
  setResultButtonsEnabled(false);

  const chunkSeconds = Math.max(10, Number(els.chunkSeconds.value) || 60);
  const chunkSamples = chunkSeconds * TARGET_SAMPLE_RATE;
  const totalChunks = Math.ceil(state.samples.length / chunkSamples);
  const mode = getMode();

  try {
    for (let i = 0; i < totalChunks; i++) {
      if (state.abortController.signal.aborted) break;

      const startSample = i * chunkSamples;
      const endSample = Math.min(startSample + chunkSamples, state.samples.length);
      const segment = {
        start: startSample / TARGET_SAMPLE_RATE,
        end: endSample / TARGET_SAMPLE_RATE,
        text: "",
      };

      updateProgress(i, totalChunks, `チャンク ${i + 1}/${totalChunks} を文字起こし中…`);

      const wavBlob = encodeWav(state.samples.subarray(startSample, endSample), TARGET_SAMPLE_RATE);

      try {
        segment.text = mode === "transcriptions"
          ? await transcribeViaWhisperApi(wavBlob)
          : await transcribeViaChatApi(wavBlob);
      } catch (err) {
        if (err.name === "AbortError") break;
        segment.text = `[エラー] ${err.message}`;
        segment.error = true;
      }

      state.segments.push(segment);
      renderSegment(segment);
    }

    // 整形(任意)
    if (!state.abortController.signal.aborted &&
        els.postProcess.checked &&
        state.segments.some((s) => !s.error && s.text.trim())) {
      updateProgress(totalChunks, totalChunks, "LLMでテキストを整形中…");
      await postProcessResult();
    }

    if (state.abortController.signal.aborted) {
      updateProgress(0, 1, "キャンセルしました");
    } else {
      updateProgress(totalChunks, totalChunks, `✅ 完了(${state.segments.length} チャンク)`);
    }
  } finally {
    state.running = false;
    els.startBtn.disabled = false;
    els.cancelBtn.classList.add("hidden");
    setResultButtonsEnabled(state.segments.length > 0);
  }
}

/** OpenAI 互換 /audio/transcriptions(Whisper 系サーバー) */
async function transcribeViaWhisperApi(wavBlob) {
  const form = new FormData();
  form.append("file", wavBlob, "chunk.wav");
  const model = els.modelName.value.trim();
  if (model) form.append("model", model);
  const language = els.language.value.trim();
  if (language) form.append("language", language);
  form.append("response_format", "json");

  const res = await fetch(`${getBaseUrl()}/audio/transcriptions`, {
    method: "POST",
    body: form,
    signal: state.abortController.signal,
  });
  if (!res.ok) throw new Error(await readApiError(res));
  const data = await res.json();
  return (data.text || "").trim();
}

/** チャット API + input_audio(音声入力対応モデル) */
async function transcribeViaChatApi(wavBlob) {
  const base64 = await blobToBase64(wavBlob);
  const language = els.language.value.trim();
  const langNote = language ? `音声の言語は「${language}」です。` : "";

  const body = {
    messages: [
      {
        role: "system",
        content:
          "あなたは正確な文字起こしエンジンです。与えられた音声を一字一句忠実に文字起こしし、" +
          "その内容のみを出力してください。説明・前置き・翻訳・要約は一切不要です。" +
          "音声が無音の場合は何も出力しないでください。" + langNote,
      },
      {
        role: "user",
        content: [
          { type: "text", text: "この音声を文字起こししてください。" },
          { type: "input_audio", input_audio: { data: base64, format: "wav" } },
        ],
      },
    ],
    temperature: 0,
    stream: false,
  };
  const model = els.modelName.value.trim();
  if (model) body.model = model;

  const res = await fetch(`${getBaseUrl()}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: state.abortController.signal,
  });
  if (!res.ok) throw new Error(await readApiError(res));
  const data = await res.json();
  return (data.choices?.[0]?.message?.content || "").trim();
}

/** 文字起こし結果全体を LLM で整形して 1 セグメントにまとめる */
async function postProcessResult() {
  const rawText = state.segments
    .filter((s) => !s.error)
    .map((s) => s.text)
    .join("\n")
    .trim();
  if (!rawText) return;

  const body = {
    messages: [
      {
        role: "system",
        content:
          "以下は音声の文字起こし結果です。内容を変えずに、誤変換の修正・句読点の補正・" +
          "適切な段落分けだけを行って、整形後のテキストのみを出力してください。",
      },
      { role: "user", content: rawText },
    ],
    temperature: 0,
    stream: false,
  };
  const model = els.postModel.value.trim() || els.modelName.value.trim();
  if (model) body.model = model;

  try {
    const res = await fetch(`${getBaseUrl()}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: state.abortController.signal,
    });
    if (!res.ok) throw new Error(await readApiError(res));
    const data = await res.json();
    const polished = (data.choices?.[0]?.message?.content || "").trim();
    if (polished) {
      const segment = {
        start: 0,
        end: state.duration,
        text: "――― 整形後テキスト ―――\n" + polished,
      };
      state.segments.push(segment);
      renderSegment(segment);
    }
  } catch (err) {
    if (err.name === "AbortError") return;
    const segment = {
      start: 0, end: 0,
      text: `[整形エラー] ${err.message}`,
      error: true,
    };
    state.segments.push(segment);
    renderSegment(segment);
  }
}

/** エラーレスポンスから読みやすいメッセージを作る */
async function readApiError(res) {
  let detail = "";
  try {
    const data = await res.json();
    detail = data.error?.message || data.error || JSON.stringify(data);
  } catch (_) { /* JSON でない場合は無視 */ }
  return `HTTP ${res.status}${detail ? ` — ${detail}` : ""}`;
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/* =========================================================
 * 表示・出力
 * ========================================================= */

function renderSegment(segment) {
  const div = document.createElement("div");
  div.className = "segment" + (segment.error ? " error-segment" : "");

  const ts = document.createElement("span");
  ts.className = "ts";
  ts.textContent = `[${formatTime(segment.start)} → ${formatTime(segment.end)}]`;

  const text = document.createElement("span");
  text.className = "text";
  text.textContent = segment.text || "(無音)";

  div.appendChild(ts);
  div.appendChild(text);
  els.resultOutput.appendChild(div);
  els.resultOutput.scrollTop = els.resultOutput.scrollHeight;
}

function updateProgress(done, total, message) {
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  els.progressBar.style.width = `${percent}%`;
  els.progressText.textContent = message;
}

function setResultButtonsEnabled(enabled) {
  els.copyBtn.disabled = !enabled;
  els.downloadTxtBtn.disabled = !enabled;
  els.downloadSrtBtn.disabled = !enabled;
}

function getPlainText() {
  return state.segments
    .filter((s) => !s.error)
    .map((s) => s.text)
    .filter((t) => t.trim())
    .join("\n\n");
}

function getSrtText() {
  let index = 1;
  const lines = [];
  for (const s of state.segments) {
    if (s.error || !s.text.trim() || s.text.startsWith("――― 整形後テキスト")) continue;
    lines.push(String(index++));
    lines.push(`${formatSrtTime(s.start)} --> ${formatSrtTime(s.end)}`);
    lines.push(s.text.trim());
    lines.push("");
  }
  return lines.join("\n");
}

function downloadText(text, filename) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function baseFilename() {
  const name = state.file ? state.file.name.replace(/\.[^.]+$/, "") : "transcript";
  return name || "transcript";
}

/* =========================================================
 * ユーティリティ
 * ========================================================= */

function formatTime(totalSeconds) {
  const s = Math.floor(totalSeconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function formatSrtTime(totalSeconds) {
  const ms = Math.floor((totalSeconds % 1) * 1000);
  const s = Math.floor(totalSeconds);
  const h = String(Math.floor(s / 3600)).padStart(2, "0");
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const sec = String(s % 60).padStart(2, "0");
  return `${h}:${m}:${sec},${String(ms).padStart(3, "0")}`;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

/* =========================================================
 * イベント登録
 * ========================================================= */

function init() {
  loadSettings();

  els.testBtn.addEventListener("click", testConnection);

  // 設定変更の保存
  for (const el of [els.baseUrl, els.modelName, els.language, els.chunkSeconds, els.postModel]) {
    el.addEventListener("change", saveSettings);
  }
  for (const radio of document.querySelectorAll('input[name="mode"]')) {
    radio.addEventListener("change", saveSettings);
  }

  els.postProcess.addEventListener("change", () => {
    els.postProcessOptions.classList.toggle("hidden", !els.postProcess.checked);
    saveSettings();
  });

  // ファイル選択
  els.dropZone.addEventListener("click", () => els.fileInput.click());
  els.dropZone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      els.fileInput.click();
    }
  });
  els.fileInput.addEventListener("change", () => handleFile(els.fileInput.files[0]));

  els.dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    els.dropZone.classList.add("dragover");
  });
  els.dropZone.addEventListener("dragleave", () => els.dropZone.classList.remove("dragover"));
  els.dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    els.dropZone.classList.remove("dragover");
    handleFile(e.dataTransfer.files[0]);
  });

  // 実行・キャンセル
  els.startBtn.addEventListener("click", startTranscription);
  els.cancelBtn.addEventListener("click", () => {
    if (state.abortController) state.abortController.abort();
  });

  // 結果操作
  els.showTimestamps.addEventListener("change", () => {
    document.body.classList.toggle("hide-ts", !els.showTimestamps.checked);
  });
  els.copyBtn.addEventListener("click", async () => {
    await navigator.clipboard.writeText(getPlainText());
    els.copyBtn.textContent = "コピーしました ✓";
    setTimeout(() => (els.copyBtn.textContent = "コピー"), 1500);
  });
  els.downloadTxtBtn.addEventListener("click", () =>
    downloadText(getPlainText(), `${baseFilename()}.txt`));
  els.downloadSrtBtn.addEventListener("click", () =>
    downloadText(getSrtText(), `${baseFilename()}.srt`));
}

init();
