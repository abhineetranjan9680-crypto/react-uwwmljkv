import React, { useState, useRef, useEffect, useCallback } from "react";

/* ============================================================
   STORAGE — localStorage wrapper, synchronous and safe
   ============================================================ */
const store = {
  get(key, fallback = null) {
    try {
      const v = localStorage.getItem(key);
      if (v === null || v === undefined) return fallback;
      try { return JSON.parse(v); } catch { return v; }
    } catch { return fallback; }
  },
  set(key, val) {
    try {
      const v = typeof val === "string" ? val : JSON.stringify(val);
      localStorage.setItem(key, v);
      return true;
    } catch { return false; }
  },
  list(prefix) {
    try {
      const out = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(prefix)) out.push(k);
      }
      return out;
    } catch { return []; }
  },
  remove(key) { try { localStorage.removeItem(key); } catch {} },
};

/* ============================================================
   DATE HELPERS
   ============================================================ */
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
};
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000);
const lastNDates = (n) => {
  const out = [];
  for (let i = n-1; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    out.push(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`);
  }
  return out;
};
const fmtDay = (s) => new Date(s).toLocaleDateString("en-US", { weekday:"short", month:"short", day:"numeric" });
const fmtMin = (sec) => `${Math.floor(sec/60)}:${String(sec%60).padStart(2,"0")}`;

/* ============================================================
   ANTHROPIC API — direct browser call
   ============================================================ */
const DAILY_GOAL_SEC = 600;
const DEFAULT_MODEL = "claude-sonnet-4-5"; // change if needed

class ApiError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

async function callClaude(apiKey, systemPrompt, userMessage, maxTokens = 1000) {
  if (!apiKey) throw new ApiError("Missing API key", "no_key");
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({
      model: DEFAULT_MODEL,
      max_tokens: maxTokens,
      system: systemPrompt,
      messages: [{ role: "user", content: userMessage }],
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    if (res.status === 401) throw new ApiError("Invalid API key", "auth");
    if (res.status === 429) throw new ApiError("Rate limit reached, wait a moment", "rate");
    if (res.status === 404 || /model/i.test(msg)) throw new ApiError(`Model unavailable: ${msg}`, "model");
    throw new ApiError(msg, "api");
  }
  return data.content?.find(b => b.type === "text")?.text || "";
}

function parseJSON(raw) {
  const cleaned = raw.replace(/```json|```/g, "").trim();
  const match = cleaned.match(/\{[\s\S]*\}/);
  return JSON.parse(match ? match[0] : cleaned);
}

async function generateTopic(apiKey, mode, profile) {
  const ctx = `User profile: ${profile.role} in ${profile.field} with ${profile.experience} experience. Target: ${profile.goal}.`;
  const today = new Date().toLocaleDateString("en-US", { weekday:"long", month:"long", day:"numeric" });
  const prompts = {
    daily: `Generate ONE engaging speaking topic for today (${today}) for an English fluency learner. ${ctx} The topic should be career-relevant, thought-provoking, and require 2-3 minutes of speaking. Return ONLY JSON: {"title":"short headline","prompt":"the actual speaking prompt as a question or scenario, 1-2 sentences","why":"one short sentence on why this helps them","tips":["tip1","tip2","tip3"]}`,
    interview: `Generate ONE realistic job interview question for today. ${ctx} Mix behavioral, situational, and role-specific questions across days. Pick something that requires structured thinking. Return ONLY JSON: {"title":"question type label","prompt":"the actual interview question","why":"why interviewers ask this","tips":["framework hint","what to include","what to avoid"]}`,
    challenge: `Generate ONE CHALLENGING speaking exercise. ${ctx} Make it hard: rapid impromptu, devil's advocate debate, technical explanation under constraint, or persuasive pitch. The user should feel stretched. Return ONLY JSON: {"title":"challenge name","prompt":"the challenge prompt with clear constraint","why":"what skill this builds","tips":["how to approach","key technique","time guidance"]}`,
  };
  const raw = await callClaude(apiKey, "You are an expert English speaking coach. Always return valid JSON only.", prompts[mode], 600);
  return parseJSON(raw);
}

const ANALYZE_SYSTEM = `You are an elite English language coach. Analyze the spoken English and return ONLY valid JSON (no markdown):
{
  "scores": {"grammar":<0-100>,"vocabulary":<0-100>,"fluency":<0-100>,"articulation":<0-100>,"overall":<0-100>},
  "corrections": [{"original":"...","corrected":"...","explanation":"..."}],
  "vocabulary_suggestions": [{"used":"...","better":"...","why":"..."}],
  "strengths": ["..."],
  "feedback_speech": "Warm spoken feedback paragraph (3-5 sentences) tailored to what they said. Mention specific points. Written for natural TTS delivery."
}
Score strictly: 90+ near-native, 70-89 proficient, 50-69 intermediate, <50 needs work. Always provide at least 1-2 corrections and vocabulary upgrades unless speech was perfect.`;

async function analyzeSpeech(apiKey, text, topic, mode) {
  const ctx = topic ? `\nThey were responding to this ${mode} prompt: "${topic.prompt}"` : "";
  const raw = await callClaude(apiKey, ANALYZE_SYSTEM, `Analyze this spoken English:${ctx}\n\nTheir speech: "${text}"`, 1200);
  return parseJSON(raw);
}

async function generateReport(apiKey, sessions, profile, period) {
  if (sessions.length === 0) return null;
  const summary = sessions.map(s =>
    `${s.date} | ${s.mode} | ${Math.round(s.durationSec)}s | scores: G${s.scores.grammar} V${s.scores.vocabulary} F${s.scores.fluency} A${s.scores.articulation} O${s.scores.overall}`
  ).join("\n");
  const raw = await callClaude(apiKey,
    "You are an English coaching analyst. Return ONLY valid JSON.",
    `Profile: ${profile.role}, ${profile.field}. Goal: ${profile.goal}.
Period: ${period}. Sessions:
${summary}

Generate a coaching report. Return JSON: {"trend":"improving|stable|declining","trendNote":"1 sentence","topStrength":"the area scoring highest","topWeakness":"the area needing most work","keyInsight":"one specific actionable insight from the data","weekAheadFocus":"what to prioritize next","encouragement":"warm 1-sentence motivation"}`,
    700);
  return parseJSON(raw);
}

/* ============================================================
   STYLE TOKENS
   ============================================================ */
const COLORS = {
  bg: "#05090f", panel: "#0c1624", panel2: "#0f1c2e",
  border: "#1e293b", borderSoft: "#162033",
  gold: "#fbbf24", goldDim: "#d97706",
  text: "#e2e8f0", textDim: "#94a3b8", textMuted: "#475569", textGhost: "#1e293b",
};
const scoreColor = (s) => s >= 85 ? "#4ade80" : s >= 65 ? "#facc15" : s >= 45 ? "#fb923c" : "#f87171";
const scoreLabel = (s) => s >= 85 ? "Excellent" : s >= 65 ? "Proficient" : s >= 45 ? "Developing" : "Needs Work";

const lbl = { display:"block", fontSize:"12px", color:COLORS.gold, fontFamily:"'DM Mono',monospace", letterSpacing:".15em", textTransform:"uppercase", marginBottom:"4px" };
const inp = { width:"100%", marginTop:"12px", padding:"14px 16px", background:COLORS.panel2, border:`1px solid ${COLORS.border}`, borderRadius:"8px", color:COLORS.text, fontSize:"15px", fontFamily:"Georgia,serif", outline:"none", boxSizing:"border-box" };
const chip = (active) => ({
  padding:"10px 16px", borderRadius:"8px",
  background: active ? `${COLORS.gold}20` : COLORS.panel2,
  border: `1px solid ${active ? COLORS.gold : COLORS.border}`,
  color: active ? COLORS.gold : COLORS.textDim,
  fontFamily: "'DM Mono',monospace", fontSize:"12px", cursor:"pointer", letterSpacing:".05em",
});
const btnPrimary = { background:`linear-gradient(135deg,${COLORS.gold},${COLORS.goldDim})`, color:"#1a1206", border:"none", padding:"12px 24px", borderRadius:"8px", fontFamily:"'DM Mono',monospace", fontSize:"12px", fontWeight:600, letterSpacing:".15em", cursor:"pointer", boxShadow:"0 0 20px rgba(251,191,36,.25)" };
const btnGhost = { background:"transparent", color:COLORS.textDim, border:`1px solid ${COLORS.border}`, padding:"12px 20px", borderRadius:"8px", fontFamily:"'DM Mono',monospace", fontSize:"12px", letterSpacing:".15em", cursor:"pointer" };
const iconBtn = { width:"38px", height:"38px", borderRadius:"8px", background:COLORS.panel, border:`1px solid ${COLORS.border}`, color:COLORS.textDim, fontSize:"16px", cursor:"pointer" };

/* ============================================================
   SHARED COMPONENTS
   ============================================================ */
function CircleScore({ score, label, delay = 0, size = 88 }) {
  const [disp, setDisp] = useState(0);
  const color = scoreColor(score);
  const r = size * 0.4, circ = 2 * Math.PI * r;
  const dash = (disp / 100) * circ;
  useEffect(() => {
    let active = true;
    const t = setTimeout(() => {
      let n = 0;
      const step = () => { if (!active) return; n += 2; setDisp(Math.min(n, score)); if (n < score) requestAnimationFrame(step); };
      requestAnimationFrame(step);
    }, delay);
    return () => { active = false; clearTimeout(t); };
  }, [score, delay]);
  return (
    <div style={{ display:"flex", flexDirection:"column", alignItems:"center", gap:"6px" }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle cx={size/2} cy={size/2} r={r} fill="none" stroke={COLORS.border} strokeWidth="6"/>
        <circle cx={size/2} cy={size/2} r={r} fill="none" stroke={color} strokeWidth="6"
          strokeDasharray={`${dash} ${circ}`} strokeDashoffset={circ/4} strokeLinecap="round"/>
        <text x={size/2} y={size/2 + 5} textAnchor="middle" fill={color}
          style={{ fontSize:`${size*0.2}px`, fontFamily:"'DM Mono',monospace", fontWeight:700 }}>{disp}</text>
      </svg>
      <span style={{ fontSize:"10px", color:COLORS.textMuted, fontFamily:"'DM Mono',monospace", letterSpacing:".12em", textTransform:"uppercase" }}>{label}</span>
    </div>
  );
}

function WaveBar({ index, active }) {
  const hs = [18,34,54,38,62,28,48,42,22,58,32,52,38,28,48];
  return (
    <div style={{
      width:"3px", borderRadius:"3px",
      background: active ? `rgba(251,191,36,${0.35 + (index%5)*0.12})` : COLORS.borderSoft,
      height: active ? `${hs[index%hs.length]}px` : "6px",
      transition:"height .12s, background .25s",
      animation: active ? `wp ${0.45+(index%6)*0.08}s ease-in-out infinite alternate` : "none",
    }}/>
  );
}

function ProgressRing({ value, max, size = 60, color = COLORS.gold }) {
  const r = size * 0.4, circ = 2*Math.PI*r;
  const pct = Math.min(value/max, 1);
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      <circle cx={size/2} cy={size/2} r={r} fill="none" stroke={COLORS.border} strokeWidth="5"/>
      <circle cx={size/2} cy={size/2} r={r} fill="none" stroke={color} strokeWidth="5"
        strokeDasharray={`${pct*circ} ${circ}`} strokeDashoffset={circ/4} strokeLinecap="round"
        style={{ transition:"stroke-dasharray .5s ease" }}/>
    </svg>
  );
}

/* ============================================================
   API KEY SETUP
   ============================================================ */
function ApiKeySetup({ onSave, initial = "" }) {
  const [key, setKey] = useState(initial);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState("");

  const test = async () => {
    if (!key.trim().startsWith("sk-ant-")) {
      setError("API key should start with 'sk-ant-'"); return;
    }
    setTesting(true); setError("");
    try {
      await callClaude(key.trim(), "Reply with just: OK", "test", 10);
      onSave(key.trim());
    } catch (e) {
      if (e.code === "auth") setError("Invalid API key. Check it on console.anthropic.com");
      else if (e.code === "model") setError("Model not available on your account. Check console.anthropic.com");
      else setError(e.message || "Failed to verify key");
    } finally { setTesting(false); }
  };

  return (
    <div style={{ maxWidth:"520px", width:"100%", margin:"40px auto", padding:"0 20px" }}>
      <div style={{ textAlign:"center", marginBottom:"32px" }}>
        <div style={{ fontSize:"10px", letterSpacing:".3em", color:COLORS.gold, fontFamily:"'DM Mono',monospace", marginBottom:"10px" }}>◆ ONE-TIME SETUP ◆</div>
        <h1 style={{ fontFamily:"'Playfair Display',serif", fontSize:"30px", fontWeight:700, margin:0, color:COLORS.text }}>
          Connect your Anthropic API key
        </h1>
        <p style={{ color:COLORS.textDim, fontSize:"14px", marginTop:"12px", lineHeight:1.5 }}>
          Your key is stored only in this browser's localStorage.<br/>
          Never sent anywhere except directly to api.anthropic.com.
        </p>
      </div>

      <div style={{ background:COLORS.panel, border:`1px solid ${COLORS.border}`, borderRadius:"16px", padding:"28px" }}>
        <label style={lbl}>Anthropic API Key</label>
        <input
          type="password"
          value={key}
          onChange={e => { setKey(e.target.value); setError(""); }}
          placeholder="sk-ant-api03-..."
          style={{ ...inp, fontFamily:"'DM Mono',monospace", fontSize:"13px" }}
          autoFocus
        />
        {error && (
          <div style={{ marginTop:"12px", padding:"10px 14px", background:"#190a0a", border:"1px solid #7f1d1d", borderRadius:"8px", color:"#f87171", fontSize:"12px", fontFamily:"'DM Mono',monospace" }}>
            ⚠ {error}
          </div>
        )}

        <div style={{ marginTop:"20px", padding:"14px", background:COLORS.panel2, borderRadius:"8px", border:`1px solid ${COLORS.border}` }}>
          <div style={{ fontSize:"11px", color:COLORS.gold, fontFamily:"'DM Mono',monospace", letterSpacing:".15em", marginBottom:"8px" }}>HOW TO GET ONE</div>
          <ol style={{ margin:0, paddingLeft:"18px", color:COLORS.textDim, fontSize:"13px", lineHeight:1.7 }}>
            <li>Go to <span style={{ color:COLORS.gold }}>console.anthropic.com</span></li>
            <li>Sign in / sign up (free trial credit included)</li>
            <li>Settings → API Keys → Create Key</li>
            <li>Copy and paste it above</li>
          </ol>
          <div style={{ marginTop:"10px", fontSize:"11px", color:COLORS.textMuted }}>
            ~$0.01–0.05 per practice session at current Sonnet pricing.
          </div>
        </div>

        <button
          onClick={test}
          disabled={!key.trim() || testing}
          style={{ ...btnPrimary, width:"100%", marginTop:"20px", opacity: (!key.trim() || testing) ? 0.5 : 1 }}
        >
          {testing ? "VERIFYING..." : "◆ VERIFY & CONTINUE"}
        </button>
      </div>
    </div>
  );
}

/* ============================================================
   ONBOARDING
   ============================================================ */
function Onboarding({ onDone }) {
  const [step, setStep] = useState(0);
  const [data, setData] = useState({ name:"", field:"", role:"", experience:"", goal:"" });
  const fields = ["Software Engineering","Marketing","Sales","Finance","Consulting","Healthcare","Design","Product Management","Education","HR","Operations","Data Science","Other"];
  const exps = ["Student","0-2 years","3-5 years","6-10 years","10+ years"];
  const goals = ["Job interview prep","Daily work fluency","Client communication","Presentations & pitching","General confidence"];
  const next = () => step < 4 ? setStep(step+1) : finish();
  const finish = () => {
    const profile = { ...data, setupComplete:true, createdAt:todayStr() };
    store.set("profile", profile); onDone(profile);
  };
  const canNext = [data.name, data.field, data.role, data.experience, data.goal][step];

  return (
    <div style={{ maxWidth:"520px", width:"100%", margin:"40px auto", padding:"0 20px" }}>
      <div style={{ textAlign:"center", marginBottom:"32px" }}>
        <div style={{ fontSize:"10px", letterSpacing:".3em", color:COLORS.gold, fontFamily:"'DM Mono',monospace", marginBottom:"10px" }}>◆ INITIAL SETUP · STEP {step+1} OF 5 ◆</div>
        <h1 style={{ fontFamily:"'Playfair Display',serif", fontSize:"30px", fontWeight:700, margin:0, color:COLORS.text }}>Let's personalize your coach</h1>
      </div>
      <div style={{ height:"4px", background:COLORS.border, borderRadius:"2px", marginBottom:"32px", overflow:"hidden" }}>
        <div style={{ width:`${(step+1)*20}%`, height:"100%", background:`linear-gradient(90deg,${COLORS.goldDim},${COLORS.gold})`, transition:"width .4s" }}/>
      </div>
      <div style={{ background:COLORS.panel, border:`1px solid ${COLORS.border}`, borderRadius:"16px", padding:"28px" }}>
        {step === 0 && (<>
          <label style={lbl}>What should I call you?</label>
          <input value={data.name} onChange={e=>setData({...data,name:e.target.value})} placeholder="Your first name" style={inp} autoFocus/>
        </>)}
        {step === 1 && (<>
          <label style={lbl}>What's your field?</label>
          <div style={{ display:"flex", flexWrap:"wrap", gap:"8px", marginTop:"12px" }}>
            {fields.map(f => <button key={f} onClick={()=>setData({...data,field:f})} style={chip(data.field===f)}>{f}</button>)}
          </div>
        </>)}
        {step === 2 && (<>
          <label style={lbl}>What's your role / job title?</label>
          <input value={data.role} onChange={e=>setData({...data,role:e.target.value})} placeholder="e.g. Senior Engineer, Brand Manager" style={inp} autoFocus/>
        </>)}
        {step === 3 && (<>
          <label style={lbl}>How much experience?</label>
          <div style={{ display:"flex", flexWrap:"wrap", gap:"8px", marginTop:"12px" }}>
            {exps.map(e => <button key={e} onClick={()=>setData({...data,experience:e})} style={chip(data.experience===e)}>{e}</button>)}
          </div>
        </>)}
        {step === 4 && (<>
          <label style={lbl}>Primary goal?</label>
          <div style={{ display:"flex", flexDirection:"column", gap:"8px", marginTop:"12px" }}>
            {goals.map(g => <button key={g} onClick={()=>setData({...data,goal:g})} style={{ ...chip(data.goal===g), padding:"14px 16px", textAlign:"left", justifyContent:"flex-start" }}>{g}</button>)}
          </div>
        </>)}
        <div style={{ display:"flex", justifyContent:"space-between", marginTop:"28px", gap:"12px" }}>
          <button onClick={()=>setStep(Math.max(0,step-1))} disabled={step===0} style={{ ...btnGhost, opacity: step===0 ? 0.3 : 1 }}>← Back</button>
          <button onClick={next} disabled={!canNext} style={{ ...btnPrimary, opacity: canNext ? 1 : 0.4 }}>{step === 4 ? "Begin Practice ◆" : "Continue →"}</button>
        </div>
      </div>
    </div>
  );
}

/* ============================================================
   SETTINGS MODAL
   ============================================================ */
function Settings({ onClose, onChangeKey, onResetProfile, onClearAll }) {
  return (
    <div onClick={onClose} style={{
      position:"fixed", inset:0, background:"rgba(0,0,0,.7)", zIndex:50,
      display:"flex", alignItems:"center", justifyContent:"center", padding:"20px",
    }}>
      <div onClick={e=>e.stopPropagation()} style={{
        background:COLORS.panel, border:`1px solid ${COLORS.border}`, borderRadius:"16px",
        padding:"24px", maxWidth:"400px", width:"100%",
      }}>
        <div style={{ fontSize:"10px", color:COLORS.gold, fontFamily:"'DM Mono',monospace", letterSpacing:".25em", marginBottom:"16px" }}>⚙ SETTINGS</div>
        <div style={{ display:"flex", flexDirection:"column", gap:"10px" }}>
          <button onClick={onChangeKey} style={{ ...btnGhost, width:"100%", textAlign:"left", padding:"14px 16px" }}>🔑  Change API key</button>
          <button onClick={onResetProfile} style={{ ...btnGhost, width:"100%", textAlign:"left", padding:"14px 16px" }}>👤  Edit profile</button>
          <button onClick={onClearAll} style={{ ...btnGhost, width:"100%", textAlign:"left", padding:"14px 16px", color:"#f87171", borderColor:"#7f1d1d" }}>🗑  Clear all data</button>
          <button onClick={onClose} style={{ ...btnPrimary, marginTop:"8px" }}>CLOSE</button>
        </div>
      </div>
    </div>
  );
}

/* ============================================================
   HOME
   ============================================================ */
function Home({ profile, streak, todaySec, todayTopics, loadingTopics, topicError, onPick, onReports, onSettings, onRetryTopics }) {
  const goalPct = Math.min(todaySec/DAILY_GOAL_SEC, 1);
  const goalMet = todaySec >= DAILY_GOAL_SEC;
  const remaining = Math.max(0, DAILY_GOAL_SEC - todaySec);
  const modes = [
    { key:"daily", icon:"📰", title:"Daily Topic", desc:"Career-aligned conversation", color:"#fbbf24" },
    { key:"interview", icon:"💼", title:"Interview Prep", desc:"Real interview question", color:"#60a5fa" },
    { key:"challenge", icon:"⚡", title:"Challenge Mode", desc:"Push your limits", color:"#f87171" },
  ];

  return (
    <div style={{ maxWidth:"760px", width:"100%", margin:"0 auto", padding:"0 16px" }}>
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", marginBottom:"24px", flexWrap:"wrap", gap:"12px" }}>
        <div>
          <div style={{ fontSize:"10px", color:COLORS.gold, fontFamily:"'DM Mono',monospace", letterSpacing:".25em", marginBottom:"4px" }}>
            {new Date().toLocaleDateString("en-US",{weekday:"long",month:"long",day:"numeric"}).toUpperCase()}
          </div>
          <h1 style={{ fontFamily:"'Playfair Display',serif", fontSize:"32px", fontWeight:700, margin:0, color:COLORS.text }}>Hello, {profile.name}</h1>
        </div>
        <div style={{ display:"flex", gap:"8px" }}>
          <button onClick={onReports} style={iconBtn} title="Reports">📊</button>
          <button onClick={onSettings} style={iconBtn} title="Settings">⚙</button>
        </div>
      </div>

      <div style={{
        background: goalMet ? `linear-gradient(135deg,#0a1f0d,#0d1f15)` : `linear-gradient(135deg,${COLORS.panel},${COLORS.panel2})`,
        border:`1px solid ${goalMet ? "#14532d" : COLORS.border}`,
        borderRadius:"16px", padding:"24px", marginBottom:"20px",
        display:"flex", alignItems:"center", gap:"20px", flexWrap:"wrap",
      }}>
        <div style={{ position:"relative" }}>
          <ProgressRing value={todaySec} max={DAILY_GOAL_SEC} size={86} color={goalMet ? "#4ade80" : COLORS.gold}/>
          <div style={{ position:"absolute", inset:0, display:"flex", alignItems:"center", justifyContent:"center", flexDirection:"column" }}>
            <div style={{ fontSize:"16px", fontWeight:700, color:goalMet ? "#4ade80" : COLORS.gold, fontFamily:"'DM Mono',monospace" }}>{Math.floor(todaySec/60)}m</div>
            <div style={{ fontSize:"8px", color:COLORS.textMuted, letterSpacing:".1em" }}>/ 10m</div>
          </div>
        </div>
        <div style={{ flex:1, minWidth:"200px" }}>
          <div style={{ fontSize:"10px", color:goalMet ? "#4ade80" : COLORS.gold, fontFamily:"'DM Mono',monospace", letterSpacing:".2em", marginBottom:"4px" }}>
            {goalMet ? "✓ DAILY GOAL COMPLETE" : "DAILY PRACTICE"}
          </div>
          <div style={{ fontSize:"18px", color:COLORS.text, fontWeight:600, fontFamily:"'Playfair Display',serif" }}>
            {goalMet ? "Brilliant work today" : `${Math.ceil(remaining/60)} more minutes to go`}
          </div>
          <div style={{ fontSize:"12px", color:COLORS.textMuted, marginTop:"4px", fontFamily:"'DM Mono',monospace" }}>10 minutes daily · No exceptions</div>
        </div>
        <div style={{ display:"flex", gap:"16px" }}>
          <div style={{ textAlign:"center" }}>
            <div style={{ fontSize:"24px", fontWeight:700, color:COLORS.gold, fontFamily:"'DM Mono',monospace" }}>{streak.current}</div>
            <div style={{ fontSize:"9px", color:COLORS.textMuted, letterSpacing:".15em" }}>STREAK 🔥</div>
          </div>
          <div style={{ textAlign:"center" }}>
            <div style={{ fontSize:"24px", fontWeight:700, color:COLORS.text, fontFamily:"'DM Mono',monospace" }}>{streak.longest}</div>
            <div style={{ fontSize:"9px", color:COLORS.textMuted, letterSpacing:".15em" }}>BEST</div>
          </div>
        </div>
      </div>

      <div style={{ fontSize:"10px", color:COLORS.gold, fontFamily:"'DM Mono',monospace", letterSpacing:".25em", marginBottom:"12px" }}>◆ TODAY'S PRACTICE</div>

      {topicError && (
        <div style={{ background:"#190a0a", border:"1px solid #7f1d1d", borderRadius:"10px", padding:"12px 16px", marginBottom:"12px", color:"#f87171", fontSize:"13px" }}>
          ⚠ {topicError} <button onClick={onRetryTopics} style={{ marginLeft:"10px", background:"transparent", border:"1px solid #7f1d1d", color:"#f87171", padding:"4px 10px", borderRadius:"6px", cursor:"pointer", fontSize:"11px", fontFamily:"'DM Mono',monospace" }}>RETRY</button>
        </div>
      )}

      <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))", gap:"12px", marginBottom:"24px" }}>
        {modes.map(m => {
          const t = todayTopics[m.key];
          return (
            <button key={m.key} onClick={()=>onPick(m.key)} disabled={!t}
              style={{
                background:COLORS.panel, border:`1px solid ${COLORS.border}`, borderLeft:`3px solid ${m.color}`,
                borderRadius:"12px", padding:"18px", textAlign:"left", cursor: t ? "pointer" : "wait",
                color:COLORS.text, fontFamily:"inherit", transition:"all .2s", opacity: t ? 1 : 0.6,
              }}
              onMouseEnter={e=>{ if(t){ e.currentTarget.style.background=COLORS.panel2; e.currentTarget.style.transform="translateY(-2px)"; }}}
              onMouseLeave={e=>{ e.currentTarget.style.background=COLORS.panel; e.currentTarget.style.transform="translateY(0)"; }}
            >
              <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:"8px" }}>
                <div style={{ fontSize:"24px" }}>{m.icon}</div>
                <span style={{ fontSize:"9px", color:m.color, fontFamily:"'DM Mono',monospace", letterSpacing:".15em" }}>{t ? "OPEN →" : "..."}</span>
              </div>
              <div style={{ fontSize:"13px", color:m.color, fontFamily:"'DM Mono',monospace", letterSpacing:".1em", marginBottom:"4px" }}>{m.title.toUpperCase()}</div>
              <div style={{ fontSize:"11px", color:COLORS.textMuted, marginBottom:"10px" }}>{m.desc}</div>
              <div style={{ fontSize:"13px", color:COLORS.text, lineHeight:1.4, minHeight:"38px" }}>
                {loadingTopics ? <span style={{ color:COLORS.textGhost, fontStyle:"italic" }}>Loading topic...</span> :
                  t ? `"${t.title}"` : <span style={{ color:COLORS.textMuted, fontStyle:"italic" }}>Tap retry above</span>}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ============================================================
   PRACTICE
   ============================================================ */
function Practice({ apiKey, mode, topic, onComplete, onBack, speak }) {
  const [phase, setPhase] = useState("reading");
  const [transcript, setTranscript] = useState("");
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [wave, setWave] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const recRef = useRef(null);
  const startTimeRef = useRef(null);
  const intervalRef = useRef(null);

  const modeMeta = {
    daily: { color:"#fbbf24", label:"DAILY TOPIC", icon:"📰" },
    interview: { color:"#60a5fa", label:"INTERVIEW PREP", icon:"💼" },
    challenge: { color:"#f87171", label:"CHALLENGE", icon:"⚡" },
  }[mode];

  useEffect(() => {
    if (topic && phase === "reading") {
      const t = setTimeout(() => speak(`Today's ${mode} topic. ${topic.title}. ${topic.prompt}. Tap the microphone when you're ready.`), 500);
      return () => clearTimeout(t);
    }
  }, [topic, phase, mode, speak]);

  const start = useCallback(() => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { setError("Speech recognition needs Chrome or Edge"); return; }
    if (window.speechSynthesis.speaking) window.speechSynthesis.cancel();
    const rec = new SR();
    rec.lang = "en-US"; rec.continuous = true; rec.interimResults = true;
    let final = "";
    rec.onstart = () => {
      setPhase("listening"); setWave(true); setTranscript(""); setResult(null); setError("");
      startTimeRef.current = Date.now(); setElapsed(0);
      intervalRef.current = setInterval(() => setElapsed(Math.floor((Date.now() - startTimeRef.current)/1000)), 250);
    };
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) final += e.results[i][0].transcript + " ";
        else interim = e.results[i][0].transcript;
      }
      setTranscript((final + interim).trim());
    };
    rec.onerror = (e) => {
      if (e.error !== "aborted" && e.error !== "no-speech") setError("Mic: " + e.error);
      setPhase("reading"); setWave(false);
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
    rec.onend = () => { setWave(false); if (intervalRef.current) clearInterval(intervalRef.current); };
    recRef.current = rec;
    try { rec.start(); } catch (e) { setError("Mic start failed: " + e.message); }
  }, []);

  const stopAndAnalyze = useCallback(async () => {
    if (recRef.current) try { recRef.current.stop(); } catch {}
    if (intervalRef.current) clearInterval(intervalRef.current);
    setWave(false);
    const finalElapsed = Math.floor((Date.now() - startTimeRef.current)/1000);
    setElapsed(finalElapsed);
    const text = transcript.trim();
    if (!text || text.length < 5) { setPhase("reading"); speak("I didn't catch enough. Please try again."); return; }
    setPhase("processing");
    speak("Analyzing your speech, one moment please.");
    try {
      const r = await analyzeSpeech(apiKey, text, topic, mode);
      setResult(r);
      setPhase("feedback");
      onComplete({
        date: todayStr(), mode, topic: topic?.title || "",
        transcript: text, durationSec: finalElapsed, scores: r.scores, timestamp: Date.now(),
      });
      setTimeout(() => {
        speak(r.feedback_speech, () => {
          if (r.corrections?.length) {
            const c = r.corrections.slice(0,2).map(x => `Instead of "${x.original}", say "${x.corrected}". ${x.explanation}`).join(". ");
            setTimeout(() => speak("Specific corrections. " + c), 350);
          }
        });
      }, 350);
    } catch(err) {
      setError(err.message || "Analysis failed");
      setPhase("reading");
      speak("Something went wrong. Please try again.");
    }
  }, [transcript, topic, mode, speak, onComplete, apiKey]);

  useEffect(() => () => {
    if (intervalRef.current) clearInterval(intervalRef.current);
    if (recRef.current) try { recRef.current.abort(); } catch {}
    if (window.speechSynthesis.speaking) window.speechSynthesis.cancel();
  }, []);

  return (
    <div style={{ maxWidth:"760px", width:"100%", margin:"0 auto", padding:"0 16px" }}>
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:"20px" }}>
        <button onClick={onBack} style={{ ...btnGhost, padding:"8px 14px" }}>← Home</button>
        <div style={{ fontSize:"10px", color:modeMeta.color, fontFamily:"'DM Mono',monospace", letterSpacing:".25em" }}>{modeMeta.icon} {modeMeta.label}</div>
        <div style={{ width:"60px" }}/>
      </div>

      {topic && (
        <div style={{ background:COLORS.panel, border:`1px solid ${COLORS.border}`, borderLeft:`3px solid ${modeMeta.color}`, borderRadius:"14px", padding:"20px 24px", marginBottom:"20px" }}>
          <div style={{ fontSize:"10px", color:modeMeta.color, fontFamily:"'DM Mono',monospace", letterSpacing:".2em", marginBottom:"8px" }}>{topic.title}</div>
          <p style={{ margin:"0 0 12px", color:COLORS.text, fontSize:"17px", lineHeight:1.5, fontFamily:"'Playfair Display',serif" }}>"{topic.prompt}"</p>
          {topic.why && <div style={{ fontSize:"12px", color:COLORS.textDim, fontStyle:"italic", marginBottom:"10px" }}>{topic.why}</div>}
          {topic.tips?.length > 0 && (
            <div style={{ display:"flex", flexWrap:"wrap", gap:"6px", marginTop:"10px" }}>
              {topic.tips.map((tip, i) => <span key={i} style={{ fontSize:"11px", padding:"4px 10px", background:COLORS.panel2, color:COLORS.textDim, borderRadius:"12px", border:`1px solid ${COLORS.border}` }}>💡 {tip}</span>)}
            </div>
          )}
        </div>
      )}

      <div style={{ display:"flex", flexDirection:"column", alignItems:"center", padding:"20px 0" }}>
        <div style={{ position:"relative", marginBottom:"20px" }}>
          {phase === "listening" && [0,1].map(i => (
            <div key={i} style={{ position:"absolute", inset:0, borderRadius:"50%", border:`2px solid ${modeMeta.color}`, animation:`ring 1.6s ease-out ${i*0.55}s infinite` }}/>
          ))}
          <button
            onClick={phase === "reading" || phase === "feedback" ? start : phase === "listening" ? stopAndAnalyze : undefined}
            disabled={phase === "processing"}
            style={{
              width:"108px", height:"108px", borderRadius:"50%", border:"none",
              cursor: phase === "processing" ? "not-allowed" : "pointer",
              display:"flex", alignItems:"center", justifyContent:"center", fontSize:"36px",
              background: phase === "listening" ? "radial-gradient(circle,#b45309,#92400e)"
                : phase === "processing" ? `radial-gradient(circle,${COLORS.panel2},${COLORS.bg})`
                : `radial-gradient(circle,${modeMeta.color},${COLORS.goldDim})`,
              boxShadow: phase === "listening" ? "0 0 50px rgba(239,68,68,.45),inset 0 0 16px rgba(0,0,0,.3)"
                : `0 0 35px ${modeMeta.color}55,inset 0 0 16px rgba(0,0,0,.2)`,
              transition:"all .28s",
            }}
          >
            {phase === "processing" ? <div style={{ width:"36px", height:"36px", borderRadius:"50%", border:`3px solid ${COLORS.border}`, borderTopColor:modeMeta.color, animation:"spin .75s linear infinite" }}/>
              : phase === "listening" ? "⏹" : "🎙"}
          </button>
        </div>

        <div style={{ fontFamily:"'DM Mono',monospace", fontSize:"12px", letterSpacing:".18em",
          color: phase === "listening" ? "#f87171" : phase === "processing" ? modeMeta.color : COLORS.textMuted, marginBottom:"14px" }}>
          {phase === "reading" && "TAP TO BEGIN SPEAKING"}
          {phase === "listening" && `● RECORDING · ${fmtMin(elapsed)} · TAP TO STOP`}
          {phase === "processing" && "⟳  ANALYZING..."}
          {phase === "feedback" && "✓  FEEDBACK READY"}
        </div>

        <div style={{ display:"flex", alignItems:"center", gap:"4px", height:"60px" }}>
          {Array.from({length:30}).map((_,i)=><WaveBar key={i} index={i} active={wave}/>)}
        </div>
      </div>

      {transcript && (
        <div style={{ background:COLORS.panel, border:`1px solid ${COLORS.border}`, borderRadius:"12px", padding:"14px 18px", marginBottom:"16px" }}>
          <div style={{ fontSize:"9px", color:modeMeta.color, fontFamily:"'DM Mono',monospace", letterSpacing:".2em", marginBottom:"6px" }}>YOUR SPEECH</div>
          <p style={{ margin:0, color:COLORS.textDim, lineHeight:1.7, fontSize:"14px" }}>"{transcript}"</p>
        </div>
      )}

      {error && (
        <div style={{ color:"#f87171", fontFamily:"'DM Mono',monospace", fontSize:"12px", padding:"9px 16px", background:"#190a0a", borderRadius:"8px", border:"1px solid #7f1d1d", marginBottom:"14px" }}>⚠ {error}</div>
      )}

      {result && phase === "feedback" && (
        <div style={{ animation:"fadeUp .5s ease" }}>
          <div style={{ display:"flex", justifyContent:"center", flexWrap:"wrap", gap:"14px", background:COLORS.panel, borderRadius:"16px", padding:"20px", border:`1px solid ${COLORS.border}`, marginBottom:"16px" }}>
            <CircleScore score={result.scores.overall} label="Overall" delay={0}/>
            <CircleScore score={result.scores.grammar} label="Grammar" delay={100}/>
            <CircleScore score={result.scores.vocabulary} label="Vocab" delay={200}/>
            <CircleScore score={result.scores.fluency} label="Fluency" delay={300}/>
            <CircleScore score={result.scores.articulation} label="Articulation" delay={400}/>
          </div>
          <div style={{ textAlign:"center", marginBottom:"18px" }}>
            <span style={{ background:scoreColor(result.scores.overall)+"18", color:scoreColor(result.scores.overall), border:`1px solid ${scoreColor(result.scores.overall)}35`, padding:"5px 20px", borderRadius:"20px", fontFamily:"'DM Mono',monospace", fontSize:"12px", letterSpacing:".1em" }}>
              {scoreLabel(result.scores.overall)} · {result.scores.overall}/100 · {fmtMin(elapsed)} spoken
            </span>
          </div>
          {result.strengths?.length > 0 && (
            <div style={{ background:"#091a0d", border:"1px solid #14532d", borderRadius:"12px", padding:"14px 18px", marginBottom:"12px" }}>
              <div style={{ fontSize:"9px", color:"#4ade80", fontFamily:"'DM Mono',monospace", letterSpacing:".2em", marginBottom:"8px" }}>✓ STRENGTHS</div>
              {result.strengths.map((s,i)=>(<div key={i} style={{ color:"#86efac", fontSize:"13px", marginBottom:"3px" }}>· {s}</div>))}
            </div>
          )}
          {result.corrections?.length > 0 && (
            <div style={{ background:"#180d04", border:"1px solid #7c2d12", borderRadius:"12px", padding:"14px 18px", marginBottom:"12px" }}>
              <div style={{ fontSize:"9px", color:"#fb923c", fontFamily:"'DM Mono',monospace", letterSpacing:".2em", marginBottom:"10px" }}>✎ GRAMMAR CORRECTIONS</div>
              {result.corrections.map((c,i)=>(
                <div key={i} style={{ marginBottom:"10px" }}>
                  <div style={{ display:"flex", gap:"10px", alignItems:"center", flexWrap:"wrap" }}>
                    <span style={{ color:"#f87171", textDecoration:"line-through", fontSize:"13px" }}>{c.original}</span>
                    <span style={{ color:COLORS.textMuted }}>→</span>
                    <span style={{ color:"#4ade80", fontSize:"13px", fontWeight:600 }}>{c.corrected}</span>
                  </div>
                  <div style={{ color:COLORS.textMuted, fontSize:"11px", marginTop:"3px", fontFamily:"'DM Mono',monospace" }}>{c.explanation}</div>
                </div>
              ))}
            </div>
          )}
          {result.vocabulary_suggestions?.length > 0 && (
            <div style={{ background:"#0d0d1c", border:"1px solid #312e81", borderRadius:"12px", padding:"14px 18px", marginBottom:"18px" }}>
              <div style={{ fontSize:"9px", color:"#818cf8", fontFamily:"'DM Mono',monospace", letterSpacing:".2em", marginBottom:"10px" }}>◈ VOCABULARY UPGRADES</div>
              {result.vocabulary_suggestions.map((v,i)=>(
                <div key={i} style={{ marginBottom:"8px" }}>
                  <div style={{ display:"flex", gap:"10px", alignItems:"center", flexWrap:"wrap" }}>
                    <span style={{ color:COLORS.textMuted, fontSize:"13px" }}>{v.used}</span>
                    <span style={{ color:"#1e1b4b" }}>→</span>
                    <span style={{ color:"#a78bfa", fontSize:"13px", fontWeight:600 }}>{v.better}</span>
                  </div>
                  <div style={{ color:"#3730a3", fontSize:"11px", marginTop:"2px", fontFamily:"'DM Mono',monospace" }}>{v.why}</div>
                </div>
              ))}
            </div>
          )}
          <div style={{ display:"flex", justifyContent:"center", gap:"12px", flexWrap:"wrap" }}>
            <button onClick={() => { setResult(null); setTranscript(""); setPhase("reading"); }} style={btnPrimary}>◆ PRACTICE AGAIN</button>
            <button onClick={onBack} style={btnGhost}>← BACK TO HOME</button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ============================================================
   REPORTS
   ============================================================ */
function Reports({ apiKey, sessions, profile, onBack }) {
  const [period, setPeriod] = useState("week");
  const [insight, setInsight] = useState(null);
  const [loadingInsight, setLoadingInsight] = useState(false);

  const days = period === "week" ? 7 : 30;
  const dates = lastNDates(days);
  const periodSessions = sessions.filter(s => dates.includes(s.date));
  const dailyAgg = dates.map(d => {
    const ds = sessions.filter(s => s.date === d);
    const totalSec = ds.reduce((a,b)=>a+b.durationSec, 0);
    const avgScore = ds.length ? Math.round(ds.reduce((a,b)=>a+b.scores.overall,0)/ds.length) : 0;
    return { date:d, sec:totalSec, avg:avgScore, count:ds.length };
  });
  const totalMin = Math.round(periodSessions.reduce((a,b)=>a+b.durationSec, 0)/60);
  const avgGrammar = periodSessions.length ? Math.round(periodSessions.reduce((a,b)=>a+b.scores.grammar,0)/periodSessions.length) : 0;
  const avgVocab = periodSessions.length ? Math.round(periodSessions.reduce((a,b)=>a+b.scores.vocabulary,0)/periodSessions.length) : 0;
  const avgFluency = periodSessions.length ? Math.round(periodSessions.reduce((a,b)=>a+b.scores.fluency,0)/periodSessions.length) : 0;
  const avgArticulation = periodSessions.length ? Math.round(periodSessions.reduce((a,b)=>a+b.scores.articulation,0)/periodSessions.length) : 0;
  const avgOverall = periodSessions.length ? Math.round(periodSessions.reduce((a,b)=>a+b.scores.overall,0)/periodSessions.length) : 0;
  const daysActive = dailyAgg.filter(d => d.sec > 0).length;
  const goalDays = dailyAgg.filter(d => d.sec >= DAILY_GOAL_SEC).length;

  useEffect(() => {
    setInsight(null);
    if (periodSessions.length < 2) return;
    setLoadingInsight(true);
    generateReport(apiKey, periodSessions, profile, period === "week" ? "Last 7 days" : "Last 30 days")
      .then(setInsight).catch(() => {}).finally(() => setLoadingInsight(false));
  }, [period, sessions.length]);

  const maxSec = Math.max(...dailyAgg.map(d=>d.sec), DAILY_GOAL_SEC);

  return (
    <div style={{ maxWidth:"760px", width:"100%", margin:"0 auto", padding:"0 16px" }}>
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:"20px" }}>
        <button onClick={onBack} style={{ ...btnGhost, padding:"8px 14px" }}>← Home</button>
        <div style={{ fontSize:"10px", color:COLORS.gold, fontFamily:"'DM Mono',monospace", letterSpacing:".25em" }}>📊 PROGRESS REPORT</div>
        <div style={{ width:"60px" }}/>
      </div>

      <div style={{ display:"flex", gap:"8px", marginBottom:"20px", justifyContent:"center" }}>
        {["week","month"].map(p => (
          <button key={p} onClick={()=>setPeriod(p)} style={{
            padding:"8px 20px", borderRadius:"8px",
            background: period === p ? `${COLORS.gold}20` : COLORS.panel,
            border: `1px solid ${period === p ? COLORS.gold : COLORS.border}`,
            color: period === p ? COLORS.gold : COLORS.textDim,
            fontFamily:"'DM Mono',monospace", fontSize:"11px", letterSpacing:".15em", cursor:"pointer", textTransform:"uppercase",
          }}>{p === "week" ? "Last 7 Days" : "Last 30 Days"}</button>
        ))}
      </div>

      <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fit,minmax(140px,1fr))", gap:"10px", marginBottom:"20px" }}>
        {[
          { label:"TOTAL MINUTES", val:totalMin, color:COLORS.gold },
          { label:"DAYS ACTIVE", val:`${daysActive}/${days}`, color:"#60a5fa" },
          { label:"GOAL DAYS", val:`${goalDays}/${days}`, color:"#4ade80" },
          { label:"AVG SCORE", val:avgOverall||"–", color:scoreColor(avgOverall) },
        ].map((s,i)=>(
          <div key={i} style={{ background:COLORS.panel, border:`1px solid ${COLORS.border}`, borderRadius:"10px", padding:"14px" }}>
            <div style={{ fontSize:"22px", fontWeight:700, color:s.color, fontFamily:"'DM Mono',monospace" }}>{s.val}</div>
            <div style={{ fontSize:"9px", color:COLORS.textMuted, letterSpacing:".15em", marginTop:"2px" }}>{s.label}</div>
          </div>
        ))}
      </div>

      <div style={{ background:COLORS.panel, border:`1px solid ${COLORS.border}`, borderRadius:"14px", padding:"20px", marginBottom:"20px" }}>
        <div style={{ fontSize:"10px", color:COLORS.gold, fontFamily:"'DM Mono',monospace", letterSpacing:".2em", marginBottom:"16px" }}>📈 DAILY PRACTICE MINUTES</div>
        <div style={{ display:"flex", alignItems:"flex-end", gap:"4px", height:"140px", marginBottom:"8px" }}>
          {dailyAgg.map((d,i) => {
            const h = maxSec > 0 ? (d.sec/maxSec)*100 : 0;
            const met = d.sec >= DAILY_GOAL_SEC;
            return (
              <div key={i} style={{ flex:1, display:"flex", flexDirection:"column", alignItems:"center", gap:"4px" }}>
                <div title={`${fmtDay(d.date)}: ${Math.round(d.sec/60)}m`} style={{
                  width:"100%", height:`${h}%`, minHeight: d.sec > 0 ? "3px" : "0",
                  background: met ? `linear-gradient(to top,#15803d,#4ade80)` : `linear-gradient(to top,${COLORS.goldDim},${COLORS.gold})`,
                  borderRadius:"4px 4px 0 0", transition:"height .5s",
                }}/>
              </div>
            );
          })}
        </div>
        <div style={{ height:"1px", background:`${COLORS.gold}30`, marginBottom:"6px", position:"relative" }}>
          <span style={{ position:"absolute", right:0, top:"-6px", fontSize:"9px", color:COLORS.gold, fontFamily:"'DM Mono',monospace", background:COLORS.panel, padding:"0 4px" }}>10m goal</span>
        </div>
        <div style={{ display:"flex", gap:"4px" }}>
          {dailyAgg.map((d,i) => (
            <div key={i} style={{ flex:1, textAlign:"center", fontSize:"9px", color:COLORS.textMuted, fontFamily:"'DM Mono',monospace" }}>
              {period === "week" ? new Date(d.date).toLocaleDateString("en-US",{weekday:"short"}).slice(0,1) : (i%5===0 ? new Date(d.date).getDate() : "")}
            </div>
          ))}
        </div>
      </div>

      {periodSessions.length > 0 && (
        <div style={{ background:COLORS.panel, border:`1px solid ${COLORS.border}`, borderRadius:"14px", padding:"20px", marginBottom:"20px" }}>
          <div style={{ fontSize:"10px", color:COLORS.gold, fontFamily:"'DM Mono',monospace", letterSpacing:".2em", marginBottom:"18px" }}>◆ SKILL BREAKDOWN</div>
          <div style={{ display:"flex", justifyContent:"space-around", flexWrap:"wrap", gap:"16px" }}>
            <CircleScore score={avgGrammar} label="Grammar"/>
            <CircleScore score={avgVocab} label="Vocab"/>
            <CircleScore score={avgFluency} label="Fluency"/>
            <CircleScore score={avgArticulation} label="Articulation"/>
          </div>
        </div>
      )}

      {(insight || loadingInsight) && (
        <div style={{ background:`linear-gradient(135deg,${COLORS.panel},${COLORS.panel2})`, border:`1px solid ${COLORS.gold}40`, borderRadius:"14px", padding:"20px", marginBottom:"20px" }}>
          <div style={{ fontSize:"10px", color:COLORS.gold, fontFamily:"'DM Mono',monospace", letterSpacing:".2em", marginBottom:"14px" }}>✦ AI COACH ANALYSIS</div>
          {loadingInsight && <div style={{ color:COLORS.textMuted, fontStyle:"italic" }}>Generating insights from your sessions...</div>}
          {insight && (
            <div>
              <div style={{ display:"flex", gap:"8px", alignItems:"center", marginBottom:"12px", flexWrap:"wrap" }}>
                <span style={{
                  padding:"3px 10px", borderRadius:"10px", fontSize:"10px", letterSpacing:".15em",
                  background: insight.trend==="improving"?"#14532d50":insight.trend==="declining"?"#7f1d1d50":"#1e293b",
                  color: insight.trend==="improving"?"#4ade80":insight.trend==="declining"?"#f87171":COLORS.textDim,
                  fontFamily:"'DM Mono',monospace", textTransform:"uppercase",
                }}>{insight.trend === "improving" ? "↗ IMPROVING" : insight.trend === "declining" ? "↘ DECLINING" : "→ STABLE"}</span>
                <span style={{ color:COLORS.textDim, fontSize:"13px" }}>{insight.trendNote}</span>
              </div>
              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:"12px", marginBottom:"14px" }}>
                <div>
                  <div style={{ fontSize:"9px", color:"#4ade80", fontFamily:"'DM Mono',monospace", letterSpacing:".15em", marginBottom:"4px" }}>STRONGEST</div>
                  <div style={{ color:COLORS.text, fontSize:"13px" }}>{insight.topStrength}</div>
                </div>
                <div>
                  <div style={{ fontSize:"9px", color:"#fb923c", fontFamily:"'DM Mono',monospace", letterSpacing:".15em", marginBottom:"4px" }}>FOCUS AREA</div>
                  <div style={{ color:COLORS.text, fontSize:"13px" }}>{insight.topWeakness}</div>
                </div>
              </div>
              <div style={{ background:`${COLORS.gold}10`, padding:"12px", borderRadius:"8px", border:`1px solid ${COLORS.gold}25`, marginBottom:"10px" }}>
                <div style={{ fontSize:"9px", color:COLORS.gold, fontFamily:"'DM Mono',monospace", letterSpacing:".15em", marginBottom:"4px" }}>💡 KEY INSIGHT</div>
                <div style={{ color:COLORS.text, fontSize:"13px", lineHeight:1.5 }}>{insight.keyInsight}</div>
              </div>
              <div style={{ marginBottom:"10px" }}>
                <div style={{ fontSize:"9px", color:"#60a5fa", fontFamily:"'DM Mono',monospace", letterSpacing:".15em", marginBottom:"4px" }}>NEXT FOCUS</div>
                <div style={{ color:COLORS.textDim, fontSize:"13px" }}>{insight.weekAheadFocus}</div>
              </div>
              <div style={{ color:COLORS.gold, fontStyle:"italic", fontSize:"13px", textAlign:"center", marginTop:"14px", fontFamily:"'Playfair Display',serif" }}>"{insight.encouragement}"</div>
            </div>
          )}
        </div>
      )}

      {periodSessions.length === 0 && (
        <div style={{ textAlign:"center", padding:"40px 20px", color:COLORS.textMuted }}>
          <div style={{ fontSize:"40px", marginBottom:"10px" }}>📊</div>
          <div>No practice sessions in this period yet.</div>
          <div style={{ fontSize:"12px", marginTop:"6px" }}>Start practicing to see your progress here.</div>
        </div>
      )}
    </div>
  );
}

