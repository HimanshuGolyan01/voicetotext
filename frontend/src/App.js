import React, { useState, useRef, useEffect } from 'react';
import './App.css';

// =============================================
// CHANGE THIS IF BACKEND RUNS ON DIFFERENT PORT
// =============================================
const API_URL = 'http://localhost:5000';

// =============================================
// BROWSER-SIDE WAV ENCODER
// Converts WebM/Opus blob → real PCM WAV blob
// so the backend needs NO ffmpeg at all.
// =============================================
function encodeWAV(samples, sampleRate) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);          // chunk size
  view.setUint16(20, 1, true);           // PCM format
  view.setUint16(22, 1, true);           // mono
  view.setUint32(24, sampleRate, true);  // sample rate
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true);           // block align
  view.setUint16(34, 16, true);          // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return buffer;
}

async function convertBlobToWav(blob) {
  const arrayBuffer = await blob.arrayBuffer();
  const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
  // Mix down to mono at original sample rate
  const sampleRate = audioBuffer.sampleRate;
  const channelData = audioBuffer.getChannelData(0);
  const wavBuffer = encodeWAV(channelData, sampleRate);
  return new Blob([wavBuffer], { type: 'audio/wav' });
}

function App() {
  // ---- STATE VARIABLES ----
  const [tab, setTab] = useState('record');
  const [recording, setRecording] = useState(false);
  const [loading, setLoading] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [summary, setSummary] = useState('');
  const [keywords, setKeywords] = useState([]);
  const [quiz, setQuiz] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [selectedSession, setSelectedSession] = useState(null);
  const [quizAnswers, setQuizAnswers] = useState({});
  const [quizSubmitted, setQuizSubmitted] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [recordTime, setRecordTime] = useState(0);
  const [sessionTitle, setSessionTitle] = useState('');

  // ---- REFS ----
  const mediaRecorderRef = useRef(null);
  const chunksRef = useRef([]);
  const timerRef = useRef(null);

  // Load sessions when History tab is opened
  useEffect(() => {
    if (tab === 'history') {
      fetchSessions();
    }
  }, [tab]);

  // ---- FETCH ALL SESSIONS FROM BACKEND ----
  const fetchSessions = async () => {
    try {
      const res = await fetch(`${API_URL}/sessions`);
      const data = await res.json();
      setSessions(data);
    } catch (e) {
      console.error('Could not load sessions:', e);
    }
  };

  // ---- START MICROPHONE RECORDING ----
  const startRecording = async () => {
    setError('');
    setTranscript('');
    setSummary('');
    setKeywords([]);
    setQuiz([]);
    setSaved(false);
    setRecordTime(0);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mediaRecorder = new MediaRecorder(stream);
      mediaRecorderRef.current = mediaRecorder;
      chunksRef.current = [];

      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };

      mediaRecorder.onstop = sendAudio;
      mediaRecorder.start(100);
      setRecording(true);

      // Start timer
      timerRef.current = setInterval(() => {
        setRecordTime((t) => t + 1);
      }, 1000);
    } catch (e) {
      setError(
        'Microphone access denied! Please click the lock icon in your browser address bar and allow microphone access, then refresh.'
      );
    }
  };

  // ---- STOP RECORDING ----
  const stopRecording = () => {
    if (mediaRecorderRef.current && recording) {
      mediaRecorderRef.current.stop();
      mediaRecorderRef.current.stream.getTracks().forEach((t) => t.stop());
      setRecording(false);
      clearInterval(timerRef.current);
      setLoading(true);
    }
  };

  // ---- SEND AUDIO TO BACKEND ----
  // Converts WebM → real PCM WAV in the browser before sending,
  // so the backend needs NO ffmpeg or pydub installed.
  const sendAudio = async () => {
    try {
      const webmBlob = new Blob(chunksRef.current, { type: 'audio/webm' });

      // Convert to real WAV right here in the browser
      let wavBlob;
      try {
        wavBlob = await convertBlobToWav(webmBlob);
      } catch (convErr) {
        setError('Audio encoding failed in browser. Please try again.');
        setLoading(false);
        return;
      }

      const formData = new FormData();
      formData.append('audio', wavBlob, 'recording.wav');

      const res = await fetch(`${API_URL}/transcribe`, {
        method: 'POST',
        body: formData,
      });

      const data = await res.json();

      if (data.error) {
        setError(data.error);
        setLoading(false);
        return;
      }

      // Store results
      setTranscript(data.text);
      setSummary(data.summary);
      setKeywords(data.keywords);
      setQuiz(data.quiz);
      setSelectedSession(null);
      setTab('results');
    } catch (e) {
      setError(
        'Cannot connect to backend server! Make sure Python is running: open a terminal, go to backend folder, and run: python app.py'
      );
    } finally {
      setLoading(false);
    }
  };

  // ---- SAVE SESSION ----
  const saveSession = async () => {
    const title = sessionTitle.trim() || `Session - ${new Date().toLocaleString()}`;
    try {
      const res = await fetch(`${API_URL}/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, transcript, summary, keywords, quiz }),
      });
      const data = await res.json();
      if (data.id) setSaved(true);
    } catch (e) {
      setError('Could not save session. Make sure backend is running.');
    }
  };

  // ---- LOAD A SAVED SESSION ----
  const loadSession = async (id) => {
    try {
      const res = await fetch(`${API_URL}/sessions/${id}`);
      const data = await res.json();
      setSelectedSession(data);
      setQuizAnswers({});
      setQuizSubmitted(false);
      setTab('results');
    } catch (e) {
      setError('Could not load session.');
    }
  };

  // ---- DELETE SESSION ----
  const deleteSession = async (id, e) => {
    e.stopPropagation();
    if (!window.confirm('Delete this session permanently?')) return;
    await fetch(`${API_URL}/sessions/${id}`, { method: 'DELETE' });
    fetchSessions();
    if (selectedSession && selectedSession.id === id) setSelectedSession(null);
  };

  // ---- FORMAT TIMER ----
  const formatTime = (s) =>
    `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

  // ---- QUIZ SUBMIT ----
  const checkQuiz = () => setQuizSubmitted(true);

  // Use selected session data OR latest recording data
  const activeTranscript = selectedSession ? selectedSession.transcript : transcript;
  const activeSummary = selectedSession ? selectedSession.summary : summary;
  const activeKeywords = selectedSession ? selectedSession.keywords : keywords;
  const activeQuiz = selectedSession ? selectedSession.quiz : quiz;

  const quizScore = activeQuiz.filter(
    (q, i) => (quizAnswers[i] || '').toLowerCase().trim() === q.answer.toLowerCase().trim()
  ).length;

  // =============================================
  // RENDER
  // =============================================
  return (
    <div className="app">
      {/* HEADER */}
      <header className="header">
        <div className="logo">🎙️ VoiceLearn AI</div>
        <p className="subtitle">Voice-to-Text Learning App | B.Tech Major Project</p>
      </header>

      {/* NAVIGATION TABS */}
      <nav className="nav">
        {[
          { key: 'record', label: '🎙️ Record' },
          { key: 'results', label: '📝 Results' },
          { key: 'history', label: '📚 History' },
        ].map((t) => (
          <button
            key={t.key}
            className={`nav-btn ${tab === t.key ? 'active' : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </nav>

      {/* ======================== RECORD TAB ======================== */}
      {tab === 'record' && (
        <div className="tab-content">
          <h2>Record Your Lecture / Speech</h2>
          <p className="hint">
            Click the microphone button and start speaking. AI will automatically
            transcribe, summarize, extract keywords, and generate quiz questions.
          </p>

          {error && (
            <div className="error-box">
              ⚠️ {error}
            </div>
          )}

          <div className="recorder-center">
            <div className={`mic-ring ${recording ? 'pulse' : ''}`}>
              <button
                className={`mic-btn ${recording ? 'recording' : ''} ${loading ? 'loading' : ''}`}
                onClick={recording ? stopRecording : startRecording}
                disabled={loading}
                title={recording ? 'Click to Stop' : 'Click to Start'}
              >
                {loading ? '⏳' : recording ? '⏹' : '🎙️'}
              </button>
            </div>

            {recording && <div className="timer">{formatTime(recordTime)}</div>}

            <p className="mic-status">
              {loading
                ? '🔄 Analyzing your speech with AI... Please wait...'
                : recording
                ? '🔴 Recording in progress... Press ⏹ to Stop'
                : '▶️ Press the microphone to Start Recording'}
            </p>

            {loading && (
              <div className="loading-bar">
                <div className="loading-fill"></div>
              </div>
            )}
          </div>

          <div className="tips-box">
            <h4>💡 Tips for Best Results:</h4>
            <ul>
              <li>🔊 Speak clearly at normal speed</li>
              <li>🔇 Use a quiet room (no background noise)</li>
              <li>🎤 Stay close to your device microphone</li>
              <li>⏱️ Record at least 30–60 seconds for better analysis</li>
              <li>🌐 Make sure you have an internet connection</li>
            </ul>
          </div>

          <div className="how-works">
            <h4>🧠 How It Works (ML Pipeline):</h4>
            <div className="pipeline">
              <div className="step-pill">🎙️ Your Voice</div>
              <div className="arrow">→</div>
              <div className="step-pill">📡 Google Speech API</div>
              <div className="arrow">→</div>
              <div className="step-pill">📝 Text</div>
              <div className="arrow">→</div>
              <div className="step-pill">🧠 NLP + TF-IDF</div>
              <div className="arrow">→</div>
              <div className="step-pill">📊 Results</div>
            </div>
          </div>
        </div>
      )}

      {/* ======================== RESULTS TAB ======================== */}
      {tab === 'results' && (
        <div className="tab-content">
          {!activeTranscript ? (
            <div className="empty-state">
              <div className="empty-icon">📝</div>
              <h3>No Results Yet</h3>
              <p>Go to the Record tab and record your speech!</p>
              <button className="btn-primary" onClick={() => setTab('record')}>
                Start Recording
              </button>
            </div>
          ) : (
            <>
              <div className="results-header">
                <h2>📊 AI Analysis Results</h2>
                {selectedSession && (
                  <div className="session-badge">📁 {selectedSession.title}</div>
                )}
              </div>

              {/* Save Section */}
              {!selectedSession && (
                <div className="save-section">
                  <input
                    className="title-input"
                    placeholder="Enter session title (e.g., Physics Lecture Chapter 3)"
                    value={sessionTitle}
                    onChange={(e) => setSessionTitle(e.target.value)}
                    disabled={saved}
                  />
                  {!saved ? (
                    <button className="btn-save" onClick={saveSession}>
                      💾 Save Session
                    </button>
                  ) : (
                    <div className="saved-badge">✅ Saved Successfully!</div>
                  )}
                </div>
              )}

              {selectedSession && (
                <button
                  className="btn-secondary"
                  style={{ marginBottom: 16 }}
                  onClick={() => setSelectedSession(null)}
                >
                  ← Back to Latest Recording
                </button>
              )}

              {/* TRANSCRIPT */}
              <div className="result-card card-blue">
                <h3>📝 Full Transcript</h3>
                <p>{activeTranscript}</p>
                <div className="word-count">
                  📊 Word Count: {activeTranscript.split(' ').length} words
                </div>
              </div>

              {/* SUMMARY */}
              <div className="result-card card-purple">
                <h3>📄 AI-Generated Summary</h3>
                <p>{activeSummary}</p>
              </div>

              {/* KEYWORDS */}
              <div className="result-card card-green">
                <h3>🔑 Key Topics / Keywords</h3>
                <div className="keywords">
                  {activeKeywords.length > 0 ? (
                    activeKeywords.map((kw, i) => (
                      <span key={i} className="keyword-tag">
                        {kw}
                      </span>
                    ))
                  ) : (
                    <p style={{ color: '#64748b' }}>No keywords extracted.</p>
                  )}
                </div>
              </div>

              {/* QUIZ */}
              <div className="result-card card-orange">
                <h3>❓ Auto-Generated Quiz</h3>
                {activeQuiz.length === 0 ? (
                  <p style={{ color: '#64748b' }}>
                    Not enough text to generate quiz. Try recording more speech (at least 3-4
                    sentences).
                  </p>
                ) : (
                  <>
                    {activeQuiz.map((q, i) => (
                      <div key={i} className="quiz-item">
                        <p className="quiz-q">
                          <b>Q{i + 1}.</b> {q.question}
                        </p>
                        <input
                          className="quiz-input"
                          placeholder="Type your answer here..."
                          value={quizAnswers[i] || ''}
                          onChange={(e) =>
                            setQuizAnswers({ ...quizAnswers, [i]: e.target.value })
                          }
                          disabled={quizSubmitted}
                        />
                        {quizSubmitted && (
                          <div
                            className={`quiz-result ${
                              (quizAnswers[i] || '').toLowerCase().trim() ===
                              q.answer.toLowerCase().trim()
                                ? 'correct'
                                : 'wrong'
                            }`}
                          >
                            {(quizAnswers[i] || '').toLowerCase().trim() ===
                            q.answer.toLowerCase().trim()
                              ? `✅ Correct! Answer: "${q.answer}"`
                              : `❌ Wrong. Correct Answer: "${q.answer}"`}
                          </div>
                        )}
                      </div>
                    ))}

                    {!quizSubmitted ? (
                      <button className="btn-primary" onClick={checkQuiz}>
                        📤 Submit Answers
                      </button>
                    ) : (
                      <div className="score-box">
                        <span>
                          🏆 Your Score: {quizScore} / {activeQuiz.length} (
                          {Math.round((quizScore / activeQuiz.length) * 100)}%)
                        </span>
                        <button
                          className="btn-secondary"
                          onClick={() => {
                            setQuizAnswers({});
                            setQuizSubmitted(false);
                          }}
                        >
                          🔄 Retry Quiz
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* ======================== HISTORY TAB ======================== */}
      {tab === 'history' && (
        <div className="tab-content">
          <h2>📚 Saved Learning Sessions</h2>
          <p className="hint">Click on any session to view its transcript, summary, and retake the quiz.</p>

          {sessions.length === 0 ? (
            <div className="empty-state">
              <div className="empty-icon">📚</div>
              <h3>No Saved Sessions</h3>
              <p>Record a speech and save it to see it here.</p>
              <button className="btn-primary" onClick={() => setTab('record')}>
                Start Recording
              </button>
            </div>
          ) : (
            <div className="sessions-list">
              {sessions.map((s) => (
                <div key={s.id} className="session-card" onClick={() => loadSession(s.id)}>
                  <div className="session-info">
                    <h4>📁 {s.title}</h4>
                    <span>🕐 {s.created_at}</span>
                  </div>
                  <div className="session-actions">
                    <button
                      className="btn-view"
                      onClick={() => loadSession(s.id)}
                    >
                      View
                    </button>
                    <button
                      className="btn-delete"
                      onClick={(e) => deleteSession(s.id, e)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* FOOTER */}
      <footer className="footer">
        <p>🎙️ Voice-to-Text Learning App | B.Tech Major Project | AI & Machine Learning</p>
        <p style={{ marginTop: 4, color: '#1e3a5f' }}>
          Built with React.js + Flask + Google Speech API + TF-IDF + NLTK
        </p>
      </footer>
    </div>
  );
}

export default App;
