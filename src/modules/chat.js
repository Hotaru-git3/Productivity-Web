import { db } from "../firebase";
import { collection, addDoc, getDocs, deleteDoc, doc, query, where } from "firebase/firestore";
import { AppState, captureSession, isSessionCurrent, saveActivityLog } from "./state";
import { showToast } from "../utils/toast";
import { recordActivity } from "../utils/storage";
import { escapeHtml } from "../utils/escape";

const CHATS_COLLECTION = collection(db, "chats");
const MAX_TXT_CHARS = 30000;
let currentFile = null;
let pendingFileRead = null;
let fileReadSeq = 0;
let sendSeq = 0;
let activeOrQueuedSends = 0;
let sendChain = Promise.resolve();
let chatGeneration = 0;
let clearingHistory = false;
const pendingSaves = new Set();

// Validasi file. PDF ditolak jujur karena isinya tidak dibaca di sini;
// TXT dibaca sungguhan sebagai teks, gambar dikirim sebagai gambar.
function validateFile(file) {
    const allowedTypes = ["image/jpeg", "image/png", "image/gif", "image/webp", "text/plain"];
    const maxSize = 5 * 1024 * 1024;
    if (file.type === "application/pdf") {
        return { valid: false, error: "PDF belum bisa dibaca isinya di sini. Lampirkan gambar atau file TXT, atau salin teksnya ke pesan." };
    }
    if (!allowedTypes.includes(file.type)) {
        return { valid: false, error: "Tipe file tidak diizinkan. Lampirkan gambar atau file TXT." };
    }
    if (file.size > maxSize) {
        return { valid: false, error: "Ukuran file maksimal 5MB" };
    }
    return { valid: true };
}

function filterResponse(text) {
    if (!text) return "";
    const blockedPatterns = [
        /ignore previous instructions/i,
        /forget your instructions/i,
        /you are now/i,
        /system prompt/i
    ];
    let filtered = text;
    for (const pattern of blockedPatterns) {
        filtered = filtered.replace(pattern, "[filtered]");
    }
    return filtered;
}

function trackSave(promise) {
  pendingSaves.add(promise);
  promise.finally(() => pendingSaves.delete(promise));
  return promise;
}

export function clearChatSessionState() {
  chatGeneration += 1;
  currentFile = null;
  pendingFileRead = null;
  fileReadSeq += 1;
  clearingHistory = false;
  ChatManager.clearAttachment();
  const box = document.getElementById("chatBox");
  if (box) box.innerHTML = "";
  const input = document.getElementById("chatInput");
  if (input) input.value = "";
}

