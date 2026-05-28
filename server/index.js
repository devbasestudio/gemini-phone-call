import { GoogleGenAI, MediaResolution, Modality } from '@google/genai';
import express from 'express';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

loadDotEnv(path.join(rootDir, '.env'));

const port = Number(process.env.PORT || 5177);
const model = process.env.GEMINI_MODEL || 'gemini-3.1-flash-live-preview';
const apiKey = process.env.GEMINI_API_KEY;

if (!apiKey) {
  console.error('Missing GEMINI_API_KEY. Add it to .env before starting the app.');
  process.exit(1);
}

const app = express();
const server = createServer(app);
const ai = new GoogleGenAI({ apiKey });

if (process.env.NODE_ENV === 'production') {
  app.use(express.static(path.join(rootDir, 'dist')));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(rootDir, 'dist', 'index.html'));
  });
} else {
  const { createServer: createViteServer } = await import('vite');
  const vite = await createViteServer({
    root: rootDir,
    server: { middlewareMode: true },
    appType: 'spa',
  });
  app.use(vite.middlewares);
}

const wss = new WebSocketServer({ server, path: '/call' });

wss.on('connection', (client) => {
  let geminiSession;
  let isReady = false;
  let isClosed = false;

  const send = (payload) => {
    if (client.readyState === client.OPEN) {
      client.send(JSON.stringify(payload));
    }
  };

  const closeGemini = () => {
    isClosed = true;
    isReady = false;
    try {
      geminiSession?.close();
    } catch {
      // The SDK can throw if the socket is already closed.
    }
    geminiSession = undefined;
  };

  client.on('message', async (raw) => {
    let event;
    try {
      event = JSON.parse(raw.toString());
    } catch {
      send({ type: 'error', message: 'Invalid message from browser.' });
      return;
    }

    try {
      if (event.type === 'start') {
        closeGemini();
        isClosed = false;
        geminiSession = await connectLiveSession({
          voiceName: event.voiceName || 'Zephyr',
          systemInstruction: event.systemInstruction,
          send,
          onReady: () => {
            isReady = true;
            send({ type: 'ready', model });
          },
          onClose: (reason) => {
            isReady = false;
            if (!isClosed) {
              send({ type: 'closed', reason });
            }
          },
        });
        return;
      }

      if (!geminiSession || !isReady) {
        return;
      }

      if (event.type === 'audio' && event.data) {
        geminiSession.sendRealtimeInput({
          audio: {
            data: event.data,
            mimeType: event.mimeType || 'audio/pcm;rate=16000',
          },
        });
      }

      if (event.type === 'screen' && event.data) {
        geminiSession.sendRealtimeInput({
          video: {
            data: event.data,
            mimeType: event.mimeType || 'image/jpeg',
          },
        });
      }

      if (event.type === 'text' && event.text?.trim()) {
        geminiSession.sendRealtimeInput({ text: event.text.trim() });
      }

      if (event.type === 'audioEnd') {
        geminiSession.sendRealtimeInput({ audioStreamEnd: true });
      }

      if (event.type === 'stop') {
        closeGemini();
        send({ type: 'closed', reason: 'Call ended.' });
      }
    } catch (error) {
      send({ type: 'error', message: readableError(error) });
    }
  });

  client.on('close', closeGemini);
  client.on('error', closeGemini);
});

server.listen(port, () => {
  console.log(`Gemini phone call app is running at http://localhost:${port}`);
});

async function connectLiveSession({ voiceName, systemInstruction, send, onReady, onClose }) {
  const config = {
    responseModalities: [Modality.AUDIO],
    mediaResolution: MediaResolution.MEDIA_RESOLUTION_MEDIUM,
    speechConfig: {
      voiceConfig: {
        prebuiltVoiceConfig: { voiceName },
      },
    },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    realtimeInputConfig: {
      automaticActivityDetection: {
        disabled: false,
        prefixPaddingMs: 80,
        silenceDurationMs: 550,
      },
    },
    contextWindowCompression: {
      slidingWindow: {},
    },
  };

  if (systemInstruction?.trim()) {
    config.systemInstruction = systemInstruction.trim();
  }

  return ai.live.connect({
    model,
    config,
    callbacks: {
      onopen: onReady,
      onmessage: (message) => handleGeminiMessage(message, send),
      onerror: (error) => send({ type: 'error', message: readableError(error) }),
      onclose: (event) => onClose(event?.reason || 'Gemini session closed.'),
    },
  });
}

function handleGeminiMessage(message, send) {
  const serverContent = message.serverContent;

  if (message.goAway) {
    send({ type: 'notice', message: 'Gemini session is ending soon. Start a new call to continue.' });
  }

  if (serverContent?.interrupted) {
    send({ type: 'interrupted' });
  }

  if (serverContent?.inputTranscription?.text) {
    send({ type: 'transcript', speaker: 'you', text: serverContent.inputTranscription.text });
  }

  if (serverContent?.outputTranscription?.text) {
    send({ type: 'transcript', speaker: 'gemini', text: serverContent.outputTranscription.text });
  }

  const parts = serverContent?.modelTurn?.parts || [];
  for (const part of parts) {
    if (part.text) {
      send({ type: 'transcript', speaker: 'gemini', text: part.text });
    }

    if (part.inlineData?.data) {
      send({
        type: 'audio',
        data: part.inlineData.data,
        mimeType: part.inlineData.mimeType || 'audio/pcm;rate=24000',
      });
    }

    if (part.fileData?.fileUri) {
      send({ type: 'notice', message: `Gemini returned a file: ${part.fileData.fileUri}` });
    }
  }

  if (serverContent?.turnComplete) {
    send({ type: 'turnComplete' });
  }
}

function loadDotEnv(filePath) {
  try {
    const content = readFileSync(filePath, 'utf8');
    for (const line of content.split(/\r?\n/)) {
      const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)\s*$/);
      if (!match) continue;
      const [, key, rawValue] = match;
      if (process.env[key] !== undefined) continue;
      process.env[key] = rawValue.replace(/^['"]|['"]$/g, '');
    }
  } catch {
    // .env is optional; environment variables can be supplied by the shell.
  }
}

function readableError(error) {
  if (!error) return 'Unknown error.';
  if (typeof error === 'string') return error;
  return error.message || error.reason || JSON.stringify(error);
}
