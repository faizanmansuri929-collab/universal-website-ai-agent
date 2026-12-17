'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Radio, Mic, MicOff, Volume2, VolumeX, Sparkles, Building2,
  Globe, ExternalLink, PhoneOff, Layers, ShieldCheck, Send,
  Loader2, Activity, Zap, Trash2
} from 'lucide-react';
import DashboardShell from '@/components/DashboardShell';
import { MarkdownContent } from '@/components/MarkdownContent';
import { api, CollegeWebSearchProject, VoiceSourceItem } from '@/lib/api';
import NeeraOrb from './NeeraOrb';

interface AssistantCard {
  id: string;
  intent: string;
  query?: string;
  spokenSummary: string;
  displayMarkdown: string;
  sources: VoiceSourceItem[];
  timestamp: string;
  collegeName: string;
  domain: string;
  model: string;
}

const QUICK_INQUIRIES = [
  {
    label: '💰 B.Tech CSE Fees',
    query: 'B.Tech CSE की टोटल फीस और सेमेस्टर ब्रेकअप क्या है?'
  },
  {
    label: '🏠 Hostel & Mess',
    query: 'हॉस्टल के AC और नॉन-AC कमरों के चार्जेस और मेस फीस क्या है?'
  },
  {
    label: '📋 Admission & REAP',
    query: 'एडमिशन एलिजिबिलिटी क्राइटेरिया, REAP प्रोसेस और कटऑफ क्या है?'
  },
  {
    label: '🚀 Placements',
    query: 'लेटेस्ट प्लेसमेंट रिकॉर्ड, हाईएस्ट पैकेज और टॉप कंपनियां कौन सी हैं?'
  },
];