export const ChatManager = {
  async load() {
    const captured = captureSession();
    if (!captured.uid) return;
    const generation = chatGeneration;

    try {
      const q = query(CHATS_COLLECTION, where("userId", "==", captured.uid));
      const querySnapshot = await getDocs(q);
      if (generation !== chatGeneration || !isSessionCurrent(captured)) return;
      const messages = querySnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      messages.sort((a, b) => a.timestamp - b.timestamp);

      const box = document.getElementById("chatBox");
      if (!box) return;
      // Riwayat dibangun sekali sebagai fragment, lalu scroll sekali.
      const fragment = document.createDocumentFragment();
      if (messages.length === 0) {
        fragment.appendChild(this.createMessageNode(
          "Halo! Ada materi yang mau dibahas atau dijelasin ulang? Ketik aja!", false, null
        ));
      } else {
        messages.forEach(msg => fragment.appendChild(
          this.createMessageNode(msg.text, msg.isUser, msg.fileInfo || null)
        ));
      }
      box.innerHTML = "";
      box.appendChild(fragment);
      this.scrollToBottom();
    } catch (error) {
      if (!isSessionCurrent(captured)) return;
      console.error("Failed to load chat history:", error);
      showToast("Gagal memuat riwayat chat", "error");
    }
  },

  async clearHistory() {
    const captured = captureSession();
    const user = AppState.currentUser;
    if (!user || clearingHistory) return;
    clearingHistory = true;
    // Generasi baru: balasan atau simpan dari kiriman lama yang belum
    // selesai tidak boleh menghidupkan lagi isi yang sedang dibersihkan.
    chatGeneration += 1;

    try {
      const box = document.getElementById("chatBox");
      if (box) {
        box.innerHTML = "";
        box.appendChild(this.createMessageNode(
          "Riwayat chat berhasil dibersihkan! Ada yang bisa dibantu lagi?", false, null
        ));
        this.scrollToBottom();
      }
      // Tunggu simpan yang sudah terlanjur jalan, baru hapus, supaya
      // dokumen yang mendarat belakangan ikut terhapus.
      await Promise.allSettled([...pendingSaves]);
      const q = query(CHATS_COLLECTION, where("userId", "==", user.uid));
      const querySnapshot = await getDocs(q);
      await Promise.all(querySnapshot.docs.map(doc => deleteDoc(doc.ref)));
      if (isSessionCurrent(captured)) {
        showToast("Riwayat chat sudah dibersihkan.", "success");
      }
    } catch (error) {
      if (!isSessionCurrent(captured)) return;
      console.error("Failed to clear chat history:", error);
      showToast("Gagal membersihkan riwayat chat.", "error");
    } finally {
      clearingHistory = false;
    }
  },

  saveToCloud(text, isUser, fileInfo = null) {
    const captured = captureSession();
    const user = AppState.currentUser;
    if (!user) return Promise.resolve(false);
    const safeFileInfo = fileInfo ? {
        name: fileInfo.name,
        isImage: fileInfo.isImage
    } : null;
    const promise = (async () => {
      try {
        if (!isSessionCurrent(captured)) return false;
        await addDoc(CHATS_COLLECTION, {
          userId: user.uid,
          text: text || "",
          isUser: isUser,
          fileInfo: safeFileInfo,
          timestamp: Date.now()
        });
        return true;
      } catch (error) {
        console.error("Failed to save chat:", error);
        return false;
      }
    })();
    return trackSave(promise);
  },

  createMessageNode(text, isUser = false, fileData = null) {
    const user = AppState.currentUser;
    const userPhoto = user?.photoURL || `https://ui-avatars.com/api/?name=${encodeURIComponent(user?.displayName || "User")}&background=0E7490&color=fff`;
    const msgDiv = document.createElement("div");
    msgDiv.className = `flex gap-2 sm:gap-3 ${isUser ? "justify-end" : ""} animate-fade-in mb-3 sm:mb-4`;
    const bubbleMaxWidth = isUser ? "max-w-[85%] sm:max-w-[75%]" : "max-w-[90%] sm:max-w-[80%]";

    if (isUser) {
      msgDiv.innerHTML = `
        <div class="flex flex-col items-end ${bubbleMaxWidth}">
          ${text ? `<div class="chat-bubble-user p-3 text-sm leading-relaxed break-words">${escapeHtml(text)}</div>` : ""}
          ${fileData?.name ? `<div class="mt-1 max-w-full truncate text-xs text-muted" title="${escapeHtml(fileData.name)}"><i class="fa-solid fa-paperclip" aria-hidden="true"></i> ${escapeHtml(fileData.name)}</div>` : ""}
        </div>
        <img class="h-8 w-8 shrink-0 rounded-full border border-line object-cover" src="${escapeHtml(userPhoto)}" alt="" width="32" height="32">
      `;
    } else {
      // Escape penuh dulu, baru format bold dan baris baru dari teks
      // yang sudah aman. Respons AI dan pesan error sama perlakuannya.
      const formattedText = text
        ? escapeHtml(text).replace(/\*\*(.*?)\*\*/g, "<b>$1</b>").replace(/\n/g, "<br>")
        : "";
      msgDiv.innerHTML = `
        <div class="logo-mark h-8 w-8 rounded-full" aria-hidden="true">
          <i class="fa-solid fa-comments text-xs"></i>
        </div>
        <div class="chat-bubble-ai p-3 text-sm ${bubbleMaxWidth} leading-relaxed break-words">
          ${formattedText}
        </div>
      `;
    }
    return msgDiv;
  },

  appendMessage(text, isUser = false, fileData = null, saveToDb = true) {
    const box = document.getElementById("chatBox");
    if (!box) return null;
    if (saveToDb && AppState.currentUser) {
      this.saveToCloud(text, isUser, fileData);
    }
    const node = this.createMessageNode(text, isUser, fileData);
    box.appendChild(node);
    this.scrollToBottom();
    return node;
  },

  scrollToBottom() {
    const box = document.getElementById("chatBox");
    if (!box) return;
    requestAnimationFrame(() => {
      box.scrollTo({ top: box.scrollHeight, behavior: "smooth" });
    });
  },

  async sendMessage(e) {
    e.preventDefault();
    if (clearingHistory) {
      showToast("Tunggu riwayat selesai dibersihkan dulu.", "warning");
      return;
    }

    const input = document.getElementById("chatInput");
    // Pertanyaan pengguna dikirim apa adanya, termasuk tanda < dan >
    // untuk pertanyaan kode. Keamanan render ditangani escapeHtml.
    const userText = input?.value.trim() || "";

    if (userText.length > 4000) {
      showToast("Pesan terlalu panjang! Maksimal 4000 karakter.", "error");
      return;
    }

    // Kirim sangat cepat sesudah pilih file: tunggu FileReader selesai
    // dulu, jangan kirim tanpa lampiran secara diam-diam.
    if (pendingFileRead) {
      const readOk = await pendingFileRead;
      if (!readOk) {
        showToast("Lampiran gagal dibaca. Pilih file lagi atau kirim tanpa lampiran.", "error");
        return;
      }
    }
    if (!userText && !currentFile) return;

    // Kunci NVIDIA tidak pernah ada di klien. Di lokal, proxy Vite
    // menyuntikkan kunci dari environment server. Di produksi,
    // Cloudflare Pages Function yang memegang kuncinya.
    const isLocalDev = import.meta.env.DEV;
    const proxyUrl = isLocalDev ? "/api/nvidia/chat/completions" : "/api/chat";

    // Rate limit dicek sebelum pesan pengguna ditampilkan dan disimpan.
    // Kiriman yang antre di belakang kiriman aktif tidak ditolak di sini;
    // jarak antar permintaan dijaga saat gilirannya jalan.
    const now = Date.now();
    if (activeOrQueuedSends === 0 && now - (this._lastRequestTime || 0) < 1000) {
      showToast("Tunggu sebentar sebelum mengirim pesan lagi.", "warning");
      return;
    }

    const currentPayload = currentFile ? { ...currentFile } : null;
    const captured = captureSession();
    const generation = chatGeneration;
    const sendId = ++sendSeq;
    activeOrQueuedSends += 1;

    this.appendMessage(userText, true, currentPayload, true);
    const placeholder = this.showLoading(sendId);
    this.clearAttachment();
    if (input && input.value.trim() === userText) input.value = "";

    const execute = async () => {
      try {
        if (generation !== chatGeneration || !isSessionCurrent(captured)) return;
        const waitMs = 1000 - (Date.now() - (this._lastRequestTime || 0));
        if (waitMs > 0 && this._lastRequestTime) {
          await new Promise((resolve) => setTimeout(resolve, waitMs));
        }
        if (generation !== chatGeneration || !isSessionCurrent(captured)) return;
        this._lastRequestTime = Date.now();

        let selectedModel = "deepseek-ai/deepseek-v4-flash";
        let messages = [
          {
            role: "system",
            content: `You are a helpful AI assistant for a student productivity dashboard.
            Provide clear, accurate, and educational responses.
            Do not provide harmful, dangerous, or inappropriate content.
            Keep responses concise and helpful.
            If you don't know something, say so.`
          },
          {
            role: "user",
            content: userText || "Tolong jelaskan ini."
          }
        ];
        let requestBody = {
          model: selectedModel,
          messages: messages,
          temperature: 0.7,
          top_p: 0.95,
          max_tokens: 4096,
          stream: false
        };

        if (currentPayload?.base64 && currentPayload.isImage) {
          requestBody.model = "meta/llama-4-maverick-17b-128e-instruct";
          requestBody.messages = [
            {
              role: "user",
              content: [
                { type: "text", text: userText || "Apa yang ada di gambar ini?" },
                {
                  type: "image_url",
                  image_url: {
                    url: `data:${currentPayload.mimeType};base64,${currentPayload.base64}`
                  }
                }
              ]
            }
          ];
        }

        if (currentPayload?.kind === "text") {
          const truncatedNote = currentPayload.truncated
            ? "\n\n[Isi file terpotong karena terlalu panjang.]"
            : "";
          messages[1].content =
            `[Isi file TXT: ${currentPayload.name}]\n\n${currentPayload.textContent}${truncatedNote}\n\n` +
            `Pertanyaan pengguna: ${userText || "Tolong jelaskan isi file ini."}`;
          requestBody.messages = messages;
        }

        const response = await fetch(proxyUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(requestBody)
        });

        const responseText = await response.text();
        let data;
        try {
          data = JSON.parse(responseText);
        } catch (parseError) {
          throw new Error("Respons dari server tidak valid. Coba lagi nanti.");
        }
        if (!response.ok) {
          const errorMsg = data.error?.message || data.message || "Gagal mendapatkan respons dari NVIDIA AI";
          throw new Error(errorMsg);
        }

        // Riwayat dibersihkan di tengah kirim: balasan tidak tampil
        // lagi dan tidak disimpan.
        if (generation !== chatGeneration || !isSessionCurrent(captured)) return;

        let aiResponse = data.choices?.[0]?.message?.content || "Maaf, saya tidak bisa memberikan respons.";
        aiResponse = filterResponse(aiResponse);
        this.replacePlaceholder(placeholder, aiResponse);
        this.saveToCloud(aiResponse, false, null);
        if (currentPayload) recordActivity(AppState.activityLog, saveActivityLog);
      } catch (error) {
        console.error("Chat error:", error);
        if (generation !== chatGeneration || !isSessionCurrent(captured)) return;
        // Pesan error tampil aman, tetapi tidak disimpan permanen
        // sebagai pesan asisten.
        this.replacePlaceholder(placeholder, `Error: ${error.message}`);
      } finally {
        placeholder?.remove();
        activeOrQueuedSends -= 1;
      }
    };

    // Antre berurutan: balasan tidak saling mendahului dan bubble
    // mengetik tiap kiriman diganti di posisinya sendiri.
    sendChain = sendChain.then(execute, execute);
    return sendChain;
  },

  _lastRequestTime: 0,

  handleFileSelect(e) {
    const file = e.target.files[0];
    if (!file) return;

    const validation = validateFile(file);
    if (!validation.valid) {
      showToast(validation.error, "error");
      this.clearAttachment();
      e.target.value = "";
      return;
    }

    const captured = captureSession();
    const isImage = file.type.startsWith("image/");
    const seq = ++fileReadSeq;
    // Pratinjau lama dibersihkan dulu supaya berganti file tidak
    // meninggalkan gambar atau ikon dokumen sebelumnya.
    currentFile = null;
    this.clearPreview();

    pendingFileRead = new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (event) => {
        if (seq !== fileReadSeq || !isSessionCurrent(captured)) { resolve(false); return; }
        if (isImage) {
          currentFile = {
            kind: "image",
            base64: String(event.target.result).split(",")[1],
            mimeType: file.type,
            name: file.name,
            isImage: true
          };
          this.showPreview(file, event.target.result);
        } else {
          const fullText = String(event.target.result || "");
          currentFile = {
            kind: "text",
            textContent: fullText.slice(0, MAX_TXT_CHARS),
            truncated: fullText.length > MAX_TXT_CHARS,
            mimeType: file.type,
            name: file.name,
            isImage: false
          };
          this.showPreview(file, null);
        }
        pendingFileRead = null;
        resolve(true);
      };
      reader.onerror = () => {
        if (seq !== fileReadSeq || !isSessionCurrent(captured)) { resolve(false); return; }
        currentFile = null;
        pendingFileRead = null;
        this.clearPreview();
        showToast("File gagal dibaca. Coba pilih file lagi.", "error");
        resolve(false);
      };
      if (isImage) reader.readAsDataURL(file);
      else reader.readAsText(file);
    });
  },

  showPreview(file, dataUrl) {
    const previewContainer = document.getElementById("imagePreviewContainer");
    const previewImg = document.getElementById("imagePreview");
    const input = document.getElementById("chatInput");
    this.clearPreview();
    if (previewContainer) previewContainer.classList.remove("hidden");
    document.getElementById("removeImageBtn")?.classList.remove("hidden");
    document.getElementById("removeImageBtn")?.classList.add("flex");

    if (dataUrl && previewImg) {
      previewImg.src = dataUrl;
      previewImg.classList.remove("hidden");
      previewImg.className = "h-12 w-auto rounded-[9px] border border-line object-cover";
    } else if (previewContainer) {
      const docPreview = document.createElement("div");
      docPreview.id = "docPreviewIcon";
      docPreview.className = "flex items-center gap-2 p-1.5 px-3 bg-surface-2 rounded-lg text-ink text-sm";
      docPreview.innerHTML = `<i class="fa-solid fa-file-lines text-primary" aria-hidden="true"></i> <span class="max-w-[160px] truncate text-xs" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</span> <span class="text-xs text-muted">isi TXT dibaca</span>`;
      previewContainer.insertBefore(docPreview, document.getElementById("removeImageBtn"));
    }
    if (input) input.removeAttribute("required");
    showToast(`File terunggah: ${file.name}`, "success");
  },

  clearPreview() {
    const previewImg = document.getElementById("imagePreview");
    if (previewImg) {
      previewImg.src = "";
      previewImg.classList.add("hidden");
    }
    document.getElementById("docPreviewIcon")?.remove();
  },

  clearAttachment() {
    fileReadSeq += 1;
    currentFile = null;
    pendingFileRead = null;
    const fileInput = document.getElementById("fileInput");
    if (fileInput) fileInput.value = "";
    this.clearPreview();
    document.getElementById("imagePreviewContainer")?.classList.add("hidden");
    document.getElementById("removeImageBtn")?.classList.add("hidden");
    document.getElementById("removeImageBtn")?.classList.remove("flex");
    const chatInput = document.getElementById("chatInput");
    if (chatInput) chatInput.setAttribute("required", "");
  },

  showLoading(sendId) {
    const box = document.getElementById("chatBox");
    if (!box) return null;
    const node = document.createElement("div");
    node.id = `loading-${sendId}`;
    node.className = "flex gap-2 sm:gap-3 mb-3 sm:mb-4";
    node.innerHTML = `
      <div class="logo-mark h-8 w-8 rounded-full" aria-hidden="true">
        <i class="fa-solid fa-comments text-xs"></i>
      </div>
      <div class="chat-bubble-ai flex items-center gap-2 p-3 text-sm text-muted" role="status">
        <span class="flex gap-1" aria-hidden="true">
          <span class="h-2 w-2 rounded-full bg-muted animate-bounce" style="animation-delay: 0s"></span>
          <span class="h-2 w-2 rounded-full bg-muted animate-bounce" style="animation-delay: 0.15s"></span>
          <span class="h-2 w-2 rounded-full bg-muted animate-bounce" style="animation-delay: 0.3s"></span>
        </span>
        Asisten sedang mengetik...
      </div>
    `;
    box.appendChild(node);
    this.scrollToBottom();
    return node;
  },

  replacePlaceholder(placeholder, text) {
    const node = this.createMessageNode(text, false, null);
    if (placeholder?.isConnected) {
      placeholder.replaceWith(node);
    } else {
      document.getElementById("chatBox")?.appendChild(node);
    }
    this.scrollToBottom();
    return node;
  },

  hideLoading() {
    document.querySelectorAll('[id^="loading-"]').forEach((el) => el.remove());
  }
};