/* ============================================================
   MAIN APP
   ============================================================ */
export default function App() {
  const [apiKey, setApiKey] = useState(() => store.get("apiKey", ""));
  const [profile, setProfile] = useState(() => store.get("profile"));
  const [sessions, setSessions] = useState(() => {
    const keys = store.list("session:");
    return keys.map(k => store.get(k)).filter(Boolean).sort((a,b)=>b.timestamp-a.timestamp);
  });
  const [streak, setStreak] = useState(() => {
    const s = store.get("streak", { current:0, longest:0, lastDate:null });
    if (s.lastDate && s.lastDate !== todayStr() && daysBetween(s.lastDate, todayStr()) > 1) {
      return { ...s, current: 0 };
    }
    return s;
  });
  const [view, setView] = useState("home");
  const [activeMode, setActiveMode] = useState(null);
  const [todayTopics, setTodayTopics] = useState({ daily:null, interview:null, challenge:null });
  const [loadingTopics, setLoadingTopics] = useState(false);
  const [topicError, setTopicError] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [changingKey, setChangingKey] = useState(false);
  const synth = useRef(window.speechSynthesis);

  const speak = useCallback((text, onEnd) => {
    if (!text) return;
    synth.current.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 0.92; u.pitch = 1.04; u.volume = 1;
    const voices = synth.current.getVoices();
    const v = voices.find(v => v.name.includes("Samantha") || v.name.includes("Karen") || v.name === "Google UK English Female") || voices.find(v => v.lang === "en-US" || v.lang === "en-GB");
    if (v) u.voice = v;
    u.onend = () => onEnd && onEnd();
    synth.current.speak(u);
  }, []);

  const loadTopics = useCallback(async () => {
    if (!profile || !apiKey) return;
    const today = todayStr();
    const cached = store.get(`topics:${today}`);
    if (cached) { setTodayTopics(cached); setTopicError(""); return; }
    setLoadingTopics(true); setTopicError("");
    try {
      const [daily, interview, challenge] = await Promise.all([
        generateTopic(apiKey, "daily", profile),
        generateTopic(apiKey, "interview", profile),
        generateTopic(apiKey, "challenge", profile),
      ]);
      const topics = { daily, interview, challenge };
      store.set(`topics:${today}`, topics);
      setTodayTopics(topics);
    } catch (e) {
      setTopicError(e.message || "Could not load today's topics");
      setTodayTopics({
        daily: { title:"Career Reflection", prompt:"Describe a challenging project you worked on recently and what you learned from it.", why:"Builds storytelling skills.", tips:["Use STAR format","Be specific","Quantify impact"] },
        interview: { title:"Tell me about yourself", prompt:"Walk me through your background and what brings you here today.", why:"Most common opening question.", tips:["Past, present, future","Under 90 seconds","End with enthusiasm"] },
        challenge: { title:"60-Second Pitch", prompt:"Pitch yourself as the perfect candidate for your dream role in exactly 60 seconds.", why:"Forces concise articulation.", tips:["Lead with value","One memorable hook","Strong close"] },
      });
    } finally { setLoadingTopics(false); }
  }, [profile, apiKey]);

  useEffect(() => { loadTopics(); }, [loadTopics]);

  const todaySec = sessions.filter(s => s.date === todayStr()).reduce((a,b)=>a+b.durationSec, 0);

  const completeSession = useCallback((session) => {
    const key = `session:${session.timestamp}`;
    store.set(key, session);
    const newSessions = [session, ...sessions];
    setSessions(newSessions);
    const newTodaySec = newSessions.filter(s => s.date === todayStr()).reduce((a,b)=>a+b.durationSec, 0);
    if (newTodaySec >= DAILY_GOAL_SEC && streak.lastDate !== todayStr()) {
      const today = todayStr();
      let newCurrent = 1;
      if (streak.lastDate) {
        const gap = daysBetween(streak.lastDate, today);
        if (gap === 1) newCurrent = streak.current + 1;
      }
      const newLongest = Math.max(streak.longest, newCurrent);
      const newStreak = { current: newCurrent, longest: newLongest, lastDate: today };
      setStreak(newStreak);
      store.set("streak", newStreak);
    }
  }, [sessions, streak]);

  const handleSaveApiKey = (k) => { store.set("apiKey", k); setApiKey(k); setChangingKey(false); };
  const handleClearAll = () => {
    if (window.confirm("Erase ALL data — API key, profile, sessions, streak? This cannot be undone.")) {
      localStorage.clear();
      window.location.reload();
    }
  };

  if (!apiKey || changingKey) {
    return (
      <Shell>
        <ApiKeySetup initial={apiKey} onSave={handleSaveApiKey}/>
      </Shell>
    );
  }
  if (!profile) {
    return (
      <Shell>
        <Onboarding onDone={(p) => { setProfile(p); }}/>
      </Shell>
    );
  }

  return (
    <Shell>
      {view === "home" && (
        <Home profile={profile} streak={streak} todaySec={todaySec}
          todayTopics={todayTopics} loadingTopics={loadingTopics} topicError={topicError}
          onPick={(m) => { setActiveMode(m); setView("practice"); }}
          onReports={() => setView("reports")}
          onSettings={() => setShowSettings(true)}
          onRetryTopics={() => { store.remove(`topics:${todayStr()}`); loadTopics(); }}/>
      )}
      {view === "practice" && (
        <Practice apiKey={apiKey} mode={activeMode} topic={todayTopics[activeMode]}
          speak={speak} onComplete={completeSession}
          onBack={() => { synth.current.cancel(); setView("home"); }}/>
      )}
      {view === "reports" && (
        <Reports apiKey={apiKey} sessions={sessions} profile={profile} onBack={() => setView("home")}/>
      )}
      {showSettings && (
        <Settings
          onClose={() => setShowSettings(false)}
          onChangeKey={() => { setShowSettings(false); setChangingKey(true); }}
          onResetProfile={() => { setShowSettings(false); store.remove("profile"); setProfile(null); }}
          onClearAll={() => { setShowSettings(false); handleClearAll(); }}
        />
      )}
    </Shell>
  );
}

