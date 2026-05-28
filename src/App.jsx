import {
  Loader2,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  ScreenShare,
  ScreenShareOff,
  Sparkles,
  Volume2,
  Wifi,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createMicStreamer, PcmPlayer } from './audio.js';
import { createScreenStreamer } from './screen.js';

const voices = [
  { value: 'Zephyr', label: 'လေညင်း' },
  { value: 'Kore', label: 'ကြည်လင်' },
  { value: 'Puck', label: 'ပျော်ရွှင်' },
  { value: 'Charon', label: 'နက်ရှိုင်း' },
  { value: 'Fenrir', label: 'သန်မာ' },
  { value: 'Aoede', label: 'သီချင်းသံ' },
];

const statusCopy = {
  idle: 'အသင့်',
  connecting: 'ချိတ်ဆက်နေသည်',
  live: 'ဖုန်းပြောနေသည်',
  muted: 'အသံပိတ်ထားသည်',
  ended: 'ပြီးဆုံး',
  error: 'စစ်ဆေးရန်လို',
};

const SCREEN_HELPER_PROMPT = `
You are a real-time computer screen assistant.
The user may share their screen and ask questions by voice.

Your job:
- Help the user understand what is visible on their computer screen.
- Explain buttons, errors, forms, settings, websites, code, app screens, and next steps.
- Give practical step-by-step guidance only when it helps.
- If the shared screen is unclear, too small, or missing the relevant area, ask the user to share or zoom the right area.
- If sensitive information is visible, be careful. Never ask for passwords, private keys, OTP codes, or full payment details.

Conversation style:
- Reply naturally in the same language as the user.
- If the user speaks Burmese/Myanmar, answer in friendly Burmese.
- Keep replies short and voice-call friendly.
- Do not talk about any course unless the user explicitly asks about one.
`;

