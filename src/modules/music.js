import { MUSIC_PLAYLISTS } from "../utils/constants";
import { showToast } from "../utils/toast";

let currentAudio = null;
let isPlaying = false;
let playSeq = 0;

function releaseAudio(audio) {
  if (!audio) return;
  try {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  } catch (e) { /* abaikan */ }
}

function sliderVolume() {
  const slider = document.getElementById("volumeSlider");
  const value = Number(slider?.value);
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value / 100)) : 0.5;
}

export const MusicPlayer = {
  init() {
    const volumeSlider = document.getElementById("volumeSlider");
    volumeSlider?.addEventListener("input", (e) => {
      if (currentAudio) currentAudio.volume = e.target.value / 100;
    });
  },

  async play(type) {
    const playlist = MUSIC_PLAYLISTS[type];
    if (!playlist) return false;
    const seq = ++playSeq;
    releaseAudio(currentAudio);
    const audio = new Audio(playlist.file);
    audio.loop = true;
    audio.volume = sliderVolume();
    currentAudio = audio;
    try {
      await audio.play();
    } catch (e) {
      if (seq !== playSeq) return false;
      console.error("Audio play failed:", e);
      releaseAudio(audio);
      if (currentAudio === audio) currentAudio = null;
      isPlaying = false;
      this.resetUI();
      showToast("Gagal memutar musik, coba lagi.", "error");
      return false;
    }
    if (seq !== playSeq) {
      releaseAudio(audio);
      return false;
    }
    isPlaying = true;
    this.updateUI(playlist.name);
    showToast(`Memutar: ${playlist.name}`, "success");
    return true;
  },

  stop({ silent = false } = {}) {
    playSeq += 1;
    if (!currentAudio) {
      if (!silent) showToast("Tidak ada musik yang sedang diputar", "info");
      isPlaying = false;
      this.resetUI();
      return;
    }
    const musicName = document.getElementById("currentMusicLabel")?.innerText || "Musik";
    releaseAudio(currentAudio);
    currentAudio = null;
    isPlaying = false;
    this.resetUI();
    if (!silent) showToast(`${musicName} dihentikan`, "info");
  },

  async togglePlayPause() {
    if (!currentAudio) {
      showToast("Tidak ada musik yang sedang diputar", "info");
      return;
    }
    if (isPlaying) {
      currentAudio.pause();
      isPlaying = false;
      this.updatePlayPauseIcon(false);
      showToast("Musik dijeda", "info");
      return;
    }
    const seq = ++playSeq;
    const audio = currentAudio;
    try {
      await audio.play();
    } catch (e) {
      if (seq !== playSeq) return;
      console.error("Play failed:", e);
      isPlaying = false;
      this.updatePlayPauseIcon(false);
      showToast("Gagal melanjutkan musik, coba lagi.", "error");
      return;
    }
    if (seq !== playSeq) return;
    isPlaying = true;
    this.updatePlayPauseIcon(true);
    showToast("Musik dilanjutkan", "info");
  },

  updateUI(musicName) {
    const label = document.getElementById("currentMusicLabel");
    if (label) label.innerText = musicName;
    document.getElementById("musicPlayPauseBtn")?.classList.remove("hidden");
    document.getElementById("musicStopBtn")?.classList.remove("hidden");
    document.getElementById("volumeControl")?.classList.remove("hidden");
    this.updatePlayPauseIcon(true);
  },

  resetUI() {
    const label = document.getElementById("currentMusicLabel");
    if (label) label.innerText = "Belum ada musik diputar";
    document.getElementById("musicPlayPauseBtn")?.classList.add("hidden");
    document.getElementById("musicStopBtn")?.classList.add("hidden");
    document.getElementById("volumeControl")?.classList.add("hidden");
    this.updatePlayPauseIcon(false);
  },

  updatePlayPauseIcon(playing) {
    const playPauseBtn = document.getElementById("musicPlayPauseBtn");
    if (playPauseBtn) {
      playPauseBtn.innerHTML = playing ? '<i class="fa-solid fa-pause text-xs" aria-hidden="true"></i>' : '<i class="fa-solid fa-play text-xs" aria-hidden="true"></i>';
    }
  }
};
