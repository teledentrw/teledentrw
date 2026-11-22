
/*
 * TeleDent Rwanda - AI Clinical Assistant
 *
 * Cloudflare Worker:
 * GET  /ai-settings
 * POST /ai-chat
 *
 * JSON requests:
 * { message: "question" }
 *
 * Multipart requests:
 * message: question
 * attachments: one or more uploaded files
 *
 * The Worker must support multipart/form-data
 * and securely process the uploaded files.
 */

(() => {
  'use strict';

  if (document.getElementById('td-ai-widget')) return;

  const API = 'https://teledentalrwanda.sangoblaise51.workers.dev';
  const MAX_MESSAGE = 4000;
  const MAX_FILES = 5;
  const MAX_FILE_SIZE = 10 * 1024 * 1024;
  const TIMEOUT = 60000;

  const ALLOWED_FILES = [
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'application/pdf',
    'text/plain',
    'audio/webm',
    'audio/wav',
    'audio/mpeg',
    'audio/mp4',
    'audio/ogg'
  ];

  const $ = (selector, parent = root) =>
    parent.querySelector(selector);

  let root;
  let selectedFiles = [];
  let busy = false;
  let recorder = null;
  let recordingStream = null;
  let recordingChunks = [];
  let recording = false;
  let recognition = null;
  let settings = {};

  function safeColor(value) {
    return /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(
      String(value || '')
    ) ? value : '#0a4d8c';
  }

  async function request(url, options = {}, timeout = TIMEOUT) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          data.error || data.message || `Server error: ${response.status}`
        );
      }

      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  function addMessage(message, type = 'bot', error = false) {
    const item = document.createElement('div');

    item.className =
      `td-message td-${type}` +
      (error ? ' td-error' : '');

    item.textContent = String(message || '');

    $('#td-messages').appendChild(item);

    $('#td-messages').scrollTop =
      $('#td-messages').scrollHeight;

    return item;
  }

  function setBusy(value) {
    busy = value;

    $('#td-send').disabled = value;
    $('#td-input').disabled = value;
    $('#td-attach').disabled = value;
    $('#td-record').disabled = value;
    $('#td-voice').disabled = value;

    $('#td-send').textContent = value ? 'Sending…' : 'Send';

    $('#td-typing').hidden = !value;
  }

  function fileIcon(file) {
    if (file.type.startsWith('image/')) return '🖼️';
    if (file.type.startsWith('audio/')) return '🎧';
    if (file.type === 'application/pdf') return '📕';
    return '📄';
  }

  function formatSize(bytes) {
    return bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(0)} KB`
      : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function renderAttachments() {
    const container = $('#td-attachments');
    container.replaceChildren();

    selectedFiles.forEach((file, index) => {
      const card = document.createElement('div');
      card.className = 'td-attachment';

      const icon = document.createElement('span');
      icon.textContent = fileIcon(file);

      const info = document.createElement('span');
      info.className = 'td-file-info';

      const name = document.createElement('strong');
      name.textContent = file.name;

      const size = document.createElement('small');
      size.textContent = formatSize(file.size);

      info.append(name, size);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '×';
      remove.setAttribute('aria-label', `Remove ${file.name}`);

      remove.addEventListener('click', () => {
        selectedFiles.splice(index, 1);
        renderAttachments();
      });

      card.append(icon, info, remove);
      container.appendChild(card);
    });
  }

  function addFiles(fileList) {
    const incoming = Array.from(fileList || []);

    for (const file of incoming) {
      if (selectedFiles.length >= MAX_FILES) {
        addMessage(`You can attach up to ${MAX_FILES} files per message.`, 'bot', true);
        break;
      }

      if (!ALLOWED_FILES.includes(file.type)) {
        addMessage(
          `${file.name}: This file type is not supported.`,
          'bot',
          true
        );
        continue;
      }

      if (file.size > MAX_FILE_SIZE) {
        addMessage(
          `${file.name}: Files must be 10 MB or smaller.`,
          'bot',
          true
        );
        continue;
      }

      const duplicate = selectedFiles.some(
        existing =>
          existing.name === file.name &&
          existing.size === file.size &&
          existing.lastModified === file.lastModified
      );

      if (!duplicate) selectedFiles.push(file);
    }

    renderAttachments();
  }

  async function sendMessage() {
    if (busy) return;

    const message = $('#td-input').value.trim();
    const files = [...selectedFiles];

    if (!message && !files.length) return;

    if (message.length > MAX_MESSAGE) {
      addMessage('Your question is too long. Please shorten it.', 'bot', true);
      return;
    }

    const displayText =
      message || 'Please review the attached file(s).';

    addMessage(
      displayText +
      (files.length ? `\n\n📎 ${files.length} attachment(s)` : ''),
      'user'
    );

    $('#td-input').value = '';
    selectedFiles = [];
    renderAttachments();
    updateCounter();

    setBusy(true);

    try {
      let data;

      if (files.length) {
        // Attachments require Worker multipart support.
        const form = new FormData();

        form.append('message', message);

        files.forEach(file => {
          form.append('attachments', file, file.name);
        });

        data = await request(`${API}/ai-chat`, {
          method: 'POST',
          body: form
        });

      } else {
        // Preserve compatibility with the existing JSON endpoint.
        data = await request(`${API}/ai-chat`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ message })
        });
      }

      const reply =
        typeof data.reply === 'string'
          ? data.reply.trim()
          : '';

      if (!reply) {
        throw new Error(
          data.error || 'The assistant returned an empty response.'
        );
      }

      addMessage(reply, 'bot');

    } catch (error) {
      console.error('[TeleDent AI]', error);

      let message =
        'Unable to contact the assistant. Please try again.';

      if (error.name === 'AbortError') {
        message = 'The request timed out. Please try again.';
      } else if (error.message) {
        message = error.message;
      }

      addMessage(message, 'bot', true);

    } finally {
      setBusy(false);
      $('#td-input').focus();
    }
  }

  function updateCounter() {
    $('#td-counter').textContent =
      `${$('#td-input').value.length}/${MAX_MESSAGE}`;
  }

  function stopRecordingStream() {
    if (recordingStream) {
      recordingStream.getTracks().forEach(track => track.stop());
      recordingStream = null;
    }
  }

  async function toggleRecording() {
    if (busy) return;

    if (recording && recorder) {
      recorder.stop();
      recording = false;
      $('#td-record').textContent = '🎙 Record voice';
      $('#td-record').classList.remove('td-recording');
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      addMessage(
        'Audio recording is not supported by this browser. Try a modern browser or use voice typing.',
        'bot',
        true
      );
      return;
    }

    try {
      recordingStream = await navigator.mediaDevices.getUserMedia({
        audio: true
      });

      recordingChunks = [];

      const mimeTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4'
      ];

      const mimeType = mimeTypes.find(type =>
        MediaRecorder.isTypeSupported(type)
      );

      recorder = new MediaRecorder(
        recordingStream,
        mimeType ? { mimeType } : undefined
      );

      recorder.ondataavailable = event => {
        if (event.data.size) recordingChunks.push(event.data);
      };

      recorder.onstop = () => {
        const blob = new Blob(recordingChunks, {
          type: recorder.mimeType || 'audio/webm'
        });

        stopRecordingStream();

        if (blob.size > MAX_FILE_SIZE) {
          addMessage('Your voice recording is too large. Please record a shorter message.', 'bot', true);
          return;
        }

        if (blob.size) {
          const extension = blob.type.includes('mp4') ? 'm4a' : 'webm';

          const audioFile = new File(
            [blob],
            `voice-message-${Date.now()}.${extension}`,
            { type: blob.type }
          );

          addFiles([audioFile]);
        }
      };

      recorder.start();

      recording = true;

      $('#td-record').textContent = '■ Stop recording';
      $('#td-record').classList.add('td-recording');

    } catch (error) {
      stopRecordingStream();

      addMessage(
        'Microphone access was denied or is unavailable. Please allow microphone access and try again.',
        'bot',
        true
      );
    }
  }

  function setupVoiceTyping() {
    const SpeechRecognition =
      window.SpeechRecognition ||
      window.webkitSpeechRecognition;

    if (!SpeechRecognition) {
      $('#td-voice').disabled = true;
      $('#td-voice').title = 'Voice typing is not supported by this browser';
      return;
    }

    recognition = new SpeechRecognition();
    recognition.lang = 'en-US';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    $('#td-voice').addEventListener('click', () => {
      try {
        recognition.start();
        $('#td-voice').textContent = 'Listening…';
      } catch (error) {
        addMessage('Voice typing is already active. Please try again.', 'bot', true);
      }
    });

    recognition.onresult = event => {
      const transcript =
        event.results?.[0]?.[0]?.transcript || '';

      const input = $('#td-input');

      input.value =
        `${input.value}${input.value ? ' ' : ''}${transcript}`
        .slice(0, MAX_MESSAGE);

      updateCounter();
      input.focus();
    };

    recognition.onerror = () => {
      addMessage('Voice typing failed. You can type your question instead.', 'bot', true);
    };

    recognition.onend = () => {
      $('#td-voice').textContent = '🎤 Voice typing';
    };
  }

  function buildWidget() {
    root = document.createElement('div');
    root.id = 'td-ai-widget';

    root.innerHTML = `
      <button
        type="button"
        id="td-launcher"
        aria-label="Open AI assistant"
        aria-expanded="false"
      >AI</button>

      <section id="td-panel" role="dialog" aria-label="TeleDent AI assistant" aria-hidden="true">

        <header class="td-header">
          <div>
            <strong id="td-title">TeleDent AI Assistant</strong>
            <small>Professional dental and oral-health support</small>
          </div>

          <div class="td-head-actions">
            <button type="button" id="td-clear" title="Clear conversation">↺</button>
            <button type="button" id="td-close" title="Close assistant">×</button>
          </div>
        </header>

        <div class="td-privacy">
          <strong>Privacy reminder:</strong>
          Do not upload identifiable patient information, patient names,
          ID numbers, contact details, or identifiable clinical photographs.
        </div>

        <main id="td-messages" aria-live="polite">
          <div class="td-welcome">
            <div class="td-welcome-icon">AI</div>
            <strong>Welcome to TeleDent Clinical Assistant</strong>
            <p id="td-welcome-text">
              Ask dental and oral-health questions, discuss anonymized cases,
              and upload relevant educational materials.
            </p>

            <div class="td-suggestions">
              <button type="button" data-prompt="Explain the differences between reversible and irreversible pulpitis.">Pulpitis</button>
              <button type="button" data-prompt="Explain the management principles for a dental emergency.">Dental emergencies</button>
              <button type="button" data-prompt="Explain dental infection prevention and sterilization.">Infection control</button>
              <button type="button" data-prompt="Help me prepare a dental patient examination checklist without identifiable information.">Examination checklist</button>
            </div>
          </div>
        </main>

        <div id="td-typing" hidden>
          TeleDent AI is preparing a response…
        </div>

        <div id="td-attachments" aria-label="Selected attachments"></div>

        <form id="td-form">

          <textarea
            id="td-input"
            maxlength="4000"
            rows="2"
            placeholder="Ask a dental or medical question…"
            aria-label="Your question"
          ></textarea>

          <div class="td-tools">
            <div class="td-tools-left">

              <button type="button" id="td-attach" title="Upload photos or documents">
                📎 Attach
              </button>

              <button type="button" id="td-record" title="Record a voice message">
                🎙 Record voice
              </button>

              <button type="button" id="td-voice" title="Dictate your question">
                🎤 Voice typing
              </button>

            </div>

            <button type="submit" id="td-send">Send</button>
          </div>

          <input
            type="file"
            id="td-file-input"
            accept="image/jpeg,image/png,image/webp,image/gif,application/pdf,text/plain,audio/webm,audio/wav,audio/mpeg,audio/mp4,audio/ogg"
            multiple
            hidden
          >

          <div class="td-counter" id="td-counter">0/4000</div>

        </form>

        <footer>
          Educational and clinical decision-support information only.
          Not a substitute for professional examination or clinical judgment.
        </footer>

      </section>
    `;

    const style = document.createElement('style');

    style.textContent = `
      #td-ai-widget {
        --td-blue: ${safeColor(settings.theme_color)};
        font-family: Arial, sans-serif;
        color: #18334e;
      }

      #td-ai-widget * { box-sizing: border-box; }

      #td-launcher {
        position: fixed;
        right: 22px;
        bottom: 22px;
        z-index: 99998;
        width: 60px;
        height: 60px;
        border: 3px solid white;
        border-radius: 50%;
        background: var(--td-blue);
        color: white;
        font-size: 19px;
        font-weight: 800;
        letter-spacing: .5px;
        cursor: pointer;
        box-shadow: 0 5px 22px #102a4340;
      }

      #td-panel {
        position: fixed;
        right: 22px;
        bottom: 94px;
        z-index: 99999;
        display: none;
        flex-direction: column;
        width: min(430px, calc(100vw - 24px));
        height: min(720px, calc(100dvh - 115px));
        min-height: 420px;
        overflow: hidden;
        background: white;
        border: 1px solid #e1e7ee;
        border-radius: 17px;
        box-shadow: 0 15px 55px #102a4335;
      }

      #td-panel.td-open { display: flex; }

      .td-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 10px;
        padding: 15px;
        background: var(--td-blue);
        color: white;
      }

      .td-header strong, .td-header small { display: block; }
      .td-header strong { font-size: 15px; }
      .td-header small { margin-top: 5px; font-size: 11px; opacity: .9; }

      .td-head-actions { display: flex; gap: 6px; }

      .td-head-actions button {
        width: 34px;
        height: 34px;
        border: 0;
        border-radius: 7px;
        color: white;
        background: #ffffff25;
        font-size: 22px;
        cursor: pointer;
      }

      .td-privacy {
        padding: 10px 13px;
        background: #fff8e8;
        color: #71521a;
        border-bottom: 1px solid #f0dfb7;
        font-size: 11px;
        line-height: 1.5;
      }

      #td-messages {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        padding: 14px;
        background: #f5f8fc;
      }

      .td-welcome {
        padding: 14px;
        background: white;
        border: 1px solid #e3eaf1;
        border-radius: 13px;
      }

      .td-welcome-icon {
        display: grid;
        place-items: center;
        width: 38px;
        height: 38px;
        border-radius: 10px;
        background: #e8f1fb;
        color: var(--td-blue);
        font-weight: 800;
        margin-bottom: 10px;
      }

      .td-welcome strong { font-size: 14px; }

      .td-welcome p {
        font-size: 12px;
        line-height: 1.5;
        color: #64748b;
      }

      .td-suggestions { display: flex; flex-wrap: wrap; gap: 7px; }

      .td-suggestions button {
        border: 1px solid #d5e2ef;
        border-radius: 20px;
        background: #f7fbff;
        color: #285177;
        padding: 7px 10px;
        font-size: 11px;
        cursor: pointer;
      }

      .td-message {
        max-width: 90%;
        padding: 11px 13px;
        margin: 10px 0;
        border-radius: 12px;
        font-size: 13px;
        line-height: 1.6;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }

      .td-user {
        margin-left: auto;
        color: white;
        background: var(--td-blue);
        border-bottom-right-radius: 3px;
      }

      .td-bot {
        margin-right: auto;
        background: white;
        border: 1px solid #e1e7ee;
        color: #263c51;
        border-bottom-left-radius: 3px;
      }

      .td-error {
        color: #8b2929;
        background: #fff0f0;
        border-color: #f0cccc;
      }

      #td-typing {
        padding: 8px 14px;
        font-size: 11px;
        color: #65758a;
      }

      #td-attachments {
        display: flex;
        flex-direction: column;
        gap: 6px;
        max-height: 115px;
        overflow-y: auto;
        padding: 0 10px;
      }

      .td-attachment {
        display: flex;
        align-items: center;
        gap: 9px;
        padding: 7px 9px;
        background: #f2f6fa;
        border: 1px solid #e1e8ef;
        border-radius: 8px;
        font-size: 12px;
      }

      .td-file-info {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
        gap: 3px;
      }

      .td-file-info strong {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .td-file-info small { color: #728195; }

      .td-attachment button {
        border: 0;
        background: transparent;
        color: #a33;
        font-size: 20px;
        cursor: pointer;
      }

      #td-form {
        padding: 10px 11px;
        border-top: 1px solid #e4eaf0;
        background: white;
      }

      #td-input {
        width: 100%;
        resize: vertical;
        min-height: 48px;
        max-height: 120px;
        border: 1px solid #d7e0e9;
        border-radius: 9px;
        padding: 11px;
        font: 13px Arial, sans-serif;
        outline: none;
      }

      #td-input:focus { border-color: var(--td-blue); }

      .td-tools {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 5px;
        margin-top: 8px;
      }

      .td-tools-left {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
      }

      .td-tools button {
        border: 1px solid #dce5ed;
        border-radius: 7px;
        padding: 8px 9px;
        background: white;
        color: #36536d;
        font-size: 11px;
        cursor: pointer;
      }

      #td-send {
        background: var(--td-blue);
        border-color: var(--td-blue);
        color: white;
        font-weight: 700;
        min-width: 65px;
      }

      #td-send:disabled, .td-tools button:disabled {
        opacity: .5;
        cursor: not-allowed;
      }

      #td-record.td-recording {
        background: #fff0f0;
        border-color: #d88;
        color: #a22;
      }

      .td-counter {
        margin-top: 6px;
        text-align: right;
        color: #8190a0;
        font-size: 10px;
      }

      #td-panel footer {
        padding: 8px 12px;
        border-top: 1px solid #edf0f3;
        text-align: center;
        color: #788797;
        font-size: 10px;
        line-height: 1.4;
      }

      @media(max-width:520px) {
        #td-launcher { right: 14px; bottom: 14px; }
        #td-panel {
          right: 7px;
          bottom: 82px;
          width: calc(100vw - 14px);
          height: calc(100dvh - 96px);
          min-height: 390px;
        }
        .td-tools button { padding: 8px 7px; }
      }
    `;

    document.head.append(style);
    document.body.append(root);

    $('#td-title').textContent =
      settings.assistant_name || 'TeleDent AI Assistant';

    $('#td-welcome-text').textContent =
      settings.welcome_message ||
      'Ask professional dental and oral-health questions. You can also attach educational files, clinical photographs, or voice messages.';

    $('#td-launcher').addEventListener('click', () => {
      const panel = $('#td-panel');
      const open = panel.classList.toggle('td-open');

      panel.setAttribute('aria-hidden', String(!open));
      $('#td-launcher').setAttribute('aria-expanded', String(open));

      if (open) $('#td-input').focus();
    });

    $('#td-close').addEventListener('click', () => {
      $('#td-panel').classList.remove('td-open');
      $('#td-panel').setAttribute('aria-hidden', 'true');
      $('#td-launcher').setAttribute('aria-expanded', 'false');
    });

    $('#td-clear').addEventListener('click', () => {
      $('#td-messages').replaceChildren();

      const welcome = document.createElement('div');
      welcome.className = 'td-welcome';

      const heading = document.createElement('strong');
      heading.textContent = 'New conversation';

      const paragraph = document.createElement('p');
      paragraph.textContent =
        'How can TeleDent AI assist with your dental or oral-health question?';

      welcome.append(heading, paragraph);
      $('#td-messages').append(welcome);

      selectedFiles = [];
      renderAttachments();
    });

    $('#td-attach').addEventListener('click', () => {
      $('#td-file-input').click();
    });

    $('#td-file-input').addEventListener('change', event => {
      addFiles(event.target.files);
      event.target.value = '';
    });

    $('#td-record').addEventListener('click', toggleRecording);

    $('#td-input').addEventListener('input', updateCounter);

    $('#td-form').addEventListener('submit', event => {
      event.preventDefault();
      sendMessage();
    });

    $('#td-input').addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        sendMessage();
      }
    });

    root.querySelectorAll('[data-prompt]').forEach(button => {
      button.addEventListener('click', () => {
        $('#td-input').value = button.dataset.prompt;
        updateCounter();
        sendMessage();
      });
    });

    setupVoiceTyping();
  }

  async function initialize() {
    try {
      settings = await request(`${API}/ai-settings`, {}, 12000);

      if (
        settings.enabled === false ||
        Number(settings.enabled) === 0
      ) return;

      buildWidget();

    } catch (error) {
      console.error('[TeleDent AI] Initialization failed:', error);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize, { once: true });
  } else {
    initialize();
  }

  // Stop an active microphone stream when the page is closed.
  window.addEventListener('pagehide', () => {
    stopRecordingStream();

    if (recognition) {
      try { recognition.stop(); } catch (_) {}
    }
  });

})();