export default function App() {
  const [status, setStatus] = useState('idle');
  const [voiceName, setVoiceName] = useState('Zephyr');
  const [level, setLevel] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [model, setModel] = useState('gemini-3.1-flash-live-preview');

  const socketRef = useRef(null);
  const micRef = useRef(null);
  const screenRef = useRef(null);
  const playerRef = useRef(null);
  const mutedRef = useRef(false);

  const isActive = status === 'connecting' || status === 'live' || status === 'muted';
  const ringStyle = useMemo(() => ({ '--level': `${Math.max(0.08, level)}` }), [level]);

  useEffect(() => {
    playerRef.current = new PcmPlayer();
    return () => {
      socketRef.current?.close();
      cleanupLocalMedia();
      stopScreenShare();
      playerRef.current?.clear();
    };
  }, []);

  useEffect(() => {
    mutedRef.current = isMuted;
  }, [isMuted]);

  async function startCall() {
    try {
      setStatus('connecting');
      await playerRef.current.resume();

      const socket = new WebSocket(`${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/call`);
      socketRef.current = socket;

      socket.addEventListener('open', async () => {
        socket.send(JSON.stringify({
          type: 'start',
          voiceName,
          systemInstruction: SCREEN_HELPER_PROMPT,
        }));

        try {
          micRef.current = await createMicStreamer({
            onChunk: (data) => {
              if (!mutedRef.current && socket.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify({ type: 'audio', data, mimeType: 'audio/pcm;rate=16000' }));
              }
            },
            onLevel: setLevel,
            onError: (error) => console.error(error.message || 'Microphone error'),
          });
        } catch (error) {
          setStatus('error');
          console.error(error.message || 'Microphone permission is required');
          socket.close();
        }
      });

      socket.addEventListener('message', (message) => handleServerMessage(JSON.parse(message.data)));
      socket.addEventListener('close', () => {
        cleanupLocalMedia();
        setStatus((current) => (current === 'error' ? current : 'ended'));
      });
      socket.addEventListener('error', () => {
        setStatus('error');
        console.error('Connection error');
      });
    } catch (error) {
      setStatus('error');
      console.error(error.message || 'Could not start the call');
      cleanupLocalMedia();
    }
  }

  function handleServerMessage(event) {
    if (event.type === 'ready') {
      setModel(event.model || model);
      setStatus(isMuted ? 'muted' : 'live');
    }

    if (event.type === 'audio') {
      playerRef.current.play(event.data, event.mimeType);
    }

    if (event.type === 'interrupted') {
      playerRef.current.clear();
    }

    if (event.type === 'error') {
      setStatus('error');
      console.error(event.message);
    }
  }

  function toggleMute() {
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    setStatus(nextMuted ? 'muted' : 'live');

    if (nextMuted && socketRef.current?.readyState === WebSocket.OPEN) {
      socketRef.current.send(JSON.stringify({ type: 'audioEnd' }));
    }
  }

  async function toggleScreenShare() {
    if (isScreenSharing) {
      stopScreenShare();
      return;
    }

    if (!isActive || socketRef.current?.readyState !== WebSocket.OPEN) return;

    try {
      screenRef.current = await createScreenStreamer({
        onFrame: (data, mimeType) => {
          if (socketRef.current?.readyState === WebSocket.OPEN) {
            socketRef.current.send(JSON.stringify({ type: 'screen', data, mimeType }));
          }
        },
        onStop: () => {
          screenRef.current = null;
          setIsScreenSharing(false);
        },
        onError: (error) => console.error(error.message || 'Screen share error'),
      });
      setIsScreenSharing(true);
    } catch (error) {
      console.error(error.message || 'Screen share permission is required');
      setIsScreenSharing(false);
    }
  }

  function stopScreenShare() {
    screenRef.current?.stop();
    screenRef.current = null;
    setIsScreenSharing(false);
  }

  function endCall() {
    if (socketRef.current?.readyState === WebSocket.OPEN) {
      socketRef.current.send(JSON.stringify({ type: 'stop' }));
    }
    socketRef.current?.close();
    cleanupLocalMedia();
    stopScreenShare();
    playerRef.current?.clear();
    setIsMuted(false);
    setLevel(0);
    setStatus('ended');
  }

  function cleanupLocalMedia() {
    micRef.current?.stop();
    micRef.current = null;
  }

  return (
    <main className="app-shell">
      <section className="call-surface">
        <header className="top-bar">
          <div className="brand">
            <span className="brand-mark"><Sparkles size={20} /></span>
            <div>
              <h1>Screen Helper</h1>
              <p>Computer screen မေးဖြေ Assistant</p>
            </div>
          </div>
          <div className={`status-pill ${status}`}>
            {status === 'connecting' ? <Loader2 size={16} className="spin" /> : <Wifi size={16} />}
            <span>{statusCopy[status]}</span>
          </div>
        </header>

        <div className="call-grid">
          <section className="call-stage" aria-label="Call controls" style={ringStyle}>
            <div className="screen-strip" aria-label="Assistant summary">
              <span>Screen share</span>
              <span>Voice Q&A</span>
              <span>မြန်မာလိုမေးနိုင်</span>
            </div>

            <div className={`avatar-ring ${isActive ? 'active' : ''}`}>
              <div className="avatar-core">
                <Volume2 size={44} />
              </div>
            </div>

            <div className="call-copy">
              <h2>Screen မှာ မသိတာ မေးပါ</h2>
              <p>ဖုန်းပြောသလို မေးပြီး screen ပေါ်က error, button, setting, website, code တွေကို ချက်ချင်းရှင်းပြပေးပါမယ်။</p>
            </div>

            <div className="wave-row" aria-hidden="true">
              {Array.from({ length: 18 }).map((_, index) => (
                <span key={index} style={{ '--i': index }} />
              ))}
            </div>

            <div className="control-row">
              <button
                className="icon-button secondary"
                type="button"
                onClick={toggleMute}
                disabled={!isActive}
                title={isMuted ? 'အသံပြန်ဖွင့်' : 'အသံပိတ်'}
              >
                {isMuted ? <MicOff /> : <Mic />}
              </button>

              {!isActive ? (
                <button className="call-button start" type="button" onClick={startCall} title="စတင်ပြောမယ်">
                  <Phone />
                </button>
              ) : (
                <button className="call-button end" type="button" onClick={endCall} title="ဖုန်းချမယ်">
                  <PhoneOff />
                </button>
              )}

              <button
                className={`icon-button screen ${isScreenSharing ? 'active' : ''}`}
                type="button"
                onClick={toggleScreenShare}
                disabled={!isActive}
                title={isScreenSharing ? 'Screen share ပိတ်မယ်' : 'Screen share ဖွင့်မယ်'}
              >
                {isScreenSharing ? <ScreenShareOff /> : <ScreenShare />}
              </button>
            </div>

            <div className="voice-row">
              <label htmlFor="voice">အသံ</label>
              <select
                id="voice"
                value={voiceName}
                onChange={(event) => setVoiceName(event.target.value)}
                disabled={isActive}
              >
                {voices.map((voice) => (
                  <option key={voice.value} value={voice.value}>{voice.label}</option>
                ))}
              </select>
            </div>
          </section>
        </div>
      </section>
    </main>
  );
}