function Shell({ children }) {
  return (
    <div style={{ minHeight:"100vh", background:COLORS.bg, color:COLORS.text, fontFamily:"Georgia,serif", padding:"28px 0 60px", position:"relative", overflowX:"hidden" }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=DM+Mono:wght@300;400;500;600&family=Playfair+Display:wght@600;700&display=swap');
        * { box-sizing: border-box; }
        body { margin: 0; background: ${COLORS.bg}; }
        @keyframes wp { from{transform:scaleY(0.5)} to{transform:scaleY(1)} }
        @keyframes ring { 0%{transform:scale(1);opacity:.7} 100%{transform:scale(2.4);opacity:0} }
        @keyframes fadeUp { from{opacity:0;transform:translateY(16px)} to{opacity:1;transform:translateY(0)} }
        @keyframes spin { to{transform:rotate(360deg)} }
        button:focus-visible { outline: 2px solid ${COLORS.gold}; outline-offset: 2px; }
        input:focus { border-color: ${COLORS.gold} !important; }
      `}</style>
      <div style={{ position:"fixed", inset:0, pointerEvents:"none",
        backgroundImage:"linear-gradient(rgba(251,191,36,.022) 1px,transparent 1px),linear-gradient(90deg,rgba(251,191,36,.022) 1px,transparent 1px)",
        backgroundSize:"56px 56px", zIndex:0 }}/>
      <div style={{ textAlign:"center", marginBottom:"24px", position:"relative", zIndex:1 }}>
        <div style={{ fontSize:"9px", letterSpacing:".35em", color:COLORS.gold, fontFamily:"'DM Mono',monospace" }}>◆ ENGLISH FLUENCY LAB ◆</div>
      </div>
      <div style={{ position:"relative", zIndex:1 }}>{children}</div>
    </div>
  );
}