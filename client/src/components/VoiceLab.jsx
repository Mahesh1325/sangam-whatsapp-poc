import React, { useState, useEffect, useRef } from 'react';
import {
  Mic, Square, Upload, Zap, Server,
  AlertCircle, RefreshCw, Volume2, Copy, Check, Clock, HardDrive
} from 'lucide-react';

function getMicExtension(mimeType = '') {
  const clean = mimeType.toLowerCase();
  if (clean.includes('ogg')) return 'ogg';
  if (clean.includes('mp4') || clean.includes('m4a')) return 'm4a';
  if (clean.includes('wav')) return 'wav';
  return 'webm';
}

export default function VoiceLab() {
  const [serverStatus, setServerStatus] = useState(null);
  const [isRefreshingStatus, setIsRefreshingStatus] = useState(false);

  // Audio source & preview state
  const [samples, setSamples] = useState([]);
  const [selectedSample, setSelectedSample] = useState('');
  const [audioSourceMode, setAudioSourceMode] = useState('samples'); // 'samples' | 'mic' | 'upload'
  const [audioBlob, setAudioBlob] = useState(null);
  const [audioUrl, setAudioUrl] = useState(null);
  const [audioDurationSec, setAudioDurationSec] = useState(null);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);

  // Inference state
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [result, setResult] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);
  const [copiedTranscript, setCopiedTranscript] = useState(false);

  const mediaRecorderRef = useRef(null);
  const timerRef = useRef(null);
  const audioChunksRef = useRef([]);

  const fetchStatus = async (manual = false) => {
    if (manual) setIsRefreshingStatus(true);
    try {
      const res = await fetch('/api/benchmark/status');
      if (res.ok) {
        const data = await res.json();
        setServerStatus(data);
      }
    } catch (err) {
      console.warn('Could not fetch ASR server status:', err.message);
    } finally {
      if (manual) setIsRefreshingStatus(false);
    }
  };

  const fetchSamples = async () => {
    try {
      const res = await fetch('/api/benchmark/samples');
      if (res.ok) {
        const data = await res.json();
        setSamples(data);
        if (data.length > 0 && !selectedSample) {
          setSelectedSample(data[0].filename);
          setAudioUrl(`/api/benchmark/samples/${data[0].filename}`);
        }
      }
    } catch (err) {
      console.warn('Could not fetch audio samples:', err.message);
    }
  };

  useEffect(() => {
    fetchStatus();
    fetchSamples();
    const interval = setInterval(() => fetchStatus(false), 10000);
    return () => clearInterval(interval);
  }, []);

  const resetPreview = () => {
    setAudioDurationSec(null);
    setResult(null);
    setErrorMsg(null);
  };

  const handleSampleChange = (filename) => {
    setSelectedSample(filename);
    setAudioBlob(null);
    setAudioUrl(`/api/benchmark/samples/${filename}`);
    resetPreview();
  };

  const startRecording = async () => {
    resetPreview();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioChunksRef.current = [];
      const mediaRecorder = new MediaRecorder(stream);
      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = () => {
        const recordedMime = mediaRecorder.mimeType || 'audio/webm';
        const ext = getMicExtension(recordedMime);
        const blob = new Blob(audioChunksRef.current, { type: recordedMime });
        blob.name = `live_voice.${ext}`;
        setAudioBlob(blob);
        setAudioUrl(URL.createObjectURL(blob));
        stream.getTracks().forEach((track) => track.stop());
      };

      mediaRecorder.start();
      setIsRecording(true);
      setRecordingSeconds(0);
      timerRef.current = setInterval(() => {
        setRecordingSeconds((prev) => prev + 1);
      }, 1000);
    } catch (err) {
      setErrorMsg(`Microphone access error: ${err.message}. Please check browser permissions.`);
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      clearInterval(timerRef.current);
    }
  };

  const handleFileUpload = (e) => {
    const file = e.target.files[0];
    if (file) {
      setAudioBlob(file);
      setAudioUrl(URL.createObjectURL(file));
      resetPreview();
    }
  };

  const runTranscription = async () => {
    setIsTranscribing(true);
    setErrorMsg(null);
    setResult(null);

    try {
      const reqHeaders = {};
      let reqBody = null;

      if (audioSourceMode === 'samples' && !audioBlob) {
        if (!selectedSample) throw new Error('Please select an audio sample first.');
        reqHeaders['Content-Type'] = 'application/json';
        reqBody = JSON.stringify({ sampleFilename: selectedSample });
      } else if (audioBlob) {
        reqHeaders['Content-Type'] = audioBlob.type || 'audio/wav';
        reqHeaders['x-filename'] = encodeURIComponent(audioBlob.name || 'live_voice.webm');
        reqBody = audioBlob;
      } else {
        throw new Error('Please select a sample, record audio, or upload a file first.');
      }

      const clientStart = performance.now();
      const res = await fetch('/api/benchmark/transcribe', {
        method: 'POST',
        headers: reqHeaders,
        body: reqBody,
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Transcription failed');

      const clientLatencyMs = Math.round(performance.now() - clientStart);
      setResult({
        ...data,
        clientLatencyMs,
        durationSec: audioDurationSec ?? data.audioDurationSeconds ?? null,
      });
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setIsTranscribing(false);
    }
  };

  const copyToClipboard = (text) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedTranscript(true);
    setTimeout(() => setCopiedTranscript(false), 2000);
  };

  const activeSampleObj = samples.find((s) => s.filename === selectedSample);
  const displaySizeKb = audioBlob
    ? (audioBlob.size / 1024).toFixed(1)
    : (result?.audioSizeBytes ? (result.audioSizeBytes / 1024).toFixed(1) : activeSampleObj?.sizeKb);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {/* Top Banner */}
      <div style={{
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: '12px',
        padding: '20px 24px',
        boxShadow: 'var(--card-shadow)',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '16px',
      }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontSize: '22px' }}>🎙️</span>
            <h2 style={{ fontSize: '20px', fontWeight: '700', color: 'var(--text-primary)', margin: 0 }}>
              Tamil Voice Tester
            </h2>
          </div>
          <p style={{ margin: '6px 0 0', fontSize: '13px', color: 'var(--text-secondary)' }}>
            Test live Tamil speech-to-text against the deployed production ASR server (vasista22 Whisper Small).
          </p>
        </div>

        {/* Remote Server Connection Pill */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: '12px',
          background: 'var(--surface-elevated)',
          border: '1px solid var(--border)',
          borderRadius: '10px',
          padding: '10px 14px',
        }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{
                width: '9px',
                height: '9px',
                borderRadius: '50%',
                background: serverStatus?.isRunning ? '#10b981' : '#f59e0b',
                boxShadow: serverStatus?.isRunning ? '0 0 8px rgba(16,185,129,0.55)' : 'none',
              }} />
              <span style={{ fontSize: '13px', fontWeight: '600', color: 'var(--text-primary)' }}>
                {serverStatus?.isRunning ? 'Remote ASR Connected' : 'Remote ASR Offline'}
              </span>
            </div>
            <div style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '2px' }}>
              {serverStatus?.endpoint || 'Configured via VOICE_ENGINE_URL'}
            </div>
          </div>

          <button
            type="button"
            onClick={() => fetchStatus(true)}
            disabled={isRefreshingStatus}
            title="Refresh server status"
            style={{
              background: 'var(--surface)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border)',
              borderRadius: '6px',
              padding: '6px 10px',
              fontSize: '12px',
              fontWeight: '600',
              cursor: isRefreshingStatus ? 'not-allowed' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <RefreshCw size={12} className={isRefreshingStatus ? 'spin' : ''} />
            Check
          </button>
        </div>
      </div>

      {/* Error Alert */}
      {errorMsg && (
        <div style={{
          background: 'rgba(239, 68, 68, 0.1)',
          border: '1px solid rgba(239, 68, 68, 0.3)',
          color: '#ef4444',
          borderRadius: '8px',
          padding: '12px 16px',
          fontSize: '13px',
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
        }}>
          <AlertCircle size={18} />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Audio Input Panel */}
      <div style={{
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: '12px',
        padding: '20px 24px',
        boxShadow: 'var(--card-shadow)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px', marginBottom: '16px' }}>
          <h3 style={{ fontSize: '15px', fontWeight: '700', color: 'var(--text-primary)', margin: 0 }}>
            Select or Record Tamil Audio
          </h3>

          <div style={{ display: 'flex', background: 'var(--surface-elevated)', borderRadius: '8px', padding: '3px' }}>
            <button
              type="button"
              onClick={() => {
                setAudioSourceMode('samples');
                setAudioBlob(null);
                setAudioUrl(selectedSample ? `/api/benchmark/samples/${selectedSample}` : null);
                resetPreview();
              }}
              style={{
                background: audioSourceMode === 'samples' ? 'var(--accent)' : 'transparent',
                color: audioSourceMode === 'samples' ? '#fff' : 'var(--text-secondary)',
                border: 'none',
                borderRadius: '6px',
                padding: '6px 14px',
                fontSize: '12px',
                fontWeight: '600',
                cursor: 'pointer',
              }}
            >
              Test Samples ({samples.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setAudioSourceMode('mic');
                setAudioUrl(null);
                setAudioBlob(null);
                resetPreview();
              }}
              style={{
                background: audioSourceMode === 'mic' ? 'var(--accent)' : 'transparent',
                color: audioSourceMode === 'mic' ? '#fff' : 'var(--text-secondary)',
                border: 'none',
                borderRadius: '6px',
                padding: '6px 14px',
                fontSize: '12px',
                fontWeight: '600',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <Mic size={14} /> Live Mic Record
            </button>
            <button
              type="button"
              onClick={() => {
                setAudioSourceMode('upload');
                setAudioUrl(null);
                setAudioBlob(null);
                resetPreview();
              }}
              style={{
                background: audioSourceMode === 'upload' ? 'var(--accent)' : 'transparent',
                color: audioSourceMode === 'upload' ? '#fff' : 'var(--text-secondary)',
                border: 'none',
                borderRadius: '6px',
                padding: '6px 14px',
                fontSize: '12px',
                fontWeight: '600',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <Upload size={14} /> Upload Audio
            </button>
          </div>
        </div>

        {/* Mode A: Test Samples */}
        {audioSourceMode === 'samples' && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '10px', marginBottom: '16px' }}>
            {samples.map((s) => (
              <button
                type="button"
                key={s.filename}
                onClick={() => handleSampleChange(s.filename)}
                style={{
                  background: selectedSample === s.filename ? 'rgba(37, 99, 235, 0.15)' : 'var(--surface-elevated)',
                  border: selectedSample === s.filename ? '2px solid var(--accent)' : '1px solid var(--border)',
                  borderRadius: '8px',
                  padding: '12px',
                  textAlign: 'left',
                  cursor: 'pointer',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: '600', fontSize: '13px', color: 'var(--text-primary)' }}>
                  <Volume2 size={14} color="var(--accent)" />
                  {s.filename}
                </div>
                <div style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '4px' }}>
                  {s.sizeKb} KB
                </div>
              </button>
            ))}
          </div>
        )}

        {/* Mode B: Live Mic Record */}
        {audioSourceMode === 'mic' && (
          <div style={{
            background: 'var(--surface-elevated)',
            border: '2px dashed var(--border)',
            borderRadius: '10px',
            padding: '24px',
            textAlign: 'center',
            marginBottom: '16px',
          }}>
            {!isRecording ? (
              <div>
                <button
                  type="button"
                  onClick={startRecording}
                  style={{
                    width: '60px',
                    height: '60px',
                    borderRadius: '50%',
                    background: '#ef4444',
                    color: '#fff',
                    border: 'none',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    margin: '0 auto 12px',
                    boxShadow: '0 4px 16px rgba(239, 68, 68, 0.35)',
                  }}
                >
                  <Mic size={26} />
                </button>
                <div style={{ fontWeight: '600', color: 'var(--text-primary)' }}>
                  Click to Record Tamil Speech
                </div>
                <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '4px' }}>
                  Uses browser microphone and sends audio directly to the deployed ASR endpoint.
                </div>
              </div>
            ) : (
              <div>
                <button
                  type="button"
                  onClick={stopRecording}
                  style={{
                    width: '60px',
                    height: '60px',
                    borderRadius: '50%',
                    background: '#1e293b',
                    color: '#ef4444',
                    border: '3px solid #ef4444',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    margin: '0 auto 12px',
                  }}
                >
                  <Square size={22} fill="#ef4444" />
                </button>
                <div style={{ fontWeight: '700', color: '#ef4444', fontSize: '16px' }}>
                  Recording: {recordingSeconds}s
                </div>
                <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '4px' }}>
                  Click square button when done speaking
                </div>
              </div>
            )}
          </div>
        )}

        {/* Mode C: Upload Audio */}
        {audioSourceMode === 'upload' && (
          <div style={{
            background: 'var(--surface-elevated)',
            border: '2px dashed var(--border)',
            borderRadius: '10px',
            padding: '24px',
            textAlign: 'center',
            marginBottom: '16px',
          }}>
            <input
              type="file"
              accept="audio/*,.wav,.ogg,.opus,.mp3,.m4a,.webm,.flac,.aac"
              id="voiceLabFileInput"
              style={{ display: 'none' }}
              onChange={handleFileUpload}
            />
            <label
              htmlFor="voiceLabFileInput"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                background: 'var(--accent)',
                color: '#fff',
                padding: '10px 18px',
                borderRadius: '8px',
                cursor: 'pointer',
                fontWeight: '600',
                fontSize: '13px',
              }}
            >
              <Upload size={16} /> Choose Audio File (.wav, .ogg, .mp3, .m4a, .webm, .flac)
            </label>
            {audioBlob && (
              <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '8px' }}>
                Selected: {audioBlob.name} ({(audioBlob.size / 1024).toFixed(1)} KB)
              </div>
            )}
          </div>
        )}

        {/* Audio Player Preview */}
        {audioUrl && (
          <div style={{
            background: 'var(--surface-elevated)',
            borderRadius: '8px',
            padding: '12px 16px',
            display: 'flex',
            alignItems: 'center',
            gap: '16px',
            marginBottom: '16px',
          }}>
            <span style={{ fontSize: '13px', fontWeight: '600', color: 'var(--text-primary)' }}>
              Audio Preview:
            </span>
            <audio
              controls
              src={audioUrl}
              onLoadedMetadata={(e) => {
                const dur = e.currentTarget.duration;
                if (Number.isFinite(dur) && dur > 0) {
                  setAudioDurationSec(Math.round(dur * 10) / 10);
                }
              }}
              style={{ height: '36px', flex: 1 }}
            />
          </div>
        )}

        {/* Run Button */}
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            onClick={runTranscription}
            disabled={isTranscribing || (!audioUrl && !audioBlob)}
            style={{
              background: 'linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)',
              color: '#fff',
              border: 'none',
              borderRadius: '8px',
              padding: '11px 24px',
              fontSize: '14px',
              fontWeight: '700',
              cursor: isTranscribing || (!audioUrl && !audioBlob) ? 'not-allowed' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              boxShadow: '0 4px 14px rgba(37, 99, 235, 0.35)',
              opacity: isTranscribing || (!audioUrl && !audioBlob) ? 0.6 : 1,
            }}
          >
            {isTranscribing ? (
              <>
                <RefreshCw size={16} className="spin" />
                Sending to Server...
              </>
            ) : (
              <>
                <Zap size={16} />
                Transcribe Audio
              </>
            )}
          </button>
        </div>
      </div>

      {/* Result Card (Real Observable Metrics Only) */}
      {result && !isTranscribing && (
        <div style={{
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          borderRadius: '12px',
          padding: '24px',
          boxShadow: 'var(--card-shadow)',
          position: 'relative',
          overflow: 'hidden',
        }}>
          <div style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            height: '4px',
            background: '#10b981',
          }} />

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
            <div>
              <span style={{
                fontSize: '11px',
                fontWeight: '700',
                background: 'rgba(16, 185, 129, 0.15)',
                color: '#10b981',
                padding: '3px 8px',
                borderRadius: '4px',
                textTransform: 'uppercase',
              }}>
                Remote Server
              </span>
              <h3 style={{ fontSize: '18px', fontWeight: '700', color: 'var(--text-primary)', margin: '8px 0 0' }}>
                Tamil Transcription Result
              </h3>
            </div>

            <button
              type="button"
              onClick={() => copyToClipboard(result.transcript)}
              style={{
                background: 'var(--surface-elevated)',
                border: '1px solid var(--border)',
                borderRadius: '6px',
                padding: '6px 12px',
                fontSize: '12px',
                color: 'var(--text-secondary)',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              {copiedTranscript ? <Check size={14} color="#10b981" /> : <Copy size={14} />}
              {copiedTranscript ? 'Copied!' : 'Copy Text'}
            </button>
          </div>

          {/* Transcript Output */}
          <div style={{
            background: 'var(--surface-elevated)',
            border: '1px solid var(--border)',
            borderRadius: '10px',
            padding: '18px',
            marginBottom: '18px',
          }}>
            <div style={{ fontSize: '12px', fontWeight: '600', color: 'var(--text-secondary)', marginBottom: '8px' }}>
              TRANSCRIPTION OUTPUT
            </div>
            <div style={{
              fontSize: '16px',
              lineHeight: '1.7',
              color: 'var(--text-primary)',
              fontWeight: '500',
              whiteSpace: 'pre-wrap',
            }}>
              {result.transcript || '(No speech detected)'}
            </div>
          </div>

          {/* Observable Metrics Only */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px' }}>
            <div style={{ background: 'var(--surface-elevated)', padding: '14px 16px', borderRadius: '10px' }}>
              <div style={{ fontSize: '11px', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Clock size={12} /> API Response Time
              </div>
              <div style={{ fontSize: '20px', fontWeight: '700', color: '#10b981', marginTop: '4px' }}>
                {((result.totalLatencyMs || result.clientLatencyMs) / 1000).toFixed(2)}s
              </div>
              <div style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '2px' }}>
                {result.totalLatencyMs || result.clientLatencyMs} ms end-to-end HTTP round-trip
              </div>
            </div>

            <div style={{ background: 'var(--surface-elevated)', padding: '14px 16px', borderRadius: '10px' }}>
              <div style={{ fontSize: '11px', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <HardDrive size={12} /> Audio Input
              </div>
              <div style={{ fontSize: '20px', fontWeight: '700', color: 'var(--text-primary)', marginTop: '4px' }}>
                {result.durationSec ? `${result.durationSec}s` : (displaySizeKb ? `${displaySizeKb} KB` : 'Uploaded')}
              </div>
              <div style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '2px' }}>
                {displaySizeKb ? `${displaySizeKb} KB • ` : ''}{result.fileName || selectedSample || 'Audio stream'}
              </div>
            </div>

            <div style={{ background: 'var(--surface-elevated)', padding: '14px 16px', borderRadius: '10px' }}>
              <div style={{ fontSize: '11px', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Server size={12} /> Active Engine
              </div>
              <div style={{ fontSize: '15px', fontWeight: '700', color: 'var(--text-primary)', marginTop: '6px' }}>
                {result.modelDisplayName || result.model_id || 'vasista22 Tamil Whisper'}
              </div>
              <div style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '4px' }}>
                Processed remotely by deployed ASR server{result.chunksProcessed > 1 ? ` (${result.chunksProcessed} chunks)` : ''}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
