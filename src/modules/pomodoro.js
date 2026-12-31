import { db } from "../firebase";
import { addDoc, collection, query, where, getDocs, updateDoc, doc } from "firebase/firestore";
import { POMODORO_DURATION, ALARM_SOUND_URL } from "../utils/constants";
import { showToast } from "../utils/toast";
import { recordActivity } from "../utils/storage";
import { todayKey } from "../utils/dateLocal";
import { AppState, captureSession, isSessionCurrent, saveActivityLog } from "./state";

let pomoInterval = null;
let pomoTime = POMODORO_DURATION;
let endTime = null;
let alarmAudio = null;
let alarmFailed = false;
let isRunning = false;
let lastShownSecond = null;
let beepTimers = [];
let beepContext = null;

export const Pomodoro = {
  init() {
    this.updateDisplay(true);
    // Alarm tidak dibuat dan tidak di-preload sebelum login atau sebelum
    // sesi pertama dimulai, supaya file alarm tidak ikut muat awal.
    const startBtn = document.getElementById("pomodoroStart");
    const resetBtn = document.getElementById("pomodoroReset");
    const stopAlarmBtn = document.getElementById("stopAlarmBtn");

    startBtn?.addEventListener("click", () => this.start());
    resetBtn?.addEventListener("click", () => this.reset());
    stopAlarmBtn?.addEventListener("click", () => this.stopAlarm());
  },

  // Dibuat saat Mulai pertama: preload none, lalu load dipicu dari gestur
  // pengguna itu juga, jadi alarm siap jauh sebelum sesi 25 menit selesai.
  ensureAlarmSound() {
    if (alarmAudio || alarmFailed) return alarmAudio;
    try {
      alarmAudio = new Audio(ALARM_SOUND_URL);
      alarmAudio.preload = "none";
      alarmAudio.onerror = () => {
        alarmFailed = true;
        alarmAudio = null;
      };
      alarmAudio.load();
    } catch (e) {
      alarmFailed = true;
      alarmAudio = null;
    }
    return alarmAudio;
  },

  updateDisplay(force = false) {
    if (!force && pomoTime === lastShownSecond) return;
    lastShownSecond = pomoTime;
    const minutes = Math.floor(pomoTime / 60).toString().padStart(2, "0");
    const seconds = (pomoTime % 60).toString().padStart(2, "0");
    const display = document.getElementById("pomodoroDisplay");
    if (display) display.innerText = `${minutes}:${seconds}`;
  },

  start() {
    if (isRunning) {
      clearInterval(pomoInterval);
      pomoInterval = null;
      isRunning = false;
      const btn = document.getElementById("pomodoroStart");
      if (btn) {
        btn.innerHTML = '<i class="fa-solid fa-play" aria-hidden="true"></i> Lanjut';
        btn.classList.remove("is-running");
      }
      this.stopAlarm();
      return;
    }

    this.ensureAlarmSound();
    const captured = captureSession();
    const btn = document.getElementById("pomodoroStart");
    if (btn) {
      btn.innerHTML = '<i class="fa-solid fa-pause" aria-hidden="true"></i> Jeda';
      btn.classList.add("is-running");
    }
    isRunning = true;
    endTime = Date.now() + (pomoTime * 1000);

    pomoInterval = setInterval(() => {
      if (!isRunning) return;
      const remaining = Math.round((endTime - Date.now()) / 1000);
      if (remaining > 0) {
        pomoTime = remaining;
        // Interval 500 ms, tetapi DOM hanya ditulis bila detik berubah.
        this.updateDisplay();
        return;
      }
      pomoTime = 0;
      this.updateDisplay(true);
      this.resetTimerState();
      this.finishSession(captured);
    }, 500);
  },

  async finishSession(captured) {
    // Sesi yang selesai sesudah logout atau ganti akun tidak mencatat
    // apa pun ke sesi berikutnya.
    if (!isSessionCurrent(captured) || !captured.uid) return;
    let logged = false;
    try {
      const today = todayKey();
      const q = query(
        collection(db, "dailyFocus"),
        where("userId", "==", captured.uid),
        where("date", "==", today)
      );
      const snapshot = await getDocs(q);
      if (!isSessionCurrent(captured)) return;
      if (snapshot.empty) {
        await addDoc(collection(db, "dailyFocus"), {
          userId: captured.uid,
          date: today,
          totalMinutes: 25,
          sessions: 1,
          lastUpdated: Date.now()
        });
      } else {
        const existingDoc = snapshot.docs[0];
        await updateDoc(doc(db, "dailyFocus", existingDoc.id), {
          totalMinutes: (existingDoc.data().totalMinutes || 0) + 25,
          sessions: (existingDoc.data().sessions || 0) + 1,
          lastUpdated: Date.now()
        });
      }
      logged = true;
    } catch (err) {
      console.error("Failed to log session:", err);
    }
    if (!isSessionCurrent(captured)) return;

    recordActivity(AppState.activityLog, saveActivityLog);
    if (logged) {
      showToast("Waktu fokus selesai. Istirahat dulu.", "success");
      window.dispatchEvent(new CustomEvent("session-logged"));
    } else {
      showToast("Waktu fokus selesai, tetapi sesi gagal dicatat ke server.", "error");
      // Heatmap dan streak tetap disegarkan dari catatan lokal.
      window.dispatchEvent(new CustomEvent("session-logged-local"));
    }
    this.playAlarm();
    window.dispatchEvent(new CustomEvent("pomodoro-complete", {
      detail: { message: "Waktu fokus selesai! Waktunya istirahat!" }
    }));
  },

  resetTimerState() {
    if (pomoInterval) {
      clearInterval(pomoInterval);
      pomoInterval = null;
    }
    isRunning = false;
    endTime = null;
    const btn = document.getElementById("pomodoroStart");
    if (btn) {
      btn.innerHTML = '<i class="fa-solid fa-play" aria-hidden="true"></i> Mulai';
      btn.classList.remove("is-running");
    }
  },

  reset() {
    this.resetTimerState();
    pomoTime = POMODORO_DURATION;
    this.updateDisplay(true);
    this.stopAlarm();
  },

  // Berhenti total saat logout: timer, alarm, dan bunyi cadangan mati.
  stopAll() {
    this.reset();
  },

  playAlarm() {
    this.showStopAlarmButton(true);
    const audio = this.ensureAlarmSound();
    if (audio) {
      audio.currentTime = 0;
      const played = audio.play();
      if (played && typeof played.catch === "function") {
        played.catch(() => this.fallbackBeep());
      }
    } else {
      this.fallbackBeep();
    }
  },

  // Oscillator sekali pakai per bunyi: tidak pernah start lagi sesudah stop.
  fallbackBeep() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      beepContext = beepContext || new AudioCtx();
      const ctx = beepContext;
      if (ctx.state === "suspended") ctx.resume();
      for (let i = 0; i < 3; i++) {
        const timer = setTimeout(() => {
          const oscillator = ctx.createOscillator();
          const gainNode = ctx.createGain();
          oscillator.connect(gainNode);
          gainNode.connect(ctx.destination);
          oscillator.frequency.value = 880;
          gainNode.gain.value = 0.5;
          oscillator.start();
          oscillator.stop(ctx.currentTime + 0.35);
        }, i * 500);
        beepTimers.push(timer);
      }
    } catch (e) {
      console.log("Fallback beep failed:", e);
    }
  },

  stopAlarm() {
    this.showStopAlarmButton(false);
    beepTimers.forEach(clearTimeout);
    beepTimers = [];
    if (alarmAudio) {
      alarmAudio.pause();
      alarmAudio.currentTime = 0;
    }
  },

  showStopAlarmButton(show) {
    const stopBtn = document.getElementById("stopAlarmBtn");
    if (stopBtn) stopBtn.classList.toggle("hidden", !show);
  }
};