export default function TestVoicePage() {
  // Configuration: Fixed Hindi Conversation & Yui AI Voice (backend engine: gpt-live-1 / nira)
  const [projects, setProjects] = useState<CollegeWebSearchProject[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string>('proj_poornima');
  const selectedVoice = 'nira';
  const liveModel = 'gpt-live-1';
  const displayBrand = 'Yui AI';

  // Call Lifecycle States
  const [voiceState, setVoiceState] = useState<'off' | 'connecting' | 'live' | 'error'>('off');
  const [agentState, setAgentState] = useState<'idle' | 'listening' | 'searching' | 'speaking'>('idle');
  const [statusMessage, setStatusMessage] = useState<string>('Ready. Click Start Call to talk with Yui AI.');
  const [activeSearchQuery, setActiveSearchQuery] = useState<string | null>(null);

  // Live Diagnostics
  const [isMicReceivingAudio, setIsMicReceivingAudio] = useState(false);
  const [lastApiStatus, setLastApiStatus] = useState<string>('Standby');
  const [lastApiLatency, setLastApiLatency] = useState<number | null>(null);

  // Audio Controls
  const [isMicMuted, setIsMicMuted] = useState(false);
  const [isSpeakerMuted, setIsSpeakerMuted] = useState(false);

  // Active Media Streams for Yui AI Orb Web Audio Analysis
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);

  // Real-time Audio Spectrum (12 frequency bands)
  const [spectrumHeights, setSpectrumHeights] = useState<number[]>([8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8]);

  // Screen Feed: ASSISTANT CARDS ONLY (NO USER SPEECH TRANSCRIPT DISPLAYED)
  const [assistantCards, setAssistantCards] = useState<AssistantCard[]>([]);
  const [manualText, setManualText] = useState('');
  const [isSearchingText, setIsSearchingText] = useState(false);

  // WebRTC & Audio Engine Refs
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const dataChannelRef = useRef<RTCDataChannel | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animFrameRef = useRef<number | null>(null);

  const recognitionRef = useRef<any>(null);
  const silenceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const speakingWatchdogRef = useRef<NodeJS.Timeout | null>(null);
  const pendingSpeechTimerRef = useRef<NodeJS.Timeout | null>(null);
  const isSpeakingRef = useRef<boolean>(false);
  const isResponseActiveRef = useRef<boolean>(false);
  const pendingSpeechRef = useRef<{ text: string; isGreeting: boolean } | null>(null);
  const lastProcessedQueryRef = useRef<{ text: string; time: number }>({ text: '', time: 0 });
  const isProcessingRef = useRef<boolean>(false);
  const activeProjectIdRef = useRef<string>(activeProjectId);
  const isMicMutedRef = useRef<boolean>(false);
  const isSpeakerMutedRef = useRef<boolean>(false);
  const voiceStateRef = useRef<'off' | 'connecting' | 'live' | 'error'>(voiceState);
  const agentStateRef = useRef<'idle' | 'listening' | 'searching' | 'speaking'>(agentState);
  const accumulatedSpeechRef = useRef<string>('');
  const conversationHistoryRef = useRef<Array<{ role: string; content: string }>>([]);
  const lastGroundedCardTimeRef = useRef<number>(0);
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    activeProjectIdRef.current = activeProjectId;
  }, [activeProjectId]);

  useEffect(() => {
    isMicMutedRef.current = isMicMuted;
  }, [isMicMuted]);

  useEffect(() => {
    isSpeakerMutedRef.current = isSpeakerMuted;
  }, [isSpeakerMuted]);

  useEffect(() => {
    voiceStateRef.current = voiceState;
  }, [voiceState]);

  useEffect(() => {
    agentStateRef.current = agentState;
  }, [agentState]);

  // Fetch College Projects on mount
  useEffect(() => {
    api.listCollegeProjects()
      .then((list) => {
        setProjects(list);
        if (list.length > 0 && !list.some((p) => p.id === activeProjectId)) {
          setActiveProjectId(list[0].id);
        }
      })
      .catch((err) => console.error('Failed to load college projects:', err));
  }, []);

  const activeProject = projects.find((p) => p.id === activeProjectId);
  const rawCollegeName = activeProject?.college_name || 'Poornima University';
  const collegeName = rawCollegeName.startsWith('http://') || rawCollegeName.startsWith('https://')
    ? (activeProject?.base_domain || rawCollegeName.replace(/^https?:\/\//, '').replace(/\/+$/, ''))
    : rawCollegeName;
  const domain = activeProject?.base_domain || 'poornima.org';

  // Initial Welcome Card (Spoken Hindi Conversation + Verified Grounding)
  useEffect(() => {
    conversationHistoryRef.current = [];
    const welcomeCard: AssistantCard = {
      id: 'welcome-' + activeProjectId,
      intent: 'welcome',
      spokenSummary: `नमस्ते! मैं ${collegeName} की ऑफिशियल AI काउंसलर यूई (Yui) हूँ। आप सीधे हिंदी में बोलकर या नीचे टाइप करके कॉलेज के बारे में कुछ भी पूछ सकते हैं।`,
      displayMarkdown: `### 🎙️ Welcome to ${displayBrand} Live Voice Studio\n\nI am **${displayBrand}**, the official AI admission counselor for **${collegeName}**, directly connected to **${domain}** official sitemap.\n\n- **Live WebRTC Audio + Chat Sync**: Speak hands-free in Hindi or type a question below — answers appear here with verified data tables and are voiced aloud when the call is live.\n- **Verified Grounding**: Fee tables, hostel rooms, and admission criteria are fetched live from **${domain}**.`,
      sources: [
        { title: `${collegeName} Official Portal`, url: `https://${domain}`, category: 'Official Portal' }
      ],
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      collegeName,
      domain,
      model: displayBrand,
    };
    setAssistantCards([welcomeCard]);
  }, [activeProjectId, collegeName, domain]);

  // Auto-scroll inside the right-hand chat response window
  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [assistantCards, isSearchingText, agentState]);

  // Real-time Audio Spectrum Analyser (Web Audio API)
  const setupAudioSpectrum = useCallback((stream: MediaStream) => {
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;

      const audioCtx = new AudioCtx();
      audioContextRef.current = audioCtx;
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }

      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.65;
      source.connect(analyser);
      analyserRef.current = analyser;

      const dataArray = new Uint8Array(analyser.frequencyBinCount);

      const renderSpectrum = () => {
        if (!analyserRef.current) return;
        analyserRef.current.getByteFrequencyData(dataArray);

        let sum = 0;
        const bars: number[] = [];
        const step = Math.max(1, Math.floor(dataArray.length / 12));
        for (let i = 0; i < 12; i++) {
          const val = dataArray[i * step] || 0;
          sum += val;
          const height = Math.max(6, Math.min(36, Math.round((val / 255) * 30) + 6));
          bars.push(height);
        }
        setSpectrumHeights(bars);

        const avg = sum / 12;
        setIsMicReceivingAudio(!isMicMutedRef.current && avg > 12);

        animFrameRef.current = requestAnimationFrame(renderSpectrum);
      };

      renderSpectrum();
    } catch (e) {
      console.warn('Audio spectrum setup note:', e);
    }
  }, []);

  // Clean Termination of Voice Session
  const stopVoiceSession = useCallback(() => {
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
    if (audioContextRef.current) {
      try {
        audioContextRef.current.close();
      } catch (e) {}
      audioContextRef.current = null;
    }
    analyserRef.current = null;
    setSpectrumHeights([6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6]);
    setIsMicReceivingAudio(false);

    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    if (speakingWatchdogRef.current) {
      clearTimeout(speakingWatchdogRef.current);
      speakingWatchdogRef.current = null;
    }
    if (pendingSpeechTimerRef.current) {
      clearTimeout(pendingSpeechTimerRef.current);
      pendingSpeechTimerRef.current = null;
    }

    accumulatedSpeechRef.current = '';
    pendingSpeechRef.current = null;
    isProcessingRef.current = false;
    isSpeakingRef.current = false;
    isResponseActiveRef.current = false;

    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null;
        recognitionRef.current.abort();
      } catch (e) {}
      recognitionRef.current = null;
    }

    if (dataChannelRef.current) {
      try {
        dataChannelRef.current.close();
      } catch (e) {}
      dataChannelRef.current = null;
    }

    if (peerConnectionRef.current) {
      try {
        peerConnectionRef.current.onconnectionstatechange = null;
        peerConnectionRef.current.close();
      } catch (e) {}
      peerConnectionRef.current = null;
    }

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }

    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = null;
    }

    setLocalStream(null);
    setRemoteStream(null);

    setVoiceState('off');
    setAgentState('idle');
    setIsMicMuted(false);
    isMicMutedRef.current = false;
    setStatusMessage('Call ended. Click Start Call to talk with Yui AI.');
    setActiveSearchQuery(null);
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopVoiceSession();
    };
  }, [stopVoiceSession]);

  // Browser SpeechSynthesis fallback (only if WebRTC DataChannel errors out)
  const speakWithBrowserFallback = useCallback((text: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window) || isSpeakerMutedRef.current) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'hi-IN';
      utter.rate = 1.02;
      utter.onstart = () => {
        isSpeakingRef.current = true;
        setAgentState('speaking');
      };
      utter.onend = () => {
        isSpeakingRef.current = false;
        if (!isProcessingRef.current) {
          setAgentState(voiceStateRef.current === 'live' ? 'listening' : 'idle');
          setStatusMessage(voiceStateRef.current === 'live' ? 'Listening hands-free. Speak in Hindi…' : 'Ready.');
        }
      };
      window.speechSynthesis.speak(utter);
    } catch (e) {}
  }, []);

  // Low-level sender for WebRTC response.create
  const dispatchSpeechToDataChannel = useCallback((textToSpeak: string, isGreeting: boolean) => {
    const dc = dataChannelRef.current;
    if (!dc || dc.readyState !== 'open' || isSpeakerMutedRef.current) return;

    if (speakingWatchdogRef.current) {
      clearTimeout(speakingWatchdogRef.current);
    }

    isSpeakingRef.current = true;
    isResponseActiveRef.current = true;
    setAgentState('speaking');
    setStatusMessage(isGreeting ? '🟢 Call Live — Yui AI greeting…' : '🔊 Yui AI is speaking…');

    // Safety watchdog: never allow speaking state to lock up > 15s
    speakingWatchdogRef.current = setTimeout(() => {
      isSpeakingRef.current = false;
      isResponseActiveRef.current = false;
      if (!isProcessingRef.current && voiceStateRef.current === 'live') {
        setAgentState('listening');
        setStatusMessage('Listening hands-free. Speak in Hindi…');
      }
    }, 15000);

    const safeText = textToSpeak.replace(/"/g, "'");
    const instructions = isGreeting
      ? `You are Yui (यूई). Speak this greeting aloud warmly in fluent Hindi word-for-word:\n"${safeText}"`
      : `You are Yui (यूई), the official Indian Hindi voice admission counselor for ${collegeName}. Speak the following Hindi answer aloud naturally in your warm, polite, soft Indian female tone. Speak word-for-word without adding any filler:\n"${safeText}"`;

    try {
      dc.send(
        JSON.stringify({
          type: 'response.create',
          response: {
            conversation: 'none',
            instructions,
          },
        })
      );
    } catch (dcErr) {
      console.error('Failed to send response.create over WebRTC DataChannel:', dcErr);
      isSpeakingRef.current = false;
      isResponseActiveRef.current = false;
      speakWithBrowserFallback(textToSpeak);
    }
  }, [collegeName, speakWithBrowserFallback]);

  // Queue-safe helper to speak Hindi text over active WebRTC DataChannel
  const speakViaWebRTC = useCallback((textToSpeak: string, isGreeting: boolean = false) => {
    const dc = dataChannelRef.current;
    if (!dc || dc.readyState !== 'open' || !textToSpeak.trim() || isSpeakerMutedRef.current) {
      setAgentState(voiceStateRef.current === 'live' ? 'listening' : 'idle');
      setStatusMessage(
        voiceStateRef.current === 'live'
          ? 'Listening hands-free. Speak in Hindi…'
          : 'Answer ready on screen. Start call for voice output.'
      );
      return;
    }

    // If a response is currently active, queue this speech, cancel the active one, and flush cleanly
    if (isResponseActiveRef.current || isSpeakingRef.current) {
      pendingSpeechRef.current = { text: textToSpeak, isGreeting };
      try {
        dc.send(JSON.stringify({ type: 'response.cancel' }));
      } catch (e) {}

      if (pendingSpeechTimerRef.current) {
        clearTimeout(pendingSpeechTimerRef.current);
      }
      // Fallback flush if response.done event is delayed
      pendingSpeechTimerRef.current = setTimeout(() => {
        const queued = pendingSpeechRef.current;
        if (queued) {
          pendingSpeechRef.current = null;
          isResponseActiveRef.current = false;
          isSpeakingRef.current = false;
          dispatchSpeechToDataChannel(queued.text, queued.isGreeting);
        }
      }, 450);
      return;
    }

    dispatchSpeechToDataChannel(textToSpeak, isGreeting);
  }, [dispatchSpeechToDataChannel]);

  // Execute Grounded Search and Trigger Model Voice Response (works for BOTH Voice & Text Chat)
  const processQueryAndRespond = useCallback(async (queryText: string, fromTextInput: boolean = false) => {
    const cleanQuery = queryText.trim();
    if (!cleanQuery || isProcessingRef.current) return;

    // Deduplicate identical query fired by both SpeechRecognition and WebRTC STT within 2.5s
    const now = Date.now();
    if (
      !fromTextInput &&
      lastProcessedQueryRef.current.text.toLowerCase() === cleanQuery.toLowerCase() &&
      now - lastProcessedQueryRef.current.time < 2500
    ) {
      return;
    }
    lastProcessedQueryRef.current = { text: cleanQuery, time: now };

    isProcessingRef.current = true;
    setAgentState('searching');
    setStatusMessage(`Searching ${domain} official sitemap…`);
    setActiveSearchQuery(cleanQuery);
    setLastApiStatus('Searching…');

    const tStart = performance.now();

    try {
      // 1. Fetch grounded data from verified sitemap with recent conversation history
      const turnRes = await api.executeVoiceTurn({
        project_id: activeProjectIdRef.current,
        transcript: cleanQuery,
        language_hint: 'hi',
        history: conversationHistoryRef.current.slice(-6),
      });

      const latencyMs = Math.round(performance.now() - tStart);
      setLastApiLatency(latencyMs);
      setLastApiStatus(`🟢 200 OK (${latencyMs}ms)`);
      setActiveSearchQuery(null);

      if (!turnRes.should_respond) {
        if (fromTextInput) {
          // For explicit typed chat / quick questions, never silently drop — fall back to direct college chat
          const chatRes = await api.chatCollegeProject(
            activeProjectIdRef.current,
            cleanQuery,
            conversationHistoryRef.current.slice(-6),
            false
          );
          const fallbackAnswer = chatRes?.answer || `${collegeName} से जुड़ा अपना पूरा प्रश्न लिखें (जैसे B.Tech fees, hostel, या admission)।`;
          const fallbackSources = (chatRes?.sources || []).map((s) => ({
            title: s.title || s.url,
            url: s.url,
            category: 'Official Source',
          }));

          conversationHistoryRef.current = [
            ...conversationHistoryRef.current.slice(-8),
            { role: 'user', content: cleanQuery },
            { role: 'assistant', content: fallbackAnswer },
          ];

          const spokenFallback = fallbackAnswer.slice(0, 260);
          lastGroundedCardTimeRef.current = Date.now();
          setAssistantCards((prev) => [
            ...prev,
            {
              id: `ai-card-${Date.now()}`,
              intent: chatRes?.detected_intent || 'general',
              query: cleanQuery,
              spokenSummary: spokenFallback,
              displayMarkdown: fallbackAnswer,
              sources: fallbackSources,
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              collegeName,
              domain,
              model: displayBrand,
            },
          ]);
          speakViaWebRTC(spokenFallback, false);
        } else {
          setAgentState(voiceStateRef.current === 'live' ? 'listening' : 'idle');
          setStatusMessage(voiceStateRef.current === 'live' ? 'Listening hands-free. Speak in Hindi…' : 'Ready.');
        }
        isProcessingRef.current = false;
        return;
      }

      const spokenSummary = turnRes.spoken_summary || `${collegeName} की वेरिफाइड जानकारी स्क्रीन पर दिखा दी गई है।`;
      const displayMarkdown = turnRes.display_markdown || 'Official website information verified.';
      const sources = turnRes.sources || [];
      const intent = turnRes.intent || 'general';

      // Update conversation history for follow-up context
      conversationHistoryRef.current = [
        ...conversationHistoryRef.current.slice(-8),
        { role: 'user', content: cleanQuery },
        { role: 'assistant', content: spokenSummary },
      ];

      // 2. Render ASSISTANT CARD in the Right-Hand Window
      lastGroundedCardTimeRef.current = Date.now();
      const newCard: AssistantCard = {
        id: `ai-card-${Date.now()}`,
        intent,
        query: fromTextInput ? cleanQuery : undefined,
        spokenSummary,
        displayMarkdown,
        sources,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        collegeName,
        domain,
        model: displayBrand,
      };

      setAssistantCards((prev) => [...prev, newCard]);

      // 3. Audio Reply: If WebRTC call is live & speaker is unmuted, speak via Yui AI Voice
      speakViaWebRTC(spokenSummary, false);
    } catch (err: any) {
      console.error('Failed to process turn query:', err);
      setLastApiStatus('⚠️ API Error');
      setActiveSearchQuery(null);
      setAgentState(voiceStateRef.current === 'live' ? 'listening' : 'idle');
      setStatusMessage(voiceStateRef.current === 'live' ? 'Listening. Please speak again…' : 'Could not fetch answer. Please try again.');
    } finally {
      isProcessingRef.current = false;
    }
  }, [collegeName, domain, speakViaWebRTC]);

  // Start Realtime Hands-Free Session: Direct WebRTC with Yui AI
  const startVoiceSession = async () => {
    setVoiceState('connecting');
    setStatusMessage('Connecting microphone & Yui AI voice engine…');
    setLastApiStatus('Connecting…');

    try {
      if (remoteAudioRef.current) {
        remoteAudioRef.current.play().catch(() => {});
      }

      // 1. Microphone capture with acoustic echo cancellation
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      localStreamRef.current = stream;
      setLocalStream(stream);

      setupAudioSpectrum(stream);

      // 2. Set up RTCPeerConnection
      const pc = new RTCPeerConnection();
      peerConnectionRef.current = pc;

      pc.onconnectionstatechange = () => {
        console.log('WebRTC connectionState:', pc.connectionState);
        if (pc.connectionState === 'connected') {
          setVoiceState('live');
          if (!isSpeakingRef.current && !isProcessingRef.current) {
            setAgentState('listening');
          }
          setStatusMessage('🟢 Call Live — Hands-Free active. Speak in Hindi.');
        } else if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          if (voiceStateRef.current === 'live' || voiceStateRef.current === 'connecting') {
            stopVoiceSession();
            if (pc.connectionState === 'failed') {
              setVoiceState('error');
              setLastApiStatus('⚠️ WebRTC Failed');
              setStatusMessage('Voice connection dropped. Click Start Call to reconnect.');
            }
          }
        }
      };

      const audioTrack = stream.getAudioTracks()[0];
      pc.addTrack(audioTrack, stream);

      pc.ontrack = (e) => {
        let incomingStream: MediaStream | null = null;
        if (e.streams && e.streams[0]) {
          incomingStream = e.streams[0];
        } else if (e.track) {
          incomingStream = new MediaStream([e.track]);
        }
        if (incomingStream) {
          setRemoteStream(incomingStream);
          if (remoteAudioRef.current) {
            remoteAudioRef.current.srcObject = incomingStream;
            remoteAudioRef.current.muted = isSpeakerMutedRef.current;
            remoteAudioRef.current.play().catch(() => {});
          }
        }
      };

      // 3. Create WebRTC Data Channel for Realtime events
      const dc = pc.createDataChannel('oai-events');
      dataChannelRef.current = dc;

      dc.onopen = () => {
        setVoiceState('live');
        lastGroundedCardTimeRef.current = Date.now();
        // Reinforce readout-only + no-auto-response VAD config over DataChannel
        try {
          dc.send(
            JSON.stringify({
              type: 'session.update',
              session: {
                instructions: `You are Yui (यूई), the official Hindi voice counselor for ${collegeName}. Speak ONLY the exact text instructed in response.create verbatim in a warm, polite Indian female tone. Never reply on your own to microphone audio.`,
                audio: {
                  input: {
                    turn_detection: {
                      type: 'server_vad',
                      threshold: 0.5,
                      prefix_padding_ms: 300,
                      silence_duration_ms: 600,
                      create_response: false,
                    },
                  },
                },
              },
            })
          );
        } catch (e) {}
        const greeting = `नमस्ते! मैं ${collegeName} की ऑफिशियल AI काउंसलर यूई हूँ। आप मुझसे कॉलेज के बारे में कुछ भी पूछ सकते हैं।`;
        speakViaWebRTC(greeting, true);
      };

      dc.onmessage = (e) => {
        try {
          const event = JSON.parse(e.data);
          if (event.type === 'response.created') {
            isResponseActiveRef.current = true;
            isSpeakingRef.current = true;
          } else if (event.type === 'input_audio_buffer.speech_started') {
            // Barge-in: user started speaking
            if (isResponseActiveRef.current || isSpeakingRef.current) {
              try {
                dc.send(JSON.stringify({ type: 'response.cancel' }));
              } catch (err) {}
            }
            isSpeakingRef.current = false;
            isResponseActiveRef.current = false;
            if (!isProcessingRef.current) {
              setAgentState('listening');
              setStatusMessage('🎙️ Hearing your voice…');
            }
          } else if (event.type === 'conversation.item.input_audio_transcription.completed') {
            const spokenText = (event.transcript || '').trim();
            if (spokenText && !isProcessingRef.current) {
              processQueryAndRespond(spokenText, false);
            }
          } else if (
            event.type === 'response.audio.delta' ||
            event.type === 'response.output_audio.delta'
          ) {
            setAgentState('speaking');
            isSpeakingRef.current = true;
            isResponseActiveRef.current = true;
          } else if (
            event.type === 'response.audio_transcript.done' ||
            event.type === 'response.output_audio_transcript.done' ||
            event.type === 'response.text.done'
          ) {
            const transcriptText = (event.transcript || event.text || '').trim();
            // If WebRTC spoke directly (without a grounded card just created), mirror it into the chat panel
            if (transcriptText && Date.now() - lastGroundedCardTimeRef.current > 4000) {
              lastGroundedCardTimeRef.current = Date.now();
              conversationHistoryRef.current = [
                ...conversationHistoryRef.current.slice(-8),
                { role: 'assistant', content: transcriptText },
              ];
              setAssistantCards((prev) => [
                ...prev,
                {
                  id: `ai-voice-${Date.now()}`,
                  intent: 'voice_reply',
                  spokenSummary: transcriptText,
                  displayMarkdown: transcriptText,
                  sources: [],
                  timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                  collegeName,
                  domain,
                  model: displayBrand,
                },
              ]);
            }
          } else if (
            event.type === 'response.done' ||
            event.type === 'response.output_audio.done' ||
            event.type === 'response.audio.done' ||
            event.type === 'output_audio_buffer.stopped' ||
            event.type === 'error'
          ) {
            if (speakingWatchdogRef.current) {
              clearTimeout(speakingWatchdogRef.current);
              speakingWatchdogRef.current = null;
            }
            if (event.type === 'error') {
              console.warn('WebRTC Live API event error:', event);
            }
            isSpeakingRef.current = false;
            isResponseActiveRef.current = false;

            // If we have queued speech waiting for previous response to finish, flush it now!
            const queued = pendingSpeechRef.current;
            if (queued) {
              pendingSpeechRef.current = null;
              if (pendingSpeechTimerRef.current) {
                clearTimeout(pendingSpeechTimerRef.current);
                pendingSpeechTimerRef.current = null;
              }
              dispatchSpeechToDataChannel(queued.text, queued.isGreeting);
              return;
            }

            if (!isProcessingRef.current) {
              setAgentState('listening');
              setStatusMessage('Listening hands-free. Speak into your mic…');
            }
          }
        } catch (err) {}
      };

      // 4. Generate WebRTC SDP Offer
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      // 5. Exchange SDP with Backend -> Live Voice API
      setLastApiStatus('Connecting Yui AI…');
      const liveRes = await api.createLiveSession(
        activeProjectId,
        offer.sdp || '',
        selectedVoice,
        'hi',
        liveModel
      );

      if (!liveRes || !liveRes.sdp) {
        throw new Error('Invalid SDP answer received from voice service.');
      }

      setLastApiStatus(`🟢 Connected (${displayBrand})`);

      // 6. Set Remote Description
      await pc.setRemoteDescription({
        type: 'answer',
        sdp: liveRes.sdp,
      });

      setVoiceState('live');
      setAgentState('listening');
      setStatusMessage('🟢 Call Live — Hands-Free active. Speak in Hindi.');

      // 7. Continuous Speech Listener (Hindi 'hi-IN') for Grounding Trigger
      if (typeof window !== 'undefined') {
        const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
        if (SpeechRec) {
          const rec = new SpeechRec();
          rec.continuous = true;
          rec.interimResults = true;
          rec.lang = 'hi-IN';

          rec.onstart = () => {
            if (!isSpeakingRef.current && !isProcessingRef.current) {
              setAgentState('listening');
            }
          };

          rec.onerror = (e: any) => {
            if (e.error !== 'no-speech' && e.error !== 'aborted') {
              console.warn('SpeechRecognition notice:', e.error);
            }
          };

          rec.onresult = (e: any) => {
            if (isMicMutedRef.current || isProcessingRef.current) {
              return;
            }

            let finalChunk = '';
            let interimChunk = '';
            for (let i = e.resultIndex; i < e.results.length; ++i) {
              const transcript = e.results[i][0].transcript;
              if (e.results[i].isFinal) {
                finalChunk += transcript + ' ';
              } else {
                interimChunk += transcript + ' ';
              }
            }

            const combined = (finalChunk || interimChunk).trim();
            if (!combined) return;

            // Echo guard: ignore short 1-word bleed while Yui is speaking; allow real multi-word barge-in
            if (isSpeakingRef.current && combined.split(/\s+/).length < 2) {
              return;
            }

            if (isSpeakingRef.current) {
              try {
                dataChannelRef.current?.send(JSON.stringify({ type: 'response.cancel' }));
              } catch (err) {}
              isSpeakingRef.current = false;
              isResponseActiveRef.current = false;
            }

            accumulatedSpeechRef.current = combined;
            setAgentState('listening');
            setStatusMessage('🎙️ Voice detected, listening…');

            // Silence debounce timer (800ms silence triggers sitemap search)
            if (silenceTimerRef.current) {
              clearTimeout(silenceTimerRef.current);
            }

            silenceTimerRef.current = setTimeout(() => {
              const queryToCommit = accumulatedSpeechRef.current.trim();
              accumulatedSpeechRef.current = '';
              if (queryToCommit && !isProcessingRef.current) {
                processQueryAndRespond(queryToCommit, false);
              }
            }, 800);
          };

          rec.onend = () => {
            if (voiceStateRef.current === 'live' && recognitionRef.current === rec) {
              const restartRec = (delay: number) => {
                setTimeout(() => {
                  if (voiceStateRef.current === 'live' && recognitionRef.current === rec) {
                    try {
                      rec.start();
                    } catch (e) {
                      if (delay < 800) restartRec(800);
                    }
                  }
                }, delay);
              };
              restartRec(250);
            }
          };

          try {
            rec.start();
          } catch (e) {}
          recognitionRef.current = rec;
        }
      }
    } catch (err: any) {
      console.error('Failed to start live voice session:', err);
      stopVoiceSession();
      setVoiceState('error');
      setLastApiStatus('⚠️ Connection Failed');
      setStatusMessage('Voice call could not be established. Please verify mic permissions.');
    }
  };

  const toggleMic = () => {
    const next = !isMicMuted;
    setIsMicMuted(next);
    isMicMutedRef.current = next;
    if (next) {
      setIsMicReceivingAudio(false);
    }
    if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach((track) => {
        track.enabled = !next;
      });
    }
  };

  const toggleSpeaker = () => {
    const next = !isSpeakerMuted;
    setIsSpeakerMuted(next);
    isSpeakerMutedRef.current = next;
    if (remoteAudioRef.current) {
      remoteAudioRef.current.muted = next;
    }
  };

  const clearCanvas = () => {
    setAssistantCards([]);
    conversationHistoryRef.current = [];
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = manualText.trim();
    if (q && !isSearchingText) {
      setIsSearchingText(true);
      setManualText('');
      processQueryAndRespond(q, true).finally(() => {
        setIsSearchingText(false);
      });
    }
  };

  return (
    <DashboardShell activeNav="test-voice">
      <div className="flex flex-col gap-3 lg:h-[calc(100vh-110px)] lg:min-h-[600px] max-w-7xl mx-auto">
        {/* Compact Top Header Bar */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b bd shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="badge !bg-purple-500/15 !text-purple-700 dark:!text-purple-300 !border-purple-500/30 flex items-center gap-1 font-bold text-[11px]">
                <Radio className="w-3 h-3 text-purple-600 animate-pulse" />
                Live Voice Studio
              </span>
              <span className="badge !bg-emerald-500/15 !text-emerald-700 dark:!text-emerald-300 !border-emerald-500/30 flex items-center gap-1 font-bold text-[11px]">
                <Globe className="w-3 h-3 text-emerald-600" />
                {domain} ({activeProject?.total_urls || 0} Pages)
              </span>
              <span className="badge !bg-blue-500/15 !text-blue-700 dark:!text-blue-300 !border-blue-500/30 font-bold text-[11px]">
                🇮🇳 Hindi / Hinglish
              </span>
              <span className="badge !bg-pink-500/15 !text-pink-700 dark:!text-pink-300 !border-pink-500/30 font-bold text-[11px]">
                🔊 {displayBrand} Voice
              </span>
            </div>
            <h1 className="text-xl sm:text-2xl font-black mt-1 tracking-tight flex items-center gap-2">
              Hands-Free Voice Studio ({displayBrand})
            </h1>
          </div>

          {/* Target College Selector */}
          <div className="flex items-center gap-1.5 bg-[var(--surface-1)] border bd rounded-xl px-3 py-2 text-xs shrink-0">
            <Building2 className="w-4 h-4 text-purple-600 shrink-0" />
            <span className="font-bold t3">College:</span>
            <select
              value={activeProjectId}
              onChange={(e) => {
                stopVoiceSession();
                setActiveProjectId(e.target.value);
              }}
              className="bg-transparent border-none text-xs font-bold text-[var(--text-1)] focus:outline-none cursor-pointer max-w-[200px] truncate"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id} className="bg-[var(--surface-1)] text-[var(--text-1)]">
                  {p.college_name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Single-Window 2-Column Split Studio */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 flex-1 min-h-0">
          {/* LEFT COLUMN: Yui AI Voice Orb, Call Controls & Quick Questions */}
          <div className="lg:col-span-5 voice-studio-canvas p-4 sm:p-5 flex flex-col justify-between gap-3 relative overflow-hidden">
            {/* Compact Live Status Strip */}
            <div className="grid grid-cols-3 gap-2 shrink-0">
              <div className="rounded-xl bg-[var(--surface-1)]/80 border bd px-2.5 py-2 flex items-center gap-2 min-w-0">
                <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${voiceState === 'live' ? 'bg-emerald-500 animate-pulse' : voiceState === 'connecting' ? 'bg-amber-500 animate-ping' : 'bg-slate-400'}`} />
                <div className="min-w-0">
                  <p className="text-[9px] font-extrabold uppercase tracking-wider t3">Call</p>
                  <p className="text-[11px] font-bold truncate">
                    {voiceState === 'live' ? 'Live' : voiceState === 'connecting' ? 'Connecting' : 'Offline'}
                  </p>
                </div>
              </div>

              <div className="rounded-xl bg-[var(--surface-1)]/80 border bd px-2.5 py-2 flex items-center gap-2 min-w-0">
                <Mic className={`w-3.5 h-3.5 shrink-0 ${isMicReceivingAudio ? 'text-emerald-500 animate-bounce' : 'text-purple-600'}`} />
                <div className="min-w-0">
                  <p className="text-[9px] font-extrabold uppercase tracking-wider t3">Mic</p>
                  <p className="text-[11px] font-bold truncate">
                    {voiceState !== 'live' ? 'Off' : isMicMuted ? 'Muted' : isMicReceivingAudio ? 'Active' : 'Listening'}
                  </p>
                </div>
              </div>

              <div className="rounded-xl bg-[var(--surface-1)]/80 border bd px-2.5 py-2 flex items-center gap-2 min-w-0">
                <Activity className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                <div className="min-w-0">
                  <p className="text-[9px] font-extrabold uppercase tracking-wider t3">Engine</p>
                  <p className="text-[11px] font-bold truncate text-emerald-600 dark:text-emerald-400">
                    {lastApiStatus}
                  </p>
                </div>
              </div>
            </div>

            {/* Interactive Yui AI 3D Voice Orb */}
            <div className="flex flex-col items-center justify-center my-auto py-1">
              <NeeraOrb
                voiceState={voiceState}
                agentState={agentState}
                isMicMuted={isMicMuted}
                isSpeakerMuted={isSpeakerMuted}
                isMicReceivingAudio={isMicReceivingAudio}
                localStream={localStream}
                remoteStream={remoteStream}
                spectrumHeights={spectrumHeights}
                onOrbClick={voiceState === 'live' ? stopVoiceSession : startVoiceSession}
                statusMessage={
                  voiceState === 'live'
                    ? (agentState === 'speaking' ? `🔊 ${displayBrand} is speaking…` : agentState === 'searching' ? `💭 Searching ${domain}…` : isMicReceivingAudio ? '🎙️ Hearing your voice…' : '🎧 Listening hands-free…')
                    : voiceState === 'connecting' ? `🟡 Connecting to ${displayBrand}…` : undefined
                }
              />
            </div>

            {/* Primary Call Action & Controls */}
            <div className="space-y-3 pt-3 border-t bd shrink-0">
              <div className="flex flex-wrap items-center gap-2">
                {voiceState === 'live' ? (
                  <button
                    type="button"
                    onClick={stopVoiceSession}
                    className="flex-1 px-4 py-3 rounded-xl bg-gradient-to-r from-red-600 to-rose-700 hover:from-red-500 hover:to-rose-600 text-white font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-red-500/25 transition-all hover:scale-[1.01] active:scale-[0.99]"
                  >
                    <PhoneOff className="w-4 h-4 animate-pulse" />
                    <span>End Voice Call</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={startVoiceSession}
                    disabled={voiceState === 'connecting'}
                    className="flex-1 px-4 py-3 rounded-xl bg-gradient-to-r from-emerald-600 via-teal-600 to-purple-600 hover:brightness-110 text-white font-black text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/25 transition-all hover:scale-[1.01] active:scale-[0.99]"
                  >
                    {voiceState === 'connecting' ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Connecting to {displayBrand}…</span>
                      </>
                    ) : (
                      <>
                        <Mic className="w-4 h-4 animate-pulse" />
                        <span>Start Call with {displayBrand}</span>
                      </>
                    )}
                  </button>
                )}

                {voiceState === 'live' && (
                  <>
                    <button
                      type="button"
                      onClick={toggleMic}
                      className={`btn btn-sm !py-3 !px-3 ${isMicMuted ? 'btn-danger' : 'btn-secondary'} rounded-xl font-bold`}
                      title={isMicMuted ? 'Unmute Microphone' : 'Mute Microphone'}
                    >
                      {isMicMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4 text-purple-600" />}
                    </button>

                    <button
                      type="button"
                      onClick={toggleSpeaker}
                      className={`btn btn-sm !py-3 !px-3 ${isSpeakerMuted ? 'btn-danger' : 'btn-secondary'} rounded-xl`}
                      title={isSpeakerMuted ? 'Unmute Speaker' : 'Mute Speaker'}
                    >
                      {isSpeakerMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4 text-pink-600" />}
                    </button>
                  </>
                )}
              </div>

              {/* Status Line + Mini Equalizer */}
              <div className="flex items-center justify-between gap-2 text-[11px] t3 px-1">
                <span className="truncate">{statusMessage}</span>
                <div className="voice-wave-container !h-6 shrink-0" title="Microphone Frequency">
                  {spectrumHeights.slice(0, 8).map((h, i) => (
                    <div
                      key={i}
                      className={`voice-wave-bar ${
                        voiceState === 'live' && (agentState === 'speaking' || isMicReceivingAudio)
                          ? 'active'
                          : ''
                      }`}
                      style={{
                        height: voiceState === 'live' ? `${Math.min(22, h)}px` : '4px',
                        transition: 'height 0.08s ease'
                      }}
                    />
                  ))}
                </div>
              </div>

              {/* Quick Questions */}
              <div className="pt-2 border-t bd">
                <p className="font-extrabold t3 uppercase text-[10px] tracking-wider flex items-center gap-1 mb-1.5">
                  <Zap className="w-3 h-3 text-purple-600" />
                  Quick Questions (Chat + Voice):
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_INQUIRIES.map((item, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => processQueryAndRespond(item.query, true)}
                      disabled={isSearchingText}
                      className="px-2.5 py-1 rounded-lg bg-[var(--surface-2)] hover:bg-[var(--surface-3)] border bd text-[11px] font-bold text-[var(--text-1)] transition-all hover:scale-[1.02] active:scale-[0.98]"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT COLUMN: Grounded Knowledge, Chat Responses & Ask Input (Single Scrollable Window) */}
          <div className="lg:col-span-7 card border bd flex flex-col min-h-[420px] lg:h-full lg:min-h-0 overflow-hidden shadow-sm">
            {/* Panel Header */}
            <div className="px-4 py-3 border-b bd bg-[var(--surface-2)] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <Layers className="w-4 h-4 text-purple-600 shrink-0" />
                <h2 className="text-xs sm:text-sm font-extrabold uppercase tracking-wider text-[var(--text-1)] truncate">
                  Grounded Knowledge &amp; Live Responses
                </h2>
                <span className="badge badge-emerald text-[10px] hidden sm:inline-flex">
                  {assistantCards.length} {assistantCards.length === 1 ? 'Card' : 'Cards'}
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {lastApiLatency !== null && (
                  <span className="text-[10px] font-mono t3 hidden sm:inline">
                    {lastApiLatency}ms
                  </span>
                )}
                <button
                  type="button"
                  onClick={clearCanvas}
                  className="btn btn-secondary btn-sm !py-1 !px-2.5 text-[11px] font-bold flex items-center gap-1"
                  title="Clear Screen Output"
                >
                  <Trash2 className="w-3 h-3" />
                  Clear
                </button>
              </div>
            </div>

            {/* Scrollable Chat / Knowledge Feed */}
            <div
              className="flex-1 overflow-y-auto p-4 space-y-3"
              role="region"
              aria-label="Grounded Knowledge Cards"
            >
              {assistantCards.length === 0 && !isSearchingText && agentState !== 'searching' && (
                <div className="h-full flex flex-col items-center justify-center text-center py-12 px-4 t3">
                  <Sparkles className="w-8 h-8 text-purple-500/60 mb-2" />
                  <p className="text-sm font-bold text-[var(--text-1)]">Screen Cleared</p>
                  <p className="text-xs mt-1 max-w-sm">
                    Speak into your microphone, click a Quick Question, or type a question below to see verified answers from {domain}.
                  </p>
                </div>
              )}

              {assistantCards.map((card) => (
                <div
                  key={card.id}
                  className="rounded-2xl p-4 bg-[var(--surface-1)] border bd shadow-sm space-y-3"
                >
                  {/* Card Top Metadata */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b bd">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="badge !bg-purple-500/15 !text-purple-700 dark:!text-purple-300 !border-purple-500/30 text-[10px] font-bold uppercase">
                        {card.intent.replace(/_/g, ' ')}
                      </span>
                      <span className="badge badge-emerald text-[10px]">
                        <ShieldCheck className="w-3 h-3" /> {card.domain}
                      </span>
                      <span className="badge badge-slate text-[10px] font-bold">
                        {card.model}
                      </span>
                      <span className="text-[10px] t3 font-medium">{card.timestamp}</span>
                    </div>

                    <div className="flex items-center gap-2">
                      {voiceState === 'live' && card.spokenSummary && (
                        <button
                          type="button"
                          onClick={() => speakViaWebRTC(card.spokenSummary, false)}
                          className="text-[10px] font-bold px-2 py-0.5 rounded-lg bg-pink-500/10 text-pink-600 dark:text-pink-400 hover:bg-pink-500/20 flex items-center gap-1 transition-colors"
                          title="Speak this summary aloud"
                        >
                          <Volume2 className="w-3 h-3" />
                          Speak
                        </button>
                      )}
                      <span className="text-[11px] font-bold text-pink-600 dark:text-pink-400 flex items-center gap-1">
                        <Sparkles className="w-3 h-3" />
                        {displayBrand} Counselor
                      </span>
                    </div>
                  </div>

                  {/* Typed Question Badge (when submitted via Text Chat / Quick Question) */}
                  {card.query && (
                    <div className="px-3 py-1.5 rounded-lg bg-[var(--surface-2)] border bd text-xs font-semibold text-[var(--text-1)]">
                      <span className="text-[10px] uppercase tracking-wider t3 mr-1.5">Asked:</span>
                      {card.query}
                    </div>
                  )}

                  {/* Spoken Summary Highlight Banner */}
                  {card.spokenSummary && (
                    <div className="p-3 rounded-xl bg-purple-50/70 dark:bg-purple-950/30 border border-purple-200/70 dark:border-purple-800/60 text-xs text-purple-950 dark:text-purple-100 flex items-start gap-2">
                      <Volume2 className="w-4 h-4 text-pink-600 shrink-0 mt-0.5" />
                      <div>
                        <span className="font-extrabold uppercase tracking-wider text-[10px] text-pink-700 dark:text-pink-300 block mb-0.5">
                          Spoken Summary by {displayBrand} (Hindi Voice):
                        </span>
                        <p className="leading-relaxed text-xs font-medium">{card.spokenSummary}</p>
                      </div>
                    </div>
                  )}

                  {/* Detailed On-Screen Content (Markdown Tables & Breakdowns) */}
                  <div className="chat-bubble md !bg-transparent !p-0 !text-[var(--text-1)] leading-relaxed text-xs sm:text-sm">
                    <MarkdownContent content={card.displayMarkdown} />
                  </div>

                  {/* Official Sources Citations */}
                  {card.sources && card.sources.length > 0 && (
                    <div className="pt-2.5 border-t bd flex flex-col gap-1.5">
                      <span className="text-[10px] font-extrabold uppercase tracking-wider t3">
                        Verified Sitemap Sources:
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {card.sources.map((s, idx) => (
                          <a
                            key={idx}
                            href={s.url.startsWith('http') ? s.url : `https://${s.url}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="source-pill hover:scale-[1.02] transition-transform text-[11px]"
                          >
                            <ExternalLink className="w-3 h-3 text-purple-600 shrink-0" />
                            <span>{s.title || s.url}</span>
                          </a>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ))}

              {/* Active Grounding Indicator */}
              {(isSearchingText || agentState === 'searching') && (
                <div className="rounded-2xl p-4 border border-dashed border-purple-300 dark:border-purple-800 bg-purple-50/30 dark:bg-purple-950/10 flex items-center gap-3">
                  <Loader2 className="w-5 h-5 animate-spin text-purple-600 shrink-0" />
                  <div className="text-xs">
                    <p className="font-bold text-[var(--text-1)]">
                      Searching {domain} sitemap {activeSearchQuery ? `for "${activeSearchQuery}"` : ''}…
                    </p>
                    <p className="t3 mt-0.5">Verifying official fees, admission rules, and eligibility criteria.</p>
                  </div>
                </div>
              )}

              <div ref={feedEndRef} />
            </div>

            {/* Sticky Bottom Chat + Voice Input Bar */}
            <form
              onSubmit={handleManualSubmit}
              className="p-3 border-t bd bg-[var(--surface-2)] flex items-center gap-2 shrink-0"
            >
              <input
                type="text"
                value={manualText}
                onChange={(e) => setManualText(e.target.value)}
                placeholder={
                  voiceState === 'live'
                    ? `Call live — speak in Hindi or type a question for ${displayBrand}…`
                    : `Type a question about ${collegeName} (or Start Call for voice)…`
                }
                className="input !text-xs !py-2.5 flex-1"
                disabled={isSearchingText}
              />
              <button
                type="submit"
                disabled={!manualText.trim() || isSearchingText}
                className="btn btn-primary btn-sm !py-2.5 !px-4 shrink-0 rounded-xl font-bold"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Ask</span>
              </button>
            </form>
          </div>
        </div>
      </div>

      {/* Realtime Audio Element for WebRTC audio playback */}
      <audio
        ref={remoteAudioRef}
        autoPlay
        playsInline
        style={{ position: 'fixed', top: -9999, left: -9999, width: 1, height: 1, opacity: 0.01, pointerEvents: 'none' }}
      />
    </DashboardShell>
  );
}
